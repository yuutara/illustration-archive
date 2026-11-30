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

    // 已选数量、归档进度：只翻转变化的那几位（滚筒数字，和桌面批量条同一个 CMotion.roll）
    const roll = (node, text) => window.CMotion.roll(node, text);
    const CHECK_MARK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 12.4 10.2 16 17.4 8.4" pathLength="1"/></svg>';
    const now = () => Date.now();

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

    /*
     * 可划走的提示条（和桌面 CMotion.toast 同一套手感）：手指按住 1:1 向下或向右拖，反方向是越拉越费力的橡皮筋；
     * 拖动期间暂停自动消失和 10 秒撤销倒计时线；拖够 45px 或甩得够快就滑走（撤销随之失效），否则弹回、接着倒计时。
     * 减少动效时仍然跟手，只是松手不再滑走 / 弹回的过程，直接到位，也不看甩动速度
     */
    const toastClock = { deadline: 0, remaining: 0, drag: null, anim: null, swiping: false, gen: 0 };
    function stopToastAnim(bar) {
        if (toastClock.anim) {
            const anim = toastClock.anim;
            toastClock.anim = null;
            anim.onfinish = null;
            if (typeof anim.cancel === 'function') anim.cancel();
        }
        toastClock.swiping = false;
        bar.style.pointerEvents = '';
    }
    const hideToast = () => {
        const bar = $('mx-toast');
        toastClock.gen++;
        stopToastAnim(bar);
        leave(bar, [[bar, TOAST_OUT]], 160);
    };
    function expireToast() {
        state.undo = null;
        hideToast();
    }
    function armToast(ms) {
        clearTimeout(state.undoTimer);
        toastClock.remaining = ms;
        toastClock.deadline = now() + ms;
        state.undoTimer = setTimeout(expireToast, ms);
    }
    const timerLine = () => $('mx-toast').querySelector('.mx-toast-timer');
    function pauseToast() {
        clearTimeout(state.undoTimer);
        toastClock.remaining = Math.max(600, toastClock.deadline - now());
        const line = timerLine();
        if (line) line.style.animationPlayState = 'paused';
    }
    function resumeToast() {
        const line = timerLine();
        if (line) line.style.animationPlayState = '';
        armToast(toastClock.remaining);
    }
    function clearToastDrag(bar) {
        bar.style.transform = '';
        bar.style.opacity = '';
    }
    function swipeToast(bar, axis, from) {
        clearTimeout(state.undoTimer);
        state.undo = null;
        const gen = ++toastClock.gen;
        stopToastAnim(bar);
        const done = () => { bar.hidden = true; clearToastDrag(bar); };
        if (!canAnimate(bar) || reduceMotion()) { done(); return; }
        const far = axis === 'x' ? `translateX(${(bar.offsetWidth || 320) + 40}px)` : `translateY(${(bar.offsetHeight || 44) + 60}px)`;
        toastClock.swiping = true;
        bar.style.pointerEvents = 'none';
        const anim = bar.animate([from, { transform: far, opacity: 0 }], { duration: 200, easing: EASE_EXIT, fill: 'forwards' });
        toastClock.anim = anim;
        anim.onfinish = () => {
            if (toastClock.gen !== gen || toastClock.anim !== anim) return;
            toastClock.anim = null;
            toastClock.swiping = false;
            bar.style.pointerEvents = '';
            done();
            if (typeof anim.cancel === 'function') anim.cancel();
        };
    }
    function snapToast(bar, from) {
        stopToastAnim(bar);
        clearToastDrag(bar);
        if (canAnimate(bar) && !reduceMotion()) {
            const gen = toastClock.gen;
            const anim = bar.animate([from, { transform: 'none', opacity: 1 }], { duration: 450, easing: EASE_POP });
            toastClock.anim = anim;
            anim.onfinish = () => { if (toastClock.gen === gen && toastClock.anim === anim) toastClock.anim = null; };
        }
        resumeToast();
    }

    function toast(text, undo) {
        clearTimeout(state.undoTimer);
        state.undo = undo || null;
        const bar = $('mx-toast');
        toastClock.gen++;
        const wasSwiping = toastClock.swiping;
        stopToastAnim(bar);
        toastClock.drag = null;
        clearToastDrag(bar);
        if (!text) {
            hideToast();
            return;
        }
        const replacing = !bar.hidden && !leaving.has(bar) && !wasSwiping;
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
        armToast(undo ? 10000 : 3400);
    }

    const toastBar = $('mx-toast');
    toastBar.addEventListener('pointerdown', (e) => {
        if (e.button > 0 || toastBar.hidden || leaving.has(toastBar) || toastClock.swiping || (e.target.closest && e.target.closest('button'))) return;
        stopToastAnim(toastBar);
        toastClock.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, at: now(), axis: null, d: 0 };
        try { toastBar.setPointerCapture(e.pointerId); } catch (ignored) { /* 指针已经松开 */ }
        pauseToast();
    });
    toastBar.addEventListener('pointermove', (e) => {
        const g = toastClock.drag;
        if (!g || e.pointerId !== g.id) return;
        const dx = e.clientX - g.x, dy = e.clientY - g.y;
        if (!g.axis) {
            if (Math.hypot(dx, dy) < 3) return;
            g.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
        }
        const raw = g.axis === 'x' ? dx : dy;
        g.d = raw >= 0 ? raw : -window.CMotion.rubberband(-raw, 120, 0.55);
        toastBar.style.transform = g.axis === 'x' ? `translateX(${g.d}px)` : `translateY(${g.d}px)`;
        toastBar.style.opacity = String(1 - Math.min(0.45, Math.max(0, g.d / 320)));
    });
    function releaseToast(e, cancelled) {
        const g = toastClock.drag;
        if (!g || e.pointerId !== g.id) return;
        toastClock.drag = null;
        const from = { transform: toastBar.style.transform || 'none', opacity: Number(toastBar.style.opacity || 1) };
        const speed = Math.abs(g.d) / Math.max(1, now() - g.at);
        const flung = !reduceMotion() && speed > 0.11;
        if (!cancelled && g.axis && g.d > 0 && (g.d >= 45 || flung)) swipeToast(toastBar, g.axis, from);
        else snapToast(toastBar, from);
    }
    toastBar.addEventListener('pointerup', (e) => releaseToast(e, false));
    toastBar.addEventListener('pointercancel', (e) => releaseToast(e, true));

    /*
     * 确认框。宽屏是居中卡片：遮罩淡入、卡片轻轻放大到位。
     * 竖屏手机是一张可以用手拖的底部抽屉（Emil Kowalski / Vaul 的手感）：
     *   按住顶部或正文 1:1 直接写 transform 跟手，没有 transition 拖尾；遮罩的浓淡跟着下拉距离实时变（写遮罩自己的底色，
     *   不写透明度——抽屉就在遮罩里面，改透明度会把抽屉一起淡掉）；往上超出时套橡皮筋 rubberband(over, 高度, 0.55)；
     *   松手时下拉超过抽屉高度的 38%，或者往下甩得够快，就滑走取消，否则弹回。收起途中可以再次抓住，拉回来接着选。
     *   按钮区标了 data-no-drag，点按钮不会变成拖动。
     * 点“确认”或“取消”（按钮、点遮罩）立刻给出答案并锁死交互，抽屉随后滑走、不能再抓；下滑 / 快甩收起时允许中途抓回，但滑走期间禁止确认，彻底滑走后定案为取消。
     * 减少动效时照样跟手，但松手直接到位：没有回弹、不看甩动速度
     */
    const isPhoneWidth = () => !(window.matchMedia && window.matchMedia('(min-width: 720px)').matches);
    const sheetOf = () => $('mx-sheet');
    const SHEET_GROW = [{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }];
    const SHEET_SHRINK = [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.98)' }];
    const EASE_BOUNCE = 'cubic-bezier(.34, 1.36, .64, 1)';
    const DIM = 0.42;
    const drawer = { y: 0, dim: 1, anim: null, fade: null, drag: null, closing: false, final: false };
    const sheetHeight = () => sheetOf().offsetHeight || 320;
    const dimFor = (y) => 1 - Math.min(1, Math.max(0, y / sheetHeight()));
    const dimColor = (dim) => `rgba(0, 0, 0, ${(DIM * dim).toFixed(3)})`;

    function paintDrawer(y, dim) {
        drawer.y = y;
        drawer.dim = dim;
        sheetOf().style.transform = y ? `translateY(${y.toFixed(1)}px)` : '';
        $('mx-confirm').style.backgroundColor = dimColor(dim);
    }
    function stopGlide() {
        if (drawer.anim) {
            drawer.anim.onfinish = null;
            drawer.anim.cancel();
        }
        if (drawer.fade) drawer.fade.cancel();
        drawer.anim = drawer.fade = null;
    }
    // 动画正在跑时，抽屉此刻真实的位置（抓住它时从这里接手，不跳）
    function liveY() {
        const m = /matrix(?:3d)?\(([^)]+)\)/.exec(getComputedStyle(sheetOf()).transform || '');
        if (!m) return drawer.y;
        const v = m[1].split(',').map(Number);
        return v.length === 16 ? v[13] : v[5];
    }
    // 先把终点写成行内样式，再用 Web Animations 播起点 → 终点（不留 fill），播完正好停在终点
    function glide(y, dim, ms, easing, done) {
        stopGlide();
        const from = { y: drawer.y, dim: drawer.dim };
        paintDrawer(y, dim);
        const sheet = sheetOf();
        if (!ms || !canAnimate(sheet) || reduceMotion()) { if (done) done(); return; }
        const anim = sheet.animate([{ transform: `translateY(${from.y}px)` }, { transform: `translateY(${y}px)` }], { duration: ms, easing });
        drawer.anim = anim;
        drawer.fade = canAnimate($('mx-confirm'))
            ? $('mx-confirm').animate([{ backgroundColor: dimColor(from.dim) }, { backgroundColor: dimColor(dim) }], { duration: ms, easing })
            : null;
        anim.onfinish = () => {
            if (drawer.anim !== anim) return;
            drawer.anim = drawer.fade = null;
            if (done) done();
        };
    }
    // 结束未完成的拖动：先清掉 drag 防重入，再去掉 is-dragging、释放指针捕获
    function cancelDrag() {
        const g = drawer.drag;
        if (!g) return;
        drawer.drag = null;
        const sheet = sheetOf();
        sheet.classList.remove('is-dragging');
        if (typeof sheet.releasePointerCapture === 'function') {
            try { sheet.releasePointerCapture(g.id); } catch (ignored) { /* 指针已经松开 */ }
        }
    }
    function openDrawer() {
        const back = $('mx-confirm');
        cancelDrag();
        stopGlide();
        drawer.final = false;
        drawer.closing = false;
        back.style.pointerEvents = '';
        if (back.hidden) {
            back.hidden = false;
            paintDrawer(sheetHeight() + 24, 0);
        }
        glide(0, 1, 500, EASE_DRAWER);
    }
    function finishDrawer() {
        const back = $('mx-confirm');
        cancelDrag();
        drawer.closing = false;
        back.hidden = true;
        back.style.pointerEvents = '';
        back.style.backgroundColor = '';
        sheetOf().style.transform = '';
        drawer.y = 0;
        drawer.dim = 1;
        if (!drawer.final && confirmResolver) {
            const resolve = confirmResolver;
            confirmResolver = null;
            resolve(false);
        }
    }
    // 收起：剩下的路越短、甩得越快就越快走完（160–420ms）
    function closeDrawer(velocity = 0) {
        cancelDrag();
        drawer.closing = true;
        if (drawer.final) $('mx-confirm').style.pointerEvents = 'none';
        const remain = Math.max(0, sheetHeight() + 24 - drawer.y);
        const ms = Math.round(Math.min(420, Math.max(160, remain / Math.max(velocity, 1.1))));
        glide(sheetHeight() + 24, 0, ms, EASE_DRAWER, () => { if (drawer.closing) finishDrawer(); });
    }

    let confirmResolver = null;
    function confirmSheet(title, text, okLabel) {
        if (confirmResolver) confirmResolver(false);
        $('mx-confirm-title').textContent = title;
        $('mx-confirm-text').textContent = text;
        $('mx-confirm-ok').textContent = okLabel || '确认';
        if (isPhoneWidth()) openDrawer();
        else enter($('mx-confirm'), [[$('mx-confirm'), FADE_IN], [sheetOf(), SHEET_GROW]], 220);
        return new Promise((resolve) => { confirmResolver = resolve; });
    }

    function closeConfirm(accepted, velocity = 0, catchable = false) {
        if (!isPhoneWidth()) {
            // 宽屏：先给出答案再退场；已定案不再二次响应
            cancelDrag();
            const resolve = confirmResolver;
            if (!resolve) return;
            confirmResolver = null;
            resolve(accepted);
            leave($('mx-confirm'), [[$('mx-confirm'), FADE_OUT], [sheetOf(), SHEET_SHRINK]], 180);
            return;
        }
        if (drawer.final) return;
        if (accepted) {
            // 确认：只有在未进入关闭流程时才生效；立刻给出答案，请求不等动画，抽屉随后滑走且不能再抓
            if (drawer.closing) return;
            const resolve = confirmResolver;
            confirmResolver = null;
            drawer.final = true;
            if (resolve) resolve(true);
            closeDrawer(velocity);
            return;
        }
        if (!catchable) {
            // 显式取消（点取消按钮或遮罩）：立刻定案为取消并锁死交互，防止退场途中仍能点击确认提交
            const resolve = confirmResolver;
            confirmResolver = null;
            drawer.final = true;
            if (resolve) resolve(false);
            closeDrawer(velocity);
            return;
        }
        if (drawer.closing) return;
        // 下滑 / 快甩关闭：允许中途抓回打断，真正滑走后由 finishDrawer 定案为取消；滑走期间仍禁止确认
        closeDrawer(velocity);
    }

    const sheetEl = sheetOf();
    sheetEl.addEventListener('pointerdown', (e) => {
        if (!isPhoneWidth() || drawer.final || $('mx-confirm').hidden || e.button > 0) return;
        if (e.target && e.target.closest && e.target.closest('[data-no-drag]')) return;
        const y = drawer.anim ? liveY() : drawer.y;
        stopGlide();
        drawer.closing = false; // 收起途中被抓住：取消收起，答案还没给出
        paintDrawer(y, dimFor(y));
        drawer.drag = { id: e.pointerId, startY: e.clientY, base: y, raw: y, samples: [{ t: now(), y: e.clientY }] };
        try { sheetEl.setPointerCapture(e.pointerId); } catch (ignored) { /* 指针已经松开 */ }
        sheetEl.classList.add('is-dragging');
    });
    // 已定案、正在收起或已隐藏：迟到的指针事件只清理拖动，不再改位置、不再回弹或改答案
    const drawerGone = () => drawer.final || drawer.closing || $('mx-confirm').hidden;
    sheetEl.addEventListener('pointermove', (e) => {
        if (drawerGone()) { cancelDrag(); return; }
        const g = drawer.drag;
        if (!g || e.pointerId !== g.id) return;
        const raw = g.base + (e.clientY - g.startY);
        g.raw = raw;
        paintDrawer(raw < 0 ? -window.CMotion.rubberband(-raw, sheetHeight(), 0.55) : raw, dimFor(raw));
        const t = now();
        g.samples.push({ t, y: e.clientY });
        while (g.samples.length > 2 && t - g.samples[0].t > 100) g.samples.shift();
    });
    function releaseDrawer(e, cancelled) {
        if (drawerGone()) { cancelDrag(); return; }
        const g = drawer.drag;
        if (!g || e.pointerId !== g.id) return;
        drawer.drag = null;
        sheetEl.classList.remove('is-dragging');
        const a = g.samples[0], b = g.samples[g.samples.length - 1];
        // px/ms，向下为正；手指停住超过 100ms 再松开，就不算甩
        const velocity = b.t > a.t && now() - b.t <= 100 ? (b.y - a.y) / (b.t - a.t) : 0;
        const reduced = reduceMotion();
        const far = g.raw > sheetHeight() * 0.38 && velocity > -0.1;
        const flung = !reduced && velocity > 0.45 && g.raw > 0;
        if (!cancelled && (far || flung)) closeConfirm(false, Math.max(velocity, 0), true);
        else glide(0, 1, reduced ? 0 : 560, EASE_BOUNCE);
    }
    sheetEl.addEventListener('pointerup', (e) => releaseDrawer(e, false));
    sheetEl.addEventListener('pointercancel', (e) => releaseDrawer(e, true));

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
            // 勾是一条 SVG 细线，选中时由样式从头描到尾（aria-pressed）；不写 ✓ 字符
            const dot = check.appendChild(el('span'));
            dot.innerHTML = CHECK_MARK;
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
            if (btn) btn.setAttribute('aria-pressed', String(selected));
        });

        const count = state.selected.size;
        const bar = $('mx-bar');
        const showBar = !(state.disabled || (count === 0 && !state.busy));
        setShown(bar, showBar,
            [[bar, [{ opacity: 0, transform: 'translateY(calc(100% + 16px))' }, { opacity: 1, transform: 'none' }]]],
            [[bar, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(calc(100% + 16px))' }]]],
            320, 200);
        if (!state.busy) {
            roll($('mx-selected'), '已选 ' + count + ' 件');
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
            roll($('mx-selected'), `正在归档 ${i + 1} / ${ids.length}`);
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
    // 抽屉的按钮区不参与拖动；整块抽屉在竖屏上禁止页面滚动抢手势（样式 touch-action: none）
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
