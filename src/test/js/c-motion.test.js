const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");

/* 动效曲线的渐进降级：确保所有弹簧曲线都有 cubic-bezier 兜底，且 linear() 仅放在 @supports 内 */
const staticDir = path.resolve(__dirname, "../../main/resources/static");
const read = (...parts) => readFileSync(path.join(staticDir, ...parts), "utf8");
const motion = read("c", "motion.css");
const CURVES = ["--fx-snappy", "--fx-bouncy", "--fx-jelly", "--fx-settle", "--fx-gentle"];

test("every spring curve has a cubic-bezier fallback, and linear() only inside @supports", () => {
    const supportsAt = motion.indexOf("@supports (transition-timing-function: linear(0, 1))");
    assert.notEqual(supportsAt, -1);
    const fallback = motion.slice(0, supportsAt);
    const upgraded = motion.slice(supportsAt);
    for (const name of CURVES) {
        assert.match(fallback, new RegExp(`${name}: cubic-bezier\\([^)]*\\);`), `${name} fallback`);
        assert.match(upgraded, new RegExp(`${name}: linear\\(`), `${name} spring`);
    }
    assert.doesNotMatch(fallback, /:\s*linear\(/, "an unsupported linear() would void the whole transition");
});

/* ---------------- 第二批：桌面视觉与动效的约定 ---------------- */

const cDir = (name) => read("c", name);
const theme = cDir("theme-quiet.css");
const sheets = ["gallery.css", "fx.css", "c.css", "app.css", "theme-quiet.css", "motion.css"];

test("popovers come in three tiers, all scaling evenly so text is never stretched", () => {
    assert.match(motion, /:is\(\.pk, \.sv-menu\) \{ transition: opacity \.12s ease-out, scale \.18s var\(--fx-snappy\); \}/);
    assert.match(motion, /\.suggest \{ transition: opacity \.12s ease-out; \}/, "suggestions follow typing, so they only fade");
    assert.match(motion, /html\.fx-on:not\(\.fx-pointing\) :is\(\.pk, \.sv-menu\) \{ transition: opacity \.12s ease-out; \}/, "keyboard opening only fades");
    assert.match(motion, /\.sheet \{ transition: opacity \.16s ease-out, scale \.28s var\(--fx-settle\); \}/);
    assert.match(motion, /\.toast \{ transition: transform \.45s var\(--fx-bouncy\), scale \.45s var\(--fx-bouncy\)/);
    assert.doesNotMatch(motion, /scale: \.\d+ \.\d+/, "no uneven start scale is left");
    assert.doesNotMatch(motion, /var\(--fx-jelly\)\)?;?\s*\}/, "the jelly curve is no longer used by popovers");
});

test("hovering a button thickens its surface instead of lighting up a grey frame, and ink buttons keep full-strength text", () => {
    for (const token of ["--btn-lift", "--btn-hover-lift"]) assert.equal(theme.split(`${token}:`).length - 1, 2, `${token} in light and dark`);
    // 面的颜色随配色走：八套（经典 3 + 天色 5）× 浅 / 深各一份
    for (const token of ["--btn-hover-bg", "--btn-hover-edge", "--btn-press-bg"]) assert.equal(theme.split(`${token}:`).length - 1, 16, `${token} in every palette`);
    assert.match(theme, /\.btn:hover:not\(:disabled\) \{ border-color: var\(--btn-hover-edge\); background: var\(--btn-hover-bg\); box-shadow: var\(--btn-hover-lift\); \}/);
    assert.doesNotMatch(theme, /\.btn-ink:hover:not\(:disabled\) \{[^}]*opacity/);
    assert.doesNotMatch(theme, /\.btn:hover:not\(:disabled\) \{ border-color: var\(--hover-edge\); \}/);
});

test("shadows are neutral: no warm brown leftovers, and four shadow steps in both modes", () => {
    for (const sheet of sheets) {
        assert.doesNotMatch(cDir(sheet), /rgba\((?:36, 33, 29|60, 50, 40|40, 32, 24),/, sheet);
    }
    assert.equal(theme.split("--sh-1:").length - 1, 2, "--sh-1 in light and dark");
    // 其余三档就是水晶玻璃的三档投影，深浅色各有一份
    for (const [step, drop] of [["--sh-2", "--drop-s"], ["--sh-3", "--drop"], ["--sh-4", "--drop-l"]]) {
        assert.match(theme, new RegExp(`${step}: var\\(${drop}\\);`), step);
        assert.equal(theme.split(`${drop}:`).length - 1, 2, `${drop} in light and dark`);
    }
});

test("selection dots look the same on the X and trash pages, and the trash draws its check in the stylesheet", () => {
    const app = cDir("app.css");
    assert.match(app, /:is\(\.x-check, \.trash-check\) \{[^}]*width: 26px;[^}]*height: 26px;/);
    assert.match(app, /:is\(\.x-card\.is-selected \.x-check, \.trash-card\.is-selected \.trash-check\) \{[^}]*background-color: var\(--accent\);/);
    assert.doesNotMatch(cDir("c-trash.js"), /'✓'/);
});

test("inner scroll areas get thin scrollbars; numbers are tabular only where they count", () => {
    assert.match(theme, /:is\(\.sv-info, \.ed-body, \.pk-list[^)]*\) \{ scrollbar-width: thin; scrollbar-color: var\(--scroll-thumb\) transparent; \}/);
    assert.doesNotMatch(theme, /html\[data-look="quiet"\] body \{[^}]*tabular-nums/);
    assert.match(theme, /:is\(\.bb-count, \.result-count,[^{]*\) \{ font-family: var\(--num\); font-variant-numeric: tabular-nums lining-nums; \}/);
});

test("every page marks its current nav item with the one pill that glides across pages", () => {
    for (const page of ["index.html", "x.html", "trash.html", "settings.html"]) {
        const html = cDir(page);
        assert.equal(html.split('class="nav-pill"').length - 1, 1, page);
        assert.match(html, /aria-current="page"><span class="nav-pill" aria-hidden="true"><\/span>/, page);
    }
});

test("batch bars rise on every page, and the trash page's states all have styles", () => {
    assert.match(motion, /html:not\(\.fx-bar\) \.batchbar \{ transition:/);
    const styles = cDir("app.css") + cDir("c.css");
    for (const cls of ["app-head-title", "app-head-count", "state-empty", "state-loading"]) assert.match(styles, new RegExp(`\\.${cls}\\b[^{]*\\{`), cls);
    assert.match(cDir("trash.html"), /class="skeleton-grid trash-skeleton"/);
    assert.match(cDir("x.html"), /class="skeleton-grid x-skeleton"/);
    assert.match(cDir("trash.html"), /class="btn btn-danger-quiet" id="trash-empty-btn"/, "the rarely used empty-all is a quiet red button");
});

/* ---------------- V2 招牌交互：各页都接到同一套小件上（theme-mode.js 的 CMotion） ---------------- */

test("counters roll: results, the batch count, nav badges and card page numbers all go through CMotion.roll", () => {
    assert.match(cDir("c-filters.js"), /window\.CMotion\.roll\(count, text\)/);
    assert.match(cDir("c-gallery.js"), /window\.CMotion\.roll\(\$\('bb-count'\)/);
    assert.match(cDir("shell.js"), /window\.CMotion\.roll\(badge, total > 0 \? String\(total\) : ''\)/);
    assert.equal(cDir("fx.js").match(/window\.CMotion\.roll\(\w+(\.mark)?, [^;]*\{ flat: true \}\)/g).length, 2, "both page-number writes are flat rolls");
    assert.doesNotMatch(cDir("fx.js"), /\$\('bb-count'\)\.animate/, "the old whole-count bounce is gone");
    assert.match(motion, /\.roll \.dg \{[^}]*perspective: 220px;[^}]*mask-image: linear-gradient\(transparent, #000 26%, #000 74%, transparent\);/);
    assert.match(motion, /\.roll-flat \.dg \{ perspective: none; \}/);
});

test("every desktop toast can be swiped away, and the saved check is a drawn SVG stroke, not a character", () => {
    for (const file of ["c-gallery.js", "c-settings.js", "c-trash.js", "c-x.js"]) assert.match(cDir(file), /window\.CMotion\.toast\(/, file);
    assert.match(motion, /\.toast \{ cursor: grab; touch-action: none; \}/);
    assert.match(motion, /\.okc\.on circle \{ stroke-dashoffset: 0; transition: stroke-dashoffset/);
    assert.match(motion, /\.okc\.on path \{ stroke-dashoffset: 0; transition: stroke-dashoffset [^;]* \.3s; \}/, "the tick follows the circle");
    assert.doesNotMatch(cDir("app.css"), /content: "✓/);
    assert.match(cDir("c-editor.js"), /await window\.CMotion\.saved\(saveButton\)/);
});

test("hold-to-confirm fills from left to right under the label, driven by --hold, and is only on the final trash button", () => {
    assert.match(motion, /\.hold::before \{[^}]*clip-path: inset\(0 calc\(\(1 - var\(--hold, 0\)\) \* 100%\) 0 0\);/);
    assert.match(cDir("c-trash.js"), /window\.CMotion\.hold\(\$\('trash-confirm-ok'\), executePurgeConfirm\)/);
    assert.doesNotMatch(cDir("c-trash.js"), /addEventListener\('click', \(e\) => \{ if \(!e\.detail\) executePurgeConfirm\(\); \}\)/);
});
