const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");

/* 动效曲线的渐进降级：确保所有弹簧曲线都有 cubic-bezier 兜底，且 linear() 仅放在 @supports 内 */
const staticDir = path.resolve(__dirname, "../../main/resources/static");
const read = (...parts) => readFileSync(path.join(staticDir, ...parts), "utf8");
const motion = read("c", "motion.css");
const CURVES = ["--fx-snappy", "--fx-bouncy", "--fx-jelly", "--fx-settle", "--fx-gentle"];

test("every spring curve has a cubic-bezier fallback, and linear() only inside @supports", () => {
    const supportsAt = motion.indexOf("@supports (transition-timing-function: linear(0, 1))");
    assert.notEqual(supportsAt, -1);
    const fallback = motion.slice(0, supportsAt);
    const upgraded = motion.slice(supportsAt);
    for (const name of CURVES) {
        assert.match(fallback, new RegExp(`${name}: cubic-bezier\\([^)]*\\);`), `${name} fallback`);
        assert.match(upgraded, new RegExp(`${name}: linear\\(`), `${name} spring`);
    }
    assert.doesNotMatch(fallback, /:\s*linear\(/, "an unsupported linear() would void the whole transition");
});
