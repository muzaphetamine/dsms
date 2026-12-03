const fs = require("node:fs");
const path = require("node:path");
const { db, DATA_DIR } = require("./db");
const { HttpError, sendJson } = require("./http");

const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const MAX_BYTES = 5 * 1024 * 1024; // 5 MB
const MIME = { jpg: "image/jpeg", png: "image/png", pdf: "application/pdf" };

const OWNERS = {
    vehicles: { type: "vehicle", table: "vehicles", folder: "vehicles" },
    instructors: { type: "instructor", table: "instructors", folder: "instructors" },
    students: { type: "student", table: "students", folder: "students" }
};

// ---------- helpers ----------

// Safe to use as part of a Windows file name; never empty-dots, never a path.
function safeName(text, max = 50) {
    return String(text ?? "")
        .replace(/[\u0000-\u001f\\/:*?"<>|]/g, " ")
        .replace(/\s+/g, " ")
        .replace(/^[\s.]+|[\s.]+$/g, "")
        .slice(0, max)
        .replace(/[\s.]+$/g, "");
}

// The real file type comes from the file's first bytes, never from what the client claims.
function detectType(buf) {
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
    if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
    if (buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
    return null;
}

function fileType(buf, allowed) {
    if (!buf.length) throw new HttpError(400, "No file was received.");
    const ext = detectType(buf);
    if (!ext || !allowed.includes(ext)) {
        throw new HttpError(400, allowed.includes("pdf") ? "Only JPG, PNG or PDF files are allowed." : "Photos must be JPG or PNG.");
    }
    return ext;
}

function readRaw(req, limit) {
    return new Promise((resolve, reject) => {
        const tooBig = () => new HttpError(413, "File is too large. The limit is 5 MB.");
        if (Number(req.headers["content-length"]) > limit) {
            req.resume();
            return reject(tooBig());
        }
        const chunks = [];
        let size = 0;
        let failed = false;
        req.on("data", (chunk) => {
            if (failed) return; // keep draining so the client can read our answer
            size += chunk.length;
            if (size > limit) {
                failed = true;
                chunks.length = 0;
                return reject(tooBig());
            }
            chunks.push(chunk);
        });
        req.on("end", () => { if (!failed) resolve(Buffer.concat(chunks)); });
        req.on("error", reject);
    });
}

const urlFor = (segments) => "/uploads/" + segments.map(encodeURIComponent).join("/");

// URL stored in the database -> real path on disk (null if it points outside uploads)
function diskPathFor(url) {
    if (typeof url !== "string" || !url.startsWith("/uploads/")) return null;
    let rel;
    try {
        rel = decodeURIComponent(url.slice("/uploads/".length).split("?")[0]);
    } catch {
        return null;
    }
    const full = path.resolve(UPLOAD_DIR, rel);
    return full.startsWith(UPLOAD_DIR + path.sep) ? full : null;
}

function removeFile(url) {
    const full = diskPathFor(url);
    if (!full) return;
    fs.rmSync(full, { force: true });
    const dir = path.dirname(full);
    if (dir !== UPLOAD_DIR && dir.startsWith(UPLOAD_DIR + path.sep)) {
        try { fs.rmdirSync(dir); } catch { /* not empty: fine */ }
    }
}

const samePath = (a, b) => String(a).toLowerCase() === String(b).toLowerCase(); // Windows ignores case

// data/uploads/students/Muzafar (3)/Muzafar - Aadhaar.jpg
function storeFile(owner, row, label, ext, buf) {
    const ownerName = safeName(row.name) || owner.type;
    const folder = `${ownerName} (${row.id})`;
    const fileName = `${ownerName} - ${label}.${ext}`;
    const dir = path.join(UPLOAD_DIR, owner.folder, folder);
    fs.mkdirSync(dir, { recursive: true });
    const full = path.join(dir, fileName);
    fs.writeFileSync(full + ".tmp", buf);
    fs.renameSync(full + ".tmp", full);
    return urlFor([owner.folder, folder, fileName]);
}

// ---------- used by the other routes when a record is deleted permanently ----------
function collectFiles(ownerType, id, photo) {
    const urls = db
        .prepare("SELECT file FROM documents WHERE owner_type = ? AND owner_id = ?")
        .all(ownerType, id)
        .map((r) => r.file);
    if (photo) urls.push(photo);
    return urls;
}

function deleteFiles(urls) {
    for (const url of urls) removeFile(url);
}

// ---------- /api/uploads/:owner/:id/(photo|document) ----------
async function route(req, res, parts) {
    const [ownerKey, idPart, kind] = parts;
    const owner = OWNERS[ownerKey];
    const id = Number(idPart);
    if (!owner || !Number.isInteger(id) || (kind !== "photo" && kind !== "document")) {
        throw new HttpError(404, "Not found.");
    }
    const row = db.prepare(`SELECT * FROM ${owner.table} WHERE id = ?`).get(id);
    if (!row) throw new HttpError(404, "Record not found.");
    const query = new URL(req.url, "http://localhost").searchParams;

    if (kind === "photo") {
        if (owner.type === "student") {
            throw new HttpError(400, "Upload a student's photo as a document named Photo.");
        }
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
        const buf = await readRaw(req, MAX_BYTES);
        const ext = fileType(buf, ["jpg", "png"]);
        const url = storeFile(owner, row, "Photo", ext, buf);
        db.prepare(`UPDATE ${owner.table} SET photo = ? WHERE id = ?`).run(url, id);
        if (row.photo && !samePath(row.photo, url)) removeFile(row.photo);
        return sendJson(res, 201, { photo: url });
    }

    // document
    const label = safeName(query.get("name"), 40);
    if (!label) throw new HttpError(400, "Give the document a name, for example Aadhaar.");
    const findDoc = () =>
        db
            .prepare("SELECT id, file FROM documents WHERE owner_type = ? AND owner_id = ? AND name = ? COLLATE NOCASE")
            .get(owner.type, id, label);

    if (req.method === "DELETE") {
        const doc = findDoc();
        if (!doc) throw new HttpError(404, "Document not found.");
        db.prepare("DELETE FROM documents WHERE id = ?").run(doc.id);
        removeFile(doc.file);
        return sendJson(res, 200, { ok: true });
    }

    if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
    const buf = await readRaw(req, MAX_BYTES);
    const ext = fileType(buf, ["jpg", "png", "pdf"]);
    const url = storeFile(owner, row, label, ext, buf);
    const existing = findDoc(); // uploading the same name again replaces it
    if (existing) {
        db.prepare("UPDATE documents SET name = ?, file = ?, ext = ? WHERE id = ?").run(label, url, ext, existing.id);
        if (!samePath(existing.file, url)) removeFile(existing.file);
    } else {
        db.prepare("INSERT INTO documents (owner_type, owner_id, name, file, ext) VALUES (?, ?, ?, ?, ?)")
            .run(owner.type, id, label, url, ext);
    }
    return sendJson(res, 201, { name: label, file: url, ext });
}

// ---------- GET /uploads/... (called from server.js, outside /api) ----------
function serveUpload(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "Method not allowed." });
    const full = diskPathFor(pathname);
    const ext = full ? path.extname(full).slice(1).toLowerCase() : "";
    let stat = null;
    try { stat = full && MIME[ext] ? fs.statSync(full) : null; } catch { /* missing */ }
    if (!stat || !stat.isFile()) return sendJson(res, 404, { error: "File not found." });

    res.writeHead(200, {
        "Content-Type": MIME[ext],
        "Content-Length": stat.size,
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(path.basename(full))}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store"
    });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(full).on("error", () => res.destroy()).pipe(res);
}

module.exports = { route, serveUpload, collectFiles, deleteFiles, UPLOAD_DIR };
