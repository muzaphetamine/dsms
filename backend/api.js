const { HttpError, sendJson } = require("./http");

const routes = {
    vehicles: require("./routes/vehicles"),
    instructors: require("./routes/instructors"),
    students: require("./routes/students"),
    bookings: require("./routes/bookings"),
    uploads: require("./uploads").route
};

async function handleApi(req, res, pathname) {
    const parts = pathname.split("/").filter(Boolean); // ["api", "vehicles", "3", ...]
    const resource = parts[1];

    try {
        if (resource === "health") return sendJson(res, 200, { ok: true });

        const route = routes[resource];
        if (!route) throw new HttpError(404, "Not found.");
        await route(req, res, parts.slice(2));
    } catch (err) {
        if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
        console.error(err);
        sendJson(res, 500, { error: "Something went wrong on the server." });
    }
}

module.exports = { handleApi };