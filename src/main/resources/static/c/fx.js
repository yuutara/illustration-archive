/*
 * C 图库 · 动效与材质层（来自 prototypes/desktop-ui/b-gallery/fx.js，已验收的交互原样保留）
 * 通过 c-gallery.js 的可选挂钩（window.GalleryFx）介入：循环牌堆、拖动浏览、卡片牵引、整组层级、看图器飞入飞出。
 * 与原型的区别只有一处：设置固定为验收时的组合，没有实验面板，也不读写本机存储；玻璃折射关闭（不让作品颜色被放大）。
 */
(function () {
    'use strict';

    const api = window.GalleryApi;
    if (!api) return;
    const Deck = window.DeckModel;
    const root = document.documentElement;
    const $ = (id) => document.getElementById(id);

    const SNAPPY = getComputedStyle(root).getPropertyValue('--fx-snappy').trim() || 'ease-out';
    const BOUNCY = getComputedStyle(root).getPropertyValue('--fx-bouncy').trim() || 'ease-out';
    const GENTLE = getComputedStyle(root).getPropertyValue('--fx-gentle').trim() || 'ease-out';

    const AREAS = [
        ['press', '按压反馈', '按下微缩、松开按弹簧回弹；墨色按钮加一道釉面高光'],
        ['select', '选择反馈', '勾选圆点弹出、描边展开；全选时按位置依次点亮'],
        ['bar', '批量操作条', '从底部弹起；计数跳动；悬停高亮在按钮间滑动'],
        ['popover', '浮层与提示', '从触发按钮的位置展开；亚克力材质；对话框加烟雾遮罩'],
        ['wall', '作品墙', '筛选、换密度时作品滑到新位置；主色占位后渐显；悬停投影取作品色'],
        ['stack', '多页叠卡与滑动换页', '多图作品是一叠循环的牌，角标显示当前页；按住左右拖动连续翻看，向左是后一页，向右是前一页，松手时落定'],
        ['tether', '卡片牵引', '按住卡片侧向短拉：卡片离开原位、倾斜抬起，越远越费力，松手平稳归位'],
        ['drag', '拖动浏览', '按住空白处或纵向拖动：图库 1:1 跟手滚动，松手顺势滑一段'],
        ['viewer', '看图器', '从缩略图放大进入、缩回退出；翻页滑入；工具栏成为浮动胶囊'],
        ['masthead', '顶栏材质', '滚动时顶栏半透明模糊，作品从下方透出']
    ];
    const EXTRAS = [
        ['refract', '玻璃折射', '液态玻璃边缘按透镜折射背后的画面（仅 Chromium 内核）'],
        ['sheen', '光泽与微倾', '悬停作品时，一道柔光随鼠标移动，画作朝鼠标方向轻轻倾斜'],
        ['inertia', '松手惯性（实验）', '放大后拖动图片，松手继续滑行一小段']
    ];
    const KEY = 'ia-proto-fx-v1';
    const DEFAULTS = {
        version: 'on',
        areas: Object.fromEntries(AREAS.map(([k]) => [k, true])),
        material: 'glass', refract: true, sheen: false, inertia: false, reduce: false
    };

    // 正式页面：固定为验收组合，不读本机存储
    const LOCKED = true;
    const LOCKED_CFG = { ...DEFAULTS, refract: false, sheen: true };

    function load() {
        if (LOCKED) return structuredClone(LOCKED_CFG);
        try {
            const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
            if (saved) return { ...DEFAULTS, ...saved, areas: { ...DEFAULTS.areas, ...saved.areas } };
        } catch (e) { /* 隐私模式等情况下没有存储，使用默认值 */ }
        return structuredClone(DEFAULTS);
    }
    function save() {
        if (LOCKED) return;
        try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) { /* 同上 */ }
    }

    let cfg = load();
    const has = (k) => root.classList.contains('fx-' + k);
    const systemReduce = matchMedia('(prefers-reduced-motion: reduce)');
    const reduced = () => systemReduce.matches || root.classList.contains('fx-reduce');

    function apply() {
        const on = cfg.version === 'on';
        root.classList.toggle('fx-on', on);
        AREAS.forEach(([k]) => root.classList.toggle('fx-' + k, on && !!cfg.areas[k]));
        ['solid', 'acrylic', 'glass'].forEach((m) => root.classList.toggle('fx-mat-' + m, on && cfg.material === m));
        root.classList.toggle('fx-refract', on && cfg.refract && cfg.material === 'glass');
        root.classList.toggle('fx-sheen', on && cfg.sheen);
        root.classList.toggle('fx-inertia', on && cfg.inertia);
        root.classList.toggle('fx-reduce', cfg.reduce);
        if (!on) { settleOpening(); settleClosing(); stopInertia(); stopFling(); }
        snapPulls();
        save();
        syncPanel();
        tagWall();
        placeIndicators(true);
        lenses.forEach((l) => l.update());
    }

    /* ---------------- 作品墙：FLIP 重排、主色占位、渐显 ---------------- */

    function tagWall(fresh = null) {
        const tag = (fig, id) => {
            const w = window.Archive.get(id);
            if (!w) return;
            if (!fig.style.getPropertyValue('--fx-tone')) fig.style.setProperty('--fx-tone', w.pages[0].tone);
            ensureCard(fig, w);
            applyPage(fig, w);
            if (!has('wall')) return;
            const img = fig.querySelector('.piece-open img');
            if (img && !img.complete && !img.classList.contains('fx-pending')) {
                img.classList.add('fx-pending');
                const done = () => img.classList.remove('fx-pending');
                img.addEventListener('load', done, { once: true });
                img.addEventListener('error', done, { once: true });
            }
        };
        if (fresh) fresh.forEach(({ id }) => tag(api.pieces.get(id), id));
        else api.pieces.forEach(tag);
    }

    /*
     * 卡片外壳：把图片按钮、勾选、页数、编辑按钮包进 .fx-card，牵引时整张卡片一起移动；
     * 外层 .piece-media 不动，留在原位当作“卡槽”。原版下这层外壳不带任何样式，不影响布局。
     * 多图作品在卡片身后放一叠实际的页面（每页一张，不是重复封面）：静止时只露出顶牌之后的两张，换牌时整叠参与轮转。
     */
    function ensureCard(fig, work) {
        const media = fig.querySelector('.piece-media');
        if (!media) return;
        let card = media.querySelector(':scope > .fx-card');
        if (!card) {
            card = document.createElement('div');
            card.className = 'fx-card';
            card.append(...media.childNodes);
            media.appendChild(card);
        }
        if (work.pages.length > 1 && !card.querySelector('.fx-layers')) {
            const layers = document.createElement('span');
            layers.className = 'fx-layers';
            layers.setAttribute('aria-hidden', 'true');
            work.pages.forEach((page, i) => {
                const img = new Image();
                img.alt = '';
                // 同步解码：异步时这张牌第一次露出来是空的，下一帧才出现，看起来就是闪一下
                img.decoding = 'sync';
                img.draggable = false;
                img.src = page.src;
                img.dataset.page = String(i);
                layers.appendChild(img);
            });
            card.prepend(layers);
        }
    }

    function captureWall() {
        if (!has('wall') || reduced()) return null;
        const rects = new Map();
        const vh = innerHeight;
        api.pieces.forEach((fig, id) => {
            if (!fig.isConnected) return;
            const r = fig.getBoundingClientRect();
            if (r.bottom > -240 && r.top < vh + 240) rects.set(id, r);
        });
        return { rects };
    }

    // 只动画视口内的作品：大图库下也只处理一屏，滚动和筛选保持流畅
    function playWall(snap) {
        tagWall();
        if (!snap || !has('wall') || reduced()) return;
        const vh = innerHeight;
        let entering = 0;
        api.state.results.forEach((w) => {
            const fig = api.pieces.get(w.id);
            if (!fig || !fig.isConnected) return;
            fig.getAnimations().forEach((a) => a.cancel());
            const r = fig.getBoundingClientRect();
            if (r.bottom < 0 || r.top > vh) return;
            const old = snap.rects.get(w.id);
            if (old) {
                const dx = old.left - r.left, dy = old.top - r.top, s = old.width / r.width;
                if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(s - 1) < 0.01) return;
                fig.animate([
                    { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${s})` },
                    { transformOrigin: '0 0', transform: 'none' }
                ], { duration: 560, easing: GENTLE });
            } else if (snap.rects.size) {
                fig.animate([
                    { opacity: 0, transform: 'translateY(12px) scale(.98)' },
                    { opacity: 1, transform: 'none' }
                ], { duration: 420, delay: Math.min(entering++, 14) * 22, easing: SNAPPY, fill: 'backwards' });
            }
        });
    }

    // 全选：在 gallery.js 改变选中状态之前（捕获阶段）按屏幕位置写入延迟，形成由上到下的波纹
    let staggerTimer = 0;
    function prepStagger() {
        if (!has('select') || reduced()) return;
        const vh = innerHeight;
        const visible = [];
        api.state.results.forEach((w) => {
            const fig = api.pieces.get(w.id);
            if (!fig || !fig.isConnected) return;
            const r = fig.getBoundingClientRect();
            if (r.bottom > 0 && r.top < vh) visible.push([fig, r.top, r.left]);
        });
        visible.sort((a, b) => a[1] - b[1] || a[2] - b[2]);
        visible.forEach(([fig], i) => fig.style.setProperty('--fx-delay', Math.min(i * 18, 320) + 'ms'));
        clearTimeout(staggerTimer);
        staggerTimer = setTimeout(() => visible.forEach(([fig]) => fig.style.removeProperty('--fx-delay')), 1000);
    }
    document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('#bb-all')) prepStagger(); }, true);
    document.addEventListener('keydown', (e) => {
        const typing = e.target instanceof Element && e.target.matches('input, textarea, select');
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !typing && !api.state.viewer) prepStagger();
    }, true);

    /*
     * 悬停光泽与微倾（V2）：每帧最多一次，只写鼠标下那一张的画作按钮（.piece-open）和光泽点（.fx-gloss）自身的 transform；
     * 量的是不倾斜的外层（.piece-media），不写卡片或任何外层的 CSS 变量，也不建 3D 上下文（单元素 perspective()）。
     * 拖动、牵引、换牌、选择、减少动效时不倾斜；按下即拉平，按压和拖牌都从平的画作开始。光泽点悬停时才创建
     */
    let tilted = null, tiltFrame = 0, tiltEvent = null;
    function untilt() {
        cancelAnimationFrame(tiltFrame);
        tiltFrame = 0;
        if (tilted) tilted.style.transform = '';
        tilted = null;
    }
    function tiltTo(e) {
        const fig = e.target.closest && e.target.closest('.piece');
        const open = fig && fig.querySelector('.piece-open');
        if (!open || fig.classList.contains('fx-pulled') || fig.classList.contains('fx-decking')) { untilt(); return; }
        if (tilted && tilted !== open) untilt();
        let gloss = open.querySelector('.fx-gloss');
        if (!gloss) {
            gloss = document.createElement('span');
            gloss.className = 'fx-gloss';
            gloss.setAttribute('aria-hidden', 'true');
            open.appendChild(gloss);
        }
        const r = fig.querySelector('.piece-media').getBoundingClientRect();
        if (!r.width || !r.height) return;
        const x = e.clientX - r.left, y = e.clientY - r.top;
        const px = Math.min(1, Math.max(0, x / r.width)), py = Math.min(1, Math.max(0, y / r.height));
        const work = workOfFig(fig);
        const max = work && work.pages.length > 1 ? 5 : 3.5;
        gloss.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
        open.style.transform = `perspective(900px) rotateX(${((0.5 - py) * 2 * max).toFixed(2)}deg) rotateY(${((px - 0.5) * 2 * max).toFixed(2)}deg)`;
        tilted = open;
    }
    $('wall').addEventListener('pointermove', (e) => {
        if (!has('sheen') || e.pointerType !== 'mouse' || reduced() || gesture || api.state.selecting) { if (tilted) untilt(); return; }
        tiltEvent = e;
        if (tiltFrame) return;
        tiltFrame = requestAnimationFrame(() => { tiltFrame = 0; tiltTo(tiltEvent); });
    });
    $('wall').addEventListener('pointerleave', untilt);

    /* ---------------- 滑动指示：范围下划线、密度滑块、按钮间滑动的悬停底 ---------------- */

    const scopes = document.querySelector('.scopes');
    const scopeInk = document.createElement('span');
    scopeInk.className = 'fx-scope-ink';
    scopes.appendChild(scopeInk);
    const density = document.querySelector('.density');
    const densityThumb = document.createElement('span');
    densityThumb.className = 'fx-density-thumb';
    density.prepend(densityThumb);

    function slideTo(node, target, jump) {
        if (!target) return;
        if (jump) node.classList.add('no-anim');
        node.style.width = target.offsetWidth + 'px';
        node.style.transform = `translateX(${target.offsetLeft}px)`;
        if (jump) { void node.offsetWidth; node.classList.remove('no-anim'); }
    }

    function placeIndicators(jump) {
        slideTo(scopeInk, scopes.querySelector('button[aria-current="true"]'), jump);
        slideTo(densityThumb, density.querySelector('button[aria-pressed="true"]'), jump);
    }
    new MutationObserver(() => placeIndicators(false)).observe(scopes, { subtree: true, attributes: true, attributeFilter: ['aria-current'], childList: true, characterData: true });
    new MutationObserver(() => placeIndicators(false)).observe(density, { subtree: true, attributes: true, attributeFilter: ['aria-pressed'] });
    addEventListener('resize', () => placeIndicators(true));

    function glider(container, selector) {
        const g = document.createElement('span');
        g.className = 'fx-glider';
        container.prepend(g);
        const move = (btn) => {
            const c = container.getBoundingClientRect(), r = btn.getBoundingClientRect();
            const first = !g.classList.contains('is-on');
            if (first) g.classList.add('no-anim');
            g.style.width = r.width + 'px';
            g.style.height = r.height + 'px';
            g.style.transform = `translate(${r.left - c.left}px, ${r.top - c.top}px)`;
            if (first) { void g.offsetWidth; g.classList.remove('no-anim'); }
            g.classList.add('is-on');
        };
        const hide = () => g.classList.remove('is-on');
        // 只停在可以滑入的按钮上；移到“编辑”这类实色按钮、缩放读数或下拉菜单时收起，避免高亮留在上一个按钮
        container.addEventListener('pointerover', (e) => {
            const btn = e.target.closest && e.target.closest(selector);
            if (btn && container.contains(btn) && !btn.disabled && !btn.closest('.sv-menu')) move(btn);
            else hide();
        });
        container.addEventListener('pointerleave', hide);
        container.addEventListener('focusin', (e) => {
            const btn = e.target.closest && e.target.closest(selector);
            if (btn && btn.matches(':focus-visible')) move(btn);
        });
        container.addEventListener('focusout', hide);
        return hide;
    }
    const hideBarGlider = glider($('batchbar'), '.bb-btn');
    const hideToolGlider = glider(document.querySelector('.sv-top-right'), '.sv-btn:not(.sv-btn-strong)');
    // 容器被隐藏时不会收到 pointerleave：看图器关闭、退出多选时主动清掉高亮
    new MutationObserver(() => { if (api.viewer.hidden) hideToolGlider(); }).observe(api.viewer, { attributes: true, attributeFilter: ['hidden'] });
    new MutationObserver(() => { if ($('batchbar').hidden) hideBarGlider(); }).observe($('batchbar'), { attributes: true, attributeFilter: ['hidden'] });

    /* ---------------- 液态玻璃：按控件形状生成透镜位移图，作为 backdrop-filter 使用 ---------------- */

    const svgNS = 'http://www.w3.org/2000/svg';
    const defsHost = document.createElementNS(svgNS, 'svg');
    defsHost.setAttribute('width', '0');
    defsHost.setAttribute('height', '0');
    defsHost.setAttribute('aria-hidden', 'true');
    defsHost.style.position = 'absolute';
    document.body.appendChild(defsHost);

    // 圆角矩形内侧 bezel 宽度内，采样点向内偏移，越靠边偏移越大：边缘把背后的画面“弯”进来，像一块凸透镜
    function lensMap(w, h, radius, bezel) {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        const data = ctx.createImageData(w, h);
        const d = data.data;
        const cx = w / 2, cy = h / 2, hx = w / 2 - radius, hy = h / 2 - radius;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const px = x + 0.5 - cx, py = y + 0.5 - cy;
                const qx = Math.abs(px) - hx, qy = Math.abs(py) - hy;
                const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
                const sd = Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - radius;
                const inside = -sd;
                let nx = 0, ny = 0, mag = 0;
                if (inside >= 0 && inside < bezel) {
                    if (qx > 0 && qy > 0) { const l = Math.hypot(qx, qy) || 1; nx = Math.sign(px) * qx / l; ny = Math.sign(py) * qy / l; }
                    else if (qx > qy) nx = Math.sign(px);
                    else ny = Math.sign(py);
                    const t = 1 - inside / bezel;
                    mag = t * t;
                }
                const i = (y * w + x) * 4;
                d[i] = 128 - nx * mag * 127;
                d[i + 1] = 128 - ny * mag * 127;
                d[i + 2] = 128;
                d[i + 3] = 255;
            }
        }
        ctx.putImageData(data, 0, 0);
        return canvas.toDataURL();
    }

    function lens(el, id, scale) {
        const filter = document.createElementNS(svgNS, 'filter');
        filter.id = id;
        filter.setAttribute('filterUnits', 'userSpaceOnUse');
        filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
        filter.setAttribute('color-interpolation-filters', 'sRGB');
        filter.setAttribute('x', '0');
        filter.setAttribute('y', '0');
        const image = document.createElementNS(svgNS, 'feImage');
        image.setAttribute('x', '0');
        image.setAttribute('y', '0');
        image.setAttribute('preserveAspectRatio', 'none');
        image.setAttribute('result', 'map');
        const disp = document.createElementNS(svgNS, 'feDisplacementMap');
        disp.setAttribute('in', 'SourceGraphic');
        disp.setAttribute('in2', 'map');
        disp.setAttribute('scale', String(scale));
        disp.setAttribute('xChannelSelector', 'R');
        disp.setAttribute('yChannelSelector', 'G');
        filter.append(image, disp);
        defsHost.appendChild(filter);
        let size = '';
        const update = () => {
            if (!has('refract')) return;
            const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
            if (!w || !h || size === w + 'x' + h) return;
            size = w + 'x' + h;
            const radius = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || h / 2, h / 2);
            [filter, image].forEach((n) => { n.setAttribute('width', w); n.setAttribute('height', h); });
            image.setAttribute('href', lensMap(w, h, radius, Math.min(h / 2, 16)));
            el.classList.add('fx-lens-ready');
        };
        new ResizeObserver(update).observe(el);
        return { update };
    }
    const lenses = [lens($('batchbar'), 'fx-lens-bar', 26), lens(document.querySelector('.sv-top-right'), 'fx-lens-tools', 20)];

    /* ---------------- 提示更新（已选数量由 CMotion.roll 逐位翻转，这里不再整体跳动） ---------------- */

    new MutationObserver((records) => {
        const t = $('toast');
        if (!has('popover') || reduced() || t.hidden) return;
        if (records.some((r) => r.type === 'attributes')) return;
        t.animate([{ scale: '1.04' }, { scale: '1' }], { duration: 420, easing: BOUNCY });
    }).observe($('toast'), { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });

    // 选择弹层：根据它出现在触发按钮的上方还是下方，设置展开原点
    new MutationObserver((records) => {
        records.forEach((r) => r.addedNodes.forEach((node) => {
            if (!(node instanceof HTMLElement) || !node.classList.contains('pk')) return;
            const p = node.getBoundingClientRect();
            let anchor = null, best = Infinity;
            document.querySelectorAll('[aria-expanded="true"]').forEach((b) => {
                const r2 = b.getBoundingClientRect();
                const dist = Math.hypot(r2.left - p.left, Math.min(Math.abs(r2.bottom - p.top), Math.abs(r2.top - p.bottom)));
                if (dist < best) { best = dist; anchor = r2; }
            });
            if (!anchor) return;
            const above = p.bottom <= anchor.top + 1;
            const ox = Math.max(0, Math.min(p.width, anchor.left + anchor.width / 2 - p.left));
            node.style.setProperty('--fx-origin', `${ox}px ${above ? '100%' : '0'}`);
        }));
    }).observe(document.body, { childList: true });

    /* ---------------- 看图器：缩略图 ⇄ 大图的连续过渡 ---------------- */
    /*
     * 进入：让看图器里的真实大图直接从缩略图的位置“长”出来（独立的 translate / scale 属性，
     *       与平移缩放用的 transform 叠加），不再用替身图交接，避免交接那一下的跳动。
     * 退出：看图器立即隐藏、图库立即可操作，由替身图从大图“此刻”的实际位置飞回缩略图。
     * 随时可打断：翻页时进入动画直接落位；进入途中关闭、关闭途中再打开，都从当前画面位置接着走。
     */
    const OPEN = 'linear(0, 0.037, 0.111, 0.213, 0.325, 0.43, 0.537, 0.627, 0.712, 0.784, 0.84, 0.889, 0.927, 0.955, 0.977, 0.992, 1.003, 1.01, 1.014, 1.016, 1.016, 1.015, 1.014, 1.012, 1.011, 1.009, 1.007, 1.006, 1.004, 1.003, 1.002, 1.002, 1.001, 1.001, 1, 1, 1)';
    const LAND = 'linear(0, 0.04, 0.114, 0.216, 0.316, 0.424, 0.517, 0.608, 0.681, 0.75, 0.802, 0.85, 0.885, 0.916, 0.938, 0.956, 0.969, 0.98, 0.988, 0.993, 0.997, 0.999, 1.001, 1.002, 1.002, 1.002, 1.002, 1.002, 1.002, 1.002, 1.001, 1.001, 1.001, 1.001, 1.001, 1.001, 1)';

    let opening = null;
    let closing = null;
    let navDir = 0;

    function finishFlight(f) {
        f.anims.forEach((a) => { try { a.finish(); } catch (e) { a.cancel(); } });
        f.cleanup();
    }
    function settleOpening() { if (!opening) return; const f = opening; opening = null; finishFlight(f); }
    function settleClosing() { if (!closing) return; const f = closing; closing = null; finishFlight(f); }

    // 兜底：页面在后台时动画时间线可能暂停，到时直接收尾，不让看图器停在半透明状态
    function guard(alive, settleFn) {
        setTimeout(() => { if (alive()) settleFn(); }, 1200);
    }

    function place(node, r) {
        node.style.left = r.left + 'px';
        node.style.top = r.top + 'px';
        node.style.width = r.width + 'px';
        node.style.height = r.height + 'px';
    }

    function thumbRect(id) {
        const fig = api.pieces.get(id);
        const thumb = fig && fig.isConnected ? fig.querySelector('.piece-open img') : null;
        if (!thumb) return null;
        const r = thumb.getBoundingClientRect();
        return r.width && r.bottom > 0 && r.top < innerHeight ? { thumb, r } : null;
    }

    function transparentOf(color) {
        if (/^#[0-9a-f]{6}$/i.test(color)) return color + '00';
        const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(color);
        return m ? `rgba(${m[1]}, ${m[2]}, ${m[3]}, 0)` : 'transparent';
    }

    /*
     * 看图器背后是模糊的作品墙（theme-quiet.css 的纱）。看图器本身不能做 opacity 动画，否则纱取不到作品墙；
     * 进出时改为让纱从清晰、透明过渡到模糊、着色（--veil-o）。系统关掉透明效果时看图器是实底，照旧淡入底色。
     */
    const noTransparency = matchMedia('(prefers-reduced-transparency: reduce)');
    const veiled = () => !noTransparency.matches;
    const veilIn = (v, duration) => v.animate([{ '--veil-o': 0 }, { '--veil-o': 1 }], { duration, easing: 'ease-out' });

    function viewerOpened(id) {
        // 关闭途中又点开同一件：从替身图此刻的位置接着放大，而不是先跳回缩略图
        const resume = closing && closing.id === id ? closing.clone.getBoundingClientRect() : null;
        settleClosing();
        settleOpening();
        snapPulls();
        if (!has('viewer')) return;
        const v = api.viewer;
        if (reduced()) {
            if (veiled()) veilIn(v, 120);
            else v.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120 });
            return;
        }
        const t = thumbRect(id);
        const from = resume || (t && t.r);
        if (!from || !from.width) {
            if (veiled()) {
                veilIn(v, 320);
                api.canvas.animate([{ opacity: 0, transform: 'scale(.985)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: SNAPPY });
            } else {
                v.animate([{ opacity: 0, transform: 'scale(.985)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: SNAPPY });
            }
            return;
        }
        const img = api.img;
        api.fitImage();                                   // 同步算出适应窗口后的位置：点击的当帧就开始动
        const to = img.getBoundingClientRect();
        const c = api.canvas.getBoundingClientRect();     // 大图布局原点（transform-origin 0 0）在画布左上角
        const kx = from.width / to.width, ky = from.height / to.height;
        const tx = from.left - c.left - kx * (to.left - c.left);
        const ty = from.top - c.top - ky * (to.top - c.top);
        // 实底看图器下藏起缩略图，像是大图从墙上被取下；透过纱看得到作品墙，藏起来会露出一个空卡位、飞完又突然补回，所以留着让纱把它模糊掉
        if (t && !veiled()) t.thumb.style.visibility = 'hidden';
        const tint = getComputedStyle(v).backgroundColor;   // 跟随配色方案：可能是作品色调，也可能是方案固定的展墙色
        v.classList.add('fx-entering', 'fx-chrome-wait');
        const anims = [
            img.animate([
                { translate: `${tx}px ${ty}px`, scale: `${kx} ${ky}`, borderRadius: `${4 / kx}px` },
                { translate: '0px 0px', scale: '1 1', borderRadius: '0px' }
            ], { duration: 500, easing: OPEN }),
            veiled() ? veilIn(v, 320) : v.animate([{ backgroundColor: transparentOf(tint) }, { backgroundColor: tint }], { duration: 320, easing: 'ease-out' })
        ];
        // 工具栏和标题在图片飞到一半时开始淡入，与落位重叠，而不是等它停稳
        const chromeTimer = setTimeout(() => v.classList.remove('fx-chrome-wait'), 170);
        const mine = {
            anims,
            cleanup: () => {
                clearTimeout(chromeTimer);
                v.classList.remove('fx-entering', 'fx-chrome-wait');
                if (t) t.thumb.style.visibility = '';
            }
        };
        opening = mine;
        anims[0].onfinish = () => { if (opening === mine) { opening = null; mine.cleanup(); } };
        guard(() => opening === mine, settleOpening);
    }

    function viewerClosing(id) {
        stopInertia();
        const v = api.viewer, img = api.img, vs = api.state.viewer;
        // 先读“此刻”画面上大图的位置（可能正处在进入动画中途），再结束进入动画
        const fr = img.getBoundingClientRect();
        const zoomedIn = vs && !vs.fit && !opening;
        const closingWork = window.Archive.get(id);
        if (has('stack') && vs && closingWork && closingWork.pages.length > 1) {
            pageOf.set(id, vs.page);
            const closingFig = api.pieces.get(id);
            if (closingFig) applyPage(closingFig, closingWork);
        }
        settleOpening();
        settleClosing();
        if (!has('viewer')) return;
        const backdrop = document.createElement('div');
        backdrop.className = 'fx-flight-backdrop';
        // 替身底也是纱（带主色光晕），淡出时模糊一起退掉，不用 opacity；关掉透明效果时它是实底
        backdrop.classList.add('fx-veil');
        backdrop.style.setProperty('--tone', v.style.getPropertyValue('--tone') || 'transparent');
        backdrop.style.setProperty('--amb', getComputedStyle(v).getPropertyValue('--amb').trim() || '0%');
        const fade = (duration) => backdrop.animate([{ '--veil-o': 1 }, { '--veil-o': 0 }], { duration, easing: 'ease-out', fill: 'forwards' });
        document.body.appendChild(backdrop);
        if (reduced() || zoomedIn || !fr.width) {
            const a = fade(reduced() ? 120 : 220);
            a.onfinish = () => backdrop.remove();
            return;
        }
        const clone = new Image();
        clone.className = 'fx-flight-img';
        clone.alt = '';
        clone.src = img.currentSrc || img.src;
        place(clone, fr);
        document.body.appendChild(clone);
        const anims = [fade(300)];
        const mine = {
            id, clone, anims, thumb: null,
            cleanup: () => { backdrop.remove(); clone.remove(); if (mine.thumb) mine.thumb.style.visibility = ''; }
        };
        closing = mine;
        // closeViewer 接下来会把这件作品滚动进视野；等它同步执行完（微任务）再取缩略图位置
        Promise.resolve().then(() => {
            if (closing !== mine) return;
            const to = thumbRect(id);
            let a;
            if (to) {
                mine.thumb = to.thumb;
                to.thumb.style.visibility = 'hidden';
                const s = to.r.width / fr.width;
                a = clone.animate([
                    { transform: 'none', borderRadius: '0px' },
                    { transform: `translate(${to.r.left - fr.left}px, ${to.r.top - fr.top}px) scale(${s}, ${to.r.height / fr.height})`, borderRadius: `${4 / s}px` }
                ], { duration: 420, easing: LAND, fill: 'forwards' });
            } else {
                a = clone.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.96)' }], { duration: 220, easing: 'ease-out', fill: 'forwards' });
            }
            anims.push(a);
            a.onfinish = () => { if (closing === mine) { closing = null; mine.cleanup(); } };
        });
        guard(() => closing === mine, settleClosing);
    }

    // 翻页前记下旧图此刻在画面上的样子（只读，不改任何状态），供 pageShown 让它同步离场
    let leavingPage = null;
    function snapPage() {
        const img = api.img;
        const r = has('viewer') && !reduced() && !opening && !img.hidden && img.getAttribute('src') ? img.getBoundingClientRect() : null;
        leavingPage = r && r.width ? { src: img.currentSrc || img.src, r } : null;
    }
    function navigate(delta) { navDir = Math.sign(delta); snapPage(); }

    document.addEventListener('click', (e) => {
        const b = e.target.closest && e.target.closest('#sv-pages button');
        if (!b || !api.state.viewer) return;
        const i = [...b.parentNode.children].indexOf(b);
        navDir = Math.sign(i - api.state.viewer.page);
        if (navDir) snapPage();
    }, true);

    /*
     * 翻页 / 换作品（D5）：新图沿方向滑入的同时，旧图由一张替身朝反方向退 16px 淡出（160ms），中间不再空一帧；
     * 替身放在画布里、被画布裁切，不接点击；连按时上一段直接收掉，不排队。
     */
    let pageGhost = null;
    function pageShown() {
        const dir = navDir;
        navDir = 0;
        const leaving = leavingPage;
        leavingPage = null;
        if (pageGhost) { pageGhost.remove(); pageGhost = null; }
        if (!dir || !has('viewer') || opening) return;
        api.img.getAnimations().forEach((a) => a.cancel());
        if (reduced()) { api.img.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 120 }); return; }
        if (leaving && leaving.src !== (api.img.currentSrc || api.img.src)) {
            const c = api.canvas.getBoundingClientRect();
            const ghost = new Image();
            ghost.alt = '';
            ghost.decoding = 'sync';
            ghost.draggable = false;
            ghost.src = leaving.src;
            ghost.setAttribute('aria-hidden', 'true');
            Object.assign(ghost.style, { left: leaving.r.left - c.left + 'px', top: leaving.r.top - c.top + 'px', width: leaving.r.width + 'px', height: leaving.r.height + 'px', transform: 'none', pointerEvents: 'none' });
            api.canvas.appendChild(ghost);
            pageGhost = ghost;
            ghost.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: `${-dir * 16}px 0` }], { duration: 160, easing: 'ease-out', fill: 'forwards' })
                .onfinish = () => { ghost.remove(); if (pageGhost === ghost) pageGhost = null; };
        }
        api.img.animate([{ opacity: 0, translate: `${dir * 28}px 0` }, { opacity: 1, translate: '0 0' }], { duration: 300, easing: SNAPPY });
    }

    /* ---------------- 看图器拖动：1:1 跟手（原版逻辑），可选的松手惯性 ---------------- */

    let samples = [];
    let inertiaFrame = 0;
    function stopInertia() { cancelAnimationFrame(inertiaFrame); inertiaFrame = 0; }
    function panStart() { settleOpening(); stopInertia(); samples = []; }
    function panMove(e) {
        samples.push({ t: performance.now(), x: e.clientX, y: e.clientY });
        if (samples.length > 8) samples.shift();
    }
    function panEnd() {
        if (!has('inertia') || reduced()) return;
        const now = performance.now();
        const recent = samples.filter((s) => now - s.t < 90);
        if (recent.length < 2) return;
        const a = recent[0], b = recent[recent.length - 1];
        const dt = Math.max(1, b.t - a.t);
        let vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt;
        if (Math.hypot(vx, vy) < 0.2) return;
        let last = now;
        const tick = (t) => {
            const v = api.state.viewer;
            if (!v) return;
            const step = Math.min(32, t - last);
            last = t;
            const tx = v.tx + vx * step, ty = v.ty + vy * step;
            v.tx = tx;
            v.ty = ty;
            api.clampPan();
            if (v.tx !== tx) vx = 0;
            if (v.ty !== ty) vy = 0;
            api.applyTransform(false);
            const decay = Math.pow(0.994, step);
            vx *= decay;
            vy *= decay;
            inertiaFrame = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(tick) : 0;
        };
        inertiaFrame = requestAnimationFrame(tick);
    }

    /* ---------------- 统一手势：纵向拖动浏览 / 侧向短拉牵引卡片 ---------------- */
    /*
     * 按下后先不判断；移动超过 6px 时按方向锁定一次，松手前不再切换，两种手势不会互抢：
     *   · 纵向为主，或按在卡片之间的空白处 → 拖动浏览：页面 1:1 跟手，松手顺势滑一段；
     *   · 侧向为主且按在卡片上 → 卡片牵引：卡片离开原位，带少量倾斜、抬起和阴影，越远阻力越大，松手平稳归位。
     * 只在非选择态、鼠标左键、无修饰键时接管；Ctrl / Shift + 点击仍是多选。
     * 一旦进入任一手势，随后那次 click 在捕获阶段被吞掉；Esc、窗口失焦或系统取消指针时撤销本次手势并归位。
     */
    const wallWrap = document.querySelector('.wall-wrap');
    const SLOP = 6;
    const PULL_X = 140, PULL_Y = 50, RUBBER = 0.55;
    const LAYER_BASE = { 1: { x: 2, y: -2, r: 1.2 }, 2: { x: -2, y: -2, r: -1.2 } };
    const ZERO = { ox: 0, oy: 0, rot: 0, lift: 0, s: 0 };
    const pulls = new Map();
    let gesture = null;
    let swallowClick = false;
    let flingFrame = 0;

    // 橡皮筋阻力（与 iOS 滚动越界同一公式）：位移随拉动距离增长但越来越慢，永远到不了上限 L
    const rubber = (x, L) => Math.sign(x) * (1 - 1 / (Math.abs(x) * RUBBER / L + 1)) * L;
    const unrubber = (y, L) => {
        const a = Math.min(Math.abs(y), L * 0.98);
        return Math.sign(y) * (L / RUBBER) * (1 / (1 - a / L) - 1);
    };

    // 抓卡片上半部往侧面拉，上边先走；抓下半部则反过来 —— 像按住纸片一角拖动时的自然转向
    function pullState(rx, ry, pivot) {
        const ox = rubber(rx, PULL_X), oy = rubber(ry, PULL_Y);
        return {
            ox, oy,
            rot: Math.max(-6, Math.min(6, (ox / PULL_X) * (2 + 4 * pivot) * 1.5)),
            lift: Math.min(1, Math.hypot(rx, ry) / 36),
            s: Math.min(1, Math.abs(ox) / 60)
        };
    }

    function scaled(st, k) {
        return { ox: st.ox * k, oy: st.oy * k, rot: st.rot * k, lift: st.lift * k, s: st.s * k };
    }

    // 卡片整体位移 / 倾斜 / 抬起；后层按深度滞后、扇形展开，前后层动得不一样
    function renderPull(p, st) {
        p.card.style.transform = `translate(${st.ox.toFixed(2)}px, ${st.oy.toFixed(2)}px) rotate(${st.rot.toFixed(2)}deg) scale(${(1 + 0.03 * st.lift).toFixed(4)})`;
        p.fig.style.setProperty('--fx-lift', st.lift.toFixed(3));
        p.layers.forEach((img) => {
            const d = Number(img.dataset.depth), b = LAYER_BASE[d];
            const lag = 0.25 * d;
            img.style.transform = `translate(${(b.x * (1 + 1.4 * st.s) - st.ox * lag).toFixed(2)}px, ${(b.y * (1 + 1.4 * st.s) - st.oy * lag).toFixed(2)}px) rotate(${(b.r * (1 + 1.4 * st.s) - st.rot * 0.35 * d).toFixed(2)}deg)`;
        });
    }

    function clearPull(p) {
        cancelAnimationFrame(p.frame);
        clearTimeout(p.guard);
        p.card.style.transform = '';
        p.layers.forEach((img) => { img.style.transform = ''; });
        p.fig.style.removeProperty('--fx-lift');
        p.fig.classList.remove('fx-pulled');
        pulls.delete(p.fig);
        lower(p.fig);
    }

    function snapPulls() { [...pulls.values()].forEach(clearPull); snapDecks(); }

    function pullFor(fig, card, x, y) {
        let p = pulls.get(fig);
        if (!p) {
            const r = card.getBoundingClientRect();
            card.style.transformOrigin = `${(x - r.left).toFixed(1)}px ${(y - r.top).toFixed(1)}px`;
            p = { fig, card, layers: [...card.querySelectorAll('.fx-layers img[data-depth]')], state: { ...ZERO }, k: 1, v: 0, frame: 0, guard: 0 };
            pulls.set(fig, p);
        }
        fig.classList.add('fx-pulled');
        return p;
    }

    // 松手：临界阻尼弹簧把整体系数 k 从 1 收到 0（不过冲、不来回晃），约 0.4 秒平稳回到原位
    function releasePull(p) {
        if (!p) return;
        cancelAnimationFrame(p.frame);
        clearTimeout(p.guard);
        if (reduced()) { clearPull(p); return; }
        p.k = 1;
        p.v = 0;
        let last = performance.now();
        const w = 0.02;
        const tick = (now) => {
            const dt = Math.min(32, now - last);
            last = now;
            p.v += (-w * w * p.k - 2 * w * p.v) * dt;
            p.k += p.v * dt;
            if (p.k < 0.002 && Math.abs(p.v) < 0.0002) { clearPull(p); return; }
            renderPull(p, scaled(p.state, p.k));
            p.frame = requestAnimationFrame(tick);
        };
        p.frame = requestAnimationFrame(tick);
        // 页面在后台时动画帧会暂停：到时直接归位，不让卡片停在半空
        p.guard = setTimeout(() => { if (pulls.get(p.fig) === p) clearPull(p); }, 1500);
    }

    // 归位途中再次按住：从卡片此刻的位置接着拉，而不是跳回原位重来
    function holdPull(p) {
        cancelAnimationFrame(p.frame);
        clearTimeout(p.guard);
        p.state = scaled(p.state, p.k);
        p.k = 1;
        renderPull(p, p.state);
        return { rx: unrubber(p.state.ox, PULL_X), ry: unrubber(p.state.oy, PULL_Y) };
    }

    /* ---------------- 多图作品：双向循环牌堆 ---------------- */
    /*
     * 每件多图作品是一叠牌，几何在 c-deck-model.js：所有牌的样子只由一个连续位置 t 决定。
     * 这里只管 t 怎么变：
     *   · 拖动中：t 完全跟手。来回拖就是把同一段动画正着放、倒着放，不需要松手，也没有方向状态。
     *   · 松手后：按位置和速度选一个整页，让 t 滑过去。滑动途中再次按住，就从当前的 t 接着拖。
     * 只轮换卡片的浏览状态，作品原始页序不变；点开看图器从当前顶牌所在页进入。
     */
    const pageOf = new Map();
    const decks = new Map();
    const SWIPE_COMMIT = 0.28, SWIPE_FLICK = 0.5, FRONT_WAIT_MS = 120;
    const mod = (a, n) => ((a % n) + n) % n;
    const workOfFig = (fig) => window.Archive.get(Number(fig.dataset.id));

    // 静止时：正面由图片按钮显示，身后露出的两张按 data-depth 摆好（位置由 CSS 给出，悬停时微微展开），其余隐藏
    function applyPage(fig, work) {
        const n = work.pages.length;
        if (n < 2) return;
        const cur = has('stack') ? mod(pageOf.get(work.id) || 0, n) : 0;
        const front = fig.querySelector('.piece-open img');
        if (front && front.getAttribute('src') !== work.pages[cur].src) front.src = work.pages[cur].src;
        const mark = fig.querySelector('.piece-marks .mark');
        if (mark) window.CMotion.roll(mark, has('stack') ? `${cur + 1} / ${n}` : `${n} 页`, { flat: true });
        fig.querySelectorAll('.fx-layers img').forEach((img) => {
            const depth = Deck.restingDepth(Deck.offset(Number(img.dataset.page), cur, n), n);
            if (depth) img.dataset.depth = String(depth);
            else delete img.dataset.depth;
        });
    }

    function startPage(id) { return has('stack') ? pageOf.get(id) || 0 : 0; }

    function deckFor(fig) {
        let d = decks.get(fig);
        if (d) return d;
        const work = workOfFig(fig), n = work.pages.length;
        const { width: w, height: h } = fig.querySelector('.fx-card').getBoundingClientRect();
        const page = mod(pageOf.get(work.id) || 0, n);
        d = {
            fig, work, n, w, h, span: Deck.pixelsPerPage(w, h), imgs: [...fig.querySelectorAll('.fx-layers img')],
            mark: fig.querySelector('.piece-marks .mark'),
            t: page, t0: page, aim: page, held: false, flight: null, frame: 0, guard: 0, settling: null
        };
        fig.classList.add('fx-decking');
        decks.set(fig, d);
        return d;
    }

    function renderDeck(d) {
        d.imgs.forEach((img) => {
            const p = Deck.poseOf(Deck.offset(Number(img.dataset.page), d.t, d.n), d.n, d.w, d.h);
            img.style.zIndex = String(p.z);
            img.style.opacity = p.opacity.toFixed(3);
            img.style.transform = `translate(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px) rotate(${p.rot.toFixed(2)}deg) scale(${p.scale.toFixed(4)})`;
            img.style.filter = p.depth > 0.01 ? `brightness(${(1 - 0.03 * p.depth).toFixed(3)})` : '';
            img.style.boxShadow = p.lift > 0.01
                ? `0 ${(4 + 18 * p.lift).toFixed(1)}px ${(10 + 30 * p.lift).toFixed(1)}px -10px color-mix(in srgb, var(--fx-tone, #24211d) 75%, transparent), 0 1px 3px rgba(36, 33, 29, .2)`
                : '';
        });
        // 角标跟着最前面的那张走，和两张牌交换前后是同一刻；页码变了才翻（平移版滚筒，不建 3D、不加模糊）
        if (d.mark) window.CMotion.roll(d.mark, `${Deck.pageAt(d.t, d.n) + 1} / ${d.n}`, { flat: true });
    }

    // 落定：正面的图片换好之前牌堆继续盖着，否则会先露出上一页或空一帧。等待有上限，图片再慢也不会卡住；
    // 等待期间再次按下时，holdDeck 接着用这叠牌，不拆了重建
    function settleDeck(d) {
        cancelAnimationFrame(d.frame);
        clearTimeout(d.guard);
        const front = d.fig.querySelector('.piece-open img');
        const src = d.work.pages[Deck.pageAt(d.t, d.n)].src;
        if (!front || front.getAttribute('src') === src) { clearDeck(d); return; }
        const mine = d.settling = {};
        front.src = src;
        Promise.race([front.decode().catch(() => { }), new Promise((done) => setTimeout(done, FRONT_WAIT_MS))]).then(() => {
            if (d.settling === mine && decks.get(d.fig) === d) clearDeck(d);
        });
    }

    function clearDeck(d) {
        cancelAnimationFrame(d.frame);
        clearTimeout(d.guard);
        d.settling = null;
        d.imgs.forEach((img) => { img.style.zIndex = img.style.opacity = img.style.transform = img.style.filter = img.style.boxShadow = ''; });
        d.fig.classList.remove('fx-decking');
        decks.delete(d.fig);
        lower(d.fig);
        pageOf.set(d.work.id, Deck.pageAt(d.t, d.n));
        applyPage(d.fig, d.work);
    }

    function flyDeck(d, to) {
        cancelAnimationFrame(d.frame);
        clearTimeout(d.guard);
        // 动画途中点开看图器，也从即将停下的那一页进入
        pageOf.set(d.work.id, mod(to, d.n));
        if (d.t === to) { settleDeck(d); return; }
        const f = d.flight = { from: d.t, to, t0: performance.now(), dur: 200 + 300 * Math.min(1, Math.abs(to - d.t)) };
        const step = (now) => {
            if (decks.get(d.fig) !== d || d.flight !== f) return;
            const k = Math.min(1, Math.max(0, now - f.t0) / f.dur);
            d.t = f.from + (f.to - f.from) * (1 - Math.pow(1 - k, 3));
            if (k < 1) {
                renderDeck(d);
                d.frame = requestAnimationFrame(step);
                return;
            }
            d.t = f.to;
            d.flight = null;
            renderDeck(d);
            settleDeck(d);
        };
        d.frame = requestAnimationFrame(step);
        // 页面在后台时动画帧会暂停：到时直接落定，不让牌停在半空
        d.guard = setTimeout(() => { if (decks.get(d.fig) === d && d.flight === f) finishDeck(d); }, f.dur + 600);
    }

    // 按住：动画就停在此刻的位置，之后的拖动从这里接着算
    function holdDeck(fig) {
        const d = deckFor(fig);
        cancelAnimationFrame(d.frame);
        clearTimeout(d.guard);
        d.settling = null;
        d.aim = d.flight ? d.flight.to : Math.round(d.t);
        d.flight = null;
        d.t0 = d.t;
        d.held = true;
        renderDeck(d);
        return d;
    }

    // 拖动：t 完全跟手。向左拖走向后一页，向右拖走向前一页，越过起点不需要任何切换
    function dragDeck(d, dx) {
        d.t = d.t0 - dx / d.span;
        renderDeck(d);
    }

    // 松手：只在这时决定翻页还是归位。拉过 28% 卡宽（至少 56px）或快速甩动算翻页
    function releaseDeck(d, samples, cancelled) {
        d.held = false;
        const now = performance.now();
        const recent = samples.filter((p) => now - p.t < 80);
        const vx = recent.length > 1 ? (recent[recent.length - 1].x - recent[0].x) / Math.max(1, recent[recent.length - 1].t - recent[0].t) : 0;
        flyDeck(d, cancelled ? d.aim : Deck.restingPage({
            t: d.t, t0: d.t0, aim: d.aim, velocity: -vx / d.span,
            commit: Math.max(56, d.w * SWIPE_COMMIT) / d.span,
            flick: SWIPE_FLICK / d.span, flickDistance: 16 / d.span
        }));
    }

    function finishDeck(d) {
        d.held = false;
        d.t = d.flight ? d.flight.to : Math.round(d.t);
        d.flight = null;
        clearDeck(d);
    }

    function snapDecks() { [...decks.values()].forEach(finishDeck); }

    /* ---------------- 整组层级：与组内牌序分开管理 ---------------- */
    /*
     * 组内谁压着谁只由牌堆自己的 z-index 决定（顶牌归底只改它在本作品内的顺序）。
     * 整件作品相对邻图的层级单独管理，只有两档：
     *   fx-raised      压在相邻作品上方：悬停展开、松手后回弹 / 归底、收回过程中；
     *   fx-raised-top  正在手下的那一件，比其他抬起的作品再高一档（连续操作两件相邻作品时，手下这件不会被上一件盖住）。
     * 交互（拖动、换牌动画、牵引回弹）全部结束、指针也离开之后，再等悬停展开的叠卡收回（.45s）才回到普通层级；
     * 中途又有新的交互或悬停就取消这次下降。不会给单张牌不断加大 z-index。
     */
    const RAISE_LINGER = 480;
    const lowering = new Map();

    function raise(fig, top) {
        clearTimeout(lowering.get(fig));
        lowering.delete(fig);
        fig.classList.add('fx-raised');
        if (!top) return;
        document.querySelectorAll('.piece.fx-raised-top').forEach((f) => { if (f !== fig) f.classList.remove('fx-raised-top'); });
        fig.classList.add('fx-raised-top');
    }

    function busy(fig) {
        return decks.has(fig) || pulls.has(fig) || (gesture && gesture.fig === fig) || fig.matches(':hover');
    }

    function lower(fig) {
        if (!fig.classList.contains('fx-raised')) return;
        clearTimeout(lowering.get(fig));
        lowering.set(fig, setTimeout(() => {
            lowering.delete(fig);
            if (busy(fig)) return;   // 仍在交互或悬停：等它结束时会再来一次
            fig.classList.remove('fx-raised', 'fx-raised-top');
        }, reduced() ? 0 : RAISE_LINGER));
    }

    // 多图作品悬停时叠卡会向外展开，展开期间整组压在邻图上方
    wallWrap.addEventListener('pointerover', (e) => {
        const fig = e.target.closest && e.target.closest('.piece');
        if (fig && has('stack') && fig.querySelector('.fx-layers')) raise(fig, false);
    });
    wallWrap.addEventListener('pointerout', (e) => {
        const fig = e.target.closest && e.target.closest('.piece');
        if (fig && !(e.relatedTarget && fig.contains(e.relatedTarget))) lower(fig);
    });

    /* ---------------- 焦点框：按输入方式区分 ---------------- */
    // 鼠标按下后，作品按钮不再画焦点框（拖动换牌时它只包着一个空槽位）；一按键盘立刻恢复，Tab / 方向键导航照常可见
    addEventListener('pointerdown', () => root.classList.add('fx-pointing'), true);
    addEventListener('keydown', (e) => { if (!e.ctrlKey && !e.metaKey) root.classList.remove('fx-pointing'); }, true);

    const dragShield = document.createElement('div');
    dragShield.className = 'fx-drag-shield';
    dragShield.setAttribute('aria-hidden', 'true');
    dragShield.hidden = true;
    document.body.appendChild(dragShield);

    function releaseDragShield(g) {
        dragShield.hidden = true;
        if (g.moveFrame) {
            cancelAnimationFrame(g.moveFrame);
            g.moveFrame = 0;
        }
        if (g.captureEl) {
            try {
                if (!g.captureEl.hasPointerCapture || g.captureEl.hasPointerCapture(g.id)) {
                    g.captureEl.releasePointerCapture(g.id);
                }
            } catch (err) { /* ignore */ }
            g.captureEl = null;
        }
    }

    function flushGestureMove(g) {
        g.moveFrame = 0;
        if (!g.pendingMove || g.mode === 'cancelled') return;
        g.pendingMove = false;
        if (g.mode === 'scroll') {
            scrollTo(g.sx0, g.s0 - g.dy);
        } else if (g.mode === 'swipe') {
            if (g.deck) dragDeck(g.deck, g.dx);
        } else if (g.mode === 'tether') {
            const p = pulls.get(g.fig);
            if (!p) return;
            p.state = pullState(g.base.rx + g.dx, g.base.ry + g.dy, g.pivot);
            renderPull(p, p.state);
        }
    }

    function scheduleGestureMove(g) {
        g.pendingMove = true;
        if (g.moveFrame) return;
        g.moveFrame = requestAnimationFrame(() => flushGestureMove(g));
    }

    function stopFling() { cancelAnimationFrame(flingFrame); flingFrame = 0; }

    wallWrap.addEventListener('pointerdown', (e) => {
        untilt();
        stopFling();
        swallowClick = false;
        if (!(has('drag') || has('tether') || has('stack')) || e.pointerType !== 'mouse' || e.button !== 0) return;
        if (e.ctrlKey || e.shiftKey || e.metaKey || e.altKey || api.state.viewer) return;
        // 选择状态下不牵引、不拖动浏览；但按住移动过的那次松手同样不算点击，避免误选
        if (api.state.selecting) {
            gesture = { id: e.pointerId, x0: e.clientX, y0: e.clientY, sx0: scrollX, s0: scrollY, mode: null, passive: true, fig: null, card: null, base: { rx: 0, ry: 0 }, pivot: 0, dx: 0, dy: 0, moveFrame: 0, pendingMove: false, captureEl: null, samples: [] };
            return;
        }
        const fig = e.target.closest('.piece');
        const card = fig ? fig.querySelector('.fx-card') : null;
        const held = card && pulls.get(fig);
        const base = held ? holdPull(held) : { rx: 0, ry: 0 };
        let pivot = 0;
        if (card) {
            const r = card.getBoundingClientRect();
            pivot = Math.max(-1, Math.min(1, (0.5 - (e.clientY - r.top) / r.height) * 2));
        }
        const pages = card ? workOfFig(fig).pages.length : 0;
        gesture = { id: e.pointerId, x0: e.clientX, y0: e.clientY, sx0: scrollX, s0: scrollY, mode: null, fig: card ? fig : null, card, pages, base, pivot, dx: 0, dy: 0, moveFrame: 0, pendingMove: false, captureEl: null, samples: [] };
        // 牌还在动时按下就是抓住它：立刻停在此刻的位置，不等手移动
        if (card && decks.has(fig) && !reduced()) {
            gesture.mode = 'swipe';
            beginGesture(gesture, e);
        }
    });

    function beginGesture(g, e) {
        untilt();
        dragShield.hidden = false;
        try {
            dragShield.setPointerCapture(e.pointerId);
            g.captureEl = dragShield;
        } catch (err) {
            try {
                wallWrap.setPointerCapture(e.pointerId);
                g.captureEl = wallWrap;
            } catch (err2) { /* 指针已释放时无法捕获，继续用 window 事件 */ }
        }
        const sel = getSelection();
        if (sel) sel.removeAllRanges();
        if (g.fig && (g.mode === 'tether' || g.mode === 'swipe')) raise(g.fig, true);
        if (g.mode === 'tether') pullFor(g.fig, g.card, g.x0, g.y0);
        else if (g.mode === 'swipe' && !reduced()) g.deck = holdDeck(g.fig);
        else if (g.fig && pulls.get(g.fig)) releasePull(pulls.get(g.fig));
    }

    addEventListener('pointermove', (e) => {
        const g = gesture;
        if (!g || e.pointerId !== g.id || g.mode === 'cancelled') return;
        const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
        if (!g.mode) {
            if (Math.hypot(dx, dy) < SLOP) return;
            const sideways = Math.abs(dx) > Math.abs(dy) * 1.15;
            if (g.passive) g.mode = 'idle';
            else if (sideways && g.card && g.pages > 1 && has('stack')) g.mode = 'swipe';
            else if (sideways && g.card && has('tether')) g.mode = reduced() ? 'idle' : 'tether';
            else g.mode = has('drag') ? 'scroll' : 'idle';
            beginGesture(g, e);
        }
        g.dx = dx;
        g.dy = dy;
        if (g.mode === 'scroll') {
            g.samples.push({ t: performance.now(), y: e.clientY });
            if (g.samples.length > 8) g.samples.shift();
            scheduleGestureMove(g);
        } else if (g.mode === 'swipe') {
            g.samples.push({ t: performance.now(), x: e.clientX });
            if (g.samples.length > 8) g.samples.shift();
            if (g.deck) scheduleGestureMove(g);
        } else if (g.mode === 'tether') {
            scheduleGestureMove(g);
        }
    });

    function endGesture(e, cancelled) {
        const g = gesture;
        if (!g || e.pointerId !== g.id) return;
        gesture = null;
        if (!g.mode) {
            // 普通单击：若按下时打断了某张卡片的归位，让它继续归位
            if (g.fig && pulls.get(g.fig)) releasePull(pulls.get(g.fig));
            return;
        }
        releaseDragShield(g);
        if (!cancelled) flushGestureMove(g);
        swallowClick = true;
        setTimeout(() => { swallowClick = false; }, 0);
        if (g.mode === 'tether') releasePull(pulls.get(g.fig));
        else if (g.mode === 'swipe') {
            if (g.deck) releaseDeck(g.deck, g.samples, cancelled);
            else if (!cancelled && Math.abs(g.dx || 0) > 40) {
                // 减少动效：不跟手，松手直接循环换到下一张 / 上一张
                const w = workOfFig(g.fig), n = w.pages.length;
                const dir = g.dx < 0 ? 1 : -1;
                pageOf.set(w.id, mod((pageOf.get(w.id) || 0) + dir, n));
                applyPage(g.fig, w);
            }
        } else if (g.mode === 'scroll' && !cancelled && !reduced()) fling(g.samples);
        if (g.fig) lower(g.fig);   // 动画还在跑时 lower 会让步，等落定时再降
    }

    // 撤销：卡片归位，拖动浏览回到按下前的位置；保留手势记录直到松手，以便吞掉那次 click
    function cancelGesture() {
        const g = gesture;
        if (!g) return;
        releaseDragShield(g);
        g.pendingMove = false;
        if (g.mode === 'scroll') scrollTo(g.sx0, g.s0);
        if (g.fig && pulls.get(g.fig)) releasePull(pulls.get(g.fig));
        if (g.deck) { releaseDeck(g.deck, [], true); g.deck = null; }
        if (g.mode) g.mode = 'cancelled';
        else gesture = null;
    }

    addEventListener('pointerup', (e) => endGesture(e, false));
    addEventListener('pointercancel', (e) => endGesture(e, true));
    addEventListener('blur', () => { cancelGesture(); gesture = null; });
    addEventListener('click', (e) => {
        if (!swallowClick) return;
        swallowClick = false;
        e.preventDefault();
        e.stopPropagation();
    }, true);
    document.addEventListener('dragstart', (e) => { if (gesture) e.preventDefault(); }, true);
    document.addEventListener('selectstart', (e) => { if (gesture) e.preventDefault(); });
    addEventListener('wheel', stopFling, { passive: true });
    addEventListener('keydown', (e) => {
        stopFling();
        if (e.key === 'Escape' && gesture && gesture.mode && gesture.mode !== 'cancelled') {
            e.preventDefault();
            e.stopPropagation();
            cancelGesture();
        }
    }, true);

    function fling(points) {
        const now = performance.now();
        const recent = points.filter((p) => now - p.t < 80);
        if (recent.length < 2) return;
        const a = recent[0], b = recent[recent.length - 1];
        let v = -(b.y - a.y) / Math.max(1, b.t - a.t);
        if (Math.abs(v) < 0.25) return;
        let last = now;
        const tick = (t) => {
            const dt = Math.min(32, t - last);
            last = t;
            const before = scrollY;
            scrollBy(0, v * dt);
            v *= Math.pow(0.995, dt);
            flingFrame = Math.abs(v) > 0.03 && scrollY !== before ? requestAnimationFrame(tick) : 0;
        };
        flingFrame = requestAnimationFrame(tick);
    }

    window.GalleryFx = {
        captureWall, playWall, appendWall: tagWall, viewerOpened, viewerClosing,
        settle: () => { settleOpening(); stopInertia(); },
        navigate, pageShown, panStart, panMove, panEnd, startPage
    };

    /* ---------------- 实验面板（正式页面不创建） ---------------- */

    if (LOCKED) {
        apply();
        return;
    }

    const lab = document.createElement('div');
    lab.className = 'fxlab';
    lab.innerHTML = `
        <button class="fxlab-pill" type="button" aria-expanded="false" aria-controls="fxlab-panel" title="动效与材质实验（Alt + X 快速切换原版 / 新版）">
            <span class="fxlab-dot" aria-hidden="true"></span><span>效果</span><b data-role="state"></b>
        </button>
        <section class="fxlab-panel" id="fxlab-panel" aria-label="动效与材质实验" hidden>
            <header class="fxlab-head"><strong>动效与材质实验</strong><button class="fxlab-x" type="button" aria-label="收起">×</button></header>
            <div class="fxlab-seg" role="group" aria-label="版本">
                <button type="button" data-ver="off">原版</button><button type="button" data-ver="on">新版</button>
            </div>
            <p class="fxlab-hint">Alt + X 随时切换对照；选择只保存在本机浏览器。</p>
            <div class="fxlab-group">分项</div>
            ${AREAS.map(([k, t, d]) => `<label class="fxlab-row"><input type="checkbox" data-area="${k}"><span><b>${t}</b><small>${d}</small></span></label>`).join('')}
            <div class="fxlab-group">浮动控件材质（批量操作条、看图器工具栏）</div>
            <div class="fxlab-seg fxlab-mat" role="group" aria-label="材质">
                <button type="button" data-mat="solid">实底</button><button type="button" data-mat="acrylic">亚克力</button><button type="button" data-mat="glass">液态玻璃</button>
            </div>
            ${EXTRAS.map(([k, t, d]) => `<label class="fxlab-row"><input type="checkbox" data-extra="${k}"><span><b>${t}</b><small>${d}</small></span></label>`).join('')}
            <div class="fxlab-group">无障碍</div>
            <label class="fxlab-row"><input type="checkbox" data-extra="reduce"><span><b>模拟“减少动效”</b><small data-role="system"></small></span></label>
        </section>`;
    document.body.appendChild(lab);
    const pill = lab.querySelector('.fxlab-pill');
    const panel = lab.querySelector('.fxlab-panel');

    function syncPanel() {
        if (LOCKED) return;   // 没有实验面板
        const on = cfg.version === 'on';
        lab.classList.toggle('is-on', on);
        lab.querySelector('[data-role="state"]').textContent = on ? '新版' : '原版';
        panel.classList.toggle('is-off', !on);
        lab.querySelectorAll('[data-ver]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ver === cfg.version)));
        lab.querySelectorAll('[data-mat]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mat === cfg.material)));
        lab.querySelectorAll('[data-area]').forEach((i) => { i.checked = !!cfg.areas[i.dataset.area]; });
        lab.querySelectorAll('[data-extra]').forEach((i) => { i.checked = !!cfg[i.dataset.extra]; });
        lab.querySelector('[data-role="system"]').textContent = '系统设置当前：' + (systemReduce.matches ? '已开启减少动效' : '未开启') + '。开启后位移和回弹全部取消，只保留短淡入淡出';
    }

    function setPanel(open) {
        panel.hidden = !open;
        pill.setAttribute('aria-expanded', String(open));
    }

    pill.addEventListener('click', () => setPanel(panel.hidden));
    lab.querySelector('.fxlab-x').addEventListener('click', () => setPanel(false));
    lab.addEventListener('click', (e) => {
        const ver = e.target.closest('[data-ver]');
        const mat = e.target.closest('[data-mat]');
        if (ver) { cfg.version = ver.dataset.ver; apply(); }
        if (mat) { cfg.material = mat.dataset.mat; apply(); }
    });
    lab.addEventListener('change', (e) => {
        const i = e.target;
        if (i.dataset.area) cfg.areas[i.dataset.area] = i.checked;
        if (i.dataset.extra) cfg[i.dataset.extra] = i.checked;
        apply();
    });
    document.addEventListener('mousedown', (e) => { if (!panel.hidden && !lab.contains(e.target)) setPanel(false); }, true);
    document.addEventListener('keydown', (e) => {
        if (e.altKey && !e.ctrlKey && e.key.toLowerCase() === 'x') {
            e.preventDefault();
            e.stopPropagation();
            cfg.version = cfg.version === 'on' ? 'off' : 'on';
            apply();
            pill.classList.remove('fxlab-flash');
            void pill.offsetWidth;
            pill.classList.add('fxlab-flash');
        } else if (e.key === 'Escape' && !panel.hidden) {
            e.stopPropagation();
            setPanel(false);
            pill.focus();
        }
    }, true);
    systemReduce.addEventListener('change', syncPanel);

    apply();
})();
