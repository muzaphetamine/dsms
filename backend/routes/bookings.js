const { db, transaction } = require("../db");
const { HttpError, sendJson, readJson } = require("../http");

// the next day after `dateStr` that is not a Sunday
function nextWorkingDay(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    let day = new Date(Date.UTC(y, m - 1, d));
    do {
        day = new Date(day.getTime() + 86400000);
    } while (day.getUTCDay() === 0);
    return day.toISOString().slice(0, 10);
}

module.exports = async function bookings(req, res, parts) {
    const [idPart] = parts;

    // GET /api/bookings?from=&to=
    if (!idPart) {
        if (req.method !== "GET") throw new HttpError(405, "Method not allowed.");

        const url = new URL(req.url, "http://localhost");
        const from = url.searchParams.get("from") || "0000-01-01";
        const to = url.searchParams.get("to") || "9999-12-31";

        const rows = db.prepare(
            `SELECT b.id, b.date, b.slot, b.status, s.id AS studentId, s.name AS studentName, s.vehicle_id AS vehicleId
             FROM bookings b JOIN students s ON s.id = b.studentId
             WHERE s.status = 'active' AND b.date >= ? AND b.date <= ?
             ORDER BY b.date, b.slot`
        ).all(from, to);

        const vehicleRow = db.prepare("SELECT * FROM vehicles WHERE id = ?");
        const out = rows.map((r) => {
            const v = vehicleRow.get(r.vehicleId) || {};
            const m = /^(\d+)\s*(am|pm)/i.exec(r.slot);
            return {
                id: r.id,
                date: r.date,
                hour: (Number(m[1]) % 12) + (m[2].toLowerCase() === "pm" ? 12 : 0),
                slot: r.slot,
                status: r.status,
                studentId: r.studentId,
                student: r.studentName,
                car: v.name || v.model || v.make || `Vehicle ${r.vehicleId}`
            };
        });
        return sendJson(res, 200, out);
    }

    // PATCH /api/bookings/:id   body: { status: "present" | "absent" }
    if (req.method !== "PATCH") throw new HttpError(405, "Method not allowed.");
    const id = Number(idPart);
    const booking = Number.isInteger(id) ? db.prepare("SELECT * FROM bookings WHERE id = ?").get(id) : null;
    if (!booking) throw new HttpError(404, "Class not found.");

    const { status } = await readJson(req);
    if (status !== "present" && status !== "absent") {
        throw new HttpError(400, "Status must be 'present' or 'absent'.");
    }
    if (booking.status !== "scheduled") throw new HttpError(409, "This class is already marked.");

    transaction(() => {
        db.prepare("UPDATE bookings SET status = ? WHERE id = ?").run(status, id);
        if (status === "present") {
            db.prepare("UPDATE students SET sessions_done = MIN(sessions_done + 1, total_sessions) WHERE id = ?")
              .run(booking.studentId);
        } else {
            // absent: add one class after the student's last class, same slot
            const last = db.prepare("SELECT MAX(date) AS d FROM bookings WHERE studentId = ?").get(booking.studentId).d;
            db.prepare("INSERT OR IGNORE INTO bookings (studentId, date, slot) VALUES (?, ?, ?)")
              .run(booking.studentId, nextWorkingDay(last), booking.slot);
        }
    });
    sendJson(res, 200, { ok: true });
};