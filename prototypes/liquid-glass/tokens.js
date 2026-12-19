/*
 * Liquid Glass 原型 · 共享模型（浏览器里是 window.LG，Node 里 require 得到同一个对象）
 *
 * 1. 色彩换算：OKLCH → sRGB（超色域时降彩度），WCAG 相对亮度与对比度（与 c-theme.test.js 同一公式）。
 * 2. 八套 OKLCH 配色（经典 3 套带色雾节点，天色 5 套带天幕色标）+ 文字 / 点睛 / 危险色 + 玻璃底色，各有浅深。
 * 3. 玻璃配方：三档（chrome 工具条 / popover 浮层 / panel 面板）随滑块 0–100 插值；
 *    背景先经 blur → saturate → contrast(<1) → brightness，把任何作品的亮度压进一个窄带（“亮度夹带”），再盖一层底色。
 * 4. 清晰度护栏：按最坏背景反解每档、每种文字需要的最低底色不透明度 α_floor，实际 α = max(滑块值, α_floor)。
 *
 * 只是原型，不是正式令牌；数值由 lab/contrast.html 逐项核对，结论写在 README.md。
 */
(function (root) {
    'use strict';

    /* ===================== 色彩换算 ===================== */
    const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const toGamma = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

    function oklabToLinear(L, a, b) {
        const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
        const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
        const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
        return [
            4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
            -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
            -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
        ];
    }
    const inGamut = (rgb) => rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4);

    /** [L, C, H] → sRGB 0–1；超出色域时保持 L、H，二分降低 C */
    function oklch([L, C, H]) {
        const h = (H * Math.PI) / 180;
        let lo = 0, hi = C, lin = oklabToLinear(L, C * Math.cos(h), C * Math.sin(h));
        if (!inGamut(lin)) {
            for (let i = 0; i < 24; i++) {
                const mid = (lo + hi) / 2;
                lin = oklabToLinear(L, mid * Math.cos(h), mid * Math.sin(h));
                if (inGamut(lin)) lo = mid; else hi = mid;
            }
            lin = oklabToLinear(L, lo * Math.cos(h), lo * Math.sin(h));
        }
        return lin.map((v) => Math.min(1, Math.max(0, toGamma(Math.min(1, Math.max(0, v))))));
    }
    const hex = (rgb) => '#' + rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
    const css = ([L, C, H], a) => `oklch(${(L * 100).toFixed(1)}% ${C.toFixed(3)} ${H}${a == null ? '' : ' / ' + a})`;
    const luminance = (rgb) => { const [r, g, b] = rgb.map(toLinear); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const contrast = (x, y) => { const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };

    /* ===================== 八套配色（Q1 = A：保留现有 8 套，全部换新玻璃） ===================== */
    // 来源：src 的 theme-quiet.css 现值（12-04 随 1.0.0 验收），按 Flexoki（MIT，stephango.com/flexoki）的“暖纸 / 墨黑 + 低饱和油墨点睛”微调：
    //   温润画纸直接取 Flexoki 的 paper / black / base 与 orange；美术馆中性的点睛改为 Flexoki blue；冷岩鼠尾草改为 Flexoki cyan；红色统一取 Flexoki red。
    //   之后逐个角色检查：正文、次要字、说明字、链接、危险色压在画布、玻璃底色和每个色雾节点 / 天幕色标上都 ≥ 4.6，不够就只动亮度推到下限
    //   （Flexoki 的 base-600 / base-500 说明字、深色 orange-400 链接都被推亮或推暗了一档）。生成脚本与逐项报告见 ROUND3.md。
    // 经典 3 套：静止色雾（节点借原型的 月白 / 琥珀 / 青磁）；天色 5 套：保留视口固定的四段天幕，不叠色雾。
    // nodes: at = 圆心（%），r = 半径（%），c = 节点颜色（在圆心处满强度，向外淡到透明）；sky: 天顶 → 地平线四个色标
    const P = (canvas, bg, ink, ink2, muted, accent, accentText, danger, tint) => ({
        canvas, ...bg, ink, ink2, muted, accent, accentText, danger, tint,
        // 玻璃上的链接色：色相不变，亮度改到浅色 L .38 / 深色 L .87，否则它会把浮层和面板的护栏下限抬到 .79–1.00
        glassAccent: [canvas[0] > 0.5 ? 0.38 : 0.87, accentText[1] * (canvas[0] > 0.5 ? 1 : 0.8), accentText[2]]
    });
    const N = (x, y, rx, ry, c) => ({ at: [x, y], r: [rx, ry], c });
    const PALETTES = [
        {
            id: 'neutral', name: '美术馆中性', group: 'classic', mood: '纯粹中性，作品最不受干扰；点睛改用 Flexoki 油墨蓝',
            light: P([0.988, 0.001, 0], { nodes: [N(10, 6, 48, 52, [0.925, 0.032, 240]), N(92, 14, 40, 46, [0.93, 0.03, 300]), N(78, 96, 52, 50, [0.94, 0.026, 185]), N(14, 86, 44, 48, [0.95, 0.022, 80])] },
                [0.178, 0.002, 0], [0.371, 0, 0], [0.506, 0, 0], [0.482, 0.131, 255], [0.482, 0.131, 255], [0.504, 0.165, 28], [1, 0, 0]),
            dark: P([0.168, 0.003, 0], { nodes: [N(10, 6, 50, 54, [0.27, 0.055, 255]), N(92, 14, 42, 48, [0.26, 0.055, 300]), N(78, 96, 54, 52, [0.27, 0.04, 200]), N(14, 86, 46, 50, [0.24, 0.025, 80])] },
                [0.946, 0.003, 0], [0.81, 0.003, 0], [0.656, 0.002, 0], [0.681, 0.085, 240], [0.681, 0.085, 240], [0.683, 0.152, 30], [0.222, 0.004, 264])
        },
        {
            id: 'paper', name: '温润画纸', group: 'classic', mood: '直接取 Flexoki 的暖纸、墨黑和赭橙油墨',
            light: P([0.99, 0.016, 95], { nodes: [N(8, 10, 46, 50, [0.925, 0.055, 60]), N(94, 8, 42, 48, [0.92, 0.045, 20]), N(80, 94, 50, 52, [0.945, 0.045, 85]), N(12, 90, 44, 46, [0.925, 0.028, 310])] },
                [0.17, 0.002, 0], [0.365, 0.004, 68], [0.498, 0.008, 97], [0.567, 0.152, 45], [0.495, 0.133, 45], [0.504, 0.165, 28], [0.99, 0.016, 95]),
            dark: P([0.17, 0.002, 0], { nodes: [N(8, 10, 48, 52, [0.28, 0.065, 55]), N(94, 8, 44, 50, [0.27, 0.06, 18]), N(80, 94, 52, 54, [0.27, 0.045, 80]), N(12, 90, 46, 48, [0.25, 0.045, 310])] },
                [0.917, 0.015, 98], [0.846, 0.014, 102], [0.652, 0.008, 89], [0.658, 0.154, 49], [0.668, 0.154, 49], [0.683, 0.152, 30], [0.223, 0.002, 0])
        },
        {
            id: 'sage', name: '冷岩鼠尾草', group: 'classic', mood: '冷灰绿；点睛改为 Flexoki 青墨',
            light: P([0.969, 0.004, 122], { nodes: [N(10, 8, 46, 50, [0.925, 0.04, 165]), N(92, 12, 42, 48, [0.925, 0.036, 200]), N(80, 94, 50, 52, [0.945, 0.045, 95]), N(12, 88, 44, 48, [0.935, 0.022, 230])] },
                [0.233, 0.009, 159], [0.37, 0.007, 155], [0.51, 0.007, 154], [0.554, 0.086, 187], [0.483, 0.075, 188], [0.504, 0.165, 28], [0.986, 0.004, 122]),
            dark: P([0.192, 0.006, 157], { nodes: [N(10, 8, 48, 52, [0.27, 0.05, 170]), N(92, 12, 44, 50, [0.26, 0.05, 205]), N(80, 94, 52, 54, [0.26, 0.04, 100]), N(12, 88, 46, 50, [0.25, 0.035, 240])] },
                [0.925, 0.008, 157], [0.835, 0.008, 155], [0.655, 0.007, 160], [0.67, 0.1, 187], [0.734, 0.097, 181], [0.683, 0.152, 30], [0.238, 0.008, 153])
        },
        {
            id: 'bluehour', name: '蓝调时刻', group: 'sky', mood: '天色 · 黄昏后的蓝',
            light: P([0.976, 0.008, 337], { sky: [[0.803, 0.068, 260], [0.867, 0.046, 262], [0.902, 0.021, 298], [0.926, 0.022, 344]] },
                [0.269, 0.07, 270], [0.338, 0.055, 269], [0.367, 0.043, 270], [0.445, 0.106, 265], [0.359, 0.095, 264], [0.421, 0.152, 27], [0.991, 0.004, 337]),
            dark: P([0.174, 0.034, 272], { sky: [[0.218, 0.065, 269], [0.331, 0.095, 265], [0.41, 0.085, 263], [0.365, 0.05, 304]] },
                [0.936, 0.012, 334], [0.908, 0.017, 275], [0.841, 0.02, 276], [0.771, 0.064, 263], [0.841, 0.055, 261], [0.805, 0.111, 20], [0.229, 0.032, 268])
        },
        {
            id: 'firstlight', name: '晨曦', group: 'sky', mood: '天色 · 日出前的粉橙',
            light: P([0.974, 0.013, 64], { sky: [[0.804, 0.064, 277], [0.842, 0.056, 308], [0.864, 0.059, 26], [0.923, 0.068, 78]] },
                [0.261, 0.06, 270], [0.336, 0.052, 273], [0.368, 0.039, 273], [0.464, 0.1, 270], [0.372, 0.097, 268], [0.421, 0.152, 27], [0.99, 0.006, 60]),
            dark: P([0.175, 0.031, 277], { sky: [[0.252, 0.074, 271], [0.319, 0.091, 293], [0.365, 0.076, 353], [0.402, 0.062, 51]] },
                [0.935, 0.017, 71], [0.907, 0.009, 0], [0.835, 0.012, 343], [0.849, 0.07, 50], [0.894, 0.062, 50], [0.809, 0.108, 20], [0.228, 0.031, 278])
        },
        {
            id: 'haze', name: '晨雾', group: 'sky', mood: '天色 · 薄雾天光',
            light: P([0.974, 0.007, 248], { sky: [[0.831, 0.067, 245], [0.892, 0.041, 246], [0.948, 0.012, 240], [0.944, 0.033, 82]] },
                [0.25, 0.035, 249], [0.342, 0.029, 249], [0.366, 0.022, 248], [0.508, 0.081, 249], [0.385, 0.067, 250], [0.421, 0.152, 27], [0.99, 0.003, 0]),
            dark: P([0.174, 0.021, 249], { sky: [[0.256, 0.051, 253], [0.35, 0.062, 248], [0.374, 0.041, 238], [0.348, 0.019, 95]] },
                [0.936, 0.016, 83], [0.909, 0.008, 237], [0.839, 0.011, 248], [0.805, 0.065, 247], [0.844, 0.06, 249], [0.798, 0.116, 20], [0.227, 0.02, 249])
        },
        {
            id: 'sunset', name: '夕焰', group: 'sky', mood: '天色 · 落日',
            light: P([0.974, 0.013, 64], { sky: [[0.797, 0.073, 311], [0.822, 0.072, 353], [0.844, 0.082, 38], [0.899, 0.093, 79]] },
                [0.27, 0.069, 296], [0.326, 0.055, 297], [0.356, 0.038, 297], [0.44, 0.121, 340], [0.328, 0.103, 340], [0.415, 0.152, 27], [0.99, 0.006, 60]),
            dark: P([0.175, 0.035, 296], { sky: [[0.215, 0.074, 292], [0.311, 0.093, 336], [0.393, 0.108, 21], [0.419, 0.083, 54]] },
                [0.934, 0.02, 65], [0.919, 0.016, 59], [0.854, 0.018, 54], [0.806, 0.111, 340], [0.841, 0.098, 340], [0.827, 0.097, 19], [0.228, 0.033, 297])
        },
        {
            id: 'dusk', name: '暮紫', group: 'sky', mood: '天色 · 天色转暗',
            light: P([0.975, 0.008, 326], { sky: [[0.792, 0.064, 281], [0.825, 0.063, 305], [0.845, 0.072, 327], [0.864, 0.059, 9]] },
                [0.241, 0.065, 272], [0.333, 0.05, 274], [0.368, 0.037, 274], [0.486, 0.12, 326], [0.366, 0.103, 325], [0.415, 0.152, 27], [0.991, 0.005, 326]),
            dark: P([0.175, 0.035, 285], { sky: [[0.206, 0.069, 272], [0.287, 0.103, 289], [0.367, 0.105, 316], [0.396, 0.085, 2]] },
                [0.935, 0.012, 326], [0.914, 0.017, 323], [0.846, 0.024, 313], [0.786, 0.091, 326], [0.823, 0.087, 326], [0.809, 0.108, 20], [0.228, 0.033, 286])
        }
    ];

    /* ===================== 玻璃配方 ===================== */
    // optics：背景的亮度夹带。contrast < 1 把黑白往中间收，brightness 再整体抬高（浅色）或压低（深色）；
    // saturate 把收窄后发灰的颜色补回来——这是“仍看得见背后作品的颜色，但最暗 / 最亮被限住”。
    const GLASS = {
        optics: {
            light: { sat: 1.5, con: 0.62, bri: 1.28 },
            dark: { sat: 1.45, con: 0.64, bri: 0.62 }
        },
        // 三档：滑块 0 / 50 / 100 三点插值（两段直线，与 theme-mode.js 的 lerp3 同法）
        tiers: {
            chrome: { label: '工具条', blur: [22, 28, 32], a: { light: [0.86, 0.6, 0.3], dark: [0.84, 0.54, 0.26] }, roles: ['ink'] },
            popover: { label: '浮层菜单', blur: [30, 36, 40], a: { light: [0.9, 0.68, 0.42], dark: [0.88, 0.62, 0.38] }, roles: ['ink', 'ink2', 'glassAccent'] },
            panel: { label: '面板 / 对话框', blur: [34, 40, 44], a: { light: [0.94, 0.76, 0.5], dark: [0.92, 0.72, 0.46] }, roles: ['ink', 'ink2', 'glassAccent'] }
        },
        grain: { light: 0.035, dark: 0.045 }, // 颗粒：均值是中灰，按这个透明度叠在最上面
        sheen: { light: 0.1, dark: 0.05 },    // 顶光：白色，深色模式下对浅色字是不利项
        target: 4.6
    };
    // 现状配方（DESIGN.md “透明度滑块”表）：只用来对照
    const NOW = {
        a: { light: { chrome: [0.88, 0.5, 0.22], popover: [0.92, 0.55, 0.27], panel: [0.92, 0.55, 0.27] }, dark: { chrome: [0.8, 0.4, 0.22], popover: [0.84, 0.44, 0.27], panel: [0.84, 0.44, 0.27] } },
        sat: [1.95, 2.05, 2.15], con: [1.06, 1.08, 1.1], bri: { light: [1.06, 1.08, 1.1], dark: [0.84, 0.79, 0.74] },
        text: { light: { ink: '#111112', ink2: '#5a5a5a', accentText: '#2f4dd4' }, dark: { ink: '#ededeb', ink2: '#989998', accentText: '#8fa6ff' } },
        tint: { light: '#ffffff', dark: '#1a1b1d' }
    };

    const lerp3 = (p, k) => (k <= 0.5 ? p[0] + (p[1] - p[0]) * (k / 0.5) : p[1] + (p[2] - p[1]) * ((k - 0.5) / 0.5));

    /* ===================== 合成模型 ===================== */
    // 实测（lab/contrast-probe.html，Chromium 156 截图 144 格取样）：每个滤镜函数都在 sRGB 伽马值上单独算、每步截断到 0–1，
    // 与本函数默认算法的最大误差 1/255。另两种假设（矩阵合并只截一次 / linearRGB）误差分别达 62 / 84，已排除，只留作对照。
    function saturateMatrix(s) {
        return [
            [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
            [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
            [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]
        ];
    }
    function filterBackdrop(rgb, { sat = 1, con = 1, bri = 1 }, opts = {}) {
        const clamp = (v) => Math.min(1, Math.max(0, v));
        const lin = opts.linear;
        let c = lin ? rgb.map(toLinear) : rgb.slice();
        const M = saturateMatrix(sat);
        c = M.map((row) => row[0] * c[0] + row[1] * c[1] + row[2] * c[2]);
        const each = !opts.composed;
        if (each) c = c.map(clamp);
        c = c.map((v) => (v - 0.5) * con + 0.5);
        if (each) c = c.map(clamp);
        c = c.map((v) => v * bri).map(clamp);
        return lin ? c.map(toGamma) : c;
    }
    const over = (top, a, bottom) => bottom.map((v, i) => top[i] * a + v * (1 - a));

    /** 玻璃最终显示的颜色：背景 → 滤镜 → 底色 α → 颗粒 →（可选）顶光 */
    function composite(backdrop, { optics, tint, a, grain = 0, sheen = 0 }, opts) {
        let c = filterBackdrop(backdrop, optics, opts);
        c = over(tint, a, c);
        if (grain) c = over([0.5, 0.5, 0.5], grain, c);
        if (sheen) c = over([1, 1, 1], sheen, c);
        return c;
    }

    // 最坏背景候选：RGB 立方体 0 / .25 / .5 / .75 / 1 五级网格（125 色，含纯黑纯白和全部饱和色）。
    // 模糊只会把相邻像素取平均，所以“一大片纯色”就是任何作品能给出的最坏情况。
    const WORST = [];
    for (let r = 0; r <= 4; r++) for (let g = 0; g <= 4; g++) for (let b = 0; b <= 4; b++) WORST.push([r / 4, g / 4, b / 4]);

    function minContrast(text, glass, opts) {
        let min = Infinity, at = null;
        for (const B of WORST) {
            const darkText = luminance(text) < 0.18;
            const c = composite(B, { ...glass, sheen: darkText ? 0 : glass.sheen }, opts); // 顶光只对浅色字不利
            const r = contrast(text, c);
            if (r < min) { min = r; at = B; }
        }
        return { min, at };
    }

    /** 让 text 在最坏背景上 ≥ target 的最低底色 α（二分到 0.001，再向上取到 0.005 的整数倍） */
    function alphaFloor(text, glass, target = GLASS.target, opts) {
        const ok = (a) => minContrast(text, { ...glass, a }, opts).min >= target;
        if (!ok(1)) return 1;
        let lo = 0, hi = 1;
        for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2; if (ok(mid)) hi = mid; else lo = mid; }
        return Math.min(1, Math.ceil(hi * 200) / 200);
    }

    /** 某色板、某深浅下的全部颜色（sRGB 0–1） */
    function resolve(palette, mode) {
        const t = palette[mode], out = {};
        for (const k of ['canvas', 'ink', 'ink2', 'muted', 'accent', 'accentText', 'glassAccent', 'danger', 'tint']) out[k] = oklch(t[k]);
        out.nodes = (t.nodes || []).map((n) => ({ ...n, rgb: oklch(n.c) }));
        out.sky = (t.sky || []).map(oklch);
        return out;
    }

    const FLOORS = {};
    /** 新配方在滑块 k（0–1）时某一档的参数：滑块值、护栏下限、实际值、模糊半径 */
    function glassAt(palette, mode, tierName, k, guard = true) {
        const tier = GLASS.tiers[tierName], col = resolve(palette, mode);
        const base = { optics: GLASS.optics[mode], tint: col.tint, grain: GLASS.grain[mode], sheen: GLASS.sheen[mode] };
        const slider = lerp3(tier.a[mode], k);
        const key = palette.id + mode + tierName;
        const floor = FLOORS[key] != null ? FLOORS[key] : (FLOORS[key] = Math.max(...tier.roles.map((r) => alphaFloor(col[r], base))));
        // guard: 'clamp' = 滑块值低于下限时托底（尾段会有一截拖了不变）；'remap' = 把整条滑块映射到 [下限, 最实]，每一格都有变化
        let a = slider;
        if (guard === 'remap') { const top = tier.a[mode][0]; a = floor + (top - floor) * (1 - k); }
        else if (guard) a = Math.max(slider, floor);
        return { ...base, slider, floor, a, blur: Math.round(lerp3(tier.blur, k)), guarded: guard === true && floor > slider };
    }

    /** 现状配方在滑块 k 时某一档（只用来对照） */
    function nowAt(mode, tierName, k) {
        return {
            optics: { sat: lerp3(NOW.sat, k), con: lerp3(NOW.con, k), bri: lerp3(NOW.bri[mode], k) },
            tint: hexToRgb(NOW.tint[mode]), a: lerp3(NOW.a[mode][tierName], k), grain: 0, sheen: mode === 'light' ? 0.28 : 0.08
        };
    }
    const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

    const api = {
        oklch, hex, css, luminance, contrast, hexToRgb, lerp3,
        PALETTES, GLASS, NOW, WORST,
        filterBackdrop, composite, minContrast, alphaFloor, resolve, glassAt, nowAt
    };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.LG = api;
})(typeof window !== 'undefined' ? window : globalThis);
