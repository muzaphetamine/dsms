class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function sendJson(res, status, body) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
}

function readJson(req, limit = 1024 * 1024) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        let tooBig = false;

        req.on("data", chunk => {
            size += chunk.length;
            if (size > limit) tooBig = true;
            else chunks.push(chunk);
        });
        req.on("end", () => {
            if (tooBig) return reject(new HttpError(413, "Request is too large."));
            if (!chunks.length) return resolve({});
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
                reject(new HttpError(400, "Invalid JSON."));
            }
        });
        req.on("error", reject);
    });
}

module.exports = { HttpError, sendJson, readJson };