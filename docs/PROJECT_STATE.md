# Illustration Archive - Project State

> 最后更新：2026-12-19（Liquid Glass 视觉升级 LG0 规范落地，LG1 `ba991fe` / `76773f2`、LG2 `8e337eb` 与 LG3 `79f08ff` / `9c2d1a8` 均已获 Gemini 独立签收，其中 LG3 为 C 级签收）。

## 阶段与分支

- 最新发布：`v0.5.0`（`396ed46`）。阶段：**Windows 桌面产品化**，路线见 [DESKTOP_ROADMAP](DESKTOP_ROADMAP.md)。版本号与发布由用户决定。
- 开发分支：`poc/windows-desktop`。`origin/master` 为 `a4f434c`，本地 `master` 停在 `a40ece5`。
- Flyway V1–V10 各有 MySQL 与 H2 版本。V10 已在合成 H2 与 MySQL 8.0.42 复验。
- 2026-12-02 已正式启用 0.7.0 / 0.7.1，图库迁至独立外置数据目录，自动生成升级前备份 ZIP 并完成 V7 → V10。

## 已签收

工作包 A（X 同步与 OAuth 安全）、B（图库交互与媒体资源）、C 第一步（备份副本升级与恢复）、配置与连接收尾；隔离副本真实 X 授权与同步（未全范围）；R3.1 `f5ea537`、R3.2 `3755d29`、R3.3 `22184f0`、R3.4 `806f7a5`、R3.5 离线部分 `68d38c3`（0.6.0）均已签收。

R4.0 `c34b420`（0.6.1，B 级 8 项通过）、R4.1 `99e1ee3`、R4.3 两批（`a10a657` / `14acbc1`）、R4.4 `9248457`（B 级通过）、R4.5 `77ccb19`/`12cebee`（B 级通过，真实规模与长时间内存待测）、R4.6 `f8ca223`（Free Tier 实测通过 `49e0df6`）。细节见 [DESKTOP_POC](DESKTOP_POC.md)。

V2 桌面与手机视觉动效经 Codex 签收（`f1ce0ff`，JS 547/547）。后端与打包 A–E 加固（`690dfd0`）经 Gemini 签收（Java 664/685、JS 547/547、安装器 68/68）。X 收藏最近跳过移除（`DISMISSED`）、同步预算与计费提示、零新增防连点修复（`ec9d557`）经 Gemini 签收（JS 550/550、JDK 21 专项 73/73）。

R4.7 P0 启动打点、P1 启动优化和使用说明 Fast Lane（`3ee6829`）经 Codex C 级独立签收。

1.0 设置页空间占用（`2e2e50a`）由 Gemini 实施完成，A 级全量（Java 711/711、JS 561/561、5 万文件压测 `GET` 6–31 ms / 闸门关闭 0 ms / 全量统计 457 ms）与隔离验收服务 B 级（常规及 `unreadable` / `low-disk` / `fail` 三种异常态）均通过，不触发 C 级。

1.0 天色主题（`a9f864b`）由 Claude 按定稿色值实施，经隔离验收服务 B 级实机观感与 A/B 对比后，由 Gemini 迭代定稿为视口固定四段垂直天幕（`180deg`、微透 `--well`、全色阶 WCAG 校准），JS 565/565 与 5 套浅/深观感及空间占用分段条（含晨雾浅色）均已通过，手机配对页保持简洁不扩，不触发 C 级，已提交 `b2a2860`。

1.0 正式显示名由用户于 2026-12-04 定为 **Amairo**（日语「天色」，不设中文名）。只替换用户可见显示位（桌面窗口/托盘/启动页/网页标题与 wordmark/安装器/交付说明/备份文件名）；数据目录、`IllustrationArchive.exe`、`AppUserModelID`、`AppGuid`、安装目录与安装包文件名保持不变，并增加安装升级清理旧 `插画档案.lnk` 与旧名备份恢复兼容。已完成开发落地与 A 级验证（`68ea331` / `d74f9af`；JS 565/565、Java 桌面专项 120/120、`test-installer.ps1` 79/79、`test-delivery.ps1` 全部通过）。`1.0.0` 候选包（`d74f9af`）已于 2026-12-04 通过用户隔离目录真窗 B 级合验；Codex C 级前两轮指出旧快捷方式归属与替代入口校验两项 P2，已由授权 Claude 在 `3fb8da2` 修复并通过独立实装复验；第三轮指出的 `[Icons]` 覆写同名个人 `Amairo.lnk` 的 P2，现已由授权 Claude 在 `f00cd9a` 修复并完成安装器 **170/170 PASS** 与新候选包重建（347 文件 / 29292 JAR 条目、102 库许可、SHA256SUMS 3/3）。Codex 隔离环境 Windows 11 实装通过个人同名入口保留、正常原位升级和卸载，已在 `f00cd9a` 对该候选包完成 C 级签收。显式 `/DIR` 异目录安装保留原入口，两套程序文件并存，唯一卸载登记指向新目录。

1.x Fast Lane 4 项代码快赢（`e726849`：原图/缩略图 `private, no-cache` + ETag、图库去重复子查询、`ThumbnailService` 64MP 防护、作者/标签 `LikePatterns` 转义）已完成 A 级全量（Java 724 run / 0 fail）。**R5.1 X 同步头部优先（`ec36704`）**经 Claude 实施、Windows 全量回归（Java 754 run / 0 fail / 22 opt-in skipped、JS 575/575，零 DDL）及 Codex 独立复核（隔离 Java X 178/178、补充边界 2/2、JS 575/575），已按用户确认的 23/25 窗口容错与 2a 偏移游标边界获 **Codex C 级签收**（2026-12-05）。细节见 [X_LIKES_SYNC_CONSISTENCY](X_LIKES_SYNC_CONSISTENCY.md)。

**R5.2 AI 稳定性（`24bfc92`）**由 Claude 按 [ROADMAP_1X](ROADMAP_1X.md#r52-ai-稳定性) 已定设计实施（「检查模型名」本轮不做，桌面默认不配备用模型）：内置模型目录、设置页主/备用模型免重启、实验模型 ID 严格校验、90 秒共享总时限内的退避重试 / 自动回退 / 熔断、并发上限 2、结构化错误契约（含 `AI_SAFETY_BLOCKED`）与可复制技术详情，零 DDL、无新依赖。经三轮独立复核（`f4d1917` → `8d8bca5` → `24bfc92`，基于 `8133041`）、Windows 全量回归（Java 795 run / 0 fail / 0 error / 22 opt-in skipped、JS 589/589）及 Codex 隔离复验（Java 专项 145/145、补充复验 5/5、JS 589/589），已于 2026-12-06 获 **Codex C 级签收**（诊断日志仅输出受控结构化字段、绝对截止时间覆盖等待前与回应后、冷却期在途重试复查熔断）。细节见 [DESKTOP_POC](DESKTOP_POC.md#ai-稳定性r522026-12-05)。

**Liquid Glass LG1（材质 + 护栏 + 统一退回 + 守护测试，`ba991fe` / `76773f2`）**由 Codex 按 [DESIGN.md](../DESIGN.md) 实施：8 套配色校准与 `--glass-accent`、液态/磨砂/实色三档、线性映射护栏与模糊预算、角标去模糊、统一系统/应用退回开关及独立裁判守护测试（`c-glass-contrast.test.js` / `helpers/glass-physics.js`），零 Java/DDL 改动。经 Gemini 两轮独立复核（`ba991fe` 检出 `/c/trash.html` 液态顶栏与 `.sv-menu .danger:hover` 对比度两项 P2，均在 `76773f2` 修复并通过增量复审），JS **605/605** 全过（11,312 组 × 125 色最低对比度 `4.600258`、最透端最大余量 `0.006846`、悬停危险项 16 组最低 `4.647277`）、隔离 Chromium 冒烟通过，已于 2026-12-19 获 **Gemini 独立签收**（B 级实机观感与核显/WebView2 帧率仍待用户验收）。

**Liquid Glass LG2（色雾画布，`8e337eb`）**由 Codex 按 [DESIGN.md](../DESIGN.md) 实施：经典 3 套 × 浅深各 4 个静止色雾光斑（画布与设置页 60% 预览条共用变量，天色 5 套不继承、配对页不扩）、首屏读取 `ia-c-mesh`（默认 `static`，高对比度/强制颜色锁为 `flat` 且不写回、全部解除恢复，降低透明度与实色仅影响材质）、设置页开关与视图过渡前实时状态同步，零 Java/DDL/安全路径改动。经 Gemini 独立审查与复核（JS **610/610** 全过、`git diff --check` 通过、24 个色雾节点逐色核对 DESIGN §2 一致且 5 角色 120 组最低对比度 `4.625992`、LG1 11,312 组无回退、核验隔离 `CGalleryAcceptanceServer` 桌面 1400×900 与手机 390×844 稳态截图），已于 2026-12-19 获 **Gemini 独立签收**（无需 C 级复核，B 级实机观感与开关对比待用户验收）。

**Liquid Glass LG3（动作表与统一下钻菜单，`79f08ff` / `9c2d1a8`）**由 Codex 按 [DESIGN.md](../DESIGN.md) 实施：新增单一来源 `commands.js` 与 248px 原位下钻菜单（卡片 `⋯`、看图器 `⋯`、WebView2 作品右键同源；`显示` 菜单统一 4 排序 + 2 密度；快捷键帮助同源生成）、保留桌面图库仅软删 / 服务端仅单件永久删 / 回收站独立确认 + 1.2s 长按（移除零细节 click 旁路且回收站无 `Delete` 快捷键）、单件整理与「移除全部标签…」复用编辑草稿保护及应用内 `<dialog>` 确认、桌面专用 `POST /api/desktop/assets/{id}/reveal`（仅收活跃正整数 asset ID、受 `LocalAccessFilter` 本机校验、复用 `LocalMediaPaths` 存储根边界、固定 `%SystemRoot%\explorer.exe` `/select,` 且不返回路径），零 DDL/移动端改动。经 Gemini 两轮独立 C 级复核（首轮 `79f08ff` 检出 `fx.js` 缺 `.density` 启动崩溃、`shell.js` 浏览器默认快捷键拦截退化及 `显示` 菜单勾位错位，均在 `9c2d1a8` 修复并按用户拍板落地应用内清空标签确认与无焦点 `E`/`Delete` 恢复提示；卡片 `⋯` 按授权 LG3 实施单保留实墨底 `#28232d`），独立复跑 JS **621/621**、Java 定向 **75/75**（含 `DesktopRevealTest` / `DesktopServerIntegrationTest` / `MobileAccessIntegrationTest` / `TrashDesktopIntegrationTest` / `IllustrationDeleteControllerTest` / `FileStorageServiceTest`）、`git diff --check` 及隔离 `CGalleryAcceptanceServer` 无头 Chromium CDP 实页验证全过，已于 2026-12-19 获 **Gemini 独立 C 级签收**（真实桌面 WebView2 / Explorer / 系统剪贴板与另存对话框仍待 B 级实机验收）。

## 当前授权

| 事项 | 范围 | 不包含 | 失效条件 |
| --- | --- | --- | --- |
| 真实 X 读取 / 同步（2026-11-02） | 仅限已授权的单一隔离验收副本上的必要验收（非通用授权） | 充值、自动充值、账单设置、换用其他副本或日常图库 | 换副本、换账号或用户收回 |
| 历史进度归属（2026-11-02） | 仅限该已授权隔离副本的同一账号 | 重置进度（需业务决定） | 换账号 |

由 AI 代为发起真实 Gemini 请求，以及原图库升级或替换、真实 MySQL 写入、删除数据，均未授权。

## 待验收

0.6.0 的 14 项隔离 B 级验收由用户通过（11-05）；0.6.1 隔离验收脚本留存在外部验收目录。后续验收继续用隔离入口。

| 项 | 级别 | 负责 | 备注 |
| --- | --- | --- | --- |
| 真实 token 过期刷新 | D | 用户 + Codex | 不手工改 token 或过期时间 |
| MySQL 版 V8 | C | Codex | 已在合成 schema 运行过迁移与读取，专项未关闭 |
| X 全范围扫描 | D | Codex | Recent ACTIVE / History MORE，由既定验收人按原授权另行验证 |
| R4.1 X 收藏的一键归档跳过、撤销、最近跳过，设置里的读取条数 | B | 用户 | 在隔离副本中核对体验（副本含 X 收藏） |
| R3.3 启动失败窗口的观感与文案 | B | 用户 | 需另搭损坏的图库；启动失败原因目前是 H2 原文 |
| R3.4 设置页从旧版导入的文案、预览与问题列表 | B | 用户 | 需隔离副本 + 临时 MySQL 验收入口 |
| R4.3 手机访问真机（微信扫码、图库与 X 收藏长按保存、关闭后打不开） | B | 用户 | 安卓微信、家里 Wi-Fi，使用隔离合成图库验收 |
| R5.1 同步按钮区分与结果区文案（「同步最新收藏」/「继续拉取更早收藏」） | B | 用户 | 隔离验收服务；看按钮显示条件、忙碌态、409 提示与各类结果文案（含「还没补齐」新文案） |
| R5.1 真实同步 | D | 用户 + Codex | 既定隔离副本、原授权范围内另行安排 |
| R5.2 看图器错误卡与结果卡、设置页模型选择 | B | 用户 | 隔离验收服务（`-Dc.acceptance.fakeIntegrations=true`）：`fake-safety-key` 看安全拦截，`fake-busy-key` 先看过载错误、再在设置选备用模型看回退标注，无效 Key 看“打开设置”与技术详情复制 |
| R5.2 真实请求 | D | 用户 | 需用户另行授权：主模型、备用模型各一次 |
| V2 视觉与动效 | B | 用户 | 桌面真窗外观与动效已随 1.0.0 隔离合验通过（12-04），仅余安卓微信抽屉和长按保存（随 R4.3 / LG6 真机一并验） |
| LG1 / LG2 / LG3 / LG5 / LG7 液态玻璃实机观感与性能 | B | 用户 | 定稿主原型观感、经典色雾开关对比、LG3 真实 WebView2 快捷键/右键/卡片 `⋯` 实底/下钻手感与真实 Explorer 选中原图及剪贴板/另存对话框、思源黑体 12–13px 小字、核显/WebView2 实机帧率（随对应包或打包前合验，不阻塞开工） |

## 重要限制

- 无用户鉴权，默认仅本机；手机访问需在设置里手动打开、扫码配对，只限自己信任的 Wi-Fi，不暴露到公网或不可信局域网。关闭手机访问会移除局域网连接器。
- 安装验收只装非系统盘隔离目录；默认 C 盘程序目录只观察。
- 已知限制（有外部用户前再定）：缺 WebView2 的安装失败 / 联网安装 / 应用回退、真实下载后的 SmartScreen 提示。
- 整数 / 布尔配置写成空值会导致 MySQL 模式启动失败，不用时删除该行。
- X API 按量计费；Likes 接口没有 `since_id` 或点赞时间，同步结果是“按 API 观察衔接”。History 旧游标可能失效，不能静默重置。
- R4.6 默认 `gemini-4-hydrogen`（`low`），图片由用户手动发往 Google。R5.2 起可在设置换主 / 备用模型（桌面默认不配备用）；自动重试与回退每次都是新请求，可能计费。
- 2026-10-15 的 SQL 备份是 V7 状态。LocalStack 只用于临时实验。

## 下一步

0.7.1 覆盖包已交付启用。1.0.0 候选包已完成 `f00cd9a` 快捷方式 `[Icons]` 保护修复与 **170/170** 回归验证，并从 `f00cd9a` 重建候选包（含空间占用 `2e2e50a`、5 套天色 `b2a2860`、Amairo 显示名 `68ea331` 及隔离真窗 B 级合验），已获 Codex C 级签收。覆盖现役 0.7.1 时沿用原安装目录，升级时机与正式发布由用户决定。AppCDS 放 1.x。

1.x（第五轮 `R5.x`）规划见 [ROADMAP_1X](ROADMAP_1X.md)，不新增任何授权。Fast Lane 4 项代码快赢（`e726849`）已完成；1.1 核心包 **R5.1 同步头部优先（`ec36704`）与 R5.2 AI 稳定性（`24bfc92`）均已获 Codex C 级签收**，待用户在隔离验收服务做 B 级观感与文案核对（真实 MySQL 与 D 级真实 X / Gemini 另行安排）。

**Liquid Glass 视觉升级（LG0–LG7）**已于 2026-12-19 完成全部设计决策与主原型定稿（Q1–Q9、Q2′ 映射默认 50、Q6′ 液态含顶栏浮动胶囊、Q9′ 思源黑体，原型在 [prototypes/liquid-glass](../prototypes/liquid-glass/PROGRESS.md)）。**LG0 规范先行（`05d96bf`）**、**LG1 材质、护栏与统一退回（`ba991fe` / `76773f2`）**、**LG2 色雾画布（`8e337eb`）**与 **LG3 动作表与统一下钻菜单（`79f08ff` / `9c2d1a8`，C 级）**均已落地并获 Gemini 独立签收（JS 621/621，B 级实机观感、帧率及 WebView2/Explorer 实机仍待验）。下一步由用户选包：可选 **LG4（命令面板 `Ctrl+K` 与设置导航）** / **LG7（离线内嵌思源黑体）** / **LG5（看图器与可打断弹簧）** → LG6；与 R5.3 / R5.4 并行可选。

## 文档导航

| 文档 | 何时阅读 |
| --- | --- |
| [PROJECT_MAP](PROJECT_MAP.md) | 用户视角的路线、能力进度、待决定事项和想法池 |
| [README](../README.md) | 涉及运行、API 或设计 |
| [DESKTOP_ROADMAP](DESKTOP_ROADMAP.md) | 规划桌面工作 |
| [ROADMAP_1X](ROADMAP_1X.md) | 规划或实施 1.x（第五轮）工作包 |
| [DESKTOP_POC](DESKTOP_POC.md) | 涉及桌面架构、H2 或打包 |
| [X_LIKES_SYNC_CONSISTENCY](X_LIKES_SYNC_CONSISTENCY.md) | 涉及 X Sync |
