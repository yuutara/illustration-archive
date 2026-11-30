const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

/*
 * theme-mode.js 里的共享动效小件（CMotion）：在一个小小的假 DOM 上跑真实代码。
 * 计时器和动画帧都由测试手动推进；Web Animations 只记录下来，测试决定什么时候“播完”。
 */
const source = readFileSync(path.resolve(__dirname, "../../main/resources/static/c/theme-mode.js"), "utf8");

class TextNode {
    constructor(text) { this.text = text; this.parentNode = null; }
    get textContent() { return this.text; }
    set textContent(v) { this.text = String(v); }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
}

function makeWorld({ reduced = false } = {}) {
    const animations = [];
    const timers = new Map();
    const frames = new Map();
    let now = 0, nextId = 1;
    const world = { animations, timers, frames, reduced, get now() { return now; } };

    class El {
        constructor(tag) {
            this.tagName = tag.toUpperCase();
            this.childNodes = [];
            this.parentNode = null;
            this.className = "";
            this.dataset = {};
            this.attrs = {};
            this.listeners = new Map();
            this.width = 8;
            this.offsetWidth = 320;
            this.offsetHeight = 40;
            this.value = "";
            this.hidden = false;
            this.disabled = false;
            this.style = { setProperty(k, v) { this[k] = v; } };
            this.classList = {
                contains: (c) => this.className.split(" ").includes(c),
                add: (...cs) => { this.className = [...new Set([...this.className.split(" "), ...cs])].filter(Boolean).join(" "); },
                remove: (...cs) => { this.className = this.className.split(" ").filter((c) => c && !cs.includes(c)).join(" "); },
                toggle: (c, on) => { const next = on === undefined ? !this.classList.contains(c) : !!on; (next ? this.classList.add : this.classList.remove)(c); return next; }
            };
        }
        get children() { return this.childNodes.filter((n) => n instanceof El); }
        get firstChild() { return this.childNodes[0] || null; }
        get parentElement() { return this.parentNode; }
        get textContent() { return this.childNodes.map((n) => n.textContent).join(""); }
        set textContent(v) { this.replaceChildren(...(String(v) ? [new TextNode(String(v))] : [])); }
        set innerHTML(v) { this.html = v; }
        appendChild(n) { if (n.parentNode) n.parentNode.removeChild(n); this.childNodes.push(n); n.parentNode = this; return n; }
        prepend(n) { if (n.parentNode) n.parentNode.removeChild(n); this.childNodes.unshift(n); n.parentNode = this; }
        after(n) { const p = this.parentNode; if (n.parentNode) n.parentNode.removeChild(n); p.childNodes.splice(p.childNodes.indexOf(this) + 1, 0, n); n.parentNode = p; }
        removeChild(n) { this.childNodes = this.childNodes.filter((c) => c !== n); n.parentNode = null; }
        remove() { if (this.parentNode) this.parentNode.removeChild(this); }
        replaceChildren(...ns) { this.childNodes.forEach((c) => { c.parentNode = null; }); this.childNodes = []; ns.forEach((n) => this.appendChild(n)); }
        contains(n) { return n === this || this.children.some((c) => c.contains(n)); }
        setAttribute(k, v) { this.attrs[k] = String(v); }
        getAttribute(k) { return this.attrs[k] ?? null; }
        getBoundingClientRect() { return { width: this.width }; }
        addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]); }
        dispatch(type, extra = {}) {
            const e = { type, target: { closest: () => null }, button: 0, pointerId: 1, pointerType: "mouse", clientX: 0, clientY: 0, repeat: false,
                defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
            (this.listeners.get(type) || []).forEach((fn) => fn(e));
            return e;
        }
        setPointerCapture(id) { this.captured = id; }
        animate(keyframes, options) {
            const a = { el: this, keyframes, options, cancelled: false, onfinish: null, cancel() { this.cancelled = true; }, finish() { if (this.onfinish) this.onfinish.call(this); } };
            animations.push(a);
            return a;
        }
        // 只认 CMotion 用到的几种选择器
        querySelectorAll(selector) {
            const compound = (n, sel) => {
                const m = /^\.([\w-]+)(?::not\(\.([\w-]+)\))?$/.exec(sel);
                return m && n.classList.contains(m[1]) && !(m[2] && n.classList.contains(m[2]));
            };
            if (selector.startsWith(":scope > ")) {
                let level = [this];
                for (const step of selector.slice(9).split(" > ")) level = level.flatMap((n) => n.children.filter((c) => compound(c, step)));
                return level;
            }
            const out = [];
            const walk = (n) => n.children.forEach((c) => { if (compound(c, selector)) out.push(c); walk(c); });
            walk(this);
            return out;
        }
        querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    }

    const document = { createElement: (tag) => new El(tag), createTextNode: (t) => new TextNode(t), documentElement: new El("html") };
    const window = {};
    vm.runInNewContext(source, {
        window, document, Array, Math, Number, String, Promise,
        localStorage: { getItem: () => null, setItem() {} },
        matchMedia: (q) => ({ matches: q.includes("reduced-motion") ? world.reduced : false }),
        getComputedStyle: () => ({ paddingLeft: "10px", font: "14px sans-serif", letterSpacing: "normal", color: "#111" }),
        setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: now + ms }); return id; },
        clearTimeout: (id) => timers.delete(id),
        requestAnimationFrame: (fn) => { const id = nextId++; frames.set(id, fn); return id; },
        cancelAnimationFrame: (id) => frames.delete(id),
        performance: { now: () => now }
    });
    world.M = window.CMotion;
    world.el = (tag = "span") => new El(tag);
    // 推进时间：先跑到点的计时器，再按 16ms 一帧推进动画帧
    world.advance = (ms) => {
        const end = now + ms;
        while (now < end) {
            now = Math.min(end, now + 16);
            for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); }
            const batch = [...frames];
            frames.clear();
            batch.forEach(([, fn]) => fn(now));
        }
    };
    world.finishAll = () => { for (const a of [...animations]) a.finish(); };
    return world;
}

const digits = (el) => el.querySelectorAll(":scope > .roll-shown > .roll-run").map((run) => run.children.map((s) => s.querySelector(".d:not(.out)").textContent).join(""));

/* ---------------- 滚筒数字 ---------------- */

test("roll: the first value just appears; afterwards only the digits that changed turn over", () => {
    const w = makeWorld();
    const count = w.el();
    w.M.roll(count, "已选 13 件");
    assert.equal(count.textContent, "已选 13 件");
    assert.equal(w.animations.length, 0, "first appearance does not animate");
    w.M.roll(count, "已选 15 件");
    assert.equal(count.firstChild.className, "visually-hidden");
    assert.equal(count.firstChild.textContent, "已选 15 件", "screen readers read the whole new text once");
    assert.equal(count.children[1].getAttribute("aria-hidden"), "true", "the turning digits are not read twice");
    const moved = new Set(w.animations.map((a) => a.el.textContent));
    assert.deepEqual([...moved].sort(), ["3", "5"], "the tens digit 1 stays still; 3 leaves and 5 arrives");
    assert.ok(w.animations.some((a) => JSON.stringify(a.keyframes).includes("rotateX")), "a real 3D turn outside cards");
    w.finishAll();
    assert.deepEqual(digits(count), ["15"]);
});

test("roll: a number that grows a digit widens smoothly, and one that shrinks narrows away", () => {
    const w = makeWorld();
    const n = w.el();
    w.M.roll(n, "9");
    w.M.roll(n, "10");
    assert.ok(w.animations.some((a) => a.keyframes[0].width === "0px"), "the new slot grows from zero width");
    w.finishAll();
    assert.deepEqual(digits(n), ["10"]);
    w.animations.length = 0;
    w.M.roll(n, "8");
    assert.ok(w.animations.some((a) => a.keyframes[1].width === "0px"), "the extra slot collapses");
    w.finishAll();
    assert.deepEqual(digits(n), ["8"]);
});

test("roll: a flat counter for card badges never turns in 3D or blurs", () => {
    const w = makeWorld();
    const mark = w.el();
    w.M.roll(mark, "1 / 3", { flat: true });
    w.M.roll(mark, "2 / 3", { flat: true });
    assert.ok(mark.classList.contains("roll-flat"));
    assert.ok(w.animations.length > 0);
    for (const a of w.animations) assert.doesNotMatch(JSON.stringify(a.keyframes), /rotate|blur|translateZ/);
});

test("roll: a different sentence, an empty value or reduced motion is written straight away", () => {
    const w = makeWorld();
    const bar = w.el();
    w.M.roll(bar, "点击作品进行选择");
    w.M.roll(bar, "已选 1 件");
    assert.equal(bar.textContent, "已选 1 件");
    w.M.roll(bar, "");
    assert.equal(bar.textContent, "");
    assert.equal(w.animations.length, 0);
    const calm = makeWorld({ reduced: true });
    const c = calm.el();
    calm.M.roll(c, "找到 3 件");
    calm.M.roll(c, "找到 4 件");
    assert.equal(c.textContent, "找到 4 件");
    assert.equal(calm.animations.length, 0);
});

/* ---------------- 保存成功：文字形变 + 描边打勾 ---------------- */

test("saved: the label morphs into 已保存 with a drawn check, then morphs back after about 1.5 s", async () => {
    const w = makeWorld();
    const btn = w.el("button");
    btn.textContent = "保存";
    let resolved = false;
    w.M.saved(btn).then(() => { resolved = true; });
    assert.equal(btn.dataset.saved, "1");
    const ok = btn.querySelector(".okc"), box = btn.querySelector(".morph");
    assert.match(ok.html, /<circle[^>]*pathLength="1"/);
    assert.match(ok.html, /<path[^>]*pathLength="1"/);
    assert.equal(box.children.filter((c) => !c.classList.contains("out")).map((c) => c.textContent).join(""), "已保存");
    assert.equal(box.children.find((c) => c.textContent === "保" && !c.classList.contains("out")) !== undefined, true, "the shared 保 stays in place");
    w.advance(16);
    assert.ok(ok.classList.contains("on"), "the check is drawn a frame later so its stroke can animate");
    w.advance(1400);
    assert.equal(resolved, false);
    w.advance(120);
    await Promise.resolve();
    assert.equal(resolved, true);
    assert.equal(ok.classList.contains("on"), false);
    w.finishAll();
    w.advance(500);
    assert.equal(btn.textContent, "保存");
    assert.equal(btn.dataset.saved, undefined);
});

test("saved: a label the page changed meanwhile wins, and a second save keeps it showing longer", () => {
    const w = makeWorld({ reduced: true });
    const btn = w.el("button");
    btn.textContent = "保存";
    w.M.saved(btn);
    assert.equal(w.animations.length, 0, "reduced motion swaps without animating");
    w.advance(1000);
    w.M.saved(btn);
    w.advance(1000);
    assert.equal(btn.dataset.saved, "1", "the second save restarted the 1.5 s");
    btn.textContent = "替换";
    w.advance(600);
    assert.equal(btn.textContent, "替换");
    assert.equal(btn.dataset.saved, undefined);
});

/* ---------------- 轻颤 ---------------- */

test("shake: four elastic steps on translate, restartable, and nothing under reduced motion", () => {
    const w = makeWorld();
    const input = w.el("input");
    w.M.shake(input);
    w.M.shake(input);
    assert.equal(w.animations.length, 2);
    assert.equal(w.animations[0].cancelled, true, "a repeat restarts instead of stacking");
    assert.deepEqual(Array.from(w.animations[1].keyframes, (k) => k.translate), ["0 0", "-7px 0", "6px 0", "-3px 0", "0 0"]);
    assert.ok(w.animations[1].keyframes.slice(0, 4).every((k) => k.easing === "cubic-bezier(.36, .07, .19, .97)"));
    const calm = makeWorld({ reduced: true });
    calm.M.shake(calm.el("input"));
    assert.equal(calm.animations.length, 0);
});

/* ---------------- 溶解清空、换行 ---------------- */

test("dissolve leaves the input alone and only lays a fading copy over it", () => {
    const w = makeWorld();
    const box = w.el("div"), input = w.el("input");
    box.appendChild(input);
    input.value = "雨の日";
    w.M.dissolve(input);
    assert.equal(input.value, "雨の日", "the caller clears the value; IME and search timing are untouched");
    const layer = box.querySelector(".dissolve");
    assert.equal(layer.getAttribute("aria-hidden"), "true");
    assert.equal(layer.children[0].children.map((c) => c.textContent).join(""), "雨の日");
    assert.ok(box.classList.contains("is-dissolving"));
    w.animations.at(-1).finish();
    assert.equal(box.querySelector(".dissolve"), null);
    assert.equal(box.classList.contains("is-dissolving"), false);
    const calm = makeWorld({ reduced: true });
    const host = calm.el("div"), field = calm.el("input");
    host.appendChild(field);
    field.value = "x";
    calm.M.dissolve(field);
    assert.equal(host.querySelector(".dissolve"), null);
});

test("swapLine blurs the old status up and the new one in; the same text does nothing", () => {
    const w = makeWorld();
    const line = w.el();
    line.appendChild(w.el()).textContent = "正在读取画面文字…";
    w.M.swapLine(line, "正在翻译成简体中文…");
    const [old, next] = line.children;
    assert.ok(old.classList.contains("out"));
    assert.equal(old.getAttribute("aria-hidden"), "true");
    assert.equal(next.textContent, "正在翻译成简体中文…");
    assert.ok(w.animations.every((a) => JSON.stringify(a.keyframes).includes("blur(2px)")));
    w.finishAll();
    assert.equal(line.children.length, 1);
    w.M.swapLine(line, "正在翻译成简体中文…");
    assert.equal(line.children.length, 1);
});

/* ---------------- 可划走的提示条 ---------------- */

test("toast: dragging down far enough slides it away; the timer waits while held", () => {
    const w = makeWorld();
    const t = w.el("div");
    let hidden = 0;
    w.M.toast(t, "已保存", 2400, () => { hidden++; });
    assert.equal(t.hidden, false);
    w.advance(1000);
    t.dispatch("pointerdown", { clientX: 100, clientY: 100 });
    w.advance(5000);
    assert.equal(t.hidden, false, "held toasts do not time out");
    t.dispatch("pointermove", { clientX: 101, clientY: 160 });
    assert.equal(t.style.translate, "0 60px", "follows the pointer 1:1");
    t.dispatch("pointerup", { clientX: 101, clientY: 160 });
    const fly = w.animations.at(-1);
    assert.equal(fly.keyframes[1].translate, "0 100px", "slides out past its own height");
    assert.equal(fly.keyframes[1].opacity, 0);
    fly.finish();
    assert.equal(t.hidden, true);
    assert.equal(hidden, 1);
    assert.equal(t.style.translate, "", "inline drag styles are cleared for the next toast");
});

test("toast: a short slow drag springs back and the remaining time resumes; pulling up only gives a little", () => {
    const w = makeWorld();
    const t = w.el("div");
    w.M.toast(t, "已复制", 2400);
    t.dispatch("pointerdown", { clientX: 100, clientY: 100 });
    t.dispatch("pointermove", { clientX: 100, clientY: 40 });
    assert.ok(Number(t.style.translate.split(" ")[1].replace("px", "")) > -60, "rubber band upward");
    w.advance(2000);
    t.dispatch("pointermove", { clientX: 100, clientY: 120 });
    t.dispatch("pointerup", { clientX: 100, clientY: 120 });
    const back = w.animations.at(-1);
    assert.equal(back.keyframes[1].translate, "0 0");
    assert.equal(back.options.easing, "cubic-bezier(.34, 1.56, .64, 1)");
    back.finish();
    assert.equal(t.hidden, false);
    w.advance(2500);
    assert.equal(t.hidden, true, "the paused time carries on afterwards");
});

test("toast: hovering pauses it, and a new message replaces the old without firing its onHide", () => {
    const w = makeWorld();
    const t = w.el("div");
    let first = 0;
    w.M.toast(t, "一", 1000, () => { first++; });
    t.dispatch("pointerenter");
    w.advance(3000);
    assert.equal(t.hidden, false);
    t.dispatch("pointerleave");
    w.M.toast(t, "二", 1000);
    w.advance(1100);
    assert.equal(t.hidden, true);
    assert.equal(first, 0);
});

test("toast: replacing a toast mid-swipe cancels the old exit and never hides or dismisses the new toast", () => {
    const w = makeWorld();
    const t = w.el("div");
    let oldHide = 0, newHide = 0;
    w.M.toast(t, "第一条", 2400, () => { oldHide++; });
    t.dispatch("pointerdown", { clientX: 100, clientY: 100 });
    t.dispatch("pointermove", { clientX: 100, clientY: 160 });
    t.dispatch("pointerup", { clientX: 100, clientY: 160 });
    const fly = w.animations.at(-1);
    const staleFinish = fly.onfinish;
    assert.equal(t.style.pointerEvents, "none", "swiping-out toast stops taking pointer input");
    // 旧提示条尚未退完时来了新提示条（例如新的撤销提示）
    w.M.toast(t, "第二条", 2400, () => { newHide++; });
    assert.equal(fly.cancelled, true, "the stale swipe animation is cancelled");
    assert.equal(t.hidden, false);
    assert.equal(t.textContent, "第二条");
    assert.equal(t.style.pointerEvents, "", "the new toast is interactive again");
    // 即使旧动画已排队回调晚到，也不得隐藏新提示条或触发它的 onHide
    if (staleFinish) staleFinish.call(fly);
    fly.finish();
    assert.equal(t.hidden, false);
    assert.equal(t.textContent, "第二条");
    assert.equal(oldHide, 0);
    assert.equal(newHide, 0);
    w.advance(2500);
    assert.equal(t.hidden, true);
    assert.equal(newHide, 1, "the new toast closes only on its own timer");
});

/* ---------------- 非对称长按确认 ---------------- */

test("hold: fills linearly only while held, confirms once at 1.2 s, and lets go fast", () => {
    const w = makeWorld();
    const btn = w.el("button");
    let done = 0;
    const h = w.M.hold(btn, () => { done++; });
    assert.ok(btn.classList.contains("hold"));
    btn.dispatch("pointerdown");
    w.advance(608);
    const half = Number(btn.style["--hold"]);
    assert.ok(half > 0.45 && half < 0.55, `linear: about half way after 0.6 s (${half})`);
    btn.dispatch("pointerup");
    w.advance(208);
    assert.equal(Number(btn.style["--hold"]), 0, "falls back within 200 ms");
    assert.equal(done, 0, "a short press never confirms");
    btn.dispatch("pointerdown");
    w.advance(1300);
    assert.equal(done, 1);
    assert.ok(btn.classList.contains("is-held"));
    btn.dispatch("pointerdown");
    w.advance(1300);
    assert.equal(done, 1, "it does not fire again until reset");
    h.reset();
    assert.equal(btn.style["--hold"], "0.0000");
    assert.equal(btn.classList.contains("is-held"), false);
});

test("hold: Space or Enter held on the keyboard works the same, and the default click is held back", () => {
    const w = makeWorld({ reduced: true });
    const btn = w.el("button");
    let done = 0;
    w.M.hold(btn, () => { done++; });
    const down = btn.dispatch("keydown", { key: " " });
    assert.equal(down.defaultPrevented, true);
    w.advance(400);
    assert.equal(btn.dispatch("keyup", { key: " " }).defaultPrevented, true);
    assert.equal(Number(btn.style["--hold"]), 0, "reduced motion: released progress resets at once");
    btn.dispatch("keydown", { key: "Enter" });
    btn.dispatch("keydown", { key: "Enter", repeat: true });
    w.advance(1250);
    assert.equal(done, 1);
    const disabled = w.el("button");
    disabled.disabled = true;
    w.M.hold(disabled, () => { done++; });
    disabled.dispatch("pointerdown");
    w.advance(1300);
    assert.equal(done, 1, "a disabled button cannot be held");
});

test("hold: a fresh press during release decay resets progress to zero and never accumulates two short presses", () => {
    const w = makeWorld();
    const btn = w.el("button");
    let done = 0;
    w.M.hold(btn, () => { done++; });
    // 第一次短按 900ms 后松手，仅隔 20ms（200ms 退回动画尚留有超过一半余量）再按 600ms
    btn.dispatch("pointerdown");
    w.advance(900);
    btn.dispatch("pointerup");
    w.advance(20);
    assert.ok(Number(btn.style["--hold"]) > 0.4, "residual progress is still decaying before the second press");
    btn.dispatch("pointerdown");
    assert.equal(btn.style["--hold"], "0.0000", "a new press starts cleanly from zero");
    w.advance(600);
    assert.equal(done, 0, "two short presses must never sum up to trigger a destructive action");
    assert.ok(Number(btn.style["--hold"]) < 0.6, "second press fills linearly from zero");
    btn.dispatch("pointerup");
    // 连续按满 1.2s 仍然正常确认
    w.advance(20);
    btn.dispatch("pointerdown");
    w.advance(1250);
    assert.equal(done, 1);
});
