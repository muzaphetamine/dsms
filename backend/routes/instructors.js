const { db, transaction } = require("../db");
const { HttpError, sendJson, readJson } = require("../http");
const { collectFiles, deleteFiles } = require("../uploads");


const docsFor = db.prepare(
    "SELECT name, file, ext FROM documents WHERE owner_type = 'instructor' AND owner_id = ? ORDER BY id"
);
const vehicleIdsFor = db.prepare(
    "SELECT vehicle_id FROM instructor_vehicles WHERE instructor_id = ? ORDER BY vehicle_id"
);
const vehicleExists = db.prepare("SELECT 1 FROM vehicles WHERE id = ?");

function toInstructor(row) {
    return {
        id: row.id,
        name: row.name,
        idNo: row.id_no,
        photo: row.photo,
        status: row.status,
        vehicleIds: vehicleIdsFor.all(row.id).map((r) => r.vehicle_id),
        documents: docsFor.all(row.id)
    };
}

function parseInstructor(body) {
    const name = String(body.name ?? "").trim();
    const idNo = String(body.idNo ?? "").trim().toUpperCase();
    if (!name) throw new HttpError(400, "Enter the instructor name.");
    if (!idNo) throw new HttpError(400, "Enter the instructor ID number.");
    const photo = typeof body.photo === "string" ? body.photo : null; // null = keep existing
    return { name, idNo, photo };
}

// undefined = "not sent, leave the links alone"; otherwise a clean list of valid ids
function parseVehicleIds(value) {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) throw new HttpError(400, "vehicleIds must be a list.");
    const ids = [...new Set(value.map(Number))];
    for (const id of ids) {
        if (!Number.isInteger(id) || !vehicleExists.get(id)) {
            throw new HttpError(400, "One of the selected vehicles doesn't exist.");
        }
    }
    return ids;
}

// Call inside a transaction
function setVehicles(instructorId, vehicleIds) {
    db.prepare("DELETE FROM instructor_vehicles WHERE instructor_id = ?").run(instructorId);
    const link = db.prepare(
        "INSERT INTO instructor_vehicles (instructor_id, vehicle_id) VALUES (?, ?)"
    );
    for (const vid of vehicleIds) link.run(instructorId, vid);
}

function guard(fn) {
    try {
        return fn();
    } catch (err) {
        if (/UNIQUE constraint failed: instructors\.id_no/.test(err.message)) {
            throw new HttpError(409, "An instructor with this ID number already exists.");
        }
        if (/FOREIGN KEY constraint failed/.test(err.message)) {
            throw new HttpError(409, "This instructor is still linked to students, so they can't be removed.");
        }
        throw err;
    }
}

module.exports = async function instructors(req, res, parts) {
    const [idPart, sub] = parts;

    // /api/instructors
    if (!idPart) {
        if (req.method === "GET") {
            const rows = db.prepare("SELECT * FROM instructors ORDER BY id").all();
            return sendJson(res, 200, rows.map(toInstructor));
        }
        if (req.method === "POST") {
            const body = await readJson(req);
            const ins = parseInstructor(body);
            const vehicleIds = parseVehicleIds(body.vehicleIds) ?? [];
            const newId = guard(() =>
                transaction(() => {
                    const result = db
                        .prepare("INSERT INTO instructors (name, id_no, photo) VALUES (?, ?, ?)")
                        .run(ins.name, ins.idNo, ins.photo ?? "");
                    const id = Number(result.lastInsertRowid);
                    setVehicles(id, vehicleIds);
                    return id;
                })
            );
            const row = db.prepare("SELECT * FROM instructors WHERE id = ?").get(newId);
            return sendJson(res, 201, toInstructor(row));
        }
        throw new HttpError(405, "Method not allowed.");
    }

    // /api/instructors/:id...
    const id = Number(idPart);
    if (!Number.isInteger(id)) throw new HttpError(404, "Not found.");
    const row = db.prepare("SELECT * FROM instructors WHERE id = ?").get(id);
    if (!row) throw new HttpError(404, "Instructor not found.");

    if (!sub) {
        if (req.method === "GET") return sendJson(res, 200, toInstructor(row));

        if (req.method === "PUT") {
            const body = await readJson(req);
            const ins = parseInstructor(body);
            const vehicleIds = parseVehicleIds(body.vehicleIds);
            guard(() =>
                transaction(() => {
                    db.prepare("UPDATE instructors SET name = ?, id_no = ?, photo = ? WHERE id = ?")
                        .run(ins.name, ins.idNo, ins.photo ?? row.photo, id);
                    if (vehicleIds !== undefined) setVehicles(id, vehicleIds);
                })
            );
            const updated = db.prepare("SELECT * FROM instructors WHERE id = ?").get(id);
            return sendJson(res, 200, toInstructor(updated));
        }

        const files = collectFiles("instructor", id, row.photo);
        if (req.method === "DELETE") {
            // documents first; if students still reference the instructor the whole thing rolls back
            guard(() =>
                transaction(() => {
                    db.prepare("DELETE FROM documents WHERE owner_type = 'instructor' AND owner_id = ?").run(id);
                    db.prepare("DELETE FROM instructors WHERE id = ?").run(id);
                })
            );
            deleteFiles(files);
            return sendJson(res, 200, { ok: true });
        }
        throw new HttpError(405, "Method not allowed.");
    }

    // /api/instructors/:id/status
    if (sub === "status" && req.method === "PATCH") {
        const { status } = await readJson(req);
        if (status !== "active" && status !== "deleted") {
            throw new HttpError(400, "Status must be 'active' or 'deleted'.");
        }
        db.prepare("UPDATE instructors SET status = ? WHERE id = ?").run(status, id);
        return sendJson(res, 200, toInstructor({ ...row, status }));
    }

    throw new HttpError(404, "Not found.");
};