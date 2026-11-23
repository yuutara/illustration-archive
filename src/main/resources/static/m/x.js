/* 手机端 X 收藏整理：复用待整理/最近跳过/撤销/归档并跳过其余逻辑，全部图片走本机同源代取。 */
(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const M = window.XInboxModel;
    const PAGE_SIZE = 24;
    const SAVE_HINT_KEY = 'ia.mobile.x.saveHintDismissed';

    const state = {
        view: 'pending',
        page: 0,
        totalPages: 0,
        totalItems: 0,
        items: [],
        selected: new Set(),
        problems: new Map(),
        busy: false,
        disabled: false,
        preview: null, // { item, media, anchorIndex }
        undo: null,
        undoTimer: 0,
        requestId: 0
    };

    const isSkippedView = () => state.view === 'skipped';
    const sorted = (item) => [...(item.media || [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const postUrl = (item) => `https://x.com/${encodeURIComponent(item.authorUsername)}/status/${encodeURIComponent(item.xPostId)}`;

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    /*
     * 进出场：用 Web Animations（el.animate）驱动，不依赖 @starting-style / allow-discrete，安卓微信的旧内核也能动。
     * 显示立刻生效、动画只是过程；隐藏等退场播完才真正 hidden，期间不接点击。
     * 不支持 animate 或系统要求减少动效时，直接切换（减少动效时只保留 120ms 淡入淡出）。不用 setTimeout，收尾只靠 onfinish。
     */
    const EASE_DRAWER = 'cubic-bezier(.32, .72, 0, 1)'; // 起步干脆、收尾很软：抽屉、操作条、提示条
    const EASE_EXIT = 'cubic-bezier(.4, 0, 1, 1)';
    const EASE_POP = 'cubic-bezier(.34, 1.56, .64, 1)';
    const canAnimate = (node) => !!node && typeof node.animate === 'function';
    const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const FADE_IN = [{ opacity: 0 }, { opacity: 1 }];
    const FADE_OUT = [{ opacity: 1 }, { opacity: 0 }];
    const leaving = new Map();

    // parts: [[元素, 关键帧], ...]；host 是真正切换 hidden 的那个元素
    function enter(host, parts, duration) {
        const exit = leaving.get(host);
        if (exit) {
            leaving.delete(host);
            exit.forEach((a) => a.cancel());
            host.style.pointerEvents = '';
        }
        const wasHidden = host.hidden;
        host.hidden = false;
        if (!wasHidden && !exit) return;
        if (!canAnimate(host)) return;
        const reduced = reduceMotion();
        parts.forEach(([node, frames]) => {
            if (!canAnimate(node)) return;
            if (reduced) node.animate(FADE_IN, { duration: 120, easing: 'ease-out' });
            else node.animate(frames, { duration, easing: EASE_DRAWER });
        });
    }

    function leave(host, parts, duration, done) {
        if (host.hidden || leaving.has(host)) return;
        if (!canAnimate(host)) {
            host.hidden = true;
            if (done) done();
            return;
        }
        const reduced = reduceMotion();
        const anims = parts.filter(([node]) => canAnimate(node)).map(([node, frames]) => (reduced
            ? node.animate(FADE_OUT, { duration: 120, easing: 'ease-out', fill: 'forwards' })
            : node.animate(frames, { duration, easing: EASE_EXIT, fill: 'forwards' })));
        leaving.set(host, anims);
        host.style.pointerEvents = 'none';
        anims[anims.length - 1].onfinish = () => {
            if (leaving.get(host) !== anims) return;
            leaving.delete(host);
            host.hidden = true;
            host.style.pointerEvents = '';
            anims.forEach((a) => a.cancel());
            if (done) done();
        };
    }

    const setShown = (host, show, enterParts, leaveParts, enterMs, leaveMs) => (show
        ? enter(host, enterParts, enterMs)
        : leave(host, leaveParts, leaveMs));

    // 数字换了：新数字从下方 6px 滑上来（和桌面批量条的计数一样）
    function tick(node) {
        if (!canAnimate(node) || reduceMotion()) return;
        node.animate([{ transform: 'translateY(6px)', opacity: 0.35 }, { transform: 'none', opacity: 1 }], { duration: 280, easing: EASE_DRAWER });
    }

    function mediaProxyUrl(itemId, mediaKey, size, retry) {
        let url = `/api/x-import/inbox/${encodeURIComponent(itemId)}/media/${encodeURIComponent(mediaKey)}/content`;
        const params = [];
        if (size) params.push('size=' + encodeURIComponent(size));
        if (retry) params.push('retry=' + encodeURIComponent(retry));
        return params.length ? url + '?' + params.join('&') : url;
    }

    function releaseVideos(root) {
        if (!root || typeof root.querySelectorAll !== 'function') return;
        root.querySelectorAll('video').forEach((video) => {
            video.pause();
            video.removeAttribute('src');
            if (typeof video.load === 'function') video.load();
        });
    }

    function toPairing() {
        location.replace('/m/pair.html?e=3');
    }

    async function readForbidden(response) {
        const body = await response.json().catch(() => ({}));
        if (body && body.code === 'MOBILE_X_DISABLED') {
            showDisabledState();
            return 'MOBILE_X_DISABLED';
        }
        toPairing();
        return 'MOBILE_FORBIDDEN';
    }

    function showDisabledState() {
        state.disabled = true;
        state.busy = false;
        closePreview();
        clearStage();
        releaseVideos($('mx-grid'));
        $('mx-grid').replaceChildren();
        state.items = [];
        state.selected.clear();
        $('mx-loading').hidden = true;
        $('mx-empty').hidden = true;
        $('mx-status').hidden = true;
        $('mx-pager').hidden = true;
        $('mx-toolbar').hidden = true;
        $('mx-bar').hidden = true;
        $('mx-count').textContent = '';
        $('mx-disabled').hidden = false;
    }

    function clearDisabledState() {
        state.disabled = false;
        $('mx-disabled').hidden = true;
        $('mx-toolbar').hidden = false;
    }

    // 提示条：从下方升起；已经在显示时换文字，只让新内容轻轻浮上来，不重新弹一次
    const TOAST_IN = [{ opacity: 0, transform: 'translateY(14px) scale(.96)' }, { opacity: 1, transform: 'none' }];
    const TOAST_OUT = [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(8px) scale(.98)' }];
    const hideToast = () => leave($('mx-toast'), [[$('mx-toast'), TOAST_OUT]], 160);

    function toast(text, undo) {
        clearTimeout(state.undoTimer);
        state.undo = undo || null;
        const bar = $('mx-toast');
        if (!text) {
            hideToast();
            return;
        }
        const replacing = !bar.hidden && !leaving.has(bar);
        bar.replaceChildren();
        bar.appendChild(el('span', null, text));
        bar.classList.toggle('has-timer', !!undo);
        if (undo) {
            const btn = el('button', null, undo.label || '撤销');
            btn.type = 'button';
            btn.addEventListener('click', () => undoSkip());
            bar.appendChild(btn);
            bar.appendChild(el('span', 'mx-toast-timer'));
        }
        if (replacing) {
            if (canAnimate(bar) && !reduceMotion()) bar.animate([{ opacity: 0.4, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE_DRAWER });
        } else {
            enter(bar, [[bar, TOAST_IN]], 300);
        }
        state.undoTimer = setTimeout(() => {
            state.undo = null;
            hideToast();
        }, undo ? 10000 : 3400);
    }

    // 确认框：遮罩淡入，竖屏时整块从屏幕底部升起（宽屏是居中卡片，轻轻放大到位）；退场比进场快
    const isPhoneWidth = () => !(window.matchMedia && window.matchMedia('(min-width: 720px)').matches);
    const sheetOf = () => $('mx-confirm').querySelector('.mx-sheet');
    const SHEET_UP = [{ transform: 'translateY(100%)' }, { transform: 'none' }];
    const SHEET_DOWN = [{ transform: 'none' }, { transform: 'translateY(100%)' }];
    const SHEET_GROW = [{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }];
    const SHEET_SHRINK = [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.98)' }];

    let confirmResolver = null;
    function confirmSheet(title, text, okLabel) {
        if (confirmResolver) confirmResolver(false);
        $('mx-confirm-title').textContent = title;
        $('mx-confirm-text').textContent = text;
        $('mx-confirm-ok').textContent = okLabel || '确认';
        const phone = isPhoneWidth();
        enter($('mx-confirm'), [[$('mx-confirm'), FADE_IN], [sheetOf(), phone ? SHEET_UP : SHEET_GROW]], phone ? 300 : 220);
        return new Promise((resolve) => { confirmResolver = resolve; });
    }

    // 先给出答案再退场：确认后的请求不等动画
    function closeConfirm(accepted) {
        const resolve = confirmResolver;
        confirmResolver = null;
        if (resolve) resolve(accepted);
        leave($('mx-confirm'), [[$('mx-confirm'), FADE_OUT], [sheetOf(), isPhoneWidth() ? SHEET_DOWN : SHEET_SHRINK]], 180);
    }

    function renderMediaError(container, item, media, size, controls) {
        const box = el('div', controls ? 'mx-img-fail mx-img-fail-box' : 'mx-img-fail');
        box.appendChild(el('span', null, '图片暂时拉不到'));
        const retry = el('button', 'm-btn mx-retry-mini', '重试');
        retry.type = 'button';
        retry.addEventListener('click', (event) => {
            event.stopPropagation();
            const nextRetry = String(Date.now());
            container.replaceChildren(buildMediaNode(item, media, { size, controls, retry: nextRetry, host: container }));
        });
        box.appendChild(retry);
        container.replaceChildren(box);
    }

    function buildMediaNode(item, media, { size, controls, retry = '' } = {}) {
        if (media.mediaType === 'animated_gif') {
            const video = document.createElement('video');
            video.src = mediaProxyUrl(item.id, media.mediaKey, '', retry);
            video.autoplay = true;
            video.loop = true;
            video.muted = true;
            video.playsInline = true;
            video.preload = controls ? 'auto' : 'metadata';
            if (controls) video.controls = true;
            video.addEventListener('error', () => {
                const parent = video.parentElement;
                if (parent) renderMediaError(parent, item, media, '', controls);
            });
            return video;
        }
        const img = document.createElement('img');
        img.alt = '';
        if (!controls) {
            img.loading = 'lazy';
            img.decoding = 'async';
        }
        img.src = mediaProxyUrl(item.id, media.mediaKey, size, retry);
        img.addEventListener('load', () => img.classList.add('is-loaded'));
        if (img.complete) img.classList.add('is-loaded');
        img.addEventListener('error', () => {
            const parent = img.parentElement;
            if (parent) renderMediaError(parent, item, media, size, controls);
        });
        return img;
    }

    function renderGrid() {
        const grid = $('mx-grid');
        releaseVideos(grid);
        grid.replaceChildren();
        const fragment = document.createDocumentFragment();
        state.items.forEach((item) => {
            const card = el('article', 'mx-card' + (state.selected.has(item.id) ? ' is-selected' : ''));
            card.dataset.id = String(item.id);

            const check = el('button', 'mx-check');
            check.type = 'button';
            check.setAttribute('aria-pressed', String(state.selected.has(item.id)));
            check.setAttribute('aria-label', '选择 @' + item.authorUsername);
            check.appendChild(el('span', null, state.selected.has(item.id) ? '✓' : ''));
            check.addEventListener('click', (event) => {
                event.stopPropagation();
                toggleSelect(item.id);
            });
            card.appendChild(check);

            const openBtn = el('button', 'mx-card-media-btn');
            openBtn.type = 'button';
            openBtn.setAttribute('aria-label', '预览 @' + item.authorUsername + ' 的收藏');
            const mediaBox = el('span', 'm-card-media');
            const list = sorted(item);
            if (list[0]) {
                mediaBox.appendChild(buildMediaNode(item, list[0], { size: 'small', controls: false }));
            } else {
                mediaBox.appendChild(el('span', 'm-video-placeholder', '没有图片'));
            }
            if (list.length > 1) {
                mediaBox.appendChild(el('span', 'm-badge mx-card-badge-left', list.length + ' 张'));
            } else if (list[0] && list[0].mediaType === 'animated_gif') {
                mediaBox.appendChild(el('span', 'm-badge mx-card-badge-left', 'GIF'));
            }
            openBtn.appendChild(mediaBox);

            const meta = el('span', 'm-card-meta');
            meta.appendChild(el('span', 'm-card-title', item.authorDisplayName || item.authorUsername));
            meta.appendChild(el('span', 'm-card-author', '@' + item.authorUsername));
            const problem = state.problems.get(item.id);
            if (problem) meta.appendChild(el('span', 'mx-problem', problem));
            openBtn.appendChild(meta);
            openBtn.addEventListener('click', () => openPreview(item));
            card.appendChild(openBtn);
            fragment.appendChild(card);
        });
        grid.appendChild(fragment);
    }

    function toggleSelect(id) {
        if (state.busy) return;
        if (state.selected.has(id)) state.selected.delete(id);
        else state.selected.add(id);
        syncSelection();
        popChecks([id]);
    }

    // 勾选圆点：选中时从小弹到位、多弹一点；取消时只轻轻回弹。全选时按顺序依次点亮（每张差 18ms，最多 0.3 秒）
    function popChecks(ids) {
        if (reduceMotion()) return;
        const wanted = new Set(ids);
        let order = 0;
        [...$('mx-grid').children].forEach((card) => {
            const id = Number(card.dataset.id);
            if (!wanted.has(id)) return;
            const dot = card.querySelector('.mx-check');
            const span = dot && dot.firstChild;
            if (!canAnimate(span)) return;
            const on = state.selected.has(id);
            span.animate([{ transform: on ? 'scale(.6)' : 'scale(.86)' }, { transform: 'none' }],
                { duration: on ? 420 : 260, delay: Math.min(order++ * 18, 300), easing: on ? EASE_POP : EASE_DRAWER, fill: 'backwards' });
        });
    }

    function syncSelection() {
        const grid = $('mx-grid');
        [...grid.children].forEach((card) => {
            const id = Number(card.dataset.id);
            const selected = state.selected.has(id);
            card.classList.toggle('is-selected', selected);
            const btn = card.querySelector('.mx-check');
            if (btn) {
                btn.setAttribute('aria-pressed', String(selected));
                if (btn.firstChild) btn.firstChild.textContent = selected ? '✓' : '';
            }
        });

        const count = state.selected.size;
        const bar = $('mx-bar');
        const showBar = !(state.disabled || (count === 0 && !state.busy));
        const barWasUp = !bar.hidden && !leaving.has(bar);
        setShown(bar, showBar,
            [[bar, [{ opacity: 0, transform: 'translateY(calc(100% + 16px))' }, { opacity: 1, transform: 'none' }]]],
            [[bar, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(calc(100% + 16px))' }]]],
            320, 200);
        if (!state.busy) {
            const label = '已选 ' + count + ' 件';
            if (barWasUp && showBar && $('mx-selected').textContent !== label) tick($('mx-selected'));
            $('mx-selected').textContent = label;
        }

        const skipped = isSkippedView();
        $('mx-skip').hidden = skipped;
        $('mx-archive').hidden = skipped;
        $('mx-restore').hidden = !skipped;

        const onPageIds = state.items.map((item) => item.id);
        const onPageSelected = onPageIds.filter((id) => state.selected.has(id)).length;
        const unselectedRest = state.items.length - onPageSelected;
        const restBtn = $('mx-archive-rest');
        restBtn.hidden = skipped || count === 0 || onPageSelected === 0 || unselectedRest <= 0;
        if (!restBtn.hidden) {
            restBtn.textContent = `归档并跳过其余 ${unselectedRest}`;
        }

        const selectAll = $('mx-select-page');
        selectAll.hidden = state.disabled || state.items.length === 0;
        const allPicked = state.items.length > 0 && state.items.every((item) => state.selected.has(item.id));
        selectAll.textContent = allPicked ? '取消全选' : '全选本页';

        [$('mx-clear'), $('mx-skip'), $('mx-archive'), $('mx-archive-rest'), $('mx-restore'),
            $('mx-side-archive'), $('mx-side-skip'), $('mx-side-restore'),
            $('mx-view-pending'), $('mx-view-skipped'), $('mx-select-page'), $('mx-refresh')]
            .forEach((btn) => { if (btn) btn.disabled = state.busy; });
    }

    function renderViewChrome() {
        const skipped = isSkippedView();
        $('mx-view-pending').setAttribute('aria-pressed', String(!skipped));
        $('mx-view-skipped').setAttribute('aria-pressed', String(skipped));
        $('mx-count').textContent = state.totalItems > 0
            ? (skipped ? `最近跳过 ${state.totalItems} 件` : `待整理 ${state.totalItems} 件`)
            : '';
        $('mx-pager').hidden = state.disabled || state.totalPages <= 1;
        $('mx-page').textContent = `${state.page + 1} / ${Math.max(1, state.totalPages)}`;
        $('mx-prev').disabled = state.busy || state.page <= 0;
        $('mx-next').disabled = state.busy || state.page + 1 >= state.totalPages;
    }

    async function load() {
        const id = ++state.requestId;
        $('mx-loading').hidden = state.items.length > 0;
        $('mx-empty').hidden = true;
        $('mx-status').hidden = true;
        const endpoint = isSkippedView() ? '/api/x-import/inbox/skipped' : '/api/x-import/inbox';
        try {
            const response = await fetch(`${endpoint}?page=${state.page}&size=${PAGE_SIZE}`, {
                headers: { Accept: 'application/json' },
                cache: 'no-store'
            });
            if (id !== state.requestId) return false;
            if (response.status === 403) {
                await readForbidden(response);
                return false;
            }
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const data = await response.json();
            clearDisabledState();
            state.items = Array.isArray(data.items) ? data.items : [];
            state.totalItems = data.totalItems || 0;
            state.totalPages = data.totalPages || 0;
            if (state.page > 0 && state.items.length === 0 && state.totalPages > 0) {
                state.page = Math.max(0, state.totalPages - 1);
                return load();
            }
            const visibleIds = new Set(state.items.map((item) => item.id));
            [...state.selected].forEach((sid) => { if (!visibleIds.has(sid)) state.selected.delete(sid); });
            $('mx-loading').hidden = true;
            renderGrid();
            if (state.items.length === 0) {
                $('mx-empty').hidden = false;
                $('mx-empty-title').textContent = isSkippedView() ? '最近没有跳过的收藏' : '待整理是空的';
                $('mx-empty-text').textContent = isSkippedView()
                    ? '整理时跳过的收藏会留在这里，可以随时放回待整理。'
                    : '电脑上同步的 X 收藏会出现在这里。';
            }
            renderViewChrome();
            syncSelection();
            renderPreviewMetaOnly();
            return true;
        } catch (error) {
            if (id !== state.requestId) return false;
            $('mx-loading').hidden = true;
            $('mx-grid').replaceChildren();
            $('mx-status').hidden = false;
            $('mx-status-text').textContent = '读取失败：' + error.message + '。请确认电脑端开启了服务和手机访问。';
            renderViewChrome();
            syncSelection();
            return false;
        }
    }

    async function postArchive(id) {
        const response = await fetch('/api/x-import/inbox/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ itemIds: [id] })
        });
        if (response.status === 403) {
            const code = await readForbidden(response);
            const err = new Error(code);
            err.forbidden = code;
            throw err;
        }
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
    }

    async function archiveEach(ids) {
        const outcome = { archived: [], problems: new Map(), unconfirmed: null, notSent: [], disabled: false };
        for (let i = 0; i < ids.length; i++) {
            const id = ids[i];
            $('mx-selected').textContent = `正在归档 ${i + 1} / ${ids.length}`;
            let summary;
            try {
                summary = await postArchive(id);
            } catch (error) {
                if (error && error.forbidden === 'MOBILE_X_DISABLED') {
                    outcome.disabled = true;
                    break;
                }
                outcome.unconfirmed = id;
                outcome.notSent = ids.slice(i + 1);
                break;
            }
            const result = summary.items && summary.items[0];
            if (result && result.status === 'SUCCESS') outcome.archived.push(id);
            else outcome.problems.set(id, M.archiveProblem(result || {}));
        }
        outcome.problems.forEach((text, id) => state.problems.set(id, text));
        outcome.archived.forEach((id) => { state.problems.delete(id); state.selected.delete(id); });
        return outcome;
    }

    async function patchItems(url, ids, extra = {}) {
        const response = await fetch(url, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ itemIds: ids, ...extra })
        });
        if (response.status === 403) {
            const code = await readForbidden(response);
            const err = new Error(code);
            err.forbidden = code;
            throw err;
        }
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
    }

    const postSkip = (ids) => patchItems('/api/x-import/inbox/skip', ids);
    const forget = (ids) => ids.forEach((id) => { state.selected.delete(id); state.problems.delete(id); });
    const undoFor = (result, label) => (result.skippedIds && result.skippedIds.length && result.skipToken
        ? { ids: result.skippedIds, skipToken: result.skipToken, label } : null);

    function settle() {
        state.busy = false;
        syncSelection();
        renderViewChrome();
    }

    async function archive(ids) {
        if (state.busy || state.disabled || !ids.length || isSkippedView()) return null;
        state.busy = true;
        syncSelection();
        const outcome = await archiveEach(ids);
        if (outcome.disabled || state.disabled) return outcome;
        await load();
        settle();
        toast(M.archiveSummary(outcome));
        return outcome;
    }

    async function archiveRest() {
        if (state.busy || state.disabled || isSkippedView()) return;
        const keep = state.items.filter((item) => state.selected.has(item.id)).map((item) => item.id);
        const rest = state.items.filter((item) => !state.selected.has(item.id)).map((item) => item.id);
        if (!keep.length || !rest.length) return;
        const ask = M.archiveRestConfirm(keep.length, rest.length);
        if (!(await confirmSheet(ask.title, ask.text, ask.ok)) || state.busy || state.disabled) return;
        state.busy = true;
        syncSelection();
        let skipped;
        try {
            skipped = await postSkip(rest);
            forget(rest);
        } catch (error) {
            if (error && error.forbidden === 'MOBILE_X_DISABLED') return;
            await load();
            settle();
            toast('没有确认跳过结果，这次没有归档。请看刷新后的列表');
            return;
        }
        await load();
        const outcome = await archiveEach(keep);
        if (outcome.disabled || state.disabled) return;
        await load();
        settle();
        toast(`${M.archiveSummary(outcome)}，跳过 ${skipped.skippedCount} 件`, undoFor(skipped, '撤销跳过'));
    }

    async function skip(ids) {
        if (state.busy || state.disabled || !ids.length || isSkippedView()) return false;
        state.busy = true;
        syncSelection();
        let done = false;
        try {
            const result = await postSkip(ids);
            forget(ids);
            toast(`已跳过 ${result.skippedCount} 件`, undoFor(result, '撤销'));
            done = true;
        } catch (error) {
            if (error && error.forbidden === 'MOBILE_X_DISABLED') return false;
            toast('没有确认跳过结果，请看刷新后的列表');
        }
        await load();
        settle();
        return done;
    }

    async function undoSkip() {
        const undo = state.undo;
        if (!undo) return;
        state.undo = null;
        hideToast();
        try {
            const result = await patchItems('/api/x-import/inbox/unskip', undo.ids, { skipToken: undo.skipToken });
            toast(`已撤销，${result.restoredCount} 件放回待整理`);
        } catch (error) {
            if (error && error.forbidden === 'MOBILE_X_DISABLED') return;
            toast('没有确认撤销结果，请看刷新后的列表');
        }
        await load();
    }

    async function restore(ids) {
        if (state.busy || state.disabled || !ids.length || !isSkippedView()) return false;
        state.busy = true;
        syncSelection();
        let done = false;
        try {
            const result = await patchItems('/api/x-import/inbox/unskip', ids);
            forget(ids);
            toast(`已放回 ${result.restoredCount} 件，排在待整理原来的位置`);
            done = true;
        } catch (error) {
            if (error && error.forbidden === 'MOBILE_X_DISABLED') return false;
            toast('没有确认放回结果，请看刷新后的列表');
        }
        await load();
        settle();
        return done;
    }

    /* ---------------- 大图看图器（长按保存 / 跳过 / 归档） ---------------- */

    function clearStage() {
        const stage = $('mx-stage');
        releaseVideos(stage);
        stage.replaceChildren();
    }

    function maybeShowSaveHint(media) {
        const hint = $('mx-save-hint');
        if (!media || media.mediaType !== 'photo') {
            hint.hidden = true;
            return;
        }
        let dismissed = false;
        try {
            dismissed = !!(window.localStorage && window.localStorage.getItem(SAVE_HINT_KEY));
        } catch (ignored) {
            dismissed = false;
        }
        hint.hidden = dismissed;
    }

    function renderPreviewMetaOnly() {
        if (!state.preview) return;
        const preview = state.preview;
        const idx = state.items.findIndex((candidate) => candidate.id === preview.item.id);
        if (idx >= 0) preview.anchorIndex = idx;
        const media = sorted(preview.item);
        const pos = idx >= 0 ? `${idx + 1} / ${state.items.length}` : '已不在本页';
        const multi = media.length > 1 ? ` · ${preview.media + 1}/${media.length} 张` : '';
        $('mx-side-meta').textContent = pos + multi;
        const problem = state.problems.get(preview.item.id);
        $('mx-side-problem').hidden = !problem;
        $('mx-side-problem').textContent = problem || '';
        $('mx-side-archive').textContent = problem ? '重试归档' : '归档';
    }

    function renderPreview() {
        const preview = state.preview;
        if (!preview) return;
        const item = preview.item;
        const media = sorted(item);
        preview.media = Math.min(preview.media, Math.max(0, media.length - 1));
        clearStage();
        const current = media[preview.media];
        if (current) {
            const figure = el('figure', 'mx-figure');
            figure.appendChild(buildMediaNode(item, current, { size: '4096x4096', controls: true }));
            $('mx-stage').appendChild(figure);
        }
        maybeShowSaveHint(current);
        $('mx-media-switcher').hidden = media.length <= 1;
        $('mx-media-count').textContent = `${preview.media + 1} / ${Math.max(1, media.length)}`;
        $('mx-media-prev').disabled = preview.media <= 0;
        $('mx-media-next').disabled = preview.media + 1 >= media.length;

        $('mx-side-author').textContent = item.authorDisplayName || item.authorUsername;
        $('mx-side-handle').textContent = '@' + item.authorUsername;
        $('mx-side-text').textContent = item.postText || '';
        $('mx-side-open').href = postUrl(item);

        const skipped = isSkippedView();
        $('mx-side-archive').hidden = skipped;
        $('mx-side-skip').hidden = skipped;
        $('mx-side-restore').hidden = !skipped;
        renderPreviewMetaOnly();
    }

    // 预览窗：整页从下方 24px 处浮上来；关闭时沉下去淡出，退场途中还看得到这一件，播完再清空舞台。
    // 动画只作用在外层容器上、播完不留 transform，里面的大图仍是裸 <img>，长按保存不受影响
    const PREVIEW_IN = [{ opacity: 0, transform: 'translateY(24px)' }, { opacity: 1, transform: 'none' }];
    const PREVIEW_OUT = [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(24px)' }];

    function openPreview(item) {
        const idx = state.items.findIndex((candidate) => candidate.id === item.id);
        state.preview = { item, media: 0, anchorIndex: Math.max(0, idx) };
        renderPreview();
        enter($('mx-preview'), [[$('mx-preview'), PREVIEW_IN]], 300);
        if (typeof $('mx-preview').focus === 'function') $('mx-preview').focus();
    }

    function closePreview() {
        if (!state.preview) return;
        state.preview = null;
        $('mx-stage').querySelectorAll('video').forEach((video) => video.pause());
        leave($('mx-preview'), [[$('mx-preview'), PREVIEW_OUT]], 200, () => { if (!state.preview) clearStage(); });
    }

    function movePreviewItem(delta) {
        if (!state.preview) return;
        if (!state.items.length) {
            closePreview();
            return;
        }
        const curIdx = state.items.findIndex((candidate) => candidate.id === state.preview.item.id);
        let nextIdx;
        if (curIdx >= 0) {
            nextIdx = Math.min(Math.max(0, curIdx + delta), state.items.length - 1);
        } else {
            const anchor = state.preview.anchorIndex;
            nextIdx = delta >= 0
                ? Math.min(anchor, state.items.length - 1)
                : Math.max(0, anchor - 1);
        }
        state.preview = { item: state.items[nextIdx], media: 0, anchorIndex: nextIdx };
        renderPreview();
    }

    function advanceAfterRemoval(removedId, previousAnchor) {
        if (!state.preview || state.preview.item.id !== removedId) return;
        if (!state.items.length) {
            closePreview();
            return;
        }
        const stillHere = state.items.find((candidate) => candidate.id === removedId);
        if (stillHere) {
            state.preview.item = stillHere;
            renderPreview();
            return;
        }
        const nextIdx = Math.min(previousAnchor, state.items.length - 1);
        state.preview = { item: state.items[nextIdx], media: 0, anchorIndex: nextIdx };
        renderPreview();
    }

    async function previewArchive() {
        if (!state.preview || state.busy) return;
        const target = state.preview.item;
        const anchor = state.preview.anchorIndex;
        const outcome = await archive([target.id]);
        if (!outcome || state.disabled) return;
        if (outcome.problems.has(target.id) || outcome.unconfirmed === target.id) {
            renderPreview();
            return;
        }
        advanceAfterRemoval(target.id, anchor);
    }

    async function previewSkip() {
        if (!state.preview || state.busy) return;
        const target = state.preview.item;
        const anchor = state.preview.anchorIndex;
        const done = await skip([target.id]);
        if (done) advanceAfterRemoval(target.id, anchor);
    }

    async function previewRestore() {
        if (!state.preview || state.busy) return;
        const target = state.preview.item;
        const anchor = state.preview.anchorIndex;
        const done = await restore([target.id]);
        if (done) advanceAfterRemoval(target.id, anchor);
    }

    function switchView(nextView) {
        if (state.busy || state.view === nextView) return;
        state.view = nextView;
        state.page = 0;
        state.selected.clear();
        closePreview();
        load();
    }

    $('mx-view-pending').addEventListener('click', () => switchView('pending'));
    $('mx-view-skipped').addEventListener('click', () => switchView('skipped'));
    $('mx-refresh').addEventListener('click', () => { if (!state.busy) load(); });
    $('mx-recheck').addEventListener('click', () => load());
    $('mx-retry').addEventListener('click', () => load());
    $('mx-select-page').addEventListener('click', () => {
        if (state.busy || !state.items.length) return;
        const allPicked = state.items.every((item) => state.selected.has(item.id));
        if (allPicked) state.items.forEach((item) => state.selected.delete(item.id));
        else state.items.forEach((item) => state.selected.add(item.id));
        syncSelection();
        popChecks(state.items.map((item) => item.id));
    });
    $('mx-prev').addEventListener('click', () => {
        if (state.busy || state.page <= 0) return;
        state.page -= 1;
        state.selected.clear();
        load();
    });
    $('mx-next').addEventListener('click', () => {
        if (state.busy || state.page + 1 >= state.totalPages) return;
        state.page += 1;
        state.selected.clear();
        load();
    });

    $('mx-clear').addEventListener('click', () => { state.selected.clear(); syncSelection(); });
    $('mx-skip').addEventListener('click', () => skip([...state.selected]));
    $('mx-archive').addEventListener('click', () => archive([...state.selected]));
    $('mx-archive-rest').addEventListener('click', () => archiveRest());
    $('mx-restore').addEventListener('click', () => restore([...state.selected]));

    $('mx-side-close').addEventListener('click', () => closePreview());
    $('mx-side-prev').addEventListener('click', () => movePreviewItem(-1));
    $('mx-side-next').addEventListener('click', () => movePreviewItem(1));
    $('mx-media-prev').addEventListener('click', () => {
        if (!state.preview || state.preview.media <= 0) return;
        state.preview.media -= 1;
        renderPreview();
    });
    $('mx-media-next').addEventListener('click', () => {
        if (!state.preview) return;
        const media = sorted(state.preview.item);
        if (state.preview.media + 1 >= media.length) return;
        state.preview.media += 1;
        renderPreview();
    });
    $('mx-side-archive').addEventListener('click', () => previewArchive());
    $('mx-side-skip').addEventListener('click', () => previewSkip());
    $('mx-side-restore').addEventListener('click', () => previewRestore());

    $('mx-save-hint-close').addEventListener('click', () => {
        $('mx-save-hint').hidden = true;
        try {
            if (window.localStorage) window.localStorage.setItem(SAVE_HINT_KEY, '1');
        } catch (ignored) {
            // Ignore restricted storage mode.
        }
    });

    $('mx-confirm-cancel').addEventListener('click', () => closeConfirm(false));
    $('mx-confirm-ok').addEventListener('click', () => closeConfirm(true));
    // 点抽屉上方的遮罩 = 取消（点在抽屉里不算）
    $('mx-confirm').addEventListener('click', (event) => {
        if (event && event.target === $('mx-confirm') && confirmResolver) closeConfirm(false);
    });

    if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('pagehide', () => {
            clearStage();
            releaseVideos($('mx-grid'));
        });
    }

    load();
})();
