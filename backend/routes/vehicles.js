const { db , transaction} = require("../db");
const { HttpError, sendJson, readJson } = require("../http");
const { collectFiles, deleteFiles } = require("../uploads");


function normaliseReg(text) {
    const compact = text.toUpperCase().replace(/[\s-]/g, "");
    const m = compact.match(/^([A-Z]{2})(\d{2})([A-Z]{1,3})(\d{4})$/);
    return m ? `${m[1]} ${m[2]} ${m[3]} ${m[4]}` : null;
}

const docsFor = db.prepare(
    "SELECT name, file, ext FROM documents WHERE owner_type = 'vehicle' AND owner_id = ? ORDER BY id"
);

function toVehicle(row) {
    return {
        id: row.id,
        name: row.name,
        regNo: row.reg_no,
        photo: row.photo,
        status: row.status,
        documents: docsFor.all(row.id)
    };
}

function parseVehicle(body) {
    const name = String(body.name ?? "").trim();
    const regNo = normaliseReg(String(body.regNo ?? ""));
    if (!name) throw new HttpError(400, "Enter the vehicle name.");
    if (!regNo) throw new HttpError(400, "Registration number should look like KA 01 AB 1234.");
    const photo = typeof body.photo === "string" ? body.photo : null; // null = keep existing
    return { name, regNo, photo };
}


function guard(fn) {
    try {
        return fn();
    } catch (err) {
        if (/UNIQUE constraint failed: vehicles\.reg_no/.test(err.message)) {
            throw new HttpError(409, "A vehicle with this registration number already exists.");
        }
        if (/FOREIGN KEY constraint failed/.test(err.message)) {
            throw new HttpError(409, "This vehicle is still linked to students, so it can't be removed.");
        }
        throw err;
    }
}

module.exports = async function vehicles(req, res, parts) {
    const [idPart, sub] = parts;

    // /api/vehicles
    if (!idPart) {
        if (req.method === "GET") {
            const rows = db.prepare("SELECT * FROM vehicles ORDER BY id").all();
            return sendJson(res, 200, rows.map(toVehicle));
        }
        if (req.method === "POST") {
            const v = parseVehicle(await readJson(req));
            const result = guard(() =>
                db.prepare("INSERT INTO vehicles (name, reg_no, photo) VALUES (?, ?, ?)")
                    .run(v.name, v.regNo, v.photo ?? "")
            );
            const row = db.prepare("SELECT * FROM vehicles WHERE id = ?").get(Number(result.lastInsertRowid));
            return sendJson(res, 201, toVehicle(row));
        }
        throw new HttpError(405, "Method not allowed.");
    }

    // /api/vehicles/:id...
    const id = Number(idPart);
    if (!Number.isInteger(id)) throw new HttpError(404, "Not found.");
    const row = db.prepare("SELECT * FROM vehicles WHERE id = ?").get(id);
    if (!row) throw new HttpError(404, "Vehicle not found.");

    if (!sub) {
        if (req.method === "GET") return sendJson(res, 200, toVehicle(row));

        if (req.method === "PUT") {
            const v = parseVehicle(await readJson(req));
            guard(() =>
                db.prepare("UPDATE vehicles SET name = ?, reg_no = ?, photo = ? WHERE id = ?")
                    .run(v.name, v.regNo, v.photo ?? row.photo, id)
            );
            const updated = db.prepare("SELECT * FROM vehicles WHERE id = ?").get(id);
            return sendJson(res, 200, toVehicle(updated));
        }

        const files = collectFiles("vehicle", id, row.photo);
        if (req.method === "DELETE") {
            guard(() =>
                transaction(() => {
                    db.prepare("DELETE FROM documents WHERE owner_type = 'vehicle' AND owner_id = ?").run(id);
                    db.prepare("DELETE FROM vehicles WHERE id = ?").run(id);
                })
            );
            deleteFiles(files);
            return sendJson(res, 200, { ok: true });
        }
        throw new HttpError(405, "Method not allowed.");
    }

    // /api/vehicles/:id/status
    if (sub === "status" && req.method === "PATCH") {
        const { status } = await readJson(req);
        if (status !== "active" && status !== "deleted") {
            throw new HttpError(400, "Status must be 'active' or 'deleted'.");
        }
        db.prepare("UPDATE vehicles SET status = ? WHERE id = ?").run(status, id);
        return sendJson(res, 200, toVehicle({ ...row, status }));
    }

    throw new HttpError(404, "Not found.");
};