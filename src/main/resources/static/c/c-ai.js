/*
 * 看图器信息栏里的 AI 画面文字翻译：按作品图序分组展示每页文字卡片（短注、简体中文译文、原文）与简短画面说明。
 *
 * 只有用户点击“翻译画面文字”才发送静态图片到 Google Gemini。
 * 结果不写入数据库，只在当前应用会话内按作品保留。
 */
(function () {
    'use strict';

    const el = (tag, cls, text) => {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = text;
        return node;
    };

    /*
     * id → { status: 'loading' | 'ready' | 'error', result, failure }
     * failure 是服务端的结构化错误（code / message / retryable / openSettings / fallbackModel 与技术字段）；
     * 页面只按 code 与两个布尔值决定怎么引导，不再匹配中文提示
     */
    const sessions = new Map();
    /*
     * 思考态（V2）：状态文字扫过一道单色流光（样式里的 background-clip: text），并按阶段轮换提示；
     * 换提示时旧字上移、新字从下方浮现，各带 2px 模糊（CMotion.swapLine）。只是提示，不代表服务端真实进度
     */
    const STAGES = ['正在读取画面文字…', '正在定位对白、旁白和拟声词…', '正在翻译成简体中文…', '正在校对语气与断句…'];
    const STAGE_MS = 1800;
    const enabled = () => !(window.UiCapabilities && window.UiCapabilities.aiAnalysis === false);

    const LOCAL_FAILURE = { code: 'LOCAL_UNREACHABLE', message: '无法连接到本地图库服务', retryable: true };

    async function analyze(id, rerender, useFallback = false) {
        const existing = sessions.get(id);
        if (existing && existing.status === 'loading') return;
        const session = { status: 'loading', stage: 0, line: null };
        sessions.set(id, session);
        // 阶段提示走到最后一条就停在那里；信息栏重画时换成新的那一行继续
        session.ticker = setInterval(() => {
            if (session.stage >= STAGES.length - 1) { clearInterval(session.ticker); return; }
            session.stage++;
            if (session.line) window.CMotion.swapLine(session.line, STAGES[session.stage]);
        }, STAGE_MS);
        rerender();
        try {
            const query = useFallback ? '?useFallback=true' : '';
            const response = await fetch(`/api/illustrations/${encodeURIComponent(id)}/ai-analysis${query}`, {
                method: 'POST', headers: { Accept: 'application/json' }, cache: 'no-store'
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok) {
                session.status = 'error';
                session.failure = {
                    ...body,
                    code: typeof body.code === 'string' ? body.code : 'UPSTREAM_ERROR',
                    message: body.message || `翻译没有完成（${response.status}）`,
                    retryable: typeof body.retryable === 'boolean' ? body.retryable : response.status >= 500
                };
            } else {
                session.status = 'ready';
                session.result = body;
                session.fresh = true; // 结果刚到：这一次渲染时卡片依次浮现（之后重画信息栏不再播放）
            }
        } catch (e) {
            session.status = 'error';
            session.failure = LOCAL_FAILURE;
        }
        clearInterval(session.ticker);
        session.line = null;
        rerender();
    }

    // 可复制的技术详情：只列服务端给出的已校验字段（不含 Key、图片或 Google 原文）
    function technicalText(failure) {
        const lines = [`code: ${failure.code}`];
        if (failure.model) lines.push(`model: ${failure.model}`);
        if (failure.httpStatus != null) lines.push(`googleHttp: ${failure.httpStatus}${failure.googleStatus ? ` ${failure.googleStatus}` : ''}`);
        else if (failure.googleStatus) lines.push(`googleStatus: ${failure.googleStatus}`);
        if (failure.googleReason) lines.push(`googleReason: ${failure.googleReason}`);
        if (failure.retryAfterSeconds != null) lines.push(`retryAfterSeconds: ${failure.retryAfterSeconds}`);
        if (failure.attempts) lines.push(`attempts: ${failure.attempts}`);
        if (Array.isArray(failure.triedModels) && failure.triedModels.length) lines.push(`triedModels: ${failure.triedModels.join(' → ')}`);
        lines.push(`message: ${failure.message}`);
        return lines.join('\n');
    }

    function renderTechnical(section, failure) {
        const details = section.appendChild(el('details', 'ai-tech'));
        details.appendChild(el('summary', null, '技术详情'));
        const text = technicalText(failure);
        details.appendChild(el('pre', null, text));
        const copy = details.appendChild(el('button', 'link ai-copy', '复制'));
        copy.type = 'button';
        copy.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(text);
                copy.textContent = '已复制';
            } catch (e) {
                copy.textContent = '没能复制，请手动选中';
            }
        });
    }

    // 结果来自重试或备用模型时注明实际模型与请求次数（每次请求都可能计费）；一次成功不加注
    function resultMeta(result) {
        const attempts = Number(result.attempts) || 1;
        if (result.fallbackUsed) return `主模型暂不可用，这次由备用模型 ${result.model} 完成，共请求 ${attempts} 次。`;
        if (attempts > 1) return `由 ${result.model} 在重试后完成，共请求 ${attempts} 次。`;
        return null;
    }

    function buildGroups(result) {
        const pages = Array.isArray(result.pages) ? result.pages : [];
        const analyzed = Array.isArray(result.analyzedAssets) ? result.analyzedAssets : [];
        const skipped = Array.isArray(result.skippedAssets) ? result.skippedAssets : [];
        if (analyzed.length === pages.length && analyzed.length > 0) {
            const items = pages.map((page, i) => ({
                pos: Number.isFinite(Number(analyzed[i].position)) ? Number(analyzed[i].position) : page.index,
                page
            }));
            skipped.forEach((media) => items.push({ pos: Number(media.position) || 0, skipped: media }));
            items.sort((a, b) => a.pos - b.pos);
            return { items, trailingSkippedCount: 0 };
        }
        const items = pages.map((page) => ({ pos: page.index, page }));
        items.sort((a, b) => a.pos - b.pos);
        return { items, trailingSkippedCount: skipped.length };
    }

    function renderCard(text) {
        const card = el('div', 'ai-card');
        const note = typeof text.note === 'string' ? text.note.trim() : '';
        const translation = typeof text.translation === 'string' ? text.translation : '';
        const source = typeof text.source === 'string' ? text.source : '';
        if (note) card.appendChild(el('p', 'ai-card-note', note));
        const primary = translation || source;
        if (primary) card.appendChild(el('p', 'ai-card-tr', primary));
        if (source && translation && source.trim() !== translation.trim()) {
            card.appendChild(el('p', 'ai-card-src', source));
        }
        return card;
    }

    function renderResult(box, result) {
        const { items, trailingSkippedCount } = buildGroups(result);
        let order = 0;
        const multiPage = items.length > 1;
        items.forEach((item) => {
            const group = el('div', 'ai-group');
            if (multiPage) group.appendChild(el('h4', 'ai-page-title', `第 ${item.pos} 页`));
            if (item.skipped) {
                group.appendChild(el('p', 'ai-note', '动图或视频未参与翻译。'));
            } else {
                const texts = Array.isArray(item.page.texts) ? item.page.texts : [];
                if (texts.length) {
                    const cards = el('div', 'ai-cards');
                    texts.forEach((t) => {
                        const card = cards.appendChild(renderCard(t));
                        if (card.style && card.style.setProperty) card.style.setProperty('--i', String(Math.min(order++, 8)));
                    });
                    group.appendChild(cards);
                } else {
                    group.appendChild(el('p', 'ai-empty', '未发现可翻译文字'));
                }
                if (item.page.description) {
                    group.appendChild(el('p', 'ai-desc', item.page.description));
                }
            }
            box.appendChild(group);
        });
        if (trailingSkippedCount > 0) {
            box.appendChild(el('p', 'ai-note', `有 ${trailingSkippedCount} 个动图或视频未参与翻译。`));
        }
    }

    // 把 AI 分区加到信息栏末尾；rerender 由看图器提供，在异步结果回来时重画信息栏
    function attach(box, work, rerender) {
        if (!enabled()) return;
        const section = el('section', 'ai-section');
        section.appendChild(el('h3', null, 'AI 翻译'));
        const session = sessions.get(work.id);
        const start = (label, useFallback = false) => {
            const button = el('button', 'btn', label);
            button.type = 'button';
            button.addEventListener('click', () => analyze(work.id, rerender, useFallback));
            return button;
        };
        const settingsLink = (label) => {
            const link = el('a', 'link', label);
            link.href = '/c/settings.html#ai';
            return link;
        };
        if (!session) {
            section.appendChild(el('p', 'ai-note',
                '识别并翻译图中的对白、旁白和拟声词。点击后静态图会上传到 Google Gemini；是否计费取决于 Key 所属项目。'));
            section.appendChild(start('翻译画面文字'));
        } else if (session.status === 'loading') {
            const status = section.appendChild(el('div', 'ai-status'));
            status.setAttribute('role', 'status');
            status.appendChild(el('span', 'ai-spin')).setAttribute('aria-hidden', 'true');
            session.line = status.appendChild(el('span', 'ai-line'));
            session.line.appendChild(el('span', null, STAGES[session.stage]));
            // 三行长短不一的静态骨架先占住卡片的位置（慢的时候才出现，不闪烁、不扫光；流光只在上面那行字上）
            const skeleton = section.appendChild(el('div', 'ai-skeleton'));
            skeleton.setAttribute('aria-hidden', 'true');
            for (let i = 0; i < 3; i++) skeleton.appendChild(el('span'));
        } else if (session.status === 'error') {
            const failure = session.failure;
            if (failure.code === 'KEY_MISSING') {
                section.appendChild(el('p', 'ai-note', '还没有填写 Gemini API Key。'));
                section.appendChild(settingsLink('到设置中填写'));
            } else {
                section.appendChild(el('p', 'ai-error', failure.message));
                if (failure.code === 'AI_SAFETY_BLOCKED') {
                    section.appendChild(el('p', 'ai-note', '这件作品的图片被 Google 判定为不适合分析，可以继续查看原图。'));
                }
                if (failure.retryable) section.appendChild(start('重试'));
                if (failure.fallbackModel) section.appendChild(start('用备用模型重试', true));
                if (failure.openSettings) section.appendChild(settingsLink('打开设置'));
                if (failure.code !== 'LOCAL_UNREACHABLE') renderTechnical(section, failure);
            }
        } else {
            if (session.fresh) { section.className += ' is-arriving'; session.fresh = false; }
            renderResult(section, session.result);
            const meta = resultMeta(session.result);
            if (meta) section.appendChild(el('p', 'ai-meta', meta));
            section.appendChild(el('p', 'ai-note', 'AI 的结果可能有误，尤其是看不清的文字。关闭应用后不保留。'));
        }
        box.appendChild(section);
    }

    window.CAi = { attach };
})();
