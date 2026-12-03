// Demo data. Run with the server running:  node backend/seed.js
// It refuses to run if any data already exists, so it can't mix into real records.
const BASE = "http://127.0.0.1:3000";

async function api(method, path, body) {
    const res = await fetch(BASE + path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${data.error || "failed"}`);
    return data;
}

const pad = (n) => String(n).padStart(2, "0");
function daysAgo(n) {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

(async () => {
    const existing = await Promise.all(["vehicles", "instructors", "students"].map((r) => api("GET", "/api/" + r)));
    if (existing.some((list) => list.length)) {
        console.log("Data already exists. Seed cancelled. (Delete data\\dsms.db to start fresh.)");
        return;
    }

    const creta = await api("POST", "/api/vehicles", { name: "Creta", regNo: "KA 01 AB 1234" });
    const city = await api("POST", "/api/vehicles", { name: "City", regNo: "KA 02 CD 5678" });
    const swift = await api("POST", "/api/vehicles", { name: "Swift", regNo: "KA 03 EF 9012" });

    const ramesh = await api("POST", "/api/instructors", { name: "Ramesh", idNo: "INS-001", vehicleIds: [creta.id] });
    const suresh = await api("POST", "/api/instructors", { name: "Suresh", idNo: "INS-002", vehicleIds: [city.id] });
    const lakshmi = await api("POST", "/api/instructors", { name: "Lakshmi", idNo: "INS-003", vehicleIds: [swift.id] });

    // [name, dob, gender, application no, instructor, vehicle, slot, days since enrolment, sessions, fee, paid]
    const rows = [
        ["Muzafar", "2001-03-14", "Male",   "DL-2026-001", ramesh,  creta, "9 am - 10 am",  5, 15, 6000, 6000],
        ["Muskan",  "2004-07-21", "Female", "DL-2026-002", suresh,  city,  "9 am - 10 am",  3, 15, 6000, 3000],
        ["Rahul",   "1998-11-02", "Male",   "DL-2026-003", ramesh,  creta, "11 am - 12 pm", 2, 20, 8000, 2000],
        ["Ananya",  "2000-01-30", "Female", "DL-2026-004", suresh,  city,  "5 pm - 6 pm",   4, 15, 6000, 6000],
        ["Kiran",   "1995-09-09", "Male",   "DL-2026-005", lakshmi, swift, "10 am - 11 am", 1, 15, 6000, 1500],
        ["Dev",     "1999-05-18", "Male",   "DL-2026-006", lakshmi, swift, "2 pm - 3 pm",   6, 15, 6000, 6000],
        ["Meera",   "2002-12-25", "Female", "DL-2026-007", ramesh,  creta, "3 pm - 4 pm",   6, 15, 6000, 4000]
    ];

    for (const [name, dob, gender, licenseNo, ins, veh, slot, ago, totalSessions, totalFee, paidFee] of rows) {
        const s = await api("POST", "/api/students", {
            name, dob, gender, licenseNo,
            instructorId: ins.id, vehicleId: veh.id,
            slot, enrolledOn: daysAgo(ago),
            totalSessions, totalFee, paidFee
        });
        if (name === "Dev" || name === "Meera") {
            await api("PATCH", `/api/students/${s.id}/status`, { status: "deleted" });
        }
        console.log("added student:", name);
    }
    console.log("Done. 3 vehicles, 3 instructors, 5 active students, 2 deleted students.");
})().catch((err) => {
    console.error("Seed failed:", err.message);
});