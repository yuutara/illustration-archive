const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { motionStub } = require("./helpers/motion");

const readStatic = (...parts) => readFileSync(path.resolve(__dirname, "../../main/resources/static", ...parts), "utf8").replace(/\r\n/g, "\n");
const modelSource = readStatic("c", "c-x-model.js");
const mobileXJs = readStatic("m", "x.js");
const mobileXHtml = readStatic("m", "x.html");
const mobileIndexHtml = readStatic("m", "index.html");
const mobileAppJs = readStatic("m", "app.js");
const mobileCss = readStatic("m", "app.css");

class Node {
    constructor(id, tag = "div", htmlSource = "") {
        this.id = id;
        this.tag = tag;
        this.parent = null;
        this.attributes = new Map();
        this.listeners = new Map();
        this.className = "";
        this.children = [];
        this.dataset = {};
        this.style = {};
        this.hidden = !!(id && htmlSource.includes(`id="${id}"`) && new RegExp(`id="${id}"[^>]*\\shidden`).test(htmlSource));
        this.disabled = false;
        this.text = "";
        this.classList = {
            toggle: (name, force) => {
                const parts = new Set(this.className.split(/\s+/).filter(Boolean));
                if (force === undefined ? !parts.has(name) : force) parts.add(name);
                else parts.delete(name);
                this.className = [...parts].join(" ");
            },
            add: (...names) => names.forEach((n) => this.classList.toggle(n, true)),
            remove: (...names) => names.forEach((n) => this.classList.toggle(n, false))
        };
    }
    get textContent() { return this.text; }
    set textContent(value) { this.text = value == null ? "" : String(value); this.children = []; }
    get parentElement() { return this.parent; }
    get firstChild() { return this.children[0] || null; }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    get src() { return this.attributes.get("src"); }
    set src(url) { this.attributes.set("src", url); }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name); }
    removeAttribute(name) { this.attributes.delete(name); }
    querySelector(selector) {
        if (selector.startsWith(".")) {
            const cls = selector.slice(1);
            for (const child of this.children) {
                if (child.className.split(/\s+/).includes(cls)) return child;
                const found = child.querySelector(selector);
                if (found) return found;
            }
            return null;
        }
        return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(tag) {
        return this.children.flatMap((child) => [...(child.tag === tag ? [child] : []), ...child.querySelectorAll(tag)]);
    }
    replaceChildren(...children) {
        this.children.forEach((c) => { c.parent = null; });
        this.children = [];
        children.forEach((c) => this.appendChild(c));
    }
    appendChild(child) { child.parent = this; this.children.push(child); return child; }
    pause() { this.paused = true; }
    load() { this.loads = (this.loads || 0) + 1; }
    focus() { }
    click() {
        const fn = this.listeners.get("click");
        if (fn) fn({ stopPropagation() { } });
    }
}

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };

function itemOf(id, mediaType = "photo", extra = {}) {
    return {
        id,
        xPostId: String(1000 + id),
        authorUsername: "artist" + id,
        authorDisplayName: "画师 " + id,
        postText: "作品 " + id,
        media: [{ mediaKey: "m" + id, sortOrder: 0, mediaType, sourceUrl: mediaType === "animated_gif" ? "https://video.twimg.com/a.mp4" : "https://pbs.twimg.com/media/X" + id + ".png", width: 800, height: 600 }],
        ...extra
    };
}

function setupMobileX({ items = [], skipped = [], answer = () => [200, {}], reduced = false, wide = false, clock = null } = {}) {
    const nodes = new Map();
    const element = (id) => {
        if (!nodes.has(id)) nodes.set(id, new Node(id, "div", mobileXHtml));
        return nodes.get(id);
    };
    const app = { items, skipped, requests: [], redirects: [], storage: new Map(), timers: [] };
    const reply = (status, body) => ({ ok: status >= 200 && status < 400, status, json: async () => body });
    const fetch = async (url, options = {}) => {
        app.requests.push({ url, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
        if (url.startsWith("/api/x-import/inbox/skipped?")) {
            return reply(200, { items: app.skipped, totalItems: app.skipped.length, totalPages: app.skipped.length ? 1 : 0 });
        }
        if (url.startsWith("/api/x-import/inbox?")) {
            return reply(200, { items: app.items, totalItems: app.items.length, totalPages: app.items.length ? 1 : 0 });
        }
        const [status, body] = await answer(url, options);
        return reply(status, body);
    };
    const window = {
        localStorage: {
            getItem: (k) => app.storage.get(k) || null,
            setItem: (k, v) => app.storage.set(k, String(v))
        },
        addEventListener() { },
        CMotion: motionStub(),
        matchMedia: (query) => ({ matches: query.includes("reduced-motion") ? !!reduced : query.includes("min-width") ? !!wide : false })
    };
    app.motion = window.CMotion;
    const document = {
        getElementById: element,
        createElement: (tag) => new Node(null, tag, mobileXHtml),
        createDocumentFragment: () => new Node(null, "fragment", mobileXHtml),
        addEventListener() { }
    };
    const context = {
        window,
        document,
        fetch,
        URLSearchParams,
        Date: clock ? class extends Date { static now() { return clock.now; } } : Date,
        Map,
        Set,
        getComputedStyle: (node) => ({ transform: node.liveTransform || node.style.transform || "none" }),
        location: { replace: (url) => app.redirects.push(url) },
        setTimeout: (fn, ms) => { const h = { fn, ms }; app.timers.push(h); return h; },
        clearTimeout: () => { }
    };
    vm.runInNewContext(modelSource, context);
    context.XInboxModel = context.window.XInboxModel;
    vm.runInNewContext(mobileXJs, context);
    app.element = element;
    app.gridCards = () => element("mx-grid").children;
    return app;
}

test("mobile X page never sets no-referrer, never hits twimg directly, and keeps WeChat long-press img behavior", () => {
    assert.doesNotMatch(mobileXHtml, /no-referrer/i);
    assert.doesNotMatch(mobileXJs, /pbs\.twimg\.com|video\.twimg\.com/);
    assert.match(mobileCss, /\.mx-stage img[\s\S]*?-webkit-touch-callout:\s*default/);
    assert.doesNotMatch(mobileCss, /\.mx-stage img[\s\S]*?-webkit-touch-callout:\s*none/);
});

test("mobile gallery index shows X inbox nav only when desktop capability is enabled", async () => {
    for (const enabled of [false, true]) {
        const nodes = new Map();
        const el = (id) => { if (!nodes.has(id)) nodes.set(id, new Node(id, "div", mobileIndexHtml)); return nodes.get(id); };
        const context = {
            window: { addEventListener() { } },
            document: { getElementById: el, createElement: (t) => new Node(null, t), createDocumentFragment: () => new Node(null, "f"), addEventListener() { } },
            fetch: async (url) => url === "/api/m/capabilities"
                ? { ok: true, status: 200, json: async () => ({ xInboxEnabled: enabled }) }
                : { ok: true, status: 200, json: async () => ({ items: [], totalElements: 0, totalPages: 0 }) },
            URLSearchParams,
            location: { replace() { } },
            setTimeout,
            clearTimeout
        };
        vm.runInNewContext(mobileAppJs, context);
        await settle();
        assert.equal(el("m-nav").hidden, !enabled);
    }
});

test("cards proxy small previews, viewer proxies plain full-resolution img, and retries failed proxy image", async () => {
    const app = setupMobileX({ items: [itemOf(10, "photo", {
        media: [
            { mediaKey: "m10b", sortOrder: 1, mediaType: "photo", sourceUrl: "https://pbs.twimg.com/media/B.jpg" },
            { mediaKey: "m10a", sortOrder: 0, mediaType: "photo", sourceUrl: "https://pbs.twimg.com/media/A.png" }
        ]
    })] });
    await settle();
    const card = app.gridCards()[0];
    const cardImg = card.querySelector("img");
    assert.equal(cardImg.src, "/api/x-import/inbox/10/media/m10a/content?size=small");

    // Tap card opens viewer with plain <img src="...?size=4096x4096"> (never wrapped in <a>)
    card.querySelector(".mx-card-media-btn").click();
    assert.equal(app.element("mx-preview").hidden, false);
    assert.equal(app.element("mx-side-open").href, "https://x.com/artist10/status/1010");
    const stageImg = app.element("mx-stage").querySelector("img");
    assert.equal(stageImg.src, "/api/x-import/inbox/10/media/m10a/content?size=4096x4096");
    assert.equal(stageImg.parent.tag, "figure");
    assert.equal(app.element("mx-media-switcher").hidden, false);

    // Simulate proxy image error -> shows retry button -> click retries with fresh query param
    stageImg.listeners.get("error")();
    const failBox = app.element("mx-stage").querySelector(".mx-img-fail");
    assert.ok(failBox);
    failBox.querySelector("button").click();
    const retriedImg = app.element("mx-stage").querySelector("img");
    assert.match(retriedImg.src, /^\/api\/x-import\/inbox\/10\/media\/m10a\/content\?size=4096x4096&retry=/);

    // Switch to second image cleanly
    app.element("mx-media-next").click();
    assert.equal(app.element("mx-stage").querySelector("img").src, "/api/x-import/inbox/10/media/m10b/content?size=4096x4096");
});

test("viewer skip advances, archive failure keeps item for retry, and animated video is released", async () => {
    let failArchive = true;
    const app = setupMobileX({
        items: [itemOf(1, "animated_gif"), itemOf(2, "photo")],
        answer: (url, options) => {
            if (url === "/api/x-import/inbox/import") {
                const { itemIds } = JSON.parse(options.body);
                if (failArchive) {
                    return [200, { total: 1, successCount: 0, duplicateCount: 0, failureCount: 1,
                        items: [{ itemId: itemIds[0], status: "FAILED", reason: "CDN request failed with HTTP 500" }] }];
                }
                app.items = app.items.filter((i) => i.id !== itemIds[0]);
                return [200, { total: 1, successCount: 1, duplicateCount: 0, failureCount: 0,
                    items: [{ itemId: itemIds[0], status: "SUCCESS", illustrationId: 99 }] }];
            }
            if (url === "/api/x-import/inbox/skip") {
                const { itemIds } = JSON.parse(options.body);
                app.items = app.items.filter((i) => !itemIds.includes(i.id));
                return [200, { requestedCount: itemIds.length, skippedCount: itemIds.length, skippedIds: itemIds, skipToken: "tok1" }];
            }
            if (url === "/api/x-import/inbox/unskip") {
                return [200, { requestedCount: 1, restoredCount: 1 }];
            }
            return [200, {}];
        }
    });
    await settle();

    app.gridCards()[0].querySelector(".mx-card-media-btn").click();
    const video = app.element("mx-stage").querySelector("video");
    assert.equal(video.src, "/api/x-import/inbox/1/media/m1/content");

    // Failed archive keeps viewer open on item 1 with retry label
    app.element("mx-side-archive").click();
    await settle();
    assert.equal(app.element("mx-preview").hidden, false);
    assert.equal(app.element("mx-side-archive").textContent, "重试归档");
    assert.equal(app.element("mx-side-problem").hidden, false);

    // Retry succeeds -> advances to item 2 and releases video
    failArchive = false;
    app.element("mx-side-archive").click();
    await settle();
    assert.equal(video.paused, true);
    assert.equal(app.element("mx-side-handle").textContent, "@artist2");

    // Skip item 2 -> toast offers 10s undo -> undo sends skipToken
    app.element("mx-side-skip").click();
    await settle();
    assert.equal(app.element("mx-preview").hidden, true);
    const toastBar = app.element("mx-toast");
    assert.equal(toastBar.hidden, false);
    const undoBtn = toastBar.querySelector("button");
    assert.ok(undoBtn);
    assert.equal(app.timers.at(-1).ms, 10000);
    undoBtn.click();
    await settle();
    const unskipReq = app.requests.find((r) => r.url === "/api/x-import/inbox/unskip");
    assert.deepEqual(unskipReq.body, { itemIds: [2], skipToken: "tok1" });
});

test("select page, archive selected and skip rest, recently skipped restore, and 403 disabled/revoked handling", async () => {
    const app = setupMobileX({
        items: [itemOf(1), itemOf(2), itemOf(3)],
        skipped: [itemOf(9)],
        answer: (url, options) => {
            if (url === "/api/x-import/inbox/skip") {
                const { itemIds } = JSON.parse(options.body);
                app.items = app.items.filter((i) => !itemIds.includes(i.id));
                return [200, { requestedCount: itemIds.length, skippedCount: itemIds.length, skippedIds: itemIds, skipToken: "tok2" }];
            }
            if (url === "/api/x-import/inbox/import") {
                const { itemIds } = JSON.parse(options.body);
                app.items = app.items.filter((i) => !itemIds.includes(i.id));
                return [200, { total: 1, successCount: 1, duplicateCount: 0, failureCount: 0,
                    items: [{ itemId: itemIds[0], status: "SUCCESS", illustrationId: 88 }] }];
            }
            if (url === "/api/x-import/inbox/unskip") {
                app.skipped = [];
                return [200, { requestedCount: 1, restoredCount: 1 }];
            }
            return [200, {}];
        }
    });
    await settle();

    // Select all then clear, then select item 1 only -> archive selected and skip rest (2, 3)
    app.element("mx-select-page").click();
    assert.equal(app.element("mx-selected").textContent, "已选 3 件");
    assert.equal(app.element("mx-archive-rest").hidden, true);
    app.element("mx-clear").click();
    app.gridCards()[0].querySelector(".mx-check").click();
    assert.equal(app.element("mx-archive-rest").textContent, "归档并跳过其余 2");

    app.element("mx-archive-rest").click();
    await settle();
    assert.equal(app.element("mx-confirm").hidden, false);
    app.element("mx-confirm-ok").click();
    await settle();

    const skipCall = app.requests.find((r) => r.url === "/api/x-import/inbox/skip");
    const importCall = app.requests.find((r) => r.url === "/api/x-import/inbox/import");
    assert.deepEqual(skipCall.body, { itemIds: [2, 3] });
    assert.deepEqual(importCall.body, { itemIds: [1] });

    // Switch to skipped view and restore item 9
    app.element("mx-view-skipped").click();
    await settle();
    app.gridCards()[0].querySelector(".mx-check").click();
    app.element("mx-restore").click();
    await settle();
    assert.deepEqual(app.requests.at(-2).body, { itemIds: [9] }); // unskip then reload skipped

    // MOBILE_X_DISABLED shows disabled panel without redirecting; revoked redirects to pairing
    const disabledApp = setupMobileX({ items: [itemOf(1)], answer: () => [403, { code: "MOBILE_X_DISABLED", message: "off" }] });
    await settle();
    disabledApp.gridCards()[0].querySelector(".mx-check").click();
    disabledApp.element("mx-skip").click();
    await settle();
    assert.equal(disabledApp.element("mx-disabled").hidden, false);
    assert.equal(disabledApp.redirects.length, 0);

    const revokedApp = setupMobileX({ items: [itemOf(1)], answer: () => [403, { code: "MOBILE_FORBIDDEN", message: "revoked" }] });
    await settle();
    revokedApp.gridCards()[0].querySelector(".mx-check").click();
    revokedApp.element("mx-skip").click();
    await settle();
    assert.deepEqual(revokedApp.redirects, ["/m/pair.html?e=3"]);
});

/* ---------------- 微动效与点按反馈（不改接口，只改呈现） ---------------- */

const skipAnswer = (app) => (url, options) => {
    if (url === "/api/x-import/inbox/skip") {
        const { itemIds } = JSON.parse(options.body);
        app.items = app.items.filter((i) => !itemIds.includes(i.id));
        return [200, { requestedCount: itemIds.length, skippedCount: itemIds.length, skippedIds: itemIds, skipToken: "tok9" }];
    }
    if (url === "/api/x-import/inbox/unskip") return [200, { requestedCount: 1, restoredCount: 1 }];
    if (url === "/api/x-import/inbox/import") {
        const { itemIds } = JSON.parse(options.body);
        app.items = app.items.filter((i) => !itemIds.includes(i.id));
        return [200, { items: [{ itemId: itemIds[0], status: "SUCCESS", illustrationId: 1 }] }];
    }
    return [200, {}];
};

function setupWithAnswer(items) {
    let app;
    app = setupMobileX({ items, answer: (url, options) => skipAnswer(app)(url, options) });
    return app;
}

async function openArchiveRestConfirm(app) {
    await settle();
    app.gridCards()[0].querySelector(".mx-check").click();
    app.element("mx-archive-rest").click();
    await settle();
    assert.equal(app.element("mx-confirm").hidden, false);
}

test("tapping the dimmed area above the drawer cancels; tapping inside the drawer does not", async () => {
    const app = setupWithAnswer([itemOf(1), itemOf(2), itemOf(3)]);
    await openArchiveRestConfirm(app);
    const backdrop = app.element("mx-confirm");
    backdrop.listeners.get("click")({ target: app.element("mx-confirm-text") });
    await settle();
    assert.equal(backdrop.hidden, false, "a tap inside the drawer keeps it open");
    backdrop.listeners.get("click")({ target: backdrop });
    await settle();
    assert.equal(backdrop.hidden, true);
    assert.equal(app.requests.some((r) => r.url === "/api/x-import/inbox/skip" || r.url === "/api/x-import/inbox/import"), false, "cancelled: nothing is sent");
});

test("the undo toast carries a 10 second timer line; a plain toast does not", async () => {
    const app = setupWithAnswer([itemOf(1), itemOf(2)]);
    await settle();
    app.gridCards()[0].querySelector(".mx-check").click();
    app.element("mx-skip").click();
    await settle();
    const bar = app.element("mx-toast");
    assert.equal(bar.hidden, false);
    assert.match(bar.className, /\bhas-timer\b/);
    assert.ok(bar.querySelector(".mx-toast-timer"));
    bar.querySelector("button").click();
    await settle();
    assert.equal(bar.hidden, false);
    assert.doesNotMatch(bar.className, /\bhas-timer\b/);
    assert.equal(bar.querySelector(".mx-toast-timer"), null);
});

/* ---------------- 阶段 3：可拖拽确认抽屉、可划走提示条、滚筒计数 ---------------- */

// 可以播动画的环境：记下每段 Web Animation，测试决定什么时候“播完”
function withAnimations(run) {
    const animations = [];
    Node.prototype.animate = function (frames, options) {
        const animation = { el: this, frames, options, onfinish: null, cancelled: false, cancel() { this.cancelled = true; } };
        animations.push(animation);
        return animation;
    };
    const finish = (a) => { if (a && a.onfinish) a.onfinish.call(a); };
    return Promise.resolve(run(animations, finish)).finally(() => { delete Node.prototype.animate; });
}
const pointer = (y, extra = {}) => ({ pointerId: 1, button: 0, clientX: 100, clientY: y, target: { closest: () => null }, ...extra });
const sheetAnims = (animations, app) => animations.filter((a) => a.el === app.element("mx-sheet") && !a.cancelled);
const dimOf = (app) => Number(/rgba\(0, 0, 0, ([\d.]+)\)/.exec(app.element("mx-confirm").style.backgroundColor)[1]);

test("confirming answers at once; the drawer slides away afterwards and cannot be grabbed on its way out", () => withAnimations(async (animations, finish) => {
    const app = setupWithAnswer([itemOf(1), itemOf(2), itemOf(3)]);
    await openArchiveRestConfirm(app);
    const backdrop = app.element("mx-confirm"), sheet = app.element("mx-sheet");
    finish(sheetAnims(animations, app).at(-1));
    assert.equal(sheet.style.transform, "", "open: resting at the top, nothing left inline");
    assert.equal(dimOf(app), 0.42);
    app.element("mx-confirm-ok").click();
    await settle();
    assert.ok(app.requests.some((r) => r.url === "/api/x-import/inbox/skip"), "the request does not wait for the animation");
    assert.equal(backdrop.hidden, false, "still sliding away");
    assert.equal(backdrop.style.pointerEvents, "none", "no taps while it leaves");
    const away = sheetAnims(animations, app).at(-1);
    assert.equal(away.frames[1].transform, "translateY(344px)", "slides past its own height");
    sheet.listeners.get("pointerdown")(pointer(500));
    assert.equal(away.cancelled, false, "an answered drawer cannot be pulled back");
    finish(away);
    assert.equal(backdrop.hidden, true);
    assert.equal(backdrop.style.pointerEvents, "");
    assert.equal(backdrop.style.backgroundColor, "", "inline drag styles are cleared");
}));

test("the drawer follows the finger 1:1, dims with the distance, and rubber-bands when pulled up", () => withAnimations(async (animations, finish) => {
    const clock = { now: 1000 };
    const app = setupMobileX({ items: [itemOf(1), itemOf(2), itemOf(3)], clock, answer: (url, options) => skipAnswer(app)(url, options) });
    await openArchiveRestConfirm(app);
    finish(sheetAnims(animations, app).at(-1));
    const sheet = app.element("mx-sheet");
    sheet.listeners.get("pointerdown")(pointer(400));
    assert.match(sheet.className, /\bis-dragging\b/);
    sheet.listeners.get("pointermove")(pointer(480));
    assert.equal(sheet.style.transform, "translateY(80.0px)", "written straight onto transform, no transition in between");
    assert.equal(sheet.style.transition, undefined);
    assert.equal(dimOf(app), +(0.42 * (1 - 80 / 320)).toFixed(3), "the backdrop lightens as the drawer goes down");
    sheet.listeners.get("pointermove")(pointer(300));
    const up = -Number(/translateY\((-[\d.]+)px\)/.exec(sheet.style.transform)[1]);
    assert.ok(up > 0 && up < 100, `pulling 100px past the top only moves ${up}px`);
    assert.equal(up.toFixed(1), app.motion.rubberband(100, 320, 0.55).toFixed(1), "Apple's rubber band, rubberband(over, height, 0.55)");
    clock.now += 300;
    sheet.listeners.get("pointermove")(pointer(450));
    clock.now += 300;
    sheet.listeners.get("pointerup")(pointer(450));
    const back = sheetAnims(animations, app).at(-1);
    assert.equal(back.frames[1].transform, "translateY(0px)", "a short pull springs back");
    assert.equal(back.options.easing, "cubic-bezier(.34, 1.36, .64, 1)");
    finish(back);
    assert.equal(app.element("mx-confirm").hidden, false);
    assert.equal(app.requests.some((r) => r.url === "/api/x-import/inbox/skip"), false, "still waiting for an answer");
}));

test("pulled far enough the drawer cancels only once it is gone, and it can be caught again on its way down", () => withAnimations(async (animations, finish) => {
    const app = setupWithAnswer([itemOf(1), itemOf(2), itemOf(3)]);
    await openArchiveRestConfirm(app);
    finish(sheetAnims(animations, app).at(-1));
    const sheet = app.element("mx-sheet");
    sheet.listeners.get("pointerdown")(pointer(400));
    sheet.listeners.get("pointermove")(pointer(540));
    sheet.listeners.get("pointerup")(pointer(540));
    const down = sheetAnims(animations, app).at(-1);
    assert.equal(down.frames[1].transform, "translateY(344px)", "140 / 320 is past 38%: it goes");
    assert.equal(app.element("mx-confirm").hidden, false);
    // 抓住正在收起的抽屉：从它此刻真实的位置接手，取消收起
    sheet.liveTransform = "matrix(1, 0, 0, 1, 0, 230)";
    sheet.listeners.get("pointerdown")(pointer(600));
    assert.equal(down.cancelled, true);
    assert.equal(sheet.style.transform, "translateY(230.0px)", "caught exactly where it was");
    sheet.liveTransform = "";
    sheet.listeners.get("pointermove")(pointer(380));
    sheet.listeners.get("pointerup")(pointer(380));
    finish(sheetAnims(animations, app).at(-1));
    assert.equal(app.element("mx-confirm").hidden, false, "pulled back up and still open");
    app.element("mx-confirm-ok").click();
    await settle();
    assert.ok(app.requests.some((r) => r.url === "/api/x-import/inbox/skip"), "and it can still be confirmed");
}));

test("a quick flick down cancels even a short pull; the button row never starts a drag", () => withAnimations(async (animations, finish) => {
    const clock = { now: 1000 };
    const app = setupMobileX({ items: [itemOf(1), itemOf(2), itemOf(3)], clock, answer: (url, options) => skipAnswer(app)(url, options) });
    await openArchiveRestConfirm(app);
    finish(sheetAnims(animations, app).at(-1));
    const sheet = app.element("mx-sheet");
    sheet.listeners.get("pointerdown")(pointer(400, { target: { closest: (sel) => (sel === "[data-no-drag]" ? {} : null) } }));
    sheet.listeners.get("pointermove")(pointer(480));
    assert.equal(sheet.style.transform, "", "touching the buttons does not drag the drawer");
    sheet.listeners.get("pointerdown")(pointer(400));
    clock.now += 40;
    sheet.listeners.get("pointermove")(pointer(440));
    sheet.listeners.get("pointerup")(pointer(440));
    const away = sheetAnims(animations, app).at(-1);
    assert.equal(away.frames[1].transform, "translateY(344px)", "1 px/ms downward flick closes from 40px");
    assert.ok(away.options.duration >= 160 && away.options.duration <= 420);
    finish(away);
    await settle();
    assert.equal(app.element("mx-confirm").hidden, true);
    assert.equal(app.requests.some((r) => r.url === "/api/x-import/inbox/skip"), false, "cancelled: nothing is sent");
}));

test("cancelling the drawer locks out confirm immediately, and a closing drag cannot confirm either", () => withAnimations(async (animations, finish) => {
    const app = setupWithAnswer([itemOf(1), itemOf(2), itemOf(3)]);
    const writeUrls = () => app.requests.filter((r) => r.url === "/api/x-import/inbox/skip" || r.url === "/api/x-import/inbox/import");
    const backdrop = app.element("mx-confirm"), sheet = app.element("mx-sheet");

    // 1. 点取消按钮后，退场动画期间再点确认按钮不得提交，且抽屉不可再抓回
    await openArchiveRestConfirm(app);
    finish(sheetAnims(animations, app).at(-1));
    app.element("mx-confirm-cancel").click();
    assert.equal(backdrop.style.pointerEvents, "none", "explicit cancel locks interactions at once");
    const cancelAway = sheetAnims(animations, app).at(-1);
    app.element("mx-confirm-ok").click();
    sheet.listeners.get("pointerdown")(pointer(500));
    assert.equal(cancelAway.cancelled, false, "explicit cancel cannot be caught back");
    await settle();
    assert.deepEqual(writeUrls(), [], "clicking OK after Cancel submits nothing");
    finish(cancelAway);
    assert.equal(backdrop.hidden, true);

    // 2. 点遮罩取消后，退场期间点确认同样不得提交
    app.element("mx-archive-rest").click();
    await settle();
    assert.equal(backdrop.hidden, false);
    finish(sheetAnims(animations, app).at(-1));
    backdrop.listeners.get("click")({ target: backdrop });
    assert.equal(backdrop.style.pointerEvents, "none");
    const backdropAway = sheetAnims(animations, app).at(-1);
    app.element("mx-confirm-ok").click();
    await settle();
    assert.deepEqual(writeUrls(), [], "clicking OK after backdrop cancel submits nothing");
    finish(backdropAway);
    assert.equal(backdrop.hidden, true);

    // 3. 下滑触发收起时，未抓回前直接点确认也不得提交
    app.element("mx-archive-rest").click();
    await settle();
    assert.equal(backdrop.hidden, false);
    finish(sheetAnims(animations, app).at(-1));
    sheet.listeners.get("pointerdown")(pointer(400));
    sheet.listeners.get("pointermove")(pointer(550));
    sheet.listeners.get("pointerup")(pointer(550));
    const dragAway = sheetAnims(animations, app).at(-1);
    app.element("mx-confirm-ok").click();
    await settle();
    assert.deepEqual(writeUrls(), [], "tapping OK mid-dismiss without catching submits nothing");
    finish(dragAway);
    await settle();
    assert.equal(backdrop.hidden, true);
    assert.deepEqual(writeUrls(), []);
}));

test("answering the drawer mid-drag ends the drag; late pointer events cannot cancel the exit or spring it back", () => withAnimations(async (animations, finish) => {
    const app = setupWithAnswer([itemOf(1), itemOf(2), itemOf(3)]);
    const writeUrls = () => app.requests.filter((r) => r.url === "/api/x-import/inbox/skip" || r.url === "/api/x-import/inbox/import");
    const skips = () => app.requests.filter((r) => r.url === "/api/x-import/inbox/skip");
    const backdrop = app.element("mx-confirm"), sheet = app.element("mx-sheet");
    const captured = new Set(), released = [];
    sheet.setPointerCapture = (id) => captured.add(id);
    sheet.releasePointerCapture = (id) => { released.push(id); captured.delete(id); };
    const springs = () => sheetAnims(animations, app).filter((a) => a.frames[1].transform === "translateY(0px)");
    await openArchiveRestConfirm(app);

    for (const [button, writes] of [["mx-confirm-cancel", 0], ["mx-confirm-ok", 1]]) {
        if (backdrop.hidden) { app.element("mx-archive-rest").click(); await settle(); }
        assert.equal(backdrop.hidden, false);
        finish(sheetAnims(animations, app).at(-1));
        released.length = 0;
        sheet.listeners.get("pointerdown")(pointer(400));
        sheet.listeners.get("pointermove")(pointer(430));
        assert.match(sheet.className, /\bis-dragging\b/);
        assert.ok(captured.has(1));
        app.element(button).click();
        assert.doesNotMatch(sheet.className, /\bis-dragging\b/, `${button}: drag class cleared at once`);
        assert.deepEqual(released, [1], `${button}: pointer capture released at once`);
        const away = sheetAnims(animations, app).at(-1);
        assert.equal(away.frames[1].transform, "translateY(344px)");
        const springsBefore = springs().length, transform = sheet.style.transform;
        sheet.listeners.get("pointermove")(pointer(450));
        sheet.listeners.get("pointerup")(pointer(450));
        sheet.listeners.get("pointercancel")(pointer(450));
        assert.equal(away.cancelled, false, `${button}: late pointer events do not cancel the exit`);
        assert.equal(springs().length, springsBefore, `${button}: no spring back to the top`);
        assert.equal(sheet.style.transform, transform, `${button}: late moves do not move the drawer`);
        assert.equal(sheetAnims(animations, app).at(-1), away);
        await settle();
        assert.equal(skips().length, writes, `${button}: answered exactly once`);
        if (!writes) assert.deepEqual(writeUrls(), [], "cancel: nothing is written");
        finish(away);
        await settle();
        assert.equal(backdrop.hidden, true, `${button}: the drawer is gone after its exit`);
        assert.equal(backdrop.style.pointerEvents, "");
        assert.equal(skips().length, writes);
        if (!writes) assert.deepEqual(writeUrls(), []);
    }
}));

test("reduced motion still tracks the finger, but lands without springs and ignores flicks", () => withAnimations(async (animations) => {
    const clock = { now: 1000 };
    const app = setupMobileX({ items: [itemOf(1), itemOf(2), itemOf(3)], clock, reduced: true, answer: (url, options) => skipAnswer(app)(url, options) });
    await openArchiveRestConfirm(app);
    const sheet = app.element("mx-sheet");
    sheet.listeners.get("pointerdown")(pointer(400));
    clock.now += 40;
    sheet.listeners.get("pointermove")(pointer(440));
    assert.equal(sheet.style.transform, "translateY(40.0px)", "1:1 tracking stays");
    sheet.listeners.get("pointerup")(pointer(440));
    assert.equal(sheet.style.transform, "", "the flick is ignored: straight back to the top");
    assert.equal(sheetAnims(animations, app).length, 0, "no spring, no slide");
    sheet.listeners.get("pointerdown")(pointer(400));
    sheet.listeners.get("pointermove")(pointer(560));
    sheet.listeners.get("pointerup")(pointer(560));
    await settle();
    assert.equal(app.element("mx-confirm").hidden, true, "far enough: closes at once");
}));

async function skippedWithUndo(app) {
    await settle();
    app.gridCards()[0].querySelector(".mx-check").click();
    app.element("mx-skip").click();
    await settle();
    return app.element("mx-toast");
}

test("the undo toast can be swiped down or right; its countdown pauses while held and the undo goes with it", () => withAnimations(async (animations, finish) => {
    const clock = { now: 1000 };
    const app = setupMobileX({ items: [itemOf(1), itemOf(2)], clock, answer: (url, options) => skipAnswer(app)(url, options) });
    const bar = await skippedWithUndo(app);
    const line = bar.querySelector(".mx-toast-timer");
    clock.now += 4000;
    bar.listeners.get("pointerdown")(pointer(700, { clientX: 200 }));
    assert.equal(line.style.animationPlayState, "paused", "the 10 s line stops while the toast is held");
    bar.listeners.get("pointermove")(pointer(700, { clientX: 230 }));
    assert.equal(bar.style.transform, "translateX(30px)", "follows the finger sideways 1:1");
    clock.now += 900;
    bar.listeners.get("pointerup")(pointer(700, { clientX: 230 }));
    const back = animations.filter((a) => a.el === bar).at(-1);
    assert.equal(back.frames[1].transform, "none", "30px slowly: springs back");
    assert.equal(line.style.animationPlayState, "", "the countdown carries on");
    assert.equal(app.timers.at(-1).ms, 6000, "with the 6 s that were left");

    bar.listeners.get("pointerdown")(pointer(700));
    bar.listeners.get("pointermove")(pointer(760));
    bar.listeners.get("pointerup")(pointer(760));
    const away = animations.filter((a) => a.el === bar).at(-1);
    assert.equal(away.frames[1].opacity, 0);
    assert.match(away.frames[1].transform, /^translateY\(\d+px\)$/);
    finish(away);
    assert.equal(bar.hidden, true);
    assert.equal(bar.style.transform, "");
    const before = app.requests.length;
    bar.children.find((c) => c.tag === "button").click();
    await settle();
    assert.equal(app.requests.length, before, "a swiped-away toast takes its undo with it");
}));

test("replacing the mobile toast mid-swipe cancels the stale exit so the new undo stays visible and clickable", () => withAnimations(async (animations, finish) => {
    const app = setupWithAnswer([itemOf(1), itemOf(2), itemOf(3)]);
    const bar = await skippedWithUndo(app);
    bar.listeners.get("pointerdown")(pointer(700));
    bar.listeners.get("pointermove")(pointer(760));
    bar.listeners.get("pointerup")(pointer(760));
    const away = animations.filter((a) => a.el === bar).at(-1);
    const staleFinish = away.onfinish;
    assert.equal(bar.style.pointerEvents, "none");

    // 第一条撤销提示还在滑走时，再跳过下一条弹出新的撤销提示
    app.gridCards()[0].querySelector(".mx-check").click();
    app.element("mx-skip").click();
    await settle();
    assert.equal(away.cancelled, true, "old swipe animation is cancelled");
    assert.equal(bar.hidden, false);
    assert.equal(bar.style.pointerEvents, "", "new toast is clickable again");

    // 即使旧退场回调晚到，也不得把新的撤销条藏掉
    if (staleFinish) staleFinish.call(away);
    finish(away);
    assert.equal(bar.hidden, false, "new undo toast stays visible");
    const undoBtn = bar.children.find((c) => c.tag === "button");
    assert.ok(undoBtn, "new undo button is still present");
    undoBtn.click();
    await settle();
    const unskip = app.requests.find((r) => r.url === "/api/x-import/inbox/unskip");
    assert.ok(unskip, "clicking the new undo button still restores the second skipped item");
    assert.deepEqual(unskip.body, { itemIds: [2], skipToken: "tok9" });
}));

test("pulling the toast up only rubber-bands; tapping its button never starts a drag", () => withAnimations(async () => {
    const app = setupWithAnswer([itemOf(1), itemOf(2)]);
    const bar = await skippedWithUndo(app);
    bar.listeners.get("pointerdown")(pointer(700, { target: { closest: (sel) => (sel === "button" ? {} : null) } }));
    bar.listeners.get("pointermove")(pointer(600));
    assert.equal(bar.style.transform, "", "the undo button is just a button");
    bar.listeners.get("pointerdown")(pointer(700));
    bar.listeners.get("pointermove")(pointer(600));
    const moved = Number(/translateY\((-[\d.]+)px\)/.exec(bar.style.transform)[1]);
    assert.ok(moved > -100 && moved < 0, `up 100px moves only ${moved}px`);
    bar.listeners.get("pointerup")(pointer(600));
    assert.equal(bar.hidden, false, "upward never dismisses");
}));

test("the selected count and the archive progress roll their digits through CMotion.roll", async () => {
    const app = setupWithAnswer([itemOf(1), itemOf(2), itemOf(3)]);
    await settle();
    const cards = app.gridCards()[0].children; // 假 DOM 里卡片还包在文档片段里
    cards[0].querySelector(".mx-check").click();
    cards[1].querySelector(".mx-check").click();
    const rolls = app.motion.calls.filter(([kind, el]) => kind === "roll" && el === app.element("mx-selected")).map(([, , text]) => text);
    assert.deepEqual(rolls.slice(-2), ["已选 1 件", "已选 2 件"]);
    assert.equal(app.element("mx-selected").textContent, "已选 2 件");
    const dot = cards[0].querySelector(".mx-check").firstChild;
    assert.match(dot.innerHTML, /<path d="[^"]+" pathLength="1"\/>/, "the tick is a thin SVG stroke, not a ✓ character");
    assert.equal(dot.text, "");
    assert.doesNotMatch(mobileXJs, /'✓'/);
});

test("mobile styles: no grey tap flash, every tap target answers, and moving parts are centred without transform", () => {
    assert.match(mobileCss, /html \{[^}]*-webkit-tap-highlight-color: transparent/);
    for (const selector of [".mx-check:active span", ".mx-bar-btn:active", ".mx-views button:active", ".mx-card-media-btn:active .m-card-media"]) {
        assert.ok(mobileCss.includes(selector), selector);
    }
    const rule = (selector) => mobileCss.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " \\{[^}]*\\}"))[0];
    assert.doesNotMatch(rule(".mx-toast"), /^\s*transform:/m);
    assert.doesNotMatch(mobileCss.match(/@media \(min-width: 720px\) \{\s*\/\*[^*]*\*\/\s*\.mx-bar \{[^}]*\}/)[0], /^\s*transform:/m);
    // 详情页原图只做透明度淡入，长按保存不受影响
    assert.match(mobileCss, /\.m-page img \{\s*opacity: 0;/);
    assert.doesNotMatch(mobileCss, /\.m-page img[^{]*\{[^}]*touch-callout/);
    assert.match(mobileCss, /@media \(max-width: 719px\) \{[\s\S]*?\.mx-sheet-backdrop \{[^}]*place-items: end stretch/);
});

test("mobile detail: each original image is a bare <img> that fades in once loaded, or once it fails", async () => {
    const itemJs = readStatic("m", "item.js");
    const itemHtml = readStatic("m", "item.html");
    const nodes = new Map();
    const el = (id) => { if (!nodes.has(id)) nodes.set(id, new Node(id, "div", itemHtml)); return nodes.get(id); };
    const detail = { title: "作品", assets: [{ id: 5, mimeType: "image/png" }, { id: 6, mimeType: "image/jpeg" }], tags: [], author: null };
    const context = {
        document: { getElementById: el, createElement: (t) => new Node(null, t), createDocumentFragment: () => new Node(null, "fragment"), title: "", referrer: "" },
        location: { search: "?id=3", origin: "http://x", replace() { } },
        history: { back() { } },
        sessionStorage: { getItem: () => "1", setItem() { } },
        URLSearchParams,
        Date,
        fetch: async () => ({ ok: true, status: 200, json: async () => detail })
    };
    vm.runInNewContext(itemJs, context);
    await settle();
    const [first, second] = el("m-pages").querySelectorAll("img");
    assert.equal(first.src, "/api/assets/5/content");
    assert.equal(first.parent.tag, "figure", "never wrapped in a link");
    assert.doesNotMatch(first.className, /is-loaded/);
    first.listeners.get("load")();
    assert.match(first.className, /is-loaded/);
    second.listeners.get("error")();
    assert.match(second.className, /is-loaded/, "a failed image drops its placeholder too");
});

/* ---------------- 阶段 3：手机端样式守卫 ---------------- */

const cssRule = (css, selector) => {
    const m = css.match(new RegExp("(^|\\n)" + selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " \\{([^}]*)\\}"));
    assert.ok(m, selector);
    return m[2];
};

test("WeChat performance floor: cards, badges and check dots carry no glass, no 3D tilt and no gloss", () => {
    for (const block of mobileCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const [, selector, body] = block;
        if (/\.(m-card|m-badge|mx-card|mx-check|m-card-media)\b/.test(selector)) {
            assert.doesNotMatch(body, /backdrop-filter:\s*(?!none)/, `${selector.trim()} must stay solid`);
        }
    }
    assert.doesNotMatch(mobileCss, /perspective|rotate[XY]|preserve-3d|translateZ|fx-gloss|sheen/i);
    assert.doesNotMatch(mobileXJs + mobileAppJs, /perspective\(|rotate[XY]\(|pointermove[^;]*card/);
    // 玻璃只给浮在内容上的四层
    const glassy = [...mobileCss.matchAll(/([^{}]+)\{[^{}]*backdrop-filter:\s*var\(--gl-blur/g)]
        .flatMap((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/@supports[^{]*$/, "").split(",").map((sel) => sel.trim()).filter(Boolean));
    assert.deepEqual(glassy.sort(), [".m-top::before", ".mx-bar", ".mx-sheet", ".mx-toast"]);
});

test("WeChat long-press save stays intact: bare images, callout on, and nothing leaves a transform on them", () => {
    assert.match(cssRule(mobileCss, ".mx-stage img"), /-webkit-touch-callout: default;/);
    assert.doesNotMatch(mobileCss, /\.(m-page|mx-stage) img[^{]*\{[^}]*transform/);
    assert.doesNotMatch(readStatic("m", "item.js"), /<a[^>]*>\s*<img|appendChild\(img\)[^;]*link/);
    // 预览窗的动画只在外层容器上，播完不留 transform（WAAPI 不带 fill，或者结束时 cancel）
    assert.match(mobileXJs, /const PREVIEW_IN = \[\{ opacity: 0, transform: 'translateY\(24px\)' \}, \{ opacity: 1, transform: 'none' \}\];/);
    assert.match(mobileXJs, /anims\.forEach\(\(a\) => a\.cancel\(\)\);/);
});

test("the top band is edge-to-edge glass on its own layer, with fallbacks for old kernels and reduced transparency", () => {
    assert.doesNotMatch(cssRule(mobileCss, ".m-top"), /backdrop-filter|box-shadow/, "no glass on the band itself, no hard line");
    assert.match(mobileCss, /@supports \(\(-webkit-backdrop-filter: blur\(1px\)\) or \(backdrop-filter: blur\(1px\)\)\) \{\n    \.m-top::before \{\n        bottom: -28px;\n        background: var\(--masthead-glass\);[^}]*mask-image: linear-gradient\(#000 calc\(100% - 28px\), transparent\);/);
    assert.match(cssRule(mobileCss, ".m-top::before"), /background: var\(--paper\);/, "solid before the glass upgrade");
    assert.match(mobileCss, /@supports \(animation-timeline: scroll\(\)\) \{\n    \.m-top::before \{ animation: ia-mast-glass/);
    const reducedBlock = mobileCss.slice(mobileCss.lastIndexOf("@media (prefers-reduced-transparency: reduce)"));
    for (const sel of [".m-top::before", ".mx-bar", ".mx-toast", ".mx-sheet"]) assert.ok(reducedBlock.includes(sel), sel);
    assert.match(reducedBlock, /backdrop-filter: none;/);
});

test("view switches are a fluid sliding pill where :has() works, and keep per-button highlights elsewhere", () => {
    const block = mobileCss.slice(mobileCss.indexOf("@supports selector(:has(*))"));
    assert.match(block, /:is\(\.m-nav, \.mx-views\)::before \{[^}]*transition: left \.44s var\(--fx-gentle\), right \.44s var\(--fx-gentle\);\s*transition-delay: 0ms, 70ms;/);
    assert.match(block, /\.mx-views:has\(> #mx-view-skipped\[aria-pressed="true"\]\)::before \{ left: 50%; right: 3px; transition-delay: 70ms, 0ms; \}/, "the leading edge moves first");
    assert.match(cssRule(mobileCss, ".mx-views button[aria-pressed=\"true\"]"), /background: var\(--card\);/, "old kernels keep the plain highlight");
});

test("the drawer has a grab handle, cannot be scrolled away mid-drag, and its buttons are not a drag area", () => {
    assert.match(mobileXHtml, /<section class="mx-sheet" id="mx-sheet"[^>]*>\s*<div class="mx-grab" aria-hidden="true"><\/div>/);
    assert.match(mobileXHtml, /<div class="mx-sheet-foot" data-no-drag>/);
    const phone = mobileCss.slice(mobileCss.indexOf("@media (max-width: 719px)"));
    assert.match(phone, /\.mx-sheet \{[^}]*touch-action: none;/);
    assert.match(cssRule(mobileCss, ".mx-toast"), /touch-action: none;/);
    assert.doesNotMatch(cssRule(mobileCss, ".mx-toast"), /^\s*transform:/m, "the toast stays centred without transform, which the swipe uses");
});

test("mobile type is light (≤ 500) and icons are thin SVG strokes, never system glyphs or emoji", () => {
    assert.doesNotMatch(mobileCss, /font(-weight)?:\s*(600|700|bold)/);
    for (const [name, text] of [["m/index.html", mobileIndexHtml], ["m/x.html", mobileXHtml], ["m/item.html", readStatic("m", "item.html")],
        ["m/app.js", mobileAppJs], ["m/x.js", mobileXJs], ["m/item.js", readStatic("m", "item.js")], ["m/pair.html", readStatic("m", "pair.html")]]) {
        assert.doesNotMatch(text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ""), /[✓✔×▶↗⋯▾]|\p{Extended_Pictographic}/u, name);
    }
    assert.match(mobileCss, /\.mx-check\[aria-pressed="true"\] svg \{ stroke-dashoffset: 0;/, "the tick is drawn when selected");
});

test("the pairing page cannot load /c/ yet, so it inlines the same three palettes in light and dark", () => {
    const pair = readStatic("m", "pair.html");
    const quiet = readStatic("c", "theme-quiet.css");
    const block = (sel) => { const i = quiet.indexOf(sel + " {"); return quiet.slice(i, quiet.indexOf("}", i)); };
    const token = (css, name) => (css.match(new RegExp(`${name}: (#[0-9a-f]{6});`)) || [])[1];
    const pairs = [
        [":root", 'html[data-look="quiet"]'], [':root[data-mode="dark"]', 'html[data-look="quiet"][data-mode="dark"]'],
        [':root[data-palette="paper"]', 'html[data-look="quiet"][data-palette="paper"]'], [':root[data-palette="paper"][data-mode="dark"]', 'html[data-look="quiet"][data-palette="paper"][data-mode="dark"]'],
        [':root[data-palette="sage"]', 'html[data-look="quiet"][data-palette="sage"]'], [':root[data-palette="sage"][data-mode="dark"]', 'html[data-look="quiet"][data-palette="sage"][data-mode="dark"]']
    ];
    for (const [local, shared] of pairs) {
        const line = pair.split("\n").find((l) => l.trim().startsWith(local + " {"));
        assert.ok(line, local);
        for (const name of ["--paper", "--card", "--ink", "--muted"]) assert.equal(token(line, name), token(block(shared), name), `${local} ${name}`);
        assert.equal(token(line, "--accent"), token(block(shared), "--accent-text"), `${local} link colour`);
    }
    assert.match(pair, /localStorage\.getItem\('ia-c-palette'\)/);
    assert.doesNotMatch(pair, /\/c\/(theme-quiet\.css|theme-mode\.js)/, "nothing it would be refused");
});
