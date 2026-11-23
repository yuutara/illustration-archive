/*
 * C 图库 · 搜索、作者 / 标签筛选、“未打标签”与排序，以及编辑器复用的候选弹层
 *
 * 条件分四组：关键词、作者（可多选）、标签（可多选）、未打标签。作者之间、标签之间是“或”，组与组之间是“且”，
 * 全部交给服务端在整个图库上筛选和排序（archive-client.js 的 setQuery），不在已载入的作品里处理。
 * “未打标签”和选定标签互斥。排序不算条件：清除条件时保留。
 *
 * - 搜索框边输入边搜索（停顿 300ms）；中文输入法拼写、选词期间不搜索，选词用的 Enter / Esc 也不当作命令。
 * - 作者 / 标签弹层向服务端按关键词搜索候选，滚到底继续往下翻，找得到前 20 条之外的项。
 * - 已选条件显示为筛选条，可逐个去掉或一次清除；条件同步到页面地址，刷新后保留。
 */
(function () {
    'use strict';

    let lastResultText = ''; // 上一次显示的结果数，换了数字才让它滑一下（D8）

    const A = window.Archive;
    const $ = (id) => document.getElementById(id);
    const el = (tag, cls, text) => {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = text;
        return node;
    };
    const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

    const SEARCH_DELAY = 300;
    const KINDS = {
        author: { label: '作者', key: 'authorIds', button: 'author-filter', placeholder: '搜索作者名或 @账号', hint: '可多选：满足其中任一位作者即可' },
        tag: { label: '标签', key: 'tagIds', button: 'tag-filter', placeholder: '搜索标签', hint: '可多选：带有其中任一个标签即可' }
    };

    const SORTS = [
        ['newest', '最新归档', '最近进入图库的排在最前'],
        ['oldest', '最早归档', '最早进入图库的排在最前'],
        ['title', '标题 A–Z', '没有标题的作品排在最后'],
        ['author', '作者 A–Z', '同一作者排在一起，没有作者的排在最后']
    ];

    /* ---------------- 条件与名称 ---------------- */

    // id → 显示名：来自候选列表、作品上的作者 / 标签，以及列表响应里服务端回带的 filters
    const names = { author: new Map(), tag: new Map() };

    function learn(kind, item) {
        if (!item || item.id == null) return;
        if (kind === 'author') {
            const handle = A.xHandle(item);
            names.author.set(item.id, { label: item.displayName || handle || `作者 #${item.id}`, meta: item.displayName ? handle : '' });
        } else {
            names.tag.set(item.id, { label: item.name, meta: '' });
        }
    }

    function learnFromResponse() {
        const f = A.filters();
        if (!f) return;
        (f.authors || []).forEach((a) => learn('author', a));
        (f.tags || []).forEach((t) => learn('tag', t));
    }

    function nameOf(kind, id) {
        const known = names[kind].get(id);
        if (known) return known.label;
        // 服务端已经回带了条件、里面却没有这个 id：它已被删除（这一组照常按 id 过滤，结果里不会有它）
        return A.filters() ? `已不存在的${KINDS[kind].label} #${id}` : `${KINDS[kind].label} #${id}`;
    }

    const gallery = (name, ...args) => {
        const api = window.GalleryApi;
        return api && typeof api[name] === 'function' ? api[name](...args) : undefined;
    };

    /*
     * 换查询前先问图库：看图器开着就先关闭它，有未保存的编辑会先确认、保存中不放行。
     * 被拒绝时不改查询（列表状态不动），搜索框回到当前条件。条件没变时直接交给 setQuery（它什么都不做）。
     */
    async function apply(change) {
        const next = { ...A.query(), ...change };
        if (A.searchOf(next) !== A.searchOf(A.query()) && (await gallery('prepareQueryChange')) === false) {
            restoreSearchBox();
            return false;
        }
        return A.setQuery(next);
    }

    function restoreSearchBox() {
        clearTimeout(searchTimer);
        input.value = A.query().q;
        syncSearchBox();
    }

    // 打开看图器时调用：还在停顿等待中的那次搜索作废，搜索框回到已生效的条件
    function cancelPendingSearch() {
        clearTimeout(searchTimer);
        if (input.value.trim() !== A.query().q) restoreSearchBox();
    }

    function only(kind, item) {
        learn(kind, item);
        closePicker();
        apply({ [KINDS[kind].key]: [item.id] });
    }

    function clearAll(extra = {}) {
        clearTimeout(searchTimer);
        input.value = '';
        syncSearchBox();
        closePicker();
        apply({ q: '', authorIds: [], tagIds: [], untagged: false, ...extra });
    }

    // 回到能看到最新作品的状态：清除全部条件，并换回默认排序
    const showNewest = () => clearAll({ sort: 'newest' });

    function syncUrl() {
        const url = location.pathname + A.searchOf(A.query()) + location.hash;
        try {
            if (url !== location.pathname + location.search + location.hash) history.replaceState(history.state, '', url);
        } catch (e) { /* 地址不同步不影响浏览 */ }
    }

    /* ---------------- 搜索框 ---------------- */

    const input = $('q');
    const clearButton = $('q-clear');
    let composing = false;
    let searchTimer = 0;

    function syncSearchBox() {
        clearButton.hidden = !input.value;
        $('omnibox').classList.toggle('has-value', !!input.value);
    }

    function commitSearch() {
        clearTimeout(searchTimer);
        apply({ q: input.value });
    }

    function scheduleSearch() {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(commitSearch, SEARCH_DELAY);
    }

    input.addEventListener('compositionstart', () => { composing = true; clearTimeout(searchTimer); });
    input.addEventListener('compositionend', () => { composing = false; syncSearchBox(); scheduleSearch(); });
    input.addEventListener('input', (e) => {
        syncSearchBox();
        if (composing || e.isComposing) return;
        scheduleSearch();
    });
    input.addEventListener('keydown', (e) => {
        if (composing || e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
            e.preventDefault();
            commitSearch();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            if (input.value) { input.value = ''; syncSearchBox(); commitSearch(); } else input.blur();
        }
    });
    clearButton.addEventListener('click', () => {
        input.value = '';
        syncSearchBox();
        commitSearch();
        input.focus();
    });

    /* ---------------- 已选条件 ---------------- */

    function renderSummary() {
        const q = A.query();
        const box = $('active-filters');
        box.innerHTML = '';
        const chips = [];
        if (q.q) {
            chips.push({ group: 'q', kind: '搜索', label: `“${q.q}”`, remove: () => { input.value = ''; syncSearchBox(); apply({ q: '' }); } });
        }
        Object.entries(KINDS).forEach(([kind, cfg]) => {
            q[cfg.key].forEach((id) => chips.push({
                group: kind, kind: cfg.label, label: nameOf(kind, id),
                remove: () => apply({ [cfg.key]: A.query()[cfg.key].filter((x) => x !== id) })
            }));
        });
        chips.forEach((chip, i) => {
            // 同一组里相邻两个条件之间写明“或”，组与组之间是“且”（不另外标）
            if (i > 0 && chips[i - 1].group === chip.group) box.appendChild(el('span', 'fjoin', '或'));
            const node = el('span', 'fchip');
            node.appendChild(el('small', null, chip.kind));
            node.appendChild(el('span', 'fchip-label', chip.label));
            const x = el('button');
            x.type = 'button';
            x.setAttribute('aria-label', `去掉条件：${chip.kind} ${chip.label}`);
            x.title = '去掉这个条件';
            x.innerHTML = icon('close');
            x.addEventListener('click', chip.remove);
            node.appendChild(x);
            box.appendChild(node);
        });
        if (chips.length > 1) {
            const all = el('button', 'clear-all', '清除全部');
            all.type = 'button';
            all.addEventListener('click', clearAll);
            box.appendChild(all);
        }
        if (chips.length) {
            const total = A.total();
            const text = A.lastError() && total == null ? '' : total == null ? '查找中…' : `找到 ${total} 件`;
            const count = el('span', 'result-count', text);
            box.appendChild(count);
            // 结果数换了（D8）：新数字从下方轻轻滑上来；“查找中…”和第一次出现不动
            const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            if (/^找到/.test(text) && /^找到/.test(lastResultText) && text !== lastResultText && typeof count.animate === 'function' && !reduce) {
                count.animate([{ transform: 'translateY(6px)', opacity: 0.35 }, { transform: 'none', opacity: 1 }], { duration: 280, easing: 'cubic-bezier(.22, .75, .3, 1)' });
            }
            if (text) lastResultText = text;
        }
        Object.entries(KINDS).forEach(([, cfg]) => {
            const b = $(cfg.button);
            const n = q[cfg.key].length;
            b.classList.toggle('has-value', n > 0);
            b.firstChild.textContent = n ? `${cfg.label} · ${n} ` : `${cfg.label} `;
        });
        if (q.untagged) {
            $('scope-all').removeAttribute('aria-current');
            $('scope-untagged').setAttribute('aria-current', 'true');
        } else {
            $('scope-untagged').removeAttribute('aria-current');
            $('scope-all').setAttribute('aria-current', 'true');
        }
        const sort = $('sort-toggle');
        sort.classList.toggle('has-value', q.sort !== 'newest');
        sort.firstChild.textContent = SORTS.find(([value]) => value === q.sort)[1] + ' ';
    }

    /* ---------------- 范围：全部 / 未打标签 ---------------- */

    $('scope-all').addEventListener('click', () => apply({ untagged: false }));
    $('scope-untagged').addEventListener('click', () => apply({ untagged: true, tagIds: [] }));

    // 标签页旁的数字：整个图库还有多少件待打标签，读不到时留空
    let countRequest = 0;
    function refreshUntaggedCount() {
        const mine = ++countRequest;
        A.untaggedCount()
            .then((n) => { if (mine === countRequest) $('count-untagged').textContent = String(n); })
            .catch(() => { if (mine === countRequest) $('count-untagged').textContent = ''; });
    }

    // 收起弹层：120ms 淡出并略缩（motion.css 弹层三档的“高频小浮层”），期间不接点击；不能播动画或要求减少动效时直接移除
    function dismiss(root) {
        const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (typeof root.animate !== 'function' || reduce) { root.remove(); return; }
        root.style.pointerEvents = 'none';
        root.animate([{ opacity: 1, scale: '1' }, { opacity: 0, scale: '.98' }], { duration: 120, easing: 'ease-out', fill: 'forwards' })
            .onfinish = () => root.remove();
    }

    /* ---------------- 排序菜单 ---------------- */

    let sortMenu = null;

    function closeSortMenu(restoreFocus = false) {
        if (!sortMenu) return;
        const m = sortMenu;
        sortMenu = null;
        document.removeEventListener('mousedown', m.onOutside, true);
        dismiss(m.root);
        m.anchor.setAttribute('aria-expanded', 'false');
        if (restoreFocus) m.anchor.focus();
    }

    function openSortMenu() {
        if (sortMenu) { closeSortMenu(); return; }
        closePicker();
        const anchor = $('sort-toggle');
        const root = el('div', 'pk pk-menu');
        root.setAttribute('role', 'menu');
        root.setAttribute('aria-label', '排序方式');
        const current = A.query().sort;
        const m = { anchor, root, items: [], active: 0 };
        const activate = (i) => {
            m.active = i;
            m.items.forEach((item, n) => item.classList.toggle('is-active', n === i));
            m.items[i].focus();
        };
        SORTS.forEach(([value, label, hint], i) => {
            const item = el('button', 'pk-item');
            item.type = 'button';
            item.title = hint;
            item.setAttribute('role', 'menuitemradio');
            item.setAttribute('aria-checked', String(value === current));
            item.classList.toggle('is-selected', value === current);
            item.innerHTML = '<span class="pk-check" aria-hidden="true"></span><span class="pk-label"></span>';
            item.querySelector('.pk-label').textContent = label;
            item.addEventListener('mousemove', () => { if (m.active !== i) activate(i); });
            item.addEventListener('click', () => {
                closeSortMenu(true);
                apply({ sort: value });
            });
            root.appendChild(item);
            m.items.push(item);
        });
        // 焦点在菜单里时方向键、Esc 只归菜单，不落到作品墙
        root.addEventListener('keydown', (e) => {
            e.stopPropagation();
            const last = m.items.length - 1;
            if (e.key === 'ArrowDown') { e.preventDefault(); activate(m.active === last ? 0 : m.active + 1); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); activate(m.active === 0 ? last : m.active - 1); }
            else if (e.key === 'Home') { e.preventDefault(); activate(0); }
            else if (e.key === 'End') { e.preventDefault(); activate(last); }
            else if (e.key === 'Escape') { e.preventDefault(); closeSortMenu(true); }
            else if (e.key === 'Tab') closeSortMenu();
        });
        m.onOutside = (e) => { if (!root.contains(e.target) && !anchor.contains(e.target)) closeSortMenu(); };
        document.addEventListener('mousedown', m.onOutside, true);
        sortMenu = m;
        document.body.appendChild(root);
        anchor.setAttribute('aria-expanded', 'true');
        position(m);
        activate(Math.max(0, SORTS.findIndex(([value]) => value === current)));
    }

    $('sort-toggle').addEventListener('click', openSortMenu);

    /* ---------------- 作者 / 标签弹层 ---------------- */

    let picker = null;

    function position(p) {
        const r = p.anchor.getBoundingClientRect();
        const w = p.root.offsetWidth, h = p.root.offsetHeight;
        let top = r.bottom + 6;
        if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
        p.root.style.left = Math.max(8, Math.min(r.left, document.documentElement.clientWidth - w - 8)) + 'px';
        p.root.style.top = top + 'px';
    }

    function closePicker(restoreFocus = false) {
        if (!picker) return;
        const p = picker;
        picker = null;
        clearTimeout(p.timer);
        document.removeEventListener('mousedown', p.onOutside, true);
        dismiss(p.root);
        p.anchor.setAttribute('aria-expanded', 'false');
        if (restoreFocus) p.anchor.focus();
    }

    /*
     * 候选弹层。默认用于筛选（勾选即改查询）；编辑器传入 options 复用同一套搜索、翻页与键盘处理：
     *   anchor     弹层贴着的按钮          selected()  当前已选的 id 列表
     *   onToggle   勾选 / 取消某个 id      single      单选：选中即关闭
     *   clearLabel / onClear              关键词为空且已有选择时，顶部显示一行“清空”
     *   title / hint                      无障碍名称与提示文字
     *   create     搜不到时在末尾提供“新建”一行，建好后按 onToggle 选中
     */
    function openPicker(kind, options = {}) {
        const cfg = KINDS[kind];
        const anchor = options.anchor || $(cfg.button);
        if (picker && picker.anchor === anchor) { closePicker(); return; }
        closePicker();
        closeSortMenu();
        const root = el('div', 'pk');
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-label', options.title || `按${cfg.label}筛选`);
        root.innerHTML = '<input class="pk-input" type="search" autocomplete="off" spellcheck="false" maxlength="100">'
            + '<p class="pk-hint"></p><ul class="pk-list" role="listbox"></ul>';
        const p = {
            kind, cfg, anchor, root,
            input: root.querySelector('.pk-input'),
            list: root.querySelector('.pk-list'),
            search: A.facetSearch(kind),
            selected: options.selected || (() => A.query()[cfg.key]),
            onToggle: options.onToggle || ((id) => {
                const ids = A.query()[cfg.key];
                apply({ [cfg.key]: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] });
            }),
            single: !!options.single,
            clearLabel: options.clearLabel || null,
            onClear: options.onClear || null,
            canCreate: !!options.create,
            creating: false,
            // 打开（或换关键词）时已选的项排在最前；勾选 / 取消只改勾，不让行在鼠标下跳动
            pinned: [],
            rows: [], active: 0, composing: false, timer: 0
        };
        if (!p.single) p.list.setAttribute('aria-multiselectable', 'true');
        p.input.placeholder = cfg.placeholder;
        p.input.setAttribute('aria-label', cfg.placeholder);
        root.querySelector('.pk-hint').textContent = options.hint || cfg.hint;
        p.onOutside = (e) => { if (!root.contains(e.target) && !anchor.contains(e.target)) closePicker(); };
        document.addEventListener('mousedown', p.onOutside, true);
        picker = p;
        document.body.appendChild(root);
        anchor.setAttribute('aria-expanded', 'true');
        wirePicker(p);
        runFacetSearch(p, '');
        position(p);
        p.input.focus();
    }

    function runFacetSearch(p, keyword) {
        p.pinned = keyword.trim() ? [] : [...p.selected()];
        p.active = 0;
        const pending = p.search.search(keyword);
        renderPicker(p);
        pending.then(() => { if (picker === p) renderPicker(p); });
    }

    function loadMoreCandidates(p) {
        const s = p.search.state;
        if (s.loading || s.done || s.error) return;
        const pending = p.search.more();
        renderPicker(p);
        pending.then(() => { if (picker === p) renderPicker(p); });
    }

    function renderPicker(p) {
        const s = p.search.state;
        const selected = new Set(p.selected());
        const pinned = new Set(p.pinned);
        const rowOf = (id) => ({ id, label: nameOf(p.kind, id), meta: (names[p.kind].get(id) || {}).meta || '' });
        s.items.forEach((item) => learn(p.kind, item));
        const clearRow = p.clearLabel && !s.keyword && selected.size ? [{ id: null, clear: true, label: p.clearLabel, meta: '' }] : [];
        const typed = s.keyword.trim();
        const sameName = (item) => (p.kind === 'author' ? item.displayName : item.name || '').toLowerCase() === typed.toLowerCase();
        const createRow = p.canCreate && typed && !s.loading && !s.error && !s.items.some(sameName)
            ? [{ id: null, create: true, name: typed, label: p.creating ? '正在创建…' : `新建${p.cfg.label}“${typed}”`, meta: '' }] : [];
        p.rows = [...clearRow, ...p.pinned.map(rowOf), ...s.items.filter((item) => !pinned.has(item.id)).map((item) => rowOf(item.id)), ...createRow];
        p.active = Math.min(p.active, Math.max(0, p.rows.length - 1));
        const firstPinned = clearRow.length;

        const list = p.list;
        const scroll = list.scrollTop;
        list.innerHTML = '';
        const section = (text) => list.appendChild(el('li', 'pk-section', text)).setAttribute('role', 'presentation');
        p.rows.forEach((row, i) => {
            if (p.pinned.length && i === firstPinned) section('已选');
            if (p.pinned.length && i === firstPinned + p.pinned.length) section(`全部${p.cfg.label}`);
            const li = el('li', row.clear || row.create ? 'pk-item pk-clear' : 'pk-item');
            li.setAttribute('role', 'option');
            const on = !row.clear && !row.create && selected.has(row.id);
            li.setAttribute('aria-selected', String(on));
            li.classList.toggle('is-selected', on);
            li.classList.toggle('is-active', i === p.active);
            li.innerHTML = '<span class="pk-check" aria-hidden="true"></span><span class="pk-label"></span><span class="pk-meta"></span>';
            li.querySelector('.pk-label').textContent = row.label;
            li.querySelector('.pk-meta').textContent = row.meta;
            li.addEventListener('mousedown', (e) => e.preventDefault());
            li.addEventListener('click', () => { p.active = i; toggle(p, row); });
            li.addEventListener('mousemove', () => { if (p.active !== i) { p.active = i; markActive(p); } });
            list.appendChild(li);
        });

        if (s.error) {
            const li = el('li', 'pk-status is-error', `载入失败：${s.error.message}　`);
            const retry = el('button', 'link', '重试');
            retry.type = 'button';
            retry.addEventListener('mousedown', (e) => e.preventDefault());
            retry.addEventListener('click', () => {
                const pending = p.search.more();
                renderPicker(p);
                pending.then(() => { if (picker === p) renderPicker(p); });
            });
            li.appendChild(retry);
            list.appendChild(li);
        } else if (s.loading) {
            list.appendChild(el('li', 'pk-status is-loading', s.items.length ? '正在载入更多…' : '正在查找…'));
        } else if (!p.rows.length) {
            list.appendChild(el('li', 'pk-empty', s.keyword ? `没有匹配“${s.keyword}”的${p.cfg.label}` : `还没有${p.cfg.label}`));
        } else if (!s.done) {
            const li = el('li', 'pk-status');
            const more = el('button', 'link', '载入更多');
            more.type = 'button';
            more.addEventListener('mousedown', (e) => e.preventDefault());
            more.addEventListener('click', () => loadMoreCandidates(p));
            li.appendChild(more);
            list.appendChild(li);
        }
        list.scrollTop = scroll;
        // 候选不满一屏、还没到底时继续往下取，保证能滚动
        if (!s.loading && !s.done && !s.error && list.scrollHeight <= list.clientHeight + 4) loadMoreCandidates(p);
    }

    function optionNodes(p) {
        return [...p.list.querySelectorAll('.pk-item')];
    }

    function markActive(p) {
        optionNodes(p).forEach((li, i) => li.classList.toggle('is-active', i === p.active));
        const li = optionNodes(p)[p.active];
        if (li) li.scrollIntoView({ block: 'nearest' });
    }

    async function createAndSelect(p, row) {
        if (p.creating) return;
        p.creating = true;
        renderPicker(p);
        try {
            const item = await A.createFacet(p.kind, row.name);
            learn(p.kind, item);
            if (picker !== p) return;
            p.creating = false;
            p.onToggle(item.id);
            if (p.single) { closePicker(true); return; }
            p.input.value = '';
            runFacetSearch(p, '');
            p.input.focus();
        } catch (error) {
            p.creating = false;
            gallery('toast', `没有新建：${error.message}`);
            if (picker === p) renderPicker(p);
        }
    }

    function toggle(p, row) {
        if (row.create) {
            createAndSelect(p, row);
            return;
        }
        if (row.clear) {
            p.onClear();
            closePicker(true);
            return;
        }
        p.onToggle(row.id);
        if (p.single) closePicker(true);
        else renderPicker(p);
    }

    function wirePicker(p) {
        p.input.addEventListener('compositionstart', () => { p.composing = true; clearTimeout(p.timer); });
        p.input.addEventListener('compositionend', () => {
            p.composing = false;
            clearTimeout(p.timer);
            p.timer = setTimeout(() => runFacetSearch(p, p.input.value), 200);
        });
        p.input.addEventListener('input', (e) => {
            if (p.composing || e.isComposing) return;
            clearTimeout(p.timer);
            p.timer = setTimeout(() => runFacetSearch(p, p.input.value), 200);
        });
        p.input.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (p.composing || e.isComposing || e.keyCode === 229) return;
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                p.active = Math.min(p.rows.length - 1, p.active + 1);
                markActive(p);
                if (p.active >= p.rows.length - 3) loadMoreCandidates(p);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                p.active = Math.max(0, p.active - 1);
                markActive(p);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                if (p.rows[p.active]) toggle(p, p.rows[p.active]);
            } else if (e.key === 'Escape') {
                e.preventDefault();
                if (p.input.value) { p.input.value = ''; runFacetSearch(p, ''); } else closePicker(true);
            } else if (e.key === 'Tab') {
                closePicker();
            }
        });
        // 点弹层里的空白、提示或分组标题时焦点留在输入框：方向键、空格、Esc 始终由弹层处理，不落到作品墙
        p.root.addEventListener('mousedown', (e) => { if (e.target !== p.input) e.preventDefault(); });
        p.list.addEventListener('scroll', () => {
            if (p.list.scrollTop + p.list.clientHeight >= p.list.scrollHeight - 48) loadMoreCandidates(p);
        }, { passive: true });
    }

    Object.keys(KINDS).forEach((kind) => {
        $(KINDS[kind].button).addEventListener('click', () => openPicker(kind));
    });
    const reposition = () => { [picker, sortMenu].forEach((open) => { if (open) position(open); }); };
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, { passive: true });

    /* ---------------- 跟随查询 ---------------- */

    A.subscribe((event) => {
        if (event.type === 'reset') {
            syncUrl();
            // 条件从别处改变（去掉筛选条、清除全部）时让搜索框跟上；正在输入时不打断
            if (document.activeElement !== input) {
                input.value = A.query().q;
                syncSearchBox();
            }
            renderSummary();
        } else if (event.type === 'append') {
            learnFromResponse();
            renderSummary();
            if (picker) renderPicker(picker);
        } else if (event.type === 'error') {
            renderSummary();
        } else if (event.type === 'updated' || event.type === 'refresh' || event.type === 'removed' || event.type === 'removedBatch') {
            refreshUntaggedCount();
        } else if (event.type === 'blocked') {
            // 数据层拒绝了换查询（有未保存的编辑或正在保存）：条件不变，搜索框回到当前条件
            restoreSearchBox();
            gallery('toast', '有未保存的编辑，先保存或取消后再搜索、筛选');
        }
    });

    input.value = A.query().q;
    syncSearchBox();
    renderSummary();
    refreshUntaggedCount();

    window.CFilters = {
        only, clearAll, showNewest, renderSummary, closePicker, openPicker, learn, nameOf, cancelPendingSearch,
        known: (kind, id) => names[kind].get(id) || null,
        isPickerOpen: () => !!picker
    };
})();
