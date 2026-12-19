/*
 * 裁判：玻璃压在作品上时，文字背后实际是什么颜色。
 *
 * 故意不 require ../tokens.js：被测的是“配方”（令牌、α 曲线），裁判要独立实现，否则就是自己考自己。
 * 规则来自 lab/contrast-probe.html 的 144 格截图取样（Chromium 156，误差 ≤ 1/255）：
 *   backdrop-filter 的每个滤镜函数都在 sRGB 伽马值上单独计算，每一步截断到 0–1。
 *
 * 为什么“最坏背景”用 125 色网格就够：
 *   模糊只会对相邻像素取平均，所以一大片纯色就是任何作品能给出的最坏情况。
 *   每一步滤镜都把纯黑映到各通道的最小值、纯白映到最大值，所以玻璃能显示的亮度是一段连续区间 [压纯黑, 压纯白]。
 *   WCAG 对比度只看亮度：文字亮度落在区间外时，最坏值在区间端点（纯黑或纯白）；落在区间内时，总有某种作品
 *   让玻璃和字一样亮，对比度掉到 1:1。网格包含纯黑、纯白，所以“过 / 不过 4.6”的判定是精确的；
 *   留 125 色而不是只留黑白，是为了以后滤镜链变了（比如加 hue-rotate）也不漏。
 */
'use strict';

const clamp = (v) => Math.min(1, Math.max(0, v));
const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]) => 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
const contrast = (x, y) => {
    const p = luminance(x), q = luminance(y);
    return (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05);
};
/** 不透明度 a 的 top 盖在 under 上（sRGB 伽马值上混合，和浏览器一致） */
const over = (top, a, under) => under.map((v, i) => top[i] * a + v * (1 - a));

/** blur → saturate → contrast → brightness。blur 对一大片纯色不起作用，所以这里从 saturate 开始 */
function backdropFilter([r, g, b], { sat = 1, con = 1, bri = 1 }) {
    const s = sat; // Filter Effects 1 的 saturate 矩阵
    let c = [
        (0.213 + 0.787 * s) * r + (0.715 - 0.715 * s) * g + (0.072 - 0.072 * s) * b,
        (0.213 - 0.213 * s) * r + (0.715 + 0.285 * s) * g + (0.072 - 0.072 * s) * b,
        (0.213 - 0.213 * s) * r + (0.715 - 0.715 * s) * g + (0.072 + 0.928 * s) * b
    ].map(clamp);
    c = c.map((v) => clamp((v - 0.5) * con + 0.5));
    return c.map((v) => clamp(v * bri));
}

const GRID = [];
for (let r = 0; r <= 4; r++) for (let g = 0; g <= 4; g++) for (let b = 0; b <= 4; b++) GRID.push([r / 4, g / 4, b / 4]);

/**
 * glass = { optics, tint, a, grain?, sheen? }
 * 从下往上：作品 → 滤镜 → 底色 α → 颗粒（均值中灰，透明度固定）→ 顶光（白，强度 0…sheen 渐隐）
 */
function surface(backdrop, glass, sheen) {
    let c = glass.a >= 1 ? glass.tint.slice() : over(glass.tint, glass.a, backdropFilter(backdrop, glass.optics));
    if (glass.grain) c = over([0.5, 0.5, 0.5], glass.grain, c);
    if (sheen) c = over([1, 1, 1], sheen, c);
    return c;
}

/** 文字在这块玻璃上、压在最坏作品上的最低对比度。顶光从上往下渐隐，所以字可能在 0 到满强度之间任何位置，两头都算 */
function worstContrast(text, glass) {
    let min = Infinity, at = null;
    for (const B of GRID) {
        for (const sheen of glass.sheen ? [0, glass.sheen] : [0]) {
            const ratio = contrast(text, surface(B, glass, sheen));
            if (ratio < min) { min = ratio; at = B; }
        }
    }
    return { min, at };
}

/** 让 text 在最坏背景上 ≥ target 的最低底色 α（二分到 1/4096）。连 α = 1 都不够时返回 Infinity */
function floorAlpha(text, glass, target) {
    const ok = (a) => worstContrast(text, { ...glass, a }).min >= target;
    if (!ok(1)) return Infinity;
    let lo = 0, hi = 1;
    for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        if (ok(mid)) hi = mid; else lo = mid;
    }
    return hi;
}

/** 作品上的角标：不用模糊，固定底色直接盖在作品上 */
function worstOnArtwork(text, fill, a) {
    let min = Infinity, at = null;
    for (const B of GRID) {
        const ratio = contrast(text, over(fill, a, B));
        if (ratio < min) { min = ratio; at = B; }
    }
    return { min, at };
}

const rgbText = (c) => `rgb(${c.map((v) => Math.round(v * 255)).join(' ')})`;

module.exports = { clamp, luminance, contrast, over, backdropFilter, GRID, surface, worstContrast, floorAlpha, worstOnArtwork, rgbText };
