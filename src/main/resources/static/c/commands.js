/* LG3: commands are registered once. Menus, shortcuts, help and toolbar buttons use the same ids. */
(function () {
    'use strict';
    const commands = new Map(), menus = new Map();
    let active = null;
    // Semantic group, icon token and search aliases remain available to all command consumers.
    const groups = {go:['导航','arrow'], theme:['外观','sun'], work:['作品','more'], media:['图片','image'],
        viewer:['看图器','image'], gallery:['图库','grid'], selection:['多选','check'], focus:['焦点','arrow'],
        sort:['排序','sort'], density:['密度','grid'], x:['X 收藏','inbox'], trash:['回收站','trash']};
    const aliases = {author:'gz',tags:'jbq',clearTags:'ycbq',copy:'fztp',save:'lcw',openIn:'dky',
        original:'yt',source:'ly',trash:'hsz',permanent:'yjsc',fit:'sy',actual:'ys',help:'kjj',sync:'tb'};

    function register(id, label, scenes, run, options = {}) {
        if (commands.has(id)) throw Error('Duplicate command: ' + id);
        const [prefix, name] = id.split('.'), [group,icon] = groups[prefix] || ['工具','more'];
        const command = { id, label, group, icon, kw: aliases[name] || name || prefix, scenes: scenes.split(' '), run, keys: [],
            visible: () => true, enabled: () => true, danger: false, confirmRequired: false, ...options };
        if (command.danger && !command.confirmRequired) throw Error('Missing confirmation: ' + id);
        command.key = command.keys[0] || '';
        commands.set(id, command);
        return command;
    }
    const available = (c, ctx) => !!c && c.scenes.includes(ctx.scene) && c.visible(ctx);
    const permitted = (c, ctx) => available(c, ctx) && c.enabled(ctx);
    const label = (c, ctx) => typeof c.label === 'function' ? c.label(ctx) : c.label;
    function execute(id, ctx) {
        const c = commands.get(id);
        if (!permitted(c, ctx) || typeof c.run !== 'function') return false;
        c.run(ctx);
        return true;
    }
    function defineMenu(name, ids) {
        if (menus.has(name)) throw Error('Duplicate menu: ' + name);
        for (const id of ids) if (id && !commands.has(id)) throw Error('Unknown menu command: ' + id);
        menus.set(name, ids);
    }
    function bind(button, id, context, paint = true) {
        if (!button) return;
        const c = commands.get(id);
        button.dataset.command = id;
        if (paint) button.textContent = label(c, context());
        button.addEventListener('click', () => execute(id, context()));
    }
    function keyOf(e) {
        if (e.altKey || e.metaKey && e.ctrlKey || e.isComposing || e.keyCode === 229) return '';
        const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
        const shift = e.shiftKey && !['?', '+'].includes(key) && (e.ctrlKey || e.metaKey || key.length > 1);
        return ((e.ctrlKey || e.metaKey) ? 'Ctrl+' : '') + (shift ? 'Shift+' : '') + key;
    }
    const typing = (el) => !!el?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
    const selectedText = () => !!String(window.getSelection?.() || '');
    function dispatch(e, ctx) {
        if (active || ctx.blocked || typing(e.target) || e.isComposing || e.keyCode === 229) return false;
        const key = keyOf(e);
        for (const c of commands.values()) {
            if (!c.keys.includes(key) || !permitted(c, ctx) || c.keyAllowed && !c.keyAllowed(ctx, e)) continue;
            if (e.repeat && c.confirmRequired) return false;
            e.preventDefault();
            c.run({ ...ctx, event: e });
            return true;
        }
        return false;
    }
    function close(restore = false) {
        if (!active) return false;
        const m = active;
        active = null;
        m.root.remove();
        m.anchor.setAttribute('aria-expanded', 'false');
        document.removeEventListener('mousedown', m.outside, true);
        window.removeEventListener?.('resize', m.reposition);
        document.removeEventListener('scroll', m.reposition, true);
        window.removeEventListener?.('blur', m.blur);
        if (restore && m.anchor.isConnected !== false) m.anchor.focus({ preventScroll: true });
        return true;
    }
    function open(name, anchor, ctx, point) {
        if (!anchor || !menus.has(name)) return;
        if (active?.anchor === anchor && !point) { close(true); return; }
        close(); window.CFilters?.closePicker(false,true);
        const root = document.createElement('div');
        root.className = 'sv-menu command-menu';
        root.setAttribute('role', 'menu');
        root.setAttribute('aria-label', name === 'display' ? '显示' : '作品操作');
        const m = { root, anchor, ctx, stack: [name], buttons: [], ix: 0 };
        function position() {
            if (anchor.isConnected === false) { close(); return; }
            const rect = anchor.getBoundingClientRect();
            const w = root.offsetWidth, h = root.offsetHeight;
            const x = point ? point.x : rect.left;
            const y = point ? point.y : rect.bottom + 4;
            root.style.left = Math.max(4, Math.min(x, (document.documentElement.clientWidth || window.innerWidth) - w - 4)) + 'px';
            root.style.top = Math.max(4, Math.min(y, window.innerHeight - h - 4)) + 'px';
        }
        function focus(i) {
            if (!m.buttons.length) return;
            m.ix = (i + m.buttons.length) % m.buttons.length;
            m.buttons[m.ix].focus({ preventScroll: true });
        }
        function back() {
            if (m.stack.length === 1) { close(true); return; }
            const previous = m.stack.pop();
            draw(previous);
        }
        function draw(returned, retainId) {
            root.textContent = '';
            m.buttons = [];
            function row(text, run, opt = {}) {
                const b = document.createElement('button');
                b.type = 'button'; b.tabIndex = -1; b.disabled = !!opt.disabled;
                b.setAttribute('role', opt.radio ? 'menuitemradio' : 'menuitem');
                if (opt.radio) b.setAttribute('aria-checked', String(opt.checked));
                if (opt.sub) b.setAttribute('aria-haspopup', 'menu');
                if (opt.id) b.dataset.command = opt.id;
                if (opt.danger) b.className = 'danger';
                b.textContent = text;
                if (opt.radio) {
                    const mark = document.createElement('span');
                    mark.className = 'command-check'; mark.setAttribute('aria-hidden','true');
                    mark.textContent = opt.checked ? '✓' : '';
                    b.prepend(mark);
                }
                if (opt.hint) { const k = document.createElement('kbd'); k.textContent = opt.hint; b.appendChild(k); }
                b.addEventListener('click', run);
                b.addEventListener('focus', () => { m.ix = m.buttons.indexOf(b); });
                root.appendChild(b);
                if (!b.disabled) m.buttons.push(b);
                return b;
            }
            if (m.stack.length > 1) row('‹ 返回', back);
            let preferred = null;
            for (const id of menus.get(m.stack[m.stack.length - 1])) {
                if (!id) { const hr = document.createElement('hr'); root.appendChild(hr); continue; }
                const c = commands.get(id);
                if (!available(c, ctx) || c.sub && !menus.get(c.sub)?.some(i => permitted(commands.get(i), ctx))) continue;
                const b = row(label(c, ctx), () => {
                    if (!permitted(c, ctx)) return;
                    if (c.sub) { m.stack.push(c.sub); draw(); }
                    else { close(true); execute(id, ctx); }
                }, { id, sub: c.sub, danger: c.danger, disabled: !c.enabled(ctx), radio: !!c.checked,
                    checked: c.checked?.(ctx), hint: c.sub ? '›' : (!c.nativeKey || native()) ? c.key : '' });
                if (!b.disabled && (c.id === retainId || (returned && c.sub === returned) || (name === 'display' && !preferred && c.checked?.(ctx)))) preferred = b;
            }
            position();
            focus(preferred ? m.buttons.indexOf(preferred) : m.stack.length > 1 && m.buttons.length > 1 ? 1 : 0);
        }
        root.addEventListener('keydown', e => {
            e.stopPropagation();
            if (e.key === 'Tab') { close(true); return; }
            if (e.key === 'Escape' || e.key === 'ArrowLeft') { e.preventDefault(); back(); return; }
            if (['Enter', ' ', 'ArrowRight'].includes(e.key)) {
                e.preventDefault();
                const b = m.buttons[m.ix];
                if (e.key !== 'ArrowRight' || b?.getAttribute('aria-haspopup') === 'menu') b?.click();
                return;
            }
            const ix = { Home: 0, End: m.buttons.length - 1, ArrowDown: m.ix + 1, ArrowUp: m.ix - 1 }[e.key];
            if (ix !== undefined) { e.preventDefault(); focus(ix); }
        });
        m.outside = e => { if (!root.contains(e.target) && !anchor.contains(e.target)) close(); };
        m.refresh = () => { const id = document.activeElement?.dataset?.command; draw(null,id); };
        m.reposition = position; m.blur = () => close();
        document.addEventListener('mousedown', m.outside, true);
        document.addEventListener('scroll', position, true);
        window.addEventListener?.('resize', position);
        window.addEventListener?.('blur', m.blur);
        active = m; anchor.setAttribute('aria-expanded', 'true'); document.body.appendChild(root); draw();
    }
    const native = () => !!window.iaDesktop;
    const views = [['1','图库','/c/'], ['2','X 收藏','/c/x.html'], ['3','回收站','/c/trash.html'], [',','设置','/c/settings.html']];
    const pages = 'gallery selection viewer x preview trash settings';
    for (const [key, title, url] of views) register('go.' + key, '前往' + title, pages,
        () => { location.href = url; }, { keys: ['Ctrl+' + key], visible: native, kw: 'q w' });
    register('theme', '切换浅色 / 深色', pages, () => document.getElementById('theme-toggle')?.click(),
        { keys: ['Ctrl+Shift+L'], visible: native, kw: 'q s' });
    function help(container, sections, base) {
        if (!container) return;
        container.textContent = '';
        const shown = sections.map(([scene,title]) => {
            const ctx = { ...base, scene };
            return {title, ctx, rows:[...commands.values()].filter(c => c.keys.length && available(c,ctx) && (!c.nativeKey || native()))};
        });
        const common = shown.length > 1 ? shown[0].rows.filter(c => shown.every(g => g.rows.includes(c))) : [];
        const groups = common.length ? [{ title:'通用', ctx:base, rows:common }, ...shown.map(g => ({...g, rows:g.rows.filter(c => !common.includes(c))}))] : shown;
        for (const {title,ctx,rows} of groups) {
            if (!rows.length) continue;
            const dl = document.createElement('dl'), header = document.createElement('dt');
            header.className = 'sc-group'; header.textContent = title; dl.appendChild(header);
            for (const c of rows) {
                const dt = document.createElement('dt'), k = document.createElement('kbd'), dd = document.createElement('dd');
                k.textContent = c.keys.join(' / '); dt.appendChild(k); dd.textContent = label(c, ctx);
                dl.appendChild(dt); dl.appendChild(dd);
            }
            container.appendChild(dl);
        }
    }
    register('page.help','快捷键','x preview trash settings',ctx => {
        if (document.querySelector('dialog[open]')) return;
        const origin = document.activeElement, dlg = document.createElement('dialog'), title = document.createElement('h2'),
            list = document.createElement('div'), done = document.createElement('button');
        dlg.className = 'sheet command-help'; dlg.setAttribute('aria-label','快捷键');
        title.textContent = '快捷键'; done.type = 'button'; done.textContent = '关闭'; list.className = 'shortcut-list';
        dlg.append(title,list,done); document.body.appendChild(dlg);
        const sections = ctx.scene === 'preview' || ctx.scene === 'x' ? [['x','X 收藏'],['preview','预览']]
            : [[ctx.scene,ctx.scene === 'trash' ? '回收站' : '设置']];
        help(list,sections,ctx); done.addEventListener('click',() => dlg.close());
        dlg.addEventListener('close',() => { dlg.remove(); if (origin?.isConnected) origin.focus(); });
        dlg.addEventListener('keydown',e => e.stopPropagation());
        dlg.showModal(); done.focus();
    }, { keys:['?'], kw:'kjj' });
    window.CCommands = { register, defineMenu, execute, bind, dispatch, open, close, help, typing, selectedText,
        refresh: ctx => { if (active?.ctx === ctx) active.refresh(); }, isOpen: () => !!active, commands, menus };
})();
