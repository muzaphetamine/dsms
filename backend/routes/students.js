const { db, transaction } = require("../db");
const { HttpError, sendJson, readJson } = require("../http");
const { collectFiles, deleteFiles } = require("../uploads");

// ---------- slots: Mon-Sat, one-hour classes from 9 am to 7 pm ----------
function hourLabel(h) {
    return `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`;
}
const SLOTS = [];
for (let h = 9; h < 19; h++) SLOTS.push(`${hourLabel(h)} - ${hourLabel(h + 1)}`);

const slotKey = (text) => String(text).toLowerCase().replace(/[–—]/g, "-").replace(/\s+/g, "");
const SLOT_BY_KEY = new Map(SLOTS.map((s) => [slotKey(s), s]));

// ---------- date helpers ----------
const pad = (n) => String(n).padStart(2, "0");

function todayString() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function isRealDate(text) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

// the next `count` working days (no Sundays), starting the day AFTER `afterDate`
function classDates(afterDate, count) {
    const [y, m, d] = afterDate.split("-").map(Number);
    let day = new Date(Date.UTC(y, m - 1, d));
    const dates = [];
    while (dates.length < count) {
        day = new Date(day.getTime() + 86400000);
        if (day.getUTCDay() === 0) continue; // skip Sunday
        dates.push(day.toISOString().slice(0, 10));
    }
    return dates;
}

function scheduleBookings(studentId, slot, enrolledOn, count) {
    const insert = db.prepare("INSERT OR IGNORE INTO bookings (studentId, date, slot) VALUES (?, ?, ?)");
    for (const date of classDates(enrolledOn, count)) insert.run(studentId, date, slot);
}

// after an edit: keep today's and past classes, replace the future ones
function rebuildBookings(studentId, s) {
    const today = todayString();
    db.prepare("DELETE FROM bookings WHERE studentId = ? AND date > ? AND status = 'scheduled'").run(studentId, today);
    const kept = Number(db.prepare(
        "SELECT COUNT(*) AS n FROM bookings WHERE studentId = ? AND date <= ? AND status = 'scheduled'").get(studentId, today).n);
    const need = s.totalSessions - s.sessionsDone - kept;
    if (need > 0) scheduleBookings(studentId, s.slot, s.enrolledOn > today ? s.enrolledOn : today, need);
}

// ---------- reading rows ----------
const docsFor = db.prepare(
    "SELECT name, file, ext FROM documents WHERE owner_type = 'student' AND owner_id = ? ORDER BY id"
);

function toStudent(row) {
    return {
        id: row.id,
        name: row.name,
        dob: row.dob,
        gender: row.gender,
        licenseNo: row.license_no,
        instructorId: row.instructor_id,
        vehicleId: row.vehicle_id,
        slot: row.slot,
        enrolledOn: row.enrolled_on,
        status: row.status,
        stage: row.stage,
        sessionsDone: row.sessions_done,
        totalSessions: row.total_sessions,
        totalFee: row.total_fee,
        paidFee: row.paid_fee,
        documents: docsFor.all(row.id)
    };
}

const byId = (id) => db.prepare("SELECT * FROM students WHERE id = ?").get(id);

// ---------- validation (mirrors modals.js) ----------
// whole number, or `fallback` when the field wasn't sent
function wholeNumber(value, fallback, message) {
    if (value === undefined || value === null || value === "") return fallback;
    const n = Number(value);
    if (!Number.isInteger(n)) throw new HttpError(400, message);
    return n;
}

function parseStudent(body, existing) {
    const name = String(body.name ?? "").trim();
    const gender = String(body.gender ?? "").trim();
    const licenseNo = String(body.licenseNo ?? "").trim().toUpperCase();
    const dob = String(body.dob ?? "").trim();
    const enrolledOn = String(body.enrolledOn ?? "").trim();

    if (!name) throw new HttpError(400, "Enter the student's name.");
    if (!dob || !isRealDate(dob)) throw new HttpError(400, "Enter a valid date of birth.");
    if (dob >= todayString()) throw new HttpError(400, "Date of birth must be in the past.");
    if (!gender) throw new HttpError(400, "Select the gender.");
    if (!licenseNo) throw new HttpError(400, "Enter the application number.");
    if (!enrolledOn || !isRealDate(enrolledOn)) throw new HttpError(400, "Enter a valid enrolment date.");

    const instructorId = Number(body.instructorId);
    const vehicleId = Number(body.vehicleId);
    if (!Number.isInteger(instructorId)) throw new HttpError(400, "Select an instructor.");
    if (!Number.isInteger(vehicleId)) throw new HttpError(400, "Select a vehicle.");

    const slot = SLOT_BY_KEY.get(slotKey(body.slot ?? ""));
    if (!slot) throw new HttpError(400, "Select a valid time slot (9 am to 7 pm).");

    const stage = String(body.stage ?? existing?.stage ?? "Learning").trim() || "Learning";
    const sessionsDone = wholeNumber(body.sessionsDone, existing?.sessions_done ?? 0, "Sessions done must be a whole number.");
    const totalSessions = wholeNumber(body.totalSessions, existing?.total_sessions ?? 15, "Total sessions must be a whole number.");
    const totalFee = wholeNumber(body.totalFee, existing?.total_fee ?? 0, "Total fee must be a whole number.");
    const paidFee = wholeNumber(body.paidFee, existing?.paid_fee ?? 0, "Paid fee must be a whole number.");

    if (totalSessions < 1) throw new HttpError(400, "Total sessions must be at least 1.");
    if (sessionsDone < 0) throw new HttpError(400, "Sessions done can't be negative.");
    if (totalSessions < sessionsDone) throw new HttpError(400, "Total sessions can't be less than sessions already done.");
    if (totalFee < 0 || paidFee < 0) throw new HttpError(400, "Fees can't be negative.");
    if (paidFee > totalFee) throw new HttpError(400, "Paid fee can't be more than the total fee.");

    return { name, dob, gender, licenseNo, instructorId, vehicleId, slot, enrolledOn,
             stage, sessionsDone, totalSessions, totalFee, paidFee };
}

// The instructor / vehicle must exist and not be soft-deleted.
// `keepId`: on edit, an already-assigned one that was removed later may stay.
function requireUsable(table, label, id, keepId) {
    const row = db.prepare(`SELECT status FROM ${table} WHERE id = ?`).get(id);
    if (!row) throw new HttpError(400, `The selected ${label} doesn't exist.`);
    if (row.status === "deleted" && id !== keepId) {
        throw new HttpError(400, `That ${label} has been removed. Choose another one.`);
    }
}

// A clash = another ACTIVE student has a class on one of `dates`, in the same slot,
// with the same instructor or the same vehicle.
function requireNoClash(slot, instructorId, vehicleId, ownId, dates) {
    if (!dates.length) return;
    const marks = dates.map(() => "?").join(",");
    const clash = db
        .prepare(
            `SELECT s.name, s.instructor_id, b.date FROM bookings b
             JOIN students s ON s.id = b.studentId
             WHERE s.status = 'active' AND s.id != ? AND b.slot = ?
               AND (s.instructor_id = ? OR s.vehicle_id = ?)
               AND b.date IN (${marks})
             ORDER BY b.date LIMIT 1`
        )
        .get(ownId, slot, instructorId, vehicleId, ...dates);
    if (clash) {
        const what = clash.instructor_id === instructorId ? "instructor" : "vehicle";
        throw new HttpError(409, `${clash.name} already has the ${slot} slot on ${clash.date} with the same ${what}.`);
    }
}

function guard(fn) {
    try {
        return fn();
    } catch (err) {
        if (/UNIQUE constraint failed: students\.license_no/.test(err.message)) {
            throw new HttpError(409, "A student with this application number already exists.");
        }
        throw err;
    }
}

// on every server start: give any active student with no classes their schedule
(function backfillBookings() {
    const today = todayString();
    const missing = db
        .prepare(
            `SELECT id, slot, enrolled_on, total_sessions, sessions_done FROM students
             WHERE status = 'active' AND id NOT IN (SELECT studentId FROM bookings)`
        )
        .all();
    transaction(() => {
        for (const st of missing) {
            const need = st.total_sessions - st.sessions_done;
            if (need > 0) {
                scheduleBookings(st.id, st.slot, st.enrolled_on > today ? st.enrolled_on : today, need);
            }
        }
    });
    if (missing.length) console.log(`Backfilled classes for ${missing.length} student(s).`);
})();

module.exports = async function students(req, res, parts) {
    const [idPart, sub] = parts;

    // /api/students
    if (!idPart) {
        if (req.method === "GET") {
            const rows = db.prepare("SELECT * FROM students ORDER BY id").all();
            return sendJson(res, 200, rows.map(toStudent));
        }
        if (req.method === "POST") {
            const s = parseStudent(await readJson(req), null);
            requireUsable("instructors", "instructor", s.instructorId, null);
            requireUsable("vehicles", "vehicle", s.vehicleId, null);
            const newId = guard(() =>
                transaction(() => {
                    requireNoClash(s.slot, s.instructorId, s.vehicleId, 0,
                    classDates(s.enrolledOn, s.totalSessions - s.sessionsDone));
                    const result = db
                        .prepare(
                            `INSERT INTO students (name, dob, gender, license_no, instructor_id, vehicle_id,
                                slot, enrolled_on, stage, sessions_done, total_sessions, total_fee, paid_fee)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                        )
                        .run(s.name, s.dob, s.gender, s.licenseNo, s.instructorId, s.vehicleId,
                             s.slot, s.enrolledOn, s.stage, s.sessionsDone, s.totalSessions, s.totalFee, s.paidFee);
                    const studentId = Number(result.lastInsertRowid);
                    scheduleBookings(studentId, s.slot, s.enrolledOn, s.totalSessions - s.sessionsDone);
                    return studentId;
                })
            );
            return sendJson(res, 201, toStudent(byId(newId)));
        }
        throw new HttpError(405, "Method not allowed.");
    }

    // /api/students/:id...
    const id = Number(idPart);
    if (!Number.isInteger(id)) throw new HttpError(404, "Not found.");
    const row = byId(id);
    if (!row) throw new HttpError(404, "Student not found.");

    if (!sub) {
        if (req.method === "GET") return sendJson(res, 200, toStudent(row));

        if (req.method === "PUT") {
            const s = parseStudent(await readJson(req), row);
            requireUsable("instructors", "instructor", s.instructorId, row.instructor_id);
            requireUsable("vehicles", "vehicle", s.vehicleId, row.vehicle_id);
            guard(() =>
                transaction(() => {
                        if (row.status === "active") {
                            const today = todayString();
                            const scheduleChanged = s.slot !== row.slot || s.enrolledOn !== row.enrolled_on ||
                                s.totalSessions !== row.total_sessions || s.sessionsDone !== row.sessions_done;
                            let dates;
                            if (scheduleChanged) {
                                // the dates rebuildBookings is about to create
                                const kept = Number(db.prepare(
                                "SELECT COUNT(*) AS n FROM bookings WHERE studentId = ? AND date <= ? AND status = 'scheduled'").get(id, today).n);
                                dates = classDates(s.enrolledOn > today ? s.enrolledOn : today,
                                                s.totalSessions - s.sessionsDone - kept);
                            } else {
                                // same classes, but maybe a new instructor or vehicle
                                dates = db.prepare("SELECT date FROM bookings WHERE studentId = ? AND date > ?")
                                        .all(id, today).map((r) => r.date);
                            }
                            requireNoClash(s.slot, s.instructorId, s.vehicleId, id, dates);
                        }

                    db.prepare(
                        `UPDATE students SET name = ?, dob = ?, gender = ?, license_no = ?, instructor_id = ?,
                            vehicle_id = ?, slot = ?, enrolled_on = ?, stage = ?, sessions_done = ?,
                            total_sessions = ?, total_fee = ?, paid_fee = ? WHERE id = ?`
                    ).run(s.name, s.dob, s.gender, s.licenseNo, s.instructorId, s.vehicleId, s.slot,
                          s.enrolledOn, s.stage, s.sessionsDone, s.totalSessions, s.totalFee, s.paidFee, id);
                    if (s.slot !== row.slot || s.enrolledOn !== row.enrolled_on ||
                        s.totalSessions !== row.total_sessions || s.sessionsDone !== row.sessions_done) {
                        rebuildBookings(id, s);
                    }
                })
            );
            return sendJson(res, 200, toStudent(byId(id)));
        }

        if (req.method === "DELETE") {
            const files = collectFiles("student", id);
            transaction(() => {
                db.prepare("DELETE FROM bookings WHERE studentId = ?").run(id);
                db.prepare("DELETE FROM documents WHERE owner_type = 'student' AND owner_id = ?").run(id);
                db.prepare("DELETE FROM students WHERE id = ?").run(id);
            });
            deleteFiles(files);
            return sendJson(res, 200, { ok: true });
        }
        throw new HttpError(405, "Method not allowed.");
    }

    // /api/students/:id/status
    if (sub === "status" && req.method === "PATCH") {
        const { status } = await readJson(req);
        if (status !== "active" && status !== "deleted") {
            throw new HttpError(400, "Status must be 'active' or 'deleted'.");
        }
        if (status === "active" && row.status !== "active") {
            // restoring must obey the same rules as creating
            for (const [table, label, ref] of [["instructors", "instructor", row.instructor_id],
                                               ["vehicles", "vehicle", row.vehicle_id]]) {
                const r = db.prepare(`SELECT status FROM ${table} WHERE id = ?`).get(ref);
                if (!r || r.status === "deleted") {
                    throw new HttpError(409, `Can't restore: this student's ${label} has been removed. Restore the ${label} first or edit the student.`);
                }
            }
            const futureDates = db.prepare("SELECT date FROM bookings WHERE studentId = ? AND date > ?")
                    .all(id, todayString()).map((r) => r.date);
                    requireNoClash(row.slot, row.instructor_id, row.vehicle_id, id, futureDates);
                }
        db.prepare("UPDATE students SET status = ? WHERE id = ?").run(status, id);
        return sendJson(res, 200, toStudent(byId(id)));
    }

    throw new HttpError(404, "Not found.");
};