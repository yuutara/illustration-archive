const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = readFileSync(path.resolve(__dirname, "../../main/resources/static/c/shell.js"), "utf8");

class Element {
    constructor(found = {}) { this.found = found; }
    closest(selector) { return this.found[selector] || null; }
}

function shell({ host = true, selection = "", wall = null, stored = {}, reduced = false, badges = false, timers = null } = {}) {
    const calls = [];
    const listeners = {};
    const posted = [];
    const original = { style: {} };
    const badgeNodes = badges ? { "nav-inbox": { textContent: "" }, "nav-trash": { textContent: "" } } : {};
    const document = {
        querySelector: (selector) => (selector === ".wall-wrap" ? wall : null),
        getElementById: (id) => (id === "sv-original" ? original : (badgeNodes[id] || null)),
        addEventListener: (type, listener) => { listeners[type] = listener; }
    };
    const window = {
        UiCapabilities: { desktop: true },
        CTheme: { get: () => "dark" },
        CMotion: { reduced: () => reduced, roll: (node, text) => { node.textContent = text; } },
        CCommands: { typing: (target) => !!target?.closest("input, textarea") },
        getSelection: () => selection
    };
    if (host) window.iaDesktop = (action, value) => calls.push([action, value]);
    const sandbox = {
        window, document, Element, location: { origin: "http://127.0.0.1:47391" },
        fetch: async (url, options) => { posted.push([url, options]); return { ok: true, json: async () => ({ totalItems: 3 }) }; },
        matchMedia: () => ({ matches: reduced }),
        sessionStorage: { getItem: (key) => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } }
    };
    if (timers) {
        sandbox.setTimeout = timers.setTimeout;
        sandbox.clearTimeout = timers.clearTimeout;
    }
    vm.runInNewContext(source, sandbox);
    const fire = (type, event) => {
        let prevented = false;
        listeners[type]({ ...event, preventDefault: () => { prevented = true; } });
        return prevented;
    };
    return { calls, fire, original, posted, appShell: window.AppShell, badgeNodes };
}

const wall = () => {
    const played = [];
    return { played, animate: (frames, options) => played.push(options) };
};

const link = (href, attributes = {}) => {
    const url = new URL(href);
    return { href, origin: url.origin, protocol: url.protocol, hasAttribute: (name) => name in attributes };
};
const clickOn = (anchor) => ({ target: new Element({ "a[href]": anchor }) });

test("in the app window a web link goes to the default browser and the app's own links stay", () => {
    const { calls, fire } = shell();
    assert.equal(fire("click", clickOn(link("https://www.pixiv.net/artworks/1"))), true);
    assert.deepEqual(calls.at(-1), ["open", "https://www.pixiv.net/artworks/1"]);
    assert.equal(fire("click", clickOn(link("http://127.0.0.1:47391/c/x.html"))), false);
    assert.equal(calls.filter(([action]) => action === "open").length, 1);
});

test("in a plain browser only marked links go through the server, and nothing else changes", () => {
    const { posted, fire, original } = shell({ host: false });
    assert.equal(fire("click", clickOn(link("https://www.pixiv.net/artworks/1"))), false);
    assert.equal(fire("click", clickOn(link("https://x.com/a/status/1", { "data-external": "" }))), true);
    assert.equal(posted.length, 1);
    assert.equal(original.style.display, undefined);
});

test("browser shortcuts do nothing in the app window, and the ones the page uses still work", () => {
    const { fire } = shell();
    const key = (key, modifiers = {}) => fire("keydown", { key, ctrlKey: false, shiftKey: false, altKey: false, ...modifiers });
    for (const pressed of ["F5", "F12"]) assert.equal(key(pressed), true, pressed);
    for (const letter of ["f", "p", "r", "s", "u", "F"]) assert.equal(key(letter, { ctrlKey: true }), true, letter);
    assert.equal(key("I", { ctrlKey: true, shiftKey: true }), true);
    for (const letter of ["a", "c", "v", "x", "z"]) assert.equal(key(letter, { ctrlKey: true }), false, letter);
    for (const plain of ["a", "s", "e", "Delete", "Escape", "ArrowRight"]) assert.equal(key(plain), false, plain);
});

test("reserved browser defaults stay suppressed over inputs and selected text; editing chords are untouched", () => {
    const input = new Element({"input, textarea": {}});
    for (const [env, target] of [[shell(), input], [shell({selection:"原文"}), new Element()]]) {
        const key = (key, opts = {}) => env.fire("keydown", {key, target, ctrlKey:true, ...opts});
        for (const k of ["s","r","f","p","u"]) assert.equal(key(k), true, k);
        assert.equal(key("I", {shiftKey:true}), true);
        for (const k of ["a","c","v","x","z"]) assert.equal(key(k), false, k);
        assert.equal(key("s", {isComposing:true}), false);
        assert.equal(key("s", {altKey:true}), false);
    }
});

test("the right-click menu stays where copying and pasting need it", () => {
    assert.equal(shell().fire("contextmenu", { target: new Element() }), true);
    assert.equal(shell().fire("contextmenu", { target: new Element({ "input, textarea": {} }) }), false);
    assert.equal(shell({ selection: "こんにちは" }).fire("contextmenu", { target: new Element() }), false);
});

test("the window learns the theme, and the tab-only link is gone", () => {
    const { calls, original } = shell();
    assert.deepEqual(calls[0], ["theme", "dark"]);
    assert.doesNotMatch(readFileSync(path.resolve(__dirname, "../../main/resources/static/c/index.html"), "utf8"), /id="sv-original"/);
});

test("the window hears once that the first screen is ready", () => {
    const { calls, appShell } = shell();
    appShell.ready();
    appShell.ready();
    assert.equal(calls.filter(([action]) => action === "ready").length, 1);
});

test("the works settle in once per launch, not on every page change", () => {
    const stored = {};
    const first = wall();
    shell({ wall: first, stored }).appShell.ready();
    assert.equal(first.played.length, 1);

    const later = wall();
    shell({ wall: later, stored }).appShell.ready();
    assert.equal(later.played.length, 0);
});

test("reduced motion skips the settling but still reveals the window", () => {
    const works = wall();
    const { calls, appShell } = shell({ wall: works, reduced: true });
    appShell.ready();
    assert.equal(works.played.length, 0);
    assert.equal(calls.filter(([action]) => action === "ready").length, 1);
});

test("in a plain browser there is no window to tell", () => {
    const works = wall();
    shell({ host: false, wall: works }).appShell.ready();
    assert.equal(works.played.length, 0);
});

test("gallery page defers nav badge fetches until after ready and does not double fetch", () => {
    const scheduled = [];
    const cleared = new Set();
    let nextId = 1;
    const timers = {
        setTimeout: (fn, delay) => {
            const id = nextId++;
            scheduled.push({ id, fn, delay });
            return id;
        },
        clearTimeout: (id) => { cleared.add(id); }
    };
    const { posted, calls, appShell } = shell({ wall: wall(), badges: true, timers });
    assert.equal(posted.length, 0, "no badge requests before first screen ready");
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].delay, 1500);

    appShell.ready();
    assert.equal(calls.filter(([action]) => action === "ready").length, 1);
    assert.equal(posted.length, 0, "still deferred briefly after ready so gallery paints first");
    assert.equal(scheduled.length, 2);
    assert.equal(scheduled[1].delay, 120);

    scheduled[1].fn();
    assert.deepEqual(posted.map(([url]) => url), [
        "/api/x-import/inbox?page=0&size=1",
        "/api/trash?page=0&size=1"
    ]);
    assert.ok(cleared.has(scheduled[0].id), "fallback timer is cleared once badges run");

    scheduled[0].fn();
    assert.equal(posted.length, 2, "badges only auto-refresh once on startup");
});

test("non-gallery pages fetch nav badges immediately on load", () => {
    const { posted } = shell({ wall: null, badges: true });
    assert.deepEqual(posted.map(([url]) => url), [
        "/api/x-import/inbox?page=0&size=1",
        "/api/trash?page=0&size=1"
    ]);
});

test("non-empty trash polls through slow startup cleanup until purge finishes and clears stale count", async () => {
    const scheduled = [];
    let nextId = 1;
    const timers = {
        setTimeout: (fn, delay) => {
            const id = nextId++;
            scheduled.push({ id, fn, delay });
            return id;
        },
        clearTimeout: () => {}
    };
    let trashReads = 0;
    const badgeNodes = { "nav-inbox": { textContent: "" }, "nav-trash": { textContent: "" } };
    const document = {
        querySelector: (selector) => (selector === ".wall-wrap" ? wall() : null),
        getElementById: (id) => badgeNodes[id] || null,
        addEventListener: () => {}
    };
    const window = {
        UiCapabilities: { desktop: true },
        CTheme: { get: () => "dark" },
        CMotion: { reduced: () => false, roll: (node, text) => { node.textContent = text; } },
        getSelection: () => ""
    };
    vm.runInNewContext(source, {
        window, document, Element, location: { origin: "http://127.0.0.1:47391" },
        fetch: async (url) => {
            if (url.startsWith("/api/trash")) {
                trashReads++;
                // Read 1 (initial): pending, count=1 -> Read 2 (16s): still pending, count=1 -> Read 3 (18s): still pending, count=1 -> Read 4 (20s): done, count=0
                const done = trashReads >= 4;
                return { ok: true, json: async () => ({ totalItems: done ? 0 : 1, startupPurgePending: !done }) };
            }
            return { ok: true, json: async () => ({ totalItems: 0 }) };
        },
        matchMedia: () => ({ matches: false }),
        sessionStorage: { getItem: () => null, setItem: () => {} },
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout
    });

    window.AppShell.ready();
    const startupTimer = scheduled.find((t) => t.delay === 120);
    await startupTimer.fn();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(badgeNodes["nav-trash"].textContent, "1");
    assert.deepEqual(scheduled.slice(2).map((t) => t.delay), [16000]);

    await scheduled[2].fn();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(badgeNodes["nav-trash"].textContent, "1");
    assert.deepEqual(scheduled.slice(3).map((t) => t.delay), [2000]);

    await scheduled[3].fn();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(badgeNodes["nav-trash"].textContent, "1");
    assert.deepEqual(scheduled.slice(4).map((t) => t.delay), [2000]);

    await scheduled[4].fn();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(badgeNodes["nav-trash"].textContent, "");
    assert.equal(scheduled.length, 5, "polling stops once purge completes");
});

test("non-empty trash stops polling immediately once startupPurgePending becomes false", async () => {
    const scheduled = [];
    let nextId = 1;
    let trashReads = 0;
    const badgeNodes = { "nav-inbox": { textContent: "" }, "nav-trash": { textContent: "" } };
    vm.runInNewContext(source, {
        window: {
            UiCapabilities: { desktop: true },
            CTheme: { get: () => "dark" },
            CMotion: { reduced: () => false, roll: (node, text) => { node.textContent = text; } },
            getSelection: () => ""
        },
        document: {
            querySelector: () => null,
            getElementById: (id) => badgeNodes[id] || null,
            addEventListener: () => {}
        },
        Element,
        location: { origin: "http://127.0.0.1:47391" },
        fetch: async (url) => {
            if (url.startsWith("/api/trash")) {
                trashReads++;
                return { ok: true, json: async () => ({ totalItems: 2, startupPurgePending: trashReads === 1 }) };
            }
            return { ok: true, json: async () => ({ totalItems: 0 }) };
        },
        matchMedia: () => ({ matches: false }),
        sessionStorage: { getItem: () => null, setItem: () => {} },
        setTimeout: (fn, delay) => { scheduled.push({ fn, delay }); return scheduled.length; },
        clearTimeout: () => {}
    });

    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(badgeNodes["nav-trash"].textContent, "2");
    assert.deepEqual(scheduled.map((t) => t.delay), [16000]);

    await scheduled[0].fn();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(badgeNodes["nav-trash"].textContent, "2");
    assert.equal(scheduled.length, 1, "stops polling when non-expired items remain and startup purge finished");
});

test("empty trash does not schedule post-purge refresh even while startupPurgePending is true", async () => {
    const badgeNodes = { "nav-inbox": { textContent: "" }, "nav-trash": { textContent: "" } };
    const zeroTimers = [];
    vm.runInNewContext(source, {
        window: {
            UiCapabilities: { desktop: true },
            CTheme: { get: () => "dark" },
            CMotion: { reduced: () => false, roll: (node, text) => { node.textContent = text; } },
            getSelection: () => ""
        },
        document: {
            querySelector: () => null,
            getElementById: (id) => badgeNodes[id] || null,
            addEventListener: () => {}
        },
        Element,
        location: { origin: "http://127.0.0.1:47391" },
        fetch: async (url) => ({
            ok: true,
            json: async () => url.startsWith("/api/trash")
                ? { totalItems: 0, startupPurgePending: true }
                : { totalItems: 0 }
        }),
        matchMedia: () => ({ matches: false }),
        sessionStorage: { getItem: () => null, setItem: () => {} },
        setTimeout: (fn, delay) => { zeroTimers.push({ fn, delay }); return zeroTimers.length; },
        clearTimeout: () => {}
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(badgeNodes["nav-trash"].textContent, "");
    assert.equal(zeroTimers.filter((t) => t.delay === 16000 || t.delay === 2000).length, 0);
});

test("the mobile path cannot register a lens even if Chromium supports SVG backdrop filters", () => {
    const window = { location: { pathname: "/m/x.html" }, chrome: {}, CSS: { supports: () => true }, ResizeObserver: class {} };
    const document = { documentElement: { dataset: { glass: "liquid" } }, querySelector: () => null,
        querySelectorAll() { assert.fail("mobile must never look up lens targets"); } };
    vm.runInNewContext(source, { window, document });
});

test("page mastheads use two columns and track scrolling even with an id; gallery owns its own scroll", () => {
    const read = file => readFileSync(path.resolve(__dirname, "../../main/resources/static/c", file), "utf8");
    assert.match(read("app.css"), /\.masthead-page\s*\{[^}]*grid-template-columns:\s*1fr auto;/);
    assert.match(read("c.css"), /\.masthead:not\(\.masthead-page\)\s*\{[^}]*grid-template-columns:/);
    for (const page of ["trash", "settings", "x", "index"]) {
        const html = read(page + ".html");
        if (page !== "index") assert.match(html, /href="app\.css"/);
        const header = html.match(/<header\b[^>]*class="masthead\b[^>]*>/)[0];
        const classes = new Set(header.match(/class="([^"]+)"/)[1].split(/\s+/));
        const mast = {
            id: header.match(/id="([^"]+)"/)?.[1],
            classList: { contains: name => classes.has(name), toggle: (name, on) => on ? classes.add(name) : classes.delete(name) }
        };
        const document = { documentElement: {}, querySelector: selector => selector === ".masthead" ? mast : null };
        let scroll;
        const window = { location: { pathname: "/c/" + page + ".html" }, scrollY: 30,
            addEventListener(type, fn) { if (type === "scroll") scroll = fn; } };
        vm.runInNewContext(source, { window, document });
        assert.equal(classes.has("masthead-page"), page !== "index", page);
        if (page === "index") {
            assert.equal(scroll, undefined);
            continue;
        }
        assert.ok(classes.has("is-scrolled"), page + " restores scroll on load");
        for (const y of [4, 5, 0]) {
            window.scrollY = y;
            scroll();
            assert.equal(classes.has("is-scrolled"), y > 4, page);
        }
    }
});
