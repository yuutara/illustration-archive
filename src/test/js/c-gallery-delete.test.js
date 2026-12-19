const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { motionStub } = require("./helpers/motion");

/*
 * The hand-off between the delete confirmation (c-delete.js) and the gallery (c-gallery.js): after a delete the
 * gallery decides where the keyboard focus goes. Both real scripts run on the real data layer over a small fake DOM.
 */
const dir = path.resolve(__dirname, "../../main/resources/static/c");
const sources = ["commands.js", "archive-client.js", "c-gallery.js", "c-delete.js"].map((f) => readFileSync(path.join(dir, f), "utf8"));

// Simple selectors only: "#id", ".cls", "tag", "tag.cls", and comma lists. Anything else (descendant, :hover) never matches.
function matchesOne(node, selector) {
    const m = /^([a-z][\w-]*)?((?:[.#][\w-]+)*)$/i.exec(selector.trim());
    if (!m) return false;
    if (m[1] && node.tagName !== m[1].toUpperCase()) return false;
    return (m[2].match(/[.#][\w-]+/g) || []).every((p) => (p[0] === "#" ? node.id === p.slice(1) : node.classList.contains(p.slice(1))));
}

let doc = null;

class Element {
    constructor(tag = "div", id = null) {
        this.tagName = tag.toUpperCase();
        this.id = id;
        this.children = [];
        this.parent = null;
        this.listeners = new Map();
        this.attributes = new Map();
        this.className = "";
        this.textContent = "";
        this.hidden = false;
        this.disabled = false;
        this.inert = false;
        this.dataset = {};
        this.clientWidth = 0;
        this.clientHeight = 0;
        const styles = {};
        this.style = { setProperty: (k, v) => { styles[k] = v; } };
        this.classList = {
            add: (n) => { if (!this.classList.contains(n)) this.className = (this.className + " " + n).trim(); },
            remove: (n) => { this.className = this.className.split(" ").filter((c) => c && c !== n).join(" "); },
            toggle: (n, on = !this.classList.contains(n)) => { (on ? this.classList.add : this.classList.remove)(n); return on; },
            contains: (n) => this.className.split(" ").includes(n)
        };
    }
    get isConnected() {
        let n = this;
        while (n.parent) n = n.parent;
        return n === doc.body || n.rooted === true;
    }
    get firstChild() { return this.children[0] || null; }
    get firstElementChild() { return this.children[0] || null; }
    // A tiny, flat parser: every opening tag becomes a child of this node, keeping its class and id
    set innerHTML(html) {
        this.children.forEach((c) => { c.parent = null; });
        this.children = [];
        for (const [, tag, attrs] of String(html).matchAll(/<([a-zA-Z][\w-]*)([^>]*)>/g)) {
            const child = doc.createElement(tag);
            const cls = /class="([^"]*)"/.exec(attrs);
            if (cls) child.className = cls[1];
            const id = /id="([^"]*)"/.exec(attrs);
            if (id) child.id = id[1];
            this.appendChild(child);
        }
    }
    appendChild(child) { child.remove(); child.parent = this; this.children.push(child); return child; }
    prepend(child) { child.remove(); child.parent = this; this.children.unshift(child); return child; }
    append(...nodes) { nodes.forEach((n) => (typeof n === "string" ? (this.textContent += n) : this.appendChild(n))); }
    remove() { if (this.parent) { this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; } }
    contains(other) { for (let n = other; n; n = n.parent) if (n === this) return true; return false; }
    matches(selector) { return selector.split(",").some((s) => matchesOne(this, s)); }
    closest(selector) { for (let n = this; n; n = n.parent) if (n.matches(selector)) return n; return null; }
    querySelectorAll(selector) {
        const out = [];
        const walk = (n) => n.children.forEach((c) => { if (c.matches(selector)) out.push(c); walk(c); });
        walk(this);
        return out;
    }
    // Missing parts of the static page are not under test: hand back a detached stand-in instead of null.
    // The card's video really is optional, so that one answers as a browser would
    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || (selector === ".piece-video" ? null : doc.createElement("span"));
    }
    get src() { return this.getAttribute("src"); }
    set src(url) { this.setAttribute("src", url); }
    pause() { this.paused = true; }
    play() { this.paused = false; return Promise.resolve(); }
    load() { this.loads = (this.loads || 0) + 1; }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    removeAttribute(name) { this.attributes.delete(name); }
    addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]); }
    removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type)||[]).filter(f=>f!==fn)); }
    dispatch(type, init = {}) {
        const e = { target: this, key: "", preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...init };
        (this.listeners.get(type) || []).forEach((fn) => fn(e));
        return e;
    }
    click() { return this.disabled ? null : this.dispatch("click"); }
    // As in a browser: hiding an element does not move the focus away from it, and blur() hands it back to <body>
    focus() { doc.activeElement = this; }
    blur() { if (doc.activeElement === this) doc.activeElement = doc.body; }
    scrollIntoView() {}
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 }; }
    getAnimations() { return []; }
}

class FakeImage {
    set src(url) { this._src = url; setImmediate(() => { this.naturalWidth = 600; this.naturalHeight = 800; this.onload?.(); }); }
    get src() { return this._src; }
}

const STATIC_IDS = ["masthead", "wall", "wall-status", "wall-status-text", "wall-retry", "wall-more", "empty", "empty-import",
    "no-match", "no-match-title", "no-match-text", "no-match-clear", "count-all", "q", "toast", "theme-toggle", "help-open", "shortcuts", "shortcuts-close",
    "viewer", "sv-canvas", "sv-img", "sv-video", "sv-notice", "sv-prev", "sv-next", "sv-back", "sv-zoom", "sv-info-toggle", "sv-edit-toggle",
    "sv-more", "sv-menu", "sv-original", "sv-source", "sv-fit", "sv-actual", "sv-delete", "sv-title", "sv-by", "sv-pages",
    "sv-num", "sv-pos", "sv-info",
    "select-toggle", "batchbar", "bb-count", "bb-all", "bb-edit", "bb-done",
    "clear-tags-dialog", "clear-tags-detail", "clear-tags-cancel", "clear-tags-ok",
    "delete-confirm", "del-dialog", "del-title", "del-cover", "del-thumb", "del-name", "del-meta", "del-text", "del-draft",
    "del-status", "del-ok", "del-cancel"];

const settle = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

function setup(responses, { search = "" } = {}) {
    const ids = {};
    doc = {
        activeElement: null,
        listeners: new Map(),
        createElement: (tag) => new Element(tag),
        getElementById: (id) => ids[id] || null,
        querySelectorAll: (selector) => doc.body.querySelectorAll(selector),
        addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]); },
        documentElement: Object.assign(new Element("html"), { dataset: { mode: "light" } })
    };
    doc.body = new Element("body");
    doc.body.rooted = true;
    doc.activeElement = doc.body;
    STATIC_IDS.forEach((id) => { ids[id] = doc.body.appendChild(new Element(id.match(/-(ok|cancel|clear|import|more|delete)$/) ? "button" : "div", id)); });
    ["shortcuts", "viewer", "sv-menu", "delete-confirm", "empty", "no-match"].forEach((id) => { ids[id].hidden = true; });
    // Keep the dialog's real nesting, which the focus hand-off depends on
    ids["delete-confirm"].appendChild(ids["del-dialog"]);
    ["del-title", "del-cover", "del-name", "del-meta", "del-text", "del-draft", "del-status", "del-ok", "del-cancel"]
        .forEach((id) => ids["del-dialog"].appendChild(ids[id]));
    ids["no-match"].appendChild(ids["no-match-clear"]);
    ids["empty"].appendChild(ids["empty-import"]);
    ids["sv-menu"].appendChild(ids["sv-delete"]);

    const requests = [];
    const toasts = [];
    const timer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; };
    const window = { addEventListener() {}, scrollY: 0, scrollTo() {}, innerWidth: 1400, innerHeight: 900, CTheme: { get: () => "light", set() {} }, CMotion: motionStub() };
    const context = {
        window, document: doc, console, URLSearchParams, AbortController, Image: FakeImage, Element,
        location: { search },
        setTimeout: timer, clearTimeout,
        requestAnimationFrame: (fn) => timer(fn, 0),
        IntersectionObserver: class { observe() {} },
        ResizeObserver: class { observe() {} },
        fetch: async (url, init = {}) => {
            const key = init.method && init.method !== "GET" ? `${init.method} ${url}` : url;
            requests.push(key);
            let reply = responses[key];
            if (typeof reply === "function") reply = reply();
            if (reply === 204) return { ok: true, status: 204, json: async () => { throw new SyntaxError("no body"); } };
            if (typeof reply === "number") return { ok: false, status: reply, json: async () => ({}) };
            if (!reply) return { ok: false, status: 404, json: async () => ({}) };
            return { ok: true, status: 200, json: async () => reply };
        }
    };
    vm.createContext(context);
    vm.runInContext(sources[0], context);
    vm.runInContext(sources[1], context);
    window.CFilters = { renderSummary() {}, cancelPendingSearch() {}, closePicker() {}, isPickerOpen: () => false };
    window.CEditor = { isOpen: () => false, isConfirming: () => false, isSaving: () => false, isDirty: () => false,
        editingId: () => null, requestLeave: async () => true, close() {}, open() {} };
    vm.runInContext(sources[2], context);
    window.GalleryApi.toast = (t) => toasts.push(t);
    vm.runInContext(sources[3], context);
    const key = (target, k, modifiers = {}) => (doc.listeners.get("keydown") || []).forEach((fn) => fn({
        key: k, target, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault() {}, stopPropagation() {}, ...modifiers
    }));
    return { ids, requests, toasts, doc, key, window, Archive: window.Archive, Gallery: window.GalleryApi };
}

const item = (id) => ({ id, title: `Work ${id}`, author: null, coverAssetId: id * 10, coverMimeType: "image/png", assetCount: 1,
    createdAt: "2026-10-28T10:00:00", assets: [{ id: id * 10, mimeType: "image/png", sortOrder: 0 }] });

/** A server whose list (optionally filtered by ?q=) shrinks when a DELETE succeeds. */
function library(ids, { match = () => true } = {}) {
    const rows = ids.map(item);
    const page = (filter) => () => {
        const hits = rows.filter(filter);
        return { page: 0, size: 30, totalElements: hits.length, totalPages: 1, items: hits };
    };
    const responses = {
        "/api/illustrations?page=0&size=30": page(() => true),
        "/api/illustrations?page=0&size=30&q=keep": page(match),
        "/api/illustrations?page=0&size=1": () => ({ page: 0, size: 1, totalElements: rows.length, totalPages: 1, items: [] })
    };
    ids.forEach((id) => {
        responses[`DELETE /api/illustrations/${id}`] = () => { rows.splice(rows.findIndex((r) => r.id === id), 1); return 204; };
    });
    return responses;
}

const card = (env, id) => env.Gallery.pieces.get(id);
const cardButton = (env, id) => card(env, id).querySelector(".piece-open");
const videosOn = (env, id) => card(env, id).querySelectorAll("video");

// Saved X animated GIFs: a library of MP4 works next to a still one
function videoLibrary(ids, { match = () => true } = {}) {
    const responses = library(ids, { match });
    const asVideo = (row) => (row.id === 1 ? row : { ...row, coverMimeType: "video/mp4", assets: [{ id: row.id * 10, mimeType: "video/mp4", sortOrder: 0 }] });
    for (const key of ["/api/illustrations?page=0&size=30", "/api/illustrations?page=0&size=30&q=keep"]) {
        const plain = responses[key];
        responses[key] = () => { const page = plain(); return { ...page, items: page.items.map(asVideo) }; };
    }
    return responses;
}

function assertReleased(video) {
    assert.equal(video.paused, true, "stopped");
    assert.equal(video.getAttribute("src"), null, "no longer pointing at the file");
    assert.ok(video.loads >= 1, "load() has to run for the browser to drop the resource");
}

async function deleteFromWall(env, id) {
    const button = cardButton(env, id);
    button.focus();
    env.key(button, "Delete");
    assert.equal(env.ids["delete-confirm"].hidden, false, "Delete on a focused card opens the confirmation");
    assert.equal(env.doc.activeElement, env.ids["del-cancel"]);
    env.ids["del-ok"].click();
    assert.equal(env.ids["del-ok"].disabled, true, "locked while deleting");
    await settle();
    assert.equal(env.ids["delete-confirm"].hidden, true);
}

test("loading the next page keeps existing cards attached, focus and selection intact", async () => {
    const initial = Array.from({ length: 30 }, (_, i) => item(i + 1));
    const env = setup({
        "/api/illustrations?page=0&size=30": { page: 0, size: 30, totalElements: 32, items: initial },
        "/api/illustrations?page=1&size=30": { page: 1, size: 30, totalElements: 32, items: [item(31), item(32)] },
        "/api/illustrations?page=0&size=30&q=keep": { page: 0, size: 30, totalElements: 1, items: [item(32)] }
    });
    await env.Archive.loadMore(); // joins the initial in-flight request
    const first = card(env, 1);
    const firstColumn = first.parent;
    const button = cardButton(env, 1);
    env.ids["select-toggle"].click();
    button.click();
    button.focus();
    assert.equal(await env.Archive.loadMore(), true);
    assert.equal(first.parent, firstColumn, "the existing column was not rebuilt");
    assert.equal(env.doc.activeElement, button);
    assert.equal(first.querySelector(".piece-check").getAttribute("aria-pressed"), "true");
    assert.equal(card(env, 32).querySelector(".piece-check").getAttribute("aria-pressed"), "false");
    assert.equal(env.ids.wall.querySelectorAll(".piece").length, 32);
    await env.Archive.setQuery({ q: "keep" });
    await settle();
    assert.deepEqual(env.ids.wall.querySelectorAll(".piece").map((card) => Number(card.dataset.id)), [32]);
    assert.equal(env.Gallery.state.selected.size, 0);
});

test("deleting a focused card from the wall moves the focus to the next card, or the previous one at the end", async () => {
    const env = setup(library([3, 2, 1]));
    await settle();
    assert.equal(env.Archive.works.length, 3);

    await deleteFromWall(env, 2);
    assert.equal(env.Archive.listed(2), false);
    assert.equal(env.doc.activeElement, cardButton(env, 1), "the next card takes the deleted card's place and the focus");
    assert.equal(env.Gallery.state.focusId, 1);

    await deleteFromWall(env, 1);
    assert.equal(env.doc.activeElement, cardButton(env, 3), "no next card: the previous one gets the focus");
    assert.equal(env.requests.filter((r) => r.startsWith("DELETE")).length, 2);
});

test("deleting the only match of a search moves the focus to Clear all conditions", async () => {
    const env = setup(library([3, 2, 1], { match: (r) => r.id === 2 }), { search: "?q=keep" });
    await settle();
    assert.equal(env.Archive.works.length, 1);
    await deleteFromWall(env, 2);
    await settle();
    assert.equal(env.ids["no-match"].hidden, false);
    assert.equal(env.doc.activeElement, env.ids["no-match-clear"]);
    assert.equal(env.Archive.query().q, "keep", "the search is kept");
});

test("deleting the last work in the library moves the focus to the empty gallery's import button", async () => {
    const env = setup(library([1]));
    await settle();
    await deleteFromWall(env, 1);
    assert.equal(env.ids["empty"].hidden, false);
    assert.equal(env.doc.activeElement, env.ids["empty-import"]);
});

test("cancelling from the wall sends nothing and returns the focus to the same card", async () => {
    const env = setup(library([3, 2, 1]));
    await settle();
    const button = cardButton(env, 2);
    button.focus();
    env.key(button, "Delete");
    env.ids["del-cancel"].click();
    assert.equal(env.ids["delete-confirm"].hidden, true);
    assert.equal(env.doc.activeElement, button);
    assert.equal(env.Archive.listed(2), true);
    assert.equal(env.requests.filter((r) => r.startsWith("DELETE")).length, 0);
});

test("deleting from the viewer closes it and focuses the card that took the work's place", async () => {
    const env = setup(library([3, 2, 1]));
    await settle();
    cardButton(env, 3).click();
    assert.equal(env.ids["viewer"].hidden, false);
    env.key(env.ids["viewer"], "Delete");
    assert.equal(env.ids["delete-confirm"].hidden, false);
    assert.equal(env.ids["viewer"].inert, true);
    env.ids["del-ok"].click();
    await settle();
    assert.equal(env.ids["viewer"].hidden, true, "back in the gallery");
    assert.equal(env.Gallery.isViewerOpen(), false);
    assert.equal(env.doc.activeElement, cardButton(env, 2));
});

test("leaving the viewer with the info panel open does not leave the panel showing, at zero width, on the next work", async () => {
    const env = setup(library([3, 2, 1]));
    await settle();
    cardButton(env, 3).click();
    env.ids["sv-info-toggle"].click();
    assert.equal(env.ids["sv-info"].hidden, false);
    env.ids["sv-back"].click();
    await settle();
    assert.equal(env.ids.viewer.hidden, true);
    cardButton(env, 2).click();
    assert.equal(env.ids["sv-info"].hidden, true, "a new viewer starts with the panel closed");
    assert.equal(env.ids["sv-info-toggle"].getAttribute("aria-pressed"), "false");
    env.ids["sv-info-toggle"].click();
    assert.equal(env.ids["sv-info"].hidden, false, "and the first click opens it");
});

/* ---------------- 选择模式 ---------------- */

const selected = (env) => [...env.Gallery.state.selected].sort((a, b) => a - b);
const openSpy = (env) => {
    const opened = [];
    env.window.CBatch = { open: (ids) => opened.push(ids), isOpen: () => false, close() {} };
    return opened;
};

test("in selection mode a click selects instead of opening the viewer, and the bar counts what is selected", async () => {
    const env = setup(library([3, 2, 1]));
    await settle();
    assert.equal(env.ids.batchbar.hidden, true);
    env.ids["select-toggle"].click();
    assert.equal(env.ids.batchbar.hidden, false);
    assert.equal(env.ids["bb-count"].textContent, "点击作品进行选择");
    assert.equal(env.ids["bb-edit"].disabled, true);
    cardButton(env, 2).click();
    cardButton(env, 1).click();
    assert.equal(env.ids.viewer.hidden, true);
    assert.deepEqual(selected(env), [1, 2]);
    assert.equal(env.ids["bb-count"].textContent, "已选 2 件");
    assert.equal(env.ids["bb-edit"].disabled, false);
    assert.ok(card(env, 2).classList.contains("is-selected"));
    cardButton(env, 2).click();
    assert.deepEqual(selected(env), [1]);
    env.ids["bb-done"].click();
    assert.equal(env.ids.batchbar.hidden, true);
    assert.deepEqual(selected(env), []);
    assert.ok(!card(env, 1).classList.contains("is-selected"));
    cardButton(env, 1).click();
    assert.equal(env.ids.viewer.hidden, false, "outside selection mode a click opens the viewer again");
});

test("Ctrl + click starts a selection and Shift + click extends it along the current order", async () => {
    const env = setup(library([5, 4, 3, 2, 1]));
    await settle();
    cardButton(env, 4).dispatch("click", { ctrlKey: true });
    assert.equal(env.ids.batchbar.hidden, false);
    cardButton(env, 2).dispatch("click", { shiftKey: true });
    assert.deepEqual(selected(env), [2, 3, 4]);
    cardButton(env, 5).dispatch("click", { shiftKey: true });
    assert.deepEqual(selected(env), [4, 5], "the range is measured from the same starting work");
});

test("the keyboard selects everything loaded, toggles with Enter, opens the panel with E and leaves with Esc", async () => {
    const env = setup(library([3, 2, 1]));
    const opened = openSpy(env);
    await settle();
    env.key(env.doc.body, "a", { ctrlKey: true });
    assert.deepEqual(selected(env), [1, 2, 3]);
    assert.equal(env.ids["bb-all"].textContent, "取消全选");
    const button = cardButton(env, 2);
    button.focus();
    env.key(button, "Enter");
    assert.deepEqual(selected(env), [1, 3]);
    assert.equal(env.ids.viewer.hidden, true);
    env.key(button, "e");
    assert.deepEqual(opened.map((ids) => [...ids].sort()), [[1, 3]]);
    env.key(button, "Escape");
    assert.equal(env.ids.batchbar.hidden, true);
    assert.deepEqual(selected(env), []);
});

test("Delete never removes a selection; it explains that deleting is one work at a time", async () => {
    const env = setup(library([3, 2, 1]));
    await settle();
    env.key(env.doc.body, "a", { ctrlKey: true });
    const button = cardButton(env, 2);
    button.focus();
    env.key(button, "Delete");
    assert.equal(env.ids["delete-confirm"].hidden, true);
    assert.match(env.ids.toast.textContent, /不包含删除/);
    assert.ok(!env.requests.some((r) => r.startsWith("DELETE")));
});

test("changing the query ends selection mode: works out of sight cannot stay selected", async () => {
    const env = setup(library([3, 2, 1], { match: (row) => row.id === 3 }));
    await settle();
    env.key(env.doc.body, "a", { ctrlKey: true });
    await env.Archive.setQuery({ q: "keep" });
    await settle();
    assert.equal(env.ids.batchbar.hidden, true);
    assert.deepEqual(selected(env), []);
});

test("a work that leaves the results drops out of the selection; the rest stay selected", async () => {
    const responses = library([3, 2, 1]);
    const env = setup(responses);
    await settle();
    env.key(env.doc.body, "a", { ctrlKey: true });
    responses["/api/illustrations?page=0&size=30"] = () => ({ page: 0, size: 30, totalElements: 2, totalPages: 1, items: [item(3), item(1)] });
    await env.Archive.refreshLoaded();
    await settle();
    assert.deepEqual(selected(env), [1, 3]);
    assert.equal(env.ids["bb-count"].textContent, "已选 2 件");
});

test("however often the wall is redrawn, a video work has one video element", async () => {
    const env = setup(videoLibrary([2, 1]));
    await settle();
    assert.equal(videosOn(env, 2).length, 1);
    const video = videosOn(env, 2)[0];
    assert.equal(video.getAttribute("src"), "/api/assets/20/content");

    env.Gallery.renderWall();
    env.Gallery.renderWall();
    assert.equal(videosOn(env, 2).length, 1);
    assert.equal(videosOn(env, 2)[0], video, "the same element: its first frame does not have to load again");
    assert.equal(video.loads, undefined);
    assert.equal(videosOn(env, 1).length, 0, "still images have none");
});

test("a video that drops out of the results lets go of the file, and comes back when the work does", async () => {
    const env = setup(videoLibrary([3, 2, 1], { match: (row) => row.id !== 2 }));
    await settle();
    const video = videosOn(env, 2)[0];

    env.Archive.setQuery({ q: "keep" });
    await settle();
    assertReleased(video);
    assert.equal(videosOn(env, 2).length, 0);
    assert.equal(videosOn(env, 3).length, 1, "works still on the wall keep theirs");

    env.Archive.setQuery({});
    await settle();
    assert.equal(videosOn(env, 2).length, 1);
    assert.equal(videosOn(env, 2)[0].getAttribute("src"), "/api/assets/20/content");
});

test("deleting a video work releases its video", async () => {
    const env = setup(videoLibrary([3, 2]));
    await settle();
    const video = videosOn(env, 3)[0];
    await deleteFromWall(env, 3);
    assertReleased(video);
});

test("leaving the viewer stops the video and releases it", async () => {
    const env = setup(videoLibrary([2, 1]));
    await settle();
    env.Gallery.openViewer(2);
    await settle();
    const video = env.ids["sv-video"];
    assert.equal(video.hidden, false);
    assert.equal(video.getAttribute("src"), "/api/assets/20/content");

    env.ids["sv-back"].click();
    await settle();
    assert.equal(video.hidden, true);
    assertReleased(video);
});

test("artwork brightness no longer changes badge material", async () => {
    const env = setup(library([2, 1]));
    await settle();
    const tone = (id, value) => { env.Archive.get(id).pages[0].tone = value; };
    tone(1, "#f4f1ea");
    tone(2, "#3a4a6b");
    env.Gallery.renderWall();
    assert.equal(card(env, 1).classList.contains("is-bright"), false);
    assert.equal(card(env, 2).classList.contains("is-bright"), false);
    tone(1, "#20242a");
    tone(2, null);
    env.Gallery.renderWall();
    assert.equal(card(env, 1).classList.contains("is-bright"), false);
    assert.equal(card(env, 2).classList.contains("is-bright"), false, "no tone yet means no mark");
});

test("LG3 work commands distinguish desktop soft-delete, server single permanent, and native media shortcuts",async()=>{
    const env=setup(library([1,2]));await settle();
    const C=env.window.CCommands,work=env.Archive.get(1),card=env.Gallery.pieces.get(1);
    const ctx={scene:'gallery',anchor:card,card,work,page:work.pages[0]};
    const allowed=(id)=>C.commands.get(id).visible(ctx);
    assert.equal(allowed('work.trash'),false);assert.equal(allowed('work.permanent'),true);
    assert.equal(allowed('media.reveal'),false);assert.equal(allowed('media.original'),true);
    env.window.UiCapabilities={desktop:true};env.window.iaDesktop=()=>{};
    assert.equal(allowed('work.trash'),true);assert.equal(allowed('work.permanent'),false);
    assert.equal(allowed('media.reveal'),true);assert.equal(allowed('media.original'),false);
    assert.equal(C.execute('work.permanent',ctx),false);assert.ok(!env.requests.some(x=>x.startsWith('DELETE')));
    let copies=0,saves=0;
    env.window.CImageMenu={copyImage:id=>{assert.equal(id,10);copies++;},saveImage:()=>saves++};
    const press=(key,c=ctx)=>C.dispatch({key,ctrlKey:true,preventDefault(){}},c);
    assert.ok(press('c'));assert.ok(press('s'));assert.deepEqual([copies,saves],[1,1]);
    assert.equal(press('c',{...ctx,page:{assetId:10,video:true}}),false);
    assert.equal(press('s',{...ctx,card:null}),false);
    env.window.getSelection=()=>'原文';assert.equal(press('c'),false);assert.equal(press('s'),false);
    assert.deepEqual([copies,saves],[1,1]);
    assert.ok(C.execute('work.trash',ctx));
    assert.equal(env.ids['delete-confirm'].hidden,false);
    assert.ok(!env.requests.some(x=>x.startsWith('DELETE')),'command opens confirmation; no write on entry');
});

test("LG3 removing all tags requires in-app confirmation, keeps implicit Enter safe and writes exactly the tag patch",async()=>{
    const env=setup(library([1]));await settle();
    const A=env.Archive,C=env.window.CCommands,work=A.get(1),anchor=cardButton(env,1);
    const ctx={scene:'gallery',work,anchor};
    const ids=env.ids, dialog=ids['clear-tags-dialog'];
    const cancel=ids['clear-tags-cancel'], ok=ids['clear-tags-ok'];
    dialog.showModal=()=>{dialog.open=true;};dialog.close=()=>{dialog.open=false;};
    const calls=[],writes=[];
    let finish;
    A.loadDetail=async()=>{calls.push('detail');return {tags:[{id:9}],title:'Work 1'};};
    A.saveWork=(id,patch)=>{writes.push([id,JSON.stringify(patch)]);return new Promise(r=>{finish=r;});};
    env.window.CEditor.isSaving=()=>true;assert.equal(C.execute('work.clearTags',ctx),false);
    env.window.CEditor.isSaving=()=>false;env.window.CEditor.requestLeave=async()=>false;
    C.execute('work.clearTags',ctx);await settle();assert.deepEqual(calls,[]);
    env.window.CEditor.requestLeave=async()=>true;
    const open=async()=>{C.execute('work.clearTags',ctx);await settle();assert.equal(dialog.open,true);};
    await open();assert.equal(calls[0],'detail');
    assert.match(ids['clear-tags-detail'].textContent,/Work 1.*1 个标签.*作品本身不会删除/);
    assert.equal(env.doc.activeElement,cancel);
    env.key(cancel,'Enter');await settle();assert.deepEqual(writes,[]);
    assert.equal(dialog.dispatch('cancel').defaultPrevented,true);await settle();
    assert.equal(dialog.open,false);assert.equal(env.doc.activeElement,anchor);assert.deepEqual(writes,[]);
    await open();cancel.click();await settle();assert.equal(dialog.open,false);assert.deepEqual(writes,[]);
    await open();ok.click();ok.click();await settle();assert.deepEqual(writes,[[1,'{"tagIds":[]}']]);
    dialog.dispatch('cancel');assert.equal(dialog.open,true,'pending save is not dismissible');
    finish({});await settle();assert.equal(dialog.open,false);assert.equal(env.doc.activeElement,anchor);
    A.loadDetail=async()=>({tags:[]});C.execute('work.clearTags',ctx);await settle();assert.equal(writes.length,1);
});

test("LG3 E/Delete without focused work hint only on desktop, not in inputs, IME, selection text, or an existing modal", async()=>{
    const env=setup(library([1]));await settle();
    const msg=()=>env.ids['toast'].textContent;
    env.key(env.doc.body,'e');assert.equal(msg(),'');
    env.window.UiCapabilities={desktop:true};
    cardButton(env,1).focus();env.doc.body.focus();
    env.key(env.doc.body,'e');assert.match(msg(),/按 E 编辑/);assert.equal(env.Gallery.state.viewer,null);
    env.key(env.doc.body,'Delete');assert.match(msg(),/按 Delete 移入回收站/);assert.ok(env.ids['delete-confirm'].hidden);
    env.ids['toast'].textContent='';env.key(env.doc.createElement('input'),'Delete');env.key(env.doc.body,'e',{isComposing:true});
    env.window.getSelection=()=>'文字';env.key(env.doc.body,'Delete');assert.equal(msg(),'');
    env.window.getSelection=()=>'';env.ids['clear-tags-dialog'].open=true;env.key(env.doc.body,'Delete');assert.equal(msg(),'');
});

test("LG3 reveal command calls only the active asset id endpoint and ignores missing or invalid ids",async()=>{
    const responses=library([1]);responses['POST /api/desktop/assets/10/reveal']={opened:true};
    const env=setup(responses);await settle();
    const C=env.window.CCommands,work=env.Archive.get(1),ctx={scene:'gallery',work,page:work.pages[0]};
    assert.equal(C.execute('media.reveal',ctx),false,'plain server lacks Explorer');
    env.window.UiCapabilities={desktop:true};
    assert.equal(C.execute('media.reveal',{...ctx,page:null}),false);
    assert.equal(C.execute('media.reveal',{...ctx,page:{assetId:0}}),false);
    assert.equal(C.execute('media.reveal',ctx),true);await settle();
    assert.deepEqual(env.requests.filter(r=>r.includes('/reveal')),['POST /api/desktop/assets/10/reveal']);
});
