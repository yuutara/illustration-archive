const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { motionStub } = require("./helpers/motion");

/* 看图器 AI 翻译分区读的字段要和 AiAnalysisResponse 一致；夹具就是这个 record 序列化后的样子。 */
const source = readFileSync(path.resolve(__dirname, "../../main/resources/static/c/c-ai.js"), "utf8");

class Node {
    constructor() { this.children = []; this.listeners = new Map(); this.attrs = new Map(); this.textContent = ""; this.className = ""; }
    appendChild(child) { this.children.push(child); return child; }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    setAttribute(name, value) { this.attrs.set(name, value); }
    allText() { return [this.textContent, ...this.children.map((child) => child.allText())].join("\n"); }
    find(tag, predicate) {
        if (this.tag === tag && (!predicate || predicate(this))) return this;
        return this.children.map((child) => child.find(tag, predicate)).find(Boolean);
    }
    findAll(tag, predicate) {
        const out = this.tag === tag && (!predicate || predicate(this)) ? [this] : [];
        for (const child of this.children) out.push(...child.findAll(tag, predicate));
        return out;
    }
}

const actionBtn = (box) => box.find("button", (b) => b.className === "btn");

const response = (skippedAssets = [], overrides = {}) => ({
    model: "gemini-4-hydrogen",
    pages: [{ index: 1, description: "人物面对面交谈", texts: [] }],
    analyzedAssets: [{ assetId: 11, position: 1, mimeType: "image/png" }],
    skippedAssets,
    ...overrides
});

function mount(fetchImpl, extra = {}) {
    const window = { CMotion: motionStub() };
    const context = {
        window, encodeURIComponent, Map, setInterval, clearInterval,
        document: { createElement: (tag) => Object.assign(new Node(), { tag }) },
        fetch: fetchImpl,
        ...extra
    };
    vm.createContext(context);
    vm.runInContext(source, context);
    const render = () => { const box = new Node(); window.CAi.attach(box, { id: 7 }, () => { }); return box; };
    render.motion = window.CMotion;
    return render;
}

async function answered(status, body, extra = {}) {
    const urls = [];
    const render = mount(async (url) => {
        urls.push(url);
        return { ok: status < 400, status, json: async () => body };
    }, extra);
    actionBtn(render()).listeners.get("click")();
    await new Promise((resolve) => setImmediate(resolve));
    return { box: render(), urls, render };
}

const buttons = (box) => box.findAll("button", (b) => b.className === "btn").map((b) => b.textContent);
const failure = (code, overrides = {}) => ({
    code, message: `${code} 的说明`, retryable: false, openSettings: false, model: "gemini-4-hydrogen",
    httpStatus: null, googleStatus: null, googleReason: null, retryAfterSeconds: null, attempts: 1,
    triedModels: ["gemini-4-hydrogen"], fallbackModel: null, ...overrides
});

test("a key Gemini refused leads back to Settings and shows what Google said, without a pointless retry", async () => {
    const { box } = await answered(502, failure("KEY_REJECTED", {
        message: "Gemini 拒绝了这次请求，可能是 API Key 无效或已被停用、项目没有权限或结算有问题。请到设置检查。",
        openSettings: true, httpStatus: 400, googleStatus: "INVALID_ARGUMENT", googleReason: "API_KEY_INVALID"
    }));
    assert.equal(box.find("a").href, "/c/settings.html#ai");
    assert.equal(box.find("a").textContent, "打开设置");
    assert.deepEqual(buttons(box), []);
    assert.match(box.allText(), /Gemini 拒绝了这次请求/);
    assert.match(box.find("pre").textContent, /googleHttp: 400 INVALID_ARGUMENT/);
    assert.match(box.find("pre").textContent, /googleReason: API_KEY_INVALID/);
});

test("a passing failure offers a retry, not a trip to Settings", async () => {
    const { box } = await answered(429, failure("RATE_LIMITED", { retryable: true, retryAfterSeconds: 42 }));
    assert.equal(box.find("a"), undefined);
    assert.deepEqual(buttons(box), ["重试"]);
    assert.match(box.find("pre").textContent, /retryAfterSeconds: 42/);
});

test("guidance follows code, retryable and openSettings, never the wording of the message", async () => {
    const lookalike = await answered(503, failure("UPSTREAM_OVERLOADED", {
        message: "AI 分析未启用？请到设置检查。", retryable: true
    }));
    assert.doesNotMatch(lookalike.box.allText(), /还没有填写 Gemini API Key/);
    assert.equal(lookalike.box.find("a"), undefined, "the words 到设置检查 alone no longer open Settings");
    assert.deepEqual(buttons(lookalike.box), ["重试"]);
    const source = readFileSync(path.resolve(__dirname, "../../main/resources/static/c/c-ai.js"), "utf8");
    assert.doesNotMatch(source, /\/未启用\/|\/到设置检查\//);
});

test("an unavailable model names itself and points to Settings without blaming a missing key", async () => {
    const { box } = await answered(503, failure("MODEL_NOT_FOUND", {
        message: "模型 gemini-4-hydrogen 不可用：当前 Key 看不到它，或它不支持这次请求的参数。可以到设置改选模型。",
        openSettings: true, httpStatus: 404, googleStatus: "NOT_FOUND"
    }));
    assert.equal(box.find("a").href, "/c/settings.html#ai");
    assert.match(box.allText(), /gemini-4-hydrogen/);
    assert.doesNotMatch(box.allText(), /还没有填写 Gemini API Key/);
});

test("truncation (MAX_TOKENS) is surfaced with retry", async () => {
    const { box } = await answered(502, failure("TRUNCATED", {
        message: "AI 返回内容超出长度限制被截断（MAX_TOKENS），请重试。", retryable: true, attempts: 2
    }));
    assert.deepEqual(buttons(box), ["重试"]);
    assert.match(box.allText(), /MAX_TOKENS/);
    assert.match(box.find("pre").textContent, /attempts: 2/);
});

test("the missing key is the one failure with nothing to retry", async () => {
    const { box } = await answered(503, failure("KEY_MISSING", { message: "还没有填写 Gemini API Key。", openSettings: true }));
    assert.match(box.allText(), /还没有填写 Gemini API Key/);
    assert.equal(box.find("a").href, "/c/settings.html#ai");
    assert.equal(box.find("a").textContent, "到设置中填写");
    assert.deepEqual(buttons(box), []);
    assert.equal(box.find("details"), undefined);
});

test("a safety block says so plainly and offers neither retry nor Settings", async () => {
    const { box } = await answered(422, failure("AI_SAFETY_BLOCKED", {
        message: "Google 的安全策略拦截了这次分析（IMAGE_SAFETY），重试也不会改变结果。这与 API Key 和网络无关。",
        googleReason: "IMAGE_SAFETY", httpStatus: 200
    }));
    assert.deepEqual(buttons(box), []);
    assert.equal(box.find("a"), undefined);
    assert.match(box.allText(), /安全策略拦截/);
    assert.match(box.allText(), /继续查看原图/);
    assert.match(box.find("pre").textContent, /code: AI_SAFETY_BLOCKED/);
});

test("after a timeout the fallback model can be tried by hand, and that request asks for it", async () => {
    const { box, urls, render } = await answered(504, failure("TIMEOUT", {
        message: "AI 分析超时，请稍后再试。", retryable: true, fallbackModel: "gemini-3.1-flash-lite"
    }));
    assert.deepEqual(buttons(box), ["重试", "用备用模型重试"]);
    box.findAll("button", (b) => b.textContent === "用备用模型重试")[0].listeners.get("click")();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(urls, ["/api/illustrations/7/ai-analysis", "/api/illustrations/7/ai-analysis?useFallback=true"]);
    assert.ok(render());
});

test("technical details list only the checked fields and can be copied", async () => {
    const copied = [];
    const { box } = await answered(503, failure("UPSTREAM_OVERLOADED", {
        message: "Gemini 暂时繁忙（模型 gemini-3.1-flash-lite 过载），请稍后再试。", retryable: true, model: "gemini-3.1-flash-lite",
        httpStatus: 503, googleStatus: "UNAVAILABLE", attempts: 4, triedModels: ["gemini-4-hydrogen", "gemini-3.1-flash-lite"]
    }), { navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } } });
    const details = box.find("details");
    assert.equal(details.className, "ai-tech");
    assert.equal(details.find("summary").textContent, "技术详情");
    const text = details.find("pre").textContent;
    assert.equal(text, [
        "code: UPSTREAM_OVERLOADED", "model: gemini-3.1-flash-lite", "googleHttp: 503 UNAVAILABLE", "attempts: 4",
        "triedModels: gemini-4-hydrogen → gemini-3.1-flash-lite", "message: Gemini 暂时繁忙（模型 gemini-3.1-flash-lite 过载），请稍后再试。"
    ].join("\n"));
    const copy = details.find("button");
    await copy.listeners.get("click")();
    assert.deepEqual(copied, [text]);
    assert.equal(copy.textContent, "已复制");
});

test("when the clipboard refuses, the copy button says to select the text by hand", async () => {
    const { box } = await answered(502, failure("NETWORK", { retryable: true }),
        { navigator: { clipboard: { writeText: async () => { throw new Error("denied"); } } } });
    const copy = box.find("details").find("button");
    await copy.listeners.get("click")();
    assert.equal(copy.textContent, "没能复制，请手动选中");
});

test("the local server being unreachable offers a retry without technical details", async () => {
    const render = mount(async () => { throw new Error("offline"); });
    actionBtn(render()).listeners.get("click")();
    await new Promise((resolve) => setImmediate(resolve));
    const box = render();
    assert.match(box.allText(), /无法连接到本地图库服务/);
    assert.deepEqual(buttons(box), ["重试"]);
    assert.equal(box.find("details"), undefined);
});

test("a result from retries or the fallback names the model and the number of requests; a plain one adds nothing", async () => {
    const fallback = await answered(200, response([], { model: "gemini-3.1-flash-lite-001", attempts: 4, fallbackUsed: true,
        triedModels: ["gemini-4-hydrogen", "gemini-3.1-flash-lite"] }));
    assert.equal(fallback.box.find("p", (n) => n.className === "ai-meta").textContent,
        "主模型暂不可用，这次由备用模型 gemini-3.1-flash-lite-001 完成，共请求 4 次。");
    const retried = await answered(200, response([], { attempts: 2, fallbackUsed: false }));
    assert.equal(retried.box.find("p", (n) => n.className === "ai-meta").textContent,
        "由 gemini-4-hydrogen 在重试后完成，共请求 2 次。");
    const plain = await answered(200, response([], { attempts: 1, fallbackUsed: false }));
    assert.equal(plain.box.find("p", (n) => n.className === "ai-meta"), undefined);
});

test("before sending, entry says 翻译画面文字, omits model switcher, discloses upload and avoids free promise", () => {
    const render = mount();
    const box = render();
    assert.equal(actionBtn(box).textContent, "翻译画面文字");
    assert.equal(box.findAll("button").length, 1);
    assert.match(box.allText(), /上传到 Google Gemini/);
    assert.doesNotMatch(box.allText(), /免费|模型对照|3\.1 Flash-Lite/);
});

test("single-page cards show note -> translation -> source, deduplicate identical text, keep newlines, and place description after cards", async () => {
    const { box, urls } = await answered(200, response([], {
        pages: [{
            index: 1,
            description: "少女手持账单皱眉对话",
            texts: [
                { source: "こんにちは！\n元気？", translation: "你好！\n最近怎么样？", note: "右上对白" },
                { source: "[无法辨认]", translation: "[无法辨认]", note: "左下角落" },
                { source: "<b>¥169231</b>", translation: "¥169231", note: "" }
            ]
        }]
    }));
    assert.deepEqual(urls, ["/api/illustrations/7/ai-analysis"]);
    assert.equal(box.findAll("h4", (n) => n.className === "ai-page-title").length, 0);
    assert.equal(box.find("div", (n) => n.className === "ai-meta"), undefined);

    const cards = box.findAll("div", (n) => n.className === "ai-card");
    assert.equal(cards.length, 3);

    assert.deepEqual(cards[0].children.map((c) => [c.className, c.textContent]), [
        ["ai-card-note", "右上对白"],
        ["ai-card-tr", "你好！\n最近怎么样？"],
        ["ai-card-src", "こんにちは！\n元気？"]
    ]);
    assert.deepEqual(cards[1].children.map((c) => [c.className, c.textContent]), [
        ["ai-card-note", "左下角落"],
        ["ai-card-tr", "[无法辨认]"]
    ]);
    assert.deepEqual(cards[2].children.map((c) => [c.className, c.textContent]), [
        ["ai-card-tr", "¥169231"],
        ["ai-card-src", "<b>¥169231</b>"]
    ]);

    const group = box.find("div", (n) => n.className === "ai-group");
    assert.equal(group.children.at(-1).className, "ai-desc");
    assert.equal(group.children.at(-1).textContent, "少女手持账单皱眉对话");
    assert.ok(cards.every((c) => c.innerHTML === undefined));
});

test("empty page displays 未发现可翻译文字 and one description sentence", async () => {
    const { box } = await answered(200, response([]));
    const text = box.allText();
    assert.match(text, /未发现可翻译文字/);
    assert.match(text, /人物面对面交谈/);
});

test("multi-page and mixed media group by archive position order", async () => {
    const { box } = await answered(200, {
        model: "gemini-4-hydrogen",
        pages: [
            { index: 1, description: "第二张有字漫画", texts: [{ source: "えっ", translation: "哎", note: "旁白" }] },
            { index: 2, description: "第三张无字插画", texts: [] }
        ],
        analyzedAssets: [
            { assetId: 22, position: 2, mimeType: "image/png" },
            { assetId: 33, position: 3, mimeType: "image/jpeg" }
        ],
        skippedAssets: [
            { assetId: 11, position: 1, mimeType: "image/gif" },
            { assetId: 44, position: 4, mimeType: "video/mp4" }
        ]
    });
    const groups = box.findAll("div", (n) => n.className === "ai-group");
    assert.equal(groups.length, 4);
    assert.deepEqual(groups.map((g) => g.find("h4").textContent), ["第 1 页", "第 2 页", "第 3 页", "第 4 页"]);
    assert.match(groups[0].allText(), /动图或视频未参与翻译/);
    assert.match(groups[1].allText(), /哎/);
    assert.match(groups[1].allText(), /第二张有字漫画/);
    assert.match(groups[2].allText(), /未发现可翻译文字/);
    assert.match(groups[2].allText(), /第三张无字插画/);
    assert.match(groups[3].allText(), /动图或视频未参与翻译/);
});

// D3：识别中有三行静态骨架；结果刚到的那一次卡片依次浮现（每张带序号），之后重画信息栏不再播放
test("while translating a skeleton holds the cards' place, and fresh results arrive in order only once", async () => {
    let finish;
    const render = mount(() => new Promise((resolve) => { finish = resolve; }));
    actionBtn(render()).listeners.get("click")();
    const waiting = render();
    const skeleton = waiting.find("div", (n) => n.className === "ai-skeleton");
    assert.ok(skeleton);
    assert.equal(skeleton.children.length, 3);
    finish({ ok: true, status: 200, json: async () => response([], { pages: [{ index: 1, description: "", texts: [{ translation: "你好" }, { translation: "再见" }] }] }) });
    await new Promise((resolve) => setImmediate(resolve));
    const arrived = render();
    const section = arrived.find("section");
    assert.match(section.className, /\bis-arriving\b/);
    assert.equal(render().find("section").className, "ai-section", "a later redraw does not replay it");
    assert.equal(arrived.find("div", (n) => n.className === "ai-skeleton"), undefined);
});

// V2 思考态：一行扫过流光的阶段提示（role=status），按阶段轮换（CMotion.swapLine 换在当前显示的那一行上），走到最后一条停住；结果到了就停表
test("while thinking, a shimmering status line walks through the stages on the line that is showing, then stops", async () => {
    let finish, tick, stopped = 0;
    const render = mount(() => new Promise((resolve) => { finish = resolve; }), {
        setInterval: (fn, ms) => { tick = fn; assert.equal(ms, 1800); return 42; },
        clearInterval: (id) => { if (id === 42) stopped++; }
    });
    actionBtn(render()).listeners.get("click")();
    const first = render();
    const status = first.find("div", (n) => n.className === "ai-status");
    assert.equal(status.attrs.get("role"), "status");
    const line = status.find("span", (n) => n.className === "ai-line");
    assert.equal(line.children[0].textContent, "正在读取画面文字…");
    assert.ok(first.find("div", (n) => n.className === "ai-skeleton"), "the skeleton still holds the cards' place");
    tick();
    assert.deepEqual(render.motion.calls.at(-1).slice(1), [line, "正在定位对白、旁白和拟声词…"]);
    const redrawn = render().find("span", (n) => n.className === "ai-line");
    assert.equal(redrawn.children[0].textContent, "正在定位对白、旁白和拟声词…", "a redraw keeps the current stage");
    tick(); tick();
    assert.equal(render.motion.calls.at(-1)[1], redrawn, "later stages go to the line now on screen");
    assert.equal(render.motion.calls.at(-1)[2], "正在校对语气与断句…");
    tick();
    assert.equal(render.motion.calls.filter(([kind]) => kind === "swapLine").length, 3, "the last stage stays");
    finish({ ok: true, status: 200, json: async () => response() });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(stopped >= 1, "the stage timer stops with the result");
    assert.equal(render().find("div", (n) => n.className === "ai-status"), undefined);
});

test("the thinking styles: monochrome shimmer through the text, cross-blur cards, and calm under reduced motion", () => {
    const css = readFileSync(path.resolve(__dirname, "../../main/resources/static/c/c.css"), "utf8").replace(/\r\n/g, "\n");
    assert.match(css, /\.ai-line > span \{[^}]*color: transparent;[^}]*background-clip: text;[^}]*animation: ai-shimmer/);
    assert.match(css, /@keyframes ai-card-in \{ from \{ opacity: 0; filter: blur\(6px\); transform: translateY\(8px\); \} \}/);
    assert.match(css, /animation-delay: calc\(60ms \+ var\(--i, 0\) \* 85ms\)/);
    assert.match(css, /prefers-reduced-motion: reduce\) \{\n    \.ai-line > span \{ color: var\(--muted\); background: none; \}/);
});
