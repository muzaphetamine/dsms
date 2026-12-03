(function () {
    const bell = document.getElementById("bell-btn");
    if (!bell) return;

    // ---------- styles ----------
    const css = document.createElement("style");
    css.textContent = `
        .att-badge { position:absolute; top:-4px; right:-4px; min-width:18px; height:18px; padding:0 4px;
            border-radius:9px; background:#ef4444; color:#fff; font-size:11px; line-height:18px;
            text-align:center; display:none; }
        #att-panel { position:fixed; top:70px; right:20px; width:340px; max-height:70vh; overflow-y:auto;
            background:#111827; border:1px solid #374151; border-radius:8px; padding:12px; z-index:1000;
            color:#e5e7eb; }
        #att-panel h4 { margin:0 0 10px; }
        .att-item { padding:10px 0; border-top:1px solid #374151; }
        .att-item p { margin:0 0 8px; }
        .att-item button { margin-right:8px; padding:4px 12px; border-radius:6px; border:1px solid #374151;
            background:transparent; color:#e5e7eb; cursor:pointer; }
        .att-item button[data-status="present"] { background:#16a34a; border-color:#16a34a; }
        .att-item button[data-status="absent"] { background:#dc2626; border-color:#dc2626; }
        .att-item button:disabled { opacity:.5; cursor:default; }
    `;
    document.head.appendChild(css);

    // ---------- elements ----------
    bell.style.position = "relative";
    const badge = document.createElement("span");
    badge.className = "att-badge";
    bell.appendChild(badge);

    const panel = document.createElement("div");
    panel.id = "att-panel";
    panel.hidden = true;
    document.body.appendChild(panel);

    // ---------- helpers ----------
    const pad = (n) => String(n).padStart(2, "0");
    const esc = (t) => String(t).replace(/[&<>"']/g, (c) =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const showDate = (iso) => { const [y, m, d] = iso.split("-"); return `${d}/${m}/${y}`; };

    let due = [];

    // classes that are over and still unmarked
    async function loadDue() {
        const now = new Date();
        const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
        const res = await fetch("/api/bookings?to=" + today);
        const list = await res.json();
        due = list.filter((b) => {
            if (b.status !== "scheduled") return false;
            const [y, m, d] = b.date.split("-").map(Number);
            return new Date(y, m - 1, d, b.hour + 1) <= now;
        });
        badge.textContent = due.length;
        badge.style.display = due.length ? "block" : "none";
        if (!panel.hidden) draw();
    }

    function draw() {
        if (!due.length) {
            panel.innerHTML = `<h4>Attendance</h4><p>Nothing to mark right now.</p>`;
            return;
        }
        panel.innerHTML = `<h4>Attendance</h4>` + due.map((b) => `
            <div class="att-item">
                <p>Did <b>${esc(b.student)}</b> attend ${esc(b.slot)} on ${showDate(b.date)}?</p>
                <button data-id="${b.id}" data-status="present">Present</button>
                <button data-id="${b.id}" data-status="absent">Absent</button>
            </div>`).join("");
    }

    async function mark(id, status, buttons) {
        buttons.forEach((b) => (b.disabled = true));
        const res = await fetch("/api/bookings/" + id, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status })
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            alert(err.error || "Could not save attendance.");
        }
        await loadDue();
        // reload the page's data so the progress bar and counts update
        if (typeof loadAll === "function" && typeof refreshPage === "function") {
            await loadAll();
            refreshPage();
        } else {
            location.reload();
        }
    }

    // ---------- events ----------
    bell.addEventListener("click", async (e) => {
        e.stopPropagation();
        panel.hidden = !panel.hidden;
        if (!panel.hidden) { await loadDue(); draw(); }
    });

    panel.addEventListener("click", (e) => {
        e.stopPropagation();
        const btn = e.target.closest("button[data-id]");
        if (!btn) return;
        const row = btn.closest(".att-item");
        mark(Number(btn.dataset.id), btn.dataset.status, [...row.querySelectorAll("button")]);
    });

    document.addEventListener("click", () => { panel.hidden = true; });

    loadDue();
    setInterval(loadDue, 60000);
})();