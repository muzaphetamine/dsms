const { db } = require("../db");
const { HttpError, sendJson } = require("../http");

module.exports = async function bookings(req, res, parts) {
    if (parts.length || req.method !== "GET") throw new HttpError(405, "Method not allowed.");

    const url = new URL(req.url, "http://localhost");
    const from = url.searchParams.get("from") || "0000-01-01";
    const to = url.searchParams.get("to") || "9999-12-31";

    const rows = db.prepare(
        `SELECT b.date, b.slot, b.status, s.id AS studentId, s.name AS studentName, s.vehicle_id AS vehicleId
         FROM bookings b JOIN students s ON s.id = b.studentId
         WHERE s.status = 'active' AND b.date >= ? AND b.date <= ?
         ORDER BY b.date, b.slot`
    ).all(from, to);

    const vehicleRow = db.prepare("SELECT * FROM vehicles WHERE id = ?");
    const out = rows.map((r) => {
        const v = vehicleRow.get(r.vehicleId) || {};
        const m = /^(\d+)\s*(am|pm)/i.exec(r.slot);
        return {
            date: r.date,
            hour: (Number(m[1]) % 12) + (m[2].toLowerCase() === "pm" ? 12 : 0),
            slot: r.slot,
            status: r.status,
            studentId: r.studentId,
            student: r.studentName,
            car: v.name || v.model || v.make || `Vehicle ${r.vehicleId}`
        };
    });
    sendJson(res, 200, out);
};