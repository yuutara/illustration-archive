/*
 * 玻璃方向原型：离线合成作品（不读任何真实图库）、方向 / 场景 / 深浅 / 配色 / 滑块切换。
 * 深浅、配色和“现状”的滑块直接调正式的 window.CTheme，所以现状 = 正式配方；方向 A / B / C 另按自己的模型写 --pg-*。
 */
(function () {
    'use strict';
    const root = document.documentElement;
    const $ = (s) => document.querySelector(s);
    const LS = { dir: 'pg-glass-dir', scene: 'pg-glass-scene', hot: 'pg-glass-hot' };
    const read = (k, d) => { try { return localStorage.getItem(k) || d; } catch (e) { return d; } };
    const save = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* 无存储 */ } };

    /* ===================== 合成作品 ===================== */
    function mulberry32(a) {
        return function () {
            a |= 0; a = a + 0x6D2B79F5 | 0;
            let t = Math.imul(a ^ a >>> 15, 1 | a);
            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
    }
    const PALS = [
        ['#f6d6c8', '#f2a490', '#e86f6f', '#6c4a7d', '#2e2a4f'],
        ['#dff3f7', '#a6dbe8', '#5fb4cf', '#2f6f9a', '#173a5c'],
        ['#fbf3dc', '#f5d28a', '#e9a23b', '#7a8b3e', '#2f4a2a'],
        ['#f3e9f7', '#d9b8ea', '#a77ad0', '#5b3d8f', '#231a3d'],
        ['#fff6f2', '#ffc8d6', '#ff8fab', '#3b5ba5', '#1c1f3a'],
        ['#eef1ea', '#c9d6c0', '#8fa98a', '#4f6b56', '#1f2b25'],
        ['#fdf0e6', '#f7c59f', '#2a9d8f', '#264653', '#e76f51']
    ];
    const STYLES = ['scene', 'night', 'line', 'portrait', 'scene', 'pattern', 'line'];

    function drawArt(seed, w, h, forceStyle) {
        const r = mulberry32(seed * 9973 + 17);
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const g = c.getContext('2d');
        const pal = PALS[Math.floor(r() * PALS.length)];
        const style = forceStyle || STYLES[Math.floor(r() * STYLES.length)];
        const P = (i) => pal[i % pal.length];
        const lin = (y0, y1, stops) => { const L = g.createLinearGradient(0, y0, 0, y1); stops.forEach((s, i) => L.addColorStop(i / (stops.length - 1), s)); return L; };

        if (style === 'line') {
            g.fillStyle = '#fbfbf9'; g.fillRect(0, 0, w, h);
            for (let i = 0; i < 5; i++) { // 平涂色块
                g.fillStyle = P(1 + Math.floor(r() * 3)) + 'cc';
                g.beginPath(); g.ellipse(r() * w, r() * h, w * (.08 + r() * .18), h * (.05 + r() * .12), r() * 3, 0, 7); g.fill();
            }
            g.strokeStyle = '#1b1b1d'; g.lineCap = 'round';
            for (let i = 0; i < 26; i++) { // 墨线
                g.lineWidth = .8 + r() * 2.6;
                g.beginPath(); g.moveTo(r() * w, r() * h);
                g.bezierCurveTo(r() * w, r() * h, r() * w, r() * h, r() * w, r() * h); g.stroke();
            }
            g.lineWidth = .6; // 网点 / 排线
            for (let i = 0; i < 140; i++) { const x = r() * w, y = r() * h; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 10 + r() * 14, y + 6); g.stroke(); }
            return c;
        }
        if (style === 'night') {
            g.fillStyle = lin(0, h, ['#0b1030', P(4), P(3)]); g.fillRect(0, 0, w, h);
            g.fillStyle = '#fff';
            for (let i = 0; i < 160; i++) { g.globalAlpha = .3 + r() * .7; g.fillRect(r() * w, r() * h * .7, 1 + r() * 1.5, 1 + r() * 1.5); }
            g.globalAlpha = 1;
            const mx = w * (.2 + r() * .6), my = h * (.15 + r() * .2), mr = w * (.08 + r() * .06);
            const halo = g.createRadialGradient(mx, my, 0, mx, my, mr * 4); halo.addColorStop(0, 'rgba(255,240,210,.55)'); halo.addColorStop(1, 'rgba(255,240,210,0)');
            g.fillStyle = halo; g.fillRect(0, 0, w, h);
            g.fillStyle = '#fff6df'; g.beginPath(); g.arc(mx, my, mr, 0, 7); g.fill();
            let x = 0; // 城市剪影 + 灯窗
            while (x < w) {
                const bw = 14 + r() * 40, bh = h * (.12 + r() * .3);
                g.fillStyle = '#070a1c'; g.fillRect(x, h - bh, bw, bh);
                g.fillStyle = '#ffd27a';
                for (let wy = h - bh + 6; wy < h - 4; wy += 8) for (let wx = x + 4; wx < x + bw - 4; wx += 7) if (r() < .28) g.fillRect(wx, wy, 3, 4);
                x += bw + 2;
            }
            return c;
        }
        if (style === 'pattern') {
            g.fillStyle = P(0); g.fillRect(0, 0, w, h);
            const n = 4 + Math.floor(r() * 4), cell = w / n;
            for (let i = 0; i < n; i++) for (let j = 0; j < Math.ceil(h / cell); j++) {
                g.fillStyle = P(1 + Math.floor(r() * 4));
                const x = i * cell, y = j * cell, k = r();
                g.beginPath();
                if (k < .33) g.arc(x + cell / 2, y + cell / 2, cell * .42, 0, 7);
                else if (k < .66) { g.moveTo(x, y + cell); g.lineTo(x + cell / 2, y); g.lineTo(x + cell, y + cell); }
                else g.rect(x + cell * .1, y + cell * .1, cell * .8, cell * .8);
                g.fill();
            }
            return c;
        }
        // scene / portrait：天空、太阳、山丘、人物剪影、草叶细节
        g.fillStyle = lin(0, h, [P(0), P(1), P(2)]); g.fillRect(0, 0, w, h);
        const sx = w * (.2 + r() * .6), sy = h * (.2 + r() * .25), sr = w * (.1 + r() * .1);
        const sun = g.createRadialGradient(sx, sy, 0, sx, sy, sr * 3); sun.addColorStop(0, 'rgba(255,255,240,.95)'); sun.addColorStop(.3, 'rgba(255,250,220,.5)'); sun.addColorStop(1, 'rgba(255,250,220,0)');
        g.fillStyle = sun; g.fillRect(0, 0, w, h);
        for (let k = 0; k < 3; k++) {
            g.fillStyle = P(2 + k); g.beginPath(); g.moveTo(0, h);
            const base = h * (.55 + k * .14), amp = h * (.05 + r() * .06), f = 1 + r() * 2, ph = r() * 6;
            for (let x = 0; x <= w; x += 6) g.lineTo(x, base + Math.sin(x / w * Math.PI * f + ph) * amp);
            g.lineTo(w, h); g.fill();
        }
        if (style === 'portrait') {
            const cx = w * (.35 + r() * .3), cy = h * .55, hr = w * .2;
            g.fillStyle = P(4); g.beginPath(); g.ellipse(cx, cy + hr * 2.2, hr * 1.5, hr * 1.4, 0, 0, 7); g.fill();
            g.fillStyle = '#f5dccb'; g.beginPath(); g.arc(cx, cy, hr, 0, 7); g.fill();
            g.strokeStyle = P(3); g.lineWidth = 2;
            for (let i = 0; i < 70; i++) { // 发丝
                const a = Math.PI + r() * Math.PI; g.beginPath(); g.moveTo(cx + Math.cos(a) * hr * .9, cy + Math.sin(a) * hr * .9);
                g.quadraticCurveTo(cx + Math.cos(a) * hr * 1.6, cy + Math.sin(a) * hr * .4, cx + Math.cos(a) * hr * (1.2 + r()), cy + hr * (1 + r() * 1.5)); g.stroke();
            }
        }
        g.strokeStyle = P(4); g.globalAlpha = .55; g.lineWidth = 1;
        for (let i = 0; i < 220; i++) { const x = r() * w, y = h * (.75 + r() * .25); g.beginPath(); g.moveTo(x, y); g.lineTo(x + (r() - .5) * 6, y - 6 - r() * 14); g.stroke(); }
        g.globalAlpha = 1;
        return c;
    }
    function toneOf(canvas) {
        const t = document.createElement('canvas'); t.width = t.height = 8;
        const g = t.getContext('2d'); g.drawImage(canvas, 0, 0, 8, 8);
        const d = g.getImageData(0, 0, 8, 8).data; let R = 0, G = 0, B = 0;
        for (let i = 0; i < d.length; i += 4) { R += d[i]; G += d[i + 1]; B += d[i + 2]; }
        const n = d.length / 4;
        return `rgb(${Math.round(R / n)} ${Math.round(G / n)} ${Math.round(B / n)})`;
    }

    const RATIOS = [1.33, 0.75, 1.41, 1, 0.7, 1.5, 1.25, 0.8, 1.78, 1.41];
    const NAMES = ['三月', 'ほしの', 'Rin', '夏の終わり', '小町', 'mizu', '青嵐', 'Kaede', '夕凪', '七瀬', 'tsuki', '白昼'];
    function buildWall(hot) {
        const wall = $('#wall'); wall.textContent = '';
        for (let i = 0; i < 44; i++) {
            const ratio = RATIOS[i % RATIOS.length], w = 300, h = Math.round(w * ratio);
            const c = drawArt(i + 1, w, h, hot ? 'line' : null);
            const fig = document.createElement('figure'); fig.className = 'piece';
            if ([3, 7, 8].includes(i)) fig.classList.add('is-selected');
            const img = new Image(); img.src = c.toDataURL('image/jpeg', .86); img.width = w; img.height = h; img.alt = '';
            fig.append(img);
            if (i % 3 === 0) { const m = document.createElement('span'); m.className = 'mark'; m.textContent = String(2 + (i % 5)); fig.append(m); }
            if (fig.classList.contains('is-selected')) { const k = document.createElement('span'); k.className = 'piece-check'; k.textContent = '✓'; fig.append(k); }
            if (i === 4 || i === 13) { const e = document.createElement('span'); e.className = 'piece-edit'; e.textContent = '✎ 编辑'; fig.append(e); }
            const cap = document.createElement('figcaption'); cap.className = 'piece-cap'; cap.textContent = NAMES[i % NAMES.length]; fig.append(cap);
            wall.append(fig);
        }
    }
    function buildViewerArt(hot) {
        const c = drawArt(hot ? 5 : 4, 900, 1270, hot ? 'line' : 'portrait');
        const url = c.toDataURL('image/jpeg', .9);
        $('#v-img').src = url;
        root.style.setProperty('--tone', toneOf(c));
        root.style.setProperty('--art-url', `url("${url}")`);
    }

    /* ===================== 颗粒 ===================== */
    function noise(alpha) {
        const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/><feComponentTransfer><feFuncA type='table' tableValues='0 ${alpha}'/></feComponentTransfer></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>`;
        return `url("data:image/svg+xml,${svg.replace(/"/g, "'").replace(/</g, '%3C').replace(/>/g, '%3E')}")`;
    }

    /* ===================== 各方向的滑块模型（0 / 50 / 100 三点，两段直线） ===================== */
    const lerp3 = (p, k) => (k <= .5 ? p[0] + (p[1] - p[0]) * (k / .5) : p[1] + (p[2] - p[1]) * ((k - .5) / .5));
    const MODELS = {
        a: {
            note: 'A 清透磨砂：只换玻璃配方，画布、组件、布局都不变。大模糊 + 低饱和 + 颗粒 + 一圈 1px 细边 + 淡远影。滑块往“更透”：底色变薄，模糊也随之减轻（像从磨砂变成清玻璃），饱和只轻微上升。',
            light: { a1: [.80, .42, .18], a2: [.86, .50, .24], a3: [.90, .58, .32], bri: [1, 1, 1] },
            dark: { a1: [.78, .42, .22], a2: [.84, .48, .26], a3: [.88, .54, .32], bri: [.9, .84, .78] },
            blur: [24, 32, 44], scale: [1.15, 1, .7], sat: [125, 135, 145], grain: { light: .12, dark: .16 }
        },
        b: {
            note: 'B 大气层（最贴近 atmospheric-glass）：A 的配方 + 画布换成一片柔和的色雾（天色五套用自己的四段天色，经典三套用低彩度兜底），深色改为“白色薄玻璃浮在深色色雾上”。玻璃有颜色可折，最像那份规范；代价是画布不再安静，会和作品抢色。',
            light: { a1: [.70, .30, .12], a2: [.76, .36, .16], a3: [.84, .48, .24], bri: [1.02, 1.04, 1.06] },
            dark: { a1: [.26, .12, .07], a2: [.28, .14, .08], a3: [.32, .18, .11], bri: [.66, .62, .58] },
            blur: [20, 24, 40], scale: [1.15, 1, .75], sat: [150, 165, 180], grain: { light: .14, dark: .18 }
        },
        c: {
            note: 'C 作品取光：图库与 A 相同；看图器空白处不再模糊作品墙，而是把当前作品放大、重度模糊后铺满，作品自己当光源，信息栏和工具折的是作品的颜色。改动 R4.2 定稿的“透出作品墙”这一项。',
            light: { a1: [.80, .42, .18], a2: [.86, .50, .24], a3: [.90, .58, .32], bri: [1, 1, 1] },
            dark: { a1: [.78, .42, .22], a2: [.84, .48, .26], a3: [.88, .54, .32], bri: [.9, .84, .78] },
            blur: [24, 32, 44], scale: [1.15, 1, .7], sat: [125, 135, 145], grain: { light: .12, dark: .16 }
        }
    };
    const NOW_NOTE = '现状（V2 水灵水晶 + R4.2）：模糊 12 / 15 / 18px，背景提饱和 195–215%、提对比 1.06–1.10、浅色提亮 1.06–1.10；四层光泽 + 两头 .96 的镜面亮边 + 上下内高光；滑块越透，饱和与光泽越强。这一档直接用正式样式。';

    let dir = read(LS.dir, 'now');
    let scene = read(LS.scene, 'gallery');
    let hot = read(LS.hot, '0') === '1';

    function applyDirection() {
        root.dataset.glass = dir;
        const level = Number($('#glass').value);
        window.CTheme.setGlass(level, false); // 现状的令牌与看图器纱一直按正式模型更新
        const mode = root.dataset.mode === 'dark' ? 'dark' : 'light';
        const set = (n, v) => root.style.setProperty(n, String(v));
        const k = level / 100;
        let recipe;
        if (dir === 'now') {
            const s = getComputedStyle(root);
            recipe = ['--a1/2/3  ' + ['--a1', '--a2', '--a3'].map((n) => s.getPropertyValue(n).trim()).join(' / '),
                'blur     12 / 15 / 18px（固定）',
                'saturate ' + s.getPropertyValue('--sat').trim() + '  contrast ' + s.getPropertyValue('--con').trim() + '  brightness ' + s.getPropertyValue('--bri').trim(),
                'sheen    4 层（顶 7px 亮带 + 左上径向 + 0→46% 线性 + 右下径向）',
                'rim      145° 两头 .96 白 + 上 .92 / 下 .30 内高光',
                'grain    无'].join('\n');
            $('#dir-note').textContent = NOW_NOTE;
        } else {
            const m = MODELS[dir], t = m[mode], sc = lerp3(m.scale, k);
            const v = { a1: lerp3(t.a1, k), a2: lerp3(t.a2, k), a3: lerp3(t.a3, k), bri: lerp3(t.bri, k), sat: Math.round(lerp3(m.sat, k)) };
            const bs = Math.round(m.blur[0] * sc), bl = Math.round(m.blur[1] * sc), bp = Math.round(m.blur[2] * sc);
            set('--pg-a1', v.a1.toFixed(3)); set('--pg-a2', v.a2.toFixed(3)); set('--pg-a3', v.a3.toFixed(3));
            set('--pg-bri', v.bri.toFixed(3)); set('--pg-sat', v.sat + '%');
            set('--pg-blur-s', bs + 'px'); set('--pg-blur-l', bl + 'px'); set('--pg-blur-p', bp + 'px');
            set('--pg-noise', noise(m.grain[mode]));
            recipe = [`a1/2/3   ${v.a1.toFixed(2)} / ${v.a2.toFixed(2)} / ${v.a3.toFixed(2)}${dir === 'b' && mode === 'dark' ? '（白色玻璃）' : ''}`,
                `blur     ${bs} / ${bl} / ${bp}px（随滑块）`,
                `saturate ${v.sat}%  brightness ${v.bri.toFixed(2)}  contrast 无`,
                'sheen    1 层顶光（0→42%）+ 颗粒',
                'rim      160° 1px 细边，只左上稍亮；顶部 1px 内高光',
                `grain    feTurbulence，峰值 α ${m.grain[mode]}`].join('\n');
            $('#dir-note').textContent = m.note;
        }
        $('#recipe').textContent = recipe;
        $('#glass-out').textContent = level;
        $('#glass-note').textContent = level === 0 ? '0：所有玻璃接近实色，看图器纱为实底。' : level === 100 ? '100：最透。现状在这一端最“塑料”（饱和与光泽最强）。' : '';
        document.querySelectorAll('#dir button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === dir)));
    }
    function applyScene() {
        root.dataset.scene = scene;
        document.querySelectorAll('#scene button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === scene)));
    }
    function syncMode() {
        document.querySelectorAll('#mode button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === root.dataset.mode)));
        $('#palette').value = window.CTheme.palette();
    }

    /* ===================== 控件 ===================== */
    $('#dir').addEventListener('click', (e) => { const v = e.target.dataset.v; if (!v) return; dir = v; save(LS.dir, v); applyDirection(); });
    $('#scene').addEventListener('click', (e) => { const v = e.target.dataset.v; if (!v) return; scene = v; save(LS.scene, v); applyScene(); });
    $('#mode').addEventListener('click', (e) => {
        const v = e.target.dataset.v; if (!v) return;
        root.dataset.mode = v; // 先改属性，方向令牌立即生效
        window.CTheme.set(v); // 再走正式接口：现状的滑块模型要知道当前是浅色还是深色
        syncMode(); applyDirection();
    });
    $('#palette').addEventListener('change', (e) => { root.dataset.palette = e.target.value; window.CTheme.setPalette(e.target.value); applyDirection(); });
    $('#glass').addEventListener('input', applyDirection);
    $('#zoom').addEventListener('change', (e) => root.classList.toggle('zoom', e.target.checked));
    $('#hot').addEventListener('change', (e) => { hot = e.target.checked; save(LS.hot, hot ? '1' : '0'); buildWall(hot); buildViewerArt(hot); });
    document.addEventListener('keydown', (e) => {
        if (e.target.matches && e.target.matches('input:not([type="range"]):not([type="checkbox"]), select')) return;
        const dirs = ['now', 'a', 'b', 'c'], scenes = ['gallery', 'viewer', 'dialog', 'mobile'];
        if (e.key >= '1' && e.key <= '4') { dir = dirs[Number(e.key) - 1]; save(LS.dir, dir); applyDirection(); }
        else if (e.key === 'd' || e.key === 'D') { $(`#mode button[data-v="${root.dataset.mode === 'dark' ? 'light' : 'dark'}"]`).click(); }
        else if (e.key === 's' || e.key === 'S') { scene = scenes[(scenes.indexOf(scene) + 1) % scenes.length]; save(LS.scene, scene); applyScene(); }
    });

    $('#glass').value = String(window.CTheme.glass());
    $('#hot').checked = hot;
    buildWall(hot);
    buildViewerArt(hot);
    syncMode();
    applyScene();
    applyDirection();
    requestAnimationFrame(() => { $('#stage').scrollTop = 150; }); // 让顶栏一开始就压在作品上
})();
