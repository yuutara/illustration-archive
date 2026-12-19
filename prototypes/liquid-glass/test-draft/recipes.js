/*
 * 被测对象：“配方”。测试只认下面这个形状，换配方不用改测试。
 *
 *   {
 *     name, order: [薄→厚的档名], tiers: { 档名: [这一档上允许出现的文字角色] },
 *     palettes: [{
 *       id, mode,
 *       text: { 角色: [r, g, b] },                 // sRGB 0–1
 *       grounds: [[r, g, b], ...],                  // 不上玻璃的底：画布、色雾节点（或次画布、卡片）
 *       glass(tier, level, { solid }) → { a, tint, optics: { sat, con, bri }, grain, sheen, blur }
 *     }],
 *     groundRoles: [画布上要核对的文字角色],
 *     badge?: { fill, a, text }                     // 作品上的角标、勾选；没有就跳过那条测试
 *   }
 *
 * prototype：tokens.js 的新配方（亮度夹带 + 护栏映射）。将来落到 src 时，换成读 theme-mode.js / theme-quiet.css 的版本。
 * current：只读加载现在 src 里的 theme-mode.js 和 theme-quiet.css，用来证明这组测试真的能抓住现状的问题（应当报红）。
 */
'use strict';

const path = require('node:path');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');

const REPO = path.resolve(__dirname, '../../..');

function prototype() {
    const LG = require('../tokens.js');
    const palettes = [];
    for (const p of LG.PALETTES) {
        for (const mode of ['light', 'dark']) {
            const col = LG.resolve(p, mode);
            palettes.push({
                id: `${p.id} ${mode}`,
                mode,
                text: { ink: col.ink, ink2: col.ink2, glassAccent: col.glassAccent, muted: col.muted, accentText: col.accentText, danger: col.danger },
                grounds: [col.canvas, ...col.nodes.map((n) => n.rgb), ...col.sky], // 经典 3 套：色雾节点；天色 5 套：天幕四个色标
                glass(tier, level, { solid = false } = {}) {
                    const g = LG.glassAt(p, mode, tier, level / 100, 'remap');
                    const base = { tint: col.tint, optics: LG.GLASS.optics[mode], grain: LG.GLASS.grain[mode], sheen: LG.GLASS.sheen[mode] };
                    // 实色（系统“降低透明度”/“提高对比度”，或应用里选“实色”）：不透明底色，关掉模糊、颗粒和顶光
                    if (solid) return { ...base, a: 1, grain: 0, sheen: 0, blur: 0 };
                    return { ...base, a: g.a, blur: g.blur };
                }
            });
        }
    }
    return {
        name: 'prototype（tokens.js 新配方：亮度夹带 + 护栏映射）',
        order: ['chrome', 'popover', 'panel'],
        tiers: { chrome: ['ink'], popover: ['ink', 'ink2', 'glassAccent'], panel: ['ink', 'ink2', 'glassAccent'] },
        groundRoles: ['ink', 'ink2', 'muted', 'accentText', 'danger'],
        badge: { fill: [18 / 255, 18 / 255, 22 / 255], a: 0.62, text: [1, 1, 1] },
        palettes
    };
}

function current() {
    const read = (file) => readFileSync(path.join(REPO, 'src/main/resources/static/c', file), 'utf8').replace(/\r\n/g, '\n');
    // 和 c-theme.test.js 同样的办法：在沙箱里跑 theme-mode.js，拿到 glassModel
    const window = {};
    const root = { dataset: {}, classList: { add() {}, remove() {} }, style: { setProperty() {} } };
    vm.runInNewContext(read('theme-mode.js'), {
        window, document: { documentElement: root },
        matchMedia: () => ({ matches: false, addEventListener() {} }),
        localStorage: { getItem: () => null, setItem() {} }
    });
    const { CTheme } = window;
    const { glassModel } = CTheme._internal;

    const quiet = read('theme-quiet.css');
    const blockOf = (selector) => {
        const i = quiet.indexOf(selector + ' {');
        if (i < 0) throw new Error('missing ' + selector);
        return quiet.slice(i, quiet.indexOf('\n}', i));
    };
    const tokensOf = (css) => Object.fromEntries([...css.matchAll(/(--[a-z0-9-]+): ([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
    const rgbOf = (v) => (v.startsWith('#') ? [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16) / 255) : v.split(' ').map((n) => Number(n) / 255));
    const base = { light: tokensOf(blockOf('html[data-look="quiet"]')), dark: tokensOf(blockOf('html[data-look="quiet"][data-mode="dark"]')) };

    const palettes = [];
    for (const name of CTheme.PALETTES) {
        for (const mode of ['light', 'dark']) {
            const sel = 'html[data-look="quiet"]' + (name === 'neutral' ? '' : `[data-palette="${name}"]`) + (mode === 'dark' ? '[data-mode="dark"]' : '');
            const t = { ...base[mode], ...tokensOf(blockOf(sel)) };
            const tint = rgbOf(t['--card']); // --tint 恒等于 --card（c-theme.test.js 已核对）
            const grounds = ['--paper', '--paper-2', '--card', '--sky-1', '--sky-2', '--sky-3', '--sky-4'].filter((k) => k in t).map((k) => rgbOf(t[k]));
            palettes.push({
                id: `${name} ${mode}`,
                mode,
                text: { ink: rgbOf(t['--ink']), ink2: rgbOf(t['--ink-2']), sheetMuted: rgbOf(t['--sheet-muted']), sheetAccent: rgbOf(t['--sheet-accent']), muted: rgbOf(t['--muted']), accentText: rgbOf(t['--accent-text']), danger: rgbOf(t['--danger']) },
                grounds,
                glass(tier, level, { solid = false } = {}) {
                    const g = glassModel(level, mode, solid);
                    const k = level / 100;
                    const a = { thin: g.a1, bar: g.a2, panel: g.a3, masthead: mode === 'dark' ? Math.min(0.9, g.a2 + 0.2) : g.a2 }[tier];
                    // 光泽：DESIGN.md“光泽强度随 --k 线性变化”。现状没有颗粒；深色玻璃上的文字微影不计入
                    const sheen = mode === 'light' ? 0.28 + 0.14 * k : 0.08 + 0.05 * k;
                    return { a, tint, optics: { sat: g.sat / 100, con: g.con, bri: g.bri }, grain: 0, sheen, blur: { thin: 12, bar: 15, masthead: 15, panel: 18 }[tier] };
                }
            });
        }
    }
    return {
        name: 'current（现在 src 里的 V2 水灵水晶，只读）',
        order: ['thin', 'bar', 'panel'],
        // DESIGN.md“玻璃三档”：薄档是图上的角标；中档是顶栏、批量条、看图器工具；厚档是选择器、信息栏、编辑面板、对话框
        tiers: { thin: ['ink'], bar: ['ink'], masthead: ['ink'], panel: ['ink', 'ink2', 'sheetMuted', 'sheetAccent'] },
        groundRoles: ['ink', 'ink2', 'muted', 'accentText', 'danger'],
        badge: null, // 现状的角标就是薄档玻璃，已在玻璃那条里算过
        palettes
    };
}

module.exports = { prototype, current };
