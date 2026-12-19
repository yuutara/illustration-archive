const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { motionStub } = require("./helpers/motion");

const dir = path.resolve(__dirname, "../../main/resources/static/c");
const trashSource = readFileSync(path.join(dir, "c-trash.js"), "utf8");
const trashHtml = readFileSync(path.join(dir, "trash.html"), "utf8");

class Node {
    constructor(tag = "div", id = null) {
        this.tagName = tag.toUpperCase();
        this.id = id;
        this.children = [];
        this.listeners = new Map();
        this.attributes = new Map();
        this.dataset = {};
        this.style = {};
        this.className = "";
        this.textContent = "";
        this.hidden = false;
        this.disabled = false;
        this.classList = {
            add: (...names) => names.forEach((n) => { if (n && !this.classList.contains(n)) this.className = `${this.className} ${n}`.trim(); }),
            remove: (...names) => { this.className = this.className.split(" ").filter((c) => c && !names.includes(c)).join(" "); },
            toggle: (n, on) => { const next = on === undefined ? !this.classList.contains(n) : !!on; (next ? this.classList.add : this.classList.remove)(n); return next; },
            contains: (n) => this.className.split(" ").includes(n)
        };
    }
    appendChild(child) {
        if (child && child.tagName === "#FRAGMENT") {
            child.children.forEach((c) => this.appendChild(c));
            child.children = [];
            return child;
        }
        this.children.push(child);
        return child;
    }
    append(...nodes) { nodes.forEach((n) => this.appendChild(n)); }
    replaceChildren(...nodes) { this.children = []; nodes.forEach((n) => this.appendChild(n)); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k); }
    addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]); }
    dispatch(type, event = {}) {
        const e = { target: this, preventDefault() {}, stopPropagation() {}, ...event };
        (this.listeners.get(type) || []).forEach((fn) => fn(e));
        return e;
    }
    click() { return this.dispatch("click"); }
    focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
    pause() {}
    removeAttribute() {}
    load() {}
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    querySelectorAll(sel) {
        const wantClass = sel.startsWith(".") ? sel.slice(1) : null;
        const wantTag = !wantClass ? sel.toUpperCase() : null;
        const out = [];
        const walk = (node) => {
            for (const child of node.children) {
                if ((wantClass && child.classList.contains(wantClass)) || (wantTag && child.tagName === wantTag)) out.push(child);
                walk(child);
            }
        };
        walk(this);
        return out;
    }
    get text() { return [this.textContent, ...this.children.map((c) => c.text)].join(" ").trim(); }
}

const IDS = [
    "trash-count", "trash-select-page", "trash-empty-btn", "trash-note",
    "trash-loading", "trash-error", "trash-error-text", "trash-retry",
    "trash-empty", "trash-empty-title", "trash-empty-text", "trash-back-link",
    "trash-grid", "trash-pager", "trash-prev", "trash-next", "trash-page",
    "trash-bar", "trash-selected", "trash-clear-btn", "trash-restore-btn", "trash-purge-btn",
    "trash-confirm", "trash-confirm-title", "trash-confirm-text", "trash-confirm-error",
    "trash-confirm-cancel", "trash-confirm-ok", "toast", "theme-toggle"
];

const settle = () => new Promise((r) => setTimeout(r, 0)).then(() => new Promise((r) => setTimeout(r, 0)));

function setup({ desktop = true, handler, mode = "light" } = {}) {
    const document = { activeElement: null, listeners: new Map() };
    const make = (tag, id) => { const n = new Node(tag, id); n.ownerDocument = document; return n; };
    const ids = Object.fromEntries(IDS.map((id) => [id, make("div", id)]));
    ids["trash-confirm"].hidden = true;
    ids["trash-bar"].hidden = true;
    ids["theme-toggle"].appendChild(make("use", null));
    document.getElementById = (id) => ids[id];
    document.createElement = (tag) => make(tag, null);
    document.createDocumentFragment = () => make("#fragment", null);
    document.addEventListener = (type, fn) => document.listeners.set(type, [...(document.listeners.get(type) || []), fn]);

    const calls = [];
    let refreshedTrash = 0;
    const themeSets = [];
    const window = {
        UiCapabilities: { desktop },
        AppShell: { refreshTrash: () => { refreshedTrash++; } },
        CTheme: { get: () => mode, set: (next, from) => { mode = next; themeSets.push([next, from]); } },
        addEventListener() {},
        CMotion: { ...motionStub({ timer: () => 1, clear() { } }), reduced: () => false }
    };
    const context = {
        window, document, console, Date,
        setTimeout: () => 1, clearTimeout() {},
        fetch: async (url, init = {}) => {
            const req = { url, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null };
            calls.push(req);
            return handler(req);
        }
    };
    vm.createContext(context);
    vm.runInContext(readFileSync(path.join(dir, "commands.js"), "utf8"), context);
    vm.runInContext(trashSource, context);
    return { ids, calls, window, document, motion: window.CMotion, refreshedTrash: () => refreshedTrash, themeSets };
}

test("trash.html stays wired cleanly for desktop navigation", () => {
    assert.match(trashHtml, /href="\/c\/trash\.html" aria-current="page"/);
    assert.match(trashHtml, /src="c-trash\.js" defer/);
    assert.match(trashHtml, /role="alertdialog"/);
});

test("the theme button toggles light / dark and keeps its icon and pressed state in sync", () => {
    assert.match(trashHtml, /id="theme-toggle"[^>]*>\s*<svg class="icon" aria-hidden="true"><use href="#i-moon"\/>/);
    assert.match(trashHtml, /<symbol id="i-sun"/);

    const env = setup({ mode: "dark", handler: () => ({ ok: true, json: async () => ({ items: [], totalItems: 0, totalPages: 0 }) }) });
    const button = env.ids["theme-toggle"], icon = button.querySelector("use");
    assert.equal(button.getAttribute("aria-pressed"), "true", "a saved dark theme shows as pressed on load");
    assert.equal(icon.getAttribute("href"), "#i-sun");

    button.click();
    assert.deepEqual(env.themeSets, [["light", button]], "switches from the button so the reveal starts there");
    assert.equal(button.getAttribute("aria-pressed"), "false");
    assert.equal(icon.getAttribute("href"), "#i-moon");
    assert.equal(button.title, "切换到深色");
});

test("server mode shows desktop-only notice without calling /api/trash", async () => {
    const env = setup({ desktop: false, handler: () => { throw new Error("unexpected fetch"); } });
    await settle();
    assert.equal(env.calls.length, 0);
    assert.equal(env.ids["trash-empty"].hidden, false);
    assert.match(env.ids["trash-empty-title"].textContent, /桌面端/);
    assert.equal(env.ids["trash-back-link"].hidden, false);
});

test("desktop trash renders dates, restores selected works, and confirms permanent purge & empty separately", async () => {
    let items = [
        {
            id: 11, title: "星海", author: { id: 2, name: "画师A" }, coverAssetId: 101, coverMimeType: "image/png", assetCount: 2,
            trashedAt: "2026-10-01T00:00:00Z", purgeAt: "2026-10-31T00:00:00Z"
        },
        {
            id: 12, title: "动图", author: null, coverAssetId: 102, coverMimeType: "video/mp4", assetCount: 1,
            trashedAt: "2026-10-02T00:00:00Z", purgeAt: "2026-11-01T00:00:00Z"
        }
    ];
    const env = setup({
        desktop: true,
        handler: async (req) => {
            if (req.url.startsWith("/api/trash?")) {
                return { ok: true, status: 200, json: async () => ({ items, page: 0, size: 24, totalItems: items.length, totalPages: items.length ? 1 : 0, retentionDays: 30 }) };
            }
            if (req.url === "/api/trash/restore") {
                items = items.filter((i) => !req.body.ids.includes(i.id));
                return { ok: true, status: 200, json: async () => ({ requestedCount: req.body.ids.length, restoredCount: req.body.ids.length, restoredIds: req.body.ids }) };
            }
            if (req.url === "/api/trash/purge") {
                items = items.filter((i) => !req.body.ids.includes(i.id));
                return { ok: true, status: 200, json: async () => ({ requestedCount: req.body.ids.length, purgedCount: req.body.ids.length, purgedIds: req.body.ids, cleanedFiles: 1, pendingFileCleanups: 0 }) };
            }
            if (req.url === "/api/trash/purge-all") {
                const count = items.length;
                items = [];
                return { ok: true, status: 200, json: async () => ({ requestedCount: count, purgedCount: count, purgedIds: [12], cleanedFiles: 1, pendingFileCleanups: 0 }) };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        }
    });
    await settle();

    assert.equal(env.ids["trash-count"].textContent, "2 件");
    const cards = env.ids["trash-grid"].children;
    assert.equal(cards.length, 2);
    assert.match(cards[0].text, /删除于/);
    assert.match(cards[0].text, /自动清理/);
    assert.equal(cards[0].querySelectorAll("IMG").length, 1);
    assert.equal(cards[1].querySelectorAll("VIDEO").length, 1);

    // Multi-select item 11 and restore via toolbar
    cards[0].querySelector(".trash-check").click();
    assert.equal(env.ids["trash-bar"].hidden, false);
    assert.equal(env.ids["trash-selected"].textContent, "已选 1 件");
    env.ids["trash-restore-btn"].click();
    await settle();

    assert.deepEqual(env.calls.find((c) => c.url === "/api/trash/restore").body, { ids: [11] });
    assert.equal(env.ids["trash-grid"].children.length, 1);
    assert.equal(env.refreshedTrash(), 1);
    assert.match(env.ids["toast"].textContent, /已恢复 1 件作品/);

    // Selected permanent purge opens separate danger confirmation
    cardsNow(env)[0].querySelectorAll("BUTTON").find((b) => b.textContent === "永久删除…").click();
    assert.equal(env.ids["trash-confirm"].hidden, false);
    assert.match(env.ids["trash-confirm-title"].textContent, /永久删除这 1 件作品/);
    assert.equal(env.ids["trash-confirm-ok"].textContent, "永久删除");
    env.ids["trash-confirm-cancel"].click();
    assert.equal(env.ids["trash-confirm"].hidden, true);

    // Empty all trash has its own distinct confirmation & calls /api/trash/purge-all
    env.ids["trash-empty-btn"].click();
    assert.equal(env.ids["trash-confirm"].hidden, false);
    assert.match(env.ids["trash-confirm-title"].textContent, /清空回收站里的全部 1 件作品/);
    assert.equal(env.ids["trash-confirm-ok"].textContent, "清空回收站");
    env.motion.holds[0].onDone();
    await settle();

    assert.ok(env.calls.some((c) => c.url === "/api/trash/purge-all" && c.method === "POST"));
    assert.equal(env.ids["trash-empty"].hidden, false);
    assert.equal(env.refreshedTrash(), 2);
});

function cardsNow(env) {
    return env.ids["trash-grid"].children;
}

// D2：恢复 / 永久删除后，还在的卡片原样留下（图片不重新载入）；能播动画时离开的卡片原地淡出，其余从旧位置滑到新位置
async function trashWithTwo() {
    let items = [11, 12, 13].map((id) => ({ id, title: `作品${id}`, author: null, coverAssetId: id, coverMimeType: "image/png", assetCount: 1,
        trashedAt: "2026-10-01T00:00:00Z", purgeAt: "2026-10-31T00:00:00Z" }));
    const env = setup({
        handler: async (req) => {
            if (req.url.startsWith("/api/trash?")) return { ok: true, status: 200, json: async () => ({ items, totalItems: items.length, totalPages: 1, retentionDays: 30 }) };
            if (req.url === "/api/trash/restore") {
                items = items.filter((i) => !req.body.ids.includes(i.id));
                return { ok: true, status: 200, json: async () => ({ requestedCount: 1, restoredCount: 1, restoredIds: req.body.ids }) };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        }
    });
    await settle();
    return env;
}

test("restoring a work keeps the other cards as they are, without rebuilding them", async () => {
    const env = await trashWithTwo();
    const [, second, third] = cardsNow(env);
    cardsNow(env)[0].querySelectorAll("BUTTON").find((b) => b.textContent === "恢复").click();
    await settle();
    assert.equal(cardsNow(env).length, 2);
    assert.equal(cardsNow(env)[0], second, "the same card, so its image is not loaded again");
    assert.equal(cardsNow(env)[1], third);
    assert.equal(second.querySelector(".trash-check").textContent, "", "the check mark is drawn by the stylesheet");
});

test("where animations can play, the restored card fades out in place and the rest slide into the gap", async () => {
    const animations = [];
    const proto = Node.prototype;
    proto.animate = function (frames, options) { const a = { el: this, frames, options, onfinish: null }; animations.push(a); return a; };
    proto.remove = function () { const grid = this.ownerDocument.getElementById("trash-grid"); grid.children = grid.children.filter((c) => c !== this); };
    try {
        const env = await trashWithTwo();
        const grid = env.ids["trash-grid"];
        proto.getBoundingClientRect = function () { const i = grid.children.indexOf(this); return { left: 10 + Math.max(i, 0) * 220, top: 0, width: 200, height: 300 }; };
        const [first, second, third] = cardsNow(env);
        first.querySelectorAll("BUTTON").find((b) => b.textContent === "恢复").click();
        await settle();
        assert.deepEqual(cardsNow(env), [second, third, first], "the leaving card no longer holds a place in the order");
        const fade = animations.find((a) => a.el === first);
        assert.equal(fade.frames[1].opacity, 0);
        assert.deepEqual(animations.filter((a) => /translate\(/.test(String(a.frames[0].transform))).map((a) => a.el), [second, third]);
        assert.ok(animations.some((a) => a.el === env.ids["trash-count"]), "the count ticks to its new number");
        fade.onfinish();
        assert.deepEqual(cardsNow(env), [second, third]);
    } finally {
        delete proto.animate;
        delete proto.remove;
        delete proto.getBoundingClientRect;
    }
});

/*
 * V2 非对称长按确认：对话框里最后那颗按钮由 CMotion.hold 接管（按住约 1.2 秒才执行）。
 * 鼠标点一下（click 的 detail ≥ 1）不执行；读屏软件 / 脚本发出的 click（detail 为 0）照常执行；每次打开、关闭、失败都把蓄力清零
 */
test("the final purge button must be held: a quick mouse click does nothing, a completed hold purges", async () => {
    let fail = true;
    const env = setup({
        desktop: true,
        handler: async (req) => {
            if (req.url.startsWith("/api/trash?")) return { ok: true, status: 200, json: async () => ({ items: [{ id: 1, title: "一", author: null, coverAssetId: 1, coverMimeType: "image/png", assetCount: 1, trashedAt: "2026-10-01T00:00:00Z", purgeAt: "2026-10-31T00:00:00Z" }], page: 0, size: 24, totalItems: 1, totalPages: 1, retentionDays: 30 }) };
            if (req.url === "/api/trash/purge-all") {
                if (fail) { fail = false; return { ok: false, status: 500, json: async () => ({ message: "磁盘忙" }) }; }
                return { ok: true, status: 200, json: async () => ({ purgedCount: 1, pendingFileCleanups: 0 }) };
            }
            throw new Error("unexpected " + req.url);
        }
    });
    await settle();
    const [hold] = env.motion.holds;
    assert.equal(hold.btn, env.ids["trash-confirm-ok"], "the confirm button is the one held");
    assert.equal(hold.options, undefined, "default 1.2 s");
    const purges = () => env.calls.filter((c) => c.url === "/api/trash/purge-all").length;

    env.ids["trash-empty-btn"].click();
    const opened = hold.resets;
    assert.ok(opened >= 1, "opening starts from an empty bar");
    env.ids["trash-confirm-ok"].dispatch("click", { detail: 1 });
    await settle();
    env.ids["trash-confirm-ok"].click();
    await settle();
    assert.equal(purges(), 0, "neither a quick pointer click nor a keyboard click completes a hold");

    hold.onDone();
    await settle();
    assert.equal(purges(), 1);
    assert.equal(env.ids["trash-confirm-error"].hidden, false);
    assert.ok(hold.resets > opened, "a failed purge empties the bar so it can be held again");

    hold.onDone();
    await settle();
    assert.equal(purges(), 2);
    assert.equal(env.ids["trash-confirm"].hidden, true);
    assert.match(trashHtml, /id="trash-confirm-hint">按住右下角的按钮约 1 秒确认/);
    assert.match(trashHtml, /aria-describedby="trash-confirm-text trash-confirm-hint"/);
});
