const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { handleApi } = require("./api");
const { sendJson } = require("./http");
const { serveUpload } = require("./uploads");

const PORT = 3000;
const FRONTEND_DIR = path.resolve(__dirname, "..", "frontend");

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".pdf": "application/pdf"
};

const server = http.createServer((req, res) => {
    let pathname;
    try {
        pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    } catch {
        return sendJson(res, 400, { error: "Bad request" });
    }

    if (pathname === "/api" || pathname.startsWith("/api/")) {
        return handleApi(req, res, pathname);
    }

    // uploaded documents and photos: use the raw (still-encoded) path
    const rawPath = new URL(req.url, "http://localhost").pathname;
    if (rawPath.startsWith("/uploads/")) {
        return serveUpload(req, res, rawPath);
    }
    
    if (pathname === "/") {
        res.writeHead(302, { Location: "/home.html" });
        return res.end();
    }

    // serve files from frontend/ only, never anything outside it
    const filePath = path.resolve(FRONTEND_DIR, "." + pathname);
    if (!filePath.startsWith(FRONTEND_DIR + path.sep)) {
        return sendJson(res, 403, { error: "Forbidden" });
    }

    fs.readFile(filePath, (err, content) => {
        if (err) return sendJson(res, 404, { error: "Not found" });
        const type = MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
        res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
        res.end(content);
    });
});

server.on("error", err => {
    if (err.code === "EADDRINUSE") {
        console.error(`Port ${PORT} is already in use. Close the other DSMS window and try again.`);
    } else {
        console.error(err);
    }
    process.exit(1);
});

// 127.0.0.1 means only this computer can open it, not others on the network
server.listen(PORT, "127.0.0.1", () => {
    console.log(`Driving School system running at http://localhost:${PORT}`);
    console.log("Keep this window open while using it. Close it to stop.");
});