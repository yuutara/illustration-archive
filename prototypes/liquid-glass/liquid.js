/*
 * 液态玻璃（原型）：材质三档 + 一套动效。浏览器里是 window.Liquid，依赖 spring.js。
 *
 * 材质（最近一个带 data-glass 的祖先；主原型只在 html 上设，对照页每列各设一档）
 *   frosted        磨砂：只有模糊 + 亮度夹带 + 底色，没有透镜。
 *   liquid         液态（Q6′ 定稿 = 原“液态·强”）：几乎不模糊（1px），边缘 20px 斜面、最大内取 24px、中心放大 10%，
 *                  RGB 三通道错开 ±18%（色散），边缘底色只剩 10%；按压形变 ×1.6。
 *   liquid-medium  液态·中（未选，只留给 lab/liquid.html 做历史对照）：模糊 4px、斜面 14px、内取 14px、放大 5%、无色散、边缘 35%。
 *   solid          实色：系统“降低透明度”或用户选择。
 *   为什么上一版看着像磨砂：透镜排在模糊前面（折射被模糊抹掉），整块又铺着约 .6 的乳白底色把斜面盖住了。
 *   现在：模糊在前、折射在后；底色分“边缘一圈（薄）+ 内缩的芯（足）”，字只落在芯里，芯的 α 就是护栏算出来的，
 *   所以“对比度 ≥ 4.6”不受透镜和薄边影响（护栏是逐像素压亮度，与模糊多少无关）。
 *   只有 Chromium（WebView2）认 backdrop-filter 里的 url(#svg 滤镜)；Safari / Firefox 上透镜整条声明失效，退回同一个 α 的磨砂。
 *
 * 动效（只动 transform 与 opacity；静止时零开销，没有常驻 rAF）
 *   press    按下：玻璃胶囊横向鼓、纵向压（液态），其它按钮等比缩到 .96；松手用“灵动”弹簧回弹，可打断。
 *            液态下按住拖离，胶囊被橡皮筋拖出最多 8px 并顺势拉长，松手像凝胶一样弹回；在按钮外松手不触发点击。
 *   travel   选中项：分段控件 / 顶栏导航 / Inspector 标签的选中底是一块会滑行的胶囊，速度越快拉得越长、越扁；
 *            液态下另有一片透镜跟着滑，经过的字被放大、弯折，停稳后淡出。
 *   grow     浮层从触发它的按钮长出来：位移一根弹簧、尺寸另一根带回弹的弹簧（落点略超再收回），内容稍晚淡入；关闭时缩回按钮；中途反悔从当前速度接着走。
 *   cascade  进入页面时顶部胶囊和首屏作品依次轻快弹出。
 *   switch   开关的圆钮滑过时鼓起、拉长，停下复原。
 */
(function (root) {
    'use strict';
    const S = root.Spring, doc = root.document, html = doc.documentElement;
    const svgNS = 'http://www.w3.org/2000/svg';

    // 透镜几何在这里；模糊、边缘底色、光边强度在 liquid.css（[data-glass] 上的 --lq-blur / --lq-edge / --lq-spec），两处数值要一致
    const LEVELS = {
        frosted: null,
        liquid: { label: '液态', blur: 1, rim: 20, depth: 24, mag: 0.1, disp: 0.18, edge: 0.1, squish: 1.6 },
        'liquid-medium': { label: '液态·中（未选）', blur: 4, rim: 14, depth: 14, mag: 0.05, disp: 0, edge: 0.35, squish: 1 }
    };
    const level = (n) => ((n && n.closest && n.closest('[data-glass]')) || html).dataset.glass || 'frosted';
    const isLiquid = (n) => level(n).startsWith('liquid');
    const reduced = () => html.dataset.motion === 'reduced';

    /* ===================== 弹簧 → CSS 变量（给 CSS transition / animation 用同一套手感） ===================== */
    const SPRINGS = {
        snappy: S.PRESETS.snappy, smooth: S.PRESETS.smooth, lively: S.PRESETS.lively,
        press: { response: 0.2, damping: 0.92 },          // 按下：快、不回弹
        release: { response: 0.42, damping: 0.62 },       // 松手：明显回弹一次
        travel: { response: 0.38, damping: 0.76 },        // 选中胶囊滑行
        growPos: { response: 0.32, damping: 0.86 },       // 浮层位移
        growSize: { response: 0.4, damping: 0.72 }        // 浮层尺寸：落点略超再收回
    };
    function easing(p) {
        const d = S.settle(p, 1, 0, 300), pts = [];
        for (let i = 0; i <= 40; i++) pts.push((1 - S.solve(p, 1, 0, (d * i) / 40)[0]).toFixed(4));
        return { easing: `linear(${pts.join(', ')})`, duration: Math.round(d * 1000) };
    }
    function cssSprings() {
        for (const [k, p] of Object.entries(SPRINGS)) { const e = easing(p); html.style.setProperty(`--e-${k}`, e.easing); html.style.setProperty(`--d-${k}`, e.duration + 'ms'); }
    }

    /* ===================== 透镜：位移图 + SVG 滤镜 ===================== */
    /** 圆角矩形斜面的折射位移图。边缘处往里取样（凸透镜把里面的内容推到边上），中心整体略放大。返回 data URL 与 feDisplacementMap 的 scale */
    function lensMap(w, h, radius, p) {
        const c = doc.createElement('canvas'); c.width = w; c.height = h;
        const g = c.getContext('2d'), d = g.createImageData(w, h);
        const cx = w / 2, cy = h / 2, r = Math.min(radius, cx, cy), hx = cx - r, hy = cy - r, rim = Math.max(1, Math.min(p.rim, cx, cy));
        const scale = Math.max(1, (p.depth + p.mag * Math.hypot(cx, cy)) * 2.04);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const px = x + 0.5 - cx, py = y + 0.5 - cy, qx = Math.abs(px) - hx, qy = Math.abs(py) - hy;
            const inside = -(Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r);
            let nx = 0, ny = 0;
            if (qx > 0 && qy > 0) { const l = Math.hypot(qx, qy) || 1; nx = Math.sign(px) * qx / l; ny = Math.sign(py) * qy / l; } else if (qx > qy) nx = Math.sign(px); else ny = Math.sign(py);
            const t = Math.min(1, Math.max(0, 1 - inside / rim)), m = t ** 1.8; // 斜面越靠外越陡
            const dx = -nx * p.depth * m - px * p.mag, dy = -ny * p.depth * m - py * p.mag;
            const i = (y * w + x) * 4;
            d.data[i] = Math.min(255, Math.max(0, Math.round(127.5 + (255 * dx) / scale)));
            d.data[i + 1] = Math.min(255, Math.max(0, Math.round(127.5 + (255 * dy) / scale)));
            d.data[i + 2] = 128; d.data[i + 3] = 255;
        }
        g.putImageData(d, 0, 0);
        return { url: c.toDataURL(), scale };
    }
    const KEEP = { R: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0', G: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0', B: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0' };
    let defs = null, lensN = 0;
    function defsEl() {
        if (defs) return defs;
        const svg = doc.createElementNS(svgNS, 'svg'); svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.setAttribute('aria-hidden', 'true');
        svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
        defs = doc.createElementNS(svgNS, 'defs'); svg.append(defs); doc.body.append(svg); return defs;
    }
    const el = (tag, attrs) => { const n = doc.createElementNS(svgNS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
    /** 按元素尺寸和档位（重新）生成它自己的滤镜；色散档用三张位移图分别取 R / G / B 再相加 */
    function writeFilter(f, w, h, radius, p) {
        const map = lensMap(w, h, radius, p);
        f.replaceChildren();
        for (const k of ['x', 'y']) f.setAttribute(k, '0');
        f.setAttribute('width', w); f.setAttribute('height', h);
        f.append(el('feImage', { href: map.url, x: 0, y: 0, width: w, height: h, preserveAspectRatio: 'none', result: 'map' }));
        if (!p.disp) { f.append(el('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: map.scale.toFixed(2), xChannelSelector: 'R', yChannelSelector: 'G' })); return; }
        [['R', 1 + p.disp], ['G', 1], ['B', 1 - p.disp]].forEach(([ch, k]) => {
            f.append(el('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: (map.scale * k).toFixed(2), xChannelSelector: 'R', yChannelSelector: 'G', result: 'd' + ch }));
            f.append(el('feColorMatrix', { in: 'd' + ch, type: 'matrix', values: KEEP[ch], result: 'c' + ch }));
        });
        f.append(el('feComposite', { in: 'cR', in2: 'cG', operator: 'arithmetic', k1: 0, k2: 1, k3: 1, k4: 0, result: 'rg' }));
        f.append(el('feComposite', { in: 'rg', in2: 'cB', operator: 'arithmetic', k1: 0, k2: 1, k3: 1, k4: 0 }));
    }
    function newFilter() {
        const f = el('filter', { id: 'lq-' + (++lensN), filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' });
        defsEl().append(f); return f;
    }
    const radiusOf = (node, h) => { const r = parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0; return Math.min(r, h / 2); };

    const lenses = new Set();
    /** 给一个玻璃胶囊挂透镜：尺寸变了或档位变了就重画位移图（只在那一刻算一次，静止零开销） */
    function lens(node, override) {
        const f = newFilter(), rec = { node, f, size: '', lv: '', override };
        rec.update = () => {
            const lv = level(node), p = override ? override(LEVELS[lv]) : LEVELS[lv];
            const w = Math.round(node.offsetWidth), h = Math.round(node.offsetHeight);
            if (!p || !w || !h) return;
            const key = `${w}x${h}@${lv}`; if (key === rec.size) return; rec.size = key;
            writeFilter(f, w, h, radiusOf(node, h), p);
            node.style.setProperty('--lens', `url(#${f.id})`); node.classList.add('lens-ready');
        };
        new ResizeObserver(rec.update).observe(node);
        lenses.add(rec); rec.update(); return rec;
    }
    /** 档位切换时所有透镜重画（只在切换那一刻） */
    function applyLevel() { lenses.forEach((r) => r.update()); }
    new MutationObserver(applyLevel).observe(html, { attributes: true, subtree: true, attributeFilter: ['data-glass'] });

    /* ===================== 光边：高光朝向指针，进入时沿边扫一圈 ===================== */
    let specFrame = 0, lastEv = null;
    doc.addEventListener('pointermove', (e) => {
        lastEv = e; if (specFrame) return;
        specFrame = requestAnimationFrame(() => {
            specFrame = 0; const ev = lastEv, t = ev.target.closest && ev.target.closest('.lg-lens, .lg-spec'); if (!t || !isLiquid(t)) return;
            const r = t.getBoundingClientRect(), dx = ev.clientX - (r.left + r.width / 2), dy = ev.clientY - (r.top + r.height / 2);
            t.style.setProperty('--spec-a', ((Math.atan2(dx, -dy) * 180) / Math.PI).toFixed(1) + 'deg');
            t.style.setProperty('--mx', `${ev.clientX - r.left}px`); t.style.setProperty('--my', `${ev.clientY - r.top}px`);
        });
    }, { passive: true });
    function sweep(node) { if (!isLiquid(node) || reduced()) return; node.classList.remove('lq-sweep'); void node.offsetWidth; node.classList.add('lq-sweep'); }
    doc.addEventListener('pointerover', (e) => {
        const t = e.target.closest && e.target.closest('.lg-lens, .lg-spec'); if (!t || (e.relatedTarget && t.contains(e.relatedTarget))) return; sweep(t);
    });
    doc.addEventListener('pointerout', (e) => {
        const t = e.target.closest && e.target.closest('.lg-lens, .lg-spec'); if (!t || (e.relatedTarget && t.contains(e.relatedTarget))) return; t.style.removeProperty('--spec-a');
    });

    /* ===================== 按下 / 拉拽 ===================== */
    const scaleA = new WeakMap(), moveA = new WeakMap();
    const scaler = (n) => { let a = scaleA.get(n); if (!a) { a = S.animator(n, { sx: 1, sy: 1 }); scaleA.set(n, a); } return a; };
    const mover = (n) => { let a = moveA.get(n); if (!a) { a = S.animator(n, { x: 0, y: 0 }); moveA.set(n, a); } return a; };
    const PRESS_SKIP = '.menu-item, .piece-img, .lq-switch, #panel button, [data-nopress]';
    let held = null;
    function pressTarget(n) {
        const b = n.closest && n.closest('button, [role="button"], .lq-press'); if (!b || b.disabled || b.matches(PRESS_SKIP)) return null; return b;
    }
    function onDown(e) {
        if (e.button !== 0 || reduced()) return;
        const b = pressTarget(e.target); if (!b) return;
        // 独立的玻璃胶囊（返回钮、翻页钮）整体形变；工具条里的按钮自己缩一点，整条工具条跟着鼓一下（只限 chrome 档，浮层和面板不鼓）
        const liquid = isLiquid(b), r = b.getBoundingClientRect(), capsule = b.classList.contains('lg'), group = !capsule && b.closest('.lg-chrome');
        let to = { sx: 0.96, sy: 0.96 };
        if (capsule && liquid) { const k = LEVELS[level(b)].squish; to = { sx: 1 + (5 * k) / r.width, sy: 1 - (3 * k) / r.height }; }
        else if (group) to = { sx: 0.95, sy: 0.95 };
        scaler(b).to(to, { spring: SPRINGS.press });
        let g = null;
        if (group && liquid) { const gr = group.getBoundingClientRect(); g = group; scaler(g).to({ sx: 1 + 4 / gr.width, sy: 1 + 2 / gr.height }, { spring: SPRINGS.press }); }
        held = { b, g, to, x0: e.clientX, y0: e.clientY, w: r.width, h: r.height, pull: liquid && b.hasAttribute('data-pull') };
    }
    function onMove(e) {
        if (!held || !held.pull) return;
        const dx = e.clientX - held.x0, dy = e.clientY - held.y0, tx = 8 * Math.tanh(dx / 48), ty = 8 * Math.tanh(dy / 48);
        mover(held.b).set({ x: tx, y: ty });
        // 顺着拉的方向拉长、横向变细
        scaler(held.b).set({ sx: held.to.sx * (1 + Math.abs(tx) / held.w * 0.9 - Math.abs(ty) / held.h * 0.25), sy: held.to.sy * (1 + Math.abs(ty) / held.h * 0.9 - Math.abs(tx) / held.w * 0.25) });
    }
    function onUp() {
        if (!held) return; const { b, g, pull } = held; held = null;
        scaler(b).to({ sx: 1, sy: 1 }, { spring: SPRINGS.release });
        if (g) scaler(g).to({ sx: 1, sy: 1 }, { spring: SPRINGS.release });
        if (pull) mover(b).to({ x: 0, y: 0 }, { spring: SPRINGS.release });
        if (b.classList.contains('lg')) sweep(b);
    }
    doc.addEventListener('pointerdown', onDown, true);
    doc.addEventListener('pointermove', onMove, { passive: true });
    doc.addEventListener('pointerup', onUp); doc.addEventListener('pointercancel', onUp);

    /* ===================== 选中胶囊滑行（travel） ===================== */
    /**
     * container 里 selected 选择器选中的那一项，底下垫一块 .lq-ind；选中变化时它从当前位置、当前速度滑过去。
     * 位置 x 和宽度 w 各走一根弹簧（解析解），速度越快拉得越长、越扁；关键帧交给 WAAPI（合成线程）。
     * 液态下 .lq-lens 跟着走：它在字的上面，透过它看到的字被放大、弯折，停稳后淡出。
     */
    function travel(container, selected) {
        if (container._travel) return container._travel;
        const ind = doc.createElement('span'); ind.className = 'lq-ind'; ind.setAttribute('aria-hidden', 'true');
        const lz = doc.createElement('span'); lz.className = 'lq-lens'; lz.setAttribute('aria-hidden', 'true');
        container.prepend(ind); container.append(lz); container.classList.add('lq-has-ind');
        const f = newFilter(); let lzSize = '';
        let st = null, anim = null, lanim = null;
        const spring = SPRINGS.travel;
        const at = (now) => {
            if (!st) return null;
            const t = Math.max(0, (now - st.t0) / 1000);
            if (t >= st.dur) return { x: st.x1, w: st.w1, vx: 0, vw: 0 };
            const [dx, vx] = S.solve(spring, st.dx, st.vx, t), [dw, vw] = S.solve(spring, st.dw, st.vw, t);
            return { x: st.x1 + dx, w: st.w1 + dw, vx, vw };
        };
        function go(animate) {
            const sel = container.querySelector(selected);
            if (!sel || !sel.offsetWidth) { ind.style.opacity = '0'; return; }
            const T = { x: sel.offsetLeft, y: sel.offsetTop, w: sel.offsetWidth, h: sel.offsetHeight }, now = performance.now(), cur = at(now);
            ind.style.opacity = ''; [ind, lz].forEach((n) => Object.assign(n.style, { top: T.y + 'px', height: T.h + 'px', width: T.w + 'px', left: '0px' }));
            if (anim) anim.cancel(); if (lanim) lanim.cancel();
            if (!animate || !cur || reduced() || (Math.abs(cur.x - T.x) < 0.5 && Math.abs(cur.w - T.w) < 0.5 && !cur.vx)) {
                st = { x1: T.x, w1: T.w, dx: 0, dw: 0, vx: 0, vw: 0, t0: now, dur: 0 };
                ind.style.translate = `${T.x}px 0`; ind.style.scale = '1 1'; lz.style.opacity = '0'; return;
            }
            st = { x1: T.x, w1: T.w, dx: cur.x - T.x, dw: cur.w - T.w, vx: cur.vx, vw: cur.vw, t0: now };
            st.dur = Math.max(S.settle(spring, st.dx, st.vx), S.settle(spring, st.dw, st.vw));
            const n = Math.max(12, Math.ceil(st.dur * 60)), frames = [], lframes = [];
            for (let i = 0; i <= n; i++) {
                const t = (st.dur * i) / n, [dx, vx] = S.solve(spring, st.dx, st.vx, t), [dw] = S.solve(spring, st.dw, st.vw, t);
                const w = T.w + dw, stretch = 1 + Math.min(0.32, Math.abs(vx) / 2400), sy = 1 - Math.min(0.16, Math.abs(vx) / 4800);
                const vw = w * stretch, x = T.x + dx - (vw - w) / 2;
                frames.push({ translate: `${x.toFixed(2)}px 0`, scale: `${(vw / T.w).toFixed(4)} ${sy.toFixed(4)}` });
                lframes.push({ translate: `${x.toFixed(2)}px 0`, scale: `${(vw / T.w).toFixed(4)} ${sy.toFixed(4)}`, opacity: i === n ? 0 : Math.min(1, Math.abs(vx) / 260 + (i < n * 0.6 ? 0.35 : 0)).toFixed(3) });
            }
            anim = ind.animate(frames, { duration: st.dur * 1000, easing: 'linear', fill: 'forwards' }); anim.startTime = now;
            if (isLiquid(container)) {
                const lv = level(container), key = `${T.w}x${T.h}@${lv}`;
                if (key !== lzSize) { lzSize = key; writeFilter(f, T.w, T.h, radiusOf(sel, T.h), { rim: Math.min(8, T.h / 2), depth: 5, mag: 0.16, disp: LEVELS[lv].disp }); lz.style.setProperty('--lens', `url(#${f.id})`); }
                lanim = lz.animate(lframes, { duration: st.dur * 1000, easing: 'linear', fill: 'forwards' }); lanim.startTime = now;
            }
        }
        new MutationObserver(() => go(true)).observe(container, { attributes: true, subtree: true, attributeFilter: ['aria-current', 'aria-pressed', 'aria-selected'] });
        new ResizeObserver(() => go(false)).observe(container);
        go(false);
        return (container._travel = { go });
    }

    /* ===================== 开关（switch） ===================== */
    function toggle(btn, onChange) {
        const knob = btn.querySelector('.knob'); let st = null, anim = null; const spring = SPRINGS.lively;
        const span = () => btn.clientWidth - knob.offsetWidth - 2 * knob.offsetLeft;
        const at = (now) => { if (!st) return null; const t = (now - st.t0) / 1000; if (t >= st.dur) return { x: st.x1, v: 0 }; const [d, v] = S.solve(spring, st.d, st.v, t); return { x: st.x1 + d, v }; };
        function place(animate) {
            const on = btn.getAttribute('aria-checked') === 'true', x1 = on ? span() : 0, now = performance.now(), cur = at(now);
            if (anim) anim.cancel();
            if (!animate || !cur || reduced()) { st = { x1, d: 0, v: 0, t0: now, dur: 0 }; knob.style.translate = `${x1}px 0`; knob.style.scale = ''; return; }
            st = { x1, d: cur.x - x1, v: cur.v, t0: now }; st.dur = S.settle(spring, st.d, st.v);
            const n = Math.max(12, Math.ceil(st.dur * 60)), frames = [], w = knob.offsetWidth;
            for (let i = 0; i <= n; i++) {
                const [d, v] = S.solve(spring, st.d, st.v, (st.dur * i) / n), sw = 1 + Math.min(0.5, Math.abs(v) / 700), sh = 1 + Math.min(0.12, Math.abs(v) / 2600);
                frames.push({ translate: `${(x1 + d - (w * (sw - 1)) / 2).toFixed(2)}px 0`, scale: `${sw.toFixed(4)} ${sh.toFixed(4)}` });
            }
            anim = knob.animate(frames, { duration: st.dur * 1000, easing: 'linear', fill: 'forwards' }); anim.startTime = now;
            btn.classList.toggle('lq-moving', true); clearTimeout(btn._t); btn._t = setTimeout(() => btn.classList.remove('lq-moving'), st.dur * 700);
        }
        btn.addEventListener('click', () => { const on = btn.getAttribute('aria-checked') !== 'true'; btn.setAttribute('aria-checked', String(on)); place(true); if (onChange) onChange(on); });
        new ResizeObserver(() => place(false)).observe(btn);
        return { place };
    }

    /* ===================== 浮层从按钮长出来（grow）/ 缩回 ===================== */
    /**
     * node 已经放在最终位置；from 是触发它的按钮的矩形（或一个点）。返回 { close(toRect) → Promise, reopen() }。
     * 两根弹簧：位移（利落）+ 尺寸（略带回弹：落点稍超再收回）；内容晚 40ms 淡入并从 1.04 收到 1。
     */
    function grow(node, from, content) {
        const M = node.getBoundingClientRect();
        const start = (r) => (r.width != null
            ? { x: r.left - M.left, y: r.top - M.top, sx: Math.max(0.12, r.width / M.width), sy: Math.max(0.12, r.height / M.height) }
            : { x: r.x - M.left, y: r.y - M.top, sx: 0.3, sy: 0.3 });
        node.style.transformOrigin = '0 0';
        const s0 = start(from), pos = S.animator(node, { x: s0.x, y: s0.y, o: 0.35 }), size = S.animator(node, { sx: s0.sx, sy: s0.sy });
        const show = () => {
            pos.to({ x: 0, y: 0, o: 1 }, { spring: SPRINGS.growPos }); size.to({ sx: 1, sy: 1 }, { spring: SPRINGS.growSize });
            if (content) { content.getAnimations().forEach((a) => a.cancel()); const e = easing(SPRINGS.smooth); content.animate([{ opacity: 0, scale: '1.04' }, { opacity: 1, scale: '1' }], { duration: e.duration, easing: e.easing, delay: 40, fill: 'backwards' }); }
        };
        show();
        return {
            reopen: show,
            close(to) {
                const t = start(to || from);
                if (content) { content.getAnimations().forEach((a) => a.cancel()); content.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, easing: 'ease-out', fill: 'forwards' }); }
                return Promise.all([pos.to({ x: t.x, y: t.y, o: 0 }, { spring: SPRINGS.growPos }), size.to({ sx: t.sx, sy: t.sy }, { spring: SPRINGS.growPos })]);
            }
        };
    }

    /* ===================== 依次弹出（cascade） ===================== */
    function cascade(nodes, { from = { translate: '0 10px', scale: '.97', opacity: 0 }, delay = 0, step = 18, spring = SPRINGS.lively, max = 24 } = {}) {
        if (reduced()) return;
        const e = easing(spring);
        nodes.slice(0, max).forEach((n, i) => {
            n.getAnimations().filter((a) => a.id === 'cascade').forEach((a) => a.cancel());
            const a = n.animate([from, { translate: '0 0', scale: '1', opacity: 1 }], { duration: e.duration, easing: e.easing, delay: delay + i * step, fill: 'backwards' }); a.id = 'cascade';
        });
    }

    cssSprings();
    root.Liquid = { LEVELS, SPRINGS, easing, lens, applyLevel, travel, toggle, grow, cascade, sweep, level, isLiquid, lensMap, writeFilter };
})(window);
