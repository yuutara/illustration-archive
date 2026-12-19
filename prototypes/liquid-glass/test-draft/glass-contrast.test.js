/*
 * 最坏背景对比度：测试草案（第二轮）。用来替换 src/test/js/c-theme.test.js 里关于玻璃的旧断言，替换对照表见同目录 README.md。
 *
 * 运行（仓库根）：
 *   node --test prototypes/liquid-glass/test-draft/glass-contrast.test.js                        # 新配方，应当全部通过
 *   GLASS_RECIPE=current node --test prototypes/liquid-glass/test-draft/glass-contrast.test.js   # 现在的 src，应当报红
 *   （PowerShell：$env:GLASS_RECIPE='current'; node --test prototypes\liquid-glass\test-draft\glass-contrast.test.js）
 *
 * 不变量（DESIGN.md 重写后的“护栏”一节）：
 *   1. 每一档玻璃上允许出现的文字，压在任何作品上、滑块任何位置，对比度 ≥ 4.6。
 *   2. 滑块每挪一格都有变化，只往一个方向变；三档从薄到厚有序。
 *   3. 最透的一端刚好卡在下限上，不白白加厚（“看得清”和“够通透”两头都守）。
 *   4. 降低透明度时三档变成实色，文字照样 ≥ 4.6。
 *   5. 作品上的角标不用模糊，白字在任何作品上 ≥ 4.6。
 *   6. 不上玻璃的底（画布、色雾节点）上，所有文字角色 ≥ 4.6。
 *   7. 裁判模型和真实渲染对得上，而且偏保守。
 */
'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const physics = require('./glass-physics.js');
const recipes = require('./recipes.js');

const TARGET = 4.6;
const LEVELS = Array.from({ length: 101 }, (_, i) => i); // 滑块 0–100，每一格都算
const which = process.env.GLASS_RECIPE || 'prototype';
const R = recipes[which]();
const fmt = (n) => n.toFixed(2);

/** 把失败汇总成一条可读的消息：总数 + 最差的前几条 */
function report(failures, limit = 8) {
    failures.sort((x, y) => x.ratio - y.ratio);
    const lines = failures.slice(0, limit).map((f) => `  ${f.where}：${fmt(f.ratio)}${f.at ? `（最坏作品 ${physics.rgbText(f.at)}）` : ''}`);
    return `${R.name}\n${failures.length} 处低于 ${TARGET}，最差的 ${Math.min(limit, failures.length)} 处：\n${lines.join('\n')}`;
}

test('every glass tier keeps its allowed text at 4.6:1 or better over the worst artwork, at every slider step', () => {
    const failures = [];
    for (const p of R.palettes) {
        for (const [tier, roles] of Object.entries(R.tiers)) {
            for (const level of LEVELS) {
                const glass = p.glass(tier, level);
                for (const role of roles) {
                    const { min, at } = physics.worstContrast(p.text[role], glass);
                    if (min < TARGET) failures.push({ where: `${p.id} · ${tier} · 滑块 ${level} · ${role}`, ratio: min, at });
                }
            }
        }
    }
    assert.equal(failures.length, 0, failures.length ? report(failures) : '');
});

test('the slider changes the glass at every step, in one direction only, with thinner tiers never more solid than thicker ones', () => {
    for (const p of R.palettes) {
        for (const tier of R.order) {
            for (const level of LEVELS.slice(1)) {
                const before = p.glass(tier, level - 1).a, now = p.glass(tier, level).a;
                assert.ok(now < before, `${p.id} · ${tier}：滑块 ${level - 1}→${level} 时 α ${before}→${now}，应当每格都变薄`);
            }
        }
        for (const level of LEVELS) {
            const a = R.order.map((tier) => p.glass(tier, level).a);
            for (let i = 1; i < a.length; i++) assert.ok(a[i - 1] <= a[i], `${p.id} · 滑块 ${level}：${R.order[i - 1]} ${a[i - 1]} 比 ${R.order[i]} ${a[i]} 还实`);
        }
    }
});

test('the most transparent end sits right on the legibility floor, not above it', () => {
    // 护栏只该补到“刚好看得清”。比裁判算出的下限再厚 .01 以上，就是白白牺牲了通透
    for (const p of R.palettes) {
        for (const [tier, roles] of Object.entries(R.tiers)) {
            const glass = p.glass(tier, 100);
            const floor = Math.max(...roles.map((role) => physics.floorAlpha(p.text[role], glass, TARGET)));
            assert.ok(glass.a <= floor + 0.01, `${p.id} · ${tier}：最透一端 α ${fmt(glass.a)}，下限只需 ${fmt(floor)}`);
        }
    }
});

test('reduced transparency turns every tier into a solid surface that still reads at 4.6:1', () => {
    for (const p of R.palettes) {
        for (const [tier, roles] of Object.entries(R.tiers)) {
            for (const level of [0, 50, 100]) {
                const glass = p.glass(tier, level, { solid: true });
                assert.equal(glass.a, 1, `${p.id} · ${tier} · 滑块 ${level}：实色时 α 应为 1，实际 ${glass.a}`);
                assert.equal(glass.blur, 0, `${p.id} · ${tier}：实色时不该再有模糊`);
                for (const role of roles) {
                    const ratio = physics.contrast(p.text[role], glass.tint);
                    assert.ok(ratio >= TARGET, `${p.id} · ${tier} · ${role} 在实色上 ${fmt(ratio)}`);
                }
            }
        }
    }
});

test('badges and check marks on artwork stay readable without any blur', { skip: R.badge ? false : '这份配方的角标就是薄档玻璃，第一条已经算过' }, () => {
    const { fill, a, text } = R.badge;
    const { min, at } = physics.worstOnArtwork(text, fill, a);
    assert.ok(min >= TARGET, `角标白字最坏 ${fmt(min)}（作品 ${physics.rgbText(at)}）`);
});

test('every text role reads at 4.6:1 on the canvas and the colour-fog nodes that sit under no glass', () => {
    const failures = [];
    for (const p of R.palettes) {
        for (const ground of p.grounds) {
            for (const role of R.groundRoles) {
                const ratio = physics.contrast(p.text[role], ground);
                if (ratio < TARGET) failures.push({ where: `${p.id} · ${role} 在 ${physics.rgbText(ground)} 上`, ratio });
            }
        }
    }
    assert.equal(failures.length, 0, failures.length ? report(failures) : '');
});

test('the referee agrees with the real render it was checked against, and errs on the safe side', () => {
    // 2026-12-19 主原型实拍：深色 · 月白 · 滑块 100 · 浮层菜单压在白底线稿上，截图 5×5 均值（PROGRESS.md）
    // 裁判必须不高于实测（偏保守），差距也不能大到让护栏白白变厚
    const LG = require('../tokens.js');
    // 实拍时用的是第一轮原型的“月白”深色（第三轮 Q1 改回现有 8 套后已不在色板里），这里按当时的色值钉死
    const col = { ink2: LG.oklch([0.86, 0.01, 260]), tint: LG.oklch([0.235, 0.014, 262]) };
    const glass = { tint: col.tint, optics: LG.GLASS.optics.dark, grain: LG.GLASS.grain.dark, sheen: LG.GLASS.sheen.dark };
    for (const [a, measured] of [[0.525, 4.72], [0.38, 3.9]]) {
        const model = physics.contrast(col.ink2, physics.surface([1, 1, 1], { ...glass, a }, glass.sheen));
        assert.ok(model <= measured, `α ${a}：裁判 ${fmt(model)} 不应高于实测 ${measured}`);
        assert.ok(measured - model < 0.2, `α ${a}：裁判 ${fmt(model)} 比实测 ${measured} 保守太多`);
    }
});

// 落到 src 时一起换掉的结构断言（读 CSS / JS 源码，和上面的数值断言互补）
test.todo('glass surfaces use only ink, ink-2 and the glass link colour; muted and faint never sit on glass');
test.todo('badges, check marks and page counts on artwork carry no backdrop-filter');
test.todo('the viewer flight animates only transform and opacity (no border-radius in WAAPI keyframes), and the artwork itself never gets filter: blur');
test.todo('at most one popover glass and one panel glass can be open at once, and glass never nests inside glass');
