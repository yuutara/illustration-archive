/*
 * C 图库 · 浏览
 * 作品墙、看图器、多图翻页与循环牌堆沿用原型 B 已验收的交互；数据来自 archive-client.js。
 * 搜索与作者 / 标签筛选的界面在 c-filters.js，单件编辑在 c-editor.js；这里负责按当前查询结果铺墙、显示状态，
 * 看图器只在当前结果里前后翻。离开当前作品（关闭、切换、点作者 / 标签）都先经过编辑器的“离开”确认。
 * 本地导入在 c-import.js，单件删除的确认与结果在 c-delete.js：作品删除后这里关闭看图器、重排作品墙并安排焦点。
 * 选择模式也在这里：点“选择”或 Ctrl / Shift + 点击进入，选好后在 c-batch.js 的面板里统一整理。批量只改作者和标签，不提供批量删除。
 */
(function () {
    'use strict';

    const A = window.Archive;
    const $ = (id) => document.getElementById(id);
    const el = (tag, cls, text) => {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = text;
        return node;
    };
    const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

    const state = {
        density: 'roomy', results: A.works, viewer: null,
        // selecting / selected 也由 fx.js 读取：选择模式下不牵引、不拖动浏览
        selecting: false, selected: new Set(), focusId: null, anchorId: null
    };

    const fx = (name, ...args) => {
        const hooks = window.GalleryFx;
        return hooks && typeof hooks[name] === 'function' ? hooks[name](...args) : undefined;
    };
    // c-filters.js、c-editor.js 在本文件之后载入，用到时再取
    const filters = (name, ...args) => {
        const api = window.CFilters;
        return api && typeof api[name] === 'function' ? api[name](...args) : undefined;
    };
    const editor = (name, ...args) => {
        const api = window.CEditor;
        return api && typeof api[name] === 'function' ? api[name](...args) : undefined;
    };
    // 离开当前作品前问编辑器：没在编辑或没有改动时直接放行；有改动时确认；保存中不放行
    const leaveEditor = async () => (await editor('requestLeave')) !== false;
    const importer = (name, ...args) => {
        const api = window.CImport;
        return api && typeof api[name] === 'function' ? api[name](...args) : undefined;
    };
    const batch = (name, ...args) => {
        const api = window.CBatch;
        return api && typeof api[name] === 'function' ? api[name](...args) : undefined;
    };
    const deleter = (name, ...args) => {
        const api = window.CDelete;
        return api && typeof api[name] === 'function' ? api[name](...args) : undefined;
    };
    // 刚导入的作品：下次上墙时高亮一下
    const freshIds = new Set();

    // 提示条可以按住向下或向右划走；拖动、悬停时暂停自动消失（theme-mode.js 的 CMotion.toast）
    function toast(text) {
        window.CMotion.toast($('toast'), text, 2400);
    }

    /* ---------------- 深浅色 ---------------- */

    function syncThemeButton() {
        const dark = window.CTheme.get() === 'dark';
        const b = $('theme-toggle');
        b.setAttribute('aria-pressed', String(dark));
        b.title = dark ? '切换到浅色' : '切换到深色';
        b.querySelector('use').setAttribute('href', dark ? '#i-sun' : '#i-moon');
    }
    $('theme-toggle').addEventListener('click', () => {
        window.CTheme.set(window.CTheme.get() === 'dark' ? 'light' : 'dark', $('theme-toggle'));
        syncThemeButton();
    });
    syncThemeButton();

    /* ---------------- 作品墙 ---------------- */

    const pieces = new Map();

    const hasCaption = (work) => Boolean(work.title || A.authorName(work));

    // 拿下来的 <video> 仍占着解码器和连接，要清掉地址才会释放；下次上墙时 pieceFor 再放一个
    function releaseVideo(fig) {
        const video = fig.querySelector('.piece-video');
        if (!video) return;
        video.pause();
        video.removeAttribute('src');
        video.load();
        video.remove();
    }

    function pieceFor(work) {
        let fig = pieces.get(work.id);
        if (!fig) {
            fig = el('figure', 'piece');
            fig.dataset.id = work.id;
            fig.innerHTML = `<div class="piece-media">
                    <button class="piece-open" type="button"><img alt="" loading="lazy" decoding="async" draggable="false"></button>
                    <button class="piece-check" type="button" tabindex="-1" aria-pressed="false" aria-label="选择"></button>
                    <div class="piece-marks"></div>
                    <button class="piece-edit" type="button" aria-label="作品操作" aria-haspopup="menu" aria-expanded="false">${icon('more')}</button>
                </div>
                <figcaption><span class="piece-title"></span><button class="piece-author" type="button"></button></figcaption>`;
            fig.querySelector('.piece-open').addEventListener('click', (e) => {
                state.focusId = work.id;
                if (e.shiftKey && state.anchorId != null) selectRange(work.id);
                else if (e.ctrlKey || e.metaKey || state.selecting) toggleSelect(work.id);
                else openViewer(work.id);
            });
            fig.querySelector('.piece-check').addEventListener('click', (e) => {
                if (e.shiftKey && state.anchorId != null) selectRange(work.id);
                else toggleSelect(work.id);
            });
            fig.querySelector('.piece-edit').addEventListener('click', e => {
                state.focusId = work.id;
                openWorkMenu(work.id, e.currentTarget);
            });
            // 点作者名：只看这位作者（关键词和标签条件保留）
            fig.querySelector('.piece-author').addEventListener('click', () => {
                const current = A.get(work.id);
                if (current && current.author) filters('only', 'author', current.author);
            });
            pieces.set(work.id, fig);
        }
        const img = fig.querySelector('img');
        const p = work.pages[0];
        if (img.getAttribute('src') !== p.src) img.src = p.src;
        img.width = p.width;
        img.height = p.height;
        fig.classList.toggle('is-broken', p.broken);
        fig.querySelector('.piece-open').setAttribute('aria-label', '查看 ' + A.displayTitle(work));
        // 说明只写真实信息：有标题写标题，有作者写作者，都没有就不写，不用文件名或“未命名”占位
        fig.querySelector('.piece-title').textContent = work.title || '';
        const name = A.authorName(work);
        const ab = fig.querySelector('.piece-author');
        ab.textContent = name;
        fig.classList.toggle('no-caption', !hasCaption(work));
        ab.disabled = !work.author;
        ab.title = work.author ? `只看 ${name} 的作品` : '';
        if (freshIds.delete(work.id)) {
            fig.classList.add('is-fresh');
            fig.addEventListener('animationend', () => fig.classList.remove('is-fresh'), { once: true });
        }
        const marks = fig.querySelector('.piece-marks');
        marks.innerHTML = '';
        // 多页角标必须排在第一个：牌堆会把它改成“当前页 / 总页数”
        if (work.pages.length > 1) marks.appendChild(el('span', 'mark', `${work.pages.length} 页`));
        if (p.format === 'gif') marks.appendChild(el('span', 'mark', 'GIF'));
        if (p.video) {
            marks.appendChild(el('span', 'mark', '视频'));
            // 视频没有缩略图：叠一层静音 <video>，由浏览器显示首帧。每次重排都会走到这里，只放一个
            if (!fig.querySelector('.piece-video')) {
                const first = document.createElement('video');
                first.className = 'piece-video';
                first.src = p.full;
                first.muted = true;
                first.preload = 'metadata';
                first.setAttribute('aria-hidden', 'true');
                fig.querySelector('.piece-open').appendChild(first);
            }
        }
        return fig;
    }

    let wallLayout;

    function renderWall(appended = 0) {
        const wall = $('wall');
        const roomy = state.density === 'roomy';
        const target = roomy ? 230 : 165;
        const gap = roomy ? 10 : 6;
        const width = wall.clientWidth;
        const cols = Math.max(1, Math.floor((width + gap) / (target + gap)));
        const colWidth = (width - gap * (cols - 1)) / cols;
        const start = state.results.length - appended;
        if (appended > 0 && start > 0 && wallLayout &&
                wallLayout.count === start && wallLayout.width === width && wallLayout.roomy === roomy &&
                wallLayout.generation === A.generation()) {
            const fresh = state.results.slice(start);
            placeWorks(fresh, wallLayout.columns, wallLayout.heights, colWidth, roomy, gap);
            wallLayout.count = state.results.length;
            paintSelection(fresh);
            renderStatus();
            fx('appendWall', fresh);
            return;
        }
        const before = fx('captureWall');
        wall.classList.remove('is-refreshing');
        wall.removeAttribute('aria-busy');
        wall.innerHTML = '';
        wall.style.gap = gap + 'px';
        wall.classList.toggle('compact', !roomy);
        const columns = [], heights = [];
        for (let i = 0; i < cols; i++) {
            const col = el('div', 'wall-col');
            col.style.gap = (roomy ? 16 : gap) + 'px';
            wall.appendChild(col);
            columns.push(col);
            heights.push(0);
        }
        placeWorks(state.results, columns, heights, colWidth, roomy, gap);
        wallLayout = { columns, heights, count: state.results.length, width, roomy, generation: A.generation() };
        // 换了条件后，不在结果里的卡片留在 pieces 里备用，视频不留
        pieces.forEach((fig) => { if (!fig.isConnected) releaseVideo(fig); });
        paintSelection();
        renderStatus();
        fx('playWall', before);
    }

    function placeWorks(works, columns, heights, colWidth, roomy, gap) {
        works.forEach((work) => {
            const p = work.pages[0];
            const i = heights.indexOf(Math.min(...heights));
            const fig = pieceFor(work);
            const cardHeight = colWidth * (p.height / p.width) + (roomy && hasCaption(work) ? 26 : 0);
            fig.style.containIntrinsicBlockSize = `auto ${Math.round(cardHeight)}px`;
            columns[i].appendChild(fig);
            heights[i] += cardHeight + gap;
        });
    }

    /* ---------------- 选择模式 ---------------- */

    function toggleSelect(id) {
        if (state.selected.has(id)) state.selected.delete(id);
        else state.selected.add(id);
        state.anchorId = id;
        state.focusId = id;
        setSelecting(true);
    }

    // 从上一次点选的作品到这一件，按当前排序连续选中
    function selectRange(id) {
        const ids = state.results.map((w) => w.id);
        const a = ids.indexOf(state.anchorId), b = ids.indexOf(id);
        if (a < 0 || b < 0) { toggleSelect(id); return; }
        state.selected.clear();
        ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((x) => state.selected.add(x));
        state.focusId = id;
        setSelecting(true);
    }

    function setSelecting(on) {
        state.selecting = on;
        if (!on) {
            state.selected.clear();
            state.anchorId = null;
        }
        paintSelection();
    }

    function paintSelection(fresh = null) {
        document.body.classList.toggle('is-selecting', state.selecting);
        const paintPiece = (fig, id) => {
            const on = state.selected.has(id);
            fig.classList.toggle('is-selected', on);
            const check = fig.querySelector('.piece-check');
            check.setAttribute('aria-pressed', String(on));
            check.setAttribute('aria-label', on ? '取消选择' : '选择');
        };
        if (fresh) fresh.forEach(({ id }) => paintPiece(pieces.get(id), id));
        else pieces.forEach(paintPiece);
        const n = state.selected.size;
        const all = n > 0 && n === state.results.length;
        $('batchbar').hidden = !state.selecting;
        // 已选数量换了：只翻转变化的那几位数字（滚筒数字）
        window.CMotion.roll($('bb-count'), n ? `已选 ${n} 件` : '点击作品进行选择');
        $('bb-all').textContent = all ? '取消全选' : A.hasMore() ? '全选已载入' : '全选';
        $('bb-edit').disabled = !n;
        if ($('bb-trash')) $('bb-trash').disabled = !n;
        $('select-toggle').setAttribute('aria-pressed', String(state.selecting));
    }

    function selectAll() {
        state.results.forEach((w) => state.selected.add(w.id));
        setSelecting(true);
    }

    function openBatch() {
        if (state.selected.size) batch('open', [...state.selected]);
        else toast('先选择要整理的作品');
    }

    function requestBatchDelete() {
        if (!(window.UiCapabilities && window.UiCapabilities.desktop)) return false;
        if (!state.selected.size) { toast('先选择要移入回收站的作品'); return false; }
        deleter('requestBatch', [...state.selected], { returnFocus: document.activeElement });
        return true;
    }

    $('select-toggle').addEventListener('click', () => setSelecting(!state.selecting));
    // “全部”旁的数字只表示整个图库；筛选时的结果数显示在已选条件旁
    let libraryTotal = null;

    // 墙下的状态行：载入中 / 失败可重试 / 已载入 n / N / 全部载入；空图库、无匹配结果与首屏失败单独显示
    function renderStatus() {
        const total = A.total();
        const count = state.results.length;
        const error = A.lastError();
        const loading = A.isLoading();
        const filtered = A.isFiltered();
        if (!filtered && total != null) libraryTotal = total;
        $('count-all').textContent = libraryTotal == null ? '' : String(libraryTotal);
        const settledEmpty = total === 0 && !loading && !error;
        $('empty').hidden = !(settledEmpty && !filtered);
        $('no-match').hidden = !(settledEmpty && filtered);
        // 只有“未打标签”这一个条件时，空结果是好消息，不是没找到
        const query = A.query();
        const allTagged = query.untagged && !query.q && !query.authorIds.length;
        $('no-match-title').textContent = allTagged ? '所有作品都打好标签了' : '没有符合条件的作品';
        $('no-match-text').textContent = allTagged ? '暂时没有需要整理的作品。' : '换个关键词，或去掉一些条件试试。';
        $('no-match-clear').textContent = allTagged ? '回到全部作品' : '清除全部条件';
        const status = $('wall-status');
        const text = $('wall-status-text');
        const retry = $('wall-retry');
        const more = $('wall-more');
        status.hidden = false;
        retry.hidden = !error;
        more.hidden = true;
        status.classList.toggle('is-error', !!error);
        status.classList.toggle('is-loading', loading);
        if (error) {
            const first = filtered ? '搜索失败：' : '图库载入失败：';
            text.textContent = (count ? `已载入 ${count} 件；继续载入失败：` : first) + error.message;
        } else if (loading) {
            text.textContent = count ? `正在载入更多… 已载入 ${count} / ${total}` : filtered ? '正在查找…' : '正在载入图库…';
        } else if (total === 0) {
            status.hidden = true;
        } else if (A.hasMore()) {
            text.textContent = `已载入 ${count} / ${total} 件`;
            more.hidden = false;
        } else {
            text.textContent = filtered ? `· 符合条件的 ${total} 件已全部载入 ·` : `· 共 ${total} 件，已全部载入 ·`;
        }
        filters('renderSummary');
    }

    // 接近底部时自动载入下一页；失败后不自动重试，等用户点“重试”
    const loadObserver = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting) && !A.lastError() && A.hasMore()) A.loadMore();
    }, { rootMargin: '900px 0px' });
    loadObserver.observe($('wall-status'));
    $('wall-retry').addEventListener('click', () => A.loadMore());
    $('wall-more').addEventListener('click', () => A.loadMore());
    $('no-match-clear').addEventListener('click', () => filters('clearAll'));

    function setDensity(value) { state.density = value; renderWall(); }
    // 顶栏：滚动后变玻璃；向下浏览时收起，把屏幕让给作品。累计移动超过 8px 才判断方向，拖动和松手滑行时不闪动
    let lastScrollY = 0;
    window.addEventListener('scroll', () => {
        const y = window.scrollY;
        const masthead = $('masthead');
        masthead.classList.toggle('is-scrolled', y > 4);
        if (Math.abs(y - lastScrollY) < 8) return;
        masthead.classList.toggle('is-tucked', y > lastScrollY && y > 160);
        lastScrollY = y;
    }, { passive: true });
    let wallWidth = 0;
    new ResizeObserver(([entry]) => {
        if (Math.abs(entry.contentRect.width - wallWidth) < 1) return;
        wallWidth = entry.contentRect.width;
        renderWall();
    }).observe($('wall'));

    // 瀑布流按屏幕位置移动焦点：左右找相邻列中高度最接近的，上下在同一列内移动
    function moveFocus(key, extend = false) {
        const list = state.results.map((w) => pieces.get(w.id)).filter((f) => f && f.isConnected);
        if (!list.length) return;
        const cur = pieces.get(state.focusId);
        let target = null;
        if (!cur || !cur.isConnected) target = list[0];
        else {
            const r = cur.querySelector('.piece-open').getBoundingClientRect();
            const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
            let best = Infinity;
            list.forEach((fig) => {
                if (fig === cur) return;
                const b = fig.querySelector('.piece-open').getBoundingClientRect();
                const dx = b.left + b.width / 2 - cx, dy = b.top + b.height / 2 - cy;
                let primary, secondary;
                if (key === 'ArrowRight' && dx > r.width / 2) { primary = dx; secondary = Math.abs(dy); }
                else if (key === 'ArrowLeft' && -dx > r.width / 2) { primary = -dx; secondary = Math.abs(dy); }
                else if (key === 'ArrowDown' && dy > 1 && Math.abs(dx) < r.width / 2) { primary = dy; secondary = Math.abs(dx); }
                else if (key === 'ArrowUp' && dy < -1 && Math.abs(dx) < r.width / 2) { primary = -dy; secondary = Math.abs(dx); }
                else return;
                const score = primary + secondary * 2;
                if (score < best) { best = score; target = fig; }
            });
        }
        if (!target) return;
        const id = Number(target.dataset.id);
        if (extend) {
            if (state.anchorId == null) state.anchorId = state.focusId ?? id;
            selectRange(id);
        }
        state.focusId = id;
        target.querySelector('.piece-open').focus();
    }

    $('wall').addEventListener('focusin', (e) => {
        const fig = e.target.closest('.piece');
        if (fig) state.focusId = Number(fig.dataset.id);
    });

    /* ---------------- 看图器 ---------------- */

    const viewer = $('viewer');
    const canvas = $('sv-canvas');
    const img = $('sv-img');
    let chromeTimer = null;

    function indexOf(id) { return state.results.findIndex((w) => w.id === id); }

    /*
     * 看图器是模态的：打开期间顶栏、筛选行和作品墙设为 inert，Tab / Shift+Tab 只在看图器里走，
     * 也点不到、输不进背景（不会在编辑时从背后改动搜索或筛选）。候选弹层、确认框、提示条都直接挂在 body 下，不受影响。
     */
    const background = () => document.querySelectorAll('body > .masthead, body > .filterbar, body > .wall-wrap, body > .batchbar');
    function setBackgroundInert(on) {
        background().forEach((node) => { node.inert = on; });
    }

    function openViewer(id, { edit = false } = {}) {
        // 打开前还在排队的搜索（停顿后才提交的那次）作废，不在看图 / 编辑期间改掉结果
        filters('cancelPendingSearch');
        filters('closePicker');
        state.viewer = { id, page: 0, info: false, scale: 1, fit: true, tx: 0, ty: 0, anchor: null };
        viewer.hidden = false;
        setBackgroundInert(true);
        document.body.classList.add('is-locked');
        viewer.focus({ preventScroll: true });
        showChrome();
        showWork(id, fx('startPage', id) || 0);
        fx('viewerOpened', id);
        if (edit) editor('open', id);
    }

    // 返回 false 表示用户选择留下继续编辑（或正在保存）；force 用于换查询等不可拒绝的场合
    async function closeViewer({ force = false } = {}) {
        if (!state.viewer) return true;
        if (force) editor('close');
        else if (!(await leaveEditor())) return false;
        if (!state.viewer) return true;
        const id = state.viewer.id;
        C.close();
        fx('viewerClosing', id);
        state.viewer = null;
        viewer.hidden = true;
        showVideo({});
        infoPanel(false);
        setNotice(null);
        document.body.classList.remove('is-locked');
        setBackgroundInert(false);
        const fig = pieces.get(id);
        if (fig && fig.isConnected) { fig.scrollIntoView({ block: 'nearest' }); fig.querySelector('.piece-open').focus({ preventScroll: true }); }
        return true;
    }

    /*
     * 序号与上一件 / 下一件。编辑保存后这件作品可能已不在当前结果中：序号显示“—”，
     * anchor 记着它原来的位置，上一件 / 下一件从那里接着翻，不会跳回开头。
     */
    function updatePosition() {
        const v = state.viewer;
        if (!v) return;
        const i = indexOf(v.id);
        const total = A.total() ?? state.results.length;
        const num = $('sv-num');
        if (i >= 0) {
            v.anchor = null;
            $('sv-prev').disabled = i <= 0;
            $('sv-next').disabled = i >= state.results.length - 1 && !A.hasMore();
            num.innerHTML = `${i + 1}<small>/ ${total}</small>`;
            num.title = '';
        } else {
            const k = v.anchor ?? 0;
            $('sv-prev').disabled = k <= 0;
            $('sv-next').disabled = k >= state.results.length && !A.hasMore();
            num.innerHTML = `—<small>/ ${total}</small>`;
            num.title = '这件作品已不在当前的搜索或筛选结果中';
        }
    }

    function showWork(id, page = 0) {
        fx('settle');
        const v = state.viewer;
        const work = A.get(id);
        if (v.id !== id) v.anchor = null;
        v.id = id;
        // 环境光取作品主色；还没量出主色时不铺
        viewer.style.setProperty('--tone', work.pages[0].tone || 'transparent');
        updatePosition();
        const pagesBox = $('sv-pages');
        pagesBox.innerHTML = '';
        if (work.pages.length > 1) {
            work.pages.forEach((p, n) => {
                const b = el('button');
                b.type = 'button';
                b.setAttribute('aria-label', `第 ${n + 1} 页`);
                b.innerHTML = '<img alt="">';
                b.firstChild.src = p.src;
                b.addEventListener('click', () => showPage(n));
                pagesBox.appendChild(b);
            });
        }
        renderCaption();
        showPage(page);
        A.loadDetail(id);
        if (v.info) renderInfo();
    }

    function renderCaption() {
        const work = A.get(state.viewer.id);
        const name = A.authorName(work);
        // 没有标题时作者就是这件作品的名字；文件名只在信息栏的“文件”里
        $('sv-title').textContent = work.title || name || '未命名作品';
        const parts = [];
        if (work.title) parts.push(name || '未设置作者');
        else if (work.author && work.author.displayName && A.xHandle(work.author)) parts.push(A.xHandle(work.author));
        const tags = work.detail ? work.detail.tags : [];
        if (tags.length) parts.push(tags.map((t) => t.name).join('、'));
        if (work.createdAt) parts.push(A.relativeDay(work.createdAt) + '导入');
        $('sv-by').textContent = parts.join(' · ');
    }

    function setNotice(text, link) {
        const n = $('sv-notice');
        n.hidden = !text;
        n.innerHTML = '';
        if (!text) return;
        n.appendChild(el('span', null, text));
        if (link) {
            const a = el('a', null, link.label);
            a.href = link.href;
            n.appendChild(a);
        }
    }

    // 视频（X 动图保存为 MP4）用原生播放器：自带进度与全屏，缩放、平移只作用于图片
    function showVideo(p) {
        const video = $('sv-video');
        img.hidden = !!p.video;
        video.hidden = !p.video;
        if (p.video) {
            if (video.getAttribute('src') !== p.full) video.src = p.full;
            video.play().catch(() => { /* 自动播放被拒绝时用户可以点播放 */ });
        } else if (video.getAttribute('src')) {
            video.pause();
            video.removeAttribute('src');
            video.load();
        }
    }

    // 先用已缓存的缩略图按原比例铺满，再换成原图并按真实尺寸适应窗口
    function showPage(n) {
        const v = state.viewer;
        const work = A.get(v.id);
        const p = work.pages[n];
        v.page = n;
        setNotice(null);
        showVideo(p);
        const placeDims = (w, h) => {
            v.w = w;
            v.h = h;
            img.style.width = w + 'px';
            img.style.height = h + 'px';
        };
        if (p.video) {
            img.removeAttribute('src');
        } else if (p.fullWidth) {
            img.src = p.full;
            placeDims(p.fullWidth, p.fullHeight);
        } else {
            if (!p.width) A.measure(p).then(() => { if (state.viewer === v && v.page === n && !p.fullWidth) { placeDims(4000, 4000 * p.height / p.width); fitImage(); } });
            img.src = p.src;
            // 原图尺寸未知时按缩略图比例放大到足够大，适应窗口后与原图一致；原图载入后再校正
            const ratio = p.width ? p.height / p.width : 1.25;
            placeDims(4000, 4000 * ratio);
            if (p.full) {
                A.loadFull(p).then((ok) => {
                    if (state.viewer !== v || v.id !== work.id || v.page !== n) return;
                    if (!ok) { setNotice('原图无法载入，正在显示缩略图。'); return; }
                    img.src = p.full;
                    placeDims(p.fullWidth, p.fullHeight);
                    v.fit ? fitImage() : (clampPan(), applyTransform(false));
                    if (v.info) renderInfo();
                });
            }
        }
        fx('pageShown');
        [...$('sv-pages').children].forEach((b, i) => b.setAttribute('aria-current', String(i === n)));
        $('sv-pos').textContent = work.pages.length > 1 ? `第 ${n + 1} / ${work.pages.length} 页` : '';
        requestAnimationFrame(fitImage);
    }

    function fitScale() {
        const v = state.viewer;
        return Math.min((canvas.clientWidth - 64) / v.w, (canvas.clientHeight - 24) / v.h, 1);
    }

    function fitImage() {
        const v = state.viewer;
        if (!v) return;
        v.fit = true;
        v.scale = fitScale();
        v.tx = (canvas.clientWidth - v.w * v.scale) / 2;
        v.ty = (canvas.clientHeight - v.h * v.scale) / 2;
        applyTransform(false);
    }

    function clampPan() {
        const v = state.viewer;
        const cw = canvas.clientWidth, ch = canvas.clientHeight, iw = v.w * v.scale, ih = v.h * v.scale;
        v.tx = iw <= cw ? (cw - iw) / 2 : Math.min(0, Math.max(cw - iw, v.tx));
        v.ty = ih <= ch ? (ch - ih) / 2 : Math.min(0, Math.max(ch - ih, v.ty));
    }

    function zoomTo(scale, cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2) {
        const v = state.viewer;
        const next = Math.max(fitScale() * 0.5, Math.min(8, scale));
        v.tx = cx - (cx - v.tx) * (next / v.scale);
        v.ty = cy - (cy - v.ty) * (next / v.scale);
        v.scale = next;
        v.fit = false;
        clampPan();
        applyTransform(true);
    }

    function applyTransform(announce) {
        const v = state.viewer;
        img.style.transform = `translate(${v.tx}px, ${v.ty}px) scale(${v.scale})`;
        canvas.classList.toggle('can-pan', v.w * v.scale > canvas.clientWidth + 1 || v.h * v.scale > canvas.clientHeight + 1);
        $('sv-zoom').textContent = v.fit ? '' : Math.round(v.scale * 100) + '%';
        if (announce) showChrome();
    }

    // 翻到已载入列表的末尾时，先载入下一页再前进；只在当前查询的结果里翻，查询换了就停下
    // 切到另一件作品前先过编辑器的“离开”确认；当前作品已移出结果时从原位置接着翻
    async function step(delta) {
        const v = state.viewer;
        const gen = A.generation();
        let i = indexOf(v.id);
        if (i < 0 && v.anchor != null) i = delta > 0 ? v.anchor - 1 : v.anchor;
        i += delta;
        if (i < 0) return;
        if (i >= state.results.length && A.hasMore()) {
            await A.loadMore();
            if (state.viewer !== v || A.generation() !== gen) return;
        }
        const target = state.results[i];
        if (!target) return;
        if (!(await leaveEditor()) || state.viewer !== v) return;
        fx('navigate', delta);
        showWork(target.id);
    }

    function stepPage(delta) {
        const v = state.viewer;
        const next = v.page + delta;
        if (next >= 0 && next < A.get(v.id).pages.length) { fx('navigate', delta); showPage(next); }
        else step(delta);
    }

    canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        fx('panStart');
        const r = canvas.getBoundingClientRect();
        zoomTo(state.viewer.scale * Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    canvas.addEventListener('dblclick', (e) => {
        const r = canvas.getBoundingClientRect();
        state.viewer.fit ? zoomTo(1, e.clientX - r.left, e.clientY - r.top) : fitImage();
    });
    let pan = null;
    canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !canvas.classList.contains('can-pan')) return;
        fx('panStart');
        pan = { x: e.clientX, y: e.clientY, tx: state.viewer.tx, ty: state.viewer.ty };
        canvas.setPointerCapture(e.pointerId);
        canvas.classList.add('is-panning');
    });
    canvas.addEventListener('pointermove', (e) => {
        if (!pan) return;
        const v = state.viewer;
        v.tx = pan.tx + e.clientX - pan.x;
        v.ty = pan.ty + e.clientY - pan.y;
        clampPan();
        applyTransform(false);
        fx('panMove', e);
    });
    const endPan = () => {
        if (pan) fx('panEnd');
        pan = null;
        canvas.classList.remove('is-panning');
    };
    canvas.addEventListener('pointerup', endPan);
    canvas.addEventListener('pointercancel', endPan);

    // 鼠标静止 2.5 秒后隐藏界面，只留作品；信息 / 菜单打开时保持显示
    function showChrome() {
        viewer.classList.add('chrome-on');
        clearTimeout(chromeTimer);
        chromeTimer = setTimeout(() => {
            const v = state.viewer;
            if (!v || v.info || editor('isOpen') || window.CCommands.isOpen()) return;
            if (viewer.querySelector('.sv-top:hover, .sv-caption:hover')) return;
            viewer.classList.remove('chrome-on');
        }, 2500);
    }
    viewer.addEventListener('mousemove', showChrome);

    function setInfo(open) {
        state.viewer.info = open;
        infoPanel(open);
        if (open) renderInfo();
        showChrome();
    }

    // 信息栏的显隐、按钮状态和让出的宽度一起变。关看图器时也要收起：否则下次打开时它还显示着，宽度却是 0
    function infoPanel(open) {
        $('sv-info').hidden = !open;
        $('sv-info-toggle').setAttribute('aria-pressed', String(open));
        viewer.style.setProperty('--info', open ? (window.innerWidth <= 1080 ? '320px' : '360px') : '0px');
    }

    function renderInfo() {
        const work = A.get(state.viewer.id);
        const box = $('sv-info');
        box.innerHTML = '';
        const col = () => box.appendChild(el('div'));
        const section = (parent, title) => {
            const s = el('section');
            s.appendChild(el('h3', null, title));
            parent.appendChild(s);
            return s;
        };
        const c1 = col(), c2 = col(), c3 = col();
        const detail = work.detail;
        const pending = !detail && !work.detailError;

        // 作者和标签可以点：回到图库，只看这位作者 / 这个标签
        const filterButton = (cls, label, kind, value) => {
            const b = el('button', cls, label);
            b.type = 'button';
            b.title = `回到图库，只看“${label}”`;
            b.addEventListener('click', async () => { if (await closeViewer()) filters('only', kind, value); });
            return b;
        };
        const sa = section(c1, '作者');
        if (work.author) {
            sa.appendChild(filterButton('info-author', A.authorName(work), 'author', work.author));
            if (A.xHandle(work.author)) sa.appendChild(el('p', 'info-handle', A.xHandle(work.author)));
        } else sa.appendChild(el('p', 'info-empty', '未设置'));

        const st = section(c1, '标签');
        const sn = section(c2, '备注');
        const ss = section(c2, '来源');
        if (work.detailError) {
            const p = el('p', 'info-empty', '详情载入失败：' + work.detailError.message + '　');
            const retry = el('button', 'link', '重试');
            retry.type = 'button';
            retry.addEventListener('click', () => { A.loadDetail(work.id); renderInfo(); });
            p.appendChild(retry);
            st.appendChild(p);
        } else if (pending) {
            st.appendChild(el('p', 'info-empty', '正在载入…'));
        } else if (detail.tags.length) {
            const row = el('div', 'info-tags');
            detail.tags.forEach((t) => row.appendChild(filterButton(null, t.name, 'tag', t)));
            st.appendChild(row);
        } else st.appendChild(el('p', 'info-empty', '还没有标签'));
        if (detail) {
            sn.appendChild(el('p', detail.note ? 'info-note' : 'info-empty', detail.note || '没有备注'));
            if (detail.sourceUrl) {
                const a = el('a', 'info-source', detail.sourceUrl);
                a.href = detail.sourceUrl;
                a.target = '_blank';
                a.rel = 'noreferrer';
                ss.appendChild(a);
            } else ss.appendChild(el('p', 'info-empty', '没有来源链接'));
        } else {
            sn.appendChild(el('p', 'info-empty', pending ? '正在载入…' : '—'));
            ss.appendChild(el('p', 'info-empty', pending ? '正在载入…' : '—'));
        }

        const sf = section(c3, '文件');
        const p = work.pages[state.viewer.page];
        const dl = el('dl', 'info-files');
        const sizes = work.pages.map((x) => x.size);
        const sum = sizes.every((s) => s != null) ? sizes.reduce((s, x) => s + x, 0) : null;
        [['页数', `${work.pages.length} 页`],
            ['格式', (p.format || '—').toUpperCase()],
            ['尺寸', p.fullWidth ? `${p.fullWidth} × ${p.fullHeight}` : '—'],
            ['大小', A.formatSize(sum)],
            ['文件', p.originalFilename || '—'],
            ['导入', A.formatDate(work.createdAt)]]
            .forEach(([k, val]) => { dl.appendChild(el('dt', null, k)); dl.appendChild(el('dd', null, val)); });
        sf.appendChild(dl);
        if (window.CAi) {
            window.CAi.attach(box, work, () => {
                if (state.viewer && state.viewer.id === work.id && state.viewer.info) renderInfo();
            });
        }
    }

    A.subscribe((event) => {
        if (event.type === 'reset') {
            // 换了查询：看图器不再翻旧结果；旧作品墙先变淡、不可点，等新结果第一页到了再整体换掉（动效层据此过渡）。
            // 看图器开着时换查询只来自“点作者 / 标签”，那条路径已先经过编辑器的离开确认，这里直接关闭。
            closeViewer({ force: true });
            state.focusId = null;
            // 选择只属于当前结果：换了条件，看不见的作品不能还留在选择里
            setSelecting(false);
            const wall = $('wall');
            wall.classList.add('is-refreshing');
            wall.setAttribute('aria-busy', 'true');
            if (window.scrollY > 0) window.scrollTo({ top: 0 });
            renderStatus();
        } else if (event.type === 'append') {
            renderWall(event.count);
            updatePosition();
        } else if (event.type === 'refresh') {
            // 编辑保存后按服务端结果重读了已载入的列表：看图器停在已移出结果的作品上时记下它原来的位置
            const v = state.viewer;
            const gone = v && event.removed.find((r) => r.id === v.id);
            if (gone) v.anchor = gone.index;
            event.removed.forEach((r) => state.selected.delete(r.id));
            renderWall();
            updatePosition();
        } else if (event.type === 'updated') {
            // Metadata changes may add or remove a caption before the next page arrives.
            wallLayout = undefined;
            const work = A.get(event.id);
            if (work && pieces.has(event.id)) pieceFor(work);
            if (state.viewer && state.viewer.id === event.id) {
                renderCaption();
                if (state.viewer.info) renderInfo();
            }
            updatePosition();
            renderStatus();
        } else if (event.type === 'removed') {
            afterRemoved(event);
        } else if (event.type === 'removedBatch') {
            afterRemovedBatch(event);
        } else if (event.type === 'error') {
            if (!state.results.length) renderWall();
            else renderStatus();
        } else if (event.type === 'loading') {
            renderStatus();
        } else if (event.type === 'detail' && state.viewer && state.viewer.id === event.id) {
            renderCaption();
            if (state.viewer.info) renderInfo();
        }
        // 第一页有结果（也可能是空图库或失败）：应用窗口可以显现了
        if ((event.type === 'append' || event.type === 'error') && window.AppShell) window.AppShell.ready();
    });

    /*
     * 作品已删除：先重排作品墙（卡片已不在，其余作品就位），再关闭看图器——大图找不到原卡片，原地淡出。
     * 焦点交给原位置上的下一件（没有就上一件）；图库因此变空时交给空状态里的按钮。
     * 有筛选时“全部”旁的数字另读一次整库数量，读不到就按删掉的这一件减一。
     */
    function afterRemoved({ id, index }) {
        const v = state.viewer;
        const onViewer = !!v && v.id === id;
        const at = index >= 0 ? index : onViewer && v.anchor != null ? v.anchor : -1;
        const fig = pieces.get(id);
        const hadFocus = !!fig && fig.contains(document.activeElement);
        if (fig) releaseVideo(fig);
        pieces.delete(id);
        state.selected.delete(id);
        if (state.focusId === id) state.focusId = null;
        renderWall();
        if (onViewer) closeViewer({ force: true });
        if (onViewer || hadFocus || document.activeElement === document.body) focusNear(at);
        if (A.isFiltered()) {
            A.libraryCount().then((n) => { libraryTotal = n; renderStatus(); })
                .catch(() => { if (libraryTotal) { libraryTotal--; renderStatus(); } });
        }
    }

    function afterRemovedBatch({ ids = [], index = -1 }) {
        let hadFocus = false;
        let onViewer = false;
        ids.forEach((id) => {
            if (state.viewer && state.viewer.id === id) onViewer = true;
            const fig = pieces.get(id);
            if (fig) {
                if (fig.contains(document.activeElement)) hadFocus = true;
                releaseVideo(fig);
                pieces.delete(id);
            }
            state.selected.delete(id);
            if (state.focusId === id) state.focusId = null;
        });
        if (state.selecting && !state.selected.size) setSelecting(false);
        renderWall();
        if (onViewer) closeViewer({ force: true });
        if (onViewer || hadFocus || document.activeElement === document.body) focusNear(index);
        if (A.isFiltered()) {
            A.libraryCount().then((n) => { libraryTotal = n; renderStatus(); })
                .catch(() => { if (libraryTotal) { libraryTotal = Math.max(0, libraryTotal - ids.length); renderStatus(); } });
        }
    }

    function focusNear(index) {
        const target = index >= 0 ? state.results[index] || state.results[index - 1] : null;
        const fig = target && pieces.get(target.id);
        if (fig && fig.isConnected) {
            state.focusId = target.id;
            fig.scrollIntoView({ block: 'nearest' });
            fig.querySelector('.piece-open').focus({ preventScroll: true });
        } else if (!$('empty').hidden) $('empty-import').focus();
        else if (!$('no-match').hidden) $('no-match-clear').focus();
    }

    function requestDelete(id) {
        window.CCommands.close();
        deleter('request', id, { returnFocus: state.viewer ? $('sv-more') : document.activeElement });
    }

    const C = window.CCommands;
    const nativeApp = () => !!window.iaDesktop;
    const desktopMode = () => !!window.UiCapabilities?.desktop;
    const workScenes = 'gallery viewer';
    const reg = C.register;
    function context(id, anchor) {
        const v = state.viewer, active = anchor || document.activeElement;
        const card = active?.closest?.('.piece');
        if (id == null) id = v?.id ?? (card ? Number(card.dataset.id) : state.focusId);
        const work = id == null ? null : A.get(id);
        const page = work?.pages[v?.id === id ? v.page : (fx('startPage', id) || 0)];
        return { scene: v ? 'viewer' : state.selecting ? 'selection' : 'gallery', work, page, card, anchor: active };
    }
    const hasWork = c => !!c.work;
    const hasPage = c => Number.isSafeInteger(c.page?.assetId) && c.page.assetId > 0;
    const workKey = c => (c.scene === 'viewer' || !!c.card) && !C.selectedText();
    const mediaKey = c => nativeApp() && workKey(c);
    const key = (...keys) => ({ keys });
    const workOpt = (keys = []) => ({ keys, enabled: hasWork });
    const danger = { danger: true, confirmRequired: true };
    function safeExternal(value) {
        try { const u = new URL(value); return /^https?:$/.test(u.protocol) ? u.href : ''; } catch (_) { return ''; }
    }
    function openLink(url) {
        if (!url) return;
        const a = document.createElement('a'); a.target = '_blank'; a.rel = 'noopener noreferrer'; a.href = url;
        document.body.appendChild(a); a.click(); a.remove();
    }
    async function organize(c, focus) {
        if (!(await leaveEditor()) || !A.get(c.work.id) || batch('isOpen') || deleter('isOpen')) return;
        batch('open', [c.work.id], { focus, returnFocus: c.anchor });
    }
    async function confirmClearTags(c, count, save) {
        const dlg = $('clear-tags-dialog'), cancel = $('clear-tags-cancel'), apply = $('clear-tags-ok');
        $('clear-tags-detail').textContent = '从「' + A.displayTitle(c.work) + '」移除全部 ' + count + ' 个标签。作品本身不会删除。';
        let choice;
        const stop = e => { e.preventDefault(); choice?.(false); };
        const stopClick = () => choice?.(false);
        const accept = () => choice?.(true);
        cancel.addEventListener('click',stopClick);
        apply.addEventListener('click',accept);
        dlg.addEventListener('cancel',stop);
        try {
            const accepted = await new Promise(resolve => {
                choice = value => {
                    choice = null;
                    if (value) {
                        dlg.setAttribute('aria-busy','true');
                        cancel.disabled = apply.disabled = true;
                    }
                    resolve(value);
                };
                dlg.showModal(); cancel.focus();
            });
            if (accepted) await save();
        } finally {
            dlg.removeEventListener('cancel',stop);
            cancel.removeEventListener('click',stopClick);
            apply.removeEventListener('click',accept);
            dlg.removeAttribute('aria-busy');
            cancel.disabled = apply.disabled = false;
            if (dlg.open) dlg.close();
            const target = c.anchor?.isConnected ? c.anchor : state.viewer ? $('sv-more') : $('sort-toggle');
            target?.focus({ preventScroll:true });
        }
    }
    let clearing = false;
    async function clearTags(c) {
        if (clearing || editor('isSaving')) return;
        clearing = true;
        try {
            if (!(await leaveEditor())) return;
            const detail = await A.loadDetail(c.work.id, { force: true });
            if (!detail) { toast('未能核实标签，未作修改'); return; }
            if (!detail.tags.length) { toast('这件作品没有标签'); return; }
            if (editor('isOpen') || batch('isOpen') || importer('isOpen') || deleter('isOpen') || !A.get(c.work.id) || (c.scene === 'viewer' && state.viewer?.id !== c.work.id)) return;
            await confirmClearTags(c, detail.tags.length, async () => {
                const result = await A.saveWork(c.work.id, { tagIds: [] });
                toast(result.refreshError || result.detailError ? '标签已移除；显示未刷新，请重新打开作品' : '已移除全部标签');
            });
        } catch (err) { toast(err.message || '未能移除标签'); } finally { clearing = false; }
    }
    async function reveal(c) {
        try {
            const r = await fetch('/api/desktop/assets/' + c.page.assetId + '/reveal', { method: 'POST', credentials: 'same-origin' });
            if (!r.ok || !(await r.json()).opened) toast('无法在资源管理器中显示这张原图');
        } catch (_) { toast('未能连接本机图库'); }
    }
    reg('work.open', '打开作品', 'gallery', c => openViewer(c.work.id), { ...workOpt(['Enter']), keyAllowed: c => !c.anchor || c.anchor === document.body || c.anchor.classList.contains('piece-open'), kw: 'dk' });
    reg('work.edit', '编辑信息…', workScenes, c => c.scene === 'viewer' ? editor('open', c.work.id) : openViewer(c.work.id, { edit: true }), { ...workOpt(['E']), keyAllowed:workKey, kw: 'bj' });
    reg('work.organize', '整理', workScenes, null, { ...workOpt(), sub: 'organize', kw: 'zl' });
    reg('work.author', '改作者…', workScenes, c => organize(c, 'author'), workOpt());
    reg('work.tags', '加标签…', workScenes, c => organize(c, 'tag'), workOpt());
    reg('work.clearTags', '移除全部标签…', workScenes, clearTags,
        { ...danger, enabled: c => hasWork(c) && (!c.work.detail || c.work.detail.tags.length > 0) && !clearing && !editor('isSaving') });
    reg('media.copy', '复制图片', workScenes, c => window.CImageMenu.copyImage(c.page.assetId),
        { nativeKey:true, keys: ['Ctrl+C'], enabled: c => hasPage(c) && !c.page.video, keyAllowed: mediaKey });
    reg('media.save', '另存为…', workScenes, c => window.CImageMenu.saveImage(c.page.assetId),
        { nativeKey:true, keys: ['Ctrl+S'], enabled: hasPage, keyAllowed: mediaKey });
    reg('media.openIn', '打开于', workScenes, null, { ...workOpt(), sub: 'openIn' });
    reg('media.original', '在新窗口打开原图', workScenes, c => openLink('/api/assets/' + c.page.assetId + '/content'),
        { visible: () => !nativeApp(), enabled: hasPage });
    reg('work.source', '打开来源链接', workScenes, c => {
        const detail = c.work.detail;
        const url = safeExternal(detail?.sourceUrl);
        if (url) openLink(url); else toast(detail ? '这件作品没有可打开的来源链接' : '未能读取作品来源');
    }, { enabled: c => hasWork(c) && !!safeExternal(c.work.detail?.sourceUrl) });
    reg('media.reveal', '在资源管理器中显示', workScenes, reveal, { visible: desktopMode, enabled: hasPage, kw: 'zyglq' });
    reg('work.trash', '移入回收站…', workScenes, c => requestDelete(c.work.id), { ...danger, ...workOpt(['Delete']), visible: desktopMode, keyAllowed:workKey });
    reg('work.permanent', '永久删除…', workScenes, c => requestDelete(c.work.id), { ...danger, ...workOpt(['Delete']), visible: () => !desktopMode(), keyAllowed:workKey });
    reg('viewer.fit','适应窗口','viewer',fitImage,key('0'));
    reg('viewer.actual','原始大小','viewer',() => zoomTo(1),key('1'));
    reg('viewer.prev','上一件','viewer',() => step(-1),key('ArrowLeft'));
    reg('viewer.next','下一件','viewer',() => step(1),key('ArrowRight'));
    reg('viewer.pagePrev','上一张','viewer',() => stepPage(-1),key('PageUp','ArrowUp'));
    reg('viewer.pageNext','下一张','viewer',() => stepPage(1),key('PageDown','ArrowDown'));
    reg('viewer.zoomIn','放大','viewer',() => zoomTo(state.viewer.scale * 1.25),key('+','='));
    reg('viewer.zoomOut','缩小','viewer',() => zoomTo(state.viewer.scale / 1.25),key('-'));
    reg('viewer.info','作品信息','viewer',() => setInfo(!state.viewer.info),key('I'));
    reg('viewer.back','逐层返回','viewer',() => state.viewer.info ? setInfo(false) : closeViewer(),key('Escape'));
    reg('gallery.help','快捷键','gallery selection viewer',openShortcuts,key('?'));
    reg('gallery.search','搜索','gallery selection',() => { $('q').focus(); $('q').select(); },key('/'));
    reg('gallery.import','导入本地图片…','gallery selection',() => importer('open', { pick: true }),key('Ctrl+O'));
    reg('gallery.selectAll','全选已载入作品','gallery selection',selectAll,key('Ctrl+A'));
    reg('selection.all','全选','selection',() => {
        if (state.selected.size === state.results.length) { state.selected.clear(); paintSelection(); } else selectAll();
    });
    reg('selection.end','完成','selection',() => setSelecting(false),key('Escape'));
    reg('selection.edit','整理…','selection',openBatch,{ ...key('E'), keyAllowed:() => !C.selectedText() });
    reg('selection.trash','移入回收站…','selection',requestBatchDelete,{ ...danger, visible: desktopMode, ...key('Delete'), keyAllowed:() => !C.selectedText() });
    reg('selection.noDelete','仅支持单件删除','selection',() => toast('批量整理不包含删除；打开作品后可以单件删除'),{ visible:() => !desktopMode(), ...key('Delete'), keyAllowed:() => !C.selectedText() });
    reg('selection.toggle','选择作品','selection', c => toggleSelect(c.work.id),{ ...workOpt(['Enter']), keyAllowed: c => c.anchor?.classList.contains('piece-open') });
    for (const [k,z] of [['ArrowLeft','左'],['ArrowRight','右'],['ArrowUp','上'],['ArrowDown','下']]) {
        reg('focus.' + k,'向' + z + '移动焦点','gallery selection',c => moveFocus(k, c.event.shiftKey),key(k,'Shift+' + k));
    }
    C.defineMenu('work',['work.open','work.edit','work.organize',null,'media.copy','media.save','media.openIn','viewer.fit','viewer.actual',null,'work.trash','work.permanent']);
    C.defineMenu('organize',['work.author','work.tags','work.clearTags']);
    C.defineMenu('openIn',['media.original','work.source','media.reveal']);
    function openWorkMenu(id, anchor, point) {
        if (state.selecting || batch('isOpen') || deleter('isOpen') || editor('isConfirming') || importer('isOpen')) return;
        const c = context(id, anchor);
        if (!c.work) return;
        C.open('work', anchor, c, point);
        if (C.isOpen() && !c.work.detail) A.loadDetail(id).then(() => C.refresh(c));
    }
    for (const [button,id] of [['bb-done','selection.end'],['bb-all','selection.all'],['bb-edit','selection.edit'],['bb-trash','selection.trash']]) {
        C.bind($(button),id,() => context(),!['bb-all','bb-done'].includes(button));
    }
    $('sv-more').addEventListener('click', () => { if (state.viewer) openWorkMenu(state.viewer.id, $('sv-more')); });
    $('sv-back').addEventListener('click', () => closeViewer());
    $('sv-edit-toggle').addEventListener('click', () => { if (state.viewer) C.execute('work.edit',context()); });
    $('sv-prev').addEventListener('click', () => C.execute('viewer.prev',context()));
    $('sv-next').addEventListener('click', () => C.execute('viewer.next',context()));
    $('sv-info-toggle').addEventListener('click', () => C.execute('viewer.info',context()));
    new ResizeObserver(() => {
        if (!state.viewer || !state.viewer.w) return;
        state.viewer.fit ? fitImage() : (clampPan(), applyTransform(false));
    }).observe(canvas);

    /* ---------------- 键盘 ---------------- */

    document.addEventListener('keydown', (e) => {
        // 删除确认框开着：按键都归它（焦点意外落到页面上时也不触发快捷键）
        if (deleter('isOpen') || $('clear-tags-dialog')?.open || e.isComposing || e.keyCode === 229 || C.isOpen()) return;
        if (!$('shortcuts').hidden) {
            if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); closeShortcuts(); }
            else if (e.key === 'Tab') e.preventDefault(); // 里面只有“关闭”一个按钮，焦点不跑到背后的页面
            return;
        }
        // 放弃修改的确认框、编辑面板、导入面板里的按键由它们自己处理，不触发图库快捷键
        if (editor('isConfirming')) return;
        if (importer('isOpen')) {
            if (e.key === 'Escape') { e.preventDefault(); importer('close'); }
            return;
        }
        const typing = e.target instanceof Element && e.target.matches('input, textarea, select');
        if (typing) return;
        if (e.target instanceof Element && e.target.closest('#sv-editor')) return;
        // 作者 / 标签弹层开着而焦点不在它的输入框（例如刚点了筛选按钮）：Esc 关弹层，其余按键不触发作品墙快捷键
        if (filters('isPickerOpen')) {
            if (e.key === 'Escape') { e.preventDefault(); filters('closePicker', true); }
            return;
        }
        if (batch('isOpen')) {
            if (e.key === 'Escape') { e.preventDefault(); batch('requestClose'); }
            return;
        }
        if (editor('isOpen')) {
            if (e.key === 'Escape') { e.preventDefault(); editor('requestLeave'); }
            return;
        }
        const c = context();
        if (C.dispatch(e, c)) {
            if (state.viewer) showChrome();
            return;
        }
        // A hint is not a command: no action or event cancellation without an explicitly focused work.
        if (!desktopMode() || c.scene !== 'gallery' || (c.card && c.work) ||
            e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey ||
            C.typing(e.target) || C.selectedText()) return;
        if (e.key.toLowerCase() === 'e') toast('先用方向键或鼠标聚焦一件作品，再按 E 编辑');
        if (e.key === 'Delete') toast('先用方向键或鼠标聚焦一件作品，再按 Delete 移入回收站');
    });

    let shortcutsReturnFocus = null;
    function closeShortcuts() {
        $('shortcuts').hidden = true;
        if (shortcutsReturnFocus && shortcutsReturnFocus.isConnected) shortcutsReturnFocus.focus();
    }
    function openShortcuts() {
        shortcutsReturnFocus = document.activeElement;
        C.help($('shortcut-list'), [['gallery','图库'], ['selection','多选'], ['viewer','看图器']], context());
        $('shortcuts').hidden = false;
        $('shortcuts-close').focus();
    }
    $('help-open').addEventListener('click', openShortcuts);
    $('shortcuts-close').addEventListener('click', closeShortcuts);
    $('shortcuts').addEventListener('mousedown', (e) => { if (e.target === $('shortcuts')) closeShortcuts(); });

    // 供 fx.js 读取看图器状态、复用平移约束
    /*
     * 搜索、筛选要换查询之前先问这里：看图器开着时先关闭它（有未保存的编辑会先确认，保存中不放行），
     * 返回 false 时调用方不改查询。这样 setQuery 只在确认离开之后才清空列表状态。
     */
    const prepareQueryChange = async () => !state.viewer || closeViewer();

    window.GalleryApi = {
        state, pieces, canvas, img, viewer, clampPan, applyTransform, fitImage, renderWall, renderStatus, toast, showChrome,
        prepareQueryChange, setBackgroundInert, openViewer, setDensity, openWorkMenu,
        isViewerOpen: () => !!state.viewer,
        endSelecting: () => setSelecting(false),
        markFresh: (ids) => ids.forEach((id) => freshIds.add(id)),
        // 筛选时列表总数不是整库数量：导入后由导入面板读一次整库数量，更新“全部”旁的数字
        setLibraryTotal: (n) => { libraryTotal = n; renderStatus(); }
    };

    renderWall();
    // 页面地址里带着条件（刷新、或从别处带条件打开）时直接按条件载入
    A.setQuery(A.queryFromSearch(location.search));
    // 带着条件打开页面时，列表响应给不出全库总数，单独取一次；失败只影响“全部”旁的数字
    if (A.isFiltered()) A.libraryCount().then((n) => { libraryTotal = n; renderStatus(); }).catch(() => {});
})();
