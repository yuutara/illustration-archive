const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { motionStub } = require("./helpers/motion");

const read = (name) => readFileSync(path.resolve(__dirname, "../../main/resources/static/c", name), "utf8");
const source = read("c-settings.js");
const modelSource = read("c-x-model.js");
const html = read("settings.html");

/** Any element the page asks for. */
class Node {
    constructor(tag = "div") {
        this.tag = tag;
        this.listeners = new Map();
        this.children = [];
        this.dataset = {};
        this.hidden = false;
        this.checked = false;
        this.disabled = false;
        this.open = false;
        this.textContent = "";
        this.value = "";
        this.placeholder = "";
    }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    setAttribute() { }
    querySelector() { return new Node(); }
    replaceChildren(...children) { this.children = children; }
    appendChild(child) { this.children.push(child); return child; }
    allText() { return [this.textContent, ...this.children.map((child) => child.allText())].join("\n"); }
    button(text) { return this.children.find((child) => child.textContent === text); }
    click(text) { return this.button(text).listeners.get("click")({}); }
}

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve)); };

const connectionOf = (state, savedLogin = "NONE", { status, ...rest } = {}) => ({
    status: { state, savedLogin, failure: null, authorizeUrl: null, browserOpened: false, ...status },
    clientId: "", callbackUrl: "http://127.0.0.1:47392/x/callback", scanBudget: 100, verifiedAt: null, verifiedAccount: null, ...rest
});

const mobileOff = () => ({ enabled: false, active: false, port: -1, addresses: [], address: null, error: null,
    devices: [], pairing: null });

const modelsOf = (overrides = {}) => ({
    model: "gemini-4-hydrogen", fallbackModel: null, defaultModel: "gemini-4-hydrogen", customAllowed: true,
    catalog: [
        { id: "gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", tier: "RECOMMENDED" },
        { id: "gemini-3.1-flash-lite", displayName: "Gemini 3.1 Flash-Lite", tier: "FALLBACK" }
    ],
    ...overrides
});

async function setup({ host = true, saved = "TRAY", accept = true, connection = connectionOf("DISCONNECTED"), keySaved = false,
    verifiedAt = null, search = "", answer, mobile = mobileOff(), models = modelsOf(), theme } = {}) {
    const nodes = new Map();
    const element = (id) => { if (!nodes.has(id)) nodes.set(id, new Node()); return nodes.get(id); };
    element("window").hidden = true;
    const choices = ["ASK", "TRAY", "EXIT"].map((value) => Object.assign(new Node(), { value }));
    const sent = [];
    const copied = [];
    const app = { nodes, choices, sent, copied, element, connection, mobile, models, timers: [], location: { search, href: "" }, reads: [] };
    const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
    const fetch = async (url, options = {}) => {
        app.reads.push(url);
        if (url === "/api/x-auth/status") return reply(200, app.connection);
        if (url === "/api/desktop/settings") return reply(200, { dataDirectory: "D:\\data", version: "1", geminiKeySaved: keySaved, geminiVerifiedAt: verifiedAt, closeAction: saved });
        if (url === "/api/desktop/mobile") return reply(200, app.mobile);
        if (url === "/api/desktop/settings/ai-models" && (options.method || "GET") === "GET") {
            return app.models ? reply(200, app.models) : reply(500, { message: "unavailable" });
        }
        sent.push([url, options]);
        if (answer) return reply(...await answer(url, options));
        return accept ? reply(204) : reply(500, { message: "disk full" });
    };
    const glass = [];
    const looks = [];
    const motion = motionStub({ timer: () => 0, clear() { } });
    app.motion = motion;
    const window = { CMotion: motion, CTheme: { get: () => "light", set() { }, glass: () => 50, GLASS_DEFAULT: 50,
        preferences: () => ({ material: "liquid", locked: false, reduced: false, motionLocked: false }),
        onPreferences(fn) { app.sync = fn; },
        setMaterial: value => looks.push(["material", value]),
        setReducedMotion: value => looks.push(["motion", value]),
        setGlass: (level, save = true) => glass.push([String(level), save]),
        PALETTES: ["neutral", "paper", "sage", "bluehour", "firstlight", "haze", "sunset", "dusk"], palette: () => "paper", setPalette: (name, from) => looks.push(["palette", name, from]),
        TYPES: ["modern", "editorial"], type: () => "modern", setType: (name) => looks.push(["type", name]) } };
    if (theme) window.CTheme = theme;
    app.glass = glass;
    app.looks = looks;
    if (host) window.iaDesktop = () => { };
    const context = {
        window, fetch, clearTimeout, URLSearchParams, Promise, Date, String, Number,
        matchMedia: () => ({ matches: false, addEventListener() { } }),
        setTimeout: (fn, millis) => { if (millis === 1500) app.timers.push(fn); return 0; },
        setInterval: () => 0,
        clearInterval: () => { },
        location: app.location,
        navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } },
        document: {
            hidden: false,
            getElementById: element,
            createElement: (tag) => new Node(tag),
            querySelectorAll: () => choices,
            addEventListener() { }
        }
    };
    vm.createContext(context);
    vm.runInContext(modelSource, context);
    vm.runInContext(source, context);
    await settle();
    return Object.assign(app, { checked: () => choices.find((choice) => choice.checked)?.value });
}

test("the saved close choice is shown only where there is a window to close", async () => {
    const app = await setup();
    assert.equal(app.element("window").hidden, false);
    assert.equal(app.checked(), "TRAY");
    assert.equal((await setup({ host: false })).element("window").hidden, true);
});

test("the glass slider changes the page while dragging and saves only when let go, and can go back to the default", async () => {
    const app = await setup();
    const slider = app.element("glass");
    assert.equal(slider.value, "50");
    slider.value = "80";
    slider.listeners.get("input")();
    assert.deepEqual(app.glass, [["80", false]]);
    slider.listeners.get("change")();
    assert.deepEqual(app.glass.at(-1), ["80", true]);
    app.element("glass-reset").listeners.get("click")();
    assert.deepEqual(app.glass.at(-1), ["50", true]);
    assert.match(html, /id="glass" type="range" min="0" max="100"/);
});

test("the palette and type cards show what is saved and switch the look as soon as one is picked", async () => {
    const app = await setup();
    assert.equal(app.element("palette-paper").checked, true);
    assert.equal(app.element("palette-neutral").checked, false);
    assert.equal(app.element("type-modern").checked, true);
    const sage = app.element("palette-sage");
    sage.parentElement = new Node("label");
    sage.checked = true;
    sage.listeners.get("change")();
    assert.deepEqual(app.looks.at(-1), ["palette", "sage", sage.parentElement], "the circle opens from the picked card");
    const editorial = app.element("type-editorial");
    editorial.checked = true;
    editorial.listeners.get("change")();
    assert.deepEqual(app.looks.at(-1), ["type", "editorial"]);
    const dusk = app.element("palette-dusk");
    dusk.parentElement = new Node("label");
    dusk.checked = true;
    dusk.listeners.get("change")();
    assert.deepEqual(app.looks.at(-1), ["palette", "dusk", dusk.parentElement], "a sky card switches the same way");
    for (const id of ["palette-neutral", "palette-paper", "palette-sage", "palette-bluehour", "palette-firstlight", "palette-haze", "palette-sunset", "palette-dusk",
        "type-modern", "type-editorial"]) {
        assert.match(html, new RegExp(`id="${id}" type="radio" name="(palette|type)"`), id);
    }
    assert.doesNotMatch(html, /自动加厚/, "the old auto-thickening note is gone");
});

test("mesh follows the selected palette before view transition callbacks and preserves the choice while locked", async () => {
    const window = {}, root = { dataset: {}, style: { setProperty() {} } };
    const pending = [], stored = { "ia-c-mesh": "flat" }, media = {};
    vm.runInNewContext(read("theme-mode.js"), {
        window, document: { documentElement: root, startViewTransition: fn => pending.push(fn) },
        localStorage: { getItem: k => stored[k], setItem: (k, v) => { stored[k] = v; } },
        matchMedia: q => media[q] ??= { matches: false, addEventListener(_, fn) { this.change = v => { this.matches = v; fn(); }; } }
    });
    const { element } = await setup({ theme: window.CTheme });
    const input = element("mesh"), note = element("mesh-note");
    const change = (node, checked) => {
        node.checked = checked;
        node.listeners.get("change")();
    };
    assert.match(html, /id="palette-dusk"[^]*id="mesh" aria-describedby="mesh-note"[^]*<p class="set-note" id="mesh-note"><\/p>\s*<h3 [^>]*id="type-heading"/);
    assert.equal(input.checked, false);
    assert.equal(input.disabled, false);
    change(input, true);
    assert.equal(stored["ia-c-mesh"], "static");
    for (const sky of ["bluehour", "firstlight", "haze", "sunset", "dusk"]) {
        change(element("palette-" + sky), true);
        assert.notEqual(root.dataset.palette, sky);
        assert.equal(input.checked, true);
        assert.equal(input.disabled, true);
        assert.match(note.textContent, /天色主题.*天空渐变.*切回经典/);
        pending.shift()();
        const contrast = media["(prefers-contrast: more)"];
        contrast.change(true);
        assert.equal(input.checked, false);
        assert.match(note.textContent, /高对比度.*纯色/);
        change(element("palette-sage"), true);
        assert.equal(input.disabled, true);
        assert.match(note.textContent, /高对比度/);
        contrast.change(false);
        assert.equal(root.dataset.palette, sky);
        assert.equal(input.disabled, false);
        assert.equal(input.checked, true);
        pending.shift()();
    }
    change(input, false);
    assert.equal(stored["ia-c-mesh"], "flat");
    change(element("palette-dusk"), true);
    assert.equal(input.checked, false);
    pending.shift()();
    change(element("palette-paper"), true);
    assert.equal(input.disabled, false);
    assert.equal(input.checked, false);
    assert.doesNotMatch(note.textContent, /天色|高对比度/);
});

test("the look section groups the palettes into classic and sky, sky cards in time-of-day order with the original gradient", () => {
    const look = html.slice(html.indexOf('<section class="set-section" id="look">'), html.indexOf("</section>", html.indexOf('id="look"')));
    const groups = [...look.matchAll(/<h4 class="look-group" id="(palette-[a-z]+)">([^<]+)/g)].map((m) => [m[1], m[2].trim()]);
    assert.deepEqual(groups, [["palette-classic", "经典"], ["palette-sky", "天色"]]);
    const cardsAfter = (id) => {
        const start = look.indexOf(`aria-labelledby="palette-heading ${id}"`);
        assert.notEqual(start, -1, id);
        return [...look.slice(start, look.indexOf("\n        </div>", start)).matchAll(/data-swatch="([a-z]+)"/g)].map((m) => m[1]);
    };
    assert.deepEqual(cardsAfter("palette-classic"), ["neutral", "paper", "sage"]);
    assert.deepEqual(cardsAfter("palette-sky"), ["bluehour", "firstlight", "haze", "sunset", "dusk"]);
    const times = [...look.matchAll(/<span class="look-bar look-sky" aria-hidden="true"><em>(\d\d:\d\d)<\/em><\/span>/g)].map((m) => m[1]);
    assert.deepEqual(times, ["06:12", "06:47", "08:30", "18:22", "18:48"]);
    const css = read("app.css");
    for (const [sky, stops] of Object.entries({ bluehour: "#1e2a5a, #3e5a9a, #8fa6cf, #d7c3d3", firstlight: "#4b5e9c, #a58cb8, #f2a7a0, #ffd3a5",
        haze: "#8fb8e0, #bfd6ec, #e8eef3, #f7efe2", sunset: "#2b1b4a, #8a2f5e, #e8554a, #ffb45e", dusk: "#141b3d, #3d2c6b, #8c4f8e, #e58a86" })) {
        assert.ok(css.includes(`[data-swatch="${sky}"] { --sky: ${stops}; }`), `${sky} uses the post's four stops`);
    }
    assert.match(css, /\.look-sky \{ position: relative; background: linear-gradient\(90deg, var\(--sky\)\); \}/);
});

test("picking a choice saves it", async () => {
    const { choices, sent, checked, element } = await setup();
    const exit = choices[2];
    exit.checked = true;
    exit.listeners.get("change")();
    await settle();
    assert.equal(sent[0][0], "/api/desktop/settings/close-action");
    assert.equal(sent[0][1].method, "PUT");
    assert.equal(sent[0][1].body, '{"action":"EXIT"}');
    assert.equal(checked(), "EXIT");
    assert.equal(element("close-error").hidden, true);
});

test("a choice that could not be saved goes back to what is really saved, and says so", async () => {
    const { choices, checked, element } = await setup({ accept: false });
    const ask = choices[0];
    choices[1].checked = false;
    ask.checked = true;
    ask.listeners.get("change")();
    await settle();
    assert.equal(checked(), "TRAY");
    assert.equal(element("close-error").hidden, false);
    assert.match(element("close-error").textContent, /disk full/);
});

test("the developer app guide stays folded unless someone arrives from X 收藏 with nothing set up", async () => {
    assert.equal((await setup()).element("x-guide").open, false);
    assert.equal((await setup({ search: "?from=x" })).element("x-guide").open, true);
    const configured = connectionOf("DISCONNECTED", "NONE", { clientId: "client-id-123" });
    assert.equal((await setup({ search: "?from=x", connection: configured })).element("x-guide").open, false);
});

test("the page asks for no Client Secret and promises neither free use nor a connection test", () => {
    assert.doesNotMatch(html, /id="[^"]*secret/i);
    assert.doesNotMatch(html, /测试连接/);
    assert.match(html, /不能保证一定免费/);
});

test("nothing is read from X or Gemini by opening the page", async () => {
    const { reads, sent } = await setup({ connection: connectionOf("CONNECTED", "USABLE", { clientId: "client-id-123" }) });
    assert.deepEqual([...new Set(reads)].sort(), ["/api/desktop/mobile", "/api/desktop/settings", "/api/desktop/settings/ai-models", "/api/x-auth/status"]);
    assert.equal(sent.length, 0);
});

test("a Client ID is needed before anything is sent", async () => {
    const app = await setup();
    app.element("x-actions").click("在浏览器中授权");
    await settle();
    assert.equal(app.sent.length, 0);
    assert.match(app.element("x-error").textContent, /Client ID/);
});

test("authorizing twice in a row only starts one login", async () => {
    let finish;
    const app = await setup({ answer: () => new Promise((resolve) => { finish = () => resolve([200, connectionOf("WAITING")]); }) });
    app.element("x-client-id").value = "client-id-123";
    const start = app.element("x-actions").button("在浏览器中授权").listeners.get("click");
    start({});
    start({});
    await settle();
    assert.equal(app.sent.length, 1);
    assert.equal(JSON.parse(app.sent[0][1].body).clientId, "client-id-123");
    finish();
    await settle();
});

test("a browser that did not open is said plainly, with the link to copy", async () => {
    const waiting = connectionOf("WAITING", "NONE", { status: { authorizeUrl: "https://x.test/a", browserOpened: false } });
    const app = await setup({ connection: waiting });
    assert.match(app.element("x-state").allText(), /没能自动打开浏览器/);
    assert.ok(app.element("x-actions").button("复制授权链接"));
    assert.equal(app.element("x-setup").hidden, true);
});

test("finishing in the browser is picked up, says nothing has been read, and names no account", async () => {
    const waiting = connectionOf("WAITING", "NONE", { clientId: "client-id-123", status: { authorizeUrl: "https://x.test/a", browserOpened: true } });
    const app = await setup({ connection: waiting });
    assert.match(app.element("x-state").allText(), /在打开的浏览器页面中完成授权/);
    app.connection = connectionOf("CONNECTED", "USABLE", { clientId: "client-id-123" });
    app.timers.pop()();
    await settle();
    assert.match(app.element("toast").textContent, /还没有读取任何 X 数据/);
    assert.match(app.element("x-steps").allText(), /尚未验证/);
    assert.doesNotMatch(app.element("x-steps").allText(), /@/);
    assert.equal(app.timers.length, 0);
    assert.ok(app.element("x-actions").button("回到 X 收藏"));
    assert.equal(app.sent.length, 0, "no sync and no analysis");
});

test("going back to X 收藏 is one click once connected", async () => {
    const app = await setup({ connection: connectionOf("CONNECTED", "USABLE", { clientId: "client-id-123" }) });
    app.element("x-actions").click("回到 X 收藏");
    assert.equal(app.location.href, "/c/x.html");
    assert.ok(app.element("x-actions").button("重新授权"), "a login X stopped accepting can be replaced without disconnecting");
});

test("a failed reconnect keeps saying the existing login is fine", async () => {
    const app = await setup({ connection: connectionOf("FAILED", "USABLE", { clientId: "client-id-123", status: { failure: "DENIED" } }) });
    assert.match(app.element("x-error").textContent, /原来的连接没有变化/);
    assert.match(app.element("x-steps").allText(), /已连接，这次重新授权没有完成/);
    assert.ok(app.element("x-actions").button("断开连接"));
});

test("a failed first login can simply be tried again with the same Client ID", async () => {
    const app = await setup({ connection: connectionOf("FAILED", "NONE", { clientId: "client-id-123", status: { failure: "TIMED_OUT" } }), answer: () => [200, connectionOf("WAITING")] });
    assert.equal(app.element("x-client-id").value, "client-id-123");
    assert.match(app.element("x-error").textContent, /超时/);
    app.element("x-actions").click("在浏览器中授权");
    await settle();
    assert.equal(app.sent[0][0], "/api/x-auth/start");
    assert.equal(app.element("x-error").hidden, true);
});

test("a Client ID that could not be saved stays in the box", async () => {
    const app = await setup({ answer: () => [500, { message: "写入数据文件夹失败" }] });
    app.element("x-client-id").value = "client-id-123";
    app.element("x-actions").click("在浏览器中授权");
    await settle();
    assert.equal(app.element("x-client-id").value, "client-id-123");
    assert.match(app.element("x-error").textContent, /写入数据文件夹失败.*再试一次/);
});

test("tokens the app cannot use are said to be unusable and can be removed", async () => {
    const app = await setup({ connection: connectionOf("DISCONNECTED", "UNUSABLE"), answer: () => [200, { revoked: false }] });
    assert.match(app.element("x-steps").allText(), /不能使用/);
    assert.doesNotMatch(app.element("x-steps").allText(), /已连接/);
    app.connection = connectionOf("DISCONNECTED");
    app.element("x-actions").click("移除这份登录");
    await settle();
    assert.equal(app.sent[0][0], "/api/x-auth/disconnect");
    assert.match(app.element("toast").textContent, /本机的登录已移除/);
});

test("saving a key says it is only saved, and clears it from the page", async () => {
    const app = await setup({ answer: () => [204] });
    assert.equal(app.element("ai-save").textContent, "保存");
    app.element("ai-key").value = " fake-key ";
    app.element("ai-save").listeners.get("click")({});
    await settle();
    assert.equal(JSON.parse(app.sent[0][1].body).apiKey, "fake-key");
    assert.equal(app.element("ai-key").value, "");
    assert.match(app.element("toast").textContent, /已保存在本机，尚未验证/);
    assert.match(app.element("ai-steps").allText(), /尚未验证/);
    assert.doesNotMatch(app.element("ai-steps").allText() + app.element("toast").textContent, /连接成功|验证成功|fake-key/);
    assert.equal(app.element("ai-save").textContent, "替换");
    assert.equal(app.element("ai-clear").hidden, false);
});

test("replacing a key drops the proof that belonged to the old one", async () => {
    const app = await setup({ keySaved: true, verifiedAt: "2026-11-02T06:03:00Z", answer: () => [204] });
    assert.match(app.element("ai-steps").allText(), /已验证/);
    app.element("ai-key").value = "fake-key-2";
    app.element("ai-save").listeners.get("click")({});
    await settle();
    assert.match(app.element("toast").textContent, /已替换/);
    assert.match(app.element("ai-steps").allText(), /尚未验证/);
});

test("a key that could not be saved stays in the box, keeps the old one, and can be retried", async () => {
    let attempts = 0;
    const app = await setup({ keySaved: true, answer: () => (++attempts === 1 ? [500, { message: "写入数据文件夹失败" }] : [204]) });
    app.element("ai-key").value = "fake-key-2";
    app.element("ai-save").listeners.get("click")({});
    await settle();
    assert.equal(app.element("ai-key").value, "fake-key-2");
    assert.match(app.element("ai-error").textContent, /没有保存.*原来的 Key 没有变化/);
    assert.equal(app.element("ai-save").disabled, false);
    app.element("ai-save").listeners.get("click")({});
    await settle();
    assert.equal(app.element("ai-error").hidden, true);
    assert.equal(app.element("ai-key").value, "");
});

test("a badly formed key is told apart from a failed save", async () => {
    const app = await setup({ answer: () => [400, { message: "API key format is not valid." }] });
    app.element("ai-key").value = "fake key";
    app.element("ai-save").listeners.get("click")({});
    await settle();
    assert.match(app.element("ai-error").textContent, /格式不对/);
});

test("removing a key says so, and a failed removal keeps offering it", async () => {
    let attempts = 0;
    const app = await setup({ keySaved: true, answer: () => (++attempts === 1 ? [500, { message: "写入数据文件夹失败" }] : [204]) });
    app.element("ai-clear").listeners.get("click")({});
    await settle();
    assert.match(app.element("ai-error").textContent, /没有移除/);
    assert.equal(app.element("ai-clear").hidden, false);
    app.element("ai-clear").listeners.get("click")({});
    await settle();
    assert.match(app.element("toast").textContent, /已移除/);
    assert.equal(app.element("ai-clear").hidden, true);
    assert.equal(app.element("ai-save").textContent, "保存");
});

test("the read limit offers the server's choices as post counts, saves a pick, and falls back when saving fails", async () => {
    const connection = connectionOf("CONNECTED", "USABLE", { scanBudget: 50, scanBudgets: [25, 50, 100, 200] });
    let fail = false;
    const app = await setup({ connection, answer: async (url, options) => {
        if (fail) return [500, { message: "写入数据文件夹失败" }];
        return [200, { ...connection, scanBudget: JSON.parse(options.body).reads }];
    } });
    const radios = () => app.element("x-read-limit-choices").children.map((label) => label.children[0]);
    assert.equal(app.element("x-read-limit").hidden, false);
    assert.deepEqual(app.element("x-read-limit-choices").children.map((label) => label.children[1].textContent),
        ["25 条", "50 条", "100 条", "200 条"]);
    assert.equal(radios().find((radio) => radio.checked).value, "50");

    radios()[3].listeners.get("change")();
    await settle();
    assert.deepEqual(app.sent.at(-1)[0], "/api/desktop/settings/x-read-limit");
    assert.deepEqual(JSON.parse(app.sent.at(-1)[1].body), { reads: 200 });
    assert.equal(radios().find((radio) => radio.checked).value, "200");
    assert.match(app.element("x-cost").textContent, /展开的作者和图片信息一并计费.*开发者控制台/);
    assert.doesNotMatch(app.element("x-cost").textContent, /US\$/);

    fail = true;
    radios()[0].listeners.get("change")();
    await settle();
    assert.equal(radios().find((radio) => radio.checked).value, "200", "what is checked is what was saved");
    assert.match(app.element("x-read-limit-error").textContent, /没有保存/);
});

test("without choices from the server the read limit is not shown", async () => {
    const app = await setup({ connection: connectionOf("CONNECTED", "USABLE") });
    assert.equal(app.element("x-read-limit").hidden, true);
});

test("phone access is off by default, and the section says what turning it on exposes", async () => {
    const app = await setup();
    assert.equal(app.element("mobile-off").hidden, false);
    assert.equal(app.element("mobile-on").hidden, true);
    assert.match(html, /默认关闭/);
    assert.match(html, /公共 Wi-Fi/);
    assert.match(html, /id="mobile-qr"/);
});

test("turning phone access on asks the server and shows the QR the server made", async () => {
    const on = { enabled: true, active: true, port: 47393, addresses: ["192.168.1.5"], address: "192.168.1.5",
        error: null, devices: [], pairing: null };
    const pairing = { code: "ABCD2345", url: "http://192.168.1.5:47393/m/pair?code=ABCD2345",
        qr: "data:image/svg+xml;base64,xyz", address: "192.168.1.5",
        expiresAt: new Date(Date.now() + 300000).toISOString() };
    const app = await setup({ mobile: on, answer: (url) => url === "/api/desktop/mobile/access" ? [200, on]
        : url === "/api/desktop/mobile/pairing" ? [200, pairing] : [204] });
    app.element("mobile-enable").listeners.get("click")();
    await settle();
    assert.equal(app.sent[0][0], "/api/desktop/mobile/access");
    assert.deepEqual(JSON.parse(app.sent[0][1].body), { enabled: true });
    assert.equal(app.element("mobile-on").hidden, false);
    assert.equal(app.element("mobile-off").hidden, true);

    app.element("mobile-new-pairing").listeners.get("click")();
    await settle();
    assert.equal(app.sent.at(-1)[0], "/api/desktop/mobile/pairing");
    assert.equal(app.element("mobile-pair").hidden, false);
    assert.equal(app.element("mobile-qr").src, pairing.qr);
    assert.equal(app.element("mobile-code").textContent, "ABCD2345");
    assert.match(app.element("mobile-expiry").textContent, /还剩 4:5|还剩 5:00/);
});

test("retrying uses the LAN address currently picked in the dropdown", async () => {
    const waiting = { enabled: true, active: false, port: -1, addresses: ["192.168.1.5", "192.168.1.6"],
        address: null, error: "上次使用的局域网地址 192.168.1.9 已不在线，手机访问保持关闭。请重新选择地址。",
        devices: [], pairing: null };
    const opened = { ...waiting, active: true, port: 47393, address: "192.168.1.6", error: null };
    const app = await setup({ mobile: waiting, answer: () => [200, opened] });
    app.element("mobile-address").value = "192.168.1.6";
    app.element("mobile-retry").listeners.get("click")();
    await settle();
    assert.deepEqual(JSON.parse(app.sent[0][1].body), { enabled: true, address: "192.168.1.6" });
    assert.equal(app.element("mobile-on").hidden, false);
});

test("a paired phone is listed and can be revoked from the desktop", async () => {
    const device = { id: "abc123def456", label: "微信 · Android", pairedAt: "2026-11-12T00:00:00Z" };
    const on = { enabled: true, active: true, port: 47393, addresses: ["192.168.1.5"], address: "192.168.1.5",
        error: null, devices: [device], pairing: null };
    const app = await setup({ mobile: on, answer: () => [204] });
    assert.equal(app.element("mobile-devices-empty").hidden, true);
    assert.equal(app.element("mobile-devices").children[0].children[0].children[0].textContent, "微信 · Android");
    app.mobile = { ...on, devices: [] };
    app.element("mobile-devices").children[0].children[1].listeners.get("click")();
    await settle();
    assert.equal(app.sent.at(-1)[0], "/api/desktop/mobile/devices/abc123def456");
    assert.equal(app.sent.at(-1)[1].method, "DELETE");
    assert.equal(app.element("mobile-devices-empty").hidden, false);
});

test("turning phone access off asks the server and hides the QR", async () => {
    const on = { enabled: true, active: true, port: 47393, addresses: ["192.168.1.5"], address: "192.168.1.5",
        error: null, devices: [], pairing: null };
    const app = await setup({ mobile: on, answer: () => [200, mobileOff()] });
    app.element("mobile-disable").listeners.get("click")();
    await settle();
    assert.deepEqual(JSON.parse(app.sent[0][1].body), { enabled: false });
    assert.equal(app.element("mobile-on").hidden, true);
    assert.equal(app.element("mobile-pair").hidden, true);
});

test("a refused pairing is explained and leaves the switch alone", async () => {
    const on = { enabled: true, active: true, port: 47393, addresses: [], address: null,
        error: null, devices: [], pairing: null };
    const app = await setup({ mobile: on, answer: () => [409, { message: "没有找到可用的局域网地址，请确认电脑和手机连在同一个 Wi-Fi。" }] });
    app.element("mobile-new-pairing").listeners.get("click")();
    await settle();
    assert.match(app.element("mobile-pair-error").textContent, /没有生成二维码.*没有找到可用的局域网地址/);
    assert.equal(app.element("mobile-on").hidden, false);
});

test("a close that could not be saved stays off, explains it, and can be saved again", async () => {
    const failed = { ...mobileOff(), error: "手机访问已关闭，但开关没能写入设置；下次启动会保持关闭。可以再试一次保存。" };
    const app = await setup({ mobile: failed, answer: () => [200, mobileOff()] });
    assert.equal(app.element("mobile-save-off").hidden, false);
    assert.match(app.element("mobile-error").textContent, /下次启动会保持关闭/);
    assert.equal(app.element("mobile-on").hidden, true);
    app.element("mobile-save-off").listeners.get("click")();
    await settle();
    assert.deepEqual(JSON.parse(app.sent[0][1].body), { enabled: false });
    assert.equal(app.element("mobile-save-off").hidden, true);
    assert.equal(app.element("mobile-error").hidden, true);
});

test("a normal close does not offer the retry-save button", async () => {
    const app = await setup({ mobile: mobileOff() });
    assert.equal(app.element("mobile-save-off").hidden, true);
});

test("mobile X inbox permission defaults off, toggles explicitly, rolls back on HTTP failure, and retries unsaved close", async () => {
    const on = { enabled: true, active: true, port: 47393, addresses: ["192.168.1.5"], address: "192.168.1.5",
        error: null, devices: [], pairing: null, xInboxEnabled: false, xInboxError: null };
    let fail = false;
    const app = await setup({ mobile: on, answer: (url, options) => {
        if (url === "/api/desktop/mobile/x-inbox") {
            if (fail) return [500, { message: "写入设置失败" }];
            const body = JSON.parse(options.body);
            app.mobile = { ...app.mobile, xInboxEnabled: body.enabled, xInboxError: null };
            return [200, app.mobile];
        }
        return [200, app.mobile];
    } });
    assert.equal(app.element("mobile-x-enabled").checked, false);
    assert.equal(app.element("mobile-x-save-off").hidden, true);

    app.element("mobile-x-enabled").checked = true;
    app.element("mobile-x-enabled").listeners.get("change")();
    await settle();
    assert.equal(app.sent.at(-1)[0], "/api/desktop/mobile/x-inbox");
    assert.deepEqual(JSON.parse(app.sent.at(-1)[1].body), { enabled: true });
    assert.equal(app.element("mobile-x-enabled").checked, true);

    fail = true;
    app.element("mobile-x-enabled").checked = false;
    app.element("mobile-x-enabled").listeners.get("change")();
    await settle();
    assert.equal(app.element("mobile-x-enabled").checked, true, "rolls back when saving off fails at HTTP layer");
    assert.match(app.element("mobile-x-error").textContent, /没有关闭.*写入设置失败/);

    // When xInboxError persists independently of LAN error, desktop offers and executes dedicated retry
    fail = false;
    const unsavedClose = { ...on, xInboxEnabled: false,
        xInboxError: "上次关闭手机整理 X 收藏权限没能写入设置，本次保持关闭。修复存储后再试一次关闭。" };
    const retryApp = await setup({ mobile: unsavedClose, answer: (url, options) => {
        if (url === "/api/desktop/mobile/x-inbox") {
            const body = JSON.parse(options.body);
            return [200, { ...unsavedClose, xInboxEnabled: body.enabled, xInboxError: null }];
        }
        return [200, unsavedClose];
    } });
    assert.equal(retryApp.element("mobile-x-enabled").checked, false);
    assert.equal(retryApp.element("mobile-error").hidden, true);
    assert.equal(retryApp.element("mobile-x-error").hidden, false);
    assert.equal(retryApp.element("mobile-x-actions").hidden, false);
    assert.equal(retryApp.element("mobile-x-save-off").hidden, false);

    retryApp.element("mobile-x-save-off").listeners.get("click")();
    await settle();
    assert.equal(retryApp.sent.at(-1)[0], "/api/desktop/mobile/x-inbox");
    assert.deepEqual(JSON.parse(retryApp.sent.at(-1)[1].body), { enabled: false });
    assert.equal(retryApp.element("mobile-x-error").hidden, true);
    assert.equal(retryApp.element("mobile-x-actions").hidden, true);
    assert.equal(retryApp.element("mobile-x-save-off").hidden, true);
});

test("paired phone gallery reconnect card shows live url/qr, copies link, refreshes on rebind, and hides when disabled or revoked", async () => {
    const gallery1 = { url: "http://192.168.1.10:8765/m/", qr: "data:image/svg+xml;base64,qr1" };
    const pairedStatus = {
        enabled: true, active: true, port: 8765,
        addresses: ["192.168.1.10", "192.168.1.20"], address: "192.168.1.10", error: null,
        devices: [{ id: "d1", name: "手机" }],
        pairing: null,
        gallery: gallery1
    };
    const app = await setup({ mobile: { ...pairedStatus, devices: [], gallery: null }, answer: (url, options) => {
        if (url === "/api/desktop/mobile/access") {
            const body = JSON.parse(options.body);
            app.mobile = { ...app.mobile, enabled: body.enabled, active: body.enabled,
                gallery: body.enabled && app.mobile.devices.length ? gallery1 : null };
            return [200, app.mobile];
        }
        if (url === "/api/desktop/mobile/pairing") {
            const body = JSON.parse(options.body);
            const addr = body.address || "192.168.1.10";
            const gallery2 = { url: `http://${addr}:8766/m/`, qr: "data:image/svg+xml;base64,qr2" };
            app.mobile = { ...app.mobile, address: addr, port: 8766, gallery: app.mobile.devices.length ? gallery2 : null };
            return [200, { code: "ABCDEFGH", url: `http://${addr}:8766/m/pair?code=ABCDEFGH`,
                qr: "data:image/svg+xml;base64,pair", address: addr, expiresAt: Date.now() + 60000 }];
        }
        if (url.startsWith("/api/desktop/mobile/devices/")) {
            app.mobile = { ...app.mobile, devices: [], gallery: null };
            return [204];
        }
        return [200, app.mobile];
    } });

    assert.equal(app.element("mobile-gallery").hidden, true);
    assert.equal(app.element("mobile-gallery-copy").disabled, true);

    app.mobile = pairedStatus;
    await app.element("mobile-new-pairing").listeners.get("click")();
    await settle();
    assert.equal(app.reads.includes("/api/desktop/mobile"), true);
    assert.equal(app.element("mobile-gallery").hidden, false);
    assert.equal(app.element("mobile-gallery-url").textContent, "http://192.168.1.10:8766/m/");
    assert.equal(app.element("mobile-gallery-qr").src, "data:image/svg+xml;base64,qr2");
    assert.equal(app.element("mobile-gallery-copy").disabled, false);

    app.element("mobile-gallery-copy").listeners.get("click")();
    await settle();
    assert.deepEqual(app.copied, ["http://192.168.1.10:8766/m/"]);
    assert.equal(app.element("toast").textContent, "已复制手机图库地址");

    app.element("mobile-address").value = "192.168.1.20";
    await app.element("mobile-refresh").listeners.get("click")();
    await settle();
    assert.equal(app.element("mobile-gallery-url").textContent, "http://192.168.1.20:8766/m/");

    await app.element("mobile-disable").listeners.get("click")();
    await settle();
    assert.equal(app.element("mobile-gallery").hidden, true);
    assert.equal(app.element("mobile-gallery-url").textContent, "");

    await app.element("mobile-enable").listeners.get("click")();
    await settle();
    assert.equal(app.element("mobile-gallery").hidden, false);
    assert.equal(app.element("mobile-gallery-url").textContent, gallery1.url);

    await app.element("mobile-devices").children[0].click("撤销");
    await settle();
    assert.equal(app.element("mobile-gallery").hidden, true);
    assert.equal(app.element("mobile-gallery-copy").disabled, true);
});

// V2：保存成功后按钮文字原地形变为“已保存”并描边打勾（CMotion.saved 负责，约 1.5 秒后还原）；页面自己不改按钮的字，失败时不播
test("a successful save morphs the button itself into 已保存, and a failed one does not", async () => {
    const app = await setup({ answer: () => [204] });
    app.element("ai-key").value = "fake-key";
    app.element("ai-save").listeners.get("click")({});
    await settle();
    assert.deepEqual(app.motion.calls.filter(([kind]) => kind === "saved").map(([, button]) => button), [app.element("ai-save")]);
    assert.equal(app.element("ai-save").textContent, "替换", "the label to morph back to is already the new one");

    const failing = await setup({ accept: false });
    failing.element("ai-key").value = "fake-key";
    failing.element("ai-save").listeners.get("click")({});
    await settle();
    assert.equal(failing.motion.calls.filter(([kind]) => kind === "saved").length, 0);
});

// V2：校验失败时输入框标红（aria-invalid）并轻颤；两者分开，同一个错误再点一次照样颤，开始改字就撤掉红框
test("a missing or malformed value marks its box and shakes it, every time, and typing clears the mark", async () => {
    const app = await setup({ accept: false });
    const shakes = () => app.motion.calls.filter(([kind]) => kind === "shake").map(([, el]) => el);
    const key = app.element("ai-key");
    const marks = [];
    key.setAttribute = (name, value) => { if (name === "aria-invalid") marks.push(value); };
    key.value = "";
    app.element("ai-save").listeners.get("click")({});
    app.element("ai-save").listeners.get("click")({});
    assert.deepEqual(shakes(), [key, key], "a repeated mistake shakes again");
    assert.equal(app.element("ai-error").textContent, "请先粘贴 API Key");
    key.listeners.get("input")();
    assert.deepEqual(marks, ["true", "true", "false"]);
    app.element("x-client-id").value = " ";
    app.element("x-actions").click("在浏览器中授权");
    assert.equal(shakes().at(-1), app.element("x-client-id"));
});

test("the phone permission is a switch whose flip only animates once someone has touched it", () => {
    assert.match(html, /<label class="set-choice set-switch"><input id="mobile-x-enabled" type="checkbox" role="switch">/);
    const css = read("app.css");
    assert.match(css, /\.set-switch input\[type="checkbox"\]\.is-live::before \{ transition: transform \.48s var\(--fx-bouncy\)/, "overshoots both ways");
    assert.doesNotMatch(css.match(/\.set-switch input\[type="checkbox"\]::before \{[^}]*\}/)[0], /transition/, "no transition before the first touch");
    assert.match(source, /addEventListener\('pointerdown', liven\)/);
});

/* ---------------- 翻译模型 ---------------- */

const optionTexts = (select) => select.children.map((option) => [option.value, option.textContent]);

test("the model choices come from the server's catalog, with no fallback and a custom experiment offered", async () => {
    const app = await setup();
    assert.equal(app.element("ai-models").hidden, false);
    assert.deepEqual(optionTexts(app.element("ai-model")), [
        ["gemini-4-hydrogen", "Gemini 4 Hydrogen（推荐）"],
        ["gemini-3.1-flash-lite", "Gemini 3.1 Flash-Lite（适合做备用）"],
        ["__custom__", "自定义模型 ID（实验）"]
    ]);
    assert.equal(app.element("ai-model").value, "gemini-4-hydrogen");
    assert.equal(optionTexts(app.element("ai-fallback"))[0][1], "不使用备用模型");
    assert.equal(app.element("ai-fallback").value, "");
    assert.equal(app.element("ai-model-custom-field").hidden, true);
    assert.match(html, /每次重试或改用备用模型都是一次新请求，可能计费/);
    assert.match(html, /自定义模型 ID 属于实验功能/);
});

test("a saved custom model shows up as the experiment with its ID filled in", async () => {
    const app = await setup({ models: modelsOf({ model: "gemini-9-exp", fallbackModel: "gemini-3.1-flash-lite" }) });
    assert.equal(app.element("ai-model").value, "__custom__");
    assert.equal(app.element("ai-model-custom").value, "gemini-9-exp");
    assert.equal(app.element("ai-model-custom-field").hidden, false);
    assert.equal(app.element("ai-fallback").value, "gemini-3.1-flash-lite");
});

test("without the model endpoint the model block stays hidden", async () => {
    const app = await setup({ models: null });
    assert.equal(app.element("ai-models").hidden, true);
});

test("choosing the experiment reveals the ID field, and a bad ID is caught before anything is sent", async () => {
    const app = await setup();
    const select = app.element("ai-model");
    select.value = "__custom__";
    select.listeners.get("change")();
    assert.equal(app.element("ai-model-custom-field").hidden, false);
    for (const bad of ["../files", "Gemini-4", "a/b", "", "a..b", "x".repeat(65)]) {
        app.element("ai-model-custom").value = bad;
        app.element("ai-model-save").listeners.get("click")();
        assert.match(app.element("ai-model-error").textContent, /小写字母、数字/, bad);
    }
    assert.equal(app.sent.length, 0);
    assert.equal(app.motion.calls.filter(([kind]) => kind === "shake").length, 6);
});

test("the fallback cannot be the primary model", async () => {
    const app = await setup();
    app.element("ai-fallback").value = "gemini-4-hydrogen";
    app.element("ai-model-save").listeners.get("click")();
    assert.equal(app.element("ai-model-error").textContent, "备用模型不能和主模型相同");
    assert.equal(app.sent.length, 0);
});

test("saving both models sends them together and shows what the server kept", async () => {
    const app = await setup({ answer: async (url, options) => [200, modelsOf({
        model: JSON.parse(options.body).model, fallbackModel: JSON.parse(options.body).fallbackModel || null }) ] });
    app.element("ai-model").value = "__custom__";
    app.element("ai-model-custom").value = " gemini-9-exp ";
    app.element("ai-fallback").value = "gemini-3.1-flash-lite";
    await app.element("ai-model-save").listeners.get("click")();
    assert.equal(app.sent.length, 1);
    assert.equal(app.sent[0][0], "/api/desktop/settings/ai-models");
    assert.equal(app.sent[0][1].method, "PUT");
    assert.deepEqual(JSON.parse(app.sent[0][1].body), { model: "gemini-9-exp", fallbackModel: "gemini-3.1-flash-lite" });
    assert.equal(app.element("ai-model-custom").value, "gemini-9-exp");
    assert.equal(app.element("ai-model-error").hidden, true);
    assert.equal(app.element("ai-model-save").disabled, false);
});

test("a refused save keeps the error and the form usable", async () => {
    const app = await setup({ answer: async () => [400, { message: "只能选择内置模型列表里的模型。" }] });
    app.element("ai-fallback").value = "gemini-3.1-flash-lite";
    await app.element("ai-model-save").listeners.get("click")();
    assert.equal(app.element("ai-model-error").textContent, "没有保存：只能选择内置模型列表里的模型。");
    assert.equal(app.element("ai-model-save").disabled, false);
});

test("appearance choices follow system overrides and distinguish user-selected solid", async () => {
    const app = await setup();
    const radio = app.element("material-solid"), motion = app.element("reduced-motion");
    radio.checked = motion.checked = true;
    radio.value = "solid";
    radio.listeners.get("change")();
    motion.listeners.get("change")();
    assert.deepEqual(app.looks, [["material", "solid"], ["motion", true]]);
    app.sync({ material: "solid", locked: false, reduced: false, motionLocked: false });
    assert.ok(app.element("glass").disabled && !radio.disabled);
    app.sync({ material: "solid", locked: true, reduced: true, motionLocked: true });
    assert.ok(motion.checked && motion.disabled && radio.disabled && app.element("glass-reset").disabled);
    assert.match(app.element("glass-off").textContent, /系统/);
    app.sync({ material: "liquid", locked: false, reduced: false, motionLocked: false });
    assert.ok(!motion.checked && !motion.disabled && !radio.disabled && !app.element("glass").disabled);
});
