const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = readFileSync(path.resolve(__dirname, "../../main/resources/static/c/theme-mode.js"), "utf8");

function theme({ transitions = false, reduced = false, saved = null, glass = null, palette = null, type = null, noTransparency = false } = {}) {
    const style = {};
    const classes = new Set();
    const root = { dataset: {}, classes, classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) }, style: { setProperty: (name, value) => { style[name] = value; } } };
    const pending = [];
    const finishes = [];
    const aborts = [];
    const calls = [];
    const stored = {};
    const document = { documentElement: root };
    if (transitions) document.startViewTransition = (change) => {
        pending.push(change);
        let finish, abort;
        const finished = new Promise((resolve, reject) => { finish = resolve; abort = reject; });
        finishes.push(finish);
        aborts.push(abort);
        return { finished };
    };
    const window = { iaDesktop: (action, value) => calls.push([action, value]), innerWidth: 1200, innerHeight: 800 };
    const saves = { "ia-c-theme-mode": saved, "ia-c-glass": glass, "ia-c-palette": palette, "ia-c-type": type };
    const transparency = { matches: noTransparency, listeners: [], addEventListener(type, fn) { this.listeners.push(fn); } };
    vm.runInNewContext(source, {
        window, document,
        matchMedia: (query) => (query.includes("reduced-transparency") ? transparency : { matches: query.includes("reduced-motion") ? reduced : false }),
        localStorage: { getItem: (key) => saves[key] ?? null, setItem: (key, value) => { stored[key] = value; } }
    });
    return { root, style, pending, finishes, aborts, calls, stored, transparency, CTheme: window.CTheme };
}

test("the saved mode applies right away, before the first paint", () => {
    const { root, CTheme } = theme({ saved: "dark" });
    assert.equal(root.dataset.mode, "dark");
    assert.equal(CTheme.get(), "dark");
});

test("without view transitions the page changes at once", () => {
    const { root, CTheme } = theme();
    CTheme.set("dark");
    assert.equal(root.dataset.mode, "dark");
});

test("during a view transition the new mode can already be read and the page changes in the callback", () => {
    const { root, pending, calls, stored, CTheme } = theme({ transitions: true });
    CTheme.set("dark");
    assert.equal(CTheme.get(), "dark", "the theme button reads this straight after setting it");
    assert.equal(root.dataset.mode, "light", "the old look must be captured before the page changes");
    assert.deepEqual(calls, [["theme", "dark"]]);
    assert.equal(stored["ia-c-theme-mode"], "dark");
    pending[0]();
    assert.equal(root.dataset.mode, "dark");
});

// D7：从切换按钮处软边圆形扩散；减少动效时退回普通淡入（不再是瞬间切换），两者过渡期间都收起顶栏 / 导航胶囊的过渡名
test("switching from the theme button reveals the new look in a circle from that button", async () => {
    const { root, style, pending, finishes, CTheme } = theme({ transitions: true });
    const button = { getBoundingClientRect: () => ({ left: 1100, top: 14, width: 32, height: 32 }) };
    CTheme.set("dark", button);
    assert.equal(pending.length, 1);
    assert.ok(root.classes.has("ia-theme-vt"));
    assert.equal(style["--vt-x"], "1116px");
    assert.equal(style["--vt-y"], "30px");
    assert.equal(style["--vt-r"], String(Math.ceil(Math.hypot(1116, 770))) + "px", "reaches the farthest corner");
    pending[0]();
    finishes[0]();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(root.classes.has("ia-theme-vt"), false, "the marker is cleared once the transition is over");
});

test("reduced motion falls back to a plain short fade, without the circle", async () => {
    const { root, pending, finishes, CTheme } = theme({ transitions: true, reduced: true });
    CTheme.set("dark", { getBoundingClientRect: () => ({ left: 10, top: 10, width: 32, height: 32 }) });
    assert.equal(pending.length, 1);
    assert.ok(root.classes.has("ia-theme-fade"));
    assert.equal(root.classes.has("ia-theme-vt"), false);
    pending[0]();
    assert.equal(root.dataset.mode, "dark");
    finishes[0]();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(root.classes.has("ia-theme-fade"), false);
});

test("the theme switch and the cross-page nav pill do not share a transition", () => {
    const motion = readFileSync(path.resolve(__dirname, "../../main/resources/static/c/motion.css"), "utf8");
    assert.match(motion, /\.nav-pill \{ view-transition-name: nav-pill; \}/);
    assert.match(motion, /html:is\(\.ia-theme-vt, \.ia-theme-fade\) :is\(\.mast-start, \.nav-pill\) \{ view-transition-name: none; \}/);
    assert.match(motion, /html\.ia-theme-vt::view-transition-new\(root\) \{[^}]*mix-blend-mode: normal;[^}]*animation: ia-theme-reveal \.4s/);
});

/* ---------- 水灵水晶玻璃：0–100 单调模型（V2） ---------- */

test("glass transparency follows the V2 curves exactly at 0, 50 and 100, and applies before the first paint", () => {
    const { style, CTheme } = theme({ glass: "75" });
    const { glassModel } = CTheme._internal;
    const at = (level, mode) => { const g = glassModel(level, mode); return [g.a1, g.a2, g.a3]; };
    assert.deepEqual(at(0, "light"), [0.82, 0.88, 0.92]);
    assert.deepEqual(at(50, "light"), [0.45, 0.5, 0.55]);
    assert.deepEqual(at(100, "light"), [0.18, 0.22, 0.27]);
    assert.deepEqual(at(0, "dark"), [0.74, 0.8, 0.84]);
    assert.deepEqual(at(50, "dark"), [0.34, 0.4, 0.44]);
    assert.deepEqual(at(100, "dark"), [0.18, 0.22, 0.27]);
    for (const mode of ["light", "dark"]) {
        assert.equal(glassModel(0, mode).sat, 195);
        assert.equal(glassModel(100, mode).sat, 215);
        assert.equal(glassModel(0, mode).con, 1.06);
        assert.equal(glassModel(100, mode).con, 1.1);
    }
    assert.deepEqual([glassModel(0, "light").bri, glassModel(100, "light").bri], [1.06, 1.1], "light crystal brightens");
    assert.deepEqual([glassModel(0, "dark").bri, glassModel(100, "dark").bri], [0.84, 0.74], "dark smoked crystal darkens");
    // 首屏前就写好：保存的 75 档
    const g = glassModel(75, "light");
    assert.equal(style["--a1"], String(g.a1));
    assert.equal(style["--a2"], String(g.a2));
    assert.equal(style["--a3"], String(g.a3));
    assert.equal(style["--sat"], g.sat + "%");
    assert.equal(style["--con"], String(g.con));
    assert.equal(style["--bri"], String(g.bri));
    assert.equal(style["--k"], "0.75");
    assert.equal(CTheme.glass(), 75);
});

test("every glass value moves one way only along the slider, in both modes, with thin < medium < thick", () => {
    const { glassModel } = theme().CTheme._internal;
    for (const mode of ["light", "dark"]) {
        for (let level = 1; level <= 100; level++) {
            const a = glassModel(level - 1, mode), b = glassModel(level, mode);
            for (const tier of ["a1", "a2", "a3"]) assert.ok(b[tier] < a[tier], `${mode} ${tier} thins at ${level}`);
            assert.ok(b.sat >= a.sat && b.con >= a.con, `${mode} saturation and contrast never fall at ${level}`);
            if (mode === "light") assert.ok(b.bri >= a.bri, `light brightness never falls at ${level}`);
            else assert.ok(b.bri <= a.bri, `dark brightness never rises at ${level}`);
            assert.ok(b.a1 <= b.a2 && b.a2 <= b.a3, `${mode} tiers stay ordered at ${level}`);
        }
    }
});

test("the old contrast lock is gone: the most transparent dark glass is really transparent", () => {
    const { CTheme, style } = theme({ saved: "dark", glass: "100" });
    assert.equal(style["--a1"], "0.18");
    assert.equal(style["--a3"], "0.27");
    assert.equal(CTheme._internal.CONTROLS, undefined);
    for (const name of ["--glass-k", "--gl-floor-s", "--gd-floor", "--glass-panel-a", "--glass-sheet-a"]) assert.equal(style[name], undefined, name);
    const dir = path.resolve(__dirname, "../../main/resources/static");
    for (const file of ["c/theme-quiet.css", "c/gallery.css", "c/c.css", "c/app.css", "c/fx.css", "m/app.css"]) {
        assert.doesNotMatch(readFileSync(path.join(dir, file), "utf8"), /--gl-floor|--gd-floor|--glass-panel-a|--glass-sheet/, file);
    }
});

test("reduced transparency lifts all three tiers to at least .80, and follows the system switch", () => {
    const { style, transparency } = theme({ glass: "100", noTransparency: true });
    for (const name of ["--a1", "--a2", "--a3"]) assert.ok(Number(style[name]) >= 0.8, `${name} = ${style[name]}`);
    transparency.matches = false;
    transparency.listeners.forEach((fn) => fn());
    assert.equal(style["--a1"], "0.18", "back to the slider once transparency is allowed again");
});

test("glass levels outside 0–100 or unreadable fall back sensibly", () => {
    const { glassLevel } = theme().CTheme._internal;
    for (const [given, level] of [[null, 50], ["", 50], ["abc", 50], ["-5", 0], ["130", 100], ["33.6", 34]]) {
        assert.equal(glassLevel(given), level, String(given));
    }
});

test("dragging the glass slider only repaints; letting go saves", () => {
    const { style, stored, CTheme } = theme();
    assert.equal(style["--a2"], "0.5", "nothing saved means the default");
    CTheme.setGlass("90", false);
    assert.equal(style["--a2"], String(CTheme._internal.glassModel(90, "light").a2));
    assert.equal(stored["ia-c-glass"], undefined);
    CTheme.setGlass("90");
    assert.equal(stored["ia-c-glass"], "90");
});

test("switching light / dark re-applies the glass with that mode's curve", () => {
    const { style, CTheme } = theme();
    assert.equal(style["--bri"], "1.08");
    CTheme.set("dark");
    assert.equal(style["--bri"], "0.79");
    assert.equal(style["--a1"], "0.34");
});

/* ---------- 看图器的纱（与滑块联动） ---------- */

test("one slider drives the viewer's blur and veil: solid at 0, heavy by default, light at the transparent end", () => {
    const { CTheme, style } = theme();
    const { veilOf } = CTheme._internal;
    assert.deepEqual({ ...veilOf(0) }, { blur: 48, alpha: 1 });
    assert.deepEqual({ ...veilOf(50) }, { blur: 48, alpha: 0.7 });
    assert.deepEqual({ ...veilOf(100) }, { blur: 8, alpha: 0.28 });
    for (let level = 1; level <= 100; level++) {
        assert.ok(veilOf(level).alpha < veilOf(level - 1).alpha, `veil thins at ${level}`);
        assert.ok(veilOf(level).blur <= veilOf(level - 1).blur, `blur never grows at ${level}`);
    }
    assert.equal(style["--veil-blur"], "48px");
    assert.equal(style["--veil-a"], "0.7");
    CTheme.setGlass("100", false);
    assert.equal(style["--veil-blur"], "8px");
    assert.equal(style["--veil-a"], "0.28");
});

/* ---------- 主题色系与文字排版 ---------- */

test("palette and type default to neutral and modern, and saved choices apply before the first paint", () => {
    const first = theme();
    assert.equal(first.root.dataset.palette, "neutral");
    assert.equal(first.root.dataset.type, "modern");
    assert.deepEqual([...first.CTheme.PALETTES], ["neutral", "paper", "sage", "bluehour", "firstlight", "haze", "sunset", "dusk"]);
    assert.deepEqual([...first.CTheme.TYPES], ["modern", "editorial"]);
    const saved = theme({ palette: "sage", type: "editorial" });
    assert.equal(saved.root.dataset.palette, "sage");
    assert.equal(saved.root.dataset.type, "editorial");
    assert.equal(saved.CTheme.palette(), "sage");
    assert.equal(saved.CTheme.type(), "editorial");
    const odd = theme({ palette: "purple", type: "comic" });
    assert.equal(odd.root.dataset.palette, "neutral", "an unknown saved palette falls back");
    assert.equal(odd.root.dataset.type, "modern");
    for (const sky of ["bluehour", "firstlight", "haze", "sunset", "dusk"]) {
        const dark = theme({ palette: sky, saved: "dark" });
        assert.equal(dark.root.dataset.palette, sky, `a saved sky palette ${sky} applies before the first paint`);
        assert.equal(dark.root.dataset.mode, "dark");
    }
    // 预设回退：大小写不对、旧版本没有的名字、空串，都回到美术馆中性，不会落到一个没有令牌的配色上
    for (const bad of ["Dusk", "midnight", "golden", ""]) assert.equal(theme({ palette: bad }).root.dataset.palette, "neutral", `"${bad}" falls back`);
});

test("switching between classic and sky palettes keeps the mode and reveals each one from its card", async () => {
    const { root, pending, finishes, stored, CTheme } = theme({ transitions: true, saved: "dark", palette: "sage" });
    const card = { getBoundingClientRect: () => ({ left: 40, top: 300, width: 160, height: 80 }) };
    for (const [i, name] of ["sunset", "haze", "neutral"].entries()) {
        CTheme.setPalette(name, card);
        assert.equal(CTheme.palette(), name);
        assert.equal(stored["ia-c-palette"], name);
        assert.ok(root.classes.has("ia-theme-vt"), `${name} opens in a circle`);
        pending[i]();
        assert.equal(root.dataset.palette, name);
        assert.equal(root.dataset.mode, "dark", "switching the palette never touches light / dark");
        finishes[i]();
        await new Promise((resolve) => setImmediate(resolve));
    }
    CTheme.set("light");
    pending.at(-1)();
    assert.equal(root.dataset.palette, "neutral", "switching light / dark never touches the palette");
    CTheme.setPalette("dusk");
    pending.at(-1)();
    assert.equal(root.dataset.palette, "dusk");
    assert.equal(root.dataset.mode, "light");
});

test("picking a palette reveals it in a circle from the card, and saves it", async () => {
    const { root, style, pending, finishes, stored, CTheme } = theme({ transitions: true });
    CTheme.setPalette("paper", { getBoundingClientRect: () => ({ left: 100, top: 400, width: 200, height: 60 }) });
    assert.equal(CTheme.palette(), "paper");
    assert.equal(root.dataset.palette, "neutral", "the old look is captured first");
    assert.ok(root.classes.has("ia-theme-vt"));
    assert.equal(style["--vt-x"], "200px");
    assert.equal(stored["ia-c-palette"], "paper");
    pending[0]();
    assert.equal(root.dataset.palette, "paper");
    finishes[0]();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(root.classes.has("ia-theme-vt"), false);
    CTheme.setPalette("paper");
    CTheme.setPalette("violet");
    assert.equal(pending.length, 1, "the same or an unknown palette does nothing");
});

test("rapid palette/theme switches keep the active reveal class until the latest transition finishes", async () => {
    const { root, pending, finishes, aborts, CTheme } = theme({ transitions: true });
    const cardA = { getBoundingClientRect: () => ({ left: 100, top: 200, width: 120, height: 60 }) };
    const cardB = { getBoundingClientRect: () => ({ left: 260, top: 200, width: 120, height: 60 }) };
    CTheme.setPalette("paper", cardA);
    CTheme.setPalette("sage", cardB);
    assert.equal(pending.length, 2);
    assert.ok(root.classes.has("ia-theme-vt"));
    // 旧过渡先被浏览器中止 / 结束时，不能提前删掉新过渡还在用的圆扩类
    aborts[0](new Error("AbortError"));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(root.classes.has("ia-theme-vt"), true, "the newer transition still owns the reveal class");
    pending[1]();
    assert.equal(root.dataset.palette, "sage");
    finishes[1]();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(root.classes.has("ia-theme-vt"), false, "cleared only after the latest transition settles");

    // 如果后一次切换没有起跳点，也立刻清掉上一次遗留的类
    CTheme.set("dark", cardA);
    assert.equal(root.classes.has("ia-theme-vt"), true);
    CTheme.setType("editorial");
    assert.equal(root.classes.has("ia-theme-vt"), false);
    finishes[2]();
    finishes[3]();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(root.classes.has("ia-theme-vt"), false);
});

test("picking a type switches the fonts and saves it; without view transitions it changes at once", () => {
    const { root, stored, CTheme } = theme();
    CTheme.setType("editorial");
    assert.equal(root.dataset.type, "editorial");
    assert.equal(stored["ia-c-type"], "editorial");
    CTheme.setType("serif");
    assert.equal(root.dataset.type, "editorial");
    assert.equal(root.dataset.mode, "light", "the mode is untouched");
});

/* ---------- 样式表：经典三套 + 天色五套配色 × 浅 / 深，三档玻璃 ---------- */

const dir = path.resolve(__dirname, "../../main/resources/static/c");
const quiet = readFileSync(path.join(dir, "theme-quiet.css"), "utf8").replace(/\r\n/g, "\n");
const blockOf = (selector) => {
    const i = quiet.indexOf(selector + " {");
    assert.notEqual(i, -1, selector);
    return quiet.slice(i, quiet.indexOf("\n}", i));
};
const tokensOf = (css) => Object.fromEntries([...css.matchAll(/(--[a-z0-9-]+): ([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const PALETTE_BLOCKS = {
    "neutral light": 'html[data-look="quiet"]',
    "neutral dark": 'html[data-look="quiet"][data-mode="dark"]',
    "paper light": 'html[data-look="quiet"][data-palette="paper"]',
    "paper dark": 'html[data-look="quiet"][data-palette="paper"][data-mode="dark"]',
    "sage light": 'html[data-look="quiet"][data-palette="sage"]',
    "sage dark": 'html[data-look="quiet"][data-palette="sage"][data-mode="dark"]'
};
const SKY_PALETTES = ["bluehour", "firstlight", "haze", "sunset", "dusk"];
for (const sky of SKY_PALETTES) {
    PALETTE_BLOCKS[`${sky} light`] = `html[data-look="quiet"][data-palette="${sky}"]`;
    PALETTE_BLOCKS[`${sky} dark`] = `html[data-look="quiet"][data-palette="${sky}"][data-mode="dark"]`;
}
const PALETTE_TOKENS = ["--paper", "--paper-2", "--card", "--ink", "--ink-2", "--muted", "--faint", "--line", "--accent", "--accent-text", "--accent-soft",
    "--sheet-muted", "--sheet-accent", "--btn-hover-bg", "--btn-hover-edge", "--btn-press-bg", "--ink-rgb", "--tint", "--accent-rgb", "--panel-rgb", "--veil-rgb"];
const rgbOf = (value) => (value.startsWith("#") ? [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)) : value.split(" ").map(Number));
const contrast = (a, b) => {
    const lum = (rgb) => { const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
};

test("every palette the script offers has a light and a dark block, and nothing else is styled", () => {
    const { CTheme } = theme();
    for (const name of CTheme.PALETTES.filter((p) => p !== "neutral")) {
        blockOf(`html[data-look="quiet"][data-palette="${name}"]`);
        blockOf(`html[data-look="quiet"][data-palette="${name}"][data-mode="dark"]`);
    }
    const styled = new Set([...quiet.matchAll(/\[data-palette="([a-z]+)"\] \{/g)].map((m) => m[1]));
    assert.deepEqual([...styled].sort(), [...CTheme.PALETTES].filter((p) => p !== "neutral").sort());
});

test("every palette defines the whole colour set in light and dark, so switching never leaves a colour behind", () => {
    for (const [name, selector] of Object.entries(PALETTE_BLOCKS)) {
        const t = tokensOf(blockOf(selector));
        for (const token of PALETTE_TOKENS) assert.ok(token in t, `${token} in ${name}`);
        assert.deepEqual(rgbOf(t["--ink"]), rgbOf(t["--ink-rgb"]), `ink and ink-rgb agree in ${name}`);
        assert.deepEqual(rgbOf(t["--card"]), rgbOf(t["--tint"]), `glass tint is the card colour in ${name}`);
        assert.deepEqual(rgbOf(t["--accent"]), rgbOf(t["--accent-rgb"]), `accent and accent-rgb agree in ${name}`);
    }
});

test("in every palette and mode, small text and links stay readable on the canvas, the second canvas and cards", () => {
    for (const [name, selector] of Object.entries(PALETTE_BLOCKS)) {
        const t = tokensOf(blockOf(selector));
        for (const back of ["--paper", "--paper-2", "--card"]) {
            for (const [text, min] of [["--ink", 7], ["--ink-2", 4.5], ["--muted", 4.5], ["--sheet-muted", 4.5], ["--accent-text", 4.5], ["--faint", 3]]) {
                const ratio = contrast(rgbOf(t[text]), rgbOf(t[back]));
                assert.ok(ratio >= min, `${name}: ${text} on ${back} = ${ratio.toFixed(2)}`);
            }
        }
    }
});

test("only the sky palettes paint the fixed 4-stop vertical sky, and text stays readable across every stop", () => {
    const base = { light: tokensOf(blockOf('html[data-look="quiet"]')), dark: tokensOf(blockOf('html[data-look="quiet"][data-mode="dark"]')) };
    const stops = ["--sky-1", "--sky-2", "--sky-3", "--sky-4"];
    for (const [name, selector] of Object.entries(PALETTE_BLOCKS)) {
        const t = tokensOf(blockOf(selector));
        const sky = SKY_PALETTES.includes(name.split(" ")[0]);
        assert.equal(stops.every((s) => s in t), sky, `${name} ${sky ? "has" : "has no"} 4 sky stops`);
        if (!sky) {
            for (const s of stops) assert.equal(s in t, false, `${name} must not define ${s}`);
            continue;
        }
        const danger = t["--danger"] || base[name.endsWith("dark") ? "dark" : "light"]["--danger"];
        for (const back of stops) {
            for (const [text, min] of [["--ink", 7], ["--ink-2", 4.5], ["--muted", 4.5], ["--accent-text", 4.5], ["--faint", 3], ["--accent", 3]]) {
                const ratio = contrast(rgbOf(t[text]), rgbOf(t[back]));
                assert.ok(ratio >= min, `${name}: ${text} on ${back} = ${ratio.toFixed(2)}`);
            }
            const ratio = contrast(rgbOf(danger), rgbOf(t[back]));
            assert.ok(ratio >= 4.5, `${name}: --danger on ${back} = ${ratio.toFixed(2)}`);
        }
    }
    const rule = quiet.match(/html\[data-look="quiet"\]:is\(([^)]*)\) body::before \{\s*([^}]+)\s*\}/);
    assert.ok(rule, "one fixed sky layer rule on body::before");
    assert.deepEqual([...rule[1].matchAll(/data-palette="([a-z]+)"/g)].map((m) => m[1]), SKY_PALETTES, "the sky rule lists exactly the sky palettes");
    assert.match(rule[2], /position:\s*fixed;/);
    assert.match(rule[2], /inset:\s*0;/);
    assert.match(rule[2], /z-index:\s*-1;/);
    assert.match(rule[2], /pointer-events:\s*none;/);
    assert.match(rule[2], /background:\s*linear-gradient\(180deg,\s*var\(--sky-1\) 0%,\s*var\(--sky-2\) 34%,\s*var\(--sky-3\) 70%,\s*var\(--sky-4\) 100%\);/);
    assert.match(quiet, /html\[data-look="quiet"\] body \{ background: var\(--paper\); \}/, "the classic palettes stay a flat canvas");
});

test("the three crystal tiers blur 12 / 15 / 18px with the slider's saturation, contrast and brightness", () => {
    const base = tokensOf(blockOf('html[data-look="quiet"]'));
    const optics = "saturate(var(--sat)) contrast(var(--con)) brightness(var(--bri))";
    assert.equal(base["--gl-blur-s"], `blur(12px) ${optics}`);
    assert.equal(base["--gl-blur-l"], `blur(15px) ${optics}`);
    assert.equal(base["--gl-blur-panel"], `blur(18px) ${optics}`);
    assert.match(base["--gl-bg"], /rgb\(var\(--tint\) \/ var\(--a1\)\)$/);
    assert.match(base["--gl-bg-bar"], /rgb\(var\(--tint\) \/ var\(--a2\)\)$/);
    assert.match(base["--gl-bg-panel"], /rgb\(var\(--tint\) \/ var\(--a3\)\)$/);
    assert.match(base["--panel-bg"], /var\(--a3\)\)$/);
    assert.match(base["--sheet-bg"], /var\(--a3\)\)$/);
    for (const token of ["--gl-bg", "--gl-bg-bar", "--gl-bg-panel", "--panel-bg", "--sheet-bg"]) assert.match(base[token], /^var\(--gl-sheen\), /, `${token} has the top highlight band`);
    assert.match(base["--gl-rim"], /^linear-gradient\(145deg, var\(--rim-hi\) 0%, var\(--rim-mid\) 18%, var\(--rim-lo\) 42%, var\(--rim-lo\) 62%, var\(--rim-mid\) 88%, var\(--rim-hi\) 100%\)$/);
    // 深色：玻璃上的字带微影；顶栏保留轻熏黑底
    const dark = tokensOf(blockOf('html[data-look="quiet"][data-mode="dark"]'));
    assert.equal(dark["--gl-text-shadow"], "0 1px 2px rgb(0 0 0 / .45)");
    assert.equal(dark["--masthead-glass"], "rgb(var(--tint) / min(.9, calc(var(--a2) + .2)))");
});

test("white artwork smokes only its own glass badges, only in dark mode", () => {
    const rules = quiet.match(/^html.*\.is-bright.*$/gm);
    assert.ok(rules.length >= 2);
    for (const rule of rules) assert.match(rule, /^html\[data-look="quiet"\]\[data-mode="dark"\] \.piece\.is-bright/, rule);
    assert.match(quiet, /\.piece\.is-bright :is\(\.mark, \.piece-edit\) \{ background: rgb\(var\(--tint\) \/ min\(\.92, calc\(var\(--a1\) \+ \.42\)\)\); \}/);
});

test("the masthead glass sits on its own layer, fades in with the scroll and has no hard line", () => {
    assert.match(quiet, /\.masthead::before \{[^}]*inset: 0 0 -28px;[^}]*backdrop-filter: var\(--gl-blur-l\);[^}]*mask-image: linear-gradient\(#000 calc\(100% - 28px\), transparent\);/);
    assert.match(quiet, /\.masthead::before \{ animation: ia-mast-glass linear both; animation-timeline: scroll\(root\);/);
    assert.match(quiet, /\.masthead\.is-scrolled \{ isolation: isolate; background: transparent; -webkit-backdrop-filter: none; backdrop-filter: none; box-shadow: none;/);
    for (const file of ["gallery.css", "c.css", "fx.css"]) assert.doesNotMatch(readFileSync(path.join(dir, file), "utf8"), /\.masthead\.is-scrolled \{ box-shadow/, file);
});

test("no rule animates blur on a backdrop-filtered element, and cards never mix 3D with glass", () => {
    for (const file of ["theme-quiet.css", "gallery.css", "c.css", "app.css", "fx.css", "motion.css"]) {
        const css = readFileSync(path.join(dir, file), "utf8");
        assert.doesNotMatch(css, /preserve-3d|translateZ\(/, file);
        const blurring = new Set([...css.matchAll(/@keyframes ([\w-]+) \{([^{}]|\{[^}]*\})*?blur\(/g)].map((m) => m[1]));
        for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            if (!/backdrop-filter:\s*(?!none)/.test(body)) continue;
            assert.doesNotMatch(body, /transition:[^;]*\bfilter\b/, `${file}: ${selector.trim()} transitions a filter`);
            const names = [...body.matchAll(/animation(?:-name)?:\s*([\w-]+)/g)].map((m) => m[1]);
            for (const name of names) assert.ok(!blurring.has(name), `${file}: ${selector.trim()} animates blur (${name})`);
        }
    }
});

test("the theme script runs in <head> before anything paints, on every page that uses it", () => {
    const pages = ["c/index.html", "c/settings.html", "c/trash.html", "c/x.html", "m/index.html", "m/item.html", "m/x.html"];
    for (const page of pages) {
        const html = readFileSync(path.resolve(dir, "..", page), "utf8");
        const head = html.slice(0, html.indexOf("</head>"));
        assert.match(head, /<script src="(\/c\/)?theme-mode\.js"><\/script>/, page);
    }
});
