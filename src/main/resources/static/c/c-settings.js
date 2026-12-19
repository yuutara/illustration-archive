/* 设置：X 账号、AI 密钥与模型、关闭窗口的方式与数据位置。密钥一旦保存就不再从服务端读回。 */
(function () {
    'use strict';

    const M = window.XInboxModel;
    const $ = (id) => document.getElementById(id);
    const el = (tag, cls, text) => {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = text;
        return node;
    };
    const POLL_MILLIS = 1500;
    const fromX = new URLSearchParams(location.search).get('from') === 'x';

    let pollTimer = 0;
    let lastState = null;
    let guideDecided = false;
    let connecting = false;
    let keyBusy = false;
    let keySaved = false;

    // 提示条可以按住向下或向右划走；拖动、悬停时暂停自动消失
    function toast(text) {
        window.CMotion.toast($('toast'), text, 3200);
    }

    function showError(id, text) {
        $(id).hidden = !text;
        $(id).textContent = text || '';
    }

    /*
     * 校验失败：输入框标红（aria-invalid，错误态）并轻颤一下（CMotion.shake，只是一次动画）。
     * 两者分开：同一个错误再点一次照样会颤，开始改字时只撤掉红框
     */
    const VALIDATED = ['x-client-id', 'ai-key', 'ai-model-custom', 'ai-fallback-custom'];
    function invalid(inputId, errorId, text) {
        showError(errorId, text);
        $(inputId).setAttribute('aria-invalid', 'true');
        window.CMotion.shake($(inputId));
    }
    VALIDATED.forEach((id) => $(id).addEventListener('input', () => $(id).setAttribute('aria-invalid', 'false')));

    async function send(url, method, body) {
        const response = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        if (!response.ok) {
            const failure = await response.json().catch(() => ({}));
            throw new Error(failure.message || `HTTP ${response.status}`);
        }
        return response.status === 204 ? null : response.json();
    }

    async function copy(text, done) {
        try {
            await navigator.clipboard.writeText(text);
            toast(done);
        } catch (e) {
            toast('没能写入剪贴板，请手动选中复制');
        }
    }

    function renderSteps(box, steps) {
        box.replaceChildren(...steps.map((step) => {
            const row = el('div', 'set-step');
            row.dataset.tone = step.tone;
            row.appendChild(el('dt', null, step.label));
            row.appendChild(el('dd', null, step.value));
            return row;
        }));
    }

    /* ---------------- X 账号 ---------------- */

    function button(text, cls, onClick) {
        const b = el('button', cls, text);
        b.type = 'button';
        b.addEventListener('click', onClick);
        return b;
    }

    // 连点两下“授权”会开两个授权页，第二个还会让第一个作废，所以一次只走一个操作
    async function exclusive(work) {
        if (connecting) return;
        connecting = true;
        const buttons = [...$('x-actions').children];
        buttons.forEach((b) => { b.disabled = true; });
        try {
            await work();
        } finally {
            connecting = false;
            buttons.forEach((b) => { b.disabled = false; });
        }
    }

    function waitingText({ authorizeUrl, browserOpened }) {
        if (!authorizeUrl) return '浏览器已经返回，正在向 X 确认授权…';
        if (!browserOpened) return '没能自动打开浏览器。请复制授权链接，粘贴到已登录 X 的浏览器。';
        return '请在打开的浏览器页面中完成授权。如果 X 的页面报错，多半是应用类型或回调地址不符，可以取消后再核对。';
    }

    /*
     * 每次同步最多读多少条。选项由服务端给出，选中项总是服务端读回的值：没保存成功就回到原来那一项。
     * 只有桌面版有这项设置，读不到选项时整块不显示。
     */
    let readLimitBusy = false;
    let readLimitShown = false;

    function renderReadLimit(connection) {
        const box = $('x-read-limit');
        const choices = Array.isArray(connection.scanBudgets) ? connection.scanBudgets : [];
        box.hidden = choices.length === 0;
        $('x-read-limit-choices').replaceChildren(...choices.map((reads) => {
            const label = el('label', 'set-choice');
            const input = el('input');
            input.type = 'radio';
            input.name = 'x-read-limit';
            input.value = String(reads);
            input.checked = reads === connection.scanBudget;
            input.disabled = readLimitBusy;
            input.addEventListener('change', () => saveReadLimit(reads, connection));
            label.appendChild(input);
            label.appendChild(el('span', null, M.readLimitLabel(reads)));
            return label;
        }));
        // 从 X 收藏页的“调整”过来：这块刚显示出来，浏览器自己的锚点跳转已经错过了
        if (!box.hidden && !readLimitShown && location.hash === '#x-read-limit' && box.scrollIntoView) box.scrollIntoView({ block: 'center' });
        readLimitShown = readLimitShown || !box.hidden;
    }

    async function saveReadLimit(reads, before) {
        if (readLimitBusy) return;
        readLimitBusy = true;
        showError('x-read-limit-error', '');
        let shown = before;
        try {
            shown = await send('/api/desktop/settings/x-read-limit', 'PUT', { reads });
            toast(`已保存：每次同步最多读 ${shown.scanBudget} 条`);
        } catch (e) {
            showError('x-read-limit-error', `没有保存：${e.message}`);
        }
        readLimitBusy = false;
        renderConnection(shown);
    }

    function renderConnection(connection) {
        const { state, failure, authorizeUrl, savedLogin } = connection.status;
        $('x-callback').textContent = connection.callbackUrl;
        $('x-cost').textContent = M.syncBillingNotice;
        renderReadLimit(connection);
        const input = $('x-client-id');
        if (!input.value) input.value = connection.clientId || '';
        if (!guideDecided) {
            guideDecided = true;
            $('x-guide').open = fromX && !connection.clientId;
        }
        renderSteps($('x-steps'), M.connectionSteps(connection));
        const connected = savedLogin === 'USABLE';
        const waiting = state === 'WAITING';
        const box = $('x-state');
        const actions = $('x-actions');
        box.replaceChildren();
        actions.replaceChildren();
        $('x-setup').hidden = waiting || (connected && !!connection.clientId);
        const kept = connected ? ' 原来的连接没有变化。' : '';
        showError('x-error', state === 'FAILED' ? M.connectionProblem(failure) + kept : '');
        clearTimeout(pollTimer);
        if (lastState === 'WAITING' && state === 'CONNECTED') toast('授权完成。还没有读取任何 X 数据，账号要到第一次同步时确认');
        lastState = state;

        if (waiting) {
            box.appendChild(el('p', null, waitingText(connection.status)));
            if (authorizeUrl) {
                actions.appendChild(button('复制授权链接', 'btn', () => copy(authorizeUrl, '已复制，可以粘贴到已登录 X 的浏览器')));
            }
            actions.appendChild(button('取消', 'btn', cancel));
            pollTimer = setTimeout(loadConnection, POLL_MILLIS);
        } else if (connected) {
            if (!connection.verifiedAt) box.appendChild(el('p', null, '授权已保存，但还没有读取过 X。到“X 收藏”点“同步”时，才会确认账号并开始计费。'));
            actions.appendChild(button('回到 X 收藏', 'btn btn-ink', () => { location.href = '/c/x.html'; }));
            actions.appendChild(button('重新授权', 'btn', connect));
            actions.appendChild(button('断开连接', 'btn', disconnect));
        } else {
            if (savedLogin === 'UNUSABLE') box.appendChild(el('p', null, '这份登录可能来自开发版，或文件已经损坏，桌面版不能使用。重新授权即可，已保存的收藏不受影响。'));
            actions.appendChild(button('在浏览器中授权', 'btn btn-ink', connect));
            if (savedLogin === 'UNUSABLE') actions.appendChild(button('移除这份登录', 'btn', disconnect));
        }
    }

    async function loadConnection() {
        try {
            renderConnection(await send('/api/x-auth/status', 'GET'));
        } catch (e) {
            showError('x-error', `读取连接状态失败：${e.message}`);
        }
    }

    function connect() {
        const clientId = $('x-client-id').value.trim();
        if (!clientId) { invalid('x-client-id', 'x-error', '请先填写 Client ID'); return undefined; }
        showError('x-error', '');
        return exclusive(async () => {
            try {
                renderConnection(await send('/api/x-auth/start', 'POST', { clientId }));
            } catch (e) {
                if (/format/i.test(e.message)) invalid('x-client-id', 'x-error', 'Client ID 的格式不对，请从开发者控制台重新复制。');
                else showError('x-error', `没有开始授权：${e.message}。可以再试一次。`);
            }
        });
    }

    function cancel() {
        return exclusive(async () => {
            try {
                renderConnection(await send('/api/x-auth/cancel', 'POST'));
                toast('已取消，这次授权没有保存');
            } catch (e) {
                showError('x-error', `取消失败：${e.message}`);
            }
        });
    }

    function disconnect() {
        return exclusive(async () => {
            try {
                const result = await send('/api/x-auth/disconnect', 'POST');
                toast(result.revoked ? '已断开连接，本机的登录已移除' : '本机的登录已移除；没能通知 X，可到 X 的“已连接的应用”中手动撤销');
                await loadConnection();
            } catch (e) {
                showError('x-error', `断开失败：${e.message}`);
            }
        });
    }

    /* ---------------- 手机访问 ---------------- */

    let mobileStatus = null;
    let mobileBusy = false;
    let mobilePoll = 0;
    let mobilePairingTimer = 0;
    let mobilePairingCode = '';
    let mobileAutoPairTried = false;
    let mobileSeenDevices = 0;
    let mobileGalleryUrl = '';
    let mobileGalleryQr = '';

    const mobileDate = (iso) => {
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return '';
        return date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    };

    function mobileStep(box, label, value, tone) {
        const row = el('div', 'set-step');
        if (tone) row.dataset.tone = tone;
        row.appendChild(el('dt', null, label));
        row.appendChild(el('dd', null, value));
        box.appendChild(row);
    }

    function renderMobileDevices(devices) {
        const list = $('mobile-devices');
        list.replaceChildren(...devices.map((device) => {
            const item = el('li', 'mobile-device');
            const text = el('div', 'mobile-device-text');
            text.appendChild(el('span', 'mobile-device-label', device.label || '手机'));
            const paired = mobileDate(device.pairedAt);
            text.appendChild(el('span', 'mobile-device-meta', paired ? '配对于 ' + paired : '已配对'));
            item.appendChild(text);
            item.appendChild(button('撤销', 'link', () => revokeMobileDevice(device.id)));
            return item;
        }));
        $('mobile-devices-empty').hidden = devices.length > 0;
    }

    function clearMobileCountdown() {
        if (mobilePairingTimer) {
            clearInterval(mobilePairingTimer);
            mobilePairingTimer = 0;
        }
    }

    function startMobileCountdown(expiresAt) {
        clearMobileCountdown();
        const deadline = Date.parse(expiresAt);
        if (Number.isNaN(deadline)) {
            $('mobile-expiry').textContent = '';
            return;
        }
        const tick = () => {
            const left = deadline - Date.now();
            if (left <= 0) {
                $('mobile-expiry').textContent = '二维码已过期，请换一个';
                $('mobile-qr').hidden = true;
                $('mobile-expired').hidden = false;
                clearMobileCountdown();
                return;
            }
            const seconds = Math.ceil(left / 1000);
            $('mobile-expiry').textContent = '还剩 ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
        };
        tick();
        mobilePairingTimer = setInterval(tick, 1000);
    }

    function applyMobilePairing(pairing) {
        if (!pairing) {
            $('mobile-pair').hidden = true;
            $('mobile-pair-actions').hidden = false;
            clearMobileCountdown();
            return;
        }
        $('mobile-pair').hidden = false;
        $('mobile-pair-actions').hidden = true;
        $('mobile-pair-error').hidden = true;
        $('mobile-qr').hidden = false;
        $('mobile-expired').hidden = true;
        if (mobilePairingCode !== pairing.code) {
            mobilePairingCode = pairing.code;
            $('mobile-qr').src = pairing.qr;
            $('mobile-code').textContent = pairing.code;
        }
        startMobileCountdown(pairing.expiresAt);
    }

    function applyMobileGallery(gallery, enabled, active) {
        const card = $('mobile-gallery');
        const qr = $('mobile-gallery-qr');
        const urlEl = $('mobile-gallery-url');
        const copyBtn = $('mobile-gallery-copy');
        const url = enabled && active && gallery && gallery.url ? gallery.url : '';
        const qrSrc = url && gallery.qr ? gallery.qr : '';
        if (!url || !qrSrc) {
            mobileGalleryUrl = '';
            mobileGalleryQr = '';
            card.hidden = true;
            if (typeof qr.removeAttribute === 'function') {
                qr.removeAttribute('src');
            } else {
                qr.src = '';
            }
            urlEl.textContent = '';
            copyBtn.disabled = true;
            return;
        }
        card.hidden = false;
        if (mobileGalleryUrl !== url) {
            urlEl.textContent = url;
            mobileGalleryUrl = url;
        }
        if (mobileGalleryQr !== qrSrc) {
            qr.src = qrSrc;
            mobileGalleryQr = qrSrc;
        }
        copyBtn.disabled = false;
    }

    function renderMobile(status) {
        mobileStatus = status;
        const enabled = !!status.enabled;
        const active = !!status.active;
        const devices = Array.isArray(status.devices) ? status.devices : [];
        const addresses = Array.isArray(status.addresses) ? status.addresses : [];
        const xError = status.xInboxError || '';
        const hideXRetry = !!status.xInboxEnabled || !xError;
        $('mobile-off').hidden = enabled;
        $('mobile-on').hidden = !enabled;
        $('mobile-x-enabled').checked = !!status.xInboxEnabled;
        $('mobile-retry').hidden = !(enabled && !active);
        $('mobile-save-off').hidden = enabled || !status.error;
        showError('mobile-error', status.error || '');
        showError('mobile-x-error', xError);
        $('mobile-x-actions').hidden = hideXRetry;
        $('mobile-x-save-off').hidden = hideXRetry;
        if (!enabled) {
            applyMobileGallery(null, false, false);
            applyMobilePairing(null);
            mobileStatus = status;
            scheduleMobilePoll();
            return;
        }

        const steps = $('mobile-steps');
        steps.replaceChildren();
        mobileStep(steps, '局域网', active ? '已打开，端口 ' + status.port : '已开启，但这次没有打开', active ? 'ok' : 'bad');
        const addressText = status.address
            || (addresses.length ? '还没有选择要监听的地址' : '没有找到局域网地址，请确认电脑连在 Wi-Fi 上');
        mobileStep(steps, '地址', addressText, status.address ? '' : 'bad');
        mobileStep(steps, '配对', devices.length ? '已配对 ' + devices.length + ' 台手机' : '等待手机扫码',
            devices.length ? 'ok' : '');

        const select = $('mobile-address');
        $('mobile-address-field').hidden = addresses.length <= 1;
        if (addresses.length > 1) {
            const current = status.address || addresses[0];
            select.replaceChildren(...addresses.map((address) => {
                const option = document.createElement('option');
                option.value = address;
                option.textContent = address;
                option.selected = address === current;
                return option;
            }));
        }

        renderMobileDevices(devices);
        if (devices.length > 0 && mobileSeenDevices === 0) {
            toast('手机已配对。现在可以在手机上浏览图库了');
            mobileAutoPairTried = true;
        }
        mobileSeenDevices = devices.length;
        applyMobileGallery(status.gallery || null, enabled, active && devices.length > 0);
        applyMobilePairing(status.pairing || null);
        $('mobile-new-pairing').hidden = !active || !!status.pairing;
        if (active && !status.pairing && devices.length === 0 && !mobileAutoPairTried) {
            mobileAutoPairTried = true;
            setTimeout(newMobilePairing, 0);
        }
        scheduleMobilePoll();
    }

    function scheduleMobilePoll() {
        clearTimeout(mobilePoll);
        mobilePoll = 0;
        if (!mobileStatus || !mobileStatus.enabled || document.hidden) return;
        mobilePoll = setTimeout(loadMobile, 2500);
    }

    async function loadMobile() {
        try {
            const status = await send('/api/desktop/mobile', 'GET');
            if (status) renderMobile(status);
        } catch (e) {
            showError('mobile-error', '读取手机访问状态失败：' + e.message);
        }
    }

    async function setMobile(enabled) {
        if (mobileBusy) return;
        mobileBusy = true;
        showError('mobile-error', '');
        $('mobile-enable').disabled = true;
        $('mobile-disable').disabled = true;
        $('mobile-retry').disabled = true;
        try {
            const body = { enabled };
            if (enabled && $('mobile-address').value) body.address = $('mobile-address').value;
            const status = await send('/api/desktop/mobile/access', 'PUT', body);
            mobileAutoPairTried = !enabled;
            mobileSeenDevices = 0;
            mobilePairingCode = '';
            renderMobile(status);
            if (!enabled && status.error) {
                toast('本次已关闭，但设置没能保存；请看下面的提示');
            } else {
                toast(enabled ? '手机访问已打开，用手机扫描下面的二维码' : '手机访问已关闭，局域网已经断开');
            }
        } catch (e) {
            showError('mobile-error', (enabled ? '没有打开' : '没有关闭') + '：' + e.message);
            await loadMobile();
        } finally {
            mobileBusy = false;
            $('mobile-enable').disabled = false;
            $('mobile-disable').disabled = false;
            $('mobile-retry').disabled = false;
        }
    }

    async function newMobilePairing() {
        if (mobileBusy) return;
        mobileBusy = true;
        showError('mobile-pair-error', '');
        try {
            const address = $('mobile-address').value || null;
            const pairing = await send('/api/desktop/mobile/pairing', 'POST', { address });
            mobilePairingCode = '';
            const refreshed = await send('/api/desktop/mobile', 'GET');
            if (refreshed) {
                // 换地址时服务端已经重新绑定；立即刷新状态，把新图库入口和二维码一起显示。
                renderMobile({ ...refreshed, pairing: refreshed.pairing || pairing });
            } else if (mobileStatus) {
                mobileStatus = { ...mobileStatus, pairing, address: pairing.address, error: null };
                renderMobile(mobileStatus);
            } else {
                applyMobilePairing(pairing);
            }
        } catch (e) {
            showError('mobile-pair-error', '没有生成二维码：' + e.message);
        } finally {
            mobileBusy = false;
        }
    }

    async function revokeMobileDevice(id) {
        if (mobileBusy) return;
        mobileBusy = true;
        try {
            await send('/api/desktop/mobile/devices/' + id, 'DELETE');
            toast('已撤销，这台手机下次打开或刷新就需要重新扫码');
            await loadMobile();
        } catch (e) {
            showError('mobile-error', '没有撤销：' + e.message);
        } finally {
            mobileBusy = false;
        }
    }

    async function setMobileXInbox(enabled) {
        if (mobileBusy) {
            $('mobile-x-enabled').checked = !!(mobileStatus && mobileStatus.xInboxEnabled);
            return;
        }
        mobileBusy = true;
        showError('mobile-x-error', '');
        $('mobile-x-enabled').disabled = true;
        $('mobile-x-save-off').disabled = true;
        try {
            const status = await send('/api/desktop/mobile/x-inbox', 'PUT', { enabled });
            renderMobile(status);
            if (!enabled && status.xInboxError) {
                toast('已关闭手机整理 X 收藏权限，但设置未能保存；请看下面的提示');
            } else {
                toast(enabled ? '已允许已配对手机整理 X 收藏' : '已关闭手机整理 X 收藏权限');
            }
        } catch (e) {
            $('mobile-x-enabled').checked = !!(mobileStatus && mobileStatus.xInboxEnabled);
            await loadMobile();
            showError('mobile-x-error', (enabled ? '没有打开' : '没有关闭') + '：' + e.message);
        } finally {
            mobileBusy = false;
            $('mobile-x-enabled').disabled = false;
            $('mobile-x-save-off').disabled = false;
        }
    }

    $('mobile-enable').addEventListener('click', () => setMobile(true));
    $('mobile-disable').addEventListener('click', () => setMobile(false));
    $('mobile-save-off').addEventListener('click', () => setMobile(false));
    $('mobile-x-save-off').addEventListener('click', () => setMobileXInbox(false));
    $('mobile-retry').addEventListener('click', () => setMobile(true));
    $('mobile-x-enabled').addEventListener('change', () => setMobileXInbox(!!$('mobile-x-enabled').checked));
    // 开关拨片：用户第一次碰它之后才打开弹簧过渡；载入时按服务器的状态直接摆好，不播动画
    const liven = () => $('mobile-x-enabled').classList.add('is-live');
    $('mobile-x-enabled').addEventListener('pointerdown', liven);
    $('mobile-x-enabled').addEventListener('keydown', liven);
    $('mobile-refresh').addEventListener('click', newMobilePairing);
    $('mobile-new-pairing').addEventListener('click', newMobilePairing);
    $('mobile-gallery-copy').addEventListener('click', () => {
        if (mobileGalleryUrl) {
            copy(mobileGalleryUrl, '已复制手机图库地址');
        }
    });
    $('mobile-address').addEventListener('change', () => {
        // 换地址必须真的把连接器移过去，不能只换二维码；顺带生成新的配对码。
        if (mobileStatus && mobileStatus.active) newMobilePairing();
    });
    if (document.addEventListener) {
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && mobileStatus && mobileStatus.enabled) loadMobile();
        });
    }

    /* ---------------- 其余设置 ---------------- */

    function renderKey(saved, verifiedAt = null) {
        keySaved = saved;
        renderSteps($('ai-steps'), M.aiSteps({ saved, verifiedAt }));
        $('ai-clear').hidden = !saved;
        $('ai-save').textContent = saved ? '替换' : '保存';
        $('ai-key').placeholder = saved ? '粘贴新的 Key，替换已保存的' : '粘贴后保存';
        $('ai-key').value = '';
    }

    /*
     * 保存成功（V2）：按钮文字原地形变为“已保存”，SVG 描边打勾，约 1.5 秒后柔和还原成按钮原来的字；
     * 宽度跟着字形平滑变化，不跳。完整说明仍由提示条给出
     */
    function showSaved(button) {
        window.CMotion.saved(button);
    }

    async function keyWork(work) {
        if (keyBusy) return;
        keyBusy = true;
        $('ai-save').disabled = true;
        $('ai-clear').disabled = true;
        try {
            await work();
        } finally {
            keyBusy = false;
            $('ai-save').disabled = false;
            $('ai-clear').disabled = false;
        }
    }

    function saveKey() {
        const key = $('ai-key').value.trim();
        if (!key) { invalid('ai-key', 'ai-error', '请先粘贴 API Key'); return undefined; }
        showError('ai-error', '');
        return keyWork(async () => {
            const replacing = keySaved;
            try {
                await send('/api/desktop/settings/gemini-key', 'PUT', { apiKey: key });
                renderKey(true);
                showSaved($('ai-save'));
                toast(replacing ? '已替换，新的 Key 保存在本机，尚未验证' : '已保存在本机，尚未验证');
            } catch (e) {
                const kept = replacing ? '原来的 Key 没有变化。' : '';
                if (/format/i.test(e.message)) invalid('ai-key', 'ai-error', 'API Key 的格式不对，不能有空格或换行。');
                else showError('ai-error', `没有保存：${e.message}。${kept}可以再试一次。`);
            }
        });
    }

    function clearKey() {
        showError('ai-error', '');
        return keyWork(async () => {
            try {
                await send('/api/desktop/settings/gemini-key', 'DELETE');
                renderKey(false);
                toast('已移除，本机不再保存 API Key');
            } catch (e) {
                showError('ai-error', `没有移除：${e.message}。可以再试一次。`);
            }
        });
    }

    /*
     * 翻译用的主模型与备用模型：选项（内置目录）由服务端给出，保存后下一次翻译生效。
     * 自定义 ID 标“实验”，先按与服务端相同的规则校验（模型名会拼进请求路径）
     */
    const CUSTOM = '__custom__';
    const MODEL_ID = /^[a-z0-9]+([.-][a-z0-9]+)*$/;
    const MODEL_ID_RULE = '模型 ID 只能包含小写字母、数字，以及夹在中间的点或连字符，最长 64 个字符';
    let models = null;
    let modelBusy = false;

    const tierLabel = (tier) => (tier === 'RECOMMENDED' ? '推荐' : tier === 'FALLBACK' ? '适合做备用' : '实验');

    function option(value, label) {
        const node = el('option', null, label);
        node.value = value;
        return node;
    }

    function renderModelChoice(kind, value, view) {
        const none = kind === 'ai-fallback';
        const select = $(kind);
        const options = none ? [option('', '不使用备用模型')] : [];
        view.catalog.forEach((entry) => options.push(option(entry.id, `${entry.displayName}（${tierLabel(entry.tier)}）`)));
        if (view.customAllowed) options.push(option(CUSTOM, '自定义模型 ID（实验）'));
        select.replaceChildren(...options);
        const current = value || '';
        const listed = (none && current === '') || view.catalog.some((entry) => entry.id === current);
        select.value = listed ? current : CUSTOM;
        $(`${kind}-custom`).value = listed ? '' : current;
        $(`${kind}-custom-field`).hidden = listed;
    }

    function renderModels(view) {
        models = view;
        $('ai-models').hidden = !view;
        if (!view) return;
        renderModelChoice('ai-model', view.model, view);
        renderModelChoice('ai-fallback', view.fallbackModel, view);
    }

    const chosenModel = (kind) => ($(kind).value === CUSTOM ? $(`${kind}-custom`).value.trim() : $(kind).value);

    function saveModels() {
        if (modelBusy || !models) return undefined;
        const model = chosenModel('ai-model');
        const fallbackModel = chosenModel('ai-fallback');
        const valid = (id) => id.length <= 64 && MODEL_ID.test(id);
        if (!valid(model)) { invalid('ai-model-custom', 'ai-model-error', MODEL_ID_RULE); return undefined; }
        if (fallbackModel && !valid(fallbackModel)) { invalid('ai-fallback-custom', 'ai-model-error', MODEL_ID_RULE); return undefined; }
        if (fallbackModel === model) { showError('ai-model-error', '备用模型不能和主模型相同'); return undefined; }
        showError('ai-model-error', '');
        modelBusy = true;
        $('ai-model-save').disabled = true;
        return (async () => {
            try {
                renderModels(await send('/api/desktop/settings/ai-models', 'PUT', { model, fallbackModel }));
                showSaved($('ai-model-save'));
                toast(models.fallbackModel ? `已保存：主模型 ${models.model}，备用 ${models.fallbackModel}，下一次翻译生效`
                    : `已保存：主模型 ${models.model}，不使用备用模型`);
            } catch (e) {
                showError('ai-model-error', `没有保存：${e.message}`);
            } finally {
                modelBusy = false;
                $('ai-model-save').disabled = false;
            }
        })();
    }

    async function loadModels() {
        try {
            renderModels(await send('/api/desktop/settings/ai-models', 'GET'));
        } catch (e) {
            renderModels(null);
        }
    }

    ['ai-model', 'ai-fallback'].forEach((kind) => $(kind).addEventListener('change', () => {
        $(`${kind}-custom-field`).hidden = $(kind).value !== CUSTOM;
        showError('ai-model-error', '');
    }));
    $('ai-model-save').addEventListener('click', saveModels);

    const closeChoices = () => [...document.querySelectorAll('input[name="close-action"]')];
    let closeAction = 'ASK';

    function renderCloseAction() {
        closeChoices().forEach((choice) => { choice.checked = choice.value === closeAction; });
    }

    async function saveCloseAction(action) {
        showError('close-error', '');
        try {
            await send('/api/desktop/settings/close-action', 'PUT', { action });
            closeAction = action;
            toast('已保存');
        } catch (e) {
            showError('close-error', `没有保存：${e.message}`);
        }
        renderCloseAction();
    }

    async function loadSettings() {
        try {
            const settings = await send('/api/desktop/settings', 'GET');
            $('data-dir').textContent = settings.dataDirectory;
            $('version').textContent = settings.version;
            renderKey(settings.geminiKeySaved, settings.geminiVerifiedAt);
            closeAction = settings.closeAction;
            renderCloseAction();
            $('window').hidden = !window.iaDesktop;
        } catch (e) {
            toast(`设置载入失败：${e.message}`);
        }
    }

    $('ai-save').addEventListener('click', saveKey);
    $('ai-clear').addEventListener('click', clearKey);
    closeChoices().forEach((choice) => choice.addEventListener('change', () => saveCloseAction(choice.value)));
    $('data-open').addEventListener('click', async () => {
        try {
            const result = await send('/api/desktop/open-data-folder', 'POST');
            if (!result.opened) toast('没能打开文件夹，请手动访问上面的路径');
        } catch (e) { toast(e.message); }
    });
    $('x-copy-callback').addEventListener('click', () => copy($('x-callback').textContent, '已复制回调地址'));

    function syncTheme() {
        const dark = window.CTheme.get() === 'dark';
        const b = $('theme-toggle');
        b.setAttribute('aria-pressed', String(dark));
        b.querySelector('use').setAttribute('href', dark ? '#i-sun' : '#i-moon');
    }
    $('theme-toggle').addEventListener('click', () => {
        window.CTheme.set(window.CTheme.get() === 'dark' ? 'light' : 'dark', $('theme-toggle'));
        syncTheme();
    });
    syncTheme();

    // 主题色系与文字排版：选中即生效并保存。色系从点下的那张卡片处圆形扩散开
    const lookChoices = (names, prefix) => names.map((name) => [name, $(prefix + name)]);
    const palettes = lookChoices(window.CTheme.PALETTES, 'palette-');
    const types = lookChoices(window.CTheme.TYPES, 'type-');
    function syncLook() {
        palettes.forEach(([name, input]) => { input.checked = name === window.CTheme.palette(); });
        types.forEach(([name, input]) => { input.checked = name === window.CTheme.type(); });
    }
    palettes.forEach(([name, input]) => input.addEventListener('change', () => {
        if (!input.checked) return;
        window.CTheme.setPalette(name, input.parentElement);
        syncMesh(window.CTheme.preferences());
    }));
    types.forEach(([name, input]) => input.addEventListener('change', () => {
        if (input.checked) window.CTheme.setType(name);
    }));
    syncLook();

    // 玻璃透明度：拖动时只改画面，松手（change）才保存
    const glass = $('glass');
    glass.value = String(window.CTheme.glass());
    glass.addEventListener('input', () => window.CTheme.setGlass(glass.value, false));
    glass.addEventListener('change', () => window.CTheme.setGlass(glass.value));
    $('glass-reset').addEventListener('click', () => {
        window.CTheme.setGlass(window.CTheme.GLASS_DEFAULT);
        glass.value = String(window.CTheme.glass());
    });

    const materials = ['liquid', 'frosted', 'solid'].map(value => $('material-' + value));
    const motionSwitch = $('reduced-motion');
    for (const radio of materials) radio.addEventListener('change', () => {
        if (radio.checked) window.CTheme.setMaterial(radio.value);
    });
    motionSwitch.addEventListener('change', () => window.CTheme.setReducedMotion(motionSwitch.checked));
    const meshSwitch = $('mesh');
    meshSwitch.addEventListener('change', () => window.CTheme.setMesh(meshSwitch.checked ? 'static' : 'flat'));
    function syncMesh({ mesh, meshLocked }) {
        // 视图过渡前 dataset 仍是旧值，直接读取刚选中的配色。
        const classic = ['neutral', 'paper', 'sage'].includes(window.CTheme.palette());
        meshSwitch.checked = mesh === 'static';
        meshSwitch.disabled = meshLocked || !classic;
        $('mesh-note').textContent = meshLocked ? '系统高对比度下，经典配色的画布固定为纯色。'
            : classic ? '关闭后，经典配色使用纯色背景。' : '当前使用天色主题，固定显示天空渐变；切回经典配色后生效。';
    }
    function syncAppearance(prefs) {
        syncMesh(prefs);
        const { material, locked, reduced, motionLocked } = prefs;
        for (const radio of materials) {
            radio.checked = radio.value === material;
            radio.disabled = locked;
        }
        const off = material === 'solid';
        glass.disabled = off;
        $('glass-reset').disabled = off;
        $('glass-off').hidden = !off;
        $('glass-note').hidden = off;
        $('glass-off').textContent = locked ? '系统已限制透明效果或启用高对比度，材质固定为实色，暂时无法调节透明度。'
            : off ? '当前使用实色。选择液态或磨砂后即可调节透明度。' : '';
        motionSwitch.checked = reduced;
        motionSwitch.disabled = motionLocked;
        $('motion-note').textContent = motionLocked ? '系统已关闭动画效果，应用会跟随系统减少动效。' : '减少滑动、回弹和数字翻转等效果。';
    }
    window.CTheme.onPreferences(syncAppearance);
    syncAppearance(window.CTheme.preferences());

    document.addEventListener('keydown',e => {
        if (Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')).some(el => el.getClientRects().length)) return;
        window.CCommands.dispatch(e,{ scene:'settings' });
    });
    loadConnection();
    loadSettings();
    loadModels();
    loadMobile();
})();
