const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (name) => readFileSync(path.resolve(__dirname, "../../main/resources/static/c", name), "utf8");
const source = read("c-usage.js");
const html = read("settings.html");
const css = read("app.css");

class ClassList {
    constructor() { this.set = new Set(); }
    add(name) { this.set.add(name); }
    remove(name) { this.set.delete(name); }
    toggle(name, force) {
        if (force === undefined) {
            if (this.set.has(name)) { this.set.delete(name); return false; }
            this.set.add(name); return true;
        }
        if (force) this.set.add(name); else this.set.delete(name);
        return !!force;
    }
    contains(name) { return this.set.has(name); }
}

class Node {
    constructor(tag = "div") {
        this.tag = tag;
        this.listeners = new Map();
        this.children = [];
        this.dataset = {};
        this.style = {};
        this.className = "";
        this.classList = new ClassList();
        this.hidden = false;
        this.disabled = false;
        this.textContent = "";
        this.href = "";
        this.type = "";
        this.attributes = {};
    }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    setAttribute(name, value) { this.attributes[name] = value; }
    replaceChildren(...children) { this.children = children; }
    appendChild(child) { this.children.push(child); return child; }
    allText() { return [this.textContent, ...this.children.map((c) => c.allText())].join(""); }
    fire(type, event = {}) {
        const fn = this.listeners.get(type);
        if (fn) return fn({ target: this, preventDefault() { }, ...event });
        return undefined;
    }
}

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve)); };

const two = (n) => String(n).padStart(2, "0");

const sampleParts = (overrides = {}) => [
    { key: "ORIGINALS", bytes: overrides.ORIGINALS ?? 10 * 1024 * 1024 },
    { key: "THUMBNAILS", bytes: overrides.THUMBNAILS ?? 2 * 1024 * 1024 },
    { key: "DATABASE", bytes: overrides.DATABASE ?? 512 * 1024 },
    { key: "TRASH", bytes: overrides.TRASH ?? 1536 * 1024, works: overrides.trashWorks ?? 2 },
    { key: "UPGRADE_BACKUPS", bytes: overrides.UPGRADE_BACKUPS ?? 4 * 1024 * 1024 },
    { key: "RECOVERY", bytes: overrides.RECOVERY ?? 3 * 1024 * 1024 },
    { key: "OTHER", bytes: overrides.OTHER ?? 1024 * 1024 }
];

const sumParts = (parts) => parts.reduce((acc, p) => acc + p.bytes, 0);

const makeResult = (overrides = {}, partOverrides = {}) => {
    const parts = sampleParts(partOverrides);
    return {
        finishedAt: overrides.finishedAt ?? new Date().toISOString(),
        totalBytes: overrides.totalBytes ?? sumParts(parts),
        unreadable: overrides.unreadable ?? 0,
        parts
    };
};

async function setup({ initialGet, initialScan, onRequest } = {}) {
    const nodes = new Map();
    const docListeners = new Map();
    const element = (id) => {
        if (!nodes.has(id)) nodes.set(id, new Node());
        return nodes.get(id);
    };
    const document = {
        hidden: false,
        getElementById: element,
        createElement: (tag) => new Node(tag),
        addEventListener: (type, fn) => docListeners.set(type, fn)
    };
    const requests = [];
    const toasts = [];
    const timers = [];
    let nextTimerId = 1;
    const reply = (status, body) => ({
        ok: status >= 200 && status < 400,
        status,
        json: async () => body
    });

    const fetch = async (url, options = {}) => {
        const method = options.method || "GET";
        requests.push([url, method, options.body]);
        if (onRequest) {
            const custom = await onRequest(url, method, options.body);
            if (custom) return reply(...custom);
        }
        if (url === "/api/desktop/storage-usage" && method === "GET") {
            return reply(...(initialGet || [200, { state: "IDLE", scannedFiles: 0, failure: null, disk: null, result: null }]));
        }
        if (url === "/api/desktop/storage-usage/scan" && method === "POST") {
            return reply(...(initialScan || [200, { state: "RUNNING", scannedFiles: 0, failure: null, disk: null, result: null }]));
        }
        return reply(404, {});
    };

    const window = {
        CMotion: { toast: (_node, text) => toasts.push(text) }
    };

    const context = {
        window,
        document,
        fetch,
        String,
        Number,
        Math,
        Date,
        Error,
        JSON,
        Promise,
        Array,
        Map,
        setTimeout: (fn, millis) => {
            const id = nextTimerId++;
            timers.push({ id, fn, millis, active: true });
            return id;
        },
        clearTimeout: (id) => {
            const t = timers.find((entry) => entry.id === id);
            if (t) t.active = false;
        }
    };

    vm.createContext(context);
    vm.runInContext(source, context);
    await settle();

    const runTimers = async (millis) => {
        const due = timers.filter((t) => t.active && t.millis === millis);
        due.forEach((t) => { t.active = false; t.fn(); });
        await settle();
    };

    return {
        element,
        document,
        docListeners,
        requests,
        toasts,
        timers,
        runTimers
    };
}

test("HTML structure places the usage card inside #data above data-open and leaves #look intact", () => {
    const dataSection = html.slice(html.indexOf('id="data"'), html.indexOf('id="backup"'));
    assert.ok(dataSection.includes('id="data-dir"'));
    assert.ok(dataSection.includes('id="usage-card"'));
    assert.ok(dataSection.includes('id="data-open"'));
    assert.ok(dataSection.indexOf('id="data-dir"') < dataSection.indexOf('id="usage-card"'));
    assert.ok(dataSection.indexOf('id="usage-card"') < dataSection.indexOf('id="data-open"'));
    assert.match(html, /<script src="c-usage\.js" defer><\/script>/);
    assert.match(html, /id="look"/);
    assert.match(css, /\.usage-card \{[^}]*background: var\(--well\);/);
    assert.match(css, /\[data-part="DATABASE"\] \{ --usage-color: color-mix\(in srgb, var\(--accent-text\) 32%, transparent\); \}/);
    assert.match(css, /@media \(max-width: 560px\) \{[\s\S]*\.usage-action/);
});

test("startup reads cached snapshot first, then triggers non-forced scan; refresh forces scan", async () => {
    const cachedResult = makeResult();
    const app = await setup({
        initialGet: [200, { state: "DONE", scannedFiles: 12, failure: null, disk: { root: "E:\\", usableBytes: 412 * 1024 ** 3, totalBytes: 931 * 1024 ** 3, low: false }, result: cachedResult }],
        initialScan: [200, { state: "DONE", scannedFiles: 12, failure: null, disk: { root: "E:\\", usableBytes: 412 * 1024 ** 3, totalBytes: 931 * 1024 ** 3, low: false }, result: cachedResult }]
    });

    assert.deepEqual(app.requests, [
        ["/api/desktop/storage-usage", "GET", undefined],
        ["/api/desktop/storage-usage/scan", "POST", '{"force":false}']
    ]);
    assert.equal(app.element("usage-disk").textContent, "所在磁盘 E:\\ 剩余 412 GB，共 931 GB");
    assert.equal(app.element("usage-disk-warn").hidden, true);
    assert.equal(app.toasts.length, 0);

    app.element("usage-refresh").fire("click");
    await settle();
    assert.deepEqual(app.requests.at(-1), ["/api/desktop/storage-usage/scan", "POST", '{"force":true}']);
});

test("first-time scan delays progress bar by 200ms, polls every 1s, and finishes without toast", async () => {
    const finalResult = makeResult({}, { UPGRADE_BACKUPS: 0, RECOVERY: 0 });
    let pollStep = 0;
    const app = await setup({
        initialGet: [200, { state: "IDLE", scannedFiles: 0, failure: null, disk: null, result: null }],
        initialScan: [200, { state: "RUNNING", scannedFiles: 0, failure: null, disk: null, result: null }],
        onRequest: (url, method) => {
            if (url === "/api/desktop/storage-usage" && method === "GET" && pollStep > 0) {
                if (pollStep === 1) {
                    pollStep++;
                    return [200, { state: "RUNNING", scannedFiles: 345, failure: null, disk: null, result: null }];
                }
                return [200, { state: "DONE", scannedFiles: 500, failure: null, disk: null, result: finalResult }];
            }
            if (url === "/api/desktop/storage-usage/scan") {
                pollStep = 1;
            }
            return null;
        }
    });

    assert.equal(app.element("usage-loading").hidden, false);
    assert.equal(app.element("usage-loading-title").textContent, "正在统计占用…");
    assert.equal(app.element("usage-progress").hidden, true, "hidden before 200ms");
    assert.equal(app.element("usage-scanned").hidden, true, "hidden before 200ms");

    await app.runTimers(200);
    assert.equal(app.element("usage-progress").hidden, false, "revealed after 200ms");
    assert.equal(app.element("usage-scanned").hidden, false);
    assert.equal(app.element("usage-scanned").textContent, "已读取 0 个文件");

    await app.runTimers(1000);
    assert.equal(app.element("usage-scanned").textContent, "已读取 345 个文件");

    await app.runTimers(1000);
    assert.equal(app.element("usage-loading").hidden, true);
    assert.equal(app.element("usage-head").hidden, false);
    assert.equal(app.timers.some((t) => t.active && t.millis === 1000), false, "polling stops on DONE");
    assert.equal(app.toasts.length, 0, "no toast on completion");
});

test("background refresh keeps old result with 正在更新… and replaces in place", async () => {
    const oldResult = makeResult({}, { ORIGINALS: 512, THUMBNAILS: 0, DATABASE: 0, TRASH: 0, UPGRADE_BACKUPS: 0, RECOVERY: 0, OTHER: 0 });
    const newResult = makeResult({}, { ORIGINALS: 2048, THUMBNAILS: 0, DATABASE: 0, TRASH: 0, UPGRADE_BACKUPS: 0, RECOVERY: 0, OTHER: 0 });
    let done = false;
    const app = await setup({
        initialGet: [200, { state: "DONE", scannedFiles: 1, failure: null, disk: null, result: oldResult }],
        initialScan: [200, { state: "RUNNING", scannedFiles: 0, failure: null, disk: null, result: oldResult }],
        onRequest: (url, method) => {
            if (url === "/api/desktop/storage-usage" && method === "GET" && done) {
                return [200, { state: "DONE", scannedFiles: 1, failure: null, disk: null, result: newResult }];
            }
            return null;
        }
    });

    assert.equal(app.element("usage-loading").hidden, true);
    assert.equal(app.element("usage-total").textContent, "1 KB");
    assert.equal(app.element("usage-time").textContent, "正在更新…");
    assert.equal(app.element("usage-refresh").hidden, true);

    done = true;
    await app.runTimers(1000);
    assert.equal(app.element("usage-total").textContent, "2 KB");
    assert.match(app.element("usage-time").textContent, /^统计于 \d{2}:\d{2}$/);
    assert.equal(app.element("usage-refresh").hidden, false);
});

test("polling pauses when page is hidden, resumes when visible, and stops on 503 or 404", async () => {
    let status = 200;
    const app = await setup({
        initialGet: [200, { state: "IDLE", scannedFiles: 0, failure: null, disk: null, result: null }],
        initialScan: [200, { state: "RUNNING", scannedFiles: 10, failure: null, disk: null, result: null }],
        onRequest: (url, method) => {
            if (url === "/api/desktop/storage-usage" && method === "GET" && status !== 200) {
                return [status, { message: "维护中" }];
            }
            return null;
        }
    });

    app.document.hidden = true;
    app.docListeners.get("visibilitychange")();
    assert.equal(app.timers.some((t) => t.active && t.millis === 1000), false);

    status = 503;
    app.document.hidden = false;
    app.docListeners.get("visibilitychange")();
    await settle();
    assert.equal(app.timers.some((t) => t.active && t.millis === 1000), false, "503 stops polling");
    assert.equal(app.element("usage-error-row").hidden, true, "503 does not show scan failure");

    const serverMode = await setup({
        initialGet: [404, {}]
    });
    assert.equal(serverMode.element("usage-card").hidden, true);
    assert.equal(serverMode.requests.length, 1, "does not call scan after 404");
});

test("renders 1024 byte units, cross-day timestamps, hidden zero parts, actions, hover, empty, unreadable, low disk, and failures", async () => {
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 9, 5, 0);
    const lastYear = new Date(now.getFullYear() - 1, 11, 25, 22, 8, 0);

    const res1 = makeResult({ finishedAt: yesterday.toISOString(), unreadable: 4 }, {
        ORIGINALS: 0,
        THUMBNAILS: 0,
        DATABASE: 1024 * 1024,
        TRASH: 0,
        trashWorks: 0,
        UPGRADE_BACKUPS: 2 * 1024 * 1024,
        RECOVERY: 0,
        OTHER: 512 * 1024
    });

    const app = await setup({
        initialGet: [200, {
            state: "DONE",
            scannedFiles: 3,
            failure: null,
            disk: { root: "E:\\", usableBytes: 512 * 1024 * 1024, totalBytes: 931 * 1024 ** 3, low: true },
            result: res1
        }],
        initialScan: [200, {
            state: "DONE",
            scannedFiles: 3,
            failure: null,
            disk: { root: "E:\\", usableBytes: 512 * 1024 * 1024, totalBytes: 931 * 1024 ** 3, low: true },
            result: res1
        }],
        onRequest: (url, method, body) => {
            if (url === "/api/desktop/open-data-folder" && method === "POST") {
                return [200, { opened: true, echo: body }];
            }
            return null;
        }
    });

    assert.equal(app.element("usage-total").textContent, "约 3.5 MB");
    const expectedYesterday = `统计于 ${two(yesterday.getMonth() + 1)}-${two(yesterday.getDate())} 09:05`;
    assert.equal(app.element("usage-time").textContent, expectedYesterday);
    assert.equal(app.element("usage-disk").classList.contains("is-low"), true);
    assert.equal(app.element("usage-disk-warn").hidden, false);
    assert.match(app.element("usage-disk-warn").textContent, /剩余空间少于图库大小/);
    assert.equal(app.element("usage-empty").hidden, false);
    assert.equal(app.element("usage-unreadable").textContent,
        "有 4 个文件读不到（可能正被其他程序占用，或没有读取权限），实际占用可能略大。");
    assert.equal(app.element("usage-safety").hidden, false);

    // Zero-byte parts hidden except ORIGINALS
    const rowKeys = app.element("usage-list").children.map((r) => r.dataset.part);
    assert.deepEqual(rowKeys, ["ORIGINALS", "DATABASE", "UPGRADE_BACKUPS", "OTHER"]);
    assert.equal(app.element("usage-list").children[0].allText(), "原图0 KB");
    assert.equal(app.element("usage-list").children[3].allText(), "其他（运行缓存、日志、设置）512 KB");

    // Hover highlights matching bar segment
    app.element("usage-list").children[1].fire("mouseenter");
    assert.equal(app.element("usage-bar").classList.contains("is-hovering"), true);
    assert.equal(app.element("usage-bar").children[0].dataset.part, "DATABASE");
    assert.equal(app.element("usage-bar").children[0].classList.contains("is-active"), true);
    assert.equal(app.element("usage-bar").children[1].classList.contains("is-active"), false);
    app.element("usage-list").children[1].fire("mouseleave");
    assert.equal(app.element("usage-bar").classList.contains("is-hovering"), false);

    // Subfolder button triggers open-data-folder with whitelist folder
    const backupAction = app.element("usage-list").children[2].children[3];
    assert.equal(backupAction.textContent, "在文件夹中显示");
    backupAction.fire("click");
    await settle();
    assert.deepEqual(app.requests.at(-1), ["/api/desktop/open-data-folder", "POST", '{"folder":"backups"}']);

    // Failure with old result preserves result and hides retry button
    const prevYearResult = makeResult({ finishedAt: lastYear.toISOString() }, {
        ORIGINALS: 2 * 1024 ** 3,
        THUMBNAILS: 100 * 1024 * 1024,
        DATABASE: 15 * 1024 * 1024,
        TRASH: 300 * 1024 * 1024,
        trashWorks: 5,
        UPGRADE_BACKUPS: 0,
        RECOVERY: 0,
        OTHER: 0
    });
    const failedWithOld = await setup({
        initialGet: [200, { state: "FAILED", scannedFiles: 0, failure: "ACCESS_DENIED", disk: null, result: prevYearResult }],
        initialScan: [200, { state: "FAILED", scannedFiles: 0, failure: "ACCESS_DENIED", disk: null, result: prevYearResult }]
    });
    assert.equal(failedWithOld.element("usage-disk").hidden, true);
    assert.equal(failedWithOld.element("usage-head").hidden, false);
    assert.equal(failedWithOld.element("usage-time").textContent, `统计于 ${lastYear.getFullYear()}-12-25 22:08`);
    assert.equal(failedWithOld.element("usage-error").textContent,
        "最近一次没统计成功（没有读取数据文件夹的权限），下面仍是上次的结果。可以重新统计。");
    assert.equal(failedWithOld.element("usage-retry").hidden, true);
    assert.equal(failedWithOld.element("usage-safety").hidden, true);
    const trashRow = failedWithOld.element("usage-list").children.find((r) => r.dataset.part === "TRASH");
    assert.match(trashRow.allText(), /5 件 · 清空后可释放/);
    assert.equal(trashRow.children[3].href, "/c/trash.html");

    // Failure without old result shows error + retry button
    const failedFresh = await setup({
        initialGet: [200, { state: "FAILED", scannedFiles: 0, failure: "NOT_FOUND", disk: null, result: null }],
        initialScan: [200, { state: "FAILED", scannedFiles: 0, failure: "NOT_FOUND", disk: null, result: null }]
    });
    assert.equal(failedFresh.element("usage-head").hidden, true);
    assert.equal(failedFresh.element("usage-error").textContent, "没能统计占用：找不到数据文件夹。可以重新统计。");
    assert.equal(failedFresh.element("usage-retry").hidden, false);
});
