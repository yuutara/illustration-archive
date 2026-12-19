'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const physics = require('./helpers/glass-physics.js');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => readFileSync(path.resolve(__dirname, '../../main/resources/static/c', file), 'utf8');
const quiet = read('theme-quiet.css');
const styles = ['theme-quiet.css', 'app.css', 'c.css', 'gallery.css', 'fx.css', '../m/app.css']
    .map(read).join('\n').replace(/\/\*[^]*?\*\//g, '');
const window = {};
vm.runInNewContext(read('theme-mode.js'), {
    window, document: { documentElement: { dataset: {}, style: { setProperty() {} } } },
    matchMedia: () => ({ matches: false })
});
const { PALETTES, _internal: { glassModel, GRAIN } } = window.CTheme;
const rgb = s => (s.startsWith('#') ? s.slice(1).match(/../g).map(v => parseInt(v, 16)) : s.split(' ').map(Number)).map(v => v / 255);
function tokens(id, mode) {
    const selector = 'html[data-look="quiet"]' + (id === 'neutral' ? '' : '[data-palette="' + id + '"]')
        + (mode === 'dark' ? '[data-mode="dark"]' : '');
    const body = quiet.split(selector + ' {')[1].split('}')[0];
    return Object.fromEntries([...body.matchAll(/--([\w-]+): ([^;]+);/g)].map(([, k, v]) => [k, v]));
}
function recipe(id, mode) {
    const own = tokens(id, mode);
    const css = { ...tokens('neutral', mode), ...own };
    // 只取本配色的背景节点，不能从共用的中性玻璃配方继承。
    const swatch = 'html[data-look="quiet"]' + (mode === 'dark' ? '[data-mode="dark"]' : '') + ' [data-swatch="' + id + '"]';
    const fog = quiet.split(swatch + ' {')[1]?.split('}')[0];
    const nodes = fog ? [...fog.matchAll(/--mesh-[1-4]: (#[\da-f]{6});/g)].map(m => m[1])
        : [1, 2, 3, 4].map(i => own['sky-' + i]);
    const [sat, con, bri] = css.optics.match(/[.\d]+/g).map(Number);
    const tint = rgb(css.tint);
    const roles = ['ink', 'ink-2', 'glass-accent', 'muted', 'accent-text', 'danger'];
    return {
        id: id + ' ' + mode,
        text: Object.fromEntries(roles.map(k => [k, rgb(css[k])])),
        grounds: [rgb(css.paper), tint, ...nodes.map(rgb)],
        glass(tier, level, { solid = false } = {}) {
            return { ...glassModel(level, mode, id, solid)[tier], optics: { sat, con, bri }, tint,
                grain: solid ? 0 : GRAIN[mode], sheen: solid ? 0 : Number(css.sheen) };
        }
    };
}
const panelRoles = ['ink', 'ink-2', 'glass-accent'];
const R = {
    name: 'LG1',
    palettes: PALETTES.flatMap(id => ['light', 'dark'].map(mode => recipe(id, mode))),
    tiers: { chrome: ['ink'], popover: panelRoles, panel: panelRoles },
    order: ['chrome', 'popover', 'panel'],
    groundRoles: ['ink', 'ink-2', 'muted', 'accent-text', 'danger']
};

const TARGET = 4.6;
const LEVELS = Array.from({ length: 101 }, (_, i) => i); // 滑块 0–100，每一格都算
const fmt = (n) => n.toFixed(2);

/** 把失败汇总成一条可读的消息：总数 + 最差的前几条 */
function report(failures, limit = 8) {
    failures.sort((x, y) => x.ratio - y.ratio);
    const lines = failures.slice(0, limit).map((f) => `  ${f.where}：${fmt(f.ratio)}${f.at ? `（最坏作品 ${physics.rgbText(f.at)}）` : ''}`);
    return `${R.name}\n${failures.length} 处低于 ${TARGET}，最差的 ${Math.min(limit, failures.length)} 处：\n${lines.join('\n')}`;
}

test('every glass tier keeps its allowed text at 4.6:1 or better over the worst artwork, at every slider step', t => {
    let worst = Infinity, count = 0, where;
    const failures = [];
    for (const p of R.palettes) {
        for (const [tier, roles] of Object.entries(R.tiers)) {
            for (const level of LEVELS) {
                const glass = p.glass(tier, level);
                for (const role of roles) {
                    const { min, at } = physics.worstContrast(p.text[role], glass);
                    count++;
                    if (min < worst) { worst = min; where = [p.id, tier, role, level].join(' / '); }
                    if (min < TARGET) failures.push({ where: `${p.id} · ${tier} · 滑块 ${level} · ${role}`, ratio: min, at });
                }
            }
        }
    }
    assert.equal(physics.GRID.length, 125);
    assert.equal(count, 11312);
    t.diagnostic('minimum ' + worst.toFixed(6) + ' at ' + where);
    assert.equal(failures.length, 0, failures.length ? report(failures) : '');
});

test('the slider changes the glass at every step, in one direction only, with thinner tiers never more solid than thicker ones', () => {
    for (const p of R.palettes) {
        for (const tier of R.order) {
            for (const level of LEVELS.slice(1)) {
                const before = p.glass(tier, level - 1).a, now = p.glass(tier, level).a;
                assert.ok(now < before, `${p.id} · ${tier}：滑块 ${level - 1}→${level} 时 α ${before}→${now}，应当每格都变薄`);
            }
        }
        for (const level of LEVELS) {
            const a = R.order.map((tier) => p.glass(tier, level).a);
            for (let i = 1; i < a.length; i++) assert.ok(a[i - 1] <= a[i], `${p.id} · 滑块 ${level}：${R.order[i - 1]} ${a[i - 1]} 比 ${R.order[i]} ${a[i]} 还实`);
        }
    }
});

test('the most transparent end sits right on the legibility floor, not above it', t => {
    let margin = 0;
    // 护栏只该补到“刚好看得清”。比裁判算出的下限再厚 .01 以上，就是白白牺牲了通透
    for (const p of R.palettes) {
        for (const [tier, roles] of Object.entries(R.tiers)) {
            const glass = p.glass(tier, 100);
            const floor = Math.max(...roles.map((role) => physics.floorAlpha(p.text[role], glass, TARGET)));
            margin = Math.max(margin, glass.a - floor);
            assert.ok(glass.a <= floor + 0.01, `${p.id} · ${tier}：最透一端 α ${fmt(glass.a)}，下限只需 ${fmt(floor)}`);
        }
    }
    t.diagnostic('maximum excess alpha ' + margin.toFixed(6));
});

test('reduced transparency turns every tier into a solid surface that still reads at 4.6:1', () => {
    for (const p of R.palettes) {
        for (const [tier, roles] of Object.entries(R.tiers)) {
            for (const level of LEVELS) {
                const glass = p.glass(tier, level, { solid: true });
                assert.equal(glass.a, 1, `${p.id} · ${tier} · 滑块 ${level}：实色时 α 应为 1，实际 ${glass.a}`);
                assert.equal(glass.blur, 0, `${p.id} · ${tier}：实色时不该再有模糊`);
                for (const role of roles) {
                    const ratio = physics.contrast(p.text[role], glass.tint);
                    assert.ok(ratio >= TARGET, `${p.id} · ${tier} · ${role} 在实色上 ${fmt(ratio)}`);
                }
            }
        }
    }
});

test('badges and check marks on artwork stay readable without any blur', () => {
    const [, colour, channels, alpha] = quiet.match(/:is\(\.mark, \.piece-edit,[^{]+\{\s*color: (#[a-f0-9]+);\s*background: rgb\(([0-9 ]+) \/ ([.0-9]+)\)/);
    const text = rgb(colour === '#fff' ? '#ffffff' : colour), fill = rgb(channels), a = Number(alpha);
    const { min, at } = physics.worstOnArtwork(text, fill, a);
    assert.ok(min >= TARGET, `角标白字最坏 ${fmt(min)}（作品 ${physics.rgbText(at)}）`);
});

test('every canvas text role reads at 4.6:1 on paper, cards, mesh nodes and sky stops', () => {
    const failures = [];
    for (const p of R.palettes) {
        assert.equal(p.grounds.length, 6, p.id);
        for (const ground of p.grounds) {
            for (const role of R.groundRoles) {
                const ratio = physics.contrast(p.text[role], ground);
                if (ratio < TARGET) failures.push({ where: `${p.id} · ${role} 在 ${physics.rgbText(ground)} 上`, ratio });
            }
        }
    }
    assert.equal(failures.length, 0, failures.length ? report(failures) : '');
});

test('the referee agrees with the real render it was checked against, and errs on the safe side', () => {
    // 2026-12-19 主原型实拍：深色 · 月白 · 滑块 100 · 浮层菜单压在白底线稿上，截图 5×5 均值（PROGRESS.md）
    // 裁判必须不高于实测（偏保守），差距也不能大到让护栏白白变厚
    const col = { ink2: [.804464, .820272, .845766], tint: [.103795, .118443, .144515] };
    const glass = { tint: col.tint, optics: { sat: 1.45, con: .64, bri: .62 }, grain: .045, sheen: .05 };
    for (const [a, measured] of [[0.525, 4.72], [0.38, 3.9]]) {
        const model = physics.contrast(col.ink2, physics.surface([1, 1, 1], { ...glass, a }, glass.sheen));
        assert.ok(model <= measured, `α ${a}：裁判 ${fmt(model)} 不应高于实测 ${measured}`);
        assert.ok(measured - model < 0.2, `α ${a}：裁判 ${fmt(model)} 比实测 ${measured} 保守太多`);
    }
});

test('danger menu hover overrides translucent hover with a readable opaque background in every palette', t => {
    assert.match(quiet, /\.sv-menu \.danger\s*\{\s*color: var\(--danger\);/);
    const rule = quiet.match(/html\[data-look="quiet"\]\.fx-popover \.sv-menu \.danger:hover\s*\{([^}]+)\}/);
    assert.ok(rule, 'danger hover must outrank the generic menu button hover');
    const [, token] = rule[1].match(/background-color:\s*var\(--([\w-]+)\);/);
    let minimum = Infinity;
    for (const id of PALETTES) for (const mode of ['light', 'dark']) {
        const css = { ...tokens('neutral', mode), ...tokens(id, mode) };
        assert.match(css[token], /^#[\da-f]{6}$/i, id + ' ' + mode + ' opaque hover');
        const ratio = physics.contrast(rgb(css.danger), rgb(css[token]));
        assert.ok(ratio >= TARGET, id + ' ' + mode + ' danger hover ' + ratio);
        minimum = Math.min(minimum, ratio);
    }
    t.diagnostic('minimum danger hover contrast ' + minimum.toFixed(6));
});

test('chrome maps all secondary roles to ink, menus and panels restore their protected roles', () => {
    assert.doesNotMatch(styles, /--sheet-(?:muted|accent)/);
    const chrome = quiet.match(/:is\(\.masthead, \.batchbar,[^{]+\{([^}]+)\}/)[1];
    const panels = quiet.match(/:is\(\.pk, \.suggest, \.sv-menu, \.sheet,[^{]+\{([^}]+)\}/)[1];
    for (const key of ['ink-2', 'muted', 'faint', 'accent-text']) assert.ok(chrome.includes('--' + key + ': var(--ink);'));
    for (const key of ['muted', 'faint']) assert.ok(panels.includes('--' + key + ': var(--ink-2);'));
    assert.match(panels, /--accent-text: var\(--glass-accent\)/);
    for (const [, selector, body] of styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (/\.(?:batchbar|toast|sv-notice|sv-top-right|masthead|mast-nav|sheet|sv-info|sv-editor|sv-menu|pk|suggest|mx-sheet|mx-bar|mx-toast|m-top)(?![\w-])/.test(selector)) {
            assert.doesNotMatch(body, /(?:^|[;{])\s*color:\s*var\(--(?:muted|faint)\b/, selector);
        }
    }
    assert.doesNotMatch(chrome + panels, /color: var\(--(?:muted|faint)\)/);
});

test('artwork badges never filter their backdrop and glass controls have no nested filter', () => {
    const badge = /\.(?:mark|piece-edit|piece-check|trash-badge|trash-check|x-check|x-stage-count|x-open|m-badge|mx-check)\b/;
    for (const [, selectors, body] of styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/backdrop-filter:\s*(?:var|blur|url)\(/.test(body)) continue;
        assert.doesNotMatch(selectors, badge);
        assert.doesNotMatch(selectors, /\.(?:sheet|sv-info|sv-editor|pk|suggest|sv-menu|mx-sheet|batchbar)\s+[.#[a-z]/);
        assert.doesNotMatch(selectors, /\.sv-top-right\s*$/);
    }
    assert.doesNotMatch(read('fx.css'), /backdrop-filter:/);
});

test('only toolbar capsules receive a lens and the core restores the guarded opacity', () => {
    const shell = read('shell.js');
    assert.match(shell, /const capsules = doc.querySelectorAll\('\.mast-nav, \.mast-actions, \.omnibox, \.batchbar, \.sv-top-right, #sv-back, \.toast, \.sv-notice, \.glass-pill'\)/);
    assert.match(quiet, /backdrop-filter: blur\(1px\) var\(--lens\) var\(--optics\)/);
    assert.match(quiet, /--core-a: calc\(1 - \(1 - var\(--chrome-a\)\) \/ \(1 - var\(--edge-a\)\)\)/);
    for (const p of R.palettes) for (const level of LEVELS) {
        const { a } = p.glass('chrome', level);
        const edge = a * .1, core = 1 - (1 - a) / (1 - edge);
        assert.ok(Math.abs(edge + core * (1 - edge) - a) < 1e-12);
    }
});
