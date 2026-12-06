---
version: alpha
name: Amairo 静展（quiet）
description: Amairo 桌面图库（/c/）与手机浏览（/m/）共用的静展主题。作品是主角，界面退后：实色画布、浮在内容上的三档玻璃、两套轻字重排版、克制的弹簧动效。
---

# Amairo 设计规范

> **这份文件是说明，不是事实来源。** 唯一事实来源是 CSS 和 JS：`@src/main/resources/static/c/theme-quiet.css`（令牌与主题）、`@src/main/resources/static/c/theme-mode.js`（玻璃透明度滑块模型）、`@src/main/resources/static/c/motion.css`（动效曲线与时长）。手机端在 `@src/main/resources/static/m/app.css` 里另做排版，令牌和桌面共用。两边不一致时以代码为准，并修正本文件。
>
> - 格式遵循 [DESIGN.md 规范](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md)。该规范目前是 **alpha 版**，令牌结构和工具链都可能变。
> - 内容按 extract-design-md 的“源码模式”，从现有 CSS 和 JS 只读反推，没有自创数值。下文的颜色值与 CSS 有效值逐项一致：配色里没写的值继承“美术馆中性”。
> - **维护**：改动令牌的工作包，签收时一并核对本文件。玻璃方向（见 `prototypes/glass-atmosphere/README.md`）选定并落地后，再更新“Elevation & Depth”和玻璃相关令牌；在那之前，本文件描述的是**现状**（V2 水灵水晶 + R4.2）。
> - 所有界面相关的 AI 协作（Gemini、Codex、Claude）改 UI 前先读这份文件。

## Overview

静展（quiet）取自美术馆：墙面安静，灯光只照在作品上。界面的每一层都在为作品让路。

- **四层，由后到前**
  1. **画布**：经典三套是纯色；天色五套是视口固定的四段垂直天幕。不画光晕。
  2. **作品**：平放，一圈极细内描边把白底作品和页面分开；悬停时投影取作品自己的颜色。
  3. **玻璃**：只有浮在另一层上面的东西才是玻璃，分薄、中、厚三档。最底层（作品墙、筛选条、设置页、X 页）始终实色。
  4. **环境光**：只在看图器里，取当前作品主色的一点点，只铺在作品那一块。
- **色彩比例**：画布 60 · 墨色 30 · 点睛 10。主按钮是黑白反色；唯一的点睛色只给焦点、选中、已选条件和链接；红色只给删除。没有紫蓝发光。唯一的渐变是天色五套的天幕。
- **配色**：经典三套是 `neutral` 美术馆中性（默认）、`paper` 温润画纸、`sage` 冷岩鼠尾草；天色五套是 `bluehour` 蓝调时刻、`firstlight` 晨曦、`haze` 晨雾、`sunset` 夕焰、`dusk` 暮紫。每套都有浅色和深色。由 `<html>` 上的 `data-palette`、`data-mode` 切换，`theme-mode.js` 在首屏前写入。
- **排版**：`data-type` 二选一，`modern` 现代轻无衬线（默认）或 `editorial` 画集编排。

## Colors

色值按 `colors.<配色>.<light|dark>.<角色>` 分组。顶层 `primary` 是默认配色（美术馆中性浅色）的主按钮色，满足规范“必须定义 primary”的要求；切换配色或深浅时，以各组里的同名角色为准。

| 角色 | 用途 |
| --- | --- |
| `paper` / `paper-2` / `card` | 画布、次画布（输入框和墙面占位底）、卡片与实色面板 |
| `ink` / `ink-2` | 正文和标题墨色；次要正文、玻璃上的说明字 |
| `muted` | 说明性小字，在画布、次画布、卡片上对比度都不低于 4.6 |
| `faint` | 只给占位文字、快捷键提示、不可用项；悬停描边（CSS `--hover-edge`）与它同值 |
| `line` | 分隔线、次按钮描边 |
| `accent` / `accent-text` / `accent-hi` / `accent-soft` | 点睛：焦点环与选中、链接文字（对比度 ≥ 4.6）、悬停时略亮、浅底 |
| `sheet-muted` / `sheet-accent` | 玻璃文字面板（信息栏、编辑面板、对话框）里的小字和链接，比页面上更深一档 |
| `button-hover` / `button-hover-edge` / `button-press` | 次按钮悬停的面与描边、按下的面 |
| `veil` | 看图器空白处那层纱的底色 |
| `danger` / `warn` | 删除与错误；警告 |
| `sky-1` … `sky-4` | 天色五套的天幕：天顶 0% → 中空 34% → 云霞 70% → 地平线余晖 100%（`180deg`） |

`colors.glass` 是玻璃三档在**滑块默认值 50** 时的底色，以美术馆中性为例。别的配色把 `rgb()` 里的三个数换成该配色的 `card`：CSS 里的 `--tint` 和 `--panel-rgb` 恒等于 `card`。玻璃是半透明的，实际观感取决于背后的内容，见“Elevation & Depth”。

```yaml
colors:
  primary: "#111112"
  on-primary: "#fbfbfa"
  error: "#b83e34"
  neutral:
    light: { paper: "#fbfbfa", paper-2: "#f2f2f0", card: "#ffffff", ink: "#111112", ink-2: "#404040", muted: "#6c6c6c",
      faint: "#8b8b8b", line: "#e4e4e3", accent: "#2f4dd4", accent-text: "#2f4dd4", accent-hi: "#5971dd", accent-soft: "#e7eaf6",
      sheet-muted: "#5a5a5a", sheet-accent: "#2f4dd4", button-hover: "#f4f4f4", button-hover-edge: "#cccccc", button-press: "#ececec", veil: "#f0f0f0",
      danger: "#b83e34", warn: "#8a5a17" }
    dark: { paper: "#0e0f10", paper-2: "#161719", card: "#1a1b1d", ink: "#ededeb", ink-2: "#c0c1bf", muted: "#848584",
      faint: "#676868", line: "#292a2a", accent: "#8fa6ff", accent-text: "#8fa6ff", accent-hi: "#8fa6ff", accent-soft: "#232736",
      sheet-muted: "#989998", sheet-accent: "#8fa6ff", button-hover: "#232426", button-hover-edge: "#3b3b3c", button-press: "#2b2c2d", veil: "#0b0b0c",
      danger: "#e8786c", warn: "#d9b26a" }
  paper:
    light: { paper: "#f7f5f0", paper-2: "#eeeae2", card: "#fcfaf6", ink: "#24201b", ink-2: "#4e4b46", muted: "#6c6863",
      faint: "#898681", line: "#e2e0db", accent: "#c4623f", accent-text: "#a15034", accent-hi: "#d08165", accent-soft: "#f2e6de",
      sheet-muted: "#595550", sheet-accent: "#a15034", button-hover: "#f2f0ec", button-hover-edge: "#cdcac5", button-press: "#ebe9e4", veil: "#eeebe6",
      danger: "#b83e34", warn: "#8a5a17" }
    dark: { paper: "#171614", paper-2: "#1f1d1a", card: "#24221f", ink: "#ece6dc", ink-2: "#c1bcb4", muted: "#8e8a84",
      faint: "#706d68", line: "#312f2c", accent: "#db8462", accent-text: "#db8462", accent-hi: "#db8462", accent-soft: "#362820",
      sheet-muted: "#a49f98", sheet-accent: "#db8462", button-hover: "#2d2b28", button-hover-edge: "#42403c", button-press: "#34322e", veil: "#11110f",
      danger: "#e8786c", warn: "#d9b26a" }
  sage:
    light: { paper: "#f4f5f2", paper-2: "#e9ece6", card: "#fafbf8", ink: "#1a1f1c", ink-2: "#464a47", muted: "#666a67",
      faint: "#858885", line: "#dee0dd", accent: "#6b8473", accent-text: "#586c5e", accent-hi: "#899d8f", accent-soft: "#e6eae5",
      sheet-muted: "#535754", sheet-accent: "#586c5e", button-hover: "#f0f1ee", button-hover-edge: "#c8cac7", button-press: "#e8e9e6", veil: "#eaebe8",
      danger: "#b83e34", warn: "#8a5a17" }
    dark: { paper: "#121513", paper-2: "#191d1a", card: "#1c201d", ink: "#e2e8e4", ink-2: "#b8beba", muted: "#848986",
      faint: "#676c69", line: "#2b2e2c", accent: "#8faa98", accent-text: "#8faa98", accent-hi: "#8faa98", accent-soft: "#262d28",
      sheet-muted: "#999e9b", sheet-accent: "#8faa98", button-hover: "#252926", button-hover-edge: "#3c3f3d", button-press: "#2c302d", veil: "#0e100e",
      danger: "#e8786c", warn: "#d9b26a" }
  bluehour:
    light: { paper: "#fbf5f9", paper-2: "#f2eaf0", card: "#fefbfd", ink: "#192348", ink-2: "#2c3654", muted: "#363e56",
      faint: "#4e566d", line: "#e4dde2", accent: "#36518e", accent-text: "#233a6e", accent-hi: "#536fa9", accent-soft: "#e1eafb",
      sheet-muted: "#4e566d", sheet-accent: "#233a6e", button-hover: "#f5eff3", button-hover-edge: "#cec8cd", button-press: "#ede6ec", veil: "#f1ebef",
      danger: "#8e1919", warn: "#8a5a17", sky-1: "#a6c0eb", sky-2: "#c3d4f2", sky-3: "#e0dceb", sky-4: "#f2e1ea" }
    dark: { paper: "#0b0f1f", paper-2: "#0f162c", card: "#161c2c", ink: "#efe7ed", ink-2: "#dde0ec", muted: "#c7cad8",
      faint: "#9ea3b5", line: "#252c40", accent: "#9fb5de", accent-text: "#b7ccf0", accent-hi: "#9fb5de", accent-soft: "#252a34",
      sheet-muted: "#9f9b9f", sheet-accent: "#b7ccf0", button-hover: "#1f2434", button-hover-edge: "#353b4e", button-press: "#232a40", veil: "#050817",
      danger: "#ffa2a2", warn: "#d9b26a", sky-1: "#0e1738", sky-2: "#1d3266", sky-3: "#314978", sky-4: "#443854" }
  firstlight:
    light: { paper: "#fdf5ee", paper-2: "#f5ebe1", card: "#fffbf8", ink: "#192241", ink-2: "#2e3552", muted: "#383e54",
      faint: "#51576c", line: "#e6ded6", accent: "#435591", accent-text: "#2b3c73", accent-hi: "#6273ab", accent-soft: "#e3e9fb",
      sheet-muted: "#4f566a", sheet-accent: "#2b3c73", button-hover: "#f7f0e9", button-hover-edge: "#d0c9c2", button-press: "#f0e7de", veil: "#f3ebe4",
      danger: "#8e1919", warn: "#8a5a17", sky-1: "#b4bce9", sky-2: "#d5c2e8", sky-3: "#f7c4be", sky-4: "#ffe1b3" }
    dark: { paper: "#0d0f1e", paper-2: "#13152b", card: "#191b2b", ink: "#f1e8de", ink-2: "#e6dee0", muted: "#cfc6cb",
      faint: "#a79fa4", line: "#282b3e", accent: "#f4c1a5", accent-text: "#ffd1b8", accent-hi: "#f4c1a5", accent-soft: "#332721",
      sheet-muted: "#a19c97", sheet-accent: "#ffd1b8", button-hover: "#212332", button-hover-edge: "#383a4d", button-press: "#27293e", veil: "#070816",
      danger: "#ffa4a4", warn: "#d9b26a", sky-1: "#161e45", sky-2: "#35275c", sky-3: "#5c2c42", sky-4: "#633e28" }
  haze:
    light: { paper: "#f3f7fb", paper-2: "#e8eef2", card: "#fafcfe", ink: "#142332", ink-2: "#2d3a47", muted: "#36404a",
      faint: "#4f5963", line: "#dce0e4", accent: "#3f6992", accent-text: "#264666", accent-hi: "#5e86ad", accent-soft: "#dfebf8",
      sheet-muted: "#4e5861", sheet-accent: "#264666", button-hover: "#eef2f4", button-hover-edge: "#c7cbce", button-press: "#e5e9ed", veil: "#e9edf1",
      danger: "#8e1919", warn: "#8a5a17", sky-1: "#a4cdf1", sky-2: "#c6dff6", sky-3: "#e7eff5", sky-4: "#f8ebd4" }
    dark: { paper: "#091119", paper-2: "#0d1923", card: "#151d25", ink: "#efe9de", ink-2: "#dce2e6", muted: "#c5cbd1",
      faint: "#9ca3aa", line: "#242e37", accent: "#9ec4e8", accent-text: "#aed0f2", accent-hi: "#9ec4e8", accent-soft: "#222b35",
      sheet-muted: "#a09c97", sheet-accent: "#aed0f2", button-hover: "#1e252d", button-hover-edge: "#343d46", button-press: "#222d37", veil: "#040a11",
      danger: "#ff9e9e", warn: "#d9b26a", sky-1: "#10243b", sky-2: "#1e3d59", sky-3: "#2c4454", sky-4: "#3d3a2f" }
  sunset:
    light: { paper: "#fdf5ee", paper-2: "#f5ebe1", card: "#fffbf8", ink: "#2a1e44", ink-2: "#372e4d", muted: "#3e384e",
      faint: "#565066", line: "#e6ded6", accent: "#7c3367", accent-text: "#551a45", accent-hi: "#965581", accent-soft: "#f6e3ef",
      sheet-muted: "#58536a", sheet-accent: "#551a45", button-hover: "#f7f0e9", button-hover-edge: "#d0c9c2", button-press: "#f0e7de", veil: "#f3ebe4",
      danger: "#8c1717", warn: "#8a5a17", sky-1: "#ccb0e0", sky-2: "#ebb2c9", sky-3: "#fcbaa5", sky-4: "#ffd796" }
    dark: { paper: "#120d1e", paper-2: "#1a122b", card: "#1e192a", ink: "#f3e7dc", ink-2: "#ede2da", muted: "#d9ccc4",
      faint: "#b3a59c", line: "#2e293e", accent: "#f0a3d6", accent-text: "#f7b2df", accent-hi: "#f0a3d6", accent-soft: "#36232f",
      sheet-muted: "#a29c96", sheet-accent: "#f7b2df", button-hover: "#262132", button-hover-edge: "#3d384c", button-press: "#2d273e", veil: "#0b0616",
      danger: "#ffadad", warn: "#d9b26a", sky-1: "#1b1038", sky-2: "#4c1a42", sky-3: "#75282c", sky-4: "#6f3f1c" }
  dusk:
    light: { paper: "#faf5fa", paper-2: "#f2eaf2", card: "#fefbfe", ink: "#151c3e", ink-2: "#2e3450", muted: "#393e53",
      faint: "#52576b", line: "#e4dde4", accent: "#814483", accent-text: "#59285c", accent-hi: "#9d639f", accent-soft: "#f3e4f3",
      sheet-muted: "#4f566b", sheet-accent: "#59285c", button-hover: "#f4eff4", button-hover-edge: "#cec8ce", button-press: "#ede6ed", veil: "#f0ebf0",
      danger: "#8c1717", warn: "#8a5a17", sky-1: "#b3b7e4", sky-2: "#cfbce7", sky-3: "#e6bce5", sky-4: "#f6c3ca" }
    dark: { paper: "#0f0e1f", paper-2: "#16142c", card: "#1b1a2b", ink: "#eee7ee", ink-2: "#e8dfe9", muted: "#d2c8d8",
      faint: "#aba0b2", line: "#2a2a3f", accent: "#d8a5d9", accent-text: "#e3b2e4", accent-hi: "#d8a5d9", accent-soft: "#322532",
      sheet-muted: "#9f9b9f", sheet-accent: "#e3b2e4", button-hover: "#232233", button-hover-edge: "#3a394e", button-press: "#29283f", veil: "#080717",
      danger: "#ffa4a4", warn: "#d9b26a", sky-1: "#0d1336", sky-2: "#2b1d59", sky-3: "#542a63", sky-4: "#6b3143" }
  glass:
    light: { thin: "rgb(255 255 255 / 0.45)", bar: "rgb(255 255 255 / 0.5)", panel: "rgb(255 255 255 / 0.55)" }
    dark: { thin: "rgb(26 27 29 / 0.34)", bar: "rgb(26 27 29 / 0.4)", panel: "rgb(26 27 29 / 0.44)", masthead: "rgb(26 27 29 / 0.6)" }
  fill:
    light: { hover: "rgb(17 17 18 / 0.05)", separator: "rgb(17 17 18 / 0.09)", separator-strong: "rgb(17 17 18 / 0.16)", field: "rgb(17 17 18 / 0.045)", well: "rgb(17 17 18 / 0.035)", scrim: "rgba(0, 0, 0, .3)" }
    dark: { hover: "rgb(237 237 235 / 0.07)", separator: "rgb(237 237 235 / 0.1)", separator-strong: "rgb(237 237 235 / 0.18)", field: "rgb(237 237 235 / 0.07)", well: "rgb(237 237 235 / 0.045)", scrim: "rgba(0, 0, 0, .42)" }
    sky-light: { well: "rgb(254 251 253 / 0.48)" }
    sky-dark: { well: "rgb(22 28 44 / 0.44)" }
```

- `fill` 组是半透明的墨色填充：玻璃里的悬停、分隔线、输入框、凹面（`well`）。它们按 `ink` 着色，所以会跟着配色变；上面列的是美术馆中性的值。天色五套的凹面改为按 `card` 着色的 `.48`（浅）/ `.44`（深），才能浮在天幕上。`sky-light` / `sky-dark` 以蓝调时刻为例。
- 深色顶栏比普通中档玻璃多 `.2` 不透明度，上限 `.9`，压在任意作品上导航字也读得清。默认档就是 `.60`。
- 每套的 `muted` 和 `accent-text` 对比度由 `c-theme.test.js` 逐套核对。

## Typography

全站只用系统字体，字重不超过 500，不用大粗体。层次靠字号和字重，不靠更浅的灰。

- **两套排版**，由 `data-type` 切换：
  - `modern`：Segoe UI Variable 的 Text / Display 两个光学尺寸，中文回落微软雅黑 UI。标题字重 350，字距 -0.015em。
  - `editorial`：细衬线标题 + 几何无衬线正文，标题字重 400，字距 -0.02em。
- **字号阶梯**：正文 14px（桌面）/ 15px（手机）；说明、标签与小控件 12 / 13px；16px 及以上只给标题，用 Display 字体和标题字重。
- **数字**：等宽数字（`tabular-nums lining-nums`）只给会变的数，比如计数、页码、时间、尺寸。正文和标题里的数字用比例字形。
- **字距**：12px 的标签与说明放开 0.01em（编辑排版 0.02em）。

```yaml
typography:
  body-md: { fontFamily: "Segoe UI Variable Text, SF Pro Text, -apple-system, Helvetica Neue, PingFang SC, Microsoft YaHei UI, Noto Sans CJK SC, sans-serif", fontSize: 14px, fontWeight: 400, lineHeight: 1.6 }
  body-sm: { fontFamily: "Segoe UI Variable Text, SF Pro Text, -apple-system, Helvetica Neue, PingFang SC, Microsoft YaHei UI, Noto Sans CJK SC, sans-serif", fontSize: 13px, fontWeight: 400 }
  label-sm: { fontFamily: "Segoe UI Variable Text, SF Pro Text, -apple-system, Helvetica Neue, PingFang SC, Microsoft YaHei UI, Noto Sans CJK SC, sans-serif", fontSize: 12px, fontWeight: 400, letterSpacing: 0.01em }
  numeric-sm: { fontFamily: "Segoe UI Variable Text, SF Pro Text, -apple-system, Helvetica Neue, sans-serif", fontSize: 12px, fontWeight: 400, fontFeature: "\"tnum\" 1, \"lnum\" 1" }
  title-md: { fontFamily: "Segoe UI Variable Display, SF Pro Display, -apple-system, Helvetica Neue, PingFang SC, Microsoft YaHei UI, Noto Sans CJK SC, sans-serif", fontSize: 16px, fontWeight: 350, lineHeight: 1.4, letterSpacing: -0.015em }
  title-lg: { fontFamily: "Segoe UI Variable Display, SF Pro Display, -apple-system, Helvetica Neue, PingFang SC, Microsoft YaHei UI, Noto Sans CJK SC, sans-serif", fontSize: 20px, fontWeight: 350, lineHeight: 1.3, letterSpacing: -0.015em }
  wordmark: { fontFamily: "Segoe UI Variable Display, SF Pro Display, -apple-system, Helvetica Neue, PingFang SC, Microsoft YaHei UI, Noto Sans CJK SC, sans-serif", fontSize: 16px, fontWeight: 500, lineHeight: 1, letterSpacing: 0.02em }
  editorial:
    body-md: { fontFamily: "Avenir Next, Avenir, Segoe UI Variable Text, Segoe UI, Helvetica Neue, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Noto Sans CJK SC, sans-serif", fontSize: 14px, fontWeight: 400, lineHeight: 1.6 }
    label-sm: { fontFamily: "Avenir Next, Avenir, Segoe UI Variable Text, Segoe UI, Helvetica Neue, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Noto Sans CJK SC, sans-serif", fontSize: 12px, fontWeight: 400, letterSpacing: 0.02em }
    numeric-sm: { fontFamily: "Avenir Next, Bahnschrift, DIN Alternate, Segoe UI Variable Text, Helvetica Neue, sans-serif", fontSize: 12px, fontWeight: 400, fontFeature: "\"tnum\" 1, \"lnum\" 1" }
    title-md: { fontFamily: "Iowan Old Style, Palatino Linotype, Book Antiqua, Palatino, Noto Serif SC, Source Han Serif SC, Noto Serif CJK SC, Songti SC, STSong, SimSun, serif", fontSize: 16px, fontWeight: 400, lineHeight: 1.4, letterSpacing: -0.02em }
    title-lg: { fontFamily: "Iowan Old Style, Palatino Linotype, Book Antiqua, Palatino, Noto Serif SC, Source Han Serif SC, Noto Serif CJK SC, Songti SC, STSong, SimSun, serif", fontSize: 20px, fontWeight: 400, lineHeight: 1.3, letterSpacing: -0.02em }
  mobile:
    body-md: { fontFamily: "Segoe UI Variable Text, SF Pro Text, -apple-system, Helvetica Neue, PingFang SC, Microsoft YaHei UI, Noto Sans CJK SC, sans-serif", fontSize: 15px, fontWeight: 400, lineHeight: 1.55 }
    title-sm: { fontFamily: "Segoe UI Variable Display, SF Pro Display, -apple-system, Helvetica Neue, PingFang SC, Microsoft YaHei UI, Noto Sans CJK SC, sans-serif", fontSize: 17px, fontWeight: 350, letterSpacing: -0.015em }
    title-md: { fontFamily: "Segoe UI Variable Display, SF Pro Display, -apple-system, Helvetica Neue, PingFang SC, Microsoft YaHei UI, Noto Sans CJK SC, sans-serif", fontSize: 18px, fontWeight: 350, lineHeight: 1.3 }
    title-lg: { fontFamily: "Segoe UI Variable Display, SF Pro Display, -apple-system, Helvetica Neue, PingFang SC, Microsoft YaHei UI, Noto Sans CJK SC, sans-serif", fontSize: 21px, fontWeight: 350, lineHeight: 1.35, letterSpacing: -0.015em }
```

- 字体名在 CSS 里带引号（如 `"Segoe UI Variable Text"`），这里为了 YAML 可读去掉了引号，顺序与 CSS 一致。
- `title-md` 用在对话框、设置分节、看图器标题、信息栏作者、空状态标题。CSS 里这几处行高是 1.35–1.5，这里合并为 1.4。
- `title-lg` 用在页面标题。CSS 里这些位置写的是 `500`，静展主题统一改成标题字重 `var(--title-w)`：现代 350，画集编排 400。
- 编辑排版的标题字重和字距以 `title-md` / `title-lg` 为准，其余未列的令牌沿用现代排版。

## Layout

- **桌面**：作品墙是 JS 计算的瀑布流（`c-gallery.js`）。舒展密度列宽目标 230px、列间 10px、同列上下 16px（含说明行）；紧凑密度列宽目标 165px、间距都是 6px。页面左右留 24px。
- **看图器**：顶部工具区高 56px。信息栏和编辑面板不贴边，在右侧让出的一栏里四周留 10px 悬浮。
- **对话框**：宽度只有 420 / 520 / 620 三档，内边距 24，放不下时在内部滚动。
- **手机**：两列封面，内容最宽 720px；可点区域不小于 44px，底部考虑安全区。

```yaml
spacing:
  page-x: 24px
  masthead-height: 60px
  wall-column-target: 230px
  wall-column-target-compact: 165px
  wall-gap: 10px
  wall-gap-compact: 6px
  wall-row-gap: 16px
  viewer-top: 56px
  floating-panel-inset: 10px
  editor-width: 410px
  editor-width-narrow: 350px
  dialog-sm: 420px
  dialog-md: 520px
  dialog-lg: 620px
  dialog-padding: 24px
  breakpoint-narrow: 1080px
  mobile:
    page-x: 12px
    page-top: 14px
    grid-columns: 2
    grid-row-gap: 14px
    grid-column-gap: 10px
    breakpoint-wide: 720px
    content-max: 720px
    page-x-wide: 20px
    grid-row-gap-wide: 18px
    grid-column-gap-wide: 14px
    touch-target: 44px
    sheet-max: 380px
    sheet-padding: 18px
```

## Elevation & Depth

**玻璃三档**。浮在另一层上面的都是玻璃。玻璃里的控件只铺填充，不再叠第二层 `backdrop-filter`：祖先一旦带它，里面的玻璃就取不到页面。

| 档 | 模糊 | 底色（默认档） | 用在 |
| --- | --- | --- | --- |
| 薄 `--gl-bg` / `--gl-blur-s` | 12px | `glass.thin` | 图上的小控件：页数角标、编辑按钮、勾选圆点 |
| 中 `--gl-bg-bar` / `--gl-blur-l` | 15px | `glass.bar` | 顶栏、批量操作条、提示条、看图器工具与翻页钮 |
| 厚 `--gl-bg-panel` / `--panel-bg` / `--sheet-bg` / `--gl-blur-panel` | 18px | `glass.panel` | 作者 / 标签选择器、搜索建议、信息栏、编辑面板、对话框；看图器“更多”菜单和图片右键菜单用厚档底色，模糊取中档 15px |

**配方**（`theme-quiet.css`，三档共用）：

- 背景依次经过 `blur()`、`saturate(--sat)`、`contrast(--con)`、`brightness(--bri)`。浅色提亮，像清亮水晶；深色压暗，像熏黑水晶。
- 表面叠一组顶部光泽 `--gl-sheen`，共四层：顶部 7px 亮带、左上径向、0→46% 线性、右下径向。
- 边缘是 1px 渐变亮边 `--gl-rim`（`::before` + mask，145°，两头 `--rim-hi`），加上上下内高光 `--gl-inset`。会滚动的面板画不了 `::before`，改用四道内阴影 `--gl-edge`。
- 外面还有 0.5px 发丝线 `--gl-line`。深色玻璃上的字带一层微影 `--gl-text-shadow`。

**透明度滑块**（设置页“外观”，0–100，默认 50，存在本机浏览器）。一个滑块管全部玻璃，`theme-mode.js` 在 0 / 50 / 100 三点之间分两段直线插值：

| 参数 | 0（更实） | 50（默认） | 100（更透） |
| --- | --- | --- | --- |
| 薄 / 中 / 厚底色 · 浅色 | .82 / .88 / .92 | .45 / .50 / .55 | .18 / .22 / .27 |
| 薄 / 中 / 厚底色 · 深色 | .74 / .80 / .84 | .34 / .40 / .44 | .18 / .22 / .27 |
| 饱和 `--sat` | 195% | 205% | 215% |
| 对比 `--con` | 1.06 | 1.08 | 1.10 |
| 亮度 `--bri` · 浅 / 深 | 1.06 / 0.84 | 1.08 / 0.79 | 1.10 / 0.74 |
| 光泽 `--k` | 0 | .5 | 1 |
| 看图器纱：模糊 / 浓度 | 48px / 1（实底） | 48px / .70 | 8px / .28 |

- 光泽强度随 `--k` 线性变化：浅色 `--sheen` 为 `.28 + .14k`，深色为 `.08 + .05k`。
- 系统开启“降低透明度”时，三档底色托底到 .80 / .84 / .88；纱和所有文字面板退回实色 `card`；设置页滑块变灰并说明原因。
- 遮罩（scrim）不做模糊，淡入淡出走背景色。外层一旦有 `backdrop-filter` 或 `opacity`，里面的玻璃就取不到页面。

**看图器的纱与环境光**：

- 看图器本身透明，空白处是一层纱 `.viewer::after`：先模糊背后的作品墙，再盖一层 `veil` 色。
- 作品主色光晕（`--tone`）只铺在作品那一块，浅色 24%、深色 38%，不伸到信息栏底下。
- 纱进出时从清晰淡入到模糊（`--veil-o`）。

**阴影**。每档都是“贴地短影 + 柔和远影”两层，纯黑低透明度，不带色偏：

```css
/* 浅色 */
--drop-s: 0 .5px 1px rgb(0 0 0 / .08), 0 4px 14px -6px rgb(0 0 0 / .18);   /* 浮在作品上的小控件 */
--drop:   0 .5px 1px rgb(0 0 0 / .07), 0 10px 28px -10px rgb(0 0 0 / .2);   /* 浮层、操作条、提示条 */
--drop-l: 0 1px 2px rgb(0 0 0 / .05), 0 24px 60px -20px rgb(0 0 0 / .28);   /* 对话框、文字面板 */
/* 深色 */
--drop-s: 0 .5px 1px rgb(0 0 0 / .4), 0 4px 14px -4px rgb(0 0 0 / .5);
--drop:   0 .5px 1px rgb(0 0 0 / .4), 0 12px 34px -10px rgb(0 0 0 / .6);
--drop-l: 0 1px 2px rgb(0 0 0 / .4), 0 28px 70px -18px rgb(0 0 0 / .7);
/* 作品：平放时只有一圈极细内描边；悬停时远影取作品主色 */
--art-edge: 0 0 0 .5px rgb(0 0 0 / .06), 0 1px 2px rgb(0 0 0 / .05);       /* 深色：0 0 0 .5px rgb(255 255 255 / .06) */
```

## Shapes

- 作品 8；控件 8；浮层和提示条 12；对话框与看图器面板 18。胶囊只给玻璃控件：角标、编辑按钮、批量条、看图器工具。
- 键帽和页码点 4；看图器里的大图 2。
- 手机：控件 10、卡片 12、底部操作条 16、确认抽屉 18、提示条为胶囊。

```yaml
rounded:
  tiny: 4px
  image: 2px
  art: 8px
  control: 8px
  popover: 12px
  panel: 18px
  full: 9999px
  mobile:
    control: 10px
    card: 12px
    bar: 16px
    sheet: 18px
```

## Motion & Micro-interaction

**原则**：

- 每个状态都从上一个状态接过来。
- 日常操作在 160ms 内结束，不让人等动画。
- 不用粒子、水波纹、切页滑动。
- 弹层一律等比缩放，并用独立的 `scale` 属性，不碰定位用的 `transform`。

**弹簧曲线**（`motion.css`）：由阻尼弹簧数值积分后采样成 `linear()`，要 Chromium 113 起才认。不认的内核用形状相近的 `cubic-bezier` 兜底，下面 YAML 里写的就是兜底值。手机端（安卓微信）也用同一份曲线。

| 曲线 | 弹簧 | 回弹 | 时长 | 兜底 `cubic-bezier` | 用途 |
| --- | --- | --- | --- | --- | --- |
| snappy | k=420 c=38 | 几乎无 | 约 390ms | `.22, .75, .3, 1` | 日常操作 |
| bouncy | k=300 c=21 | 约 9% | 约 650ms | `.34, 1.56, .64, 1` | 勾选、操作条弹起、提示条 |
| gentle | k=170 c=24 | 无 | 约 570ms | `.28, .7, .3, 1` | 大面积移动（作品重排、面板展开） |
| settle | k=450 c=30 | 约 4% | 约 400ms | `.3, 1.4, .5, 1` | 对话框、信息栏与编辑面板滑入 |
| jelly | k=1400 c=36 | 约 18% | 0.5s | `.3, 1.8, .5, 1` | R4.2 果冻感；**目前已定义，但没有任何规则使用** |

```yaml
motion:
  state-change: { duration: 120ms, timingFunction: ease-out }
  press: { duration: 80ms, timingFunction: ease-out }
  press-release: { duration: 390ms, timingFunction: "cubic-bezier(.22, .75, .3, 1)" }
  page-transition: { duration: 160ms, timingFunction: ease-out }
  nav-pill: { duration: 320ms, timingFunction: "cubic-bezier(.22, .75, .3, 1)" }
  theme-reveal: { duration: 400ms, timingFunction: "cubic-bezier(.4, 0, .2, 1)" }
  theme-fade-reduced: { duration: 120ms, timingFunction: ease-out }
  popover-enter: { duration: 180ms, timingFunction: "cubic-bezier(.22, .75, .3, 1)" }
  popover-fade: { duration: 120ms, timingFunction: ease-out }
  popover-exit: { duration: 120ms }
  dialog-enter: { duration: 280ms, timingFunction: "cubic-bezier(.3, 1.4, .5, 1)" }
  dialog-fade: { duration: 160ms, timingFunction: ease-out }
  dialog-exit: { duration: 160ms, timingFunction: ease-out }
  backdrop-fade: { duration: 200ms, timingFunction: ease-out }
  toast-enter: { duration: 450ms, timingFunction: "cubic-bezier(.34, 1.56, .64, 1)" }
  toast-exit: { duration: 140ms, timingFunction: ease-out }
  batchbar-rise: { duration: 650ms, timingFunction: "cubic-bezier(.34, 1.56, .64, 1)" }
  batchbar-rise-plain: { duration: 450ms, timingFunction: "cubic-bezier(.34, 1.56, .64, 1)" }
  panel-slide: { duration: 500ms, timingFunction: "cubic-bezier(.3, 1.4, .5, 1)" }
  viewer-reflow: { duration: 550ms, timingFunction: "cubic-bezier(.28, .7, .3, 1)" }
  reduced-motion: { duration: 120ms }
```

- **弹层分三档**（越常用，动画越不该被察觉）：
  - 高频小浮层（作者 / 标签选择器、排序菜单、看图器“更多”）：等比 .96 → 1，不回弹；键盘打开时只淡入，搜索建议也只淡入。
  - 对话框：等比 .97 → 1，回弹约 4%。
  - 提示条：上移 10px，同时等比 .92 → 1，回弹约 9%。
- **按压**：按下时缩到 .97，80ms；松开用 snappy 回位。
- **切换浅色 / 深色**：新配色从切换按钮处以软边圆形扩散开。
- **减少动效**（`prefers-reduced-motion: reduce`）：位移、缩放、回弹和关键帧动画全部取消，只保留不超过 120ms 的不透明度、颜色、描边与阴影过渡，跨页过渡关闭。
- 批量操作条：图库（有动效层）从下方 28px、等比 .94 升起，650ms；X 收藏和回收站页 450ms（`batchbar-rise-plain`）。
- `popover-exit` 的时长写在 `c-filters.js` / `c-gallery.js` 里，CSS 没给曲线，所以这里只记时长。

## Voice & Content Strategy

- 显示名是 **Amairo**（日语“天色”），不设中文名。界面文案用简体中文。
- 作品标题依次取标题、作者、“未命名作品”。文件名只出现在信息栏。作品墙有标题写标题，有作者写作者，都没有就不写。
- 同一件事只用一个词：比如 X 收藏里一律叫“待整理”。
- 说明性的小字讲清楚原因和下一步，比如“磁盘空间不够”“打开设置”。技术细节放在可复制的详情里，不直接堆在提示上。
- 有风险的操作先确认，并写明数量，例如“归档 X 件，跳过本页其余 Y 件？”。删除类按钮用红色，其余不用红色。

## Components

令牌引用以美术馆中性浅色为例。其他配色和深色把 `neutral.light` 换成对应分组。玻璃类组件的模糊、亮边和阴影见“Elevation & Depth”。规范的组件属性管不到这些，只能写在正文里。

```yaml
components:
  button-primary: { backgroundColor: "{colors.neutral.light.ink}", textColor: "{colors.neutral.light.paper}", typography: "{typography.body-md}", rounded: "{rounded.control}" }
  button-primary-hover: { backgroundColor: "color-mix(in srgb, #111112 86%, #fbfbfa)", textColor: "{colors.neutral.light.paper}" }
  button-secondary: { backgroundColor: "{colors.neutral.light.card}", textColor: "{colors.neutral.light.ink}", typography: "{typography.body-md}", rounded: "{rounded.control}" }
  button-secondary-hover: { backgroundColor: "{colors.neutral.light.button-hover}", textColor: "{colors.neutral.light.ink}" }
  button-secondary-pressed: { backgroundColor: "{colors.neutral.light.button-press}", textColor: "{colors.neutral.light.ink}" }
  button-danger: { backgroundColor: "{colors.neutral.light.danger}", textColor: "#ffffff", rounded: "{rounded.control}" }
  input-field: { backgroundColor: "{colors.fill.light.well}", textColor: "{colors.neutral.light.ink}", typography: "{typography.body-md}", rounded: "{rounded.control}" }
  input-field-focus: { backgroundColor: "{colors.neutral.light.card}", textColor: "{colors.neutral.light.ink}" }
  filter-chip-selected: { backgroundColor: "{colors.neutral.light.ink}", textColor: "{colors.neutral.light.paper}", rounded: "{rounded.control}" }
  tag: { backgroundColor: "{colors.fill.light.hover}", textColor: "{colors.neutral.light.ink}", typography: "{typography.body-sm}", rounded: "{rounded.control}" }
  artwork-card: { backgroundColor: "{colors.neutral.light.paper-2}", rounded: "{rounded.art}" }
  glass-control: { backgroundColor: "{colors.glass.light.thin}", textColor: "{colors.neutral.light.ink}", typography: "{typography.numeric-sm}", rounded: "{rounded.full}", height: 22px }
  glass-bar: { backgroundColor: "{colors.glass.light.bar}", textColor: "{colors.neutral.light.ink}", rounded: "{rounded.full}" }
  toast: { backgroundColor: "{colors.glass.light.bar}", textColor: "{colors.neutral.light.ink}", rounded: "{rounded.popover}" }
  popover: { backgroundColor: "{colors.glass.light.panel}", textColor: "{colors.neutral.light.ink}", rounded: "{rounded.popover}" }
  text-panel: { backgroundColor: "{colors.glass.light.panel}", textColor: "{colors.neutral.light.ink}", rounded: "{rounded.panel}" }
  dialog: { backgroundColor: "{colors.glass.light.panel}", textColor: "{colors.neutral.light.ink}", rounded: "{rounded.panel}", padding: 24px }
  mobile-bar: { backgroundColor: "{colors.glass.light.bar}", textColor: "{colors.neutral.light.ink}", rounded: "{rounded.mobile.bar}" }
  mobile-sheet: { backgroundColor: "{colors.glass.light.panel}", textColor: "{colors.neutral.light.ink}", rounded: "{rounded.mobile.sheet}", padding: 18px, width: 380px }
```

- **按钮**：
  - 主按钮是墨色底配画布色字，悬停时墨色掺 14% 画布色。次按钮是卡片底加 `line` 描边，悬停时面略加深、描边轻加深，并带一层很浅的抬起影。
  - 删除按钮红底白字；“安静的删除”只在悬停时铺一层 `danger` 浅底。
  - 字始终满不透明，不用整体半透明表示可点。
- **输入框**：平时是凹面 `well`，加一圈 1px 内描边；聚焦时变成卡片底，加点睛描边和 `focus-ring`（3px，点睛色 .2）。
- **对话框里的面只有四种**：
  - 凹面 `well`：输入框、拖放区、作品摘要、状态说明。
  - 虚线 `dash`：表示“东西可以放到这里”，比如拖放区和添加标签。
  - 点睛：`accent-wash` 加 `focus-ring`，表示拖入、聚焦这类“正在起作用”的状态。
  - 红：`danger-wash`，只给错误说明。
- **作品卡**：平放，选中时外加 2.5px 点睛环。页数角标、编辑按钮、勾选圆点是薄档玻璃（手机上一律实色）。
- **看图器**：
  - 返回按钮、工具胶囊、翻页圆钮是中档玻璃，“更多”菜单是厚档。
  - 信息栏和编辑面板是厚档文字面板，里面用 `sheet-muted`、`sheet-accent`。
  - 右键菜单（`.ctx-menu`）挂在 `body` 上，和看图器共用同一组玻璃变量。
- **手机**：玻璃只给浮在内容上的少数几层，即顶栏、底部操作条、提示条、确认抽屉，同屏最多三四块。作品卡片、角标、勾选圆点一律实色。内核不认 `backdrop-filter` 时退回实色。

## Do's and Don'ts

**要**

- 保留静展主题的玻璃表面、排版、留白和图片层级（AGENTS.md）。作品永远是画面里最重的东西；改视觉方向前先出原型让用户挑。
- 只有浮在另一层上面的东西才用玻璃，最底层保持实色。玻璃里的控件只铺填充。
- 只用已有令牌（CSS 变量）。需要新颜色或新阴影时，先改 `theme-quiet.css` 的令牌，再同步本文件。
- 文字对比度：`muted`、`accent-text` 在各自底色上不低于 4.6；玻璃文字面板按最坏背景核对。`c-theme.test.js` 会逐套检查。
- 遵守 `prefers-reduced-motion` 和 `prefers-reduced-transparency`：前者只留不超过 120ms 的淡入淡出；后者让玻璃退回实色。
- 字体最多 2 种：一种无衬线正文，可选一种标题字体。正文和控件最多 3 种字号（桌面 12 / 13 / 14，手机正文 15）；16px 及以上只给标题。
- 交付前检查 390×844 手机视图：不横向溢出、文字不相撞、底部操作条不挡内容。
- 用分隔线、留白或凹面来分组。选模式、密度、筛选这类设置，用分段控件、下拉或开关。

**不要**

- 不要卡片套卡片，也不要把一整排带描边的按钮当选择器用。
- 不要叠第二层 `backdrop-filter`，也不要给遮罩加模糊或 `opacity` 动画，否则里面的玻璃取不到页面。
- 不要用大粗体（字重 > 500）、紫蓝发光、装饰性渐变（天色天幕除外）。红色只给删除和错误。
- 不要用不等比缩放做弹层动画，也不要让日常操作的动画超过 160ms 才结束。
- 不要在手机作品卡片、角标上挂玻璃或 3D 光泽。安卓微信是性能底线。
- 不要为数字再加第三种字体，等宽数字用 `tabular-nums`。注意现状例外：画集编排的数字字体用了 Bahnschrift / DIN Alternate，算第三种字体，见文末“与文档的差异”。

---

### 附：与项目文档的差异（2026-12-06 从代码核对）

1. **R4.2 果冻曲线没有在用**：`DESKTOP_POC.md`“材质与动效”写的是菜单、选择器、对话框、提示条用 jelly（回弹约 18%、0.5 秒）。现行 `motion.css` 里它们分别是 snappy 180ms（不回弹）、settle 280ms（约 4%）、bouncy 450ms（约 9%）。`--fx-jelly` 定义了但没有规则使用，应是 V2 动效签收（`f1ce0ff`）时替换的。本文件按代码写。
2. **文字面板下限变量已不存在**：`DESKTOP_POC.md` 提到 `theme-mode.js` 写 `--glass-panel-a` / `--glass-sheet-a` / `--glass-sheet-va`，但代码里已经没有这三个变量。现在文字面板直接用厚档 `--a3`（默认浅 .55、深 .44）。
3. **画集编排的数字字体**：`--num` 是 Avenir Next / Bahnschrift / DIN Alternate，按“最多 2 种字体”的建议算第三种。是否保留由用户决定，本文件不改代码。
