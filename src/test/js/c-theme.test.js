const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = readFileSync(path.resolve(__dirname, "../../main/resources/static/c/theme-mode.js"), "utf8");

function theme({ transitions = false, reduced = false, saved = null, glass = null } = {}) {
    const style = {};
    const classes = new Set();
    const root = { dataset: {}, classes, classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) }, style: { setProperty: (name, value) => { style[name] = value; } } };
    const pending = [];
    const finishes = [];
    const calls = [];
    const stored = {};
    const document = { documentElement: root };
    if (transitions) document.startViewTransition = (change) => {
        pending.push(change);
        let finish;
        const finished = new Promise((resolve) => { finish = resolve; });
        finishes.push(finish);
        return { finished };
    };
    const window = { iaDesktop: (action, value) => calls.push([action, value]), innerWidth: 1200, innerHeight: 800 };
    vm.runInNewContext(source, {
        window, document,
        matchMedia: (query) => ({ matches: query.includes("reduced-motion") ? reduced : false }),
        localStorage: { getItem: (key) => (key === "ia-c-glass" ? glass : saved), setItem: (key, value) => { stored[key] = value; } }
    });
    return { root, style, pending, finishes, calls, stored, CTheme: window.CTheme };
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

test("glass transparency: the middle is the original look, the ends stay readable, and it applies before the first paint", () => {
    const { style, CTheme } = theme({ glass: "75" });
    const { glassScale, glassLevel } = CTheme._internal;
    assert.equal(glassScale(50), 1);
    assert.equal(glassScale(0), 1.4);
    assert.equal(glassScale(100), 0.5);
    assert.ok(glassScale(20) > glassScale(30) && glassScale(70) > glassScale(80), "more transparent all the way");
    assert.equal(style["--glass-k"], "0.75");
    assert.equal(CTheme.glass(), 75);
    for (const [given, level] of [[null, 50], ["", 50], ["abc", 50], ["-5", 0], ["130", 100], ["33.6", 34]]) {
        assert.equal(glassLevel(given), level, String(given));
    }
});

test("dragging the glass slider only repaints; letting go saves", () => {
    const { style, stored, CTheme } = theme();
    assert.equal(style["--glass-k"], "1", "nothing saved means the original look");
    CTheme.setGlass("90", false);
    assert.equal(style["--glass-k"], "0.6");
    assert.equal(stored["ia-c-glass"], undefined);
    CTheme.setGlass("90");
    assert.equal(stored["ia-c-glass"], "90");
});

/* ---------- 看图器的纱与文字面板（R4.2） ---------- */

test("one slider drives the viewer's blur and veil: solid at 0, heavy by default, light at the transparent end", () => {
    const { CTheme } = theme();
    const { veilOf } = CTheme._internal;
    assert.deepEqual({ ...veilOf(0) }, { blur: 48, alpha: 1 });
    assert.deepEqual({ ...veilOf(50) }, { blur: 48, alpha: 0.7 });
    assert.deepEqual({ ...veilOf(100) }, { blur: 8, alpha: 0.28 });
    for (let level = 1; level <= 100; level++) {
        assert.ok(veilOf(level).alpha < veilOf(level - 1).alpha, `veil thins at ${level}`);
        assert.ok(veilOf(level).blur <= veilOf(level - 1).blur, `blur never grows at ${level}`);
    }
});

test("text panels keep small text and links at 4.5 or more over the worst blurred, veiled background, at every slider position", () => {
    const { CTheme } = theme();
    const { glassLevels, veilOf, contrast, PANELS } = CTheme._internal;
    const mix = (top, a, back) => top.map((c, i) => c * a + back[i] * (1 - a));
    for (const mode of ["light", "dark"]) {
        const c = PANELS[mode];
        for (let level = 0; level <= 100; level++) {
            const g = glassLevels(level, mode);
            const veiled = mix(c.veil, veilOf(level).alpha, c.wall);
            const backs = {
                panel: veiled,
                sheetV: mix(c.scrim.slice(0, 3), c.scrim[3], mix(c.wall, c.amb, veiled)),
                sheet: mix(c.scrim.slice(0, 3), c.scrim[3], c.wall)
            };
            for (const [name, back] of Object.entries(backs)) {
                const bg = mix(c.panel, g[name], back);
                for (const text of c.texts) {
                    const ratio = contrast(text, bg);
                    assert.ok(ratio >= 4.5, `${mode} ${name} at ${level}: ${ratio.toFixed(2)}`);
                }
            }
        }
    }
    // 默认档的信息栏、编辑面板比 R4.2 之前（.84 / .72、.78 / .82）明显更透
    assert.ok(glassLevels(50, "light").panel < 0.78 && glassLevels(50, "dark").panel < 0.72);
});

test("the colours behind the contrast math are the ones the stylesheets paint", () => {
    const { PANELS } = theme().CTheme._internal;
    const dir = path.resolve(__dirname, "../../main/resources/static/c");
    const quiet = readFileSync(path.join(dir, "theme-quiet.css"), "utf8");
    const hex = (rgb) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
    const blockOf = (css, selector) => { const i = css.indexOf(selector + " {"); return css.slice(i, css.indexOf("}", i)); };
    const light = blockOf(quiet, 'html[data-look="quiet"]'), dark = blockOf(quiet, 'html[data-look="quiet"][data-mode="dark"]');
    assert.match(light, new RegExp(`--sheet-muted: ${hex(PANELS.light.texts[0])};`));
    assert.match(dark, new RegExp(`--sheet-muted: ${hex(PANELS.dark.texts[0])};`));
    assert.match(light, /--scrim: rgba\(0, 0, 0, \.3\);/);
    assert.match(dark, /--scrim: rgba\(0, 0, 0, \.42\);/);
    for (const [css, mode] of [[light, "light"], [dark, "dark"]]) {
        const c = PANELS[mode];
        assert.ok(css.includes(`--panel-rgb: ${c.panel.join(" ")};`), `panel colour in ${mode}`);
        assert.ok(css.includes(`--veil-rgb: ${c.veil.join(" ")};`), `veil colour in ${mode}`);
        assert.ok(css.includes(`--sheet-accent: ${hex(c.texts[1])};`), `link colour in ${mode}`);
        assert.ok(css.includes("--panel-bg: rgb(var(--panel-rgb) / var(--glass-panel-a"), `info and editor follow the slider in ${mode}`);
        assert.ok(css.includes("--sheet-bg: rgb(var(--panel-rgb) / var(--glass-sheet-a"), `dialogs follow the slider in ${mode}`);
    }
    assert.match(quiet, /:is\(\.viewer, \.ctx-menu\) \{\n    --v-bg: #efefed;\n    --amb: 24%;/);
    assert.match(quiet, /\[data-mode="dark"\] :is\(\.viewer, \.ctx-menu\) \{\n    --v-bg: #0c0c0c;\n    --amb: 38%;/);
    assert.ok(quiet.includes(":has(#viewer:not([hidden])) { --sheet-bg: rgb(var(--panel-rgb) / var(--glass-sheet-va"), "dialogs over the viewer use their own floor");
});

test("the glass levels follow the slider and the light / dark switch", () => {
    const { style, CTheme } = theme();
    assert.equal(style["--veil-blur"], "48px");
    assert.equal(style["--veil-a"], "0.7");
    const lightPanel = style["--glass-panel-a"];
    CTheme.set("dark");
    assert.notEqual(style["--glass-panel-a"], lightPanel, "dark glass has its own floor");
    CTheme.setGlass("100", false);
    assert.equal(style["--veil-blur"], "8px");
    assert.equal(style["--veil-a"], "0.28");
});

/*
 * 浮动玻璃控件（V1）：图上胶囊、操作条、浮层 / 提示条、顶栏、看图器工具条和菜单直接压在作品上，没有纱垫底。
 * 逐档核对：最坏背景（浅色整片黑、深色整片白）上，正文 ≥ 4.6，次要字和链接 ≥ 3。CSS 的基础值和变量名从样式表里读。
 */
test("floating glass controls keep text readable over the worst artwork, at every slider position", () => {
    const { CTheme, style } = theme();
    const { CONTROLS, CONTROL_RULES, CONTROL_VARS, controlFloors, glassScale, contrast } = CTheme._internal;
    const quiet = readFileSync(path.resolve(__dirname, "../../main/resources/static/c/theme-quiet.css"), "utf8");
    const blockOf = (selector) => { const i = quiet.indexOf(selector + " {"); assert.notEqual(i, -1, selector); return quiet.slice(i, quiet.indexOf("}", i)); };
    const blocks = {
        light: { page: blockOf('html[data-look="quiet"]'), viewer: blockOf('html[data-look="quiet"] :is(.viewer, .ctx-menu)') },
        dark: { page: blockOf('html[data-look="quiet"][data-mode="dark"]'), viewer: blockOf('html[data-look="quiet"][data-mode="dark"] :is(.viewer, .ctx-menu)') }
    };
    const TOKENS = [["--gl-bg", "s", "page"], ["--gl-bg-hover", "sh", "page"], ["--gl-bg-bar", "bar", "page"], ["--gl-bg-panel", "panel", "page"],
        ["--masthead-glass", "mast", "page"], ["--gd-bg", "gd", "viewer"], ["--gd-bg-panel", "gdp", "viewer"]];
    const mix = (top, a, back) => top.map((c, i) => c * a + back[i] * (1 - a));
    for (const mode of ["light", "dark"]) {
        const c = CONTROLS[mode];
        const floors = controlFloors(mode);
        for (const [token, layer, where] of TOKENS) {
            const m = blocks[mode][where].match(new RegExp(`${token}: rgba\\((\\d+), (\\d+), (\\d+), max\\(var\\((--[a-z-]+), 0\\), min\\(1, calc\\(([\\d.]+) \\* var\\(--glass-k, 1\\)\\)\\)\\)\\);`));
            assert.ok(m, `${token} in ${mode} is written as max(floor, base × slider)`);
            assert.equal(m[4], CONTROL_VARS[layer], `${token} uses the ${layer} floor`);
            const rgb = m.slice(1, 4).map(Number);
            const base = Number(m[5]);
            for (let level = 0; level <= 100; level++) {
                const alpha = Math.max(floors[layer], Math.min(1, base * glassScale(level)));
                const bg = mix(rgb, alpha, c.wall);
                for (const [text, min] of CONTROL_RULES) {
                    const ratio = contrast(c[text], bg);
                    assert.ok(ratio >= min, `${mode} ${token} ${text} at ${level}: ${ratio.toFixed(2)}`);
                }
            }
            // 浅色默认档（50）本来就够，下限不改变它的样子
            if (mode === "light") assert.ok(floors[layer] <= base, `light ${token} looks the same at the default position`);
        }
    }
    for (const variable of Object.values(CONTROL_VARS)) assert.ok(variable in style, `${variable} is set before the first paint`);
});

test("the text colours behind the control floors are the ones the stylesheet paints", () => {
    const { CONTROLS } = theme().CTheme._internal;
    const quiet = readFileSync(path.resolve(__dirname, "../../main/resources/static/c/theme-quiet.css"), "utf8");
    const hex = (rgb) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
    const blockOf = (selector) => { const i = quiet.indexOf(selector + " {"); return quiet.slice(i, quiet.indexOf("}", i)); };
    for (const [mode, selector] of [["light", 'html[data-look="quiet"]'], ["dark", 'html[data-look="quiet"][data-mode="dark"]']]) {
        const css = blockOf(selector);
        assert.ok(css.includes(`--ink: ${hex(CONTROLS[mode].ink)};`), `ink in ${mode}`);
        assert.ok(css.includes(`--ink-2: ${hex(CONTROLS[mode].quiet)};`), `ink-2 in ${mode}`);
        assert.ok(css.includes(`--sheet-accent: ${hex(CONTROLS[mode].accent)};`), `link in ${mode}`);
    }
    // 浮动玻璃里的次要字和链接确实换成了核对过的那两种颜色
    assert.match(quiet, /:is\(\.masthead, \.batchbar, \.toast, \.pk, \.suggest, \.sv-menu, \.sv-top\) \{ --muted: var\(--ink-2\); --accent-text: var\(--sheet-accent\); \}/);
});
