/*
 * C 图库 · 浅色 / 深色、主题色系、文字排版与玻璃透明度：在 <head> 里同步执行，首屏就用对的配色和字体，避免闪一下。
 * 主题固定为静展；选择只保存在本机浏览器，浅色 / 深色首次使用跟随系统设置。
 *
 * 水灵水晶玻璃（V2）：设置页“外观”一个 0–100 的滑块管全部玻璃，越往右越通透，每一项都单调变化、没有回头：
 *   薄 / 中 / 厚三档底色不透明度（--a1 / --a2 / --a3）：浅色 .82→.45→.18 / .88→.50→.22 / .92→.55→.27，
 *                                                    深色 .74→.34→.18 / .80→.40→.22 / .84→.44→.27；
 *   背景提饱和 195%→215%（--sat）、对比度 1.06→1.10（--con）；
 *   亮度（--bri）：浅色清亮水晶 1.06→1.10，深色熏黑水晶 0.84→0.74（越透压得越暗，白底作品上的字依然清楚）。
 * 系统开启“降低透明度”时三档底色托底到 .80 / .84 / .88。看图器背后作品墙的模糊和纱的浓淡（--veil-blur / --veil-a）跟着同一个滑块走。
 */
(function () {
    'use strict';

    const KEY = 'ia-c-theme-mode';
    const GLASS_KEY = 'ia-c-glass';
    const PALETTE_KEY = 'ia-c-palette';
    const TYPE_KEY = 'ia-c-type';
    const GLASS_DEFAULT = 50;
    // 美术馆纯粹中性 / 温润画纸暖炭 / 冷岩鼠尾草
    const PALETTES = ['neutral', 'paper', 'sage'];
    // 现代轻无衬线 / 画集编排。默认现代：没装思源宋体的 Windows 上，画集编排的中文标题会落到发硬的宋体
    const TYPES = ['modern', 'editorial'];
    const root = document.documentElement;

    const stored = (key) => {
        try { return localStorage.getItem(key); } catch (e) { return null; /* 隐私模式等情况下没有存储 */ }
    };
    const store = (key, value) => {
        try { localStorage.setItem(key, value); } catch (e) { /* 同上 */ }
    };
    const pick = (value, list) => (list.includes(value) ? value : list[0]);

    function read() {
        const saved = stored(KEY);
        if (saved === 'light' || saved === 'dark') return saved;
        return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    function apply() {
        root.dataset.look = 'quiet';
        root.dataset.mode = current;
        root.dataset.palette = palette;
        root.dataset.type = type;
    }

    const glassLevel = (value) => {
        const n = Math.round(Number(value));
        return value !== null && value !== '' && Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : GLASS_DEFAULT;
    };

    const GLASS = {
        light: { a1: [0.82, 0.45, 0.18], a2: [0.88, 0.50, 0.22], a3: [0.92, 0.55, 0.27], bri: [1.06, 1.08, 1.10] },
        dark: { a1: [0.74, 0.34, 0.18], a2: [0.80, 0.40, 0.22], a3: [0.84, 0.44, 0.27], bri: [0.84, 0.79, 0.74] },
        sat: [195, 205, 215],
        con: [1.06, 1.08, 1.10]
    };
    // 降低透明度时的托底：三档都不低于 .80
    const SOLID_FLOOR = { a1: 0.80, a2: 0.84, a3: 0.88 };
    // 三个点（0 / 50 / 100）之间分两段直线插值
    const lerp3 = (points, k) => (k <= 0.5 ? points[0] + (points[1] - points[0]) * (k / 0.5) : points[1] + (points[2] - points[1]) * ((k - 0.5) / 0.5));
    const fixed = (n, digits = 3) => Math.round(n * 10 ** digits) / 10 ** digits;

    function glassModel(level, mode, solid = false) {
        const k = glassLevel(level) / 100;
        const t = GLASS[mode];
        const out = { k };
        for (const tier of ['a1', 'a2', 'a3']) {
            const a = lerp3(t[tier], k);
            out[tier] = fixed(solid ? Math.max(a, SOLID_FLOOR[tier]) : a);
        }
        out.sat = Math.round(lerp3(GLASS.sat, k));
        out.con = fixed(lerp3(GLASS.con, k));
        out.bri = fixed(lerp3(t.bri, k));
        return out;
    }

    /*
     * 看图器空白处是一层纱：背后的作品墙先模糊，再盖一层与看图器同色的半透明底。
     * 0 是实底，50（默认）重度模糊、纱较浓，100 轻度模糊、纱很淡。
     */
    function veilOf(level) {
        const blur = level <= 50 ? 48 : 48 - 40 * (level - 50) / 50;
        const alpha = level <= 50 ? 1 - 0.3 * level / 50 : 0.7 - 0.42 * (level - 50) / 50;
        return { blur: Math.round(blur * 10) / 10, alpha: Math.round(alpha * 1000) / 1000 };
    }

    const noTransparency = matchMedia('(prefers-reduced-transparency: reduce)');

    function applyGlass() {
        const g = glassModel(glass, current, noTransparency.matches);
        const set = (name, value) => root.style.setProperty(name, String(value));
        set('--k', g.k);
        set('--a1', g.a1);
        set('--a2', g.a2);
        set('--a3', g.a3);
        set('--sat', g.sat + '%');
        set('--con', g.con);
        set('--bri', g.bri);
        const v = veilOf(glass);
        set('--veil-blur', v.blur + 'px');
        set('--veil-a', v.alpha);
    }

    // startViewTransition 的回调要到下一帧才执行，所以当前选择单独记着：切换后立刻读取也要拿到新值
    let current = read();
    let palette = pick(stored(PALETTE_KEY), PALETTES);
    let type = pick(stored(TYPE_KEY), TYPES);
    let glass = glassLevel(stored(GLASS_KEY));
    apply();
    applyGlass();
    if (noTransparency.addEventListener) noTransparency.addEventListener('change', applyGlass);

    /*
     * from：点下的按钮或选择卡。有它时新配色从那里以一个软边圆形扩散开（约 0.4 秒，motion.css 的 ia-theme-vt）；
     * 系统要求减少动效时退回 120ms 的普通淡入淡出（ia-theme-fade）。两种都会在过渡期间收起顶栏与导航胶囊的
     * view-transition-name，整页作为一张快照切换，不和跨页导航的胶囊滑动（D1）互相打架。没有 from 时是默认的交叉淡入。
     */
    function transition(change, from) {
        if (!document.startViewTransition) { change(); return; }
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
        const cls = reduced ? 'ia-theme-fade' : 'ia-theme-vt';
        const r = !reduced && from && typeof from.getBoundingClientRect === 'function' ? from.getBoundingClientRect() : null;
        if (r && r.width) {
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            const w = window.innerWidth || 0, h = window.innerHeight || 0;
            root.style.setProperty('--vt-x', x + 'px');
            root.style.setProperty('--vt-y', y + 'px');
            root.style.setProperty('--vt-r', Math.ceil(Math.hypot(Math.max(x, w - x), Math.max(y, h - y))) + 'px');
        }
        const marked = (reduced || (r && r.width)) && root.classList;
        if (marked) root.classList.add(cls);
        const t = document.startViewTransition(change);
        const done = () => { if (marked) root.classList.remove(cls); };
        if (t && t.finished) t.finished.then(done, done);
        else done();
    }

    window.CTheme = {
        get: () => current,
        set(mode, from) {
            current = mode;
            transition(() => { apply(); applyGlass(); }, from);
            store(KEY, mode);
            if (window.iaDesktop) window.iaDesktop('theme', mode); // 应用窗口的标题栏跟着变
        },
        glass: () => glass,
        GLASS_DEFAULT,
        // 拖动时 save 为 false，只改画面；松手再存
        setGlass(level, save = true) {
            glass = glassLevel(level);
            applyGlass();
            if (save) store(GLASS_KEY, String(glass));
        },
        PALETTES,
        palette: () => palette,
        setPalette(name, from) {
            if (!PALETTES.includes(name) || name === palette) return;
            palette = name;
            transition(apply, from);
            store(PALETTE_KEY, name);
        },
        TYPES,
        type: () => type,
        setType(name) {
            if (!TYPES.includes(name) || name === type) return;
            type = name;
            transition(apply);
            store(TYPE_KEY, name);
        },
        _internal: { GLASS, SOLID_FLOOR, glassLevel, glassModel, lerp3, veilOf }
    };
})();
