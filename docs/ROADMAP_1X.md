# Amairo 1.x 路线（第五轮）

> 2026-12-04 综合 Claude 与 Gemini 基于 `8cc9bfc` 的两份独立调研方案，并按用户确认的融合取舍落档（规划阶段未运行构建或测试）。标「待定」的项做到对应工作包前再定。各包的实现与证据随实施写进主题文档：X 同步进 [X_LIKES_SYNC_CONSISTENCY](X_LIKES_SYNC_CONSISTENCY.md)，桌面实现进 [DESKTOP_POC](DESKTOP_POC.md)。
> X 与 Gemini 单价引自 [DESKTOP_ROADMAP](DESKTOP_ROADMAP.md) 2026-11-02 的核对，实施前复核。本规划不新增任何真实数据或外部调用授权。

## 原则

- 红线不变：桌面双击即用，不依赖本机任何服务；X 与 Gemini 只在用户点击时外发和计费；迁移、存储、事务与文件补偿按 [AGENTS](../AGENTS.md)。
- 顺序：先解决每天碰到的痛点（1.1），再低成本回捞旧点赞（1.2），最后做服务端工程化（1.3）。
- 每个工作包单独可验收。迁移、真实数据、凭据与跨层核心流程走 C 级；真实 X / Gemini 调用走 D 级，另行授权。
- 工作包代号沿用轮次写法，1.x 记为第五轮 `R5.x`；版本号与发布由用户决定。

## 总览

| 代号 | 内容 | 数据变更 | 验收 | 阶段 |
| --- | --- | --- | --- | --- |
| R5.1 | X 同步头部优先 + 双模式按钮（`LATEST_FIRST` 追平即停 / `CONTINUE_BACKFILL` 跳过探测专扫旧赞） | 无 DDL（`x_like_sync_state` 新增 id=3 行） | A + B + C + D | 1.1 |
| R5.2 | AI 稳定性：错误分类（含安全拦截）透传、模型可选、重试/熔断与备用模型 | 无 | A + B + C + D | 1.1 |
| R5.3 | 图库「X 收藏顺序」排序 + 同批归档保序 | 无（实测变慢才加索引） | A + B | 1.1 |
| R5.4 | 星标作者：桌面三段选择器/作品数/不跳行/看图器星标 + 手机只读星标胶囊条 | 新迁移：`author.starred_at` | A + B + C | 1.1 |
| R5.5a | like.js 离线流式导入、浏览与缺口检查（免费、本地） | 新迁移：两张归档清单表 | A + B + C + D | 1.2 |
| R5.5b | 按需付费补齐 + 同步与费用记录 | 视实现可能再加一张记录表 | A + B + C + D | 1.2 |
| R5.6 | Redis 分层（仅服务端：限流与日额度、AI 指纹缓存 + Single-Flight、X 同步/刷新 Fail-Closed 锁）+ 跨实现合约测试 | 无 | A + C | 1.3 |

- R5.1 与 R5.2 改动的文件不重叠，可分两个对话并行。迁移版本号按实际合入顺序分配（下一个是 V11）。
- 不属于任何大包的高性价比小项走 Fast Lane，见[立即可做](#立即可做)。

## R5.1 X 同步头部优先

**现状**：Recent 为 `ACTIVE` 时，`XLikeSyncService.catchUp` 直接沿保存的游标往旧处续扫；只有 `VERIFY` / `CAUGHT_UP` 才先读头部。首次建立边界（从头扫到 API 自然末尾）或一次新增超过预算后，Recent 会长时间停在 `ACTIVE`，新点的赞要等积压扫完才出现。此外，首次新建 Recent 状态时（`current == null`）读了构造注入的 `budget.recentPageSize()` 而非当次 `usage.limits.recentPageSize()`，应一并统一。

**不变的承诺**：

- 有预算时，日常「同步最新收藏」（`LATEST_FIRST`）的第一页一定是 X 第 1 页。
- 头部段只有衔接上积压段起点的窗口或到达自然末尾才算完成，不因碰到一条已有记录而停。
- 头部段的 `likes_order` 段严格高于积压段。
- 每页的条目、媒体、排名和该段检查点在同一页面事务提交；重读幂等，Post ID 唯一。
- 探测、头部段、积压段、History 共用一个预算体系；`readLimit` 变化返回 409、账号归属检查都不变。

**状态**：最多两段，不改表结构。

| `x_like_sync_state` | 角色 | 说明 |
| --- | --- | --- |
| id=1 | History | 不变 |
| id=2 | 积压段 B | 原 Recent，字段与含义不变 |
| id=3 | 头部段 H | 与 B 同结构，游标摘要用 `sync_id=3`；只在新赞多于一次能读完时存在，接上 B 后删除 |

`id`、`sync_id` 都是 TINYINT，没有取值约束，`hasProgress`、`restartFor` 自然覆盖新行；`resetInvalidRecent` / `resetInvalidContinuation` 改为一并清除 id=3。B 为 `VERIFY` / `CAUGHT_UP` 时，新赞多于一页同样进 H；B 只保存旧积压（首次建立边界或重置之后）。2026-12-05 实施时由用户决定，取代原来的「不建 H」。

**双模式按钮与每次点击**：

`POST /api/x-import/sync` 新增可选参数 `mode`（默认 `LATEST_FIRST`，可选 `CONTINUE_BACKFILL`）：

1. **主按钮「同步最新收藏」（`mode = LATEST_FIRST`，默认）**：只负责把最新点赞追平，追平后若预算仍有剩余**即停**，不再自动偷用剩余预算推进积压段 B 或 History（每次花费可预期，避免只想拉少量新赞却耗光单次预算）：

```text
probe = 读 X 第 1 页（有 H 用 H 的页大小，否则 usage.limits.recentPageSize()），计入预算
W = H 存在 ? H.headIds : B.headIds
probe 前 k 条（k ≥ 2）与 W 相同 → 头部未变：有未完 H 则续 H，否则即停
probe 页内衔接上 W              → 新增不足一页：探测页即补齐；H 存在则同时完成；随后即停
否则                            → H 不存在：新建 H（锚 W，新排名段，游标 = 探测页的下一页）
                                  H 存在：折叠，新 H 锚 B.headIds，丢弃旧 H 游标，旧 H 已扫部分重读
                                  探测页与 H 检查点同一事务保存
续 H（≤ recentMaxPages，含探测）→ 衔接 W 时同一事务删除 H、B.headIds := H.headIds；无论是否接上，不自动推进 B / History
```

2. **次按钮「继续拉取更早收藏」（`mode = CONTINUE_BACKFILL`）**：仅当 B 为 `ACTIVE` 或 History 仍有未读时显示在进度区旁；**直接跳过第 1 页探测**，将 100% 预算依次用于推进积压段 B 与 History（大号批量回填历史时不浪费探测页费用）。若 H 尚未闭合，先提示完成顶部追新或保留 H 与 B 的有序区间不交错。

**衔接**：主规则不变，页内连续匹配完整窗口（至少两个不同 ID）。新增容错规则：页内出现至少 3 条连续 ID，它们在库里都属于 B 的排名段，且排名逐个减 1（B 写入时每条减 1），就视为衔接。这样 W 里有条目被取消点赞时，不会退回「扫到自然末尾」。同一规则推广到现有 `VERIFY` 复核。它放宽了完整性判断，C 级重点审。

**预算优先级**：`LATEST_FIRST` 模式下不预留 History 页，全力把新增头部追完即停；`CONTINUE_BACKFILL` 模式下优先扫完积压段 B，再推进 History（仅当 B 完成后将剩余预算给 History）。结果区写明是否仍有积压或更早收藏未拉取。

**失败与恢复**

- 探测失败（429、5xx、网络）：本次不推进 H / B / History。
- H 的游标被拒（400、重复、循环）：丢弃 H，下次点击从头部重建。锚点仍是可信的 `B.headIds`，费用受单次预算限制，不需手动重置。
- B 为 `INVALID` 时仍允许 `LATEST_FIRST` 下 H 运行：新赞照常进来，B 等用户重置。
- 中途崩溃：H 行与已保存页面保留；下次先探测，头部未变就续 H。
- 连续多次新增都超过预算：折叠。状态始终不超过两段，额外费用至多一次预算。

**接口与界面**

- `POST /api/x-import/sync` 接受可选参数 `mode`（`LATEST_FIRST` / `CONTINUE_BACKFILL`）。
- `XLikeSyncReport` 增加 `mode` 与 `head` 阶段，`Progress` 增加 `headStatus`、`hasBackfillPending`。都是附加字段，旧页面忽略。
- 结果区第一行固定写新点赞（「新收藏 +12，已补齐」或「新收藏 +N，还没补齐」；Likes 接口不给总数，「还差约 N 条」无法估计），有未完积压或更早收藏时明确提示并展示「继续拉取更早收藏」按钮。
- `sync()` 的 `synchronized` 排队改为 `tryLock`：进行中的第二个请求返回 409，不再排队后付费重跑。

**实施顺序**：先把 Recent 段的推进、衔接、完成抽成小类并统一修复 `usage.limits.recentPageSize()`，不改行为，现有测试全过；再加 H 与双模式。实施后改写 [X_LIKES_SYNC_CONSISTENCY](X_LIKES_SYNC_CONSISTENCY.md) 的 Recent 一节与状态表。

**验收**

- A：断言期望的完整 Post ID 集合。覆盖：
  - B 为 `ACTIVE` 时点 `LATEST_FIRST` 新增 10 条，第一次点击就进收件箱且排最前，并**即停不消耗剩余预算扫 B/History**。
  - 存在积压 B 与 History 时点 `CONTINUE_BACKFILL`，**跳过第 1 页探测**并专扫旧赞。
  - 新增 80 条、预算 50，多次 `LATEST_FIRST` 点击后合并。实测第 3 次合并，原写「两次」没算每次的探测页；窗口为旧数据（排名 0）时第 4 次。
  - 连续三次超预算触发折叠。
  - W 内 1–2 条被取消点赞走容错衔接。
  - 探测 429 / 500、H 游标 400、页面保存失败回滚（真实 Spring 事务）、重启续传、账号不符、`sync()` 并发返回 409。
  - 读取上限 25 / 50 / 100 / 200 下各段页数分配。
  - 跨层核心改动跑 Java 全量。
- B：用户看同步按钮区分与结果区文案。
- C：Codex 审状态机、双模式预算隔离、衔接放宽与事务边界。
- D：既定隔离副本上的真实同步，按原授权另行安排。

**实施记录（2026-12-05，Claude Code，Codex C 级已签收 `ec36704`，待 B / D）**：已按本节实施，零 DDL，Flyway 未改。设计、状态表与验证见 [X_LIKES_SYNC_CONSISTENCY](X_LIKES_SYNC_CONSISTENCY.md#两段与双模式按钮r51)。与上文不同之处如下：

- H 在 B 为 `VERIFY` / `CAUGHT_UP` 时同样使用（用户决定，见状态表）。
- ~~容错衔接的排名范围~~：9727789 的 C 级复核证明库里的连续排名不能作为衔接证据（重新点赞的 Post 保留旧排名），已改为「窗口衔接」：只认锚定窗口按顺序连续出现，25 条窗口至多缺 2 条，排名不再参与；80 条用例随之改为第 4 次合并。另修了折叠的事务边界、自然末尾探测、History 收尾、单请求配置提示与 401 重试后的额度提示，逐项见 [X_LIKES_SYNC_CONSISTENCY](X_LIKES_SYNC_CONSISTENCY.md#9727789-c-级复核的修复2026-12-05)。
- 头部未变时，即使 `recentMaxPages` 只剩探测那一页，也允许再读一页 H，否则 H 永远推进不了。读取上限 25 时探测就用完额度，报告 `readLimitNeeded=50`。
- `CONTINUE_BACKFILL` 遇 B `INVALID` 不请求 X，History 也不读，等用户重置；H 未闭合时不动 H，报告 `HEAD_PENDING`。
- 只有 `sync()` 改为 `tryLock` 返回 409；单独的 `/sync/recent`、`/sync/continuation` 仍阻塞等待。
- 取消 History 预留页：两个按钮各自独占本次预算。
- ~~H 开着时折叠 / 拼接~~：20ead3d 第三轮复核后已撤回折叠与上移拼接，改用用户选定的**方案 B（先收完旧 H）+ 2a**：H 开着时探测页新赞单独置顶提交并计入新增额度，不移动检查点，剩余预算沿旧 H 游标收尾；偏移游标在其上取消已读点赞时的跳过记为已知限制，详见 [X_LIKES_SYNC_CONSISTENCY](X_LIKES_SYNC_CONSISTENCY.md)。

**否决**

- 每次丢弃 B 游标从头重扫：重复付费，首次建边界永远完不成。
- 无界区间栈：状态与游标老化面变大，收益只在每次都超预算时出现。
- 后台定时探测：违背「用户点击才计费」。

## R5.2 AI 稳定性

> **2026-12-06 已获 Codex C 级签收（`24bfc92`），待 B / D 级**（A / C 级见 [PROJECT_STATE](PROJECT_STATE.md)；实现与复核说明见 [DESKTOP_POC](DESKTOP_POC.md#ai-稳定性r522026-12-05)）。「检查模型名」用户决定本轮不做。实施时的补充：本地错误另有 `NOT_FOUND`、`NO_STATIC_IMAGE`；错误体加 `fallbackModel`（仅超时后提供“用备用模型重试”时出现），结果加 `attempts`、`triedModels`、`fallbackUsed`；排队计入 90 秒总时限；核对 Spring 7 API 后只复用 `ExponentialBackOff`（理由见实现说明）；桌面默认不配备用模型；诊断日志仅输出受控结构化字段。

**诊断**：「AI 分析暂不可用」只来自 `GeminiClient.upstreamFailure` 的 5xx 分支：Google 返回 503，或 502 / 504 以外的 5xx，常见是模型过载。它与白名单、Key 配置无关。对应的 Google 状态写在 `logs\desktop.log` 的 `Gemini upstream failure` 一行（这次的日志未核对）。其他缺口：

- 没有重试和回退，过载时只能手动再点。
- 桌面在 `DesktopServer` 的启动参数里固定 `gemini.model`，命令行参数优先级最高，改配置文件也换不了。服务端配置白名单外的模型时报「未启用或后端配置未完成」，会误导。
- `GeminiClient` 对非 `STOP` 结束原因（如 `SAFETY` / `IMAGE_SAFETY` / `PROHIBITED_CONTENT` / `RECITATION`）直接笼统抛 `invalidResult()`（502「AI 返回结果无效」），`validate()` 规则失败也不记录具体哪条规则不符；插画触发安全拦截时极易误导。
- 错误体只有一句话，`c-ai.js` 用脆弱正则 `/未启用/`、`/到设置检查/` 判断是否引导填 Key。
- 没有并发上限，连点多件作品会同时挂起多个 90 秒请求。

**已定**

- 代码内置模型目录：ID、显示名、思考参数形式（不发 / `thinkingLevel` / `thinkingBudget`）、是否支持结构化输出、推荐 / 备用 / 实验。先放现有两项，随版本更新。
- 设置页提供「主模型」「备用模型」，存 `settings.properties`（`ai.model`、`ai.fallback-model`），每次请求读取，免重启；`DesktopServer` 只给默认值。服务端用 `GEMINI_MODEL`、`GEMINI_FALLBACK_MODEL`、`GEMINI_ALLOW_CUSTOM_MODEL`。
- 开放自定义模型 ID，标「实验」：
  - 严格校验 `^[a-z0-9]+([.-][a-z0-9]+)*$`，不超过 64 字符。模型名会直接拼进 `/v1beta/models/{model}:generateContent`，不校验就有路径注入。
  - 用保守参数，不发 `thinkingConfig`。
- 配了备用模型就自动回退，结果卡标注实际模型与尝试次数；未配置不回退。
- 诊断日志与结构化错误契约：
  - 日志记录 `model`、`attempt`、`httpStatus`、`googleStatus`、`finishReason`、`promptBlockReason`、`validationRule`、`latencyMs`，网络异常区分连通/DNS、TLS 握手与超时，仍严格经过现有 `safeDiagnostic` 脱敏。
  - 错误体扩为 `{code, message, retryable, openSettings, model, httpStatus, googleStatus, googleReason, retryAfterSeconds, attempts, triedModels}`（向后兼容保留 `message`）。
  - 解析 Google `error.details` 的 `ErrorInfo.reason`、`RetryInfo.retryDelay`、`QuotaFailure` 配额 ID。
  - 前端彻底取消中文正则匹配，改按 `code`、`retryable`、`openSettings` 引导，「技术详情」可复制。
  - `code` 取值：`AI_DISABLED`、`KEY_MISSING`、`MODEL_NOT_ALLOWED`、`KEY_REJECTED`、`LOCATION_UNSUPPORTED`、`QUOTA_DAILY`、`RATE_LIMITED`、`MODEL_NOT_FOUND`、`UPSTREAM_OVERLOADED`、`UPSTREAM_ERROR`、`AI_SAFETY_BLOCKED`、`TIMEOUT`、`NETWORK`、`TRUNCATED`、`INVALID_RESULT`、`TOO_LARGE`。

| 失败 | 同模型重试 | 换备用模型 |
| --- | --- | --- |
| 503 / 500 过载 | 最多 2 次，指数退避加抖动 | 仍失败就换 |
| 429 且建议等待 ≤ 5 秒 | 等待后 1 次 | 仍失败就换 |
| 429 每日额度用完或限额为 0 | 否 | 是（模型额度独立） |
| 404 模型不存在；400 参数不被该模型支持 | 否 | 是 |
| `SAFETY` / `IMAGE_SAFETY` / `PROHIBITED_CONTENT` / `RECITATION`（`AI_SAFETY_BLOCKED`） | 否（明确提示安全拦截） | 否 |
| 400 / 401 / 403 Key、权限、地区、结算 | 否 | 否 |
| 超时 | 否 | 提供「用备用模型重试」按钮 |
| `MAX_TOKENS` / 结构无效 | 1 次 | 否 |

- 全部尝试共享一个总时限（沿用 90 秒）。
- 主模型 2 分钟内连续 3 次过载时，之后 60 秒直接用备用模型。
- 同时最多 1–2 个翻译请求。优先用 Spring Framework 7 自带的重试与并发限制，不新增依赖（实施时核对 Boot 4.1 下的 API）。
- 每次重试、回退都是新请求，可能计费。

**待定**

- 「检查模型名」：调用 `GET /v1beta/models/{id}`，不发图片、不耗生成额度，只说明 Key 看得到该模型；需与「不做测试连接」的立场对齐。
- OpenAI 兼容协议端点：放 1.3 以后，确有需要再定。到时图片外发对象变为用户填写的主机；只允许 https 或回环 http，不跟随重定向；Key 单独存放并脱敏；走 C 级。

**验收**

- A：用模拟 Gemini 覆盖每个错误分支（含 `AI_SAFETY_BLOCKED` 与 `validationRule` 日志）、重试次数与总时限、回退标注、并发上限，并确认错误体不含 Key 和图片。
- B：用户看错误与结果卡文案。
- D：由用户授权真实请求，主模型、备用模型各一次。

## R5.3 X 收藏顺序

**根因**

- 「最新归档」按 `illustration.created_at DESC, id DESC` 排序，与点赞顺序无关。
- 收件箱按最新的赞在前排列，「收下选中的」也按这个顺序逐件归档（`c-x-model.js` 的 `archiveAll`）。最新的赞最先入库，在「最新归档」里反而排在本批最后。MySQL `TIMESTAMP` 只到秒，同秒按 `id DESC`，结果相同。
- 跨批归档时，更旧的一页后入库会排到上面。只按入库时间排序，这个问题无解。

**已定**

- 唯一事实来源是 `x_like_item.likes_order`（近期正段 > 旧数据 0 > History 负段 > like.js 段），经 `imported_illustration_id` 关联作品。
  - 不在 `illustration` 上冗余：重新观察会上调排名，冗余就要跨表双写。
- 新增排序「X 收藏顺序」：X 作品按点赞顺序在前，手动导入按入库时间在后。

```sql
-- x_order = (SELECT MAX(x.likes_order) FROM x_like_item x WHERE x.imported_illustration_id = i.id)
-- 相关子查询而非 JOIN：imported_illustration_id 没有唯一约束
ORDER BY CASE WHEN x_order IS NULL THEN 1 ELSE 0 END, x_order DESC, i.created_at DESC, i.id DESC
```

- 默认排序保持「最新归档」，`localStorage` 记住上次选择（URL 未显式指定 `sort=` 时生效）。
- 同批保序：`archiveAll` 从本批最旧的赞开始归档，手机 `m/x.js` 同理。不改表，所有排序都受益。
- 不改表，先实测：H2 与 MySQL 各用 5k / 20k / 50k 合成图库测 P95，基线是 R4.5 记录的 5k 件热请求 17–45 ms。明显变慢再加 `(imported_illustration_id, likes_order)` 组合索引，作为迁移走 C 级。
- 来源筛选「全部 / X 收藏 / 本地导入」可选，不随包。
- 不做按首次发现时间估算点赞时间的混排：只对近期段勉强成立。

**验收**

- A：在 `IllustrationGalleryReadContract`（H2 与 MySQL，MySQL 一侧依赖 Testcontainers 小项）补以下情形，并在 `c-x-model` / `m/x` 测归档顺序：
  - 同批、跨批归档。
  - History 负段、旧数据 0、手动混排。
  - 回收站排除、重新观察后上移。
  - 分页不跳不重。
- B：用户看排序菜单与归档后的观感。

## R5.4 星标作者

**现状**：作者候选按 `display_name` 字母序分页，选择器只把已选的临时置顶，没有作品数，也不记常用；手机端只有关键词搜索，缺少快速点选常看画师的入口。

**已定**

- 新迁移（MySQL、H2 各一份）：`author.starred_at DATETIME(3) NULL`，NULL 为未星标。
  - 放在作者行上：随数据库进备份、恢复与旧版导入，桌面与服务端同一份。
  - 不放 `settings.properties`，因为备份默认排除 `config`。
- 接口：
  - `PUT` / `DELETE /api/authors/{id}/star`：幂等，返回 `{id, starred}`，作者不存在返回 404。
  - `GET /api/authors` 返回 `starred`，可选 `counts=true`（附作品数，不含回收站）与 `starred=true`。
  - 编辑器选作者保持原行为（隐藏星标操作，但受益置顶排序）。
- 桌面选择器与快捷操作：
  - 关键词为空时分区：已选 → ★ 星标（按名称）→ 最近用过（本机最近 6 位，存 `localStorage`）→ 全部作者（字母序，行尾显示「N 件」，0 件排最后）。有关键词时，星标命中在前。
  - 选择器每行末尾 ☆：悬停出现，已星标常显 ★，点星 `stopPropagation` 不触发勾选；**原地只切图标不跳行**，下次打开弹层或刷新时再重排分组，防止误点下一行。星标分区即管理入口，不另做设置页。
  - 看图器信息栏作者名旁的 ☆，方便看图时随手星标。
- **手机端只读星标胶囊条（已纳入 R5.4）**：
  - [LocalAccessFilter](../src/main/java/com/yuutara/illustrationarchive/desktop/LocalAccessFilter.java) 只在只读白名单放行 `GET /api/authors`（严格禁 `PUT` / `DELETE /api/authors/{id}/star`），严守 R4.3 手机图库只读边界。
  - `/m/` 首屏并行拉取 `GET /api/authors?starred=true&limit=50`，仅当至少有 1 位星标作者时，在搜索框下方渲染一行横向平滑滚动的玻璃胶囊条（`[全部] [★ 画师A] ...`），支持与关键词 `q` 组合筛选；无星标作者时整行隐藏，保持极简。
- 顺带修复：作者与标签搜索按图库搜索的写法转义 LIKE 通配符（`AuthorRepository.search`、`TagRepository`）。可提前走 Fast Lane。

**待定**

- 桌面顶栏星标快捷条：先出原型，看与安静主题的留白是否冲突。

**验收**

- A：覆盖仓储、控制器、桌面选择器分区与不跳行交互，以及 `LocalAccessFilter` 对 `GET /api/authors` 放行与 `PUT`/`DELETE` 拦截。
- B：用户看桌面选择器、看图器与手机端星标胶囊条观感。
- C：审迁移与权限过滤边界，MySQL 一侧依赖 Testcontainers 小项。

## R5.5 回捞旧点赞（like.js）

like.js 能免费回答「点过哪些、大概什么时候、帖子写了什么」，回答不了「谁画的、图在哪」。所以先免费建清单、本地筛选，再只对选中的付费补齐，之后走现有收件箱归档。

| 项 | 已知 | 待核实 |
| --- | --- | --- |
| 字段 | 按以往格式有 `tweetId`、`fullText`、`expandedUrl` | 用用户真实归档（仓库外）核对，含是否分片 |
| 作者、图片地址、点赞时间 | 没有 | — |
| 顺序 | 一般是最近点赞在前 | 与已同步的近期段对照 |
| 发帖时间 | 由 Post ID 推算：`(id >> 22) + 1288834974657` 毫秒 | 2010-11 以前的旧 ID 不适用 |

### R5.5a 导入与缺口检查（免费）

- X 收藏页「从 X 数据归档导入」：原生文件框选 ZIP 或 like.js，本地流式解析，不联网、不上传。
  - 解析安全边界：**严禁 JS eval**，限制单文件 ≤ 100 MB；仅剥离合法前缀 `^window\.YTD\.like\.part\d+\s*=\s*` 后用 Jackson 流式 `JsonParser` 逐条读取，并校验 `tweetId` 为纯数字（1–24 位）。
- 新迁移两张表，不塞进 `x_like_item`：那里作者 ID 与用户名非空，like.js 没有作者；也避免未补齐的条目进收件箱。
  - `x_like_archive_batch`：批次、文件名、导入时间、条数、最新 Post ID。
  - `x_like_archive_entry`：Post ID（主键）、批次、归档内位置、原文、是否含链接、推算的发帖时间、状态（清单 / 待补齐 / 已补齐 / 不可用 / 失败）、时间与最近错误。
- 缺口检查：按 Post ID 与 `x_like_item` 对照，显示「归档共 N 条，同步已见 M 条」。这等于一次免费的同步完整性体检。
- 筛选：关键词、发帖时间段、收藏先后（位置区间）、「可能有图」（含 t.co 链接）、「未进收件箱」。作者只对同步见过的条目可用。
- 「打开原帖」用系统浏览器打开 `https://x.com/i/web/status/{id}`，零费用。
- 排序：位置折算到 like.js 专用排名段，低于所有 History 负段。History 以后扫到同一帖时，按现规则上调为 History 排名，次序仍一致。

### R5.5b 按需补齐与费用记录（付费）

- 请求：`GET /2/tweets?ids=…`，每次至多 100 个 ID，展开与字段同现有 Likes 请求，复用解析与规范化。
  - 按页事务写入 `x_like_item`（`PENDING` / `UNSUPPORTED`），同一事务更新清单状态。
  - 已删除、私密或冻结的帖子标为不可用，不再请求。
  - 原图走 CDN 下载，不计 API 费用；归档、SHA-256 去重、回收站提示沿用。
- 成本（待复核）：
  - 补齐按标准 Post 读取约 US$0.005 / 条；展开的作者与媒体是否另计未写明，按最坏估计一批 100 条约 US$0.5–1.5。
  - 顺着 Likes 往旧翻约 US$0.001 / 条，但每条都要读。所以只要旧赞里不到约 20% 时，按需补齐更省。确认框直接给出这一对比。
  - 第一批 10 条做 D 级实测，以开发者控制台校准估算。
- 防误触与安全边界：
  1. 两步：先「加入补齐清单」（免费、可撤销），再在清单里「补齐」；**不提供「一键补全全部」按钮**。
  2. dry-run 与确认框：补齐前后端先剔除库中已存在 `x_like_item` 的 ID，确认框明确显示实际请求条数、自动跳过已入库条数、请求次数、费用区间、本日与本月已用；按钮带条数与金额；默认焦点在取消。
  3. 单批上限默认 100（可选 100 / 300 / 500），每日上限默认 500，超出拒绝；与「每次同步最多读多少条」放在同一处设置。
  4. 与同步共用 `XLikeSyncService` 锁并接入 `MaintenanceGate`，同时校验 V8 账号归属（不符则拒绝请求）。批次有 ID，状态为待执行 → 执行中 → 完成，重复点击不重复请求；已补齐、不可用的永不重查。
  5. 打开页面、筛选、看进度都是只读，不触发付费。
- 费用记录：每次同步与补齐写一行（时间、请求数、读取数、新增、停止原因、HTTP 状态），设置页显示「本月读取约 N 条」。每日上限依赖它。

**待定**

- 纯文字点赞（无链接）是否默认排除补齐：真实文件到手后先统计准确率。
- 用 like.js 帮首次同步建立边界：Recent 遇到某页有至少 5 条在 like.js 中位置连续的 ID，就视为衔接上快照，History 标「已由归档覆盖」，省掉翻完旧赞。风险是归档与线上不一致，所以保留手动继续 History 的入口；走 C 级。
- 补齐单批与每日上限的默认值，暂定 100 / 500。

**条款**：like.js 是官方渠道导出的本人数据，本地解析无风险；补齐只用官方 API；不抓取、不用非官方接口、不批量调用 oEmbed。回捞会扩大本地保存的 X 内容，公开发布前的内容同步义务见 [PROJECT_MAP](PROJECT_MAP.md) 的「在等你的事」。测试用合成样本。

**验收**

- A：覆盖流式解析（含分片、坏文件、超限大小与合法前缀校验）、对照、dry-run 过滤、批次状态机与模拟 X。
- B：用户看导入、清单与确认框文案。
- C：审迁移，以及付费路径的防误触、维护门控与幂等。
- D：用户提供真实 like.js 核对格式，并授权 10 条真实补齐校准费用。

## R5.6 Redis 分层（仅服务端，1.3）

**定位**：服务端模式（MySQL）的可选基础设施，桌面永不连接。一组端口两套实现：默认用本地实现，服务端配置了 Redis 才切换。只选「没有 Redis 也需要、有了做得更好且面试能讲透」的场景。

| 场景 | 结论 | 本地实现 | Redis 实现 |
| --- | --- | --- | --- |
| 外部调用限流与日额度（Gemini 每分钟请求、并发；X 每日读取） | 首选 | 进程内令牌桶，每日计数存数据库 | Lua 原子令牌桶；`INCRBY` + `EXPIREAT` 到 UTC 零点 |
| AI 翻译按内容指纹缓存 + Single-Flight（`promptVer + model + sha256(assets)`） | 首选 | 有界内存 LRU（重启清空，保持 R4.6 约定） | Redis cache-aside（TTL 7 天可配）+ 细粒度单飞防并发重复调 Gemini |
| X 同步 / OAuth Refresh Token 刷新互斥锁 | 首选 | 进程内 `ReentrantLock` | `SET NX PX` + Lua 原子校验释放（**Fail-Closed**，防多实例并发轮换踢废 Token） |
| 作者热度（配合星标的「最近常看」） | 可选 | 数据库小表 | ZSET + 定期衰减 |
| 图库列表缓存、会话存储、Streams 任务队列 | 不做 | — | 5k 热查询仅 17–45 ms（先靠 HTTP `ETag` 与 SQL 减负）；批处理用 DB 任务表可同事务；写 ADR 说明不做列表缓存的权衡 |

**装配与降级**

- `illustration-archive.redis.enabled=false`（默认）用本地实现。`DesktopServer` 固定为 false 并排除 Redis 自动配置，桌面不初始化 Lettuce、不尝试连接。
- 服务端为 true 时，单条命令超时 200 ms，并严格区分降级策略：
  - **Fail-Open / 本地回退**（连续失败熔断 30 秒，探活恢复后切回）：
    - 限流退回本地令牌桶，仍然限流。
    - AI 指纹缓存跳过，直接调用上游。
    - 热度丢弃本次计数。
  - **Fail-Closed**：
    - X 同步与 OAuth Refresh Token 刷新锁遇到 Redis 不可用时**拒绝执行（返回 503）**，绝不降级为各自 JVM 本地锁去竞争写游标或并发轮换 Refresh Token。
- Lettuce 与 Netty 会让桌面包大几 MB。1.3 随「移除桌面 AWS SDK」一并用 Maven profile（`-Pdesktop`）隔离服务端可选依赖，确保桌面启动不慢于 R4.7 基线。
- compose 增加 `redis` profile，只绑定 127.0.0.1，口令走 `.env`。

**测试**

- 仿照 `IllustrationGalleryReadContract` 写跨实现合约测试，本地与 Redis（Testcontainers）各跑一遍。
- 多线程抢令牌不超发、内容指纹缓存多标签页并发只调 1 次上游。
- Lua 锁防误删他人锁；停容器或注入延迟，验证限流/缓存 Fail-Open 与 X 刷新锁 Fail-Closed 行为。
- desktop profile 下断言没有 `RedisConnectionFactory`。

**待定**

- 桌面端 AI 指纹结果是否也要落 H2/本地实现跨重启保留（默认维持 R4.6「关闭后不保留」）。
- Redis 8 还是 Valkey 8：都兼容 Lettuce，只作外部服务使用，不影响本项目的 MIT。

## 巡检结论

### 立即可做

走 Fast Lane，与大工作包无依赖（改动均局部、风险低，适合 1.1 前后穿插完成）：

| 项 | 原因 |
| --- | --- |
| CI 用 Testcontainers 跑 MySQL 测试 | 12 个 MySQL / LocalStack 测试靠环境变量开启，CI 全部跳过；1.x 有新迁移，「MySQL 版 V8」C 级也未关闭。CI 自带 Docker；本机跑需 Docker Desktop，安装需用户确认 |
| 作者、标签搜索转义 LIKE 通配符 | **已完成（12-05，A 级全量通过）**：通过共享 `LikePatterns.containing()` 统一转义 `_`、`%`、`!`，作者与标签 SQL 补齐 `ESCAPE '!'` |
| 原图与缩略图 HTTP 缓存头（`ETag` + `304`） | **已完成（12-05，A 级全量通过，待 B 级复核 304）**：[AssetContentController](../src/main/java/com/yuutara/illustrationarchive/controller/AssetContentController.java) 按不可变 `sha256` 返回 `ETag`（原图 `"<sha256>"`、缩略图 `"<sha256>-thumbnail"`）与 `Cache-Control: private, no-cache`（每次协商验证，回收站/缺失资产先查库直接 404，不吃过期缓存） |
| 消除图库分页重复相关子查询 | **已完成（12-05，A 级全量通过）**：[IllustrationGalleryMapper.xml](../src/main/resources/com/yuutara/illustrationarchive/repository/IllustrationGalleryMapper.xml) `findPage` 删掉 `asset_count` 与 `cover_asset` 相关子查询，`IllustrationGalleryService` 直接复用紧随其后的 `findAssets` 结果计算封面与数量 |
| `ThumbnailService` 超大图内存防护 | **已完成（12-05，A 级全量通过）**：改用 `FileImageInputStream` / `MemoryCacheImageOutputStream` 避开 ImageIO 磁盘临时文件，按图片头拦截超过 `64_000_000` 像素（兼容 4096×4096 X 原图），并在 `finally` 显式 `flush()` |
| 开启依赖安全更新提醒 | 只开 PR，合并由用户决定 |
| 发布检查单加 H2 格式回归 | H2 2.4.240 已高于 Flyway 12.4 验证过的版本；依赖升级时用升级前备份副本回归一次 |

同步第二个请求返回 409、同批归档保序，分别并入 R5.1、R5.3。

### 1.x 中期

- **自动数据库快照（优先）**：现在只有手动备份和升级前备份。每天首次空闲时用 H2 在线 `BACKUP TO` 只备份数据库，在 `backups/auto/` 保留 7 份，纳入空间占用统计，与维护闸门互斥。走 C 级。
- **持久化 `asset` 宽高与主色 → 瀑布流 DOM 虚拟化**：`asset` 补可空 `width` / `height` / `dominant_tone`（静默回填）解除首屏 30 张缩略图二次解码阻塞，再做瀑布流离屏节点回收压低几千张图下的 WebView2 内存，并用 5 万件合成图库压测数据句号（不改 WPF 的数据依据）。
- **大图库深分页实测后再优化**：现在每次翻页都 `COUNT(*)`、`OFFSET` 深翻页、关键词 `LIKE '%…%'` 全表扫。先用 5 万件合成库与真实库只读副本测；需要时只在首页计总数，「最新 / 最早 / X 收藏顺序」改为 Keyset 游标分页。
- **图库体检（只读）**：数据库与媒体文件对账（缺文件、孤儿文件、缺缩略图、SHA-256 抽样），只出报告，不自动删。
- **AppCDS 用户触发加速**：只在 ASCII 安装路径启用（中文路径实测零收益），用双文件 `;` 写法，归档名绑定版本。
- 其他：
  - 桌面包 Maven profile 瘦身（隔离 `aws-sdk:s3` 与 Redis/Lettuce，需 `@ConditionalOnClass` 保护，随 1.3 R5.6）。
  - 下线根目录旧版静态前端（`static/index.html` 等 13 个文件，`/` 重定向至 `/c/`，避免双份维护）。
  - 服务端加 Actuator + Micrometer，与 R5.6 一起做。
  - MySQL `TIMESTAMP` 时间列的 2038 年上限与时区换算，记为已知限制。

### 值得警惕

- `XLikeSyncService` 已有 665 行，R5.1 前必须先做不改行为的抽取。
- `LATEST_FIRST` 与 `CONTINUE_BACKFILL` 改变计费交互，界面必须写明预算边界。
- like.js 回捞会扩大本地保存的 X 内容，公开发布前的内容同步义务更需要先定。

### 暂不建议

| 项 | 理由 |
| --- | --- |
| Elasticsearch / Lucene | 当前规模用 LIKE 够用，先测 |
| PWA / Service Worker | 局域网是 http，不是安全上下文，不能注册；微信内置浏览器也不支持安装 |
| 后台定时自动同步 | 每次都计费，违背「用户点击才读 X」 |
| 批量 oEmbed、抓取补作者 | 条款不明或明确禁止 |
| 微服务拆分、整体换 MyBatis / JPA | 单体分层清晰；不整体换已定 |
| WPF / Electron / Tauri | 方向已定，数据不支持 |
| Windows 11 云母效果（Mica） | SWT 缺乏稳定原生接口，且与 1.0 四段垂直天幕主题视觉冲突 |
| Remotion 长启动动画 | 启动优化方向是压到 3–4 秒内，越快越不需要播长动画 |
| 感知哈希找相似图 | 不是痛点，暂不做 |

## 求职取舍

| 包 | 能讲的故事 | 强度 |
| --- | --- | --- |
| R5.1 | 不可靠上游（无 `since_id`、游标会失效）上的断点续扫：有界两段状态、双模式预算隔离、页事务检查点、幂等 | ★★★★★ |
| R5.5 | 两阶段导入：免费清单与暂存表，加按需付费批处理的成本模型、dry-run 过滤、幂等批次与防误触 | ★★★★ |
| R5.2 | 外部依赖韧性：错误分类（含安全拦截分离）、退避加抖动、熔断、模型回退、总时限 | ★★★★ |
| R5.6 | Redis 的正确用法：端口抽象、Lua 限流与日额度、内容指纹缓存 + Single-Flight、Fail-Closed 锁、跨实现合约测试，以及为什么不做图库列表缓存与 Streams（ADR） | ★★★★★ |
| R5.3 / R5.4 | 跨库排序语义与 N+1 消除；小而完整的迁移与只读权限边界 | ★★ / ★ |

时间紧时按 R5.1 > R5.2 > R5.6 > R5.5 取舍。每个大包留一页决策记录（背景、选项、决定、后果）。不为简历加消息队列、微服务或重型缓存。

## 决定记录（2026-12-04，用户按融合方案拍板确认）

| 问题 | 决定 |
| --- | --- |
| R5.1 按钮与预算（1.A） | 采用双模式按钮：主按钮「同步最新收藏」（`LATEST_FIRST`）追平新赞即停；次按钮「继续拉取更早收藏」（`CONTINUE_BACKFILL`）跳过第 1 页探测，专扫积压与 History |
| 头部段溢出 / 游标失效 / 容错衔接 | 折叠重读（最多两段）/ 丢弃重建 / 采用 3 条递减容错衔接并推广到 `VERIFY` |
| 图库默认排序与混排 | 保持「最新归档」，本地记忆上次选择；手动导入排在 X 作品之后；不加冗余列，同批归档按最旧赞先入库保序 |
| R5.4 手机端只读星标胶囊条（2.一起） | 一起纳入 R5.4；桌面选择器原地切星标不跳行 |
| R5.2 AI 稳定性 | 开放自定义模型 ID（标「实验」）；备用模型自动回退并标注；显式区分 `AI_SAFETY_BLOCKED` 不重试不回退 |
| Fast Lane 性能快赢（3.是） | 纳入 HTTP `ETag` 缓存头、消除图库分页重复子查询、`ThumbnailService` 超大图内存防护进 Fast Lane |
| R5.6 Redis 分期与定位（4.放 1.3） | 放 1.3，仅服务端；落地限流与日额度、AI 指纹缓存 + Single-Flight、X 同步/刷新 Fail-Closed 锁，不做图库列表缓存并写 ADR |
| 工作包代号 | `R5.x`；版本号由用户定 |

## 待定

做到对应工作包前再问用户：

- R5.2：「检查模型名」按钮是否做（2026-12-05 定：本轮不做，以后再议）。
- R5.4：桌面顶栏星标快捷条（先出原型验证留白）。
- R5.5：纯文字点赞是否默认排除（先统计真实文件）；like.js 帮首次同步建立边界；补齐单批与每日上限的默认值（暂定 100 / 500）。
- R5.6：桌面端 AI 指纹缓存是否也要跨重启持久化；Redis 8 还是 Valkey 8。
