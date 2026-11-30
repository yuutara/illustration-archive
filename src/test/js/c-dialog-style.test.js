const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const dir = path.resolve(__dirname, "../../main/resources/static/c");
const read = (name) => readFileSync(path.join(dir, name), "utf8").replace(/\r\n/g, "\n");

const theme = read("theme-quiet.css");
const block = (selector) => {
    const start = theme.indexOf(selector + " {");
    assert.notEqual(start, -1, selector);
    return theme.slice(start, theme.indexOf("\n}", start));
};
const value = (css, token) => css.match(new RegExp(`^\\s*${token}: (.+);$`, "m"))[1];
// 配色块一行写好几个声明，所以不只认行首
const declared = (css) => new Set([...css.matchAll(/(--[a-z0-9-]+):/g)].map((match) => match[1]));

// 基础块（浅色）对深色同样生效；写死颜色的令牌深色必须自己再给一份，由墨色 / 点睛色推出来的令牌随配色自动变
test("every dialog token exists in both themes, so dark mode never falls back to nothing", () => {
    const lightBlock = block('html[data-look="quiet"]');
    const light = declared(lightBlock);
    const dark = declared(block('html[data-look="quiet"][data-mode="dark"]'));
    const tokens = ["--well", "--well-hover", "--well-edge", "--dash", "--scrim", "--sheet-bg", "--sheet-shadow", "--focus-ring", "--accent-wash", "--danger-wash"];
    for (const token of tokens) {
        assert.ok(light.has(token), `${token} in light`);
        if (!/var\(--/.test(value(lightBlock, token))) assert.ok(dark.has(token), `${token} is a fixed colour, so dark gives its own`);
    }
});

test("the stylesheets use no dialog token that the theme does not define", () => {
    const known = declared(theme);
    for (const sheet of ["gallery.css", "c.css", "app.css", "theme-quiet.css"]) {
        const used = [...read(sheet).matchAll(/var\((--(?:well|dash|scrim|sheet|focus|accent-wash|danger-wash)[a-z-]*)/g)].map((match) => match[1]);
        for (const token of used) assert.ok(known.has(token), `${token} in ${sheet}`);
    }
});

test("the drop area offers a real button and keeps the ids the importer depends on", () => {
    const page = read("index.html");
    const zone = page.slice(page.indexOf('id="dropzone"'), page.indexOf('id="import-bar"'));
    assert.match(zone, /<button class="btn" id="import-pick" type="button">/);
    assert.doesNotMatch(zone, /class="link"/);
});

test("a dialog is glass, and nothing around it stops the glass from reaching the page", () => {
    const sheet = theme.match(/html\[data-look="quiet"\] \.sheet \{[^}]*\}/)[0];
    assert.match(sheet, /background: var\(--sheet-bg\)/);
    assert.match(sheet, /backdrop-filter: var\(--gl-blur-panel\)/);
    assert.match(sheet, /border-radius: 18px/);
    const scrim = theme.match(/html\[data-look="quiet"\] \.sheet-backdrop \{[^}]*\}/)[0];
    assert.doesNotMatch(scrim, /backdrop-filter|filter:/, "a filter on the scrim would cut the sheet off from the page");
    assert.match(theme, /\.sheet-backdrop\[hidden\] \{ opacity: 1;/, "so would fading it with opacity");
    assert.match(theme, /prefers-reduced-transparency: reduce\) \{\n[^\n]*\.sheet[^\n]*background: var\(--card\)/);
});


// 信息栏、编辑面板、对话框是厚档水晶：底色跟着滑块的 --a3，悬浮 18px 圆角，小字和链接用面板专用的深一档颜色
test("text panels are thick crystal that follows the slider, floating with 18px corners", () => {
    assert.match(theme, /:is\(\.sheet, \.sv-editor, \.sv-info\) \{ --muted: var\(--sheet-muted\); --faint: var\(--sheet-muted\); --accent-text: var\(--sheet-accent\); \}/);
    for (const panel of ["sv-info", "sv-editor"]) {
        const rule = theme.match(new RegExp(`html\\[data-look="quiet"\\] \\.${panel} \\{[^}]*\\}`))[0];
        assert.match(rule, /top: 10px; right: 10px; bottom: 10px;/, panel);
        assert.match(rule, /border-radius: 18px/, panel);
        assert.match(rule, /background: var\(--panel-bg\)/, panel);
        assert.match(rule, /backdrop-filter: var\(--gl-blur-panel\)/, panel);
    }
    const css = block('html[data-look="quiet"]');
    assert.match(value(css, "--panel-bg"), /var\(--a3\)\)$/);
    assert.match(value(css, "--sheet-bg"), /var\(--a3\)\)$/);
});

test("the glass slider reaches all glass", () => {
    const css = block('html[data-look="quiet"]');
    for (const token of ["--gl-bg", "--gl-bg-hover", "--gl-bg-panel", "--gl-bg-bar", "--masthead-glass"]) {
        assert.match(value(css, token), /var\(--a[123]\)/, `${token} follows a slider tier`);
    }
    assert.match(value(block('html[data-look="quiet"][data-mode="dark"]'), "--masthead-glass"), /var\(--a2\)/);
    const viewer = block('html[data-look="quiet"] :is(.viewer, .ctx-menu)');
    assert.equal(value(viewer, "--gd-bg"), "var(--gl-bg-bar)");
    assert.equal(value(viewer, "--gd-bg-panel"), "var(--gl-bg-panel)");
    assert.equal(value(viewer, "--v-bg"), "rgb(var(--veil-rgb))", "the viewer follows the palette");
    // 看图器背后的纱：模糊和浓淡也由滑块给出；关掉透明效果时不画
    assert.match(theme, /background-color: rgb\(var\(--veil-rgb\) \/ calc\(var\(--veil-a, [\d.]+\) \* var\(--veil-o\)\)\)/);
    assert.match(theme, /backdrop-filter: blur\(calc\(var\(--veil-blur, \d+px\) \* var\(--veil-o\)\)\)/);
    assert.match(theme, /@media not \(prefers-reduced-transparency: reduce\) \{\n    html\[data-look="quiet"\] \.viewer \{ background-color: transparent;/);
});
