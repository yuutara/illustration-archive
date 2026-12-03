/* 设置 · 数据目录空间占用（只读，仅桌面版） */
(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const POLL_MILLIS = 1000;
    const PROGRESS_DELAY_MILLIS = 200;

    const PART_ORDER = [
        'ORIGINALS',
        'THUMBNAILS',
        'DATABASE',
        'TRASH',
        'UPGRADE_BACKUPS',
        'RECOVERY',
        'OTHER'
    ];

    let lastSnapshot = null;
    let lastResult = null;
    let pollTimer = 0;
    let progressTimer = 0;
    let progressRevealed = false;
    let stopped = false;

    function formatBytes(bytes) {
        if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
        if (bytes < 1024 * 1024) {
            const kb = Math.max(1, Math.round(bytes / 1024));
            return kb >= 1024 ? '1.0 MB' : `${kb} KB`;
        }
        const mb = bytes / (1024 * 1024);
        if (mb < 1024) {
            return mb >= 1023.95 ? '1.00 GB' : (mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`);
        }
        const gb = bytes / (1024 * 1024 * 1024);
        if (gb >= 100) return `${Math.round(gb)} GB`;
        if (gb >= 10) return `${gb.toFixed(1)} GB`;
        return `${gb.toFixed(2)} GB`;
    }

    function formatFinishedAt(iso, now = new Date()) {
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return '统计完成';
        const two = (n) => String(n).padStart(2, '0');
        const hm = `${two(date.getHours())}:${two(date.getMinutes())}`;
        if (date.getFullYear() === now.getFullYear()
                && date.getMonth() === now.getMonth()
                && date.getDate() === now.getDate()) {
            return `统计于 ${hm}`;
        }
        const md = `${two(date.getMonth() + 1)}-${two(date.getDate())}`;
        if (date.getFullYear() === now.getFullYear()) {
            return `统计于 ${md} ${hm}`;
        }
        return `统计于 ${date.getFullYear()}-${md} ${hm}`;
    }

    function failureReason(code) {
        switch (code) {
            case 'ACCESS_DENIED': return '没有读取数据文件夹的权限';
            case 'NOT_FOUND': return '找不到数据文件夹';
            case 'IO': return '读取数据文件夹时出错';
            default: return '无法读取数据文件夹';
        }
    }

    function el(tag, cls, text) {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = text;
        return node;
    }

    function toast(text) {
        const node = $('toast');
        if (node && window.CMotion && typeof window.CMotion.toast === 'function') {
            window.CMotion.toast(node, text, 3200);
        }
    }

    async function send(url, method, body) {
        const response = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        if (!response.ok) {
            const failure = await response.json().catch(() => ({}));
            const error = new Error(failure.message || `HTTP ${response.status}`);
            error.status = response.status;
            throw error;
        }
        return response.status === 204 ? null : response.json();
    }

    function clearPollTimer() {
        if (pollTimer) {
            clearTimeout(pollTimer);
            pollTimer = 0;
        }
    }

    function clearProgressTimer() {
        if (progressTimer) {
            clearTimeout(progressTimer);
            progressTimer = 0;
        }
        progressRevealed = false;
    }

    function setActiveSegment(partKey) {
        const bar = $('usage-bar');
        if (!bar) return;
        if (bar.classList) bar.classList.toggle('is-hovering', !!partKey);
        for (const seg of bar.children) {
            const active = !!partKey && seg.dataset && seg.dataset.part === partKey;
            if (seg.classList) seg.classList.toggle('is-active', active);
        }
    }

    async function openSubfolder(folder) {
        try {
            const result = await send('/api/desktop/open-data-folder', 'POST', { folder });
            if (!result || !result.opened) toast('没能打开文件夹，请手动访问上面的路径');
        } catch (e) {
            if (e.status === 503) {
                stopPolling();
                return;
            }
            toast(e.message);
        }
    }

    function buildRow(part) {
        const row = el('li', 'usage-row');
        row.dataset.part = part.key;

        const swatch = el('span', 'usage-swatch');
        swatch.dataset.part = part.key;
        swatch.setAttribute('aria-hidden', 'true');
        row.appendChild(swatch);

        const name = el('span', 'usage-name');
        let action = null;
        switch (part.key) {
            case 'ORIGINALS':
                name.appendChild(el('span', 'usage-label', '原图'));
                break;
            case 'THUMBNAILS':
                name.appendChild(el('span', 'usage-label', '缩略图'));
                break;
            case 'DATABASE':
                name.appendChild(el('span', 'usage-label', '数据库'));
                break;
            case 'TRASH': {
                name.appendChild(el('span', 'usage-label', '回收站'));
                const works = typeof part.works === 'number' ? part.works : 0;
                name.appendChild(el('span', 'usage-sub', works > 0 ? `${works} 件 · 清空后可释放` : '清空后可释放'));
                action = el('a', 'link usage-action', '去回收站');
                action.href = '/c/trash.html';
                break;
            }
            case 'UPGRADE_BACKUPS':
                name.appendChild(el('span', 'usage-label', '升级前备份'));
                action = el('button', 'link usage-action', '在文件夹中显示');
                action.type = 'button';
                action.addEventListener('click', () => openSubfolder('backups'));
                break;
            case 'RECOVERY':
                name.appendChild(el('span', 'usage-label', '恢复留存'));
                action = el('button', 'link usage-action', '在文件夹中显示');
                action.type = 'button';
                action.addEventListener('click', () => openSubfolder('recovery'));
                break;
            case 'OTHER':
                name.appendChild(el('span', 'usage-label', '其他'));
                name.appendChild(el('span', 'usage-sub usage-sub-inline', '（运行缓存、日志、设置）'));
                break;
            default:
                name.appendChild(el('span', 'usage-label', part.key));
                break;
        }
        row.appendChild(name);
        row.appendChild(el('span', 'usage-size', formatBytes(part.bytes)));
        if (action) row.appendChild(action);

        row.addEventListener('mouseenter', () => setActiveSegment(part.key));
        row.addEventListener('mouseleave', () => setActiveSegment(null));
        row.addEventListener('focusin', () => setActiveSegment(part.key));
        row.addEventListener('focusout', () => setActiveSegment(null));
        return row;
    }

    function partMap(parts) {
        const map = new Map();
        if (Array.isArray(parts)) {
            parts.forEach((p) => { if (p && p.key) map.set(p.key, p); });
        }
        return PART_ORDER.map((key) => map.get(key) || { key, bytes: 0, works: key === 'TRASH' ? 0 : undefined });
    }

    function renderDisk(disk) {
        const line = $('usage-disk');
        const warn = $('usage-disk-warn');
        if (!disk) {
            line.hidden = true;
            warn.hidden = true;
            line.textContent = '';
            warn.textContent = '';
            if (line.classList) line.classList.remove('is-low');
            return;
        }
        const rootPart = disk.root ? `${disk.root} ` : '';
        line.textContent = `所在磁盘 ${rootPart}剩余 ${formatBytes(disk.usableBytes)}，共 ${formatBytes(disk.totalBytes)}`;
        line.hidden = false;
        if (line.classList) line.classList.toggle('is-low', !!disk.low);
        warn.hidden = !disk.low;
        warn.textContent = disk.low ? '剩余空间少于图库大小，下次升级前的自动备份或从备份恢复可能放不下。' : '';
    }

    function renderResult(result, running) {
        const parts = partMap(result.parts);
        const byKey = new Map(parts.map((p) => [p.key, p]));

        $('usage-head').hidden = false;
        $('usage-total').textContent = (result.unreadable > 0 ? '约 ' : '') + formatBytes(result.totalBytes);
        $('usage-time').textContent = running ? '正在更新…' : formatFinishedAt(result.finishedAt);
        $('usage-sep').hidden = running;
        $('usage-refresh').hidden = running;
        $('usage-refresh').disabled = running;

        const bar = $('usage-bar');
        const positive = parts.filter((p) => p.bytes > 0);
        if (result.totalBytes > 0 && positive.length > 0) {
            bar.replaceChildren(...positive.map((p) => {
                const seg = el('span', 'usage-seg');
                seg.dataset.part = p.key;
                seg.style.flexGrow = String(p.bytes);
                return seg;
            }));
            bar.hidden = false;
        } else {
            bar.replaceChildren();
            bar.hidden = true;
        }

        const visibleRows = parts.filter((p) => p.key === 'ORIGINALS' || p.bytes > 0);
        const list = $('usage-list');
        list.replaceChildren(...visibleRows.map(buildRow));
        list.hidden = visibleRows.length === 0;

        const orig = byKey.get('ORIGINALS').bytes;
        const thumb = byKey.get('THUMBNAILS').bytes;
        const trash = byKey.get('TRASH').bytes;
        const trashWorks = byKey.get('TRASH').works || 0;
        const backups = byKey.get('UPGRADE_BACKUPS').bytes;
        const recovery = byKey.get('RECOVERY').bytes;

        $('usage-empty').hidden = !(orig === 0 && thumb === 0 && trash === 0 && trashWorks === 0);
        $('usage-unreadable').hidden = !(result.unreadable > 0);
        $('usage-unreadable').textContent = result.unreadable > 0
            ? `有 ${result.unreadable} 个文件读不到（可能正被其他程序占用，或没有读取权限），实际占用可能略大。`
            : '';
        $('usage-safety').hidden = !(backups > 0 || recovery > 0);
    }

    function hideResultArea() {
        $('usage-head').hidden = true;
        $('usage-bar').hidden = true;
        $('usage-bar').replaceChildren();
        $('usage-list').hidden = true;
        $('usage-list').replaceChildren();
        $('usage-empty').hidden = true;
        $('usage-unreadable').hidden = true;
        $('usage-safety').hidden = true;
    }

    function schedulePoll() {
        clearPollTimer();
        if (stopped || document.hidden || !lastSnapshot || lastSnapshot.state !== 'RUNNING') return;
        pollTimer = setTimeout(poll, POLL_MILLIS);
    }

    function stopPolling() {
        stopped = true;
        clearPollTimer();
        clearProgressTimer();
    }

    function render(snapshot) {
        lastSnapshot = snapshot;
        if (snapshot && snapshot.result) {
            lastResult = snapshot.result;
        }
        const result = snapshot && snapshot.result ? snapshot.result : null;
        const state = snapshot ? snapshot.state : 'IDLE';
        const running = state === 'RUNNING';
        const firstScan = running && !result;

        renderDisk(snapshot ? snapshot.disk : null);

        if (firstScan) {
            clearPollTimer();
            hideResultArea();
            $('usage-error-row').hidden = true;
            $('usage-loading').hidden = false;
            $('usage-loading-title').textContent = '正在统计占用…';
            $('usage-scanned').textContent = `已读取 ${snapshot.scannedFiles || 0} 个文件`;
            if (!progressRevealed && !progressTimer) {
                $('usage-progress').hidden = true;
                $('usage-scanned').hidden = true;
                progressTimer = setTimeout(() => {
                    progressTimer = 0;
                    progressRevealed = true;
                    if (lastSnapshot && lastSnapshot.state === 'RUNNING' && !lastSnapshot.result) {
                        $('usage-progress').hidden = false;
                        $('usage-scanned').hidden = false;
                    }
                }, PROGRESS_DELAY_MILLIS);
            } else if (progressRevealed) {
                $('usage-progress').hidden = false;
                $('usage-scanned').hidden = false;
            }
            schedulePoll();
            return;
        }

        clearProgressTimer();
        $('usage-loading').hidden = true;
        $('usage-progress').hidden = true;
        $('usage-scanned').hidden = true;

        if (result) {
            renderResult(result, running);
        } else {
            hideResultArea();
        }

        if (state === 'FAILED') {
            const reason = failureReason(snapshot.failure);
            $('usage-error-row').hidden = false;
            $('usage-error').textContent = result
                ? `最近一次没统计成功（${reason}），下面仍是上次的结果。可以重新统计。`
                : `没能统计占用：${reason}。可以重新统计。`;
            $('usage-retry').hidden = !!result;
        } else {
            $('usage-error-row').hidden = true;
            $('usage-error').textContent = '';
            $('usage-retry').hidden = true;
        }

        if (running) {
            schedulePoll();
        } else {
            clearPollTimer();
        }
    }

    function renderRequestFailure() {
        render({
            state: 'FAILED',
            scannedFiles: 0,
            failure: 'IO',
            disk: lastSnapshot ? lastSnapshot.disk : null,
            result: lastResult
        });
    }

    async function poll() {
        if (stopped) return;
        try {
            const snapshot = await send('/api/desktop/storage-usage', 'GET');
            if (!stopped) render(snapshot);
        } catch (e) {
            if (e.status === 503) {
                stopPolling();
                return;
            }
            if (e.status === 404) {
                stopPolling();
                $('usage-card').hidden = true;
                return;
            }
            renderRequestFailure();
        }
    }

    async function triggerScan(force) {
        if (force) stopped = false;
        if (stopped) return;
        try {
            const snapshot = await send('/api/desktop/storage-usage/scan', 'POST', { force });
            if (!stopped) render(snapshot);
        } catch (e) {
            if (e.status === 503) {
                stopPolling();
                return;
            }
            if (e.status === 404) {
                stopPolling();
                $('usage-card').hidden = true;
                return;
            }
            renderRequestFailure();
        }
    }

    async function init() {
        const card = $('usage-card');
        if (!card) return;
        try {
            const snapshot = await send('/api/desktop/storage-usage', 'GET');
            render(snapshot);
        } catch (e) {
            if (e.status === 404) {
                stopPolling();
                card.hidden = true;
                return;
            }
            if (e.status === 503) {
                stopPolling();
                return;
            }
            renderRequestFailure();
            return;
        }
        await triggerScan(false);
    }

    $('usage-refresh').addEventListener('click', () => triggerScan(true));
    $('usage-retry').addEventListener('click', () => triggerScan(true));

    if (document.addEventListener) {
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                clearPollTimer();
            } else if (!stopped && lastSnapshot && lastSnapshot.state === 'RUNNING') {
                poll();
            }
        });
    }

    init();
})();
