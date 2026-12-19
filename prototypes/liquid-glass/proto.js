/*
 * Liquid Glass 原型 · 交互（第一批）
 *
 * 结构（由下往上读）：
 *   数据（离线合成作品）→ 主题与玻璃（tokens.js 的 glassAt 写 CSS 变量）→ 统一动作表 ACTIONS
 *   → 一个菜单组件（右键 / ⋯ / 显示 / 看图器更多 / X / 回收站 / 手机动作单，二级菜单三种样式）
 *   → 作者 / 标签选择器 → 命令面板 → 图库 / X / 回收站 / 设置 → 看图器（可打断开合 + Inspector）→ 手机 → 控制面板与快捷键。
 * 规则：所有命令只在 ACTIONS 里定义一次（名字、快捷键、危险标记），菜单、命令面板、快捷键都从这里取，保证“同一件事只有一个名字”。
 */
(function () {
    'use strict';
    const LG = window.LG, S = window.Spring, Lq = window.Liquid;
    const root = document.documentElement;
    const $ = (id) => document.getElementById(id);
    const h = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

    /* ===================== 图标（线性 24 栅格） ===================== */
    const ICON = {
        open: 'M14 4h6v6M20 4l-9 9M10 4H4v16h16v-6', edit: 'M4.5 19.5 5.5 15 15.5 5a2.1 2.1 0 0 1 3 3l-10 10-4 1.5Z',
        tag: 'M4 12V4h8l8 8-8 8Z M8 8h.01', copy: 'M8 8h12v12H8Z M4 16V4h12', save: 'M12 4v11m0 0-4-4m4 4 4-4M5 19h14',
        link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1', folder: 'M4 7h6l2 2h8v10H4Z',
        trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13', info: 'M12 11v6M12 7.5h.01 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z',
        fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', one: 'M10 7l2-2v14M8 19h8', sort: 'M7 5v14m0 0-3-3m3 3 3-3M17 19V5m0 0-3 3m3-3 3 3',
        grid: 'M4 4h7v7H4Z M13 4h7v7h-7Z M4 13h7v7H4Z M13 13h7v7h-7Z', check: 'M5 12l4 4 10-10', moon: 'M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10Z',
        sync: 'M20 11a8 8 0 0 0-14.9-3M4 4v4h4 M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4', archive: 'M4 5h16v4H4Z M6 9v10h12V9 M10 13h4', skip: 'M7 7l10 10M17 7 7 17',
        restore: 'M4 12a8 8 0 1 0 2.3-5.6M4 4v5h5', gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1',
        search: 'M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z M16 16l4.5 4.5', go: 'M5 12h14m0 0-5-5m5 5-5 5', person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z M4 20a8 8 0 0 1 16 0',
        spark: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6', key: 'M8 15a4 4 0 1 1 3.9-5H21v3h-2v2h-3v-2h-4.1A4 4 0 0 1 8 15Z',
        phone: 'M8 3h8v18H8Z M11 18h2'
    };
    const icon = (name) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[name] || ''}"/></svg>`;

    /* ===================== 离线合成作品 ===================== */
    const { rng, drawArt } = window.Art; // 离线合成作品：主原型和 lab/ 的对照页共用 art.js
    const toneOf = (c) => { const t = document.createElement('canvas'); t.width = t.height = 6; const g = t.getContext('2d'); g.drawImage(c, 0, 0, 6, 6); const d = g.getImageData(0, 0, 6, 6).data; let R = 0, G = 0, B = 0; for (let i = 0; i < d.length; i += 4) { R += d[i]; G += d[i + 1]; B += d[i + 2]; } const n = d.length / 4; return `rgb(${R / n | 0} ${G / n | 0} ${B / n | 0})`; };
    /** 看图器的“作品房间”：把作品画进 48×64 的小画布模糊一次，放大铺满。没有任何运行时滤镜（实测比整窗实时纱拖图快 3 倍） */
    function bakeRoom(work) {
        if (work.room) return work.room;
        const c = document.createElement('canvas'); c.width = 48; c.height = 64; const g = c.getContext('2d');
        g.filter = 'blur(3px) saturate(1.35)'; g.drawImage(work.canvas, -6, -8, 60, 80);
        return (work.room = `url(${c.toDataURL('image/png')})`);
    }

    const AUTHORS = ['三月', 'ほしの', 'Rin', '小町', 'mizu', '青嵐', 'Kaede', '夕凪', '七瀬', 'tsuki'];
    const TAGS = ['风景', '夏天', '逆光', '人物', '夜景', '线稿', '厚涂', '水彩', '猫', '城市'];
    const TITLES = ['夏の終わり', '雨上がり', '青い時間', '夜行列車', '白昼夢', 'ひとやすみ', '灯台', '花火の前', '窓辺', '星を拾う', '海辺の午後', '雪明かり', '放課後', '風の通り道', '遠雷', '月の裏側'];
    const STYLES = ['scene', 'night', 'line', 'portrait', 'scene', 'line'];
    const RATIOS = [1.33, 0.75, 1.41, 1, 0.7, 1.5, 1.25, 0.8, 1.78, 1.41];
    const WORKS = Array.from({ length: 48 }, (_, i) => {
        const r = rng(i + 101), ratio = RATIOS[i % RATIOS.length], canvas = drawArt(i + 1, 300, Math.round(300 * ratio), STYLES[i % STYLES.length]);
        const tags = TAGS.filter(() => r() < .22).slice(0, 3);
        return { id: i + 1, title: i % 7 === 5 ? '' : TITLES[i % TITLES.length], author: AUTHORS[Math.floor(r() * AUTHORS.length)], tags, pages: i % 4 === 0 ? 2 + (i % 3) : 1,
            ratio, canvas, img: canvas.toDataURL('image/jpeg', .86), tone: toneOf(canvas), source: i % 3 !== 2, order: i };
    });
    const titleOf = (w) => w.title || w.author || '未命名作品';
    const X_ITEMS = WORKS.slice(8, 20).map((w, i) => ({ ...w, handle: '@artist_' + (i + 11) }));
    const TRASH = WORKS.slice(40, 43).map((w, i) => ({ ...w, days: [27, 12, 3][i] }));

    /* ===================== 状态 ===================== */
    const KEY = 'lg-proto-v4'; // 定稿：材质只剩 液态 / 磨砂 / 实色（liquid 的含义变成原液态·强），护栏固定映射，旧存档作废
    const DEF = { palette: 'neutral', mode: 'light', glass: 50, guard: 'remap', glassMode: 'liquid', mesh: 'static', sub: 'drill', motion: 'carry', veil: 'room', type: 'modern', scene: 'gallery', density: 'roomy', sort: 'newest' };
    const PRESET = 'smooth'; // Q3 = A：大动作柔和、菜单利落、批量条与提示条灵动（各调用处直接指定），不再有全局弹性选项
    const state = { ...DEF, ...(() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } })(), scope: 'all', authors: new Set(), tags: new Set(), q: '', selecting: false, selected: new Set(), xSel: new Set(), tSel: new Set() };
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.keys(DEF).map((k) => [k, state[k]])))); } catch (e) { /* 无存储 */ } };
    const palette = () => LG.PALETTES.find((p) => p.id === state.palette) || LG.PALETTES[0];

    /* ===================== 体验档位：系统设置 + 应用选择 → 一组令牌 ===================== */
    const mq = { motion: matchMedia('(prefers-reduced-motion: reduce)'), trans: matchMedia('(prefers-reduced-transparency: reduce)'), contrast: matchMedia('(prefers-contrast: more)') };
    const exp = {};
    function resolveExperience() {
        exp.motion = state.motion === 'reduced' || mq.motion.matches ? 'reduced' : state.motion;
        exp.glass = state.glassMode === 'solid' || mq.trans.matches || mq.contrast.matches ? 'solid' : state.glassMode; // frosted / liquid / solid
        exp.mesh = state.mesh === 'drift' && exp.motion === 'reduced' ? 'static' : state.mesh;
        root.dataset.motion = exp.motion; root.dataset.glass = exp.glass; root.dataset.mesh = exp.mesh;
    }
    Object.values(mq).forEach((m) => m.addEventListener('change', () => { resolveExperience(); applyGlass(); }));
    const reduced = () => exp.motion === 'reduced';
    const springOpts = (extra) => ({ spring: S.PRESETS[PRESET], mode: exp.motion === 'restart' ? 'restart' : 'carry', ...extra });
    /** 一次性动画用的弹簧缓动：解析解采样成 linear()，返回 { easing, duration } */
    function springEasing(p = S.PRESETS[PRESET]) {
        const d = S.settle(p, 1, 0, 300), pts = [];
        for (let i = 0; i <= 40; i++) pts.push((1 - S.solve(p, 1, 0, (d * i) / 40)[0]).toFixed(4));
        return { easing: `linear(${pts.join(', ')})`, duration: Math.round(d * 1000) };
    }
    /**
     * 弹出：浮层从触发它的按钮（或右键的那个点）长出来——位移一根弹簧、尺寸一根带回弹的弹簧，内容稍晚淡入（liquid.js 的 grow）。
     * 关闭时缩回按钮；缩到一半又点了同一个按钮，就从当前速度长回去（node._dead 防止被移除）。减少动效时只淡入淡出。
     */
    const rectOf = (a) => (a instanceof Element ? a.getBoundingClientRect() : a && a.x != null ? a : null);
    function popIn(node, from, content) {
        node._dead = false;
        if (reduced()) { node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120 }); return; }
        const r = rectOf(from);
        if (!r) { const a = S.animator(node, { sx: 0.96, sy: 0.96, o: 0 }); a.to({ sx: 1, sy: 1, o: 1 }, springOpts({ spring: S.PRESETS.snappy })); return; }
        node._grow = Lq.grow(node, r, content);
    }
    function popOut(node, done, to) {
        node._dead = true; node.style.pointerEvents = 'none'; // 正在缩回的浮层不接点击
        const fin = () => { if (!node._dead) return; node.remove(); if (done) done(); };
        if (node._grow && !reduced()) { node._grow.close(rectOf(to)).then(fin); return; }
        const a = node.animate([{ opacity: 1 }, { opacity: 0, scale: reduced() ? '1' : '.98' }], { duration: reduced() ? 100 : 120, easing: 'ease-out', fill: 'forwards' });
        a.onfinish = fin;
    }

    /* ===================== 主题与玻璃 ===================== */
    const trip = (rgb) => rgb.map((v) => Math.round(v * 255)).join(' ');
    const setVar = (k, v) => root.style.setProperty(k, v);
    let colors = null;
    function grain(alpha) {
        const c = document.createElement('canvas'); c.width = c.height = 96; const g = c.getContext('2d'), d = g.createImageData(96, 96), r = rng(7);
        // 透明度固定、只让灰度随机：平均值与 tokens.js 的颗粒模型一致，单点亮度峰值比“透明度也随机”低一半（实测会吃掉对比度余量）
        for (let i = 0; i < d.data.length; i += 4) { const v = r() * 255; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = Math.round(alpha * 255); }
        g.putImageData(d, 0, 0); return `url(${c.toDataURL('image/png')})`;
    }
    const GRAIN = { light: grain(LG.GLASS.grain.light), dark: grain(LG.GLASS.grain.dark) };
    function applyTheme() {
        const pal = palette(); colors = LG.resolve(pal, state.mode);
        root.dataset.mode = state.mode; root.dataset.palette = pal.id; root.dataset.type = state.type; root.dataset.density = state.density; root.dataset.veil = state.veil;
        const hx = LG.hex;
        setVar('--canvas', hx(colors.canvas)); setVar('--canvas-rgb', trip(colors.canvas));
        setVar('--ink', hx(colors.ink)); setVar('--ink-rgb', trip(colors.ink)); setVar('--ink2', hx(colors.ink2)); setVar('--muted', hx(colors.muted));
        setVar('--accent', hx(colors.accent)); setVar('--accent-text', hx(colors.accentText)); setVar('--glass-accent', hx(colors.glassAccent)); setVar('--danger', hx(colors.danger));
        setVar('--tint-rgb', trip(colors.tint));
        setVar('--mesh', backdrop(pal[state.mode]));
        root.dataset.group = pal.group; // 经典 3 套：静止色雾；天色 5 套：视口固定四段天幕（不叠色雾）
        setVar('--grain-img', GRAIN[state.mode]);
        setVar('--sheen', String(LG.GLASS.sheen[state.mode]));
        resolveExperience(); applyGlass();
    }
    /** 画布背景：经典三套是 4 个色雾节点（径向渐变），天色五套是天顶 → 地平线四段天幕（与 src 的 --sky-1..4 同一写法） */
    function backdrop(t, grow = 1) {
        if (t.sky) return `linear-gradient(180deg, ${t.sky.map((c, i) => `${LG.css(c)} ${[0, 34, 70, 100][i]}%`).join(', ')})`;
        return t.nodes.map((n) => `radial-gradient(${n.r[0] * grow}% ${n.r[1] * grow}% at ${n.at[0]}% ${n.at[1]}%, ${LG.css(n.c)}, transparent 72%)`).join(', ');
    }
    const ROLE = { ink: '正文', ink2: '次要', glassAccent: '链接' };
    const TIER = { chrome: '工具条', popover: '浮层', panel: '面板' };
    function applyGlass() {
        const pal = palette(), k = state.glass / 100, mode = state.mode;
        const guard = state.guard === 'off' ? false : state.guard === 'remap' ? 'remap' : true;
        const o = LG.GLASS.optics[mode];
        setVar('--optics', `saturate(${o.sat}) contrast(${o.con}) brightness(${o.bri})`);
        const rows = [`滑块 ${state.glass} · 护栏：${{ remap: '映射', clamp: '托底', off: '关闭' }[state.guard]}${exp.glass === 'solid' ? ' · 实色（降低透明度）' : ''}`, '档    α 滑块→实际 下限  模糊      最坏背景对比度'];
        for (const tier of ['chrome', 'popover', 'panel']) {
            const t = LG.glassAt(pal, mode, tier, k, guard);
            // 模糊预算：越不透明，背景透出越少，模糊半径按 (1−α)/0.5 缩小（下限 45%）。实测开销 ≈ 面积 × 半径
            const blur = Math.round(t.blur * Math.min(1, Math.max(0.45, (1 - t.a) / 0.5)));
            const key = tier === 'popover' ? 'pop' : tier;
            setVar(`--${key}-a`, t.a.toFixed(3)); setVar(`--${key}-blur`, blur + 'px');
            const cr = LG.GLASS.tiers[tier].roles.map((r) => `${ROLE[r]} ${LG.minContrast(colors[r], t).min.toFixed(1)}`).join(' ');
            const fail = LG.GLASS.tiers[tier].roles.some((r) => LG.minContrast(colors[r], t).min < LG.GLASS.target);
            rows.push(`${TIER[tier].padEnd(3, '　')} .${(t.slider * 100).toFixed(0).padStart(2, '0')}→.${Math.round(t.a * 100).toString().padStart(2, '0')}    .${Math.round(t.floor * 100)}  ${t.blur}→${blur}px  ${exp.glass === 'solid' ? '实色' : cr}${fail && exp.glass !== 'solid' ? '  ✗ 低于 4.6' : ''}`);
        }
        const now = (tier, role) => LG.minContrast(LG.hexToRgb(LG.NOW.text[mode][role]), LG.nowAt(mode, tier, k)).min.toFixed(2);
        rows.push(`现状同档（最坏背景）：工具条正文 ${now('chrome', 'ink')} · 面板次要 ${now('panel', 'ink2')}`);
        $('p-readout').textContent = rows.join('\n');
        $('p-glass-out').textContent = state.glass;
        const sr = document.getElementById('set-readout'); if (sr) sr.textContent = rows.slice(2, 5).join('\n');
    }

    /* ===================== 液态玻璃：透镜、光边、按压、滑行选中、浮层生长都在 liquid.js；手机性能优先，不挂透镜也不滑行 ===================== */
    document.querySelectorAll('.lg-lens').forEach((n) => { if (!n.closest('.phone')) Lq.lens(n); });
    ['#nav', '#filters .seg', '#s-x .page-head .seg'].forEach((q) => Lq.travel(document.querySelector(q), '[aria-pressed="true"], [aria-current="true"]'));
    Lq.travel(document.querySelector('#inspector .insp-tabs'), '[aria-selected="true"]');
    document.querySelector('#s-x .page-head .seg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) b.parentElement.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); });

    /* ===================== 提示条 ===================== */
    let toastTimer = 0; const toastAnim = S.animator($('toast'), { y: 14, o: 0 });
    function toast(text, undo) {
        const t = $('toast'); t.innerHTML = ''; t.append(h('span', '', text));
        if (undo) { const b = h('button', 'btn', '撤销'); b.onclick = () => { undo(); hideToast(); }; t.append(b); }
        const fresh = t.hidden; t.hidden = false;
        if (reduced()) toastAnim.set({ y: 0, o: 1 }); else { if (fresh) toastAnim.set({ y: 14, o: 0 }); toastAnim.to({ y: 0, o: 1 }, springOpts({ spring: S.PRESETS.lively })); }
        clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, 2600);
    }
    function hideToast() { toastAnim.to({ y: 10, o: 0 }, springOpts({ spring: S.PRESETS.snappy })).then(() => { if (toastAnim.value.o < .05) $('toast').hidden = true; }); }

    /* ===================== 统一动作表 ===================== */
    // kw：拼音首字母等别名，命令面板可以用（hsz → 回收站）
    const A = {
        open: { label: '打开', icon: 'open', key: 'Enter', run: (c) => openViewer(c.work, c.from) },
        edit: { label: '编辑信息…', icon: 'edit', key: 'E', kw: 'bianji bj', run: (c) => openViewer(c.work, c.from, 'edit') },
        author: { label: '改作者…', icon: 'person', run: (c) => toast(`（原型）为“${titleOf(c.work)}”改作者`) },
        addTag: { label: '加标签…', icon: 'tag', run: (c) => toast(`（原型）为“${titleOf(c.work)}”加标签`) },
        clearTags: { label: '移除全部标签', icon: 'skip', enabled: (c) => c.work && c.work.tags.length > 0, run: (c) => { const old = c.work.tags; c.work.tags = []; toast('已移除全部标签', () => { c.work.tags = old; }); } },
        copy: { label: '复制图片', icon: 'copy', key: 'Ctrl C', run: () => toast('已复制图片') },
        saveAs: { label: '另存为…', icon: 'save', key: 'Ctrl S', run: () => toast('（原型）打开系统“另存为”') },
        original: { label: '原图（新窗口）', icon: 'open', run: () => toast('（原型）在新窗口打开原图') },
        source: { label: '来源链接', icon: 'link', enabled: (c) => c.work && c.work.source, run: () => toast('（原型）打开来源链接') },
        reveal: { label: '在资源管理器中显示', icon: 'folder', run: () => toast('（原型）在资源管理器中定位原图') },
        trash: { label: '移入回收站…', icon: 'trash', key: 'Del', danger: true, kw: 'huishouzhan hsz shanchu sc 删除', run: (c) => toast(`已将“${titleOf(c.work)}”移入回收站`, () => toast('已撤销')) },
        info: { label: '作品信息', icon: 'info', key: 'I', run: () => toggleInspector('info') },
        ai: { label: 'AI 分析', icon: 'spark', run: () => openInspector('ai') },
        fit: { label: '适应窗口', icon: 'fit', key: '0', run: () => toast('适应窗口') },
        actual: { label: '原始大小', icon: 'one', key: '1', run: () => toast('原始大小') },
        sortNew: { label: '最新归档', group: 'sort', checked: () => state.sort === 'newest', run: () => setSort('newest') },
        sortOld: { label: '最早归档', group: 'sort', checked: () => state.sort === 'oldest', run: () => setSort('oldest') },
        sortTitle: { label: '标题 A–Z', group: 'sort', checked: () => state.sort === 'title', run: () => setSort('title') },
        sortAuthor: { label: '作者 A–Z', group: 'sort', checked: () => state.sort === 'author', run: () => setSort('author') },
        roomy: { label: '舒展', group: 'density', checked: () => state.density === 'roomy', run: () => setDensity('roomy') },
        compact: { label: '紧凑', group: 'density', checked: () => state.density === 'compact', run: () => setDensity('compact') },
        select: { label: '选择多件', icon: 'check', kw: 'xuanze xz', scenes: ['gallery'], run: () => setSelecting(!state.selecting) },
        import: { label: '导入作品…', icon: 'save', key: 'Ctrl O', kw: 'daoru dr', scenes: ['gallery'], run: () => toast('（原型）打开导入对话框') },
        theme: { label: '切换浅色 / 深色', icon: 'moon', key: 'Ctrl Shift L', kw: 'shense ss qianse qs', run: () => { state.mode = state.mode === 'dark' ? 'light' : 'dark'; applyTheme(); syncPanel(); save(); } },
        goGallery: { label: '前往图库', icon: 'go', key: 'Ctrl 1', kw: 'tuku tk', run: () => setScene('gallery') },
        goX: { label: '前往 X 收藏', icon: 'go', key: 'Ctrl 2', kw: 'shoucang sc', run: () => setScene('x') },
        goTrash: { label: '前往回收站', icon: 'go', key: 'Ctrl 3', kw: 'huishouzhan hsz', run: () => setScene('trash') },
        goSettings: { label: '前往设置', icon: 'gear', key: 'Ctrl ,', kw: 'shezhi sz', run: () => setScene('settings') },
        xSync: { label: '同步最新收藏', icon: 'sync', kw: 'tongbu tb', scenes: ['x'], run: () => toast('（原型）同步最新收藏：确认费用后开始') },
        xBackfill: { label: '继续拉取更早收藏', icon: 'sync', scenes: ['x'], run: () => toast('（原型）继续拉取更早收藏') },
        xLimit: { label: '每次读取条数…', icon: 'gear', run: () => goSetting('x') },
        xArchive: { label: '归档', icon: 'archive', key: 'A', run: (c) => xAct('归档', c) },
        xSkip: { label: '跳过', icon: 'skip', key: 'S', run: (c) => xAct('跳过', c) },
        xArchiveRest: { label: '归档选中，跳过本页其余…', icon: 'archive', run: () => toast(`（原型）归档 ${state.xSel.size} 件，跳过本页其余 ${X_ITEMS.length - state.xSel.size} 件？`) },
        xOpen: { label: '在 X 上打开', icon: 'link', run: () => toast('（原型）在浏览器打开原帖') },
        xClear: { label: '取消选择', icon: 'skip', run: () => { state.xSel.clear(); renderX(); } },
        tRestore: { label: '恢复', icon: 'restore', run: (c) => tAct('已恢复', c) },
        tPurge: { label: '永久删除…', icon: 'trash', danger: true, run: (c) => tAct('（原型）按住确认后永久删除', c) },
        tAll: { label: '全选本页', icon: 'grid', run: () => { TRASH.forEach((w) => state.tSel.add(w.id)); renderTrash(); } },
        tEmpty: { label: '清空回收站…', icon: 'trash', danger: true, kw: 'qingkong qk', scenes: ['trash'], run: () => toast('（原型）清空回收站：按住 1 秒确认') },
        mSave: { label: '保存到相册', icon: 'save', run: () => toast('长按图片，用系统菜单保存到相册') },
        palette: { label: '命令面板', icon: 'search', key: 'Ctrl K', run: () => openPalette('') },
        shortcuts: { label: '全部命令与快捷键', icon: 'key', key: '?', kw: 'kuaijiejian kjj', run: () => openPalette('>') }
    };
    const SEP = '-';
    const sub = (label, iconName, items) => ({ sub: label, icon: iconName, items });
    function workMenu(where) {
        return [where !== 'viewer' && 'open', 'edit', sub('整理', 'tag', ['author', 'addTag', 'clearTags']), SEP, 'copy', 'saveAs', sub('打开于', 'open', ['original', 'source', 'reveal']),
            where === 'viewer' && SEP, where === 'viewer' && 'fit', where === 'viewer' && 'actual', SEP, 'trash'].filter(Boolean);
    }
    const VIEW_MENU = [{ label: '排序' }, 'sortNew', 'sortOld', 'sortTitle', 'sortAuthor', SEP, { label: '密度' }, 'roomy', 'compact'];
    const MOBILE_MENU = ['open', sub('打开于', 'open', ['original', 'source']), SEP, 'mSave'];

    /* ===================== 菜单组件 ===================== */
    let menu = null; // { root, viewport, page, items, active, ctx, anchor, child, sheet }
    function normalize(e) { return e === SEP ? { sep: true } : typeof e === 'string' ? { id: e } : e; }
    function buildPage(m, entries, title) {
        const page = h('div', 'menu-page'), items = [];
        if (title) { const b = itemEl({ label: title, icon: null, back: true }); b.classList.add('menu-back'); b.onclick = () => drill(m, null); page.append(b, h('div', 'menu-sep')); items.push(b); }
        entries.map(normalize).forEach((e) => {
            if (e.sep) { page.append(h('div', 'menu-sep')); return; }
            if (e.label && !e.id && !e.sub) { page.append(h('div', 'menu-label', e.label)); return; }
            if (e.sub && (state.sub === 'flat' && !m.sheet)) { // 扁平分组：二级内容直接列在这一层
                page.append(h('div', 'menu-label', e.sub));
                const wrap = h('div', 'flat-sub'); e.items.forEach((id) => { const b = actionItem(m, id); wrap.append(b); items.push(b); }); page.append(wrap); return;
            }
            const b = e.sub ? itemEl({ label: e.sub, icon: e.icon, chev: true }) : actionItem(m, e.id);
            if (e.sub) { b.setAttribute('aria-haspopup', 'menu'); b.onclick = () => openSub(m, b, e); b._sub = e; }
            page.append(b); items.push(b);
        });
        m.items = items.filter((b) => b.getAttribute('aria-disabled') !== 'true'); m.active = -1;
        page.addEventListener('pointermove', (ev) => { const b = ev.target.closest('.menu-item'); if (b && m.items.includes(b)) hover(m, b); });
        return page;
    }
    function itemEl({ label, icon: ic, key, chev, back, checked, danger }) {
        const b = h('button', 'menu-item' + (danger ? ' danger' : '')); b.type = 'button'; b.setAttribute('role', checked != null ? 'menuitemradio' : 'menuitem');
        if (checked != null) b.setAttribute('aria-checked', String(checked));
        b.innerHTML = `<span class="ic">${back ? '‹' : checked ? icon('check') : ic ? icon(ic) : ''}</span><span class="lb"></span>${key ? `<span class="kb">${key}</span>` : chev ? '<span class="chev">›</span>' : '<span></span>'}`;
        b.querySelector('.lb').textContent = label; return b;
    }
    function actionItem(m, id) {
        const a = A[id], ok = !a.enabled || a.enabled(m.ctx);
        const b = itemEl({ label: a.label, icon: a.icon, key: a.key, danger: a.danger, checked: a.checked ? a.checked(m.ctx) : null });
        if (!ok) b.setAttribute('aria-disabled', 'true');
        b.onclick = () => { if (!ok) return; closeMenu(); a.run(m.ctx); };
        return b;
    }
    function hover(m, b) {
        if (m.items[m.active] === b) return;
        m.items.forEach((x) => x.classList.toggle('active', x === b)); m.active = m.items.indexOf(b); b.focus({ preventScroll: true });
        // 侧开级联：悬停 110ms 才展开（hover intent）；指针正朝已展开的子菜单移动（安全三角内）时，不急着关
        if (state.sub === 'cascade' && !m.sheet && !m.isChild) {
            clearTimeout(m.hoverT);
            if (b._sub) m.hoverT = setTimeout(() => openSub(m, b, b._sub), 110);
            else if (m.child) m.hoverT = setTimeout(() => closeChild(m), inSafeTriangle(m) ? 300 : 0);
        }
    }
    function move(m, d) { if (!m.items.length) return; const n = m.active < 0 ? (d > 0 ? 0 : m.items.length - 1) : (m.active + d + m.items.length) % m.items.length; hover(m, m.items[n]); }

    let dying = null; // 正在缩回按钮的菜单
    function openMenu(entries, anchor, ctx = {}) {
        if (menu && anchor instanceof Element && menu.anchor === anchor && !menu.sheet) { closeMenu(); return null; } // 再点一次同一个按钮：收起
        if (dying && anchor instanceof Element && dying.anchor === anchor && dying.root.isConnected && dying.root._grow && !reduced()) { // 缩到一半反悔：接着长回去
            closeMenu(true); closePicker();
            const m = dying; dying = null; m.root._dead = false; m.root.style.pointerEvents = ''; m.root._grow.reopen(); anchor.setAttribute('aria-expanded', 'true'); menu = m; return m;
        }
        closeMenu(true); closePicker();
        const sheet = state.scene === 'mobile';
        const m = { ctx, anchor: anchor instanceof Element ? anchor : null, sheet, stack: [], pts: [] };
        const rootEl = h('div', (sheet ? 'sheet' : 'menu') + ' lg lg-pop'); rootEl.setAttribute('role', 'menu');
        if (sheet) rootEl.append(h('div', 'grab'));
        const vp = h('div', 'menu-viewport'); rootEl.append(vp);
        m.root = rootEl; m.viewport = vp; m.page = buildPage(m, entries, null); vp.append(m.page);
        m.stack.push({ entries });
        if (sheet) {
            const cancel = h('button', 'btn', '取消'); cancel.style.cssText = 'width:100%;height:48px;margin-top:8px;font-size:16px'; cancel.onclick = () => closeMenu(); rootEl.append(cancel);
            m.back = h('div', 'sheet-back'); m.back.onclick = () => closeMenu(); $('phone').append(m.back, rootEl); sheetDrag(m);
            const a = S.animator(rootEl, { y: 420 }); m.anim = a; if (reduced()) a.set({ y: 0 }); else a.to({ y: 0 }, springOpts());
        } else {
            document.body.append(rootEl); place(rootEl, anchor);
            popIn(rootEl, anchor, vp);
            if (m.anchor) m.anchor.setAttribute('aria-expanded', 'true');
        }
        rootEl.addEventListener('pointermove', (ev) => { m.pts.push([ev.clientX, ev.clientY]); if (m.pts.length > 3) m.pts.shift(); });
        menu = m;
        requestAnimationFrame(() => { if (menu === m) { if (ctx.keyboard) move(m, 1); else rootEl.focus(); } });
        rootEl.tabIndex = -1;
        return m;
    }
    function place(node, anchor) {
        const w = node.offsetWidth, hh = node.offsetHeight, vw = innerWidth - 330, vh = innerHeight;
        let x, y, origin;
        if (anchor instanceof Element) {
            const r = anchor.getBoundingClientRect();
            x = Math.min(Math.max(8, r.right - w), vw - w - 8); y = r.bottom + 6; origin = 'top right';
            if (y + hh > vh - 8) { y = r.top - hh - 6; origin = 'bottom right'; }
        } else { x = Math.min(anchor.x, vw - w - 8); y = Math.min(anchor.y, vh - hh - 8); origin = 'top left'; }
        node.style.left = Math.max(8, x) + 'px'; node.style.top = Math.max(8, y) + 'px'; node.style.setProperty('--origin', origin);
    }
    function closeMenu(instant) {
        const m = menu; if (!m) return; menu = null;
        closeChild(m, true);
        if (m.anchor) m.anchor.setAttribute('aria-expanded', 'false');
        if (m.sheet) { m.back.remove(); if (instant || reduced()) m.root.remove(); else m.anim.to({ y: m.root.offsetHeight + 30 }, springOpts()).then(() => m.root.remove()); return; }
        if (instant) { m.root.remove(); if (dying === m) dying = null; return; }
        if (dying && dying !== m && dying.root.isConnected) dying.root.remove();
        dying = m; popOut(m.root, () => { if (dying === m) dying = null; }, m.anchor);
    }
    /** 二级菜单：就地下钻 / 侧开级联；扁平分组在 buildPage 里已经展开，不会走到这里 */
    function openSub(m, item, e) {
        if (state.sub === 'cascade' && !m.sheet && !m.isChild) { openChild(m, item, e); return; }
        drill(m, e);
    }
    function drill(m, e) {
        const vp = m.viewport, old = m.page, h0 = vp.offsetHeight, back = !e;
        if (back) m.stack.pop(); else m.stack.push({ entries: e.items, title: e.sub });
        const top = m.stack[m.stack.length - 1];
        m.root.style.width = m.root.offsetWidth + 'px'; // 下钻时宽度不跳
        const page = buildPage(m, top.entries, m.stack.length > 1 ? top.title : null);
        old.style.cssText = 'position:absolute;left:0;right:0;top:0'; vp.append(page); m.page = page;
        const h1 = page.offsetHeight;
        if (reduced()) old.remove();
        else {
            const { easing, duration } = springEasing(S.PRESETS.snappy), dir = back ? -1 : 1;
            vp.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration, easing });
            old.animate([{ translate: '0 0', opacity: 1 }, { translate: `${-dir * 28}% 0`, opacity: 0 }], { duration: 180, easing: 'ease-out', fill: 'forwards' }).onfinish = () => old.remove();
            page.animate([{ translate: `${dir * 28}% 0`, opacity: 0 }, { translate: '0 0', opacity: 1 }], { duration, easing });
        }
        // 下钻后高亮第一条真正的命令（跳过“‹ 返回”行）；返回上一层时高亮第一条
        hover(m, m.items[m.stack.length > 1 && m.items.length > 1 ? 1 : 0]);
    }
    function openChild(m, item, e) {
        if (m.child && m.child.parentItem === item) return;
        closeChild(m, true);
        const c = { isChild: true, ctx: m.ctx, parent: m, parentItem: item, pts: [] };
        c.root = h('div', 'menu lg lg-pop'); c.root.setAttribute('role', 'menu'); c.root.tabIndex = -1;
        c.viewport = h('div', 'menu-viewport'); c.root.append(c.viewport); c.page = buildPage(c, e.items, null); c.viewport.append(c.page);
        document.body.append(c.root);
        const r = item.getBoundingClientRect(), pr = m.root.getBoundingClientRect(), w = c.root.offsetWidth;
        const right = pr.right + w + 4 < innerWidth - 330;
        c.root.style.left = (right ? pr.right - 4 : pr.left - w + 4) + 'px'; c.root.style.top = Math.min(r.top - 6, innerHeight - c.root.offsetHeight - 8) + 'px';
        c.root.style.setProperty('--origin', right ? 'top left' : 'top right'); c.side = right ? 'right' : 'left';
        c.root.addEventListener('pointerenter', () => clearTimeout(m.hoverT));
        item.setAttribute('aria-expanded', 'true');
        popIn(c.root); m.child = c;
    }
    function closeChild(m, instant) {
        const c = m.child; if (!c) return; m.child = null; c.parentItem.setAttribute('aria-expanded', 'false');
        if (instant) c.root.remove(); else popOut(c.root);
    }
    /** 安全三角：最近一次指针位置 → 子菜单靠近一侧的上下两角；指针在三角内说明正朝子菜单去 */
    function inSafeTriangle(m) {
        const c = m.child; if (!c || m.pts.length < 2) return false;
        const [p0, p] = [m.pts[0], m.pts[m.pts.length - 1]], r = c.root.getBoundingClientRect(), ex = c.side === 'right' ? r.left : r.right;
        const tri = [p0, [ex, r.top], [ex, r.bottom]];
        const sgn = (a, b, q) => (q[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (q[1] - b[1]);
        const d1 = sgn(p, tri[0], tri[1]), d2 = sgn(p, tri[1], tri[2]), d3 = sgn(p, tri[2], tri[0]);
        return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
    }
    function menuKey(e) {
        const m = menu; if (!m) return false;
        const layer = m.child && m.child.root.contains(document.activeElement) ? m.child : m;
        const cur = layer.items[layer.active];
        switch (e.key) {
            case 'ArrowDown': move(layer, 1); break;
            case 'ArrowUp': move(layer, -1); break;
            case 'Home': hover(layer, layer.items[0]); break;
            case 'End': hover(layer, layer.items[layer.items.length - 1]); break;
            case 'ArrowRight': if (cur && cur._sub) { openSub(m, cur, cur._sub); if (m.child) move(m.child, 1); } break;
            case 'ArrowLeft': if (layer.isChild) { closeChild(m); m.items[m.active]?.focus(); } else if (m.stack.length > 1) drill(m, null); break;
            case 'Enter': case ' ': if (cur) cur.click(); break;
            case 'Escape': if (layer.isChild) { closeChild(m); m.items[m.active]?.focus(); } else if (m.stack.length > 1) drill(m, null); else { const a = m.anchor; closeMenu(); a?.focus(); } break;
            case 'Tab': closeMenu(); return false;
            default: return false;
        }
        e.preventDefault(); return true;
    }
    /** 手机动作单：按住往下拖，松手按“位移或速度”决定关掉还是弹回，并把手指速度交给弹簧 */
    function sheetDrag(m) {
        const tr = S.tracker(); let y0 = null;
        m.root.addEventListener('pointerdown', (e) => { if (e.target.closest('.menu-item, .btn') && !e.target.closest('.grab')) return; y0 = e.clientY; tr.reset(); m.root.setPointerCapture(e.pointerId); });
        m.root.addEventListener('pointermove', (e) => { if (y0 == null) return; const dy = Math.max(0, e.clientY - y0); m.anim.set({ y: dy }); tr.push(0, dy); });
        m.root.addEventListener('pointerup', () => {
            if (y0 == null) return; y0 = null; const vy = tr.velocity()[1], y = m.anim.value.y;
            if (y > 90 || vy > 700) { if (menu === m) { menu = null; m.back.remove(); m.anim.to({ y: m.root.offsetHeight + 30 }, springOpts({ velocity: { y: vy } })).then(() => m.root.remove()); } }
            else m.anim.to({ y: 0 }, springOpts({ velocity: { y: vy } }));
        });
    }

    /* ===================== 作者 / 标签选择器 ===================== */
    let picker = null;
    function openPicker(kind, anchor) {
        if (picker && picker.kind === kind) { closePicker(); return; }
        closeMenu(true); closePicker();
        const set = kind === 'author' ? state.authors : state.tags, list = kind === 'author' ? AUTHORS : TAGS;
        const count = (v) => WORKS.filter((w) => (kind === 'author' ? w.author === v : w.tags.includes(v))).length;
        const p = { kind, anchor, root: h('div', 'picker lg lg-pop'), active: 0 };
        p.root.innerHTML = `<input placeholder="${kind === 'author' ? '搜索作者名或 @账号' : '搜索标签'}" aria-label="搜索"><ul role="listbox" aria-multiselectable="true"></ul><footer><button class="text-btn" data-clear>清除</button><span class="sub" style="font-size:12px;align-self:center">可多选：满足任一即可</span></footer>`;
        const input = p.root.querySelector('input'), ul = p.root.querySelector('ul');
        const render = () => {
            const q = input.value.trim().toLowerCase(); ul.innerHTML = '';
            p.rows = list.filter((v) => v.toLowerCase().includes(q));
            p.rows.forEach((v, i) => { const li = h('li'); li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(set.has(v))); li.classList.toggle('active', i === p.active); li.innerHTML = `<span class="box"></span><span></span><small>${count(v)}</small>`; li.children[1].textContent = v; li.onclick = () => toggle(v); li.onpointermove = () => { p.active = i; ul.querySelectorAll('li').forEach((x, j) => x.classList.toggle('active', j === i)); }; ul.append(li); });
            if (!p.rows.length) ul.append(h('li', 'sub', q ? `没有匹配“${q}”的${kind === 'author' ? '作者' : '标签'}` : '还没有'));
        };
        const toggle = (v) => { if (set.has(v)) set.delete(v); else set.add(v); render(); renderWall(true); };
        input.addEventListener('input', () => { p.active = 0; render(); });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); p.active = (p.active + (e.key === 'ArrowDown' ? 1 : -1) + p.rows.length) % Math.max(1, p.rows.length); render(); }
            else if (e.key === 'Enter' && p.rows[p.active]) { e.preventDefault(); toggle(p.rows[p.active]); }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(true); }
        });
        p.root.querySelector('[data-clear]').onclick = () => { set.clear(); render(); renderWall(true); };
        render(); document.body.append(p.root); place(p.root, anchor); popIn(p.root, anchor, ul);
        anchor.setAttribute('aria-expanded', 'true'); picker = p; input.focus();
    }
    function closePicker(focusBack) { const p = picker; if (!p) return; picker = null; p.anchor.setAttribute('aria-expanded', 'false'); popOut(p.root, null, p.anchor); if (focusBack) p.anchor.focus(); }

    /* ===================== 命令面板（Ctrl K） ===================== */
    const SETTINGS_INDEX = [['玻璃透明度', 'look', 'boli'], ['主题色板', 'look', 'zhuti seban'], ['深浅色', 'look', 'shenqian'], ['动效与减少动效', 'look', 'dongxiao'], ['文字排版', 'look', 'paiban ziti'],
        ['X 账号与读取条数', 'x', 'zhanghao'], ['AI 模型与 API Key', 'ai', 'moxing'], ['手机访问与配对', 'mobile', 'shouji peidui'], ['关闭窗口时', 'window', 'guanbi tuopan'], ['备份与恢复', 'data', 'beifen huifu'], ['空间占用', 'data', 'kongjian']];
    let pal = null;
    // 依赖“当前作品 / 当前选择”的命令：没有作品时不在命令面板出现；看图器打开时作品类命令作用于当前作品
    const WORK_ONLY = new Set(['edit', 'author', 'addTag', 'clearTags', 'copy', 'saveAs', 'original', 'source', 'reveal', 'trash', 'info', 'ai', 'fit', 'actual']);
    const CONTEXT_ONLY = new Set([...WORK_ONLY, 'open', 'xArchive', 'xSkip', 'xOpen', 'xClear', 'xArchiveRest', 'tRestore', 'tPurge', 'tAll', 'mSave']);
    function score(text, q) {
        if (!q) return 1; const t = text.toLowerCase(); const i = t.indexOf(q); if (i >= 0) return 100 - i;
        let j = 0; for (const ch of t) if (ch === q[j]) j++; return j === q.length ? 10 : 0;
    }
    function mark(text, q) { const i = q ? text.toLowerCase().indexOf(q) : -1; const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); return i < 0 ? esc(text) : esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length)); }
    function paletteResults(raw) {
        let scope = null, q = raw;
        if (q.startsWith('>')) { scope = 'cmd'; q = q.slice(1); } else if (q.startsWith('@')) { scope = 'author'; q = q.slice(1); } else if (q.startsWith('#')) { scope = 'tag'; q = q.slice(1); }
        q = q.trim().toLowerCase();
        const groups = [];
        const scene = state.scene, ctx = { work: viewerState.work, from: null };
        if (!scope || scope === 'cmd') {
            const rows = Object.entries(A).filter(([id, a]) => !a.group && (!a.scenes || a.scenes.includes(scene)) && (!a.enabled || a.enabled(ctx)) && (viewerState.work ? !CONTEXT_ONLY.has(id) || WORK_ONLY.has(id) : !CONTEXT_ONLY.has(id)))
                .map(([id, a]) => ({ s: Math.max(score(a.label, q), a.kw ? score(a.kw, q) / 2 : 0), html: mark(a.label, q), ic: a.icon, key: a.key, run: () => a.run(ctx), id })).filter((r) => r.s > 0).sort((x, y) => y.s - x.s).slice(0, scope ? 20 : 6);
            if (rows.length) groups.push(['命令', rows]);
        }
        if (!scope && q) {
            const rows = WORKS.map((w) => ({ w, s: Math.max(score(titleOf(w), q), score(w.author, q)) })).filter((r) => r.s > 0).sort((x, y) => y.s - x.s).slice(0, 5)
                .map(({ w }) => ({ html: mark(titleOf(w), q), sub: `${w.author} · ${w.pages} 页`, thumb: w.img, run: () => { setScene('gallery'); openViewer(w, pieceImg(w)); } }));
            if (rows.length) groups.push(['作品', rows]);
        }
        if (!scope || scope === 'author') { const rows = AUTHORS.filter((v) => score(v, q) > 0 && (scope || q)).slice(0, scope ? 20 : 3).map((v) => ({ html: mark(v, q), ic: 'person', sub: '按作者筛选', run: () => { setScene('gallery'); state.authors.add(v); renderWall(true); } })); if (rows.length) groups.push(['作者', rows]); }
        if (!scope || scope === 'tag') { const rows = TAGS.filter((v) => score(v, q) > 0 && (scope || q)).slice(0, scope ? 20 : 3).map((v) => ({ html: '#' + mark(v, q), ic: 'tag', sub: '按标签筛选', run: () => { setScene('gallery'); state.tags.add(v); renderWall(true); } })); if (rows.length) groups.push(['标签', rows]); }
        if (!scope && q) { const rows = SETTINGS_INDEX.filter(([l, , kw]) => score(l, q) > 0 || score(kw, q) > 0).slice(0, 4).map(([l, sec]) => ({ html: mark(l, q), ic: 'gear', sub: '设置', run: () => goSetting(sec) })); if (rows.length) groups.push(['设置', rows]); }
        return groups;
    }
    function openPalette(prefix) {
        closeMenu(true); closePicker();
        if (pal) { pal.input.value = prefix; pal.render(); pal.input.focus(); return; }
        const back = h('div', 'palette-back'), box = h('div', 'palette lg lg-panel'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', '命令面板');
        box.innerHTML = `<div class="p-input">${icon('search')}<input placeholder="搜作品、作者、标签、命令或设置" aria-label="命令面板" role="combobox" aria-expanded="true"></div>
            <div class="p-scope"><span><kbd>&gt;</kbd> 只搜命令</span><span><kbd>@</kbd> 作者</span><span><kbd>#</kbd> 标签</span><span>支持拼音首字母，如 hsz</span></div><ul role="listbox"></ul>
            <div class="p-foot"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 执行</span><span><kbd>Esc</kbd> 关闭</span></div>`;
        const input = box.querySelector('input'), ul = box.querySelector('ul');
        pal = { back, box, input, active: 0, rows: [] };
        pal.render = () => {
            ul.innerHTML = ''; pal.rows = [];
            for (const [g, rows] of paletteResults(input.value)) {
                ul.append(h('li', 'p-group', g));
                rows.forEach((r) => { const li = h('li', 'p-row'); li.setAttribute('role', 'option'); const i = pal.rows.length;
                    li.innerHTML = `${r.thumb ? `<span class="thumb" style="--c:url(${r.thumb})"></span>` : `<span class="ic">${r.ic ? icon(r.ic) : ''}</span>`}<span><span class="t">${r.html}</span>${r.sub ? `<br><span class="sub">${r.sub}</span>` : ''}</span>${r.key ? `<kbd>${r.key}</kbd>` : '<span></span>'}`;
                    li.onclick = () => { closePalette(); r.run(); }; li.onpointermove = () => { if (pal.active !== i) { pal.active = i; mark2(); } }; ul.append(li); pal.rows.push(li); });
            }
            if (!pal.rows.length) ul.append(h('li', 'p-group', '没有找到。换个词，或用 > 只搜命令'));
            pal.active = Math.min(pal.active, Math.max(0, pal.rows.length - 1)); mark2();
        };
        const mark2 = () => pal.rows.forEach((r, i) => { r.classList.toggle('active', i === pal.active); if (i === pal.active) r.scrollIntoView({ block: 'nearest' }); });
        input.addEventListener('input', () => { pal.active = 0; pal.render(); });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = pal.rows.length; if (n) { pal.active = (pal.active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; mark2(); } }
            else if (e.key === 'Enter') { e.preventDefault(); pal.rows[pal.active]?.click(); }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePalette(); }
        });
        back.onclick = closePalette;
        $('app').append(back, box); input.value = prefix; pal.render(); pal.from = state.scene !== 'mobile' ? $('omni') : null; popIn(box, pal.from, ul); input.focus({ preventScroll: true }); // 从顶栏搜索框长出来
    }
    function closePalette() { if (!pal) return; const p = pal; pal = null; p.back.remove(); popOut(p.box, null, p.from); }

    /* ===================== 作品卡（图库 / X / 回收站 / 手机共用） ===================== */
    const pieceEls = new Map();
    function pieceEl(w, opts) {
        const fig = h('figure', 'piece'); fig.dataset.id = w.id; fig.style.setProperty('--c', w.tone);
        const btn = h('button', 'piece-img'); btn.type = 'button'; btn.style.setProperty('--c', w.tone); btn.setAttribute('aria-label', titleOf(w));
        const img = new Image(); img.src = w.img; img.alt = ''; img.width = 300; img.height = Math.round(300 * w.ratio); btn.append(img);
        fig.append(btn);
        if (opts.badge) fig.append(h('span', 'badge', opts.badge(w)));
        const ck = h('span', 'check'); ck.innerHTML = icon('check'); fig.append(ck);
        const more = h('button', 'more-dot'); more.type = 'button'; more.setAttribute('aria-label', '更多操作'); more.setAttribute('aria-haspopup', 'menu'); more.innerHTML = '<svg class="i" viewBox="0 0 24 24"><path d="M6.5 12h.01M12 12h.01M17.5 12h.01" stroke-width="2.6"/></svg>'; fig.append(more);
        if (opts.caption !== false) { const cap = h('figcaption', 'piece-cap'); cap.innerHTML = `<b></b><span></span>`; cap.children[0].textContent = w.title || ''; cap.children[1].textContent = opts.sub ? opts.sub(w) : w.author; fig.append(cap); }
        btn.addEventListener('click', (e) => opts.click(w, img, e));
        more.addEventListener('click', (e) => { e.stopPropagation(); openMenu(opts.menu(w), more, { work: w, from: img, keyboard: e.detail === 0 }); });
        fig.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu(opts.menu(w), { x: e.clientX, y: e.clientY }, { work: w, from: img }); });
        return fig;
    }
    const pieceImg = (w) => { const f = pieceEls.get(w.id); return f && f.isConnected ? f.querySelector('.piece-img img') : null; };

    /* ===================== 图库 ===================== */
    function filtered() {
        let list = WORKS.filter((w) => (state.scope === 'untagged' ? !w.tags.length : true) && (!state.authors.size || state.authors.has(w.author)) && (!state.tags.size || w.tags.some((t) => state.tags.has(t))));
        const q = state.q.trim().toLowerCase(); if (q) list = list.filter((w) => (titleOf(w) + w.author + w.tags.join('')).toLowerCase().includes(q));
        const by = { newest: (a, b) => a.order - b.order, oldest: (a, b) => b.order - a.order, title: (a, b) => titleOf(a).localeCompare(titleOf(b), 'ja'), author: (a, b) => a.author.localeCompare(b.author, 'ja') }[state.sort];
        return list.sort(by);
    }
    /** 重排：FLIP——记下旧位置，换完布局后从旧位置滑到新位置（只动 translate，合成线程） */
    function renderWall(flip) {
        const wall = $('wall'), before = new Map();
        if (flip && !reduced()) pieceEls.forEach((f, id) => { if (f.isConnected) { const r = f.getBoundingClientRect(); if (r.bottom > 0 && r.top < innerHeight) before.set(id, r); } });
        wall.innerHTML = ''; wall.classList.toggle('selecting', state.selecting);
        filtered().forEach((w) => {
            let f = pieceEls.get(w.id);
            if (!f) { f = pieceEl(w, { badge: (x) => (x.pages > 1 ? `${x.pages} 页` : null), click: galleryClick, menu: () => workMenu('gallery') }); pieceEls.set(w.id, f); if (!f.querySelector('.badge').textContent) f.querySelector('.badge').remove(); }
            f.classList.toggle('is-selected', state.selected.has(w.id)); wall.append(f);
        });
        if (before.size) {
            const { easing, duration } = springEasing(S.PRESETS.smooth);
            pieceEls.forEach((f, id) => { const a = before.get(id); if (!a || !f.isConnected) return; const b = f.getBoundingClientRect(); const dx = a.left - b.left, dy = a.top - b.top; if (Math.abs(dx) + Math.abs(dy) > 1) f.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration, easing }); });
        }
        renderChips();
        document.querySelectorAll('#filters [data-scope]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === state.scope)));
        $('f-author').textContent = state.authors.size ? `作者 · ${state.authors.size} ▾` : '作者 ▾';
        $('f-tag').textContent = state.tags.size ? `标签 · ${state.tags.size} ▾` : '标签 ▾';
    }
    function renderChips() {
        const box = $('chips'); box.innerHTML = '';
        const chip = (kind, label, remove) => { const c = h('span', 'chip'); c.innerHTML = `<span>${kind}</span><b></b><button class="x" aria-label="去掉条件">×</button>`; c.querySelector('b').textContent = label; c.querySelector('.x').onclick = () => { remove(); renderWall(true); }; box.append(c, ' '); };
        if (state.q) chip('搜索', `“${state.q}”`, () => { state.q = ''; $('q').value = ''; });
        state.authors.forEach((v) => chip('作者', v, () => state.authors.delete(v)));
        state.tags.forEach((v) => chip('标签', v, () => state.tags.delete(v)));
    }
    function galleryClick(w, img, e) {
        if (state.selecting || e.ctrlKey || e.metaKey || e.shiftKey) { if (!state.selecting) setSelecting(true); if (state.selected.has(w.id)) state.selected.delete(w.id); else state.selected.add(w.id); renderWall(); updateBar(); return; }
        openViewer(w, img);
    }
    function setSort(v) { state.sort = v; save(); renderWall(true); }
    function setDensity(v) { state.density = v; root.dataset.density = v; save(); renderWall(true); }
    const barAnims = new Map();
    function showBar(el, on) {
        let a = barAnims.get(el); if (!a) { a = S.animator(el, { y: 36, o: 0 }); barAnims.set(el, a); }
        if (on) { if (el.hidden) { el.hidden = false; a.set({ y: 36, o: 0 }); } if (reduced()) a.set({ y: 0, o: 1 }); else a.to({ y: 0, o: 1 }, springOpts({ spring: S.PRESETS.lively })); }
        else if (!el.hidden) { if (reduced()) { el.hidden = true; return; } a.to({ y: 36, o: 0 }, springOpts({ spring: S.PRESETS.snappy })).then(() => { if (a.value.o < .05) el.hidden = true; }); }
    }
    function setSelecting(on) { state.selecting = on; if (!on) state.selected.clear(); $('f-select').setAttribute('aria-pressed', String(on)); renderWall(); updateBar(); }
    function updateBar() { $('g-count').textContent = `已选 ${state.selected.size} 件`; showBar($('g-bar'), state.selecting); }

    /* ===================== X 收藏 / 回收站 ===================== */
    function xAct(verb, c) { const n = c && c.work && !state.xSel.has(c.work.id) ? 1 : state.xSel.size || 1; toast(`已${verb} ${n} 件`, () => toast('已撤销')); state.xSel.clear(); renderX(); }
    function tAct(text, c) { const n = c && c.work && !state.tSel.has(c.work.id) ? 1 : state.tSel.size || 1; toast(`${text}（${n} 件）`); state.tSel.clear(); renderTrash(); }
    const X_MENU = ['xArchive', 'xSkip', SEP, 'xOpen'];
    function renderX() {
        const wall = $('x-wall'); wall.innerHTML = ''; wall.classList.add('selecting');
        X_ITEMS.forEach((w) => { const f = pieceEl(w, { badge: (x) => (x.pages > 1 ? `${x.pages} 张` : null), sub: (x) => x.handle, click: (x) => { if (state.xSel.has(x.id)) state.xSel.delete(x.id); else state.xSel.add(x.id); renderX(); }, menu: () => X_MENU });
            f.classList.toggle('is-selected', state.xSel.has(w.id)); if (!f.querySelector('.badge')?.textContent) f.querySelector('.badge')?.remove(); wall.append(f); });
        $('x-count').textContent = `已选 ${state.xSel.size} 件`; showBar($('x-bar'), state.xSel.size > 0);
    }
    function renderTrash() {
        const wall = $('t-wall'); wall.innerHTML = ''; wall.classList.add('selecting');
        TRASH.forEach((w) => { const f = pieceEl(w, { badge: (x) => `剩 ${x.days} 天`, click: (x) => { if (state.tSel.has(x.id)) state.tSel.delete(x.id); else state.tSel.add(x.id); renderTrash(); }, menu: () => ['tRestore', SEP, 'tPurge'] });
            f.classList.toggle('is-selected', state.tSel.has(w.id)); wall.append(f); });
        $('t-count').textContent = `已选 ${state.tSel.size} 件`; showBar($('t-bar'), state.tSel.size > 0);
    }

    /* ===================== 设置：左侧分节 + 右侧内容 ===================== */
    const SECTIONS = [['x', 'X 账号'], ['ai', 'AI 分析'], ['mobile', '手机访问'], ['look', '外观'], ['window', '关闭窗口时'], ['data', '数据'], ['about', '关于']];
    function renderSettings() {
        const nav = $('set-nav'), body = $('set-body');
        nav.innerHTML = ''; SECTIONS.forEach(([id, l]) => { const b = h('button', '', l); b.dataset.sec = id; b.onclick = () => goSetting(id); nav.append(b); });
        const seg = (name, opts) => `<div class="seg" data-bind="${name}">${opts.map(([v, l]) => `<button data-v="${v}" aria-pressed="false">${l}</button>`).join('')}</div>`;
        body.innerHTML = `
        <section class="set-sec" id="sec-x"><h2>X 账号</h2><p>已连接（原型不显示账号）。每次同步最多读取 100 条，约 $0.50；同步前会再确认一次费用。</p><div class="row"><button class="btn">调整读取条数…</button><button class="btn">断开连接…</button></div></section>
        <section class="set-sec" id="sec-ai"><h2>AI 分析</h2><p>主模型与备用模型免重启切换。每次请求都由你手动发起，可能产生费用。</p><div class="row"><button class="btn">选择主模型…</button><button class="btn">API Key…</button></div></section>
        <section class="set-sec" id="sec-mobile"><h2>手机访问</h2><p>只在你信任的 Wi-Fi 下打开，扫码配对。关闭后已配对的手机立即无法访问。</p><div class="row"><button class="btn">打开手机访问</button></div></section>
        <section class="set-sec" id="sec-look"><h2>外观</h2><p>只保存在这台电脑上。改动立即生效，背后作品墙也一起变。</p>
            <h3>主题色板</h3><div class="pal-cards" id="set-pals"></div>
            <h3>深浅色</h3>${seg('mode', [['light', '浅色'], ['dark', '深色']])}
            <h3>玻璃透明度</h3><div class="row"><span class="sub">更实</span><input type="range" min="0" max="100" id="set-glass" style="flex:1;max-width:340px"><span class="sub">更透</span></div>
            <p>文字一律清楚：任何作品压在玻璃下面，正文、次要字和链接的对比度都 ≥ 4.6。越往右越透，到底时玻璃停在“刚好看得清”的厚度。</p><pre class="readout" id="set-readout" style="margin:0"></pre>
            <h3>材质</h3>${seg('glassMode', [['liquid', '液态'], ['frosted', '磨砂'], ['solid', '实色']])}
            <h3>动效</h3><div class="row"><span style="flex:1;max-width:340px">减少动效</span><button class="lq-switch" role="switch" id="set-reduce" aria-checked="false" aria-label="减少动效"><span class="knob"></span></button></div><p>Windows 关闭“动画效果”或“透明效果”时，这里自动跟随。</p>
            <h3>文字排版</h3>${seg('type', [['modern', '现代无衬线'], ['editorial', '画集编排']])}</section>
        <section class="set-sec" id="sec-window"><h2>关闭窗口时</h2>${seg('closeAct', [['ask', '每次询问'], ['tray', '最小化到托盘'], ['exit', '退出应用']])}</section>
        <section class="set-sec" id="sec-data"><h2>数据</h2><p>作品、数据库和设置都在数据文件夹里；删除程序不会删除图库。</p><div class="row"><button class="btn">打开数据文件夹</button><button class="btn btn-ink">创建备份…</button><button class="btn">从备份恢复…</button></div></section>
        <section class="set-sec" id="sec-about"><h2>关于</h2><p>Amairo · 原型</p></section>`;
        const pals = $('set-pals');
        LG.PALETTES.forEach((p) => { const b = h('button', 'pal-card'); b.dataset.v = p.id; const t = p[state.mode];
            b.innerHTML = `<span class="sw" style="display:block;background:${backdrop(t, 1.4)}, ${LG.css(t.canvas)}"></span><span class="nm">${p.name} <small style="font-weight:400" class="sub">${p.group === 'sky' ? '天色' : '经典'}</small></span><span class="md">${p.mood}</span>`;
            b.onclick = () => { state.palette = p.id; applyTheme(); syncPanel(); save(); }; pals.append(b); });
        $('set-glass').addEventListener('input', (e) => { state.glass = Number(e.target.value); applyGlass(); syncPanel(); save(); });
        body.querySelectorAll('[data-bind]').forEach((g) => g.addEventListener('click', (e) => { const v = e.target.closest('button')?.dataset.v; if (!v) return; const k = g.dataset.bind; if (k === 'closeAct') { g.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v))); return; } state[k] = v; applyTheme(); syncPanel(); save(); }));
        $('set-scroll').addEventListener('scroll', spy);
        body.querySelectorAll('.seg').forEach((g) => Lq.travel(g, '[aria-pressed="true"]'));
        reduceSwitch = Lq.toggle($('set-reduce'), (on) => { state.motion = on ? 'reduced' : 'carry'; applyTheme(); syncPanel(); save(); });
    }
    let reduceSwitch = null;
    function goSetting(id) { setScene('settings'); const s = $('sec-' + id); if (s) $('set-scroll').scrollTo({ top: s.offsetTop - 70, behavior: reduced() ? 'auto' : 'smooth' }); }
    function spy() { let cur = SECTIONS[0][0]; SECTIONS.forEach(([id]) => { const s = $('sec-' + id); if (s && s.getBoundingClientRect().top < 160) cur = id; }); $('set-nav').querySelectorAll('button').forEach((b) => b.setAttribute('aria-current', String(b.dataset.sec === cur))); }

    /* ===================== 看图器：可打断开合 + Inspector ===================== */
    const viewer = $('viewer'), vImg = $('v-img');
    const viewerState = { work: null, closing: false, insp: false, tab: 'info' };
    const vAnim = S.animator(vImg, { x: 0, y: 0, sx: 1, sy: 1 }), roomAnim = S.animator($('v-room'), { o: 0 }), veilAnim = S.animator($('v-veil'), { o: 0 });
    const appRect = () => $('app').getBoundingClientRect();
    function bigRect(w) {
        const a = appRect(), insp = viewerState.insp ? 380 : 0, padX = 72, top = 64, bottom = 60;
        const W = a.width - insp - padX * 2, H = a.height - top - bottom; let ww = Math.min(W, H / w.ratio); const hh = ww * w.ratio;
        return { left: padX + (W - ww) / 2, top: top + (H - hh) / 2, width: ww, height: hh };
    }
    function thumbT(img, B) { const a = appRect(), r = img.getBoundingClientRect(); return { x: r.left - a.left - B.left, y: r.top - a.top - B.top, sx: r.width / B.width, sy: r.height / B.height }; }
    const placeImg = (B) => Object.assign(vImg.style, { left: B.left + 'px', top: B.top + 'px', width: B.width + 'px', height: B.height + 'px' });
    let hidden = null;
    function openViewer(w, from, tab) {
        closeMenu(true); closePicker();
        const reopening = viewerState.closing && viewerState.work === w;
        viewerState.work = w; viewerState.closing = false;
        if (tab) { viewerState.insp = true; viewerState.tab = tab; }
        vImg.src = w.img; $('v-room').style.setProperty('--room', bakeRoom(w));
        const B = bigRect(w);
        if (reopening) { const cur = vImg.getBoundingClientRect(), a = appRect(); placeImg(B); vAnim.set({ x: cur.left - a.left - B.left, y: cur.top - a.top - B.top, sx: cur.width / B.width, sy: cur.height / B.height }); }
        else { placeImg(B); if (from && from.isConnected) vAnim.set(thumbT(from, B)); else vAnim.set({ x: 0, y: 12, sx: .96, sy: .96 }); }
        if (hidden) hidden.style.visibility = ''; hidden = from && from.isConnected ? from : null; if (hidden && state.veil === 'room') hidden.style.visibility = 'hidden';
        viewer.classList.add('open'); viewer.classList.remove('closing'); renderInspector(); renderPages();
        if (reduced()) { vAnim.set({ x: 0, y: 0, sx: 1, sy: 1 }); roomAnim.set({ o: 1 }); veilAnim.set({ o: 1 }); viewer.classList.add('ready'); return; }
        vAnim.to({ x: 0, y: 0, sx: 1, sy: 1 }, springOpts());
        roomAnim.to({ o: 1 }, springOpts()); veilAnim.to({ o: 1 }, springOpts());
        setTimeout(() => { if (viewerState.work === w && !viewerState.closing) viewer.classList.add('ready'); }, 170); // 工具在图片飞到一半时淡入
        viewer.focus?.();
    }
    function closeViewer() {
        const w = viewerState.work; if (!w || viewerState.closing) return;
        closeMenu(true); viewerState.closing = true; viewer.classList.remove('ready'); viewer.classList.add('closing');
        let img = pieceImg(w);
        if (img) { const r = img.getBoundingClientRect(); if (r.bottom < 60 || r.top > innerHeight - 40) { img.scrollIntoView({ block: 'center' }); } }
        const B = { left: parseFloat(vImg.style.left), top: parseFloat(vImg.style.top), width: parseFloat(vImg.style.width), height: parseFloat(vImg.style.height) };
        const target = img ? thumbT(img, B) : { x: 0, y: 16, sx: .94, sy: .94 };
        const done = () => { if (!viewerState.closing) return; viewer.classList.remove('open', 'closing'); viewerState.work = null; viewerState.closing = false; if (hidden) hidden.style.visibility = ''; hidden = null; };
        if (reduced()) { roomAnim.set({ o: 0 }); veilAnim.set({ o: 0 }); done(); return; }
        roomAnim.to({ o: 0 }, springOpts()); veilAnim.to({ o: 0 }, springOpts());
        vAnim.to(target, springOpts()).then(done);
    }
    function refit() { // Inspector 开合时大图让位：从此刻的样子接着滑到新位置（同样可打断）
        const w = viewerState.work; if (!w) return;
        const cur = vImg.getBoundingClientRect(), a = appRect(), B = bigRect(w);
        placeImg(B); vAnim.set({ x: cur.left - a.left - B.left, y: cur.top - a.top - B.top, sx: cur.width / B.width, sy: cur.height / B.height });
        if (reduced()) vAnim.set({ x: 0, y: 0, sx: 1, sy: 1 }); else vAnim.to({ x: 0, y: 0, sx: 1, sy: 1 }, springOpts());
        viewer.style.setProperty('--insp-w', viewerState.insp ? '380px' : '0px');
    }
    function openInspector(tab) { viewerState.tab = tab || viewerState.tab; const was = viewerState.insp; viewerState.insp = true; renderInspector(); if (!was) { refit(); const p = $('inspector'); if (!reduced()) p.animate([{ translate: '24px 0', opacity: 0 }, { translate: '0 0', opacity: 1 }], springEasing(S.PRESETS.smooth)); } }
    function closeInspector() { if (!viewerState.insp) return; viewerState.insp = false; renderInspector(); refit(); }
    function toggleInspector(tab) { if (viewerState.insp && viewerState.tab === tab) closeInspector(); else openInspector(tab); }
    function renderInspector() {
        const p = $('inspector'), w = viewerState.work; p.hidden = !viewerState.insp || !w; viewer.style.setProperty('--insp-w', viewerState.insp ? '380px' : '0px');
        $('v-info').setAttribute('aria-pressed', String(viewerState.insp && viewerState.tab === 'info'));
        if (!w || p.hidden) return;
        p.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === viewerState.tab)));
        const b = $('insp-body'), esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        if (viewerState.tab === 'info') b.innerHTML = `<h2>${esc(titleOf(w))}</h2><p class="sub">${esc(w.author)} · 2026-11-28 归档自 X 收藏 · ${w.pages} 页</p>
            <div class="tags">${w.tags.map((t) => `<span>${esc(t)}</span>`).join('') || '<span class="sub">还没有标签</span>'}</div>
            <dl><dt>文件</dt><dd>${w.id}_p0.png · 6.1 MB</dd><dt>尺寸</dt><dd>2480 × ${Math.round(2480 * w.ratio)}</dd><dt>来源</dt><dd>${w.source ? '<a class="link" href="#">x.com/…/status/…</a>' : '<span class="sub">无</span>'}</dd><dt>SHA-256</dt><dd>9f2c…41ab</dd></dl>
            <div class="well">夏天最后一场烟火之前的傍晚。备注、来源和标签都在“编辑”里改。</div>`;
        else if (viewerState.tab === 'edit') b.innerHTML = `<label class="field">标题<input value="${esc(w.title)}" placeholder="未命名作品"></label><label class="field">作者<input value="${esc(w.author)}"></label><label class="field">标签<input value="${esc(w.tags.join('，'))}" placeholder="输入后回车"></label><label class="field">来源链接<input placeholder="https://"></label><label class="field">备注<textarea rows="4" placeholder="喜欢它的理由、参考点或出处"></textarea></label>
            <div class="insp-foot"><span class="sub" style="margin-right:auto;font-size:12px;align-self:center">Ctrl + Enter 保存</span><button class="btn">取消</button><button class="btn btn-ink">保存</button></div>`;
        else b.innerHTML = `<h2>AI 分析</h2><p class="sub">gemini（主模型）· 3 天前 · 由你手动发起</p><div class="well">逆光下的人物与远景，暖橙与靛蓝的对比；笔触接近厚涂，边缘做了柔化。</div>
            <h3 style="font:500 13px var(--sans);margin:14px 0 6px">建议的标签</h3><div class="tags"><span>+ 逆光</span><span>+ 厚涂</span><span>+ 夕阳</span></div>
            <div class="insp-foot" style="margin-top:16px"><button class="btn">复制技术详情</button><button class="btn btn-ink">重新分析（会计费）</button></div>`;
    }
    function renderPages() { const w = viewerState.work, el = $('v-pages'); if (!w) return; el.innerHTML = `<span>${w.pages > 1 ? `1 / ${w.pages}` : '1 页'}</span><span class="sub">· ${filtered().indexOf(w) + 1} / ${filtered().length}</span>`; }
    function step(d) {
        const list = filtered(), i = list.indexOf(viewerState.work), w = list[(i + d + list.length) % list.length]; if (!w || viewerState.closing) return;
        if (hidden) hidden.style.visibility = ''; hidden = pieceImg(w); if (hidden && state.veil === 'room') hidden.style.visibility = 'hidden';
        viewerState.work = w; vImg.src = w.img; $('v-room').style.setProperty('--room', bakeRoom(w)); placeImg(bigRect(w)); renderInspector(); renderPages();
        if (reduced()) { vAnim.set({ x: 0, y: 0, sx: 1, sy: 1 }); return; }
        vAnim.set({ x: d * 40, y: 0, sx: 1, sy: 1 }); vImg.animate([{ opacity: .2 }, { opacity: 1 }], { duration: 160 }); vAnim.to({ x: 0 }, springOpts());
    }
    vImg.addEventListener('click', closeViewer);
    $('v-back').onclick = closeViewer; $('v-prev').onclick = () => step(-1); $('v-next').onclick = () => step(1);
    $('v-info').onclick = () => toggleInspector('info'); $('v-edit').onclick = () => openInspector('edit');
    $('v-more').onclick = (e) => openMenu(workMenu('viewer'), $('v-more'), { work: viewerState.work, keyboard: e.detail === 0 });
    $('inspector').querySelector('.insp-tabs').addEventListener('click', (e) => { const t = e.target.closest('[data-tab]'); if (t) { viewerState.tab = t.dataset.tab; renderInspector(); } });
    vImg.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu(workMenu('viewer'), { x: e.clientX, y: e.clientY }, { work: viewerState.work }); });

    /* ===================== 手机 390×844 ===================== */
    const mImg = $('m-img'), mAnim = S.animator(mImg, { x: 0, y: 0, sx: 1, sy: 1 }), mVeil = S.animator($('m-viewer').querySelector('.v-veil'), { o: 0 });
    const mState = { work: null, from: null };
    function renderMobile() {
        const g = $('m-grid'); g.innerHTML = '';
        WORKS.slice(0, 24).forEach((w) => g.append(pieceEl(w, { badge: (x) => (x.pages > 1 ? `${x.pages} 页` : null), click: (x, img) => mOpen(x, img), menu: () => MOBILE_MENU })));
        g.querySelectorAll('.badge').forEach((b) => { if (!b.textContent) b.remove(); });
    }
    const phoneRect = () => $('phone').getBoundingClientRect();
    function mBig(w) { const W = 390 - 24, H = 844 - 220; let ww = Math.min(W, H / w.ratio); const hh = ww * w.ratio; return { left: (390 - ww) / 2, top: 110 + (H - hh) / 2, width: ww, height: hh }; }
    function mThumb(img, B) { const p = phoneRect(), r = img.getBoundingClientRect(); return { x: r.left - p.left - B.left, y: r.top - p.top - B.top, sx: r.width / B.width, sy: r.height / B.height }; }
    function mOpen(w, img) {
        mState.work = w; mState.from = img; mImg.src = w.img; const B = mBig(w);
        Object.assign(mImg.style, { left: B.left + 'px', top: B.top + 'px', width: B.width + 'px', height: B.height + 'px' });
        $('m-viewer').classList.add('open'); img.style.visibility = 'hidden';
        if (reduced()) { mAnim.set({ x: 0, y: 0, sx: 1, sy: 1 }); mVeil.set({ o: 1 }); $('m-viewer').classList.add('ready'); return; }
        mAnim.set(mThumb(img, B)); mAnim.to({ x: 0, y: 0, sx: 1, sy: 1 }, springOpts()); mVeil.to({ o: 1 }, springOpts());
        setTimeout(() => $('m-viewer').classList.add('ready'), 170);
    }
    function mClose(vy = 0) {
        const w = mState.work; if (!w) return; const B = mBig(w); $('m-viewer').classList.remove('ready');
        const done = () => { if (mState.work !== w) return; $('m-viewer').classList.remove('open'); mState.from.style.visibility = ''; mState.work = null; };
        if (reduced()) { mVeil.set({ o: 0 }); done(); return; }
        mVeil.to({ o: 0 }, springOpts()); mAnim.to(mThumb(mState.from, B), springOpts({ velocity: { y: vy } })).then(done);
    }
    // 下拉关闭：跟手位移 + 轻微缩小；松手按位移或速度决定关闭还是弹回，手指速度交给弹簧
    (function mDrag() {
        const tr = S.tracker(); let y0 = null;
        mImg.addEventListener('pointerdown', (e) => { y0 = e.clientY; tr.reset(); mImg.setPointerCapture(e.pointerId); });
        mImg.addEventListener('pointermove', (e) => { if (y0 == null) return; const dy = e.clientY - y0, s = 1 - Math.min(.25, Math.max(0, dy) / 1600); mAnim.set({ x: 0, y: dy, sx: s, sy: s }); mVeil.set({ o: 1 - Math.min(.6, Math.max(0, dy) / 500) }); tr.push(0, dy); });
        mImg.addEventListener('pointerup', (e) => {
            if (y0 == null) return; const dy = e.clientY - y0; y0 = null; const vy = tr.velocity()[1];
            if (Math.abs(dy) < 4) { mClose(); return; }
            if (dy > 110 || vy > 800) mClose(vy); else { mAnim.to({ x: 0, y: 0, sx: 1, sy: 1 }, springOpts({ velocity: { y: vy } })); mVeil.to({ o: 1 }, springOpts()); }
        });
    })();
    $('m-back').onclick = () => mClose();
    $('m-vmore').onclick = () => openMenu(MOBILE_MENU, $('m-vmore'), { work: mState.work });
    $('m-info').onclick = () => toast('（原型）信息以可拖动的底部面板出现');
    $('m-scroll').addEventListener('scroll', (e) => $('m-top').classList.toggle('scrolled', e.target.scrollTop > 4));

    /* ===================== 场景 ===================== */
    /** 进场：先顶栏胶囊（只在启动时）、再首屏可见的作品卡（从左上往右下扫），都用灵动弹簧，间隔 40 / 22ms */
    function enterScene(s, first) {
        const top = first ? [...document.querySelectorAll('#mast > :not(.wordmark)')] : [];
        const wall = { gallery: 'wall', x: 'x-wall', trash: 't-wall' }[s];
        const items = wall ? [...$(wall).children] : [...document.querySelectorAll('#set-body .set-sec')].slice(0, 3);
        const vis = items.map((n) => [n, n.getBoundingClientRect()]).filter(([, r]) => r.top < innerHeight && r.bottom > 0 && r.width).sort((a, b) => a[1].top + a[1].left * 0.3 - (b[1].top + b[1].left * 0.3)).map(([n]) => n);
        Lq.cascade(top, { step: 40, from: { translate: '0 -8px', scale: '.94', opacity: 0 } });
        Lq.cascade(vis, { delay: first ? 120 : 20, step: 22 });
    }
    function setScene(s, first) {
        closeMenu(true); closePicker(); closePalette();
        if (viewerState.work && s !== 'gallery') { viewerState.closing = true; viewer.classList.remove('open', 'closing', 'ready'); viewerState.work = null; viewerState.closing = false; if (hidden) hidden.style.visibility = ''; }
        state.scene = s; root.dataset.scene = s; save();
        document.querySelectorAll('#nav [data-go]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.go === s)));
        document.querySelectorAll('#p-scene button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === s)));
        if (s === 'settings') spy();
        if (s !== 'mobile') enterScene(s, first);
        $('mast').classList.toggle('scrolled', ((({ gallery: $('g-scroll'), x: $('x-scroll'), trash: $('t-scroll'), settings: $('set-scroll') })[s]) || {}).scrollTop > 4);
    }
    ['g-scroll', 'x-scroll', 't-scroll', 'set-scroll'].forEach((id) => $(id).addEventListener('scroll', (e) => {
        $('mast').classList.toggle('scrolled', e.target.scrollTop > 4);
        if (exp.mesh === 'parallax') $('mesh').style.transform = `translate3d(0, ${(-e.target.scrollTop * 0.04).toFixed(1)}px, 0)`; // 色雾随滚动微移：只在滚动时才让玻璃重算
    }, { passive: true }));

    /* ===================== 绑定：顶栏、筛选条、批量条 ===================== */
    document.querySelectorAll('#nav [data-go]').forEach((b) => (b.onclick = () => setScene(b.dataset.go)));
    $('theme').onclick = () => A.theme.run({});
    $('import').onclick = () => A.import.run({});
    $('omni').querySelector('kbd').onclick = (e) => { e.preventDefault(); openPalette(''); };
    $('q').addEventListener('input', (e) => { state.q = e.target.value; renderWall(true); });
    $('q').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.target.value = ''; state.q = ''; renderWall(true); e.target.blur(); } });
    document.querySelectorAll('#filters [data-scope]').forEach((b) => (b.onclick = () => { state.scope = b.dataset.scope; if (state.scope === 'untagged') state.tags.clear(); renderWall(true); }));
    $('f-author').onclick = () => openPicker('author', $('f-author'));
    $('f-tag').onclick = () => openPicker('tag', $('f-tag'));
    $('f-view').onclick = (e) => openMenu(VIEW_MENU, $('f-view'), { keyboard: e.detail === 0 });
    $('f-select').onclick = () => setSelecting(!state.selecting);
    $('g-all').onclick = () => { filtered().forEach((w) => state.selected.add(w.id)); renderWall(); updateBar(); };
    $('g-done').onclick = () => setSelecting(false);
    $('g-organize').onclick = () => toast(state.selected.size ? `（原型）整理 ${state.selected.size} 件：统一改作者或标签` : '先选几件作品');
    $('g-more').onclick = () => openMenu([sub('整理', 'tag', ['author', 'addTag', 'clearTags']), SEP, 'trash'], $('g-more'), { work: WORKS.find((w) => state.selected.has(w.id)) || WORKS[0] });
    $('x-sync').onclick = () => A.xSync.run({}); $('x-sync-more').onclick = () => openMenu(['xBackfill', SEP, 'xLimit'], $('x-sync-more'), {});
    $('x-skip').onclick = () => A.xSkip.run({}); $('x-archive').onclick = () => A.xArchive.run({}); $('x-more').onclick = () => openMenu(['xArchiveRest', SEP, 'xClear'], $('x-more'), {});
    $('t-more').onclick = () => openMenu(['tAll', SEP, 'tEmpty'], $('t-more'), {}); $('t-restore').onclick = () => A.tRestore.run({}); $('t-purge').onclick = () => A.tPurge.run({});

    // 点在浮层外：关菜单 / 选择器
    document.addEventListener('pointerdown', (e) => {
        if (menu && !menu.root.contains(e.target) && !(menu.child && menu.child.root.contains(e.target)) && !(menu.anchor && menu.anchor.contains(e.target)) && !menu.sheet) closeMenu();
        if (picker && !picker.root.contains(e.target) && !picker.anchor.contains(e.target)) closePicker();
    }, true);
    addEventListener('resize', () => { closeMenu(true); closePicker(); });

    /* ===================== 快捷键（Esc 逐层返回：命令面板 → 菜单 → 选择器 → Inspector → 看图器 → 选择模式） ===================== */
    document.addEventListener('keydown', (e) => {
        if (pal) return; // 命令面板自己处理
        if (menu && menuKey(e)) return;
        const typing = e.target.matches && e.target.matches('input, textarea, select');
        const ctrl = e.ctrlKey || e.metaKey;
        if (ctrl && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(''); return; }
        if (ctrl && e.shiftKey && e.key.toLowerCase() === 'l') { e.preventDefault(); A.theme.run({}); return; }
        if (ctrl && ['1', '2', '3'].includes(e.key)) { e.preventDefault(); setScene(['gallery', 'x', 'trash'][Number(e.key) - 1]); return; }
        if (ctrl && e.key === ',') { e.preventDefault(); setScene('settings'); return; }
        if (typing) return;
        if (e.key === 'Escape') {
            if (picker) closePicker(true); else if (viewerState.work && viewerState.insp) closeInspector(); else if (viewerState.work) closeViewer(); else if (mState.work) mClose(); else if (state.selecting) setSelecting(false);
            return;
        }
        if (e.key === '?') { e.preventDefault(); openPalette('>'); return; }
        if (e.key === '/') { e.preventDefault(); $('q').focus(); return; }
        if (viewerState.work) {
            const k = e.key.toLowerCase();
            if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1);
            else if (k === 'i') toggleInspector('info'); else if (k === 'e') openInspector('edit');
            else if (e.key === 'Delete') A.trash.run({ work: viewerState.work });
            else if (e.key === '0' || e.key === '1') A[e.key === '0' ? 'fit' : 'actual'].run({});
            return;
        }
        if (state.scene === 'x' && state.xSel.size && ['a', 's'].includes(e.key.toLowerCase())) { A[e.key.toLowerCase() === 'a' ? 'xArchive' : 'xSkip'].run({}); return; }
        if (state.scene === 'gallery' && e.key === 'Delete' && state.selected.size) toast(`（原型）将 ${state.selected.size} 件移入回收站？`);
        if (state.scene === 'gallery' && ctrl && e.key.toLowerCase() === 'a') { e.preventDefault(); setSelecting(true); filtered().forEach((w) => state.selected.add(w.id)); renderWall(); updateBar(); }
    });

    /* ===================== 原型控制面板 ===================== */
    const bind = (id, key, after) => $(id).addEventListener('click', (e) => { const v = e.target.closest('button')?.dataset.v; if (!v) return; if (key === 'scene') { if (v === 'viewer') { setScene('gallery'); const w = filtered()[2]; openViewer(w, pieceImg(w)); } else setScene(v); syncPanel(); return; } state[key] = v; save(); (after || applyTheme)(); syncPanel(); });
    LG.PALETTES.forEach((p) => { const b = h('button', '', p.name); b.dataset.v = p.id; $('p-palette').append(b); });
    bind('p-scene', 'scene'); bind('p-palette', 'palette', () => { applyTheme(); renderSettings(); syncPanel(); }); bind('p-mode', 'mode', () => { applyTheme(); renderSettings(); syncPanel(); });
    bind('p-guard', 'guard', applyGlass); bind('p-glassmode', 'glassMode'); bind('p-motion', 'motion'); bind('p-type', 'type');
    $('p-glass').addEventListener('input', (e) => { state.glass = Number(e.target.value); applyGlass(); syncPanel(); save(); });
    function syncPanel() {
        const pairs = { 'p-palette': 'palette', 'p-mode': 'mode', 'p-guard': 'guard', 'p-glassmode': 'glassMode', 'p-motion': 'motion', 'p-type': 'type' };
        Object.entries(pairs).forEach(([id, k]) => $(id).querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === state[k]))));
        $('p-glass').value = state.glass; const sg = $('set-glass'); if (sg) sg.value = state.glass;
        document.querySelectorAll('#set-body [data-bind]').forEach((g) => { const k = g.dataset.bind; if (k !== 'closeAct') g.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === state[k]))); });
        document.querySelectorAll('#set-pals .pal-card').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === state.palette)));
        const sw = $('set-reduce'), on = String(state.motion === 'reduced');
        if (sw && sw.getAttribute('aria-checked') !== on) { sw.setAttribute('aria-checked', on); reduceSwitch.place(true); }
    }

    /* ===================== 启动 ===================== */
    applyTheme(); renderSettings(); renderWall(); renderX(); renderTrash(); renderMobile(); syncPanel(); setScene(state.scene === 'viewer' ? 'gallery' : state.scene, true); updateBar();
    document.querySelector('[data-scope="all"] sup').textContent = WORKS.length; document.querySelector('[data-scope="untagged"] sup').textContent = WORKS.filter((w) => !w.tags.length).length;
    window.PROTO = { state, openViewer, closeViewer, openMenu, openPalette, setScene, workMenu, WORKS, A, filtered, pieceImg, exp };
})();
