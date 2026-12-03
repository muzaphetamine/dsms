/* js/api.js: the only file the pages use to touch data.
   The data now lives on the server (SQLite). This file keeps a copy in memory so the
   pages can still read it directly: getVehicles(), getStudent(id), and so on. */

const vehicles = [];
const instructors = [];
const students = [];

/* ---------- talking to the server ---------- */

async function apiRequest(method, url, options = {}) {
    const init = { method, headers: {} };
    if (options.json !== undefined) {
        init.headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(options.json);
    } else if (options.file) {
        init.body = options.file; // raw file bytes
    }

    let res;
    try {
        res = await fetch(url, init);
    } catch {
        throw new Error("Can't reach the server. Is the DSMS window still open?");
    }
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    if (!res.ok) throw new Error(data?.error || `Server error (${res.status}).`);
    return data;
}

async function loadAll() {
    const [v, i, s] = await Promise.all([
        apiRequest("GET", "/api/vehicles"),
        apiRequest("GET", "/api/instructors"),
        apiRequest("GET", "/api/students")
    ]);
    vehicles.splice(0, vehicles.length, ...v);
    instructors.splice(0, instructors.length, ...i);
    students.splice(0, students.length, ...s);
}

function showProblem(message) {
    const bar = document.createElement("div");
    bar.textContent = message;
    bar.style.cssText = "position:fixed;top:0;left:0;right:0;padding:12px;background:#b3261e;color:#fff;z-index:9999;text-align:center";
    document.body.appendChild(bar);
}

// Pages draw themselves after this: dataReady.then(render)
const dataReady = loadAll().catch(err => {
    showProblem(err.message);
    throw err;
});

function putInCache(list, record) {
    const existing = list.find(x => x.id === record.id);
    if (existing) Object.assign(existing, record); // keep the same object so pages holding it stay current
    else list.push(record);
}

function redrawPage() {
    if (typeof refreshPage === "function") refreshPage();
}

// A change the page already showed was refused by the server: say why, then show the truth.
async function syncFailed(err) {
    alert(err.message);
    try { await loadAll(); } catch { /* the banner/alert above is enough */ }
    redrawPage();
}

/* ---------- reading (instant, from memory) ---------- */

function getVehicles() { return vehicles; }
function getInstructors() { return instructors; }
function getStudents() { return students; }
function getStudent(id) { return students.find(s => s.id === id); }
function getInstructorById(id) { return instructors.find(i => i.id === id); }
function getVehicleById(id) { return vehicles.find(v => v.id === id); }

function getVehicleNamesFor(instructor) {
    return instructor.vehicleIds
        .map(id => getVehicleById(id))
        .filter(Boolean)
        .map(v => v.name);
}

/* ---------- status and permanent delete ----------
   These show the change immediately, then confirm with the server.
   If the server refuses (for example a vehicle still used by students), the page is
   put back to the real state and the reason is shown. */

function changeStatus(path, list, id, status) {
    const item = list.find(x => x.id === id);
    if (!item) return;
    item.status = status;
    apiRequest("PATCH", `/api/${path}/${id}/status`, { json: { status } })
        .then(fresh => putInCache(list, fresh))
        .catch(syncFailed);
}

function removeFromList(path, list, id) {
    const i = list.findIndex(x => x.id === id);
    if (i === -1) return;
    list.splice(i, 1);
    apiRequest("DELETE", `/api/${path}/${id}`)
        .then(loadAll) // links and documents may have changed on the server
        .then(redrawPage)
        .catch(syncFailed);
}

function updateVehicleStatus(id, status) { changeStatus("vehicles", vehicles, id, status); }
function updateInstructorStatus(id, status) { changeStatus("instructors", instructors, id, status); }
function updateStudentStatus(id, status) { changeStatus("students", students, id, status); }

function removeVehicle(id) { removeFromList("vehicles", vehicles, id); }
function removeInstructor(id) { removeFromList("instructors", instructors, id); }
function removeStudent(id) { removeFromList("students", students, id); }

/* ---------- add / edit (used by the forms, which wait for these) ----------
   Step 1 saves the record as JSON. Step 2 uploads any photo and documents as real files.
   Both throw an Error with the server's message if something is refused. */

async function uploadExtras(path, id, { photoFile, docs }) {
    const problems = [];
    if (photoFile) {
        try {
            await apiRequest("POST", `/api/uploads/${path}/${id}/photo`, { file: photoFile });
        } catch (err) {
            problems.push(`Photo: ${err.message}`);
        }
    }
    for (const d of docs || []) {
        try {
            await apiRequest("POST", `/api/uploads/${path}/${id}/document?name=${encodeURIComponent(d.name)}`, { file: d.file });
        } catch (err) {
            problems.push(`${d.name}: ${err.message}`);
        }
    }
    return problems;
}

async function finishSave(path, list, id, extras) {
    const problems = await uploadExtras(path, id, extras);
    const fresh = await apiRequest("GET", `/api/${path}/${id}`);
    putInCache(list, fresh);
    if (problems.length) {
        alert("The record was saved, but some files were not uploaded:\n" + problems.join("\n") +
              "\n\nOpen the record and add them again.");
    }
    return fresh;
}

const vehicleBody = d => ({ name: d.name, regNo: d.regNo });
const instructorBody = d => ({ name: d.name, idNo: d.idNo, vehicleIds: d.vehicleIds });
const studentBody = d => ({
    name: d.name, dob: d.dob, gender: d.gender, licenseNo: d.licenseNo,
    instructorId: d.instructorId, vehicleId: d.vehicleId, slot: d.slot, enrolledOn: d.enrolledOn,
    totalSessions: d.totalSessions, totalFee: d.totalFee, paidFee: d.paidFee
});

async function addVehicle({ photoFile, docs, ...data }) {
    const created = await apiRequest("POST", "/api/vehicles", { json: vehicleBody(data) });
    return finishSave("vehicles", vehicles, created.id, { photoFile, docs });
}
async function updateVehicle(id, { photoFile, docs, ...data }) {
    await apiRequest("PUT", `/api/vehicles/${id}`, { json: vehicleBody(data) });
    return finishSave("vehicles", vehicles, id, { photoFile, docs });
}

async function addInstructor({ photoFile, docs, ...data }) {
    const created = await apiRequest("POST", "/api/instructors", { json: instructorBody(data) });
    return finishSave("instructors", instructors, created.id, { photoFile, docs });
}
async function updateInstructor(id, { photoFile, docs, ...data }) {
    await apiRequest("PUT", `/api/instructors/${id}`, { json: instructorBody(data) });
    return finishSave("instructors", instructors, id, { photoFile, docs });
}

async function addStudent({ docs, ...data }) {
    const created = await apiRequest("POST", "/api/students", { json: studentBody(data) });
    return finishSave("students", students, created.id, { docs });
}
async function updateStudent(id, { docs, ...data }) {
    await apiRequest("PUT", `/api/students/${id}`, { json: studentBody(data) });
    return finishSave("students", students, id, { docs });
}

// For the upload row on a student's page: pass the File object itself, not a data URL.
async function addStudentDocument(studentId, name, file) {
    return finishSave("students", students, studentId, { docs: [{ name, file }] });
}