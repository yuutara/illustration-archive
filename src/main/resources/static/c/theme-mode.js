/*
 * C 图库 · 浅色 / 深色、主题色系、文字排版与玻璃透明度：在 <head> 里同步执行，首屏就用对的配色和字体，避免闪一下。
 * 主题固定为静展；选择只保存在本机浏览器，浅色 / 深色首次使用跟随系统设置。
 *
 * 三档玻璃共享滑块。每套配色的最透端由独立的最坏背景测试核对。
 */
(function () {
    'use strict';

    const KEY = 'ia-c-theme-mode';
    const GLASS_KEY = 'ia-c-glass';
    const PALETTE_KEY = 'ia-c-palette';
    const TYPE_KEY = 'ia-c-type';
    const GLASS_DEFAULT = 50;
    // 经典：美术馆纯粹中性 / 温润画纸暖炭 / 冷岩鼠尾草；天色（按一天里的时刻）：蓝调时刻 / 晨曦 / 晨雾 / 夕焰 / 暮紫。
    // 第一项是默认值：存的值不在名单里（旧版本、手改）时回到美术馆中性
    const PALETTES = ['neutral', 'paper', 'sage', 'bluehour', 'firstlight', 'haze', 'sunset', 'dusk'];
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

    // DESIGN §5.3。浮层与面板允许相同的文字角色，因此共用下限。
    const FLOORS = {
        //          浅工具 / 浅浮层 / 深工具 / 深浮层
        neutral:    [.330, .595, .320, .625],
        paper:      [.330, .590, .385, .540],
        sage:       [.385, .630, .375, .585],
        bluehour:   [.420, .605, .350, .490],
        firstlight: [.415, .605, .345, .500],
        haze:       [.405, .615, .345, .490],
        sunset:     [.420, .585, .350, .510],
        dusk:       [.390, .585, .350, .505]
    };
    const TIERS = {
        chrome:  { light: .86, dark: .84, blur: [22, 28, 32] },
        popover: { light: .90, dark: .88, blur: [30, 36, 40] },
        panel:   { light: .94, dark: .92, blur: [34, 40, 44] }
    };
    const mobile = /^\/m(?:\/|$)/.test(window.location?.pathname);
    function glassModel(level, mode, name = palette, solid = false) {
        const k = glassLevel(level) / 100;
        const out = {};
        for (const [tier, spec] of Object.entries(TIERS)) {
            const floor = FLOORS[name][(mode === 'dark' ? 2 : 0) + (tier === 'chrome' ? 0 : 1)];
            // 下限三位、滑块两位，保留五位即可精确表达整条曲线。
            const a = solid ? 1 : Number((floor + (spec[mode] - floor) * (1 - k)).toFixed(5));
            const [lo, mid, hi] = spec.blur;
            const base = k <= .5 ? lo + (mid - lo) * k * 2 : mid + (hi - mid) * (k * 2 - 1);
            const radius = mobile ? (tier === 'chrome' ? 14 : 20) : Math.round(base);
            const blur = solid ? 0 : Math.round(radius * Math.max(.45, Math.min(1, (1 - a) / .5)));
            out[tier] = { a, blur };
        }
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

    const MATERIALS = ['liquid', 'frosted', 'solid'];
    const MATERIAL_KEY = 'ia-c-material';
    const MOTION_KEY = 'ia-c-reduced-motion';
    let material = mobile ? 'frosted' : pick(stored(MATERIAL_KEY), MATERIALS);
    let reduced = stored(MOTION_KEY) === 'true';
    const MESH_KEY = 'ia-c-mesh';
    const MESH_MODES = ['static', 'flat'];
    let meshSaved = pick(stored(MESH_KEY), MESH_MODES);
    const noTransparency = matchMedia('(prefers-reduced-transparency: reduce)');
    const highContrast = ['prefers-contrast: more', 'forced-colors: active']
        .map(query => matchMedia('(' + query + ')'));
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    const listeners = new Set();
    function preferences() {
        const meshLocked = highContrast.some(m => m.matches);
        const locked = noTransparency.matches || meshLocked;
        return {
            material: locked ? 'solid' : material, locked,
            reduced: calm.matches || reduced, motionLocked: calm.matches,
            mesh: meshLocked ? 'flat' : meshSaved, meshSaved, meshLocked
        };
    }
    // 缓存每种透明度的平铺噪点。只随机灰度，固定 alpha，拖动时不重新采样。
    const tiles = new Map();
    function grain(alpha) {
        if (tiles.has(alpha)) return tiles.get(alpha);
        const canvas = document.createElement?.('canvas');
        if (!canvas?.getContext) return 'none';
        canvas.width = canvas.height = 96;
        const ctx = canvas.getContext('2d');
        if (!ctx) return 'none';
        const pixels = ctx.createImageData(96, 96);
        for (let i = 0; i < pixels.data.length; i += 4) {
            pixels.data.fill(Math.random() * 255, i, i + 3);
            pixels.data[i + 3] = Math.round(alpha * 255);
        }
        ctx.putImageData(pixels, 0, 0);
        const tile = 'url(' + canvas.toDataURL() + ')';
        tiles.set(alpha, tile);
        return tile;
    }
    const GRAIN = { light: .035, dark: .045 };
    function applyGlass() {
        const prefs = preferences();
        const solid = prefs.material === 'solid';
        root.dataset.glass = prefs.material;
        root.dataset.motion = prefs.reduced ? 'reduced' : 'normal';
        root.dataset.mesh = prefs.mesh;
        const set = (name, value) => root.style.setProperty(name, String(value));
        for (const [tier, { a, blur }] of Object.entries(glassModel(glass, current, palette, solid))) {
            set('--' + tier + '-a', a);
            set('--' + tier + '-blur', blur + 'px');
        }
        set('--grain-img', solid ? 'none' : grain(GRAIN[current]));
        const v = veilOf(glass);
        set('--veil-blur', (solid ? 0 : v.blur) + 'px');
        set('--veil-a', solid ? 1 : v.alpha);
    }
    function preferencesChanged() {
        applyGlass();
        listeners.forEach(fn => fn(preferences()));
    }

    // startViewTransition 的回调要到下一帧才执行，所以当前选择单独记着：切换后立刻读取也要拿到新值
    let current = read();
    let palette = pick(stored(PALETTE_KEY), PALETTES);
    let type = pick(stored(TYPE_KEY), TYPES);
    let glass = glassLevel(stored(GLASS_KEY));
    apply();
    applyGlass();
    for (const media of [noTransparency, ...highContrast, calm]) {
        if (media.addEventListener) media.addEventListener('change', preferencesChanged);
        else media.addListener?.(preferencesChanged);
    }

    /*
     * from：点下的按钮或选择卡。有它时新配色从那里以一个软边圆形扩散开（约 0.4 秒，motion.css 的 ia-theme-vt）；
     * 系统要求减少动效时退回 120ms 的普通淡入淡出（ia-theme-fade）。两种都会在过渡期间收起顶栏与导航胶囊的
     * view-transition-name，整页作为一张快照切换，不和跨页导航的胶囊滑动（D1）互相打架。没有 from 时是默认的交叉淡入。
     */
    let transitionSeq = 0;
    function transition(change, from) {
        if (!document.startViewTransition) { change(); return; }
        const seq = ++transitionSeq;
        const reduced = root.dataset.motion === 'reduced';
        const cls = reduced ? 'ia-theme-fade' : 'ia-theme-vt';
        const r = !reduced && from && typeof from.getBoundingClientRect === 'function' ? from.getBoundingClientRect() : null;
        if (r && r.width) {
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            const w = window.innerWidth || 0, h = window.innerHeight || 0;
            root.style.setProperty('--vt-x', x + 'px');
            root.style.setProperty('--vt-y', y + 'px');
            root.style.setProperty('--vt-r', Math.ceil(Math.hypot(Math.max(x, w - x), Math.max(y, h - y))) + 'px');
        }
        if (root.classList) root.classList.remove('ia-theme-vt', 'ia-theme-fade');
        const marked = (reduced || (r && r.width)) && root.classList;
        if (marked) root.classList.add(cls);
        const t = document.startViewTransition(change);
        // 连点时上一段过渡会被跳过，它的 ready 会以 AbortError 落空：吞掉，换配色本身照样完成
        if (t && t.ready) t.ready.catch(() => {});
        // 只有仍是当前最新一次过渡时才移除样式类，避免旧过渡的回调提前清掉新过渡的圆扩动画
        const done = () => { if (transitionSeq === seq && marked) root.classList.remove(cls); };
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
        preferences,
        onPreferences(fn) { listeners.add(fn); },
        setMesh(value) {
            if (!MESH_MODES.includes(value) || preferences().meshLocked) return;
            meshSaved = value;
            store(MESH_KEY, value);
            preferencesChanged();
        },
        setMaterial(value) {
            if (mobile || !MATERIALS.includes(value) || preferences().locked) return;
            material = value;
            store(MATERIAL_KEY, value);
            preferencesChanged();
        },
        setReducedMotion(value) {
            if (calm.matches) return;
            reduced = !!value;
            store(MOTION_KEY, String(reduced));
            preferencesChanged();
        },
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
            transition(() => { apply(); applyGlass(); }, from);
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
        _internal: { GRAIN, glassLevel, glassModel, veilOf }
    };
})();

/*
 * 共享动效小件（V2 招牌交互）：桌面四页和手机端都加载这份脚本，所以放在这里，不另起文件。
 * 每一件都只动自己那几个元素的 transform / opacity / 宽度；系统要求减少动效、或环境不支持 Web Animations 时，
 * 直接把结果写上去，不播动画，语义和状态完全一样。
 *   roll     3D 滚筒数字：只翻转变化的那几位；文字结构变了（比如“点击作品进行选择”→“已选 1 件”）就直接换
 *   saved    保存成功：按钮文字原地形变为“已保存”，SVG 描边打勾，约 1.5 秒后柔和还原；宽度随字形平滑变化
 *   shake    校验失败的四段弹性轻颤：只是一次动画，错误态由调用方自己挂；可以连着触发
 *   dissolve 清空输入框时旧字溶解飘散：只是一层覆盖在输入框上的影子，不碰输入框的值和输入法
 *   swapLine 状态文字换行：旧字上移模糊淡出，新字从下方浮现
 *   toast    可划走的提示条：按住 1:1 向下或向右拖，拖动和悬停期间暂停自动消失；够远或够快就滑走，否则弹回
 *   hold     非对称长按确认：按住匀速蓄满（默认 1.2 秒）才算数；中途松开 200ms 快速退回
 */
(function () {
    'use strict';

    const SMOOTH = 'cubic-bezier(.22, 1, .36, 1)';
    const OUT = 'cubic-bezier(.23, 1, .32, 1)';
    const BOUNCY = 'cubic-bezier(.34, 1.56, .64, 1)';
    const SHAKE = 'cubic-bezier(.36, .07, .19, .97)';
    const reduced = () => document.documentElement.dataset.motion === 'reduced';
    const live = (el) => typeof el.animate === 'function' && !reduced();
    const span = (cls, text) => {
        const s = document.createElement('span');
        if (cls) s.className = cls;
        if (text != null) s.textContent = text;
        return s;
    };
    const hide = (el) => el.setAttribute('aria-hidden', 'true');

    /* ---------------- 3D 滚筒数字 ---------------- */

    const segments = (text) => String(text).match(/\d+|\D+/g) || [];
    const isRun = (seg) => /^\d/.test(seg);
    // 只有“数字段的位置一样、文字段一字不差”才逐位翻转
    const sameShape = (a, b) => a.length === b.length && a.every((s, i) => isRun(s) === isRun(b[i]) && (isRun(s) || s === b[i]));
    const slot = (c) => { const s = span('dg'); s.appendChild(span('d', c)); return s; };

    // 读屏读 .visually-hidden 里的完整文字；看得见的那一层逐位排开，翻转途中新旧数字同时在场也不会被读两遍
    function paintRoll(el, text) {
        const shown = span('roll-shown');
        hide(shown);
        segments(text).forEach((seg) => {
            if (!isRun(seg)) { shown.appendChild(document.createTextNode(seg)); return; }
            const run = shown.appendChild(span('roll-run'));
            for (const c of seg) run.appendChild(slot(c));
        });
        el.replaceChildren(span('visually-hidden', text), shown);
    }

    // flat：卡片里的页码只上下平移，不做 3D 翻转、不加模糊
    function digitIn(d, up, flat) {
        const from = flat ? { transform: `translateY(${up ? 70 : -70}%)`, opacity: 0 }
            : { transform: `translateY(${up ? 62 : -62}%) rotateX(${up ? -80 : 80}deg) scale(.92)`, filter: 'blur(2px)', opacity: 0 };
        const frames = flat ? [from, { transform: 'none', opacity: 1 }]
            : [from, { transform: 'translateY(-3%) rotateX(6deg) scale(1.03)', filter: 'blur(0px)', opacity: 1, offset: 0.68 }, { transform: 'none', filter: 'blur(0px)', opacity: 1 }];
        d.animate(frames, { duration: flat ? 380 : 560, easing: SMOOTH });
    }
    function digitOut(d, up, flat) {
        if (!d) return;
        d.classList.add('out');
        const to = flat ? { transform: `translateY(${up ? -70 : 70}%)`, opacity: 0 }
            : { transform: `translateY(${up ? -62 : 62}%) rotateX(${up ? 80 : -80}deg) scale(.92)`, filter: 'blur(2px)', opacity: 0 };
        d.animate([flat ? { transform: 'none', opacity: 1 } : { transform: 'none', filter: 'blur(0px)', opacity: 1 }, to],
            { duration: flat ? 260 : 320, easing: SMOOTH, fill: 'forwards' }).onfinish = () => d.remove();
    }

    function rollRun(run, a, b, flat) {
        const up = Number(b) > Number(a);
        const slots = [...run.children].filter((s) => !s.classList.contains('gone'));
        for (let k = 1; k <= Math.max(a.length, b.length); k++) {
            const oc = a[a.length - k], nc = b[b.length - k], s = slots[slots.length - k];
            if (oc === nc) continue;
            if (nc === undefined) {
                s.classList.add('gone');
                const w = s.getBoundingClientRect().width;
                digitOut(s.querySelector('.d:not(.out)'), up, flat);
                s.animate([{ width: w + 'px' }, { width: '0px' }], { duration: 360, easing: SMOOTH, fill: 'forwards' }).onfinish = () => s.remove();
            } else if (oc === undefined) {
                const n = slot(nc);
                run.prepend(n);
                const w = n.getBoundingClientRect().width;
                n.animate([{ width: '0px' }, { width: w + 'px' }], { duration: 420, easing: SMOOTH });
                digitIn(n.firstChild, up, flat);
            } else {
                const d = s.appendChild(span('d', nc));
                digitOut(s.querySelector('.d:not(.out)'), up, flat);
                digitIn(d, up, flat);
            }
        }
    }

    function roll(el, value, { flat = false } = {}) {
        const next = String(value);
        const prev = el.dataset.roll;
        if (prev === next) return;
        el.dataset.roll = next;
        const a = segments(prev || ''), b = segments(next);
        // 第一次出现、清空、结构变了、减少动效：直接写字
        if (!prev || !next || !live(el) || !sameShape(a, b) || !b.some(isRun)) { el.textContent = next; return; }
        el.classList.add('roll');
        el.classList.toggle('roll-flat', flat);
        if (!el.querySelector(':scope > .roll-shown')) paintRoll(el, prev);
        el.firstChild.textContent = next;
        const runs = el.querySelectorAll(':scope > .roll-shown > .roll-run');
        let r = 0;
        a.forEach((seg, i) => {
            if (!isRun(seg)) return;
            const run = runs[r++];
            if (seg !== b[i]) rollRun(run, seg, b[i], flat);
        });
    }

    /* ---------------- 文字原地形变 + 描边打勾 ---------------- */

    const CHECK = '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.6" pathLength="1"/><path d="M5.3 8.4l1.9 1.9 3.6-3.9" pathLength="1"/></svg>';

    // 新旧文字按最长公共子序列对齐：相同的字原地不动，多出的字收窄淡出，新来的字从 0 宽度长出来
    function morph(box, next, animate) {
        const old = [...box.children].filter((c) => !c.classList.contains('out'));
        const A = old.map((c) => c.textContent), B = Array.from(next);
        const n = A.length, m = B.length;
        const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
        for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        let i = 0, j = 0, cursor = null;
        const place = (node) => { if (cursor) cursor.after(node); else box.prepend(node); cursor = node; };
        while (i < n || j < m) {
            if (i < n && j < m && A[i] === B[j]) { cursor = old[i]; i++; j++; continue; }
            if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) {
                const c = span('ch', B[j++]);
                place(c);
                if (!animate) continue;
                const w = c.getBoundingClientRect().width;
                c.animate([{ width: '0px', opacity: 0, filter: 'blur(2px)', transform: 'translateY(.2em) scale(.9)' },
                    { width: w + 'px', opacity: 1, filter: 'blur(0px)', transform: 'none' }], { duration: 420, easing: SMOOTH });
            } else {
                const c = old[i++];
                if (!animate) { c.remove(); continue; }
                cursor = c;
                c.classList.add('out');
                const w = c.getBoundingClientRect().width;
                c.animate([{ width: w + 'px', opacity: 1, filter: 'blur(0px)', transform: 'none' },
                    { width: '0px', opacity: 0, filter: 'blur(2px)', transform: 'translateY(-.2em) scale(.9)' }], { duration: 300, easing: SMOOTH, fill: 'forwards' }).onfinish = () => c.remove();
            }
        }
    }

    function saved(btn, { text = '已保存', hold = 1500 } = {}) {
        const current = btn._saved;
        if (current && !current.reverting) {
            clearTimeout(current.timer);
            current.timer = setTimeout(current.revert, hold);
            return current.promise;
        }
        if (current) current.finish();
        const label = btn.textContent;
        const ok = span('okc');
        ok.innerHTML = CHECK;
        hide(ok);
        const box = span('morph');
        hide(box);
        for (const c of label) box.appendChild(span('ch', c));
        const said = span('visually-hidden', text);
        btn.replaceChildren(ok, box, said);
        btn.dataset.saved = '1';
        const animate = live(btn);
        morph(box, text, animate);
        // 下一帧再点亮，勾的描边才有过渡可播
        if (animate) requestAnimationFrame(() => ok.classList.add('on'));
        else ok.classList.add('on');
        let resolve;
        const state = { promise: new Promise((r) => { resolve = r; }), reverting: false };
        state.finish = () => {
            clearTimeout(state.timer);
            clearTimeout(state.cleanup);
            if (btn._saved !== state) return;
            btn._saved = null;
            if (btn.contains(box)) btn.textContent = label;
            delete btn.dataset.saved;
        };
        state.revert = () => {
            state.reverting = true;
            resolve();
            // 这期间按钮文字被页面换掉了：以页面为准，不再还原
            if (!btn.contains(box)) { state.finish(); return; }
            ok.classList.remove('on');
            said.textContent = label;
            const back = live(btn);
            morph(box, label, back);
            state.cleanup = setTimeout(state.finish, back ? 460 : 0);
        };
        state.timer = setTimeout(state.revert, hold);
        btn._saved = state;
        return state.promise;
    }

    /* ---------------- 校验失败轻颤 ---------------- */

    function shake(el) {
        if (!live(el)) return;
        if (el._shake) el._shake.cancel();
        // 用独立的 translate 属性，不和元素自己的 transform 打架
        el._shake = el.animate([
            { translate: '0 0', easing: SHAKE },
            { translate: '-7px 0', easing: SHAKE, offset: 0.18 },
            { translate: '6px 0', easing: SHAKE, offset: 0.42 },
            { translate: '-3px 0', easing: SHAKE, offset: 0.68 },
            { translate: '0 0' }
        ], { duration: 440 });
    }

    /* ---------------- 搜索框溶解清空 ---------------- */

    function dissolve(input) {
        const value = input.value, host = input.parentElement;
        if (!value || !host || !live(input)) return;
        const cs = getComputedStyle(input);
        const pad = parseFloat(cs.paddingLeft) || 0;
        const layer = span('dissolve');
        hide(layer);
        Object.assign(layer.style, {
            left: (input.offsetLeft + pad) + 'px', top: input.offsetTop + 'px', height: input.offsetHeight + 'px',
            width: Math.max(0, input.clientWidth - pad) + 'px', font: cs.font, letterSpacing: cs.letterSpacing, color: cs.color
        });
        const inner = layer.appendChild(span());
        inner.style.marginLeft = -input.scrollLeft + 'px';
        Array.from(value).slice(0, 80).forEach((c) => inner.appendChild(span(null, c)));
        host.appendChild(layer);
        host.classList.add('is-dissolving');
        let seed = value.length * 97 + 13;
        const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
        let last = null;
        [...inner.children].forEach((c, i) => {
            const x = ((rand() - 0.5) * 8).toFixed(1), y = (9 + rand() * 9).toFixed(1), r = ((rand() - 0.5) * 26).toFixed(0);
            last = c.animate([{ transform: 'none', filter: 'blur(0px)', opacity: 1 },
                { transform: `translate(${x}px, ${y}px) rotate(${r}deg) scale(.88)`, filter: 'blur(3px)', opacity: 0 }],
            { duration: 460, delay: Math.min(i, 24) * 18, easing: 'cubic-bezier(.4, 0, .6, 1)', fill: 'forwards' });
        });
        last.onfinish = () => { layer.remove(); if (!host.querySelector('.dissolve')) host.classList.remove('is-dissolving'); };
    }

    /* ---------------- 状态文字换行 ---------------- */

    function swapLine(line, text) {
        const old = [...line.children].filter((c) => !c.classList.contains('out'));
        if (old.length === 1 && old[0].textContent === text) return;
        const next = span(null, text);
        if (!live(line)) { line.replaceChildren(next); return; }
        line.appendChild(next);
        old.forEach((o) => {
            o.classList.add('out');
            hide(o);
            o.animate([{ opacity: 1, transform: 'none', filter: 'blur(0px)' }, { opacity: 0, transform: 'translateY(-60%)', filter: 'blur(2px)' }],
                { duration: 220, easing: OUT, fill: 'forwards' }).onfinish = () => o.remove();
        });
        next.animate([{ opacity: 0, transform: 'translateY(60%)', filter: 'blur(2px)' }, { opacity: 1, transform: 'none', filter: 'blur(0px)' }],
            { duration: 340, easing: SMOOTH });
    }

    /* ---------------- 可划走的提示条 ---------------- */

    // 往回拉的方向越拉越费力（橡皮筋）
    const rubber = (over, dim = 120, c = 0.55) => (over * dim * c) / (dim + c * Math.abs(over));

    function bindToast(el) {
        const t = { timer: 0, remaining: 0, since: 0, hover: false, drag: null, anim: null, swiping: false, gen: 0 };
        const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
        t.stopAnim = () => {
            if (t.anim) {
                const anim = t.anim;
                t.anim = null;
                anim.onfinish = null;
                if (typeof anim.cancel === 'function') anim.cancel();
            }
            t.swiping = false;
            el.style.pointerEvents = '';
        };
        t.close = () => {
            t.gen++;
            t.stopAnim();
            clearTimeout(t.timer);
            t.timer = 0;
            el.hidden = true;
            const done = t.onHide;
            t.onHide = null;
            if (done) done();
        };
        t.arm = (ms) => {
            clearTimeout(t.timer);
            t.timer = 0;
            t.remaining = ms;
            t.resume();
        };
        t.pause = () => {
            if (!t.timer) return;
            clearTimeout(t.timer);
            t.timer = 0;
            t.remaining = Math.max(800, t.remaining - (now() - t.since));
        };
        t.resume = () => {
            if (el.hidden || t.timer || t.hover || t.drag) return;
            t.since = now();
            t.timer = setTimeout(t.close, t.remaining);
        };
        t.clear = () => { el.style.translate = ''; el.style.opacity = ''; el.style.transition = ''; el.style.pointerEvents = ''; };
        if (typeof el.addEventListener !== 'function') return t;
        el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'touch') return; t.hover = true; t.pause(); });
        el.addEventListener('pointerleave', () => { t.hover = false; t.resume(); });
        el.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || el.hidden || t.swiping || (e.target.closest && e.target.closest('button, a'))) return;
            t.stopAnim();
            t.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, at: now(), axis: null, d: 0 };
            try { el.setPointerCapture(e.pointerId); } catch (err) { /* 指针已经松开 */ }
            t.pause();
            el.style.transition = 'none';
        });
        el.addEventListener('pointermove', (e) => {
            const g = t.drag;
            if (!g || e.pointerId !== g.id) return;
            const dx = e.clientX - g.x, dy = e.clientY - g.y;
            if (!g.axis) {
                if (Math.hypot(dx, dy) < 3) return;
                g.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
            }
            const raw = g.axis === 'x' ? dx : dy;
            g.d = raw >= 0 ? raw : -rubber(-raw);
            el.style.translate = g.axis === 'x' ? `${g.d}px 0` : `0 ${g.d}px`;
            el.style.opacity = String(1 - Math.min(0.45, Math.max(0, g.d / 320)));
        });
        const release = (e, cancelled) => {
            const g = t.drag;
            if (!g || e.pointerId !== g.id) return;
            t.drag = null;
            const speed = Math.abs(g.d) / Math.max(1, now() - g.at);
            const from = { translate: el.style.translate || '0 0', opacity: el.style.opacity || '1' };
            if (!cancelled && g.axis && g.d > 0 && (g.d >= 45 || speed > 0.11)) {
                const far = g.axis === 'x' ? `${el.offsetWidth + 40}px 0` : `0 ${el.offsetHeight + 60}px`;
                const done = () => { t.close(); t.clear(); };
                if (!live(el)) { done(); return; }
                const gen = t.gen;
                t.swiping = true;
                el.style.pointerEvents = 'none';
                const anim = el.animate([from, { translate: far, opacity: 0 }], { duration: 220, easing: OUT, fill: 'forwards' });
                t.anim = anim;
                anim.onfinish = () => {
                    if (t.gen !== gen || t.anim !== anim) return;
                    t.anim = null;
                    t.swiping = false;
                    done();
                    if (typeof anim.cancel === 'function') anim.cancel();
                };
                return;
            }
            const settle = () => { t.clear(); t.resume(); };
            if (!live(el) || !g.axis) { settle(); return; }
            const gen = t.gen;
            const anim = el.animate([from, { translate: '0 0', opacity: 1 }], { duration: 450, easing: BOUNCY });
            t.anim = anim;
            anim.onfinish = () => {
                if (t.gen !== gen || t.anim !== anim) return;
                t.anim = null;
                settle();
            };
            el.style.translate = '0 0';
            el.style.opacity = '1';
        };
        el.addEventListener('pointerup', (e) => release(e, false));
        el.addEventListener('pointercancel', (e) => release(e, true));
        return t;
    }

    // onHide：这一条提示消失时（到时、被划走）调用一次；被下一条顶替时不调用
    function toast(el, text, ms, onHide = null) {
        const t = el._toast || (el._toast = bindToast(el));
        t.gen++;
        t.stopAnim();
        t.drag = null;
        t.clear();
        t.onHide = onHide;
        el.textContent = text;
        el.hidden = false;
        t.arm(ms);
    }

    /* ---------------- 非对称长按确认 ---------------- */

    function hold(btn, onDone, { ms = 1200 } = {}) {
        let progress = 0, frame = 0, pressing = false, last = 0;
        const paint = () => btn.style.setProperty('--hold', progress.toFixed(4));
        const stop = () => { cancelAnimationFrame(frame); frame = 0; };
        // 蓄力是匀速的（linear）：进度条就是“还要按多久”
        const fill = (time) => {
            progress = Math.min(1, progress + Math.max(0, time - last) / ms);
            last = time;
            paint();
            if (progress < 1) { frame = requestAnimationFrame(fill); return; }
            pressing = false;
            frame = 0;
            btn.classList.remove('is-holding');
            btn.classList.add('is-held');
            onDone();
        };
        const start = () => {
            if (pressing || btn.disabled || btn.classList.contains('is-held')) return;
            pressing = true;
            btn.classList.add('is-holding');
            stop();
            // 每次重新按下必须从 0 重新蓄满，不能继承上一次松手尚未退完的余量
            progress = 0;
            paint();
            last = performance.now();
            frame = requestAnimationFrame(fill);
        };
        // 松开得早：200ms ease-out 快速退回；减少动效时直接归零
        const end = () => {
            if (!pressing) return;
            pressing = false;
            btn.classList.remove('is-holding');
            stop();
            if (!live(btn)) { progress = 0; paint(); return; }
            const from = progress, t0 = performance.now();
            const back = (time) => {
                const x = Math.min(1, Math.max(0, (time - t0) / 200));
                progress = from * Math.pow(1 - x, 3);
                paint();
                frame = x < 1 ? requestAnimationFrame(back) : 0;
            };
            frame = requestAnimationFrame(back);
        };
        const isKey = (e) => e.key === ' ' || e.key === 'Enter';
        btn.classList.add('hold');
        btn.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            try { btn.setPointerCapture(e.pointerId); } catch (err) { /* 同上 */ }
            start();
        });
        btn.addEventListener('pointerup', end);
        btn.addEventListener('pointercancel', end);
        btn.addEventListener('lostpointercapture', end);
        btn.addEventListener('blur', end);
        // 键盘：按住空格或回车同样蓄力；拦下默认动作，避免一按就触发 click
        btn.addEventListener('keydown', (e) => { if (!isKey(e)) return; e.preventDefault(); if (!e.repeat) start(); });
        btn.addEventListener('keyup', (e) => { if (!isKey(e)) return; e.preventDefault(); end(); });
        btn.addEventListener('contextmenu', (e) => e.preventDefault());
        paint();
        return {
            reset() { stop(); pressing = false; progress = 0; paint(); btn.classList.remove('is-holding', 'is-held'); }
        };
    }

    // rubberband：苹果式橡皮筋（越拉越费力），手机端的抽屉和提示条也用这一条曲线
    window.CMotion = { reduced, roll, saved, shake, dissolve, swapLine, toast, hold, rubberband: rubber, _internal: { segments, sameShape, morph, rubber } };
})();
