/*
 * 页面脚本测试用的 CMotion（theme-mode.js 里的共享动效小件）替身：没有动画，只把结果同步写上去，并记下每一次调用，
 * 等同于“系统要求减少动效”时真实小件的行为。真实小件自己的行为在 c-motion-kit.test.js 里单独核对。
 * timer：提示条自动消失用的计时器，默认用 Node 的 setTimeout；测试要手动触发时传自己的进来。
 */
function motionStub({ timer = (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return t; }, clear = clearTimeout } = {}) {
    const calls = [];
    const holds = [];
    return {
        calls,
        holds,
        reduced: () => true,
        roll(el, value, options) { calls.push(["roll", el, String(value), options]); el.textContent = String(value); },
        saved(btn) { calls.push(["saved", btn]); return Promise.resolve(); },
        shake(el) { calls.push(["shake", el]); },
        rubberband: (over, dim = 120, c = 0.55) => (over * dim * c) / (dim + c * Math.abs(over)),
        dissolve(input) { calls.push(["dissolve", input, input.value]); },
        swapLine(line, text) { calls.push(["swapLine", line, text]); },
        toast(el, text, ms, onHide = null) {
            calls.push(["toast", el, text, ms]);
            el.textContent = text;
            if (Array.isArray(el.children)) el.children = [];
            el.hidden = false;
            clear(el.motionTimer);
            el.motionTimer = timer(() => { el.hidden = true; if (onHide) onHide(); }, ms);
        },
        hold(btn, onDone, options) {
            const h = { btn, onDone, options, resets: 0, reset() { this.resets++; } };
            holds.push(h);
            calls.push(["hold", btn]);
            return h;
        }
    };
}

module.exports = { motionStub };
