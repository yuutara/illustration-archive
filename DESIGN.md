---
version: alpha
name: Amairo 静展 · 液态玻璃
description: Amairo 桌面图库（/c/）与手机浏览（/m/）共用的目标视觉规范。作品是主角；静止的色雾或天幕画布上，只有浮在作品上的工具是玻璃，玻璃上的字在任何作品上都看得清。
---

# Amairo 设计规范 · 目标版

> **LG0 已于 2026-12-19 落地根目录，替换旧版 V2 现状快照。** Q1–Q9 及 Q2′（映射，默认 50）、Q6′（液态·原强档参数，含顶栏浮动胶囊）、Q9′（思源黑体）均已全部拍板。
>
> - **落地状态**：每节标题后标一个状态。
>   - 【沿用】：现在的代码已经是这样。
>   - 【已定 · 待 LGn】：已拍板，等对应工作包写进代码。
>   - 每个工作包签收时，把自己那几节改成【已落地】。
> - **事实来源**：落地以后，事实来源是代码，测试守门；两边不一致时以代码为准，并修正本文件。
>   - `src/main/resources/static/c/theme-quiet.css`：令牌与配方。
>   - `src/main/resources/static/c/theme-mode.js`：护栏、下限表、三个开关。
>   - `src/main/resources/static/c/motion.css` + `spring.js`：弹簧令牌。
>   - `src/main/resources/static/c/commands.js`：动作表。
> - **落地前**：数值以定稿原型（`prototypes/liquid-glass/`）为准。
>   - `prototypes/liquid-glass/tokens.js`：色板、玻璃三档、护栏。
>   - `prototypes/liquid-glass/liquid.js` / `liquid.css`：液态材质与动效。
>   - `prototypes/liquid-glass/spring.js`：弹簧。
>   - `prototypes/liquid-glass/proto.js`：动作表与菜单。
>   - 正式对比度测试见 `src/test/js/c-glass-contrast.test.js`，独立裁判见 `src/test/js/helpers/glass-physics.js`。
> - 格式沿用 [DESIGN.md 规范](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md)（alpha）。所有改 UI 的 AI 协作先读本文件。

## 0. 守护测试 【LG1–LG3 已落地 · 其余分包落地】

| 规则 | 守护测试（落地后的名字） | 原型里的对应物 |
| --- | --- | --- |
| 玻璃上的正文 / 次要字 / 玻璃链接色在最坏背景上 ≥ 4.6；最透一端最多比下限厚 .01 | `c-glass-contrast.test.js` | `test-draft/glass-contrast.test.js`：7 过 / 0 败；指向现在的 `src` 报红 2 条 |
| 画布、天幕与色雾节点上的字 ≥ 4.6 | 同上 | LG1 / LG2 已覆盖 8 套画布、天幕色标与经典 3 套 24 个色雾节点 |
| 玻璃上只用 ink / ink-2 / glass-accent；角标不带 `backdrop-filter`；动画只动 transform 和 opacity；玻璃不嵌套 | 同上（结构断言） | LG1 已覆盖文字、角标与滤镜结构；LG3 已覆盖菜单互斥与动效启动；飞行动画待 LG5 |
| 每个命令只定义一次，菜单只引用；快捷键不冲突；危险命令必经确认 | `c-commands.test.js` | LG3 已落地（`c-commands.test.js` / `c-fx-startup.test.js` / `c-gallery-delete.test.js` 等） |
| 弹簧打断时位置和速度连续 | `c-spring.test.js` | `lab/motion.html` |

## 1. Overview 【已落地】

**静展 · 液态玻璃**：取自美术馆，墙面安静，灯光只照在作品上；浮在作品上的工具像一块块会折光的玻璃，用完就退开。

**六层，由后到前**

| 层 | 是什么 | 同屏上限 |
| --- | --- | --- |
| L0 画布 | 经典 3 套：静止色雾（4 个大而淡的径向光斑）；天色 5 套：视口固定的四段天幕。都不动 | 1 |
| L1 作品 | 作品墙、列表、设置正文。**不是玻璃** | — |
| L2 工具条 | 顶栏胶囊、批量条、看图器工具、提示条（chrome 档） | 不限，但都是小胶囊 |
| L3 浮层 | 菜单、选择器、动作单（popover 档） | 1 |
| L4 面板 | Inspector、命令面板、对话框（panel 档） | 1 |
| L5 提示 | 提示条，用 chrome 档 | 1 |

**三条硬规则**

1. 玻璃只并列、不嵌套：玻璃里的控件只铺填充，不再叠第二层 `backdrop-filter`。液态的滑行透镜除外，它要的就是透过自己的胶囊去看。
2. 玻璃上的字由护栏保证：任何作品、任何滑块档位，对比度都 ≥ 4.6（见第 5.4 节）。
3. 组件只看三个开关（`data-motion` / `data-glass` / `data-mesh`），不自己读系统设置（见第 8 节）。

## 2. Colors 【已落地】

**配色**：保留现有 8 套和本机存档（`ia-c-palette` 的 8 个 id 不变）。
- 经典 3 套：`neutral` 美术馆中性（默认）、`paper` 温润画纸、`sage` 冷岩鼠尾草。
- 天色 5 套：`bluehour`、`firstlight`、`haze`、`sunset`、`dusk`。

**微调**：
- 经典 3 套参考 [Flexoki](https://stephango.com/flexoki)：暖纸 / 墨黑基调，加低饱和的油墨点睛色。
  - `paper` 整套取 Flexoki。
  - `neutral` 的点睛改为 Flexoki 蓝（`#205EA6` / `#66A0C8`），`sage` 的点睛改为 Flexoki 青。
- 对比度低于 4.6 的档位，只调亮度（L）到项目下限，色相和彩度不动。受影响的只有经典 3 套的 `muted` 和温润画纸深色的 `accent-text`。

**文字角色**

| 角色 | 用途 | 能不能上玻璃 |
| --- | --- | --- |
| `ink` | 正文、标题 | 能（三档都能） |
| `ink-2` | 次要正文 | 只在浮层、面板档；**工具条档只用 `ink`**，层次靠字重和选中底块 |
| `glass-accent`（新） | 玻璃上的链接 | 只在浮层、面板档。取 `accent-text` 的色相，浅色 L .38 / 深色 L .87 |
| `muted` | 画布上的说明字 | **不能**上玻璃 |
| `accent` / `accent-text` | 焦点环、选中、画布上的链接 | 不当玻璃上的字色用 |
| `danger` | 删除与错误 | 只当实色按钮底或菜单项文字 |

**删除的令牌**：`sheet-muted`、`sheet-accent`（由 `glass-accent` 和“玻璃上不用 muted”代替）；`colors.glass` 默认 α 表（改由第 5 节的护栏给出）。

```yaml
colors:
  primary: "#121111"
  on-primary: "#fcfbfb"
  neutral:  # 美术馆中性（经典）
    light: { canvas: "#fcfbfb", tint: "#ffffff", ink: "#121111", ink-2: "#404040", muted: "#656565", accent: "#215ea6", accent-text: "#215ea6", glass-accent: "#004183", danger: "#af3028", mesh: ["#d4eafa", "#ebe4fa", "#d9f1ed", "#f6edde"] }
    dark: { canvas: "#100e0f", tint: "#1a1b1d", ink: "#efeced", ink-2: "#c3c0c1", muted: "#929091", accent: "#66a0c8", accent-text: "#66a0c8", glass-accent: "#acdbfd", danger: "#e8705f", mesh: ["#132741", "#281d3a", "#082c2e", "#261e11"] }
  paper:  # 温润画纸（经典，Flexoki）
    light: { canvas: "#fffcf0", tint: "#fffcf0", ink: "#100f0f", ink-2: "#403e3c", muted: "#64635e", accent: "#bc5216", accent-text: "#9d4310", glass-accent: "#6f2a00", danger: "#af3028", mesh: ["#ffe0c7", "#ffdad9", "#fbebcb", "#ece1f5"] }
    dark: { canvas: "#100f0f", tint: "#1c1b1b", ink: "#e6e4d9", ink-2: "#cecdc3", muted: "#92908a", accent: "#da702d", accent-text: "#de7331", glass-accent: "#ffc6a8", danger: "#e8705f", mesh: ["#411f03", "#3f191b", "#32240a", "#281b32"] }
  sage:  # 冷岩鼠尾草（经典）
    light: { canvas: "#f4f5f2", tint: "#fafbf8", ink: "#1a1f1c", ink-2: "#3d413e", muted: "#636764", accent: "#24837b", accent-text: "#1c6c66", glass-accent: "#004d49", danger: "#af3028", mesh: ["#cfefe0", "#cceef0", "#f6edcc", "#dbedf6"] }
    dark: { canvas: "#121513", tint: "#1c201d", ink: "#e2e8e4", ink-2: "#c5cac7", muted: "#8d928f", accent: "#39a99f", accent-text: "#59bdac", glass-accent: "#9ae6d7", danger: "#e8705f", mesh: ["#042e23", "#002a2e", "#28240c", "#112431"] }
  bluehour:  # 蓝调时刻（天色）
    light: { canvas: "#fbf5f9", tint: "#fefbfd", ink: "#192348", ink-2: "#2c3654", muted: "#363e56", accent: "#37518e", accent-text: "#223a6e", glass-accent: "#284074", danger: "#8e1919", sky: ["#a5c0eb", "#c3d4f2", "#e0dceb", "#f2e1ea"] }
    dark: { canvas: "#0b0f1f", tint: "#161c2c", ink: "#efe7ed", ink-2: "#dde0ec", muted: "#c7cad8", accent: "#9fb5de", accent-text: "#b7ccf0", glass-accent: "#c4d5f2", danger: "#ffa2a2", sky: ["#0e1738", "#1d3266", "#314978", "#443854"] }
  firstlight:  # 晨曦（天色）
    light: { canvas: "#fdf5ee", tint: "#fffbf8", ink: "#192241", ink-2: "#2e3552", muted: "#383e54", accent: "#445591", accent-text: "#2a3c73", glass-accent: "#2c3e76", danger: "#8e1919", sky: ["#b4bce9", "#d5c2e8", "#f7c4be", "#ffe1b3"] }
    dark: { canvas: "#0d0f1e", tint: "#191b2b", ink: "#f1e8de", ink-2: "#e6dee0", muted: "#cfc6cb", accent: "#f4c1a5", accent-text: "#ffd1b8", glass-accent: "#f0ccb8", danger: "#ffa4a4", sky: ["#161e45", "#35275c", "#5c2c42", "#633e28"] }
  haze:  # 晨雾（天色）
    light: { canvas: "#f3f7fb", tint: "#fefbfc", ink: "#142332", ink-2: "#2d3a47", muted: "#36404a", accent: "#3f6992", accent-text: "#264666", glass-accent: "#254565", danger: "#8e1919", sky: ["#a4cdf1", "#c6dff6", "#e7eff5", "#f8ebd4"] }
    dark: { canvas: "#091119", tint: "#151d25", ink: "#efe9de", ink-2: "#dce2e6", muted: "#c5cbd1", accent: "#9ec4e8", accent-text: "#aed0f2", glass-accent: "#bdd8f3", danger: "#ff9e9e", sky: ["#10243b", "#1e3d59", "#2c4454", "#3d3a2f"] }
  sunset:  # 夕焰（天色）
    light: { canvas: "#fdf5ee", tint: "#fffbf8", ink: "#2a1e44", ink-2: "#372e4d", muted: "#3e384e", accent: "#7c3367", accent-text: "#551a45", glass-accent: "#652953", danger: "#8c1717", sky: ["#ccb0e0", "#ebb2c9", "#fcbaa5", "#ffd797"] }
    dark: { canvas: "#120d1e", tint: "#1e192a", ink: "#f3e7dc", ink-2: "#ede2da", muted: "#d9ccc4", accent: "#f0a3d6", accent-text: "#f7b2df", glass-accent: "#f8c1e5", danger: "#ffadae", sky: ["#1b1038", "#4c1a42", "#75282c", "#6f3f1c"] }
  dusk:  # 暮紫（天色）
    light: { canvas: "#faf5fa", tint: "#fefbfe", ink: "#151c3e", ink-2: "#2e3450", muted: "#393e53", accent: "#814483", accent-text: "#59285c", glass-accent: "#5d2c60", danger: "#8c1717", sky: ["#b3b7e4", "#cfbce7", "#e6bce5", "#f6c3ca"] }
    dark: { canvas: "#0f0e1f", tint: "#1b1a2b", ink: "#eee7ee", ink-2: "#e8dfe9", muted: "#d2c8d8", accent: "#d8a5d9", accent-text: "#e3b2e4", glass-accent: "#edc5ed", danger: "#ffa4a4", sky: ["#0d1336", "#2b1d59", "#542a64", "#6b3143"] }
```

- 原型用 OKLCH 写（`tokens.js`），上面的十六进制由它换算。落地时 CSS 可以直接写 `oklch()`：WebView2 和手机浏览器都认。
- `mesh` 只是 4 个光斑的颜色。位置和大小见第 5.6 节。
- 作品上的角标（页数、剩余天数）用固定的“墨底白字”半透明胶囊 `rgb(18 18 22 / .62)`，不随配色变，也不带模糊；卡片操作钮 `⋯`（`.piece-edit`）按 LG3 实施单采用实墨底 `#28232d` 配白字（同样无模糊）；勾选圆点选中后用 `accent`。

## 3. Typography 【已定 Q9′ = 思源黑体 · 待 LG7】

**原则**：一套字体走天下。汉字、假名、拉丁字母和数字都由同一套字体出，不按语种或地区切换字形；字重不超过 600，层次靠字号和字重，不靠更浅的灰。

**选定字体**：**思源黑体（Noto Sans SC Variable）**，OFL 开源许可，离线内嵌约 4.5 MB，100–900 连续字重（匹配标题 450 等中间字重），自带假名与等宽数字，桌面和手机共用同一套字形。

- **未选理由**（对照样张见 `prototypes/liquid-glass/lab/fonts.html`）：更纱黑体 UI 为静态字重（每档 2.3 MB，缺连续中间字重）；HarmonyOS Sans SC 体积达 13.5 MB（为选定项 3 倍）且非 OFL；MiSans 简中包无假名，与“一套统一字体”冲突；微软雅黑 UI 不可分发，手机端会退回系统字体且仅 3 档字重。

**落地形态**：

- 随应用离线内嵌，按 unicode-range 切片，只加载用到的片（安装包增大约 4.5 MB）。
- 手机访问时也由电脑发给手机，桌面和手机同一套字形。
- `--sans`、`--display`、`--num` 统一为 `"Noto Sans SC Variable", system-ui, sans-serif`。删掉 `:lang(ja)` 方案与系统回退字体栈。

**字号与字重**（沿用阶梯，字重随可变字体细化）

```yaml
typography:
  body-md: { fontFamily: "Noto Sans SC Variable, system-ui, sans-serif", fontSize: 14px, fontWeight: 400, lineHeight: 1.55 }
  body-sm: { fontFamily: "Noto Sans SC Variable, system-ui, sans-serif", fontSize: 13px, fontWeight: 400 }
  label-sm: { fontFamily: "Noto Sans SC Variable, system-ui, sans-serif", fontSize: 12px, fontWeight: 400, letterSpacing: 0.01em }
  numeric-sm: { fontFamily: "Noto Sans SC Variable, system-ui, sans-serif", fontSize: 12px, fontWeight: 400, fontFeature: "\"tnum\" 1" }
  title-md: { fontFamily: "Noto Sans SC Variable, system-ui, sans-serif", fontSize: 16px, fontWeight: 450, lineHeight: 1.4, letterSpacing: -0.01em }
  title-lg: { fontFamily: "Noto Sans SC Variable, system-ui, sans-serif", fontSize: 26px, fontWeight: 450, lineHeight: 1.25, letterSpacing: -0.015em }
  wordmark: { fontFamily: "Noto Sans SC Variable, system-ui, sans-serif", fontSize: 17px, fontWeight: 500, letterSpacing: 0.02em }
  mobile:
    body-md: { fontSize: 15px }
    input: { fontSize: 16px }   # 小于 16px 时 iOS 会自动放大页面
```

- **玻璃上的字**：工具条档最小 13px / 400，选中项靠底块，不靠加粗到 600 以上。
- **画集编排**（`data-type="editorial"`）只换标题：衬线标题照旧，正文仍走统一字体。
- **清晰度**：实测在你的机器上（DPR 1.25）所有文字都是灰度抗锯齿，玻璃本身不损失锐度（笔画浓度差 ≤ 0.03）。字体本身的锐度以你在对照页上实看为准。

## 4. Layout 【沿用 + 已定 · 待 LG3–LG6】

沿用现有作品墙、对话框和手机网格的尺寸（旧版 `spacing` 表不变）。新增：

```yaml
spacing:
  masthead-height: 56px            # 顶栏只放浮动胶囊：字标、导航、搜索、导入、深浅色
  inspector-width: 380px           # 看图器右侧 Inspector；打开时大图从此刻的位置让位
  viewer-top: 64px
  viewer-bottom: 60px
  viewer-side: 72px                # 翻页钮所在的两侧
  settings-nav: 200px              # 设置页左侧分节导航，滚动时高亮当前节
  batchbar-bottom: 22px
  toast-bottom: 82px
  mobile:
    tabbar: { height: 60px, inset: 16px, bottom: 24px }   # 浮动标签栏：图库、X 收藏；右侧圆形搜索钮
    top-bar: 92px                  # 大标题，滚动后出现磨砂
    sheet-radius: 22px             # ⋯ 动作单，下拉关闭
```

## 5. 材质与护栏 【§5.1–5.6 已落地】

### 5.1 三档

| 档 | 用在 | 滑块 0 / 50 / 100 的 α（浅） | α（深） | 模糊 | 能用的字 |
| --- | --- | --- | --- | --- | --- |
| chrome 工具条 | 顶栏胶囊、批量条、看图器工具、提示条 | .86 / .60 / .30 | .84 / .54 / .26 | 22 / 28 / 32px | `ink` |
| popover 浮层 | 菜单、选择器、动作单 | .90 / .68 / .42 | .88 / .62 / .38 | 30 / 36 / 40px | `ink`、`ink-2`、`glass-accent` |
| panel 面板 | Inspector、命令面板、对话框 | .94 / .76 / .50 | .92 / .72 / .46 | 34 / 40 / 44px | 同上 |

- 表里是滑块原值；实际 α 由护栏换算（第 5.3 节）。
- **模糊预算**：α 越高，透过来的背景越少，半径按 `(1 − α) / 0.5` 缩小，最低缩到 45%。

### 5.2 材质（`data-glass`）

| 值 | 滤镜链 | 底色 | 用在 |
| --- | --- | --- | --- |
| `liquid` 液态（桌面默认） | 模糊 1px → 折射（斜面 20px、内取 24px、放大 10%，R/G/B 色散 ±18%）→ 亮度夹带 | 边缘一圈 10% α + 内缩的“芯”补足到护栏 α | 桌面默认（仅工具条胶囊挂透镜；大面板与浮层不挂透镜） |
| `frosted` 磨砂 | 模糊 → 亮度夹带 | 整块同一 α | 手机全部；非 Chromium；弱机兜底 |
| `solid` 实色 | 无 | 实色 `tint` | 系统“降低透明度” / “高对比度” / `forced-colors` 或用户自选 |

> 注：原“液态·中”（`liquid-medium`，模糊 4px / 无色散 / 边缘 35%）未选，仅保留在 `prototypes/liquid-glass/lab/liquid.html` 中作历史对照，不进入产品。

**液态参数**（`liquid.js` 的 `LEVELS.liquid`，与 `liquid.css` 的 `[data-glass="liquid"]` 一致）

```yaml
glass:
  optics:
    light: { saturate: 1.5, contrast: 0.62, brightness: 1.28 }   # 亮度夹带：逐像素把背景压进一个亮度窄带
    dark: { saturate: 1.45, contrast: 0.64, brightness: 0.62 }
  grain: { light: 0.035, dark: 0.045 }     # 96px 噪点，透明度固定、只让灰度随机
  sheen: { light: 0.10, dark: 0.05 }       # 顶光；深色下对浅色字是不利项，已计入护栏
  liquid:
    blur: 1px
    bezel: 20px
    depth: 24px
    magnify: 10%
    dispersion: 18%
    edge: 0.10
    spec: 1.6
    squish: 1.6
    core-inset: "22% min(10px, 22%)"       # 芯：上下 22%、左右 10px 以内；字只落在芯里
    rim: { width: "1px + .35px × 强度", highlight: "跟随指针的锥形高光 + 对角弱光", sweep: "进入 / 松手时沿边扫一圈 0.8s" }
```

**为什么上一版看着像磨砂**：
- 透镜排在模糊前面，折射被模糊抹掉了。
- 整块还铺着约 .6 的乳白底色，把斜面盖住了。

现在的做法：先模糊再折射；底色分成“边缘一圈薄 + 芯足量”，折射露在那一圈斜面上。

**顶栏 【已定 Q6′a】**：液态下滚动后不再铺整条玻璃带，胶囊也不压平，一直浮在作品上；顶部只留一条不模糊的渐隐，字标淡出。磨砂下照旧铺带。

**只有 Chromium 认得透镜**（`backdrop-filter: url()`，WebView2 可以）。其它浏览器整条声明失效，自动退回同一 α 的磨砂。

### 5.3 透明度滑块与护栏 【已定 Q2′ = 映射，默认 50】

- 一个滑块管三档，0（更实）到 100（更透），默认 50，存在本机（`ia-c-glass`）。
- **映射（已定）**：把整条滑块压进 `[下限, 最实]`，`α = floor + (top − floor) × (1 − k)`。每一格都有变化，100 刚好贴在“刚好看得清”的下限上。
- **未选方案**：托底（`max(原值, floor)`）在 50–78 之间会卡住不动（中性深色浮层从 50 起即无变化），对照见 `prototypes/liquid-glass/lab/guard.html`。

**下限表**（滑块 100 时的 α，精确到 `.005` 向上取整，与 `tokens.js` 一致；由测试核对，改配色后重算）

| 配色 | 浅·工具条 | 浅·浮层 | 浅·面板 | 深·工具条 | 深·浮层 | 深·面板 |
| --- | --- | --- | --- | --- | --- | --- |
| 美术馆中性 | .330 | .595 | .595 | .320 | .625 | .625 |
| 温润画纸 | .330 | .590 | .590 | .385 | .540 | .540 |
| 冷岩鼠尾草 | .385 | .630 | .630 | .375 | .585 | .585 |
| 蓝调时刻 | .420 | .605 | .605 | .350 | .490 | .490 |
| 晨曦 | .415 | .605 | .605 | .345 | .500 | .500 |
| 晨雾 | .405 | .615 | .615 | .345 | .490 | .490 |
| 夕焰 | .420 | .585 | .585 | .350 | .510 | .510 |
| 暮紫 | .390 | .585 | .585 | .350 | .505 | .505 |

### 5.4 可读性护栏（不变量）

- **最坏背景**：RGB 立方体 5 级网格（125 色）。
  - 模糊只会取平均，所以一大片纯色就是任何作品能给出的最坏情况。
  - 本轮用 17 级网格（4913 色）复核：最低仍是 4.600，没有更差的组合。
  - 所以液态的色散拼出任意颜色也不会更差。
- **模型**：背景 → 亮度夹带（按 Chromium 实测：在 sRGB 上逐步计算、每步截断）→ 底色 α → 颗粒 → 顶光（只对浅色字计入）。
- **不变量**：
  - 玻璃上的每种字在最坏背景上都 ≥ 4.6。
  - 滑块 100 时，α 最多比下限厚 .01。
  - 液态的“芯”与边缘叠起来正好等于护栏 α，所以字所在的地方和磨砂完全一样。
  - 深色模式不画落在字背后的白色指针高光。
- **新增配色**：跑一遍 `alphaFloor`，把结果填进下限表，测试会核对。

### 5.5 模糊预算

- 同屏最多：顶栏胶囊若干 + 1 个浮层 + 1 个面板。看图器空白处是预模糊的单图底（第 5.7 节），不用实时模糊。
- **不对模糊半径做动画**，开合只动 opacity。
- **实测**（Windows Chrome，RTX 4060 Laptop / 180Hz）：
  - `lab/blur-bench.html` 20 个场景全部 180fps 封顶（p95 5.7ms，慢帧 0）。
  - `lab/liquid.html` 磨砂 / 液态·中 / 液态三档全部 180fps（p95 5.6–5.7ms，慢帧 0）。
  - **核显与 WebView2 实机未测**（纳入 LG1 / LG5 的 B 级验收），因此预算按保守原则约束：透镜（含三通道色散）**只挂在工具条胶囊上**，绝不挂在大面积浮层或面板上；顶栏液态下不铺整条全宽模糊带，反向节省一整个全宽模糊层；弱机可随时在设置里切回 `frosted` 或 `solid`。
- **静止时零开销**：背后不动就不重画，也没有常驻动画。
- **手机**：只留顶栏和标签栏两层磨砂（外加临时的动作单），模糊比桌面低一档（14px / 20px）。

### 5.6 色雾画布 【已落地】

- 经典 3 套用 4 个径向光斑，静止不动（不漂移，也不随滚动视差）。
- 天色 5 套是视口固定的四段天幕：天顶 0% → 34% → 70% → 地平线 100%，不叠色雾。
- 画布上的字（`ink` / `ink-2` / `muted`）在 `canvas` 和每个光斑色上都 ≥ 4.6，由测试核对。

### 5.7 看图器背景 【已定 Q5 = A · 待 LG5】

- **作品房间**：打开时把当前作品缩成 64px、模糊、提亮或压暗，烘焙成一张静态底。底上叠作品主色的一点点光，作为看图器空白处的背景。
- 不实时模糊背后的作品墙；作品墙上对应的那张缩略图在飞行期间隐藏。

### 5.8 阴影

沿用“贴地短影 + 柔和远影”两层纯黑阴影（`--float-s` 给工具条，`--float` 给浮层与面板）。深色加重。

## 6. Shapes 【已落地】

同心圆角：**内圆角 = 外圆角 − 内边距**。胶囊只给玻璃小控件。

```yaml
rounded:
  card: 10px          # 作品卡
  popover: 14px       # 菜单、选择器；内边距 6 → 菜单项 8
  item: 8px
  panel: 22px         # Inspector、命令面板；内边距 12 → 面板内块 10
  inset: 10px
  full: 9999px        # 工具条胶囊、批量条、提示条、开关、分段控件
  mobile: { sheet: 22px, phone-card: 10px }
```

## 7. Motion 【已定 Q3 = A · 待 LG5】

**原则**：
- 每个动作都可以打断：从此刻的位置和速度接着走，新动画的起点对齐到打断的那一刻。
- 只动 transform（translate / scale）和 opacity。
- 关键帧由弹簧解析解采样成 WAAPI 的 `linear`，跑在合成线程。

**令牌**（`response` 秒 / 阻尼比 `damping`）

```yaml
motion:
  snappy: { response: 0.32, damping: 0.90, settle: 350ms, overshoot: 0.2% }   # 菜单下钻、浮层弹出、批量条收起
  smooth: { response: 0.42, damping: 1.00, settle: 608ms, overshoot: 0 }      # 看图器飞入飞回、作品墙重排、Inspector 让位、动作单
  lively: { response: 0.48, damping: 0.74, settle: 658ms, overshoot: 3.2% }   # 批量条、提示条出现，开关圆钮，进场依次弹出
  press: { response: 0.20, damping: 0.92 }        # 按下：快、不回弹
  release: { response: 0.42, damping: 0.62, overshoot: 8.4% }   # 松手：明显回弹一次
  travel: { response: 0.38, damping: 0.76 }       # 选中胶囊滑行
  grow-position: { response: 0.32, damping: 0.86 }   # 浮层从按钮长出：位移
  grow-size: { response: 0.40, damping: 0.72 }       # 浮层尺寸：落点略超再收回
  fade-reduced: 120ms
```

**动作清单**（`liquid.js`）

- **press 按下**：
  - 玻璃胶囊横鼓、竖压（液态 ×1.6）；工具条里的按钮自己缩到 .95，整条工具条跟着鼓一下。
  - 其它按钮等比缩到 .96。
  - 松手用 `release`。作品卡按压缩到 .975。
- **pull 拉拽**：带 `data-pull` 的胶囊（看图器返回、翻页）按住往外拖，最多被拉出 8px，并顺势拉长、横向变细；在按钮外松手不触发。
- **travel 滑行**：
  - 分段控件、顶栏导航、Inspector 标签的选中底块会滑行，越快越长、越扁，可以中途改道。
  - 液态下有一片透镜跟着滑，经过的字被放大、弯折，停稳后淡出。
- **grow 生长**：
  - 菜单、选择器、命令面板从触发它的按钮（右键时从那个点）长出来，内容晚 40ms 淡入，并从 1.04 收到 1。
  - 关闭时缩回按钮；缩到一半再点同一个按钮，从当前速度长回去。
  - 同一按钮再点一次就收起。
- **cascade 进场**：启动时顶栏胶囊依次弹出（间隔 40ms），然后首屏作品卡从左上往右下扫一遍（间隔 22ms，最多 24 张）。切换场景时只扫作品卡。
- **switch 开关**：圆钮滑过时鼓起、拉长，液态下变成一颗小玻璃。
- **深色环境光**：悬停作品卡时，作品自己的颜色在它身后泛出一圈克制的光（模糊 28px、不透明度 .42，只在深色、只在悬停时）。
- **删除 `jelly`**：现在 `motion.css` 里定义了它，但没有任何规则在用。`bouncy` / `gentle` / `settle` 一并由上表替换。
- **手机**：
  - 只保留核心手势：看图器打开与下拉关闭（接手指速度）、动作单下拉关闭、按压反馈。
  - 不做进场依次弹出、滑行透镜和环境光。
- **减少动效**：全部改成直接到位或 120ms 淡入淡出。

## 8. 退回规则 【已落地】

| 来源 | 开关 | 效果 |
| --- | --- | --- |
| 系统“动画效果”关 / `prefers-reduced-motion` | `data-motion="reduced"` | 第 7 节的减少动效 |
| 设置 → 外观 → 减少动效（开关） | 同上 | 同上；系统已关时这里也是开，不能反过来打开 |
| 系统“透明效果”关 / `prefers-reduced-transparency` | `data-glass="solid"` | 三档全部实色，透明度滑块变灰并说明原因；不影响经典色雾 |
| `prefers-contrast: more` | `data-glass="solid"` + `data-mesh="flat"` | 三档全部实色，经典色雾锁为纯色（不写回偏好） |
| `forced-colors: active` | `data-glass="solid"` + `data-mesh="flat"` | 系统颜色，不画光边、颗粒与色雾（不写回偏好） |
| 设置 → 外观 → 材质 | `data-glass` = `liquid` / `frosted` / `solid` | 第 5.2 节（默认 `liquid`） |
| 非 Chromium 浏览器 | 不变 | 透镜声明失效，自动成为同一 α 的磨砂 |
| 手机（/m/） | `data-glass` 最高到 `frosted` | 性能优先 |
| 设置 → 外观 → 色雾（经典 3 套） | `data-mesh` = `static` / `flat` | 默认 `static`；关掉后画布为纯色；天色主题下禁用并保留经典勾选 |

## 9. Voice & Content 【已落地】

- **一件事一个名字**：
  - “移入回收站…”出现在所有入口：右键、⋯、Del、批量条。
  - “永久删除…”只出现在回收站。
- **命名**：动词在前；后面会弹确认框的带“…”；快捷键只在桌面显示，手机不显示。
- **说清代价**：会计费的动作写明（“重新分析（会计费）”、“同步前会再确认一次费用”）。

## 10. Components 【动作表与桌面菜单已落地 · 其余待 LG4–LG6】

- **动作表**（`commands.js`，唯一来源）。
  - 字段：`id`、名字、图标、快捷键、危险标记、何时可用、出现在哪些场景、拼音首字母别名、执行函数。
  - 菜单、命令面板、快捷键、批量条都只引用 `id`。
- **菜单组件**：右键、⋯、“显示▾”、X 收藏的拆分按钮、回收站“更多▾”、批量条“⋯”、看图器“⋯”共用一个组件。
  - 二级菜单**就地下钻**（Q4 = B）：同一个浮层里，新一页从右滑入，顶部是“‹ 返回”，高度随内容弹簧过渡；不侧开级联。
  - 键盘：↑ ↓ Home End 选择；→ 进入下一级；← 或 Esc 返回上一级；Enter 执行；Tab 关闭。
  - 手机上是底部动作单：同一张动作表、同样下钻，下拉关闭时接手指速度。
- **命令面板**（Ctrl K）：
  - 搜索范围：命令、作品、作者、标签、设置项。
  - 前缀：`>` 只搜命令，`@` 搜作者，`#` 搜标签。
  - 拼音首字母只用于命令和设置项（`hsz` → 回收站）。
  - 看图器开着时，作品类命令作用于当前作品。
  - 面板从顶栏搜索框长出来。
- **Inspector**：看图器右侧 380px，标签“信息 / 编辑 / AI 分析”，I / E 切换，Esc 先关它。
- **设置**：左侧分节导航，右侧连续滚动并高亮当前节。外观一节包含：色板卡片（经典 / 天色分组）、深浅色、透明度滑块和读数、材质、减少动效（开关）、排版。
- **分段控件与开关**：分段控件的选中底块会滑行（第 7 节 travel）。开关用于二选一的设置。
- **作品卡**：
  - 角标与勾选是墨底白字的实色胶囊，不带模糊。
  - ⋯ 在悬停或聚焦时出现。
  - 悬停时抬起 2px，深色下有环境光。
- **手机第一批**（Q8 = A）：
  - 浮动标签栏（图库、X 收藏）加圆形搜索钮。
  - 每张卡有 ⋯ 动作单。
  - 原地打开的看图器，下拉关闭。
  - 长按交给系统保存，输入框 16px。
  - 不动配对和鉴权。

```yaml
components:
  glass-capsule: { rounded: full, height: 32-38px, padding-x: 13-16px, material: "第 5.2 节", text: ink }
  menu: { rounded: 14px, padding: 6px, item-height: 32px, item-rounded: 8px, min-width: 236px, tier: popover, submenu: drill-in-place }
  action-sheet: { rounded: 22px, tier: popover, cancel-height: 48px, drag-close: "位移 > 90px 或速度 > 700px/s" }
  command-palette: { width: "min(620px, 100% − 40px)", top: 12%, rounded: 22px, tier: panel }
  inspector: { width: 380px, rounded: 22px, tier: panel, tabs: [信息, 编辑, AI 分析] }
  switch: { width: 46px, height: 28px, knob: 24px }
  segmented: { height: 28-32px, rounded: full, indicator: travel }
  badge: { background: "rgb(18 18 22 / .62)", text: "#fff", backdrop-filter: none }   # 页数、剩余天数；卡片 ⋯ 为实墨底 #28232d；勾选选中后用 accent
```

## 11. Do's and Don'ts 【已定】

**要**

- 只有浮在作品上的工具才是玻璃；作品墙、列表、设置正文都是实的。
- 玻璃上的字只用 `ink` / `ink-2` / `glass-accent`（工具条档只用 `ink`）。
- 液态胶囊里的字只放在“芯”里。
- 同一件事只有一个名字，只在动作表里定义一次。
- 动画只动 transform 和 opacity，并且都可以打断。

**不要**

- 不在玻璃里套玻璃（滑行透镜除外）。
- 不让 `muted`、占位字、灰字上玻璃。
- 不对模糊半径或 `border-radius` 做动画。
- 角标不用模糊。
- 色雾不漂移，也不随滚动视差。
- 不把透镜挂在大面板或大片平底上：平底上的透明玻璃看起来只是一块灰胶囊。
- 液态胶囊之间至少留 8px：靠得太近，边缘的折射会互相打架。

## 12. 验收要点（B 级，你来验）

| 包 | 看什么 |
| --- | --- |
| LG1 | 白底线稿、夜景、霓虹这几类最难的作品上：三档 × 浅深 × 滑块 0 / 50 / 100 都看得清；滑块每一格都有变化；关掉 Windows 透明效果后变成实色；液态和磨砂一眼能分清 |
| LG2 | 色雾不抢作品、不把作品颜色带偏；开关色雾对比 |
| LG3 | 几秒能找到“在资源管理器中显示”；下钻不迷路；Esc 逐层返回；所有入口的命名一致 |
| LG5 | 飞行中按 Esc 再马上点同一张，不跳；按压、滑行、生长的手感；减少动效 |
| LG6 | iOS Safari、安卓 Chrome、微信里：标签栏、动作单、下拉关闭；长按存图 |
| LG7 | 思源黑体在你屏幕上的 12–13px 小字清晰度；日文标题观感 |

**整体**：LG1、LG5 签收前，在 Windows 上复跑 `prototypes/liquid-glass/lab/blur-bench.html` 和 `prototypes/liquid-glass/lab/liquid.html` 的“测帧”，有条件的话在核显上也跑一次。标准是 p95 ≤ 16.7ms。

## 13. 从 V2 迁移 【材质已落地 · 动效与看图器待 LG5】

- **`ia-c-glass`**：数值照旧读取，但含义变了。
  - 改为映射护栏后，同样的 50 会比现在更实，因为下限托住了透明的一端。
  - 不做数值换算。
- **`ia-c-palette`**：8 个 id 不变，色值按第 2 节更新。
- **新存档 `ia-c-reduced-motion`**：布尔字符串，默认关闭。系统限制不写回偏好。
- **新存档 `ia-c-material`**：默认 `liquid`（可选 `liquid` / `frosted` / `solid`），手机端忽略。
- **新存档 `ia-c-mesh`**：默认 `static`（可选 `static` / `flat`），高对比度与强制颜色下锁为 `flat` 且不写回偏好。
- **删掉的东西**：
  - V2 的 0 / 50 / 100 插值表和“水灵水晶”光泽四层。
  - `sheet-muted` / `sheet-accent`。
- **留到 LG5 再删**
  - `jelly` / `bouncy` / `gentle` / `settle` 四条曲线。
  - 看图器纱的实时模糊与半径动画（`theme-quiet.css:460`）。
  - `fx.js:507` 和 `fx.js:577` 里的 `borderRadius` 关键帧。
