/*
 * 离线合成作品（主原型和 lab/ 对照页共用）：同一个种子总是画出同一张图。浏览器里是 window.Art。
 * 风格：scene 风景渐变、night 夜景（深色 + 亮点）、line 白底线稿（对玻璃最难的背景）、portrait 人物。
 */
(function (root) {
    'use strict';
    function rng(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
    const PALS = [['#f6d6c8', '#f2a490', '#e86f6f', '#6c4a7d', '#2e2a4f'], ['#dff3f7', '#a6dbe8', '#5fb4cf', '#2f6f9a', '#173a5c'], ['#fbf3dc', '#f5d28a', '#e9a23b', '#7a8b3e', '#2f4a2a'],
        ['#f3e9f7', '#d9b8ea', '#a77ad0', '#5b3d8f', '#231a3d'], ['#fff6f2', '#ffc8d6', '#ff8fab', '#3b5ba5', '#1c1f3a'], ['#eef1ea', '#c9d6c0', '#8fa98a', '#4f6b56', '#1f2b25'], ['#fdf0e6', '#f7c59f', '#2a9d8f', '#264653', '#e76f51']];
    function drawArt(seed, w, hgt, style) {
        const r = rng(seed * 9973 + 17), c = document.createElement('canvas'); c.width = w; c.height = hgt;
        const g = c.getContext('2d'), pal = PALS[Math.floor(r() * PALS.length)], P = (i) => pal[i % 5];
        const lin = (stops) => { const L = g.createLinearGradient(0, 0, 0, hgt); stops.forEach((s, i) => L.addColorStop(i / (stops.length - 1), s)); return L; };
        if (style === 'line') {
            g.fillStyle = '#fbfbf9'; g.fillRect(0, 0, w, hgt);
            for (let i = 0; i < 5; i++) { g.fillStyle = P(1 + Math.floor(r() * 3)) + 'cc'; g.beginPath(); g.ellipse(r() * w, r() * hgt, w * (.08 + r() * .18), hgt * (.05 + r() * .12), r() * 3, 0, 7); g.fill(); }
            // 白底线稿：等高线式的起伏 + 一个圆（对玻璃来说是最难的背景：大片纯白 + 细黑线）
            g.strokeStyle = '#1b1b1d'; g.lineCap = 'round';
            const f = 1 + r() * 1.6, ph = r() * 6, amp = hgt * (.04 + r() * .05);
            for (let k = 0; k < 16; k++) { const base = hgt * (.38 + k * .04); g.lineWidth = k % 4 === 0 ? 1.8 : .9; g.beginPath(); for (let x = 0; x <= w; x += 4) { const y = base + Math.sin(x / w * Math.PI * f + ph + k * .22) * amp * (1 + k * .06); x ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke(); }
            g.lineWidth = 1.6; g.beginPath(); g.arc(w * (.25 + r() * .5), hgt * .2, w * .1, 0, 7); g.stroke();
            return c;
        }
        if (style === 'night') {
            g.fillStyle = lin(['#0b1030', P(4), P(3)]); g.fillRect(0, 0, w, hgt); g.fillStyle = '#fff';
            for (let i = 0; i < 140; i++) { g.globalAlpha = .3 + r() * .7; g.fillRect(r() * w, r() * hgt * .7, 1.4, 1.4); }
            g.globalAlpha = 1; const mx = w * (.2 + r() * .6), my = hgt * .22, mr = w * .09;
            const halo = g.createRadialGradient(mx, my, 0, mx, my, mr * 4); halo.addColorStop(0, 'rgba(255,240,210,.55)'); halo.addColorStop(1, 'rgba(255,240,210,0)');
            g.fillStyle = halo; g.fillRect(0, 0, w, hgt); g.fillStyle = '#fff6df'; g.beginPath(); g.arc(mx, my, mr, 0, 7); g.fill();
            let x = 0; while (x < w) { const bw = 14 + r() * 40, bh = hgt * (.12 + r() * .3); g.fillStyle = '#070a1c'; g.fillRect(x, hgt - bh, bw, bh); g.fillStyle = '#ffd27a'; for (let wy = hgt - bh + 6; wy < hgt - 4; wy += 8) for (let wx = x + 4; wx < x + bw - 4; wx += 7) if (r() < .28) g.fillRect(wx, wy, 3, 4); x += bw + 2; }
            return c;
        }
        g.fillStyle = lin([P(0), P(1), P(2)]); g.fillRect(0, 0, w, hgt);
        const sx = w * (.2 + r() * .6), sy = hgt * (.2 + r() * .2), sr = w * (.1 + r() * .1);
        const sun = g.createRadialGradient(sx, sy, 0, sx, sy, sr * 3); sun.addColorStop(0, 'rgba(255,255,240,.95)'); sun.addColorStop(1, 'rgba(255,250,220,0)');
        g.fillStyle = sun; g.fillRect(0, 0, w, hgt);
        for (let k = 0; k < 3; k++) { g.fillStyle = P(2 + k); g.beginPath(); g.moveTo(0, hgt); const base = hgt * (.55 + k * .14), amp = hgt * (.05 + r() * .06), f = 1 + r() * 2, ph = r() * 6; for (let x = 0; x <= w; x += 6) g.lineTo(x, base + Math.sin(x / w * Math.PI * f + ph) * amp); g.lineTo(w, hgt); g.fill(); }
        if (style === 'portrait') { const cx = w * (.35 + r() * .3), cy = hgt * .55, hr = w * .2; g.fillStyle = P(4); g.beginPath(); g.ellipse(cx, cy + hr * 2.2, hr * 1.5, hr * 1.4, 0, 0, 7); g.fill(); g.fillStyle = '#f5dccb'; g.beginPath(); g.arc(cx, cy, hr, 0, 7); g.fill(); }
        return c;
    }

    root.Art = { rng, drawArt, PALS };
})(window);
