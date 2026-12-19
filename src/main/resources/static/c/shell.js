/*
 * 应用外壳：三个页面共用的顶部导航。
 * 桌面版的 <html> 带 is-desktop（<head> 里同步加上，导航不闪）：“图库 / X 收藏 / 设置”是唯一的导航，
 * 液态下另显示随滚动淡出的字标；原 MySQL 运行方式只有这一页，保留应用名和“旧图库”。
 * 在应用窗口（WebView2）里，window.iaDesktop 是通往窗口的桥：这里把网页该有、桌面软件不该有的行为收掉。
 * 没有 WebView2 时应用跑在浏览器里，这些保持浏览器原样。
 */
(function () {
    'use strict';

    const desktop = !!(window.UiCapabilities && window.UiCapabilities.desktop);
    const LAUNCH_KEY = 'ia-launched';
    const TRASH_POST_PURGE_INITIAL_DELAY_MS = 16000;
    const TRASH_POST_PURGE_POLL_MS = 2000;
    const MAX_TRASH_PURGE_POLLS = 180;

    if (!desktop) return;

    // 导航上的数量换了：只翻转变化的那几位（滚筒数字，theme-mode.js 的 CMotion.roll）；第一次填写、清空时直接写
    function setBadge(badge, total) {
        window.CMotion.roll(badge, total > 0 ? String(total) : '');
    }

    async function refreshInbox() {
        const badge = document.getElementById('nav-inbox');
        if (!badge) return;
        try {
            const response = await fetch('/api/x-import/inbox?page=0&size=1', { headers: { Accept: 'application/json' } });
            if (!response.ok) return;
            setBadge(badge, (await response.json()).totalItems);
        } catch (e) { /* 数量只是提示，读不到就不显示 */ }
    }

    let trashPurgeTimer = null;
    let trashPurgePolls = 0;

    function clearTrashPurgeTimer() {
        if (trashPurgeTimer != null && typeof clearTimeout === 'function') {
            clearTimeout(trashPurgeTimer);
        }
        trashPurgeTimer = null;
    }

    function scheduleTrashPurgePoll(delayMs) {
        if (typeof setTimeout !== 'function' || trashPurgeTimer != null || trashPurgePolls >= MAX_TRASH_PURGE_POLLS) {
            return;
        }
        trashPurgePolls += 1;
        trashPurgeTimer = setTimeout(() => {
            trashPurgeTimer = null;
            refreshTrash();
        }, delayMs);
    }

    async function refreshTrash() {
        const badge = document.getElementById('nav-trash');
        if (!badge) return;
        try {
            const response = await fetch('/api/trash?page=0&size=1', { headers: { Accept: 'application/json' } });
            if (!response.ok) return;
            const data = await response.json();
            const total = data.totalItems;
            setBadge(badge, total);
            if (total > 0 && data.startupPurgePending === true) {
                scheduleTrashPurgePoll(trashPurgePolls === 0 ? TRASH_POST_PURGE_INITIAL_DELAY_MS : TRASH_POST_PURGE_POLL_MS);
            } else {
                clearTrashPurgeTimer();
            }
        } catch (e) { /* 数量只是提示，读不到就不显示 */ }
    }

    // 刷新、查找、打印、开发者工具这类浏览器快捷键。Ctrl+A / C / V / X / Z 留给页面和输入框
    function isBrowserShortcut(e) {
        if (e.key === 'F5' || e.key === 'F7' || e.key === 'F12') return true;
        if (!e.ctrlKey || e.altKey || e.isComposing || e.keyCode === 229) return false;
        if (window.CCommands?.typing(e.target) || String(window.getSelection?.() || '')) return false;
        return (e.shiftKey ? 'cijnprt' : 'fghjlnoprtu').includes(e.key.toLowerCase());
    }

    function isExternal(link) {
        return link.origin !== location.origin && (link.protocol === 'https:' || link.protocol === 'http:');
    }

    // 外部链接交给默认浏览器：应用窗口是独立的配置，里面没有登录 X
    document.addEventListener('click', (e) => {
        const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
        if (!link) return;
        if (window.iaDesktop) {
            if (!isExternal(link)) return;
            e.preventDefault();
            window.iaDesktop('open', link.href);
        } else if (link.hasAttribute('data-external')) {
            e.preventDefault();
            fetch('/api/desktop/open-external', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: link.href })
            }).catch(() => { /* 打不开时链接本身仍可复制 */ });
        }
    });

    if (window.iaDesktop) {
        document.addEventListener('keydown', (e) => {
            if (isBrowserShortcut(e)) e.preventDefault();
        }, true);
        // 输入框和选中的文字保留系统菜单，复制粘贴要用
        document.addEventListener('contextmenu', (e) => {
            const editing = window.CCommands?.typing(e.target) || e.target instanceof Element && e.target.closest('input, textarea');
            if (!editing && !String(window.getSelection())) e.preventDefault();
        });
        if (window.CTheme) window.iaDesktop('theme', window.CTheme.get());
    }

    // sessionStorage 随窗口结束，所以这里判断的是“这次启动的第一屏”，之后切页不再重复
    function firstScreenOfLaunch() {
        try {
            if (sessionStorage.getItem(LAUNCH_KEY)) return false;
            sessionStorage.setItem(LAUNCH_KEY, '1');
            return true;
        } catch (e) { return false; /* 读不到存储就不做这个过渡 */ }
    }

    let announced = false;
    let badgesStarted = false;
    let badgeFallbackTimer = null;

    function refreshBadges() {
        if (badgesStarted) return;
        badgesStarted = true;
        if (badgeFallbackTimer != null && typeof clearTimeout === 'function') {
            clearTimeout(badgeFallbackTimer);
            badgeFallbackTimer = null;
        }
        refreshInbox();
        refreshTrash();
    }

    function scheduleBadges(delayMs) {
        if (badgesStarted) return;
        if (typeof setTimeout === 'function') {
            setTimeout(refreshBadges, delayMs);
        } else {
            refreshBadges();
        }
    }

    // 首屏作品已上墙：窗口这时才显现。顶栏不动，作品区淡入，接在启动图之后；非阻塞的导航角标延后到首屏上墙后再读
    function ready() {
        scheduleBadges(120);
        if (announced || !window.iaDesktop) return;
        announced = true;
        window.iaDesktop('ready', '');
        const content = document.querySelector('.wall-wrap');
        if (!content || !firstScreenOfLaunch() || window.CMotion.reduced()) return;
        content.animate(
            [{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }],
            { duration: 280, delay: 60, easing: 'cubic-bezier(.2, 0, 0, 1)', fill: 'backwards' }
        );
    }

    window.AppShell = { refreshInbox, refreshTrash, ready };
    if (document.querySelector('.wall-wrap')) {
        if (typeof setTimeout === 'function') {
            badgeFallbackTimer = setTimeout(refreshBadges, 1500);
        }
    } else {
        refreshBadges();
    }
})();

/* 只有桌面工具条使用 SVG 折射。其余内核保留同一透明度的磨砂。 */
(function (doc) {
    'use strict';
    const html = doc.documentElement;
    if (!html || /^\/m(?:\/|$)/.test(window.location.pathname)) return;
    const mast = doc.querySelector('.masthead');
    // 图库由 c-gallery.js 同时管理滚动和收起，其余两列顶栏共用这里的滚动状态。
    if (mast && mast.classList.contains('masthead-page')) {
        const sync = () => mast.classList.toggle('is-scrolled', window.scrollY > 4);
        window.addEventListener('scroll', sync, { passive: true });
        sync();
    }
    if (!window.chrome || !window.CSS?.supports('backdrop-filter', 'blur(1px) url(#lens)') || !window.ResizeObserver) return;
    const svgNS = 'http://www.w3.org/2000/svg';
    const liquid = { rim: 20, depth: 24, mag: .10, disp: .18 };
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

    const capsules = doc.querySelectorAll('.mast-nav, .mast-actions, .omnibox, .batchbar, .sv-top-right, #sv-back, .toast, .sv-notice, .glass-pill');
    const filters = new Map();
    function update(node) {
        const w = node.offsetWidth, h = node.offsetHeight;
        if (html.dataset.glass !== 'liquid' || !w || !h) return;
        const f = filters.get(node) || newFilter();
        if (f.getAttribute('width') === String(w) && f.getAttribute('height') === String(h)) return;
        filters.set(node, f);
        writeFilter(f, w, h, h / 2, liquid);
        node.style.setProperty('--lens', 'url(#' + f.id + ')');
        // CSS 的百分比 padding 基于宽度，纵向内缩单独按高度换算。
        node.style.setProperty('--core-y', h * .22 + 'px');
        node.classList.add('lens-ready');
    }
    function sweep(node) {
        if (html.dataset.motion === 'reduced' || html.dataset.glass !== 'liquid') return;
        node.classList.remove('lq-sweep');
        void node.offsetWidth;
        node.classList.add('lq-sweep');
    }
    const observer = new ResizeObserver(entries => entries.forEach(entry => update(entry.target)));
    for (const node of capsules) {
        node.classList.add('lg-lens');
        observer.observe(node, { box: 'border-box' });
        node.addEventListener('pointerenter', () => sweep(node));
        node.addEventListener('pointerup', () => sweep(node));
        node.addEventListener('pointerleave', () => node.style.removeProperty('--spec-a'));
        node.addEventListener('pointermove', e => {
            if (html.dataset.glass !== 'liquid' || html.dataset.motion === 'reduced') return;
            const r = node.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
            node.style.setProperty('--spec-a', Math.atan2(x - r.width / 2, r.height / 2 - y) + 'rad');
            node.style.setProperty('--mx', x + 'px');
            node.style.setProperty('--my', y + 'px');
        }, { passive: true });
    }
    window.CTheme.onPreferences(() => capsules.forEach(update));
})(document);
