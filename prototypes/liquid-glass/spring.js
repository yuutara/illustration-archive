/*
 * 可打断弹簧（原型）：解析解 + 速度接续 + 交给合成线程执行。浏览器里是 window.Spring。
 *
 * 参数用 SwiftUI 的说法：response（秒，越小越快）+ damping（阻尼比 ζ，1 = 刚好不回弹，越小回弹越多）。
 * 解析解：任意时刻 t 都能直接算出位移 x(t) 和速度 v(t)，与帧率无关。
 *
 * 三种打断方式（motion.html 里可切换、可实测）：
 *   'carry'   —— 新目标出现时，读出此刻的位置和速度，带着速度去追新目标；关键帧由解析解采样，交给 WAAPI（合成线程）跑。
 *   'raf'     —— 同样带速度接续，但每帧在主线程用 rAF 写样式（主线程一忙就卡，作对照）。
 *   'restart' —— 现状做法（fx.js）：位置接上，速度清零，再按固定曲线重新出发。
 */
(function (root) {
    'use strict';

    const PRESETS = {
        snappy: { response: 0.32, damping: 0.9, label: '利落' },
        smooth: { response: 0.42, damping: 1, label: '柔和' },
        lively: { response: 0.48, damping: 0.74, label: '灵动' }
    };

    /** x0 = 起点相对终点的位移，v0 = 初速度（单位 / 秒）→ t 秒后的 [位移, 速度] */
    function solve({ response, damping }, x0, v0, t) {
        const w = (2 * Math.PI) / response, z = Math.min(1, damping);
        if (z < 1) {
            const wd = w * Math.sqrt(1 - z * z), e = Math.exp(-z * w * t), B = (v0 + z * w * x0) / wd;
            const c = Math.cos(wd * t), s = Math.sin(wd * t);
            return [e * (x0 * c + B * s), e * ((B * wd - z * w * x0) * c - (x0 * wd + z * w * B) * s)];
        }
        const e = Math.exp(-w * t), k = v0 + w * x0;
        return [e * (x0 + k * t), e * (v0 - w * k * t)];
    }

    /** 走到“看不出还在动”所需时间：位移 < 0.5 个单位且速度 < 5 单位/秒（缩放通道按 1/1000 放大后同样判断） */
    function settle(spring, x0, v0, unit = 1) {
        for (let t = 0; t < 2; t += 1 / 120) {
            const [x, v] = solve(spring, x0, v0, t);
            if (Math.abs(x) * unit < 0.5 && Math.abs(v) * unit < 5) return t;
        }
        return 2;
    }

    const UNIT = { x: 1, y: 1, sx: 1000, sy: 1000, o: 1000, r: 1 }; // 判断停稳时各通道的尺度（缩放 0.001 ≈ 1px）

    /**
     * 让元素的 translate / scale / opacity / border-radius 跟着弹簧走。
     * channels: { x, y, sx, sy, o, r }；未给的通道不动。
     */
    function animator(el, init, options = {}) {
        const ch = Object.keys(init);
        let target = { ...init }, from = {}, vel = {}, t0 = 0, spring = PRESETS.smooth, anim = null, raf = 0, dur = 0;
        let mode = options.mode || 'carry';
        const onSettle = options.onSettle;
        ch.forEach((k) => { from[k] = 0; vel[k] = 0; });

        function valueAt(now) {
            const t = Math.max(0, (now - t0) / 1000), out = {}, v = {};
            ch.forEach((k) => {
                if (t >= dur) { out[k] = target[k]; v[k] = 0; return; }
                const [x, s] = solve(spring, from[k], vel[k], t);
                out[k] = target[k] + x; v[k] = s;
            });
            return { value: out, velocity: v };
        }
        function frame(val) {
            const f = {};
            if ('x' in val || 'y' in val) f.translate = `${(val.x || 0).toFixed(2)}px ${(val.y || 0).toFixed(2)}px`;
            if ('sx' in val || 'sy' in val) f.scale = `${(val.sx ?? 1).toFixed(4)} ${(val.sy ?? val.sx ?? 1).toFixed(4)}`;
            if ('o' in val) f.opacity = Math.min(1, Math.max(0, val.o)).toFixed(3);
            if ('r' in val) f.borderRadius = `${Math.max(0, val.r).toFixed(2)}px`;
            return f;
        }
        function paint(val) { Object.assign(el.style, frame(val)); }
        function stop() {
            if (anim) { anim.cancel(); anim = null; }
            if (raf) { cancelAnimationFrame(raf); raf = 0; }
        }

        /** 立即放到某个状态（无动画） */
        function set(val) {
            stop();
            target = { ...target, ...val };
            ch.forEach((k) => { from[k] = 0; vel[k] = 0; });
            dur = 0; t0 = performance.now();
            paint(target);
        }

        /** 追向新目标；正在动时从“此刻的位置 + 速度”接着走（restart 模式速度清零） */
        function to(next, opts = {}) {
            const now = performance.now();
            const cur = valueAt(now);
            stop();
            spring = opts.spring || spring;
            if (opts.mode) mode = opts.mode;
            target = { ...target, ...next };
            ch.forEach((k) => {
                from[k] = cur.value[k] - target[k];
                // 拖动松手时由调用方给出手指速度（opts.velocity）；restart 模式一律清零
                const given = opts.velocity && k in opts.velocity ? opts.velocity[k] : cur.velocity[k];
                vel[k] = mode === 'restart' ? 0 : given;
            });
            t0 = now;
            dur = Math.max(...ch.map((k) => settle(spring, from[k], vel[k], UNIT[k] || 1)));
            if (dur <= 0) { paint(target); return Promise.resolve(); }
            paint(cur.value);
            return new Promise((resolve) => {
                const done = () => { paint(target); stop(); if (onSettle) onSettle(); resolve(); };
                if (mode === 'raf') {
                    const tick = (ts) => {
                        if ((ts - t0) / 1000 >= dur) { done(); return; }
                        paint(valueAt(ts).value);
                        raf = requestAnimationFrame(tick);
                    };
                    raf = requestAnimationFrame(tick);
                    return;
                }
                // 解析解采样成关键帧（60 点/秒，至少 12 帧），线性插值；只动 translate / scale / opacity 时整段在合成线程跑
                const n = Math.max(12, Math.ceil(dur * 60)), frames = [];
                for (let i = 0; i <= n; i++) {
                    const t = (dur * i) / n, val = {};
                    ch.forEach((k) => { val[k] = target[k] + solve(spring, from[k], vel[k], t)[0]; });
                    frames.push(frame(val));
                }
                anim = el.animate(frames, { duration: dur * 1000, easing: 'linear', fill: 'forwards' });
                // 起点对齐到“打断的那一刻”，而不是下一帧：否则打断瞬间会原地停 1 帧（实测发现）
                anim.startTime = t0;
                const mine = anim;
                anim.onfinish = () => { if (anim === mine) done(); };
            });
        }

        paint(init);
        return {
            to, set, stop,
            get value() { return valueAt(performance.now()).value; },
            get velocity() { return valueAt(performance.now()).velocity; },
            get moving() { return performance.now() - t0 < dur * 1000; },
            setMode(m) { mode = m; }
        };
    }

    /** 拖动松手：按最近 80ms 的位移估算速度（单位 / 秒） */
    function tracker() {
        let pts = [];
        return {
            reset() { pts = []; },
            push(x, y) { const t = performance.now(); pts.push([t, x, y]); pts = pts.filter((p) => t - p[0] < 80); },
            velocity() {
                if (pts.length < 2) return [0, 0];
                const a = pts[0], b = pts[pts.length - 1], dt = (b[0] - a[0]) / 1000 || 1;
                return [(b[1] - a[1]) / dt, (b[2] - a[2]) / dt];
            }
        };
    }

    root.Spring = { PRESETS, solve, settle, animator, tracker };
})(window);
