const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { motionStub } = require("./helpers/motion");

/* X 收藏页的恢复入口和逐件预览：操作对准哪一件、列表刷新后怎样、视频何时释放。文字判断在 c-x-model.test.js。 */
const read = (name) => readFileSync(path.resolve(__dirname, "../../main/resources/static/c", name), "utf8");
const page = read("c-x.js");
const modelSource = read("c-x-model.js");
const html = read("x.html");

class Node {
    constructor(id, tag = "div") {
        this.id = id;
        this.tag = tag;
        this.parent = null;
        this.attributes = new Map();
        this.listeners = new Map();
        this.classList = { toggle() { }, add() { }, remove() { } };
        this.children = [];
        this.dataset = {};
        this.style = {};
        this.hidden = html.includes(`id="${id}"`) && new RegExp(`id="${id}"[^>]*\\shidden`).test(html);
        this.disabled = false;
        this.textContent = "";
        this.onclick = null;
    }
    // 和浏览器一样，写文字会清掉原来的子节点（提示条上的撤销按钮就是这样消失的）
    get textContent() { return this.text; }
    set textContent(value) { this.text = value; this.children = []; }
    closest() { return null; }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    get src() { return this.attributes.get("src"); }
    set src(url) { this.attributes.set("src", url); }
    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
    querySelector(selector) { return selector === ".x-problem" ? null : new Node(); }
    querySelectorAll(tag) {
        return this.children.flatMap((child) => [...(child.tag === tag ? [child] : []), ...child.querySelectorAll(tag)]);
    }
    replaceChildren(...children) { this.children.forEach((child) => { child.parent = null; }); this.children = []; children.forEach((child) => this.appendChild(child)); }
    appendChild(child) { child.parent = this; this.children.push(child); return child; }
    insertBefore(child, before) {
        if (child.parent) child.remove();
        child.parent = this;
        this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
        return child;
    }
    remove() { this.parent.children = this.parent.children.filter((child) => child !== this); this.parent = null; }
    pause() { this.paused = true; }
    load() { this.loads = (this.loads || 0) + 1; }
    focus() { }
    click() { if (this.onclick) this.onclick(); else (this.listeners.get("click") || (() => { }))({}); }
    get isConnected() { return true; }
}

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve)); };
const progress = (overrides) => ({ recentStatus: "ACTIVE", historyStatus: "COMPLETE", unscannedIntervals: true, accountStatus: "OK", currentAccount: null, ...overrides });
const invalidRecent = progress({ recentStatus: "INVALID" });
const healthy = progress();

function setup({ start = invalidRecent, answer = () => ({ status: 204 }), capabilities = {}, items = [],
    connection = { state: "CONNECTED", savedLogin: "USABLE" }, costNoticeSeen = true } = {}) {
    const nodes = new Map();
    const element = (id) => { if (!nodes.has(id)) nodes.set(id, new Node(id)); return nodes.get(id); };
    const app = { progress: start, posts: [], bodies: [], syncs: 0, answer, items, listed: null, hold: {}, connection, statusReads: 0,
        skipped: [], lists: [], undoTimers: [], syncUrls: [], syncReply: null, failList: false };
    const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
    const fetch = async (url, options = {}) => {
        if (url === "/api/x-auth/status") { app.statusReads++; return reply(200, { status: app.connection, clientId: app.connection.clientId || "", scanBudget: 100 }); }
        if (url.startsWith("/api/x-import/inbox/skipped?")) {
            app.lists.push(url);
            return reply(200, { items: app.skipped, totalItems: app.skipped.length, totalPages: app.skipped.length ? 1 : 0, syncProgress: null });
        }
        if (url.startsWith("/api/x-import/inbox?")) {
            app.lists.push(url);
            await app.hold.list;
            if (app.failList) return reply(500, {});
            return reply(200, { items: app.items, totalItems: app.items.length, totalPages: app.items.length ? 1 : 0, syncProgress: app.progress });
        }
        if (url === "/api/x-import/sync" || url.startsWith("/api/x-import/sync?")) {
            app.syncs++;
            app.syncUrls.push(url);
            await app.hold.sync;
            if (app.syncReply) return reply(...app.syncReply);
            return reply(200, app.items.length ? finishedSync : {});
        }
        app.posts.push(url);
        app.bodies.push(options.body);
        const answered = await app.answer();
        if (answered.status === 204) app.progress = healthy;
        if (answered.next) app.progress = answered.next;
        return reply(answered.status, answered.body);
    };
    const window = { CTheme: { get: () => "light", set() { } }, UiCapabilities: capabilities, scrollTo() { }, CMotion: { ...motionStub({ timer: (fn, ms) => context.setTimeout(fn, ms), clear() { } }), reduced: () => false } };
    const keys = [];
    // 等待授权时页面每隔一会儿再读一次状态；测试里手动触发，不留真实计时器
    const timers = [];
    const context = {
        window, fetch, Number, Map, Set, Promise, console, Date,
        setTimeout: (fn, millis) => {
            if (millis === 1500) { timers.push(fn); return 0; }
            if (millis === 10000) { app.undoTimers.push(fn); return 0; }
            return setTimeout(fn, millis);
        },
        clearTimeout,
        Image: class { },
        Element: Node, localStorage: { getItem: () => costNoticeSeen ? "1" : null, setItem() { costNoticeSeen = true; } },
        document: {
            getElementById: element,
            createElement: (tag) => new Node(undefined, tag),
            querySelectorAll: () => [],
            addEventListener(type, fn) { if (type === "keydown") keys.push(fn); },
            activeElement: new Node(),
            body: new Node("body")
        }
    };
    vm.createContext(context);
    vm.runInContext(modelSource, context);
    vm.runInContext(read("commands.js"), context);
    vm.runInContext(page, context);
    return Object.assign(app, {
        element,
        timers,
        click: (id) => element(id).listeners.get("click")({}),
        buttons: () => element("x-recovery-actions").children,
        press: (index = 0) => app.element("x-recovery-actions").children[index].listeners.get("click")({}),
        key: (key, extra = {}) => keys.forEach((fn) => fn({ key, target: new Node(), preventDefault() { }, ...extra })),
        select: (id) => app.card(id).listeners.get("click")({ target: new Node() }),
        cards: () => element("x-grid").children.map((card) => String(card.dataset.id)),
        undoButton: () => element("toast").children.find((child) => child.className === "toast-action"),
        card: (id) => element("x-grid").children.find((card) => String(card.dataset.id) === id),
        open: (id) => app.card(id).listeners.get("dblclick")(),
        shown: () => element("x-side-handle").textContent,
        stageVideo: () => element("x-stage").querySelectorAll("video")[0]
    });
}

const post = (id, media = [photo(id)]) => ({ id, xPostId: String(id * 1000), authorUsername: `author${id}`, media });
const photo = (id) => ({ mediaKey: `m${id}`, mediaType: "photo", sortOrder: 0, sourceUrl: `https://pbs.twimg.com/media/${id}.jpg` });
const clip = (id) => ({ mediaKey: `v${id}`, mediaType: "animated_gif", sortOrder: 0 });

const quiet = { newCount: 0, existingCount: 0, unsupportedCount: 0, scannedCount: 0, pagesRequested: 0 };
const finishedSync = { recent: quiet, history: quiet, partial: false, historyStatus: "COMPLETE", recentStatus: "CAUGHT_UP" };

// 列表里的归档和跳过：服务端确实处理完就从待处理里去掉；ask 可以让某一件失败或拖住回执
function inbox(items, ask = () => ({ status: "SUCCESS" })) {
    const app = setup({ start: healthy, items });
    app.answer = async () => {
        const id = JSON.parse(app.bodies[app.bodies.length - 1]).itemIds[0];
        const result = await ask(id);
        if (result.status === "SUCCESS") app.items = app.items.filter((item) => item.id !== id);
        return { status: 200, body: { items: [{ status: result.status, reason: result.reason }], requestedCount: 1, skippedCount: result.status === "SUCCESS" ? 1 : 0 } };
    };
    app.acted = () => app.bodies.map((body) => JSON.parse(body).itemIds[0]);
    return app;
}

// 同步还在路上时打开预览，同步结束后列表刷新：这就是预览期间列表变化的真实路径
async function syncChangesListWhile(app, change) {
    let finish;
    app.hold.sync = new Promise((resolve) => { finish = resolve; });
    app.click("x-sync");
    await settle();
    await change();
    finish();
    await settle();
}

async function pressAndConfirm(app, index = 0) {
    app.press(index);
    await settle();
    app.element("x-confirm-ok").click();
    await settle();
}

test("a reconnect that is waiting or failed keeps Sync, because the saved login still works", async () => {
    for (const state of ["WAITING", "FAILED"]) {
        const app = setup({ start: healthy, connection: { state, savedLogin: "USABLE" } });
        await settle();
        assert.equal(app.element("x-sync").hidden, false, state);
        assert.equal(app.element("x-connect").hidden, true, state);
    }
});

test("with nothing connected the page says it is optional, sends people to Settings, and never syncs", async () => {
    const app = setup({ start: healthy, connection: { state: "DISCONNECTED", savedLogin: "NONE" } });
    await settle();
    assert.equal(app.element("x-sync").hidden, true);
    assert.equal(app.element("x-connect").hidden, false);
    assert.match(app.element("x-connect-text").textContent, /可选/);
    assert.equal(app.element("x-connect-link").textContent, "去设置");
    assert.match(html, /id="x-connect-link" href="\/c\/settings\.html\?from=x#x"/);
    assert.equal(app.syncs, 0);
});

test("a login finishing in the browser shows up here by itself, and does not sync", async () => {
    const app = setup({ start: healthy, connection: { state: "WAITING", savedLogin: "NONE" } });
    await settle();
    assert.equal(app.element("x-connect-title").textContent, "正在等待浏览器授权");
    assert.equal(app.element("x-sync").hidden, true);
    assert.equal(app.timers.length, 1);

    app.connection = { state: "CONNECTED", savedLogin: "USABLE" };
    app.timers.pop()();
    await settle();
    assert.equal(app.element("x-connect").hidden, true);
    assert.equal(app.element("x-sync").hidden, false);
    assert.equal(app.timers.length, 0, "nothing left to wait for");
    assert.equal(app.syncs, 0);
});

test("tokens the app cannot use are not offered a Sync button", async () => {
    const app = setup({ start: healthy, connection: { state: "DISCONNECTED", savedLogin: "UNUSABLE" } });
    await settle();
    assert.equal(app.element("x-sync").hidden, true);
    assert.equal(app.element("x-connect-link").textContent, "去重新授权");
});

test("a page with healthy progress offers nothing", async () => {
    const app = setup({ start: healthy });
    await settle();
    assert.equal(app.element("x-recovery").hidden, true);
});

test("invalid progress is offered as soon as the page opens, without any sync", async () => {
    const app = setup();
    await settle();
    assert.equal(app.element("x-recovery").hidden, false);
    assert.equal(app.element("x-recovery-title").textContent, "最新收藏的同步进度已失效");
    assert.deepEqual(app.posts, []);
    assert.equal(app.syncs, 0);
});

test("where X sync is off there is nothing to recover", async () => {
    const app = setup({ capabilities: { xImport: false } });
    await settle();
    assert.equal(app.element("x-recovery").hidden, true);
});

test("nothing is sent until the cost has been shown and accepted", async () => {
    const app = setup();
    await settle();
    app.press();
    await settle();
    assert.equal(app.element("x-confirm").hidden, false);
    assert.match(app.element("x-confirm-text").textContent, /同样计费/);
    assert.match(app.element("x-confirm-text").textContent, /最多读 100 条/);
    assert.deepEqual(app.posts, []);

    app.element("x-confirm-cancel").click();
    await settle();
    assert.equal(app.element("x-confirm").hidden, true);
    assert.deepEqual(app.posts, []);
    assert.equal(app.element("x-recovery").hidden, false);
});

test("confirming resets once, reads the real state back, and leaves syncing to the user", async () => {
    const app = setup();
    await settle();
    await pressAndConfirm(app);
    assert.deepEqual(app.posts, ["/api/x-import/sync/recent/reset"]);
    assert.equal(app.syncs, 0, "recovering never starts a sync by itself");
    assert.equal(app.element("x-recovery").hidden, true);
    assert.equal(app.element("x-result-head").textContent, "同步进度已重置");
    assert.match(app.element("x-result-detail").textContent, /没有读取 X/);
    assert.equal(app.element("x-sync").disabled, false);
});

test("progress with no owner names the account and offers both answers, each with its own confirmation", async () => {
    const unattributed = progress({ accountStatus: "UNATTRIBUTED", currentAccount: "@me" });
    const app = setup({ start: unattributed });
    await settle();
    assert.match(app.element("x-recovery-title").textContent, /@me/);
    assert.equal(app.buttons().length, 2);
    assert.match(app.buttons()[0].textContent, /@me/);
    assert.equal(app.buttons()[1].textContent, "不是，从头开始");

    app.press(1);
    await settle();
    assert.match(app.element("x-confirm-title").textContent, /从头开始/);
    app.element("x-confirm-cancel").click();
    await settle();
    assert.deepEqual(app.posts, [], "backing out clears nothing");

    await pressAndConfirm(app, 0);
    assert.deepEqual(app.posts, ["/api/x-import/sync/account/adopt"]);
    assert.equal(app.element("x-result-head").textContent, "已确认账号");
    assert.equal(app.syncs, 0);
});

test("the answer sent is bound to what was on the page when the button was drawn", async () => {
    const app = setup({ start: progress({ accountStatus: "UNATTRIBUTED", currentAccount: "@me", currentAccountId: "42", accountConfirmation: "null/42/t1" }) });
    await settle();
    app.press(0);
    await settle();
    app.progress = progress({ accountStatus: "UNATTRIBUTED", currentAccount: "@other", currentAccountId: "43", accountConfirmation: "null/43/t2" });
    app.element("x-confirm-ok").click();
    await settle();
    assert.deepEqual(JSON.parse(app.bodies[0]), { confirmation: "null/42/t1" });
});

test("an expired confirmation is reported, the page asks again about the new account, and nothing resyncs", async () => {
    const now = progress({ accountStatus: "UNATTRIBUTED", currentAccount: "@other", currentAccountId: "43", accountConfirmation: "null/43/t2" });
    const app = setup({
        start: progress({ accountStatus: "UNATTRIBUTED", currentAccount: "@me", currentAccountId: "42", accountConfirmation: "null/42/t1" }),
        answer: () => ({ status: 409, body: { code: "CONFIRMATION_EXPIRED" }, next: now })
    });
    await settle();
    await pressAndConfirm(app, 0);

    assert.equal(app.element("x-result-head").textContent, "账号状态已经变化");
    assert.match(app.element("x-recovery-title").textContent, /@other/);
    assert.match(app.buttons()[0].textContent, /@other/);
    assert.equal(app.buttons()[0].disabled, false);
    assert.equal(app.syncs, 0);

    app.answer = () => ({ status: 204 });
    await pressAndConfirm(app, 0);
    assert.deepEqual(JSON.parse(app.bodies[1]), { confirmation: "null/43/t2" }, "the new answer is about the new question");
    assert.equal(app.element("x-recovery").hidden, true);
});

test("the recovery panel lays out as one column so narrow windows keep the text readable", () => {
    const css = read("app.css");
    assert.match(html, /class="x-connect x-recovery" id="x-recovery"/);
    assert.match(css, /\.x-recovery \{ grid-template-columns: minmax\(0, 1fr\); \}/);
    assert.ok(css.indexOf(".x-recovery {") > css.indexOf(".x-connect {"), "it has to override the two-column layout");
    const buttons = /\.x-recovery-actions \.btn \{([^}]*)\}/.exec(css)[1];
    assert.match(buttons, /max-width: 100%/);
    assert.match(buttons, /height: auto/);
    assert.match(buttons, /white-space: normal/, "a long account name wraps instead of pushing the page sideways");
    assert.match(buttons, /overflow-wrap: anywhere/);
});

test("another account can only start over, and only after confirming", async () => {
    const app = setup({ start: progress({ accountStatus: "CHANGED", currentAccount: "@other", recentStatus: "INVALID" }) });
    await settle();
    assert.equal(app.buttons().length, 1, "invalid-progress resets wait until the account is settled");
    await pressAndConfirm(app);
    assert.deepEqual(app.posts, ["/api/x-import/sync/account/restart"]);
    assert.equal(app.element("x-result-head").textContent, "同步进度已清除");
    assert.equal(app.syncs, 0);
});

test("while an action is running a second click and a sync are both held back", async () => {
    let finish;
    const app = setup({ answer: () => new Promise((resolve) => { finish = () => resolve({ status: 204 }); }) });
    await settle();
    await pressAndConfirm(app);

    assert.equal(app.buttons()[0].disabled, true);
    assert.equal(app.buttons()[0].textContent, "正在处理…");
    assert.equal(app.element("x-sync").disabled, true);
    app.press();
    app.click("x-sync");
    await settle();
    assert.equal(app.posts.length, 1);
    assert.equal(app.syncs, 0);

    finish();
    await settle();
    assert.equal(app.element("x-sync").disabled, false);
    assert.equal(app.element("x-recovery").hidden, true);
});

test("a failed action says so and can be tried again", async () => {
    const app = setup({ answer: () => ({ status: 500, body: { message: "disk full" } }) });
    await settle();
    await pressAndConfirm(app);
    assert.equal(app.element("x-result-head").textContent, "这次操作没有完成");
    assert.match(app.element("x-result-detail").textContent, /disk full/);
    assert.equal(app.element("x-recovery").hidden, false);
    assert.equal(app.buttons()[0].disabled, false);
    assert.equal(app.buttons()[0].textContent, "重置进度");

    app.answer = () => ({ status: 204 });
    await pressAndConfirm(app);
    assert.equal(app.posts.length, 2);
    assert.equal(app.element("x-recovery").hidden, true);
});

test("archive and skip go to the item on screen after new likes pushed the list down", async () => {
    for (const button of ["x-side-archive", "x-side-skip"]) {
        const app = inbox([post(1), post(2), post(3)]);
        await settle();
        await syncChangesListWhile(app, async () => {
            app.open("2");
            assert.equal(app.shown(), "@author2");
            app.items = [post(9), ...app.items];
        });
        assert.equal(app.shown(), "@author2", "the refresh does not change what is on screen");

        app.click(button);
        await settle();
        assert.deepEqual(app.acted(), [2]);
        assert.equal(app.shown(), "@author3", "the next item in the list follows");
    }
});

test("the keyboard acts on the same item as the buttons", async () => {
    const app = inbox([post(1), post(2)]);
    await settle();
    await syncChangesListWhile(app, async () => { app.open("1"); app.items = [post(9), ...app.items]; });
    app.key("s");
    await settle();
    assert.deepEqual(app.acted(), [1]);
});

test("the position shown follows the item when the list moves under it", async () => {
    const app = inbox([post(1), post(2)]);
    await settle();
    await syncChangesListWhile(app, async () => { app.open("2"); app.items = [post(9), ...app.items]; });
    assert.match(app.element("x-side-meta").textContent, /第 3 \/ 3 件/);
});

test("an item that left the list stays on screen and is still what the keys act on", async () => {
    const app = inbox([post(1), post(2), post(3)]);
    await settle();
    await syncChangesListWhile(app, async () => { app.open("2"); app.items = [post(1), post(3)]; });
    assert.equal(app.shown(), "@author2", "no swap under the user's hand");
    assert.equal(app.element("x-side-meta").textContent, "", "it has no place in this list");

    app.click("x-side-archive");
    await settle();
    assert.deepEqual(app.acted(), [2]);
    assert.equal(app.shown(), "@author3", "its old position now holds the next item");
});

test("from an item that left the list, next and previous land on its old neighbours", async () => {
    const app = inbox([post(1), post(2), post(3)]);
    await settle();
    await syncChangesListWhile(app, async () => { app.open("2"); app.items = [post(1), post(3)]; });
    app.key("ArrowDown");
    assert.equal(app.shown(), "@author3");

    const back = inbox([post(1), post(2), post(3)]);
    await settle();
    await syncChangesListWhile(back, async () => { back.open("2"); back.items = [post(1), post(3)]; });
    back.key("ArrowUp");
    assert.equal(back.shown(), "@author1");
});

test("after archiving the last item the preview lands on the one before it, and closes when nothing is left", async () => {
    const app = inbox([post(1), post(2)]);
    await settle();
    app.open("2");
    app.click("x-side-archive");
    await settle();
    assert.equal(app.shown(), "@author1");
    assert.equal(app.element("x-preview").hidden, false);

    app.click("x-side-archive");
    await settle();
    assert.equal(app.element("x-preview").hidden, true);
    assert.deepEqual(app.acted(), [2, 1]);
});

test("a failed archive stays on the item and says why, even when the item has left the list", async () => {
    const app = inbox([post(1), post(2)], () => ({ status: "FAILED", reason: "download failed" }));
    await settle();
    app.open("1");
    app.click("x-side-archive");
    await settle();
    assert.equal(app.shown(), "@author1");
    assert.equal(app.element("x-side-problem").hidden, false);

    const gone = inbox([post(1), post(2)], () => ({ status: "FAILED", reason: "download failed" }));
    await settle();
    await syncChangesListWhile(gone, async () => { gone.open("1"); gone.items = [post(2)]; });
    gone.click("x-side-archive");
    await settle();
    assert.equal(gone.shown(), "@author1");
    assert.match(gone.element("x-side-problem").textContent, /下载失败/);
});

test("moving on while an action is running stays where the user went", async () => {
    let finish;
    const pages = [photo(3), { ...photo(33), sortOrder: 1 }];
    const app = inbox([post(1), post(2), post(3, pages)], () => new Promise((resolve) => { finish = () => resolve({ status: "SUCCESS" }); }));
    await settle();
    app.open("1");
    app.click("x-side-archive");
    await settle();
    app.key("ArrowDown");
    app.key("ArrowDown");
    app.key("ArrowRight");
    assert.equal(app.shown(), "@author3");
    const counter = () => app.element("x-stage").children.at(-1).textContent;
    assert.equal(counter(), "2 / 2");

    finish();
    await settle();
    assert.equal(app.shown(), "@author3");
    assert.equal(counter(), "2 / 2", "not thrown back to the first page of the post");
    assert.deepEqual(app.acted(), [1]);
    assert.match(app.element("x-side-meta").textContent, /第 2 \/ 2 件/);
});

test("a second press while the list is still refreshing does not act twice", async () => {
    const app = inbox([post(1), post(2)]);
    await settle();
    app.open("1");
    let release;
    app.hold.list = new Promise((resolve) => { release = resolve; });
    app.click("x-side-archive");
    await settle();
    assert.deepEqual(app.acted(), [1]);

    app.key("a");
    app.key("a");
    await settle();
    assert.deepEqual(app.acted(), [1], "the refresh has not told the page what is next yet");

    app.hold.list = null;
    release();
    await settle();
    assert.equal(app.shown(), "@author2");
    assert.equal(app.element("x-archive").disabled, false, "and the page takes actions again afterwards");
});

test("a preview video is released when the next item replaces it and when the preview closes", async () => {
    const app = inbox([post(1, [clip(1)]), post(2, [clip(2)])]);
    await settle();
    app.open("1");
    const first = app.stageVideo();
    assert.equal(first.src, "/api/x-import/inbox/1/media/v1/content");

    app.key("ArrowDown");
    assert.equal(first.paused, true);
    assert.equal(first.attributes.has("src"), false);
    assert.equal(first.loads, 1);
    assert.equal(app.element("x-stage").querySelectorAll("video").length, 1, "only the current one is on stage");

    const second = app.stageVideo();
    app.key("Escape");
    assert.equal(second.paused, true, "stops at once");
    assert.equal(second.src, "/api/x-import/inbox/2/media/v2/content", "the frame stays for the fade");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(second.attributes.has("src"), false);
    assert.equal(second.loads, 1);
    assert.equal(app.element("x-stage").children.length, 0);
});

test("a list refresh does not restart the video on screen", async () => {
    const app = inbox([post(1, [clip(1)]), post(2)]);
    await settle();
    let playing;
    await syncChangesListWhile(app, async () => {
        app.open("1");
        playing = app.stageVideo();
        app.items = [post(9), ...app.items];
    });
    assert.equal(app.stageVideo(), playing, "the same element, still on stage");
    assert.equal(playing.paused, undefined);
    assert.equal(playing.loads, undefined);
});

test("a card that leaves the list releases its video; the others keep theirs", async () => {
    const app = inbox([post(1, [clip(1)]), post(2, [clip(2)])]);
    await settle();
    const leaving = app.card("1").querySelectorAll("video")[0];
    const staying = app.card("2").querySelectorAll("video")[0];
    app.card("1").listeners.get("click")({ target: { closest: () => null } });
    app.click("x-archive");
    await settle();
    assert.equal(app.card("1"), undefined);
    assert.equal(leaving.attributes.has("src"), false);
    assert.equal(leaving.loads, 1);
    assert.equal(staying.loads, undefined);
    assert.ok(staying.src);
});

/*
 * 一个按请求真正改状态的收藏库：跳过移到“最近跳过”，放回按 id 排回原位，归档就离开。
 * 每个请求的地址和 id 都记下来，用来核对先后顺序。
 */
function library(ids, { failSkip = false } = {}) {
    const app = setup({ start: healthy, items: ids.map((id) => post(id)) });
    app.calls = [];
    app.skipTimes = 0;
    app.answer = async () => {
        const url = app.posts.at(-1);
        const itemIds = JSON.parse(app.bodies.at(-1)).itemIds;
        const { skipToken } = JSON.parse(app.bodies.at(-1));
        app.calls.push([url.replace("/api/x-import/inbox/", ""), itemIds, ...(skipToken ? [skipToken] : [])]);
        if (url.endsWith("/skip")) {
            if (failSkip) return { status: 500, body: {} };
            const at = `t${++app.skipTimes}`;
            const moved = app.items.filter((item) => itemIds.includes(item.id)).map((item) => ({ ...item, skipToken: at }));
            app.items = app.items.filter((item) => !itemIds.includes(item.id));
            app.skipped = [...moved, ...app.skipped];
            return { status: 200, body: { requestedCount: itemIds.length, skippedCount: moved.length,
                skippedIds: moved.map((item) => item.id), skipToken: moved.length ? at : null } };
        }
        if (url.endsWith("/unskip")) {
            // 和服务端一样：带着凭据的撤销只放回那一次跳过的
            const restores = (item) => itemIds.includes(item.id) && (!skipToken || item.skipToken === skipToken);
            const back = app.skipped.filter(restores);
            app.skipped = app.skipped.filter((item) => !restores(item));
            app.items = [...app.items, ...back].sort((a, b) => a.id - b.id);
            return { status: 200, body: { requestedCount: itemIds.length, restoredCount: back.length } };
        }
        app.items = app.items.filter((item) => item.id !== itemIds[0]);
        return { status: 200, body: { items: [{ status: "SUCCESS" }], requestedCount: 1 } };
    };
    return app;
}

test("first sync asks about billing, and zero results require confirmation again before any request", async () => {
    const app = setup({ start: healthy, costNoticeSeen: false });
    app.syncReply = [200, { ...finishedSync, recent: { ...quiet, existingCount: 25, scannedCount: 25, pagesRequested: 1 } }];
    await settle();

    app.click("x-sync");
    assert.equal(app.syncs, 0);
    assert.match(app.element("x-confirm-text").textContent, /最多读 100 条.*展开的作者和图片信息/);
    assert.doesNotMatch(app.element("x-confirm-text").textContent, /US\$/);
    app.element("x-confirm-ok").click();
    let release;
    app.hold.sync = new Promise((resolve) => { release = resolve; });
    await settle();
    assert.equal(app.syncs, 1);
    assert.equal(app.element("x-sync").textContent, "同步中…");
    assert.equal(app.element("x-sync").disabled, true);
    app.click("x-sync");
    assert.equal(app.syncs, 1);
    release();
    await settle();

    app.click("x-sync");
    app.click("x-sync");
    assert.match(app.element("x-confirm-text").textContent, /上一次同步没有发现新的收藏，继续同步仍会产生 X API 费用/);
    assert.equal(app.syncs, 1);
    app.element("x-confirm-cancel").click();
    await settle();
    assert.equal(app.syncs, 1);

    app.click("x-sync");
    app.syncReply = [200, { ...finishedSync, recent: { ...quiet, newCount: 1, scannedCount: 25, pagesRequested: 1 } }];
    app.element("x-confirm-ok").click();
    await settle();
    assert.equal(app.syncs, 2);
    app.click("x-sync");
    await settle();
    assert.equal(app.syncs, 3);
    assert.equal(app.element("x-confirm").hidden, true);
});

test("the sync button always says the post limit and what X also bills", async () => {
    const app = setup({ start: healthy });
    await settle();
    assert.equal(app.element("x-sync-cost").hidden, false);
    assert.equal(app.element("x-sync-cost-text").textContent, "每次同步最多读 100 条");
    assert.match(app.element("x-sync-billing").textContent, /展开的作者和图片信息/);
    assert.match(html, /href="\/c\/settings\.html#x-read-limit">调整</);

    const away = setup({ start: healthy, connection: { state: "DISCONNECTED", savedLogin: "NONE" } });
    await settle();
    assert.equal(away.element("x-sync-cost").hidden, true, "no estimate without a sync to estimate");
});

test("a skip can be undone from its toast, and Ctrl+Z undoes only the latest one while it shows", async () => {
    const app = library([1, 2, 3]);
    await settle();
    app.select("2");
    app.click("x-skip");
    await settle();
    assert.deepEqual(app.cards(), ["1", "3"]);
    assert.equal(app.undoButton().textContent, "撤销");

    app.undoButton().listeners.get("click")({});
    await settle();
    assert.deepEqual(app.calls.at(-1), ["unskip", [2], "t1"], "the undo names the skip it belongs to");
    assert.deepEqual(app.cards(), ["1", "2", "3"], "back in its place");
    assert.match(app.element("toast").textContent, /已撤销，1 件放回待整理/);
    assert.equal(app.undoButton(), undefined, "an undo cannot itself be undone twice");

    app.select("1");
    app.click("x-skip");
    await settle();
    app.select("3");
    app.click("x-skip");
    await settle();
    app.key("z", { ctrlKey: true });
    await settle();
    assert.deepEqual(app.calls.at(-1), ["unskip", [3], "t3"], "only the skip the toast is about");
    assert.deepEqual(app.cards(), ["2", "3"]);

    app.select("2");
    app.click("x-skip");
    await settle();
    app.undoTimers.at(-1)();
    const before = app.calls.length;
    app.key("z", { ctrlKey: true });
    await settle();
    assert.equal(app.calls.length, before, "after ten seconds the toast is gone and so is the undo");
});

test("archive the chosen, skip the rest: asks with both counts, skips first, then archives one by one", async () => {
    const app = library([1, 2, 3, 4]);
    await settle();
    assert.equal(app.element("x-bar").hidden, true);
    app.select("1");
    app.select("3");
    assert.equal(app.element("x-archive-rest").hidden, false);
    assert.equal(app.element("x-archive-rest").textContent, "归档，跳过其余 2 件…");

    app.click("x-archive-rest");
    await settle();
    assert.equal(app.element("x-confirm").hidden, false);
    assert.equal(app.element("x-confirm-title").textContent, "归档 2 件，跳过本页其余 2 件？");
    assert.equal(app.calls.length, 0, "nothing happens before the answer");
    app.element("x-confirm-ok").click();
    await settle();
    await settle();

    assert.deepEqual(app.calls, [["skip", [2, 4]], ["import", [1]], ["import", [3]]]);
    assert.deepEqual(app.cards(), []);
    assert.match(app.element("toast").textContent, /已归档 2 件，跳过 2 件/);
    assert.equal(app.undoButton().textContent, "撤销跳过");

    app.undoButton().listeners.get("click")({});
    await settle();
    assert.deepEqual(app.calls.at(-1), ["unskip", [2, 4], "t1"], "the archived ones are not touched");
    assert.deepEqual(app.cards(), ["2", "4"]);
});

test("archive-and-skip is offered only when something on the page is left unchosen, and cancelling does nothing", async () => {
    const app = library([1, 2]);
    await settle();
    app.click("x-select-page");
    assert.equal(app.element("x-archive-rest").hidden, true, "with everything chosen it is just Archive");
    app.select("2");
    assert.equal(app.element("x-archive-rest").hidden, false);

    app.click("x-archive-rest");
    await settle();
    app.element("x-confirm-cancel").click();
    await settle();
    assert.deepEqual(app.calls, []);
    assert.deepEqual(app.cards(), ["1", "2"]);
});

test("when the skip cannot be confirmed, nothing is archived", async () => {
    const app = library([1, 2], { failSkip: true });
    await settle();
    app.select("1");
    app.click("x-archive-rest");
    await settle();
    app.element("x-confirm-ok").click();
    await settle();
    assert.deepEqual(app.calls, [["skip", [2]]]);
    assert.match(app.element("toast").textContent, /这次没有归档/);
    assert.equal(app.undoButton(), undefined);
});

test("recently skipped lists the skipped, puts chosen ones back, and offers no sync, archive or skip", async () => {
    const app = library([1, 2, 3]);
    await settle();
    app.select("1");
    app.select("2");
    app.click("x-skip");
    await settle();

    app.click("x-view-skipped");
    await settle();
    assert.match(app.lists.at(-1), /^\/api\/x-import\/inbox\/skipped\?page=0&size=40$/);
    assert.equal(app.element("x-view-skipped").attributes.get("aria-pressed"), "true");
    assert.equal(app.element("x-sync").hidden, true);
    assert.equal(app.element("x-sync-cost").hidden, true);
    assert.equal(app.element("x-recovery").hidden, true);
    assert.match(app.element("x-count").textContent, /2 件已跳过/);

    app.select("2");
    assert.equal(app.element("x-restore").hidden, false);
    assert.equal(app.element("x-archive").hidden, true);
    assert.equal(app.element("x-skip").hidden, true);
    assert.equal(app.element("x-archive-rest").hidden, true);
    app.key("a");
    app.key("s");
    await settle();
    assert.equal(app.calls.length, 1, "the archive and skip keys do nothing here");

    app.click("x-restore");
    await settle();
    assert.deepEqual(app.calls.at(-1), ["unskip", [2]]);
    assert.deepEqual(app.cards(), ["1"]);
    assert.match(app.element("toast").textContent, /已放回 1 件/);

    app.click("x-view-pending");
    await settle();
    assert.deepEqual(app.cards(), ["2", "3"]);
    assert.equal(app.element("x-sync").hidden, false);
});

test("in recently skipped the preview puts the item back instead of archiving or skipping it", async () => {
    const app = library([1, 2]);
    await settle();
    app.click("x-select-page");
    app.click("x-skip");
    await settle();
    app.click("x-view-skipped");
    await settle();
    app.open("1");
    assert.equal(app.element("x-side-archive").hidden, true);
    assert.equal(app.element("x-side-skip").hidden, true);
    assert.equal(app.element("x-side-restore").hidden, false);
    app.click("x-side-restore");
    await settle();
    assert.deepEqual(app.calls.at(-1), ["unskip", [1]]);
    assert.equal(app.shown(), "@author2", "the next skipped item follows");
});

test("dismiss confirms both batch and preview actions and refreshes Recently skipped", async () => {
    const app = setup({ start: healthy, items: [post(9)] });
    app.skipped = [post(1), post(2), post(3)];
    app.answer = () => {
        const ids = JSON.parse(app.bodies.at(-1)).itemIds;
        app.skipped = app.skipped.filter((item) => !ids.includes(item.id));
        return { status: 200, body: { requestedCount: ids.length, dismissedCount: ids.length } };
    };
    await settle();
    assert.equal(app.element("x-dismiss").hidden, true);
    app.click("x-view-skipped");
    await settle();
    app.select("1");
    app.select("2");
    app.click("x-dismiss");
    assert.match(app.element("x-confirm-title").textContent, /移除 2 件/);
    assert.match(app.element("x-confirm-text").textContent, /后续同步.*待整理/);
    assert.deepEqual(app.posts, []);
    app.element("x-confirm-cancel").click();
    await settle();
    assert.deepEqual(app.cards(), ["1", "2", "3"]);

    app.click("x-dismiss");
    app.element("x-confirm-ok").click();
    await settle();
    assert.deepEqual(JSON.parse(app.bodies.at(-1)), { itemIds: [1, 2] });
    assert.equal(app.posts.at(-1), "/api/x-import/inbox/dismiss");
    assert.deepEqual(app.cards(), ["3"]);
    assert.match(app.element("x-count").textContent, /1 件已跳过/);
    assert.match(app.element("toast").textContent, /移除 2 件/);

    app.open("3");
    app.click("x-side-dismiss");
    app.element("x-confirm-ok").click();
    await settle();
    assert.deepEqual(JSON.parse(app.bodies.at(-1)), { itemIds: [3] });
    assert.deepEqual(app.cards(), []);
    assert.equal(app.element("x-preview").hidden, true);
});

test("selection bars distinguish deselecting from dismissing and keep the gallery Done button", () => {
    const mobile = read("../m/x.html");
    assert.match(html, /id="x-clear"[^>]*>取消选择</);
    assert.match(read("trash.html"), /id="trash-clear-btn"[^>]*>取消选择</);
    assert.match(mobile, /id="mx-clear"[^>]*>取消选择</);
    assert.doesNotMatch(mobile + read("../m/x.js"), /从最近跳过移除|inbox\/dismiss/);
    assert.match(read("index.html"), /id="bb-done"[^>]*>完成<kbd>Esc<\/kbd>/);
});

test("an undo takes back only what the server says this skip changed, not what another window skipped", async () => {
    const app = library([1, 2, 3]);
    await settle();
    // Another window skips 2 while this page still shows it.
    app.skipped = [{ ...app.items.find((item) => item.id === 2), skipToken: "elsewhere" }];
    app.items = app.items.filter((item) => item.id !== 2);
    app.select("1");
    app.select("2");
    app.click("x-skip");
    await settle();
    assert.match(app.element("toast").textContent, /已跳过 1 件/);

    app.key("z", { ctrlKey: true });
    await settle();
    assert.deepEqual(app.calls.at(-1), ["unskip", [1], "t1"]);
    assert.deepEqual(app.cards(), ["1", "3"], "the other window's skip stays");
    assert.deepEqual(app.skipped.map((item) => item.id), [2]);
});

test("an old undo cannot take back a later skip of the same item", async () => {
    const app = library([1, 2]);
    await settle();
    app.select("1");
    app.click("x-skip");
    await settle();
    const stale = app.undoButton();
    // Elsewhere: put back, then skipped again.
    app.skipped = app.skipped.map((item) => ({ ...item, skipToken: "later" }));
    stale.listeners.get("click")({});
    await settle();
    assert.deepEqual(app.calls.at(-1), ["unskip", [1], "t1"]);
    assert.deepEqual(app.skipped.map((item) => item.id), [1], "the later skip stands");
    assert.match(app.element("toast").textContent, /已撤销，0 件放回待整理/);
});

test("a skip that changed nothing offers nothing to undo", async () => {
    const app = library([1, 2]);
    await settle();
    app.items = [];
    app.select("1");
    app.click("x-skip");
    await settle();
    assert.match(app.element("toast").textContent, /已跳过 0 件/);
    assert.equal(app.undoButton(), undefined);
});

test("sync asks for the limit the page shows, and a changed limit reads nothing and is shown for a new decision", async () => {
    const app = library([1]);
    await settle();
    app.click("x-sync");
    await settle();
    assert.equal(app.syncUrls.at(-1), "/api/x-import/sync?readLimit=100&mode=LATEST_FIRST");

    app.syncReply = [409, { code: "READ_LIMIT_CHANGED", readLimit: 200, message: "changed" }];
    const lists = app.lists.length;
    app.click("x-sync");
    await settle();
    assert.equal(app.syncs, 2, "no second attempt by itself");
    assert.equal(app.element("x-sync-cost-text").textContent, "每次同步最多读 200 条");
    assert.equal(app.element("x-result-head").textContent, "读取上限已经改了，这次没有同步");
    assert.match(app.element("x-result-detail").textContent, /没有读取 X/);
    assert.equal(app.element("x-result-actions").children[0].href, "/c/settings.html#x-read-limit");
    assert.equal(app.lists.length, lists, "nothing to reload: nothing was read");

    app.syncReply = null;
    app.click("x-sync");
    await settle();
    assert.equal(app.syncUrls.at(-1), "/api/x-import/sync?readLimit=200&mode=LATEST_FIRST", "the next press is for the limit now shown");
});

test("the backfill button shows only while older Likes are left, and asks for CONTINUE_BACKFILL", async () => {
    const app = library([1]);
    await settle();
    assert.equal(app.element("x-sync").hidden, false);
    assert.equal(app.element("x-backfill").hidden, true, "nothing older to fetch: one button");

    app.progress = progress({ hasBackfillPending: true });
    app.syncReply = [200, { ...finishedSync, mode: "LATEST_FIRST", head: { ...quiet, newCount: 3 }, headStatus: "CAUGHT_UP",
        recentStatus: "ACTIVE", hasBackfillPending: true }];
    app.click("x-sync");
    await settle();
    assert.equal(app.syncUrls.at(-1), "/api/x-import/sync?readLimit=100&mode=LATEST_FIRST");
    assert.equal(app.element("x-result-head").textContent, "新收藏 +3，已补齐");
    assert.match(app.element("x-result-detail").textContent, /继续拉取更早收藏/);
    assert.equal(app.element("x-backfill").hidden, false);

    app.syncReply = [200, { ...finishedSync, mode: "CONTINUE_BACKFILL", recent: { ...quiet, newCount: 25, pagesSaved: 1 },
        recentStatus: "ACTIVE", headStatus: "CAUGHT_UP", hasBackfillPending: true }];
    let release;
    app.hold.sync = new Promise((resolve) => { release = resolve; });
    app.click("x-backfill");
    await settle();
    assert.equal(app.element("x-backfill").textContent, "拉取中…");
    assert.equal(app.element("x-sync").disabled, true, "one sync at a time");
    release();
    await settle();
    assert.equal(app.syncUrls.at(-1), "/api/x-import/sync?readLimit=100&mode=CONTINUE_BACKFILL");
    assert.equal(app.element("x-result-head").textContent, "拉取到 25 件更早的收藏");
    assert.equal(app.element("x-backfill").disabled, false);
});

test("a sync already running elsewhere reads nothing and says so", async () => {
    const app = library([1]);
    await settle();
    app.syncReply = [409, { code: "SYNC_IN_PROGRESS", message: "running" }];
    const lists = app.lists.length;
    app.click("x-sync");
    await settle();
    assert.equal(app.element("x-result-head").textContent, "另一次同步还在进行");
    assert.match(app.element("x-result-detail").textContent, /没有读取 X/);
    assert.equal(app.lists.length, lists, "nothing to reload: nothing was read");
    assert.equal(app.syncs, 1, "no retry by itself");
});

test("switching lists drops the old cards at once, and a failed load shows no cards from the other list", async () => {
    const app = library([1, 2, 3]);
    await settle();
    app.select("1");
    app.click("x-skip");
    await settle();
    app.click("x-view-skipped");
    await settle();
    assert.deepEqual(app.cards(), ["1"]);

    let release;
    app.hold.list = new Promise((resolve) => { release = resolve; });
    app.select("1");
    app.click("x-view-pending");
    await settle();
    assert.deepEqual(app.cards(), [], "no skipped cards under the 待整理 label");
    assert.equal(app.element("x-bar").hidden, true, "nothing left to act on");
    assert.equal(app.element("x-loading").textContent, "正在载入…");

    app.failList = true;
    release();
    await settle();
    assert.deepEqual(app.cards(), []);
    assert.match(app.element("x-loading").textContent, /^收件箱载入失败/);
    assert.equal(app.element("x-loading").hidden, false);
});

/*
 * 整理动效：给假节点补上 animate / getBoundingClientRect，模拟能播动画的浏览器。
 * 不能播时（上面所有用例）一切照旧瞬间完成；能播时，去向和补位按下面的约定发生，且不改变“处理的是哪一件”。
 */
async function withMotion(run) {
    const animations = [];
    const proto = Node.prototype;
    proto.animate = function (frames, options) {
        const animation = { el: this, frames, options, onfinish: null, cancel() { } };
        animations.push(animation);
        return animation;
    };
    // 位置跟着在父节点里的序号走：卡片换了格子，量出来的位置就不同
    proto.getBoundingClientRect = function () {
        const index = this.parent ? this.parent.children.indexOf(this) : 0;
        return { left: 10 + index * 210, top: 20, width: 200, height: 260 };
    };
    try {
        await run(animations);
    } finally {
        delete proto.animate;
        delete proto.getBoundingClientRect;
    }
}

test("in the preview, an archived image lifts away and a skipped one slides left, while the next item shows at once", async () => {
    await withMotion(async (animations) => {
        const app = inbox([post(1), post(2), post(3)]);
        await settle();
        app.open("1");
        const first = app.element("x-stage").querySelectorAll("img")[0];
        app.key("a");
        await settle();
        assert.equal(app.shown(), "@author2", "the next item does not wait for the send-off");
        assert.equal(first.className, "x-ghost");
        assert.equal(first.parent.id, "body", "the old image leaves from above the stage");
        const lift = animations.find((a) => a.el === first);
        assert.match(lift.frames[1].transform, /translateY\(-/);
        assert.equal(lift.frames[1].opacity, 0);
        lift.onfinish();
        assert.equal(first.parent, null, "the stand-in is removed once it has gone");

        const second = app.element("x-stage").querySelectorAll("img")[0];
        app.key("s");
        await settle();
        assert.deepEqual(app.acted(), [1, 2]);
        const slide = animations.find((a) => a.el === second);
        assert.match(slide.frames[1].transform, /translateX\(-/);
        assert.equal(app.shown(), "@author3");
    });
});

test("an item that could not be archived stays on the stage without a send-off", async () => {
    await withMotion(async (animations) => {
        const app = inbox([post(1), post(2)], () => ({ status: "FAILED", reason: "DOWNLOAD_FAILED" }));
        await settle();
        app.open("1");
        const first = app.element("x-stage").querySelectorAll("img")[0];
        app.key("a");
        await settle();
        assert.equal(app.shown(), "@author1");
        assert.equal(animations.some((a) => a.el === first), false);
    });
});

test("archiving from the list fades the card out in place and slides the rest into the gap", async () => {
    await withMotion(async (animations) => {
        const app = inbox([post(1), post(2), post(3)]);
        await settle();
        app.select("1");
        app.click("x-archive");
        await settle();
        const gone = app.card("1");
        assert.ok(gone, "the card stays until its fade has played");
        assert.deepEqual(app.cards(), ["2", "3", "1"], "it no longer holds a place in the order");
        const fade = animations.find((a) => a.el === gone);
        assert.equal(fade.frames[1].opacity, 0);
        const slides = animations.filter((a) => a.el !== gone && /translate\(/.test(String(a.frames[0].transform)));
        assert.deepEqual(slides.map((a) => String(a.el.dataset.id)), ["2", "3"]);
        fade.onfinish();
        assert.deepEqual(app.cards(), ["2", "3"]);
    });
});

test("switching views replaces the whole list at once, without fading or sliding", async () => {
    await withMotion(async (animations) => {
        const app = inbox([post(1), post(2)]);
        app.skipped = [post(7)];
        await settle();
        app.click("x-view-skipped");
        await settle();
        assert.deepEqual(app.cards(), ["7"]);
        assert.equal(animations.length, 0);
    });
});
