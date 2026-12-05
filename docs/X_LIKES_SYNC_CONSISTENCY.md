# X Likes 同步一致性改进

V0.5 maintenance 修复工作包。2026-10-14 至 10-15 在独立分支 `codex/x-likes-sync-consistency` 实施（修复提交 `5800c64`），2026-10-15 经 PR #1 合并到 `v0.5-ai-analysis`（合并提交 `4645b22`），`v0.5.0` tag 未改变。当时最终 Patch 通过 Review，V7 真实迁移与首次受控真实 X Sync 均验收成功；**首次验收时 Recent 追赶和 History 补齐都没有完成，首次同步成功不等于全量 Likes 已同步。**

早期实施与测试明细已归档至项目历史记录；当前项目阶段见 [PROJECT_STATE.md](PROJECT_STATE.md)。

## 同步与预算

Inbox 按钮调用 `POST /api/x-import/sync`，不再固定传入 `5×3`。R5.1（2026-12-05）起有两个按钮，由可选参数 `mode` 区分，见下文「两段与双模式按钮」。入口仍是 `XLikeSyncService`，R5.1 前先做了不改行为的抽取：`XLikePageScanner`（分页引擎）、`XLikeRecentSweep`（一段 Recent 的推进、衔接、完成规则）、`XLikeSyncScan`（单阶段计数）、`XLikeSyncModes`（两个按钮的流程）。各阶段共用规范化、页面事务和原来的状态表。

| 配置 | 默认 | 含义 |
| --- | ---: | --- |
| `X_SYNC_RECENT_PAGE_SIZE` | 25 | 新一轮 Recent 遍历的页大小，5–100；未完成游标保持原页大小 |
| `X_SYNC_RECENT_MAX_PAGES` | 2 | 每次 Recent 的成功页上限，已开始的 `ACTIVE` 续扫直接使用保存的游标 |
| `X_SYNC_MAX_PAGES` | 6 | 整个操作的 Likes HTTP 请求尝试上限，包括失败、401 重试 |
| `X_SYNC_MAX_SCANNED` | 100 | 请求前按 `max_results` 预留的最坏扫描额度，包括重试；与实际返回量分别统计 |
| `X_SYNC_MAX_NEW` | 50 | 新增 Inbox 记录上限，包含 Unsupported；与已有和重新恢复的记录分别计算 |

**桌面版的读取上限**：设置页可选 25 / 50 / 100 / 200 条，默认 50，保存在数据目录的 `config/settings.properties`（`x.sync.read-limit`）。每次同步读取一次，作为扫描和新增上限，同时按配置页大小放宽请求页数与 Recent 页数上限。请求带页面显示的 `readLimit`，若设置已变化，则在读 X 前返回 409，供用户按新上限重新决定。服务器模式沿用环境变量。此设置限制点赞帖子条数，X 还会对展开的作者和图片信息计费，实际费用以开发者控制台为准。

用保存的 `max_results` 判断一页能否执行。这次需要的一页在任何点击下都装不下时（页大小超过扫描或新增上限），返回所需的 `readLimitNeeded`，不向 X 确认账号。「同步最新收藏」还有一种情况：第 1 页探测加一页头部段超过上限，例如上限 25 时探测就用完了额度，头部段永远推进不了，这时报告需要的额度（50）。提示按「一次没有重试的点击需要什么」逐项比较三个上限：请求上限 `maxPages`（`X_SYNC_MAX_PAGES`）要容纳 2 个请求，不够报 `PAGE_CONFIG`；扫描预留 `maxScanned` 要容纳探测页 + 一页 H；新增上限 `maxNew` 要容纳一页 H（头部未变的探测页不新增）。两个条数上限中不够的那个（都不够时取较大者）报为 `readLimitNeeded`；请求上限与条数上限可以同时不够，两种提示同时给出。三项都够时，只是本次额度被用完（例如 401 认证重试多付了一次探测），不提示，下一次点击按原配置就能推进。R5.1 取消了原来为 History 预留一页的做法，两个按钮各自独占本次预算：「同步最新收藏」不读 History，「继续拉取更早收藏」先推进积压段，再读 History。报告分别说明头部段、积压段、History 的进度和预算阻塞。

这些配置可通过本地配置文件或进程环境提供，后端启动时校验预算范围；整数配置不能写成空值（空字符串会覆盖默认值并导致启动失败）。`X_API_DEFAULT_*` 只用于单独的 Recent / History 后端入口。Docker 默认仍关闭 X API；该修复没有修改部署结构，也没有替用户启用外部集成。

History 继续使用保存的游标和对应页大小，头部探测不会覆盖它。所有重复记录正常计数，不因 `newCount=0` 或某一条已存在帖子提前退出。新增目标是上限，不会为了凑满 50 无限扫描。

为了不丢弃页面尾部、不改变保存游标对应的页大小，预算不足一整页时提前停止，因此不保证凑满 50。扫描量是实际收到的 `data` 条数（含重复）；预留量是费用控制的保守上界，不是新增量。网络 / 格式失败无法确认返回量时，响应 `scanCountKnown=false`，界面显示"至少 N 条"。`/users/me` 和 OAuth 刷新沿用原有有限重试逻辑，不计入 Likes 页数；页数预算不等于金额或全部 HTTP 请求总数。

## Recent 如何避免与 History 留下空档

旧实现每次只重读头部 50 条，再跳回较旧的 History 游标，80 条新 Likes 中的后 30 条可能一直落在两者之间。修复后 Recent 保存自己的未完成遍历，不再把预算截断视为近期扫描完成。

复用 `x_like_sync_state`：`id=1` 保留 History，`id=2` 保存 Recent 的游标、页大小、上一轮已验证的有序 ID 窗口、本轮首个页面的 ID、跨页匹配位置、顺序分配位置及是否观察到 API 末尾。游标摘要在原表中按 `sync_id` 隔离，避免相同 opaque token 被两种扫描互相误判为循环。

1. **首次没有可信 Recent 边界**：已有记录的存在不能证明中间没有缺口。Recent 从头分批扫描到 API 自然末尾；预算耗尽时保存位置，下次继续。即使旧 History 已 COMPLETE，也执行这次保守建立边界的过程。有有效的旧 History 时仍允许它在剩余预算内推进；没有 History 时显示等待 Recent 建立边界，不从有限窗口跳接到未知历史。
2. **已有边界后的新增追赶**：从当前头部向保存的完整有序窗口扫描；必须连续匹配整个窗口（至少两个不同 Post ID），或者到达自然末尾，才认为本轮范围完成衔接。窗口变化、删除或无法匹配时退回自然末尾策略。不能只遇到一条 Pending / Imported / Skipped 就停止。
3. **预算截断或重启**：保留 `ACTIVE` 的尾部游标和跨页匹配位置。直接从尾部游标续扫。到达衔接点或自然末尾后，由 `VERIFY` 复核头部。
4. **遍历期间又有新 Likes**：跨页完成后先记 `VERIFY`，下次点击复核头部。头部相同才记 `CAUGHT_UP`；头部改变则启动向刚完成范围的头部窗口衔接的下一轮，仍受预算限制。这覆盖了旧游标返回固定快照、排除追赶期间新增记录的模拟情况。若一个响应已同时覆盖头部和完整边界 / 自然末尾，可直接完成该次观察。
5. **History 的完成**：原 History 游标照常延续；Recent 已验证扫至自然末尾时也可标记 History COMPLETE。History COMPLETE 只表示旧范围已到末尾，绝不阻止之后新的 Recent 追赶。Recent 与 History 分别报告进度。

### 两段与双模式按钮（R5.1）

R5.1 之前，Recent 为 `ACTIVE` 时直接沿保存的游标往旧处续扫，首次建立边界或一次新增超过预算后会长时间停在 `ACTIVE`，新点的赞要等积压扫完才出现。现在进度最多两段，不改表结构：

| `x_like_sync_state` | 角色 | 说明 |
| --- | --- | --- |
| id=1 | History | 不变 |
| id=2 | 积压段 B | 原 Recent，字段与含义不变；只保存旧积压（首次建立边界，或重置之后） |
| id=3 | 头部段 H | 与 B 同结构，游标摘要用 `sync_id=3`；只在新赞多于一次能读完时存在，接上 B 后删除 |

`id`、`sync_id` 都是 TINYINT，没有取值约束，`hasProgress`、`restartFor` 自然覆盖新行。重置 Recent 或 History 都会一并清除 id=3。B 为 `VERIFY` / `CAUGHT_UP` 时，新赞多于一页同样进 H（用户 2026-12-05 决定），B 不再兼任头部追赶。

**「同步最新收藏」（`mode=LATEST_FIRST`，默认）**：只把最新点赞追平，追平或用完头部额度即停，不推进 B 或 History。

1. B 不存在或刚重置（还没读过第一页）：B 从头开始扫，这一页本身就是头部探测，沿用原来的建立边界流程。
2. B 失效且没有可信窗口：不请求 X，等用户重置。
3. 否则读 X 第 1 页（有 H 用 H 的页大小，否则用当次 `usage.limits.recentPageSize()`），计入预算。比对窗口 W 是 B 覆盖范围的起点（B 为 `CAUGHT_UP` 时是 `anchorIds`，其余是 `headIds`）。
   - 这一页就是自然末尾（没有 `next_token`）：X 的整个 Likes 列表就在这一页里，不管之前开着什么。它作为新 H 的第一页，当页结束：旧 H 删除，B 记 `CAUGHT_UP`，History 记 `COMPLETE`，都在这一页的事务里。B 已失效（`INVALID`）时也一样，因为这一页本身就是完整覆盖。
   - H 存在：**先收完 H**，不论这一页是什么（用户 2026-12-05 选定的方案 B）。这一页的 Post 在自己的事务里保存，排名起点为「max(库内最高排名, H 的 `orderNext`) + 单次扫描上限」，严格高于 H 已用和已预留的整个排名段（H 的第一页为空时，排名段已预留而库里还没有对应的行），H 以后存下的旧帖都排在它们下面；这一页计入本次新增额度，不移动任何检查点。然后 H 从自己的游标、在自己的范围内续读，头部窗口、锚点、跨页位置和排名段都不变。新赞**不拼接**到 H 上：H 的头部窗口不上移，也不另开新 H 替换它（`0aeb35b` / `20ead3d` 的「引向」「核实」「折叠」都已取消，原因见下文「20ead3d 第三轮复核」）。
   - 没有 H，前 k 条（k = 两者较短者，至少两个不同 ID）与 W 相同：头部未变。探测页按最高排名保存；B 为 `VERIFY` 时记 `CAUGHT_UP`，然后停。
   - 没有 H，头部变了：以这一页开始新的 H，锚定 W，分配高于一切的新排名段。
   - H 合并后，H 开着时探测页存在最上面的新赞由下一个 H 收进来：下一次点击看到头部相对 H 留下的窗口（合并后的 `B.headIds`）变了，开出新 H 锚定这个窗口，要按窗口衔接完整接上才合并。新 H 重读的那些 Post 已入库，按已有处理，不算新增、不再扣额度；当时多于一页（第 26 条及以后）没被探测页存下的新赞，由新 H 一页页往下读到，直到接上窗口。
   - 探测页看到 H 之上有新赞（前 k 条与 `H.headIds` 不同）而 H 在这次点击合并时，这些新赞还没补齐：这次结果的头部阶段报 `HEAD_PENDING`、`hasMore=true`，`headStatus` 报 `ACTIVE`，页面显示「还没补齐」并提示再点「同步最新收藏」，不报 `CAUGHT_UP` /「已补齐」。保存的进度里没有这一信息（零 DDL），之后只读的 GET 按 B 的状态显示；下一次点击的探测页会重新发现它们并开出新 H。
4. 续 H 与探测共用 `recentMaxPages`。头部未变时至少允许读一页 H：否则页数上限为 1 时每次都只付探测费，H 永远不动。服务器把 `X_SYNC_MAX_PAGES` 设为 1 时一次点击只能发一个请求，探测之后不可能再读 H，提高读取上限也没用。这时头部停止原因是 `PAGE_CONFIG`，不算失败，页面提示把 `X_SYNC_MAX_PAGES` 调到 2 或以上；条数上限也不够时同时给出 `readLimitNeeded`。桌面版的读取上限总是至少给 2 个请求，遇不到这种情况。
5. H 接上窗口（或到自然末尾）的那一页，与「删除 H、改写 B」在同一事务提交：
   - B 为 `ACTIVE` / `INVALID`：`B.headIds := H.headIds`，游标、锚点、排名段不变；H 到了自然末尾则 B 已全部覆盖，记 `VERIFY`。
   - B 为 `VERIFY` / `CAUGHT_UP`：H 在第一页就接上时记 `CAUGHT_UP`（头部和衔接点同一响应看到）；第一页之后才接上则记 `VERIFY`，下次探测复核。
   - 不论 B 是什么状态：H 的第一页就是自然末尾时记 `CAUGHT_UP`；H 到了自然末尾时，History 的范围也已经读过，History 在同一事务里记 `COMPLETE`，`hasBackfillPending` 随之为 false，「继续拉取更早收藏」不会再为 History 付费。B 自己扫到自然末尾时同样在那一页的事务里把 History 记 `COMPLETE`。

**「继续拉取更早收藏」（`mode=CONTINUE_BACKFILL`）**：页面只在 `hasBackfillPending`（B 有游标，或 History 仍有有效未读）时显示。跳过第 1 页探测，本次预算全部用于 B（`phasePages = maxPages`）；B 完成后剩余预算给 History。B 失效时不请求 X，History 也不读，报告 `INVALID_TOKEN` 等待重置。没有可读的内容时不请求 X。H 未闭合时不动 H，报告 `HEAD_PENDING`，提示点「同步最新收藏」；H 的排名段整体高于 B，两段的有序区间不会交错。

**窗口衔接**：一段扫描只在页面上看到它锚定的窗口本身时才算接上：窗口里的 Post 按窗口顺序一个接一个出现，中间不夹别的 Post。为了让窗口里被取消点赞的 Post 不把扫描推到自然末尾，允许缺几条：窗口至少 10 条时缺 2 条，6–9 条缺 1 条，更短的必须完整。看到「窗口长度 − 允许缺的条数」条就算接上，25 条的窗口就是 23 条。连续段可以跨页：下一条在窗口里的位置必须大于上一条（只升不降，倒序或重复的 Post 打断连续段，不计数），且不超过「已见条数 + 允许缺的条数」，这样整段的缺口总数正好有界，不用另存跳过了哪些位置。跨页时这两个数（已见条数、最后命中的窗口位置）都要带到下一页，同一串 Post 不论在一页里还是被分页切开，结论相同。对 B 和 H 的每一页都适用，也覆盖 `VERIFY` 复核。

**跨页检查点的编码（零 DDL）**：两个数存进原有的 `matched_count`（INT）一列：`matched = 已见条数 + 1000 × 已跳过位置数`，已跳过位置数 = 最后位置 + 1 − 已见条数，至多为允许缺的条数（2）。例如已见 21 条、最后在位置 22，存 2021；没有缺口时就是已见条数本身。读取时 `已见 = matched % 1000`、`跳过 = matched / 1000`。校验边界：`matched ≥ 0`；已见 ≤ 窗口长度；跳过 ≤ 该窗口允许缺的条数；没有已见就不能有跳过；已见 + 跳过 ≤ 窗口长度；`ACTIVE` 且窗口可信时已见 < 窗口长度。不满足即检查点失效，B 等显式重置，H 丢弃后从头部重建（与原有规则相同）。

**旧检查点的兼容**：R5.1 之前发布的版本（含 0.7.1 与 1.0.0 候选包）只接受从窗口第一位开始、不缺任何一条的连续匹配，它们存的 `matched` 就是已见条数且没有缺口，按上面的编码读出来正好是「最后位置 = 已见 − 1」，含义不变，不需要迁移或重置。唯一读不准的是 R5.1 未发布的开发构建（`9727789` / `0aeb35b` / `20ead3d`）写下的、跨页时已经用掉缺口的进行中检查点：它们会被按无缺口读取，相当于这一次跨页仍按旧规则判断。这两个构建只在开发机和隔离验收环境运行过；在其上做过同步的隔离副本，进入 R5.1 验收前可重置 Recent。

库里保存的排名不再作为衔接证据。R5.1 初版的「容错衔接」接受页内 3 条库里排名连续递减的 Post，9727789 的 C 级复核证明这不可靠（P1）：`/sync/recent`、头部探测或被丢弃的 H 都会给一串 Post 写上连续排名；这些 Post 被取消点赞、又重新点赞后回到顶部，排名还在，但它们下面现在是什么，排名说明不了。复核的复现里，这样提前「接上」使 8 条新赞丢失，下次点击仍报 `CAUGHT_UP`，补拉按钮也不出现。窗口衔接只认当前锚定窗口真正连续出现的部分。

代价：3–22 条新赞时，探测页里的窗口不够 23 条，要再读一页 H 才接上，一次点击 2 个请求，和 R5.1 之前「探测 + B 续扫」相同；最多 2 条新赞仍是 1 个请求。H 开着时，不论两次点击之间新增多少，每次点击都是「探测 + 一页 H」（读取上限 50 时 2 个请求），H 每次都前进一页，不会因为持续新增停在原地；新增只是让探测页多存几条在最上面。代价是 H 合并后，这些新赞要由下一个 H 重读一遍（不算新增），每批新赞最多多付一段 H。探测页的新增在 H 那一页之前计入新增额度：探测页新增 n 条后剩下的额度放不下 H 的一整页时，H 这次不读，报告 `NEW_BUDGET`，下次点击照常前进；这种情形不提示提高读取上限，因为不新增时同样的设置够用。

**实时偏移下的已知代价（行为未变）**：如果 X 的游标是「当前列表的偏移量」，两次点击之间的新赞会让 H 续读页的开头重复上一页末尾的几条。H 正在跨页衔接 B 的窗口时，这几条位置倒退，按上文规则打断连续段，H 改为读到自然末尾：不遗漏，只多付读完旧范围的费用。固定快照游标没有这个问题。要容忍这种重复，需要另存哪些位置是跳过的；Codex 第三轮复核接受这一打断与保守扫描，不另存。

**偏移游标的已知限制（用户 2026-12-05 决定接受，2a）**：同样在偏移游标下，保存下来续用的游标（H 的或 B 的）之上若有 m 条已读的 Post 在两次点击之间被取消点赞，列表上移 m 位而偏移不变，下一页会跳过游标下面的 m 条。这与头部有没有变化无关：头部不变时 H 照样从自己的游标续读，取消点赞 `first-30..33` 后 `first-50..53` 未入库；「继续拉取更早收藏」的 B 也一样，取消点赞 `old-310..313` 后 `old-400..403` 未入库。修补要在每次续读前重新定位游标，等于放弃续扫，所以不修。X 的游标是不是偏移并不确定；固定快照游标没有这个问题。`p1OffsetCursorsSkipLikesUnlikedAboveThem…` 把这两个缺口固定为期望值，实现变化让它们消失或扩大时测试会失败，届时更新本节。

**按原序重新点赞锚点窗口的已知边界（用户 2026-12-05 拍板，选项 1）**：Likes 接口没有 `since_id` 或点赞时间，衔接只能看页面上的 Post 序列。如果用户在两次点击之间先点了若干新赞，再把锚点窗口里的 Post 按窗口原来的顺序重新点赞到最上面，而且数量达到衔接阈值（25 条窗口 23 条，6–9 条窗口少 1 条，5 条及以下整窗），下一次扫描会在这些重新点赞的 Post 上判定接上，压在下面、不在那一页上的新赞读不到，结果仍报追平。为了不让日常的删帖、取消一两个赞触发全量重扫，保留 23/25 的容错衔接，把这种情形记为窗口的已知边界。对照证据：

- 整个窗口按原序重新点赞（25/25、5/5）时，X 返回的第一页与「什么都没新增」逐条相同。R5.1 之前的版本（含 V7 的 0.7.x）在追平后同样只比第一页与整个窗口，同样判定没有新赞；这不是 R5.1 引入的。`p1LikingTheWholeAnchorWindowAgainInItsOrderLooksExactlyLikeNoNewLikes` 对两份列表断言第一页相同、都只花 1 个请求报 `CAUGHT_UP`，8 条新赞未入库；把允许缺口改为 0（即 R5.1 之前「从窗口第一位开始、整窗连续」的规则）重跑，这个测试照样通过，结论相同。旧版本的代码本身没有在本机运行（工作区没有 Git 历史），以这条等价规则验证；更根本的证据是两份列表的第一页逐条相同，任何只看第一页的检查都无法区分。
- 23–24/25 是容错衔接带来的代价：这一页不是从顶部开始的整个窗口，R5.1 之前的严格规则会继续往下读而不漏。`p1LikingTheJoinThresholdOfTheWindowAgain…` 固定了边界：22 条不衔接、不漏；23 条在第一页接上，那一页整页入库，页外的 `a-2..a-7` 漏读；25 条漏全部 8 条。把允许缺口改为 0 时 23 条用例失败（不再漏），改为 3 时 22 条用例失败（开始漏），所以阈值被测试锁定。
- 方案 B 的探测页没有带来额外的锚点污染：窗口只来自扫描页上的 Post ID（`step`）、H 合并时交给 B 的 H 第一页（`merge`），以及头部未变、没有 H 时的探测页（`finish`，与 V7 用最新第一页作锚点相同）；H 开着时存到最上面的探测页不写任何窗口，库里的排名也从不参与衔接。同一测试在「没有 H」与「有 H 开着、窗口是 H 的头部窗口」两种情形下，22 / 23 / 25 条漏读的 Post 完全相同。

**并发**：`sync()` 用 `tryLock`，另一次同步进行中时在读 X 之前返回 409 `SYNC_IN_PROGRESS`，不再排队后付费重跑。单独的 `/sync/recent`、`/sync/continuation` 和重置、账号确认仍用阻塞锁。

| 状态 | 含义与下一步 |
| --- | --- |
| Recent（B）UNKNOWN | 还未建立可信的 Recent 边界 |
| Recent（B）ACTIVE | 仍有旧积压；「继续拉取更早收藏」从游标续扫 |
| Recent（B）VERIFY | 已到衔接边界，下次「同步最新收藏」复核头部 |
| Recent（B）CAUGHT_UP | 本次 API 观察范围已衔接；不代表上游提供全量快照保证 |
| Recent（B）INVALID | 游标 / 检查点失效或循环；显式重置后从头重新衔接 |
| `headStatus` ACTIVE | H 未闭合，或这次刚合并的 H 之上还有探测页看到的新赞：新赞还没补齐，再点「同步最新收藏」接着读 |
| `headStatus` VERIFY / CAUGHT_UP / UNKNOWN | 没有 H；分别对应 B 待复核、已衔接、尚无可信窗口 |

结果区第一行按按钮说新赞：「新收藏 +N，已补齐」或「新收藏 +N，还没补齐」。路线图设想的「还差约 N 条」无法估计（Likes 接口不给总数或点赞时间），所以只说是否补齐。

**新报告字段与停止原因**：`XLikeSyncReport` 增加 `mode`、`head` 阶段、`headStatus`、`hasBackfillPending`；`Progress` 增加 `headStatus`、`hasBackfillPending`。都是附加字段。新的停止原因：

- `SKIPPED_BY_MODE`：本按钮不读这一阶段；
- `HEAD_PENDING`：backfill 时 H 未闭合，没动它；「同步最新收藏」时 H 这次合并了，但探测页上还有它之上的新赞，下次接着补；
- `HEAD_REBUILD`：H 的游标失效已丢弃，下次重建；
- `BACKLOG_DONE`：B 没有可续扫的游标；
- `WAIT_BACKLOG`：History 等 B 完成；
- `PAGE_CONFIG`：服务器每次同步只允许 1 个请求，探测之后读不了 H，要改 `X_SYNC_MAX_PAGES`。

**跨点击补齐**：每次最多新增 50 条的限制保留，既不要求一次结束，也不把请求数当新增数。稳定可访问的输入模型中，80 / 150 条新 Likes 都能跨多次点击补齐完整 ID 集合。以读取上限 50、页大小 25 为例：

- 80 条新赞：第 1 次点击读 50 条；之后每次点击都要付一页探测，只能再读一页 H。第 3 次读到 `new-75..79` 加窗口的前 20 条，连续段记在 `matched`（20）；第 4 次接着看到窗口后续几条，满 23 条接上。B 已是 `CAUGHT_UP`，所以记 `VERIFY`，第 5 次的探测（1 个请求）复核为 `CAUGHT_UP`。
- 窗口有没有排名（V7 之前的旧数据为 0）不影响结果，都是第 4 次接上。
- 路线图原写「两次点击后合并」，没算上每次的探测页。R5.1 初版靠排名在第 3 次合并，改为窗口衔接后是第 4 次。

### 9727789 C 级复核的修复（2026-12-05）

Codex 对 9727789 的 C 级复核提出 6 项，逐项修复并写成回归断言。每条断言都做过反证：把对应修复改回去，该断言就失败。

| 项 | 问题 | 修复 | 回归 |
| --- | --- | --- | --- |
| P1 | 容错衔接相信 `/sync/recent` 或被丢弃 H 留下的连续排名，提前接上，漏掉新赞 | 改为「窗口衔接」，排名不再作为证据（见上文） | `XLikeHeadFirstSyncTest.p1StaleRanks…`（两种来源）、`p1AFewWindowPosts…` |
| P2 | 折叠时旧 H 在页面事务之外先删，新 H 第一页失败就丢了旧 H | 旧 H 与它的 `sync_id=3` 摘要改在新 H 第一页的事务里删除；新 H 第一步不查旧摘要 `XLikeHeadSweepH2Test.aReplacedHeadSweep…`、`XLikeHeadFirstSyncTest.p2ACollapseThatGetsTheOldCursorBack…`（20ead3d 复核后折叠取消，两者已由第三轮的测试替代） |
| P2 | 探测页已是自然末尾，开着的 H 却不关；上限 25 时永远 `ACTIVE` 并要求 50 | 自然末尾的探测页作为新 H 的第一页当页结束 | `p2AHeadCheckThatIsTheNaturalEnd…` |
| P2 | H 到自然末尾后 B 为 `VERIFY`，History 仍是 `MORE`，补拉还要为 History 付费 | H 到自然末尾时 History 同事务记 `COMPLETE`（B 四种状态都覆盖）；B 到自然末尾同样 | `p2AHeadSweepThatReachesTheNaturalEnd…`、`XLikeCombinedSyncTest.secondPageFailure` |
| P2 | `recentMaxPages=1`、`maxPages=1` 时 H 永远不动，没有提示 | 新停止原因 `PAGE_CONFIG`，前端提示改 `X_SYNC_MAX_PAGES` | `p2AServerAllowingOneRequestPerSync…`、`c-x-model` / `x-import` JS 测试 |
| P3 | 401 重试后 `readLimitNeeded` 报 75（50 就够） | 只按页大小算：探测页 + 一页 H | `p3ACredentialRetry…` |

相关测试随之调整：History 相关的 `XLikeCombinedSyncTest` 用例给 B 一个锚点窗口，让 B 接上而不是扫到自然末尾（否则 History 会被正确地记为完成）；`expiredHistory` 改为期望保守遍历到末尾后 History `COMPLETE`；10 条新赞与窗口内取消点赞的用例改为 2 个请求；80 条用例改为第 4 次合并。`XLikeRepository.findLikesOrders` 随排名证据一起删除。

### 0aeb35b 第二轮 C 级复核的修复（2026-12-05）

Codex 对 `9727789..0aeb35b` 的第二轮复核确认折叠事务、replacing 摘要与自然末尾收尾通过，另提 3 项。逐项修复并写成回归断言；每条断言都做过反证（在修复后的代码上单独改回对应修复，该断言失败），三项的端到端复现测试也先在修复前的工作区代码（基线 `0aeb35b`）上确认失败。

| 项 | 问题 | 修复 | 回归 |
| --- | --- | --- | --- |
| P1 | 跨页检查点只存已见条数，下一页从「已见条数」位置找起，倒序或重复的窗口 Post 被计数，提前接上；复现中 55 条新赞里 32 条未入库却报 `CAUGHT_UP` | 跨页同时保存已见条数与最后命中的窗口位置（编码进 `matched_count`，见「窗口衔接」），下一条位置必须更大；旧检查点按无缺口读取 | `XLikeHeadFirstSyncTest.p1ARunCarriedOverAPageBoundary…`（单元：跨页与单页同结论、编码、旧值、校验边界）、`p1AWindowPostSteppingBack…`（固定快照 `old-22 → old-21, old-23`，经 `sync` 入口）、`XLikeHeadSweepH2Test`（2021 经真实 H2 往返且有效） |
| P2 | H 开着时每次新增 3 条也折叠，H 的游标从不被使用，首批剩余 30 条一直不入库 | 探测页引向 `H.headIds` 时不折叠：页尾过半个窗口直接上移，更短时多读一页核实；两页与 H 检查点同一事务（`saveAboveHead` 改收页面列表） | `p2AFewNewLikesOnEveryPress…`、`p2AShortLeadIsFollowedOntoTheNextPage…`、`p2AShortLeadLikedAgain…`、`XLikeHeadSweepH2Test` 两页上移回滚（第三轮复核证明上移本身会漏赞，已整体撤回，见下节） |
| P3 | 请求上限 1 + 条数 25 只提示 50；扫描 50 / 新增 25 时 401 重试后仍提示 50 | 请求上限、扫描预留、新增上限分开比较，可同时提示 | `p3BudgetHintsTell…`（两种误报 + 仅扫描不足）、`c-x-model` JS「两项设置同时提示」 |

实测进度（读取上限 50、页大小 25；先新增 80 条点 1 次，之后每次点击前新增 3 条，共 12 次）：12 次 +3 点击在两种模型下每次都是 2 个请求（探测 + 一页 H），首批 80 条都在第 2 次 +3 点击时全部入库（修复前一直缺 30 条）。固定快照下第 3 次 +3 点击 H 接上 B 的窗口并合并；之后没有 H，每次探测页开出新 H、第二页即接上合并；停止新增后再点 1 次为 `CAUGHT_UP`。实时偏移下 H 衔接 B 窗口的连续段被续读页开头的重复打断（见上文「已知代价」），H 一直读向自然末尾；停止新增后第 3 次点击到达自然末尾，第 4 次复核为 `CAUGHT_UP`。两种模型最终期望 ID 集合完整、API 顺序正确。

没有改动的既有测试。`onePageHeadAllowances…` 的 `starved` 用例（每次 1 个请求、5 条）现在同时报 `PAGE_CONFIG` 与 `readLimitNeeded=10`，断言的 10 不变。

### 20ead3d 第三轮 C 级复核的修复（2026-12-05）

Codex 对 `0aeb35b..20ead3d` 的第三轮复核提出 1 项 P1、3 项 P2。根因相同：H 开着时把新赞接到 H 上（头部窗口上移后沿旧游标续读，或折叠重开），在两种游标模型下都可能漏赞或停滞，而「页尾过半个窗口」这类尾部证据挡不住窗口被按原顺序重新点赞。用户在方案对比后选定**方案 B（先收完旧 H）+ 2a**：H 开着时探测页只存到最上面，H 按自己的范围和游标收完，新赞留给下一个 H 完整衔接；偏移游标在其上取消点赞时跳过的条数作为已知限制记录，不修（见上文）。

| 项 | 问题 | 修复 | 回归 |
| --- | --- | --- | --- |
| P1 | 头部窗口上移后沿旧 H 游标续读：实时偏移 +3/−4 漏读游标下的 Post；固定快照下窗口前 13 条按原顺序重新点赞，页尾「过半」被当作接上，压在下面的 8 条新赞漏掉 | 取消上移、核实与折叠；H 开着时不把任何页面当作接上 H 的头部 | `XLikeHeadFirstSyncTest.p1NothingAboveAnOpenHeadSweepIsTakenAsJoinedToIt…`（重新点赞 3 / 13 条，8 条最终入库）、`p1OffsetCursorsSkipLikesUnlikedAboveThem…`（复现 1 的形状不再上移；2a 的两个缺口固定为期望值） |
| P2 | 核实时两页一起写入，新增可达 50，超过 `maxNew` 25 | 探测页单独提交并计入新增额度；H 的每一页之前再按页检查额度（`continueHead` 与扫描器两处） | `p2NewLikesKeptOnTopCountAgainstTheNewItemLimit…`（扫描 50 / 新增 25：+2 后 H 报 `NEW_BUDGET`、不提示提高上限、游标不动，下次读到 H 的下一页） |
| P2 | 核实页到达自然末尾时 H 不关，History 仍为 `MORE` | 核实页取消；H 自己的页到达自然末尾时照常同事务删除 H、合并 B、History 记 `COMPLETE`；探测页本身是自然末尾时仍走开新 H 当页结束的路径 | `p2TheNaturalEndAfterAHeadChangeClosesTheHeadSweepAndHistoryInThatPress`（H 的下一页是末尾 / 探测页就是整份列表）、`XLikeHeadSweepH2Test`（末尾合并时 B 写入失败，H 原样保留） |
| P2 | 每次新增 15 条时每次都核实，H 永远读不到下一页 | H 开着时每次点击都是「探测 + 一页 H」 | `p2NewLikesBeforeEveryPressNeverStopTheOpenHeadSweep`（每次 +3 / +15 × 12 次，两种模型：每次 2 个请求，首次续读用 H 自己的游标，合并前 H 的排名段与头部窗口不变，首批 80 条在第 3 次点击前入库，最终 ID 集合与 API 顺序正确） |

另外两条用户提出的边界检查：

- 探测页存在最上面：排名严格高于 H 的排名段（`XLikeHeadSweepH2Test` 用真实 H2 断言探测页的最低排名高于此前库内最高排名）；新增计入额度、不超过 `maxNew`（`Run.sync` 每次点击都断言）；探测页本身是自然末尾时同事务关闭 H 并记 History `COMPLETE`（`p2AHeadCheckThatIsTheNaturalEnd…`）。
- H 合并后重读幂等：`aBurstAboveAnOpenHeadSweepIsReadAgainWithoutCountingTwiceAndJoinedPastItsFirstPage` 在 H 开着时一次新增 40 条，探测页存下前 25 条；下一个 H 锚定第一个 H 留下的窗口，重读的 25 条不算新增，第 26–40 条最终全部入库，API 顺序正确（两种模型）。第三轮的每次点击都断言「本次报告的新增 = 实际新入库条数」。

`XLikeHeadSweepH2Test` 第二个测试改为 `newLikesAboveAnOpenHeadSweepNeverMoveItsCheckpointsThroughTheSyncEntry`：真实 H2 + Spring 事务，经 `sync` 入口，H 开着时新增 30 条，H 那一页的检查点写入失败：报 `SAVE_FAILURE`，探测页的 25 条保留且计入新增，H、它的摘要、B 不变，H 那一页回滚，续读用的是 H 自己的游标；恢复后补齐 130 条、API 顺序正确、每次报告的新增等于实际入库；再开一个 H 后列表缩成一页，末尾合并时 B 写入失败报 `STATE_FAILURE`，H 原样保留，恢复后 H 删除、B 覆盖到末尾。

删除的测试：`p2ACollapseThatGetsTheOldCursorBack…`、`p2AFewNewLikesOnEveryPress…`、两个 `p2AShortLead…`（它们断言的正是被撤回的折叠与上移）。`threeOverBudgetBursts…` 改为 `overBudgetBurstsAboveAnOpenHeadSweepNeverReplaceItAndStillComplete`（三次超预算新增都不替换 H，最终补齐）。`p2NewLikesKeptOnTop…` 在实时偏移下第二次点击 H 那一页新增 23 条：探测页之上的 2 条让偏移倒退 2 位，那一页开头 2 条已入库。

反证：在修复后的代码上逐个单独施加下列改动，在仓库外副本里重新编译后跑 X 相关测试（基线 126 个全部通过）。每个改动都至少让一个针对它的测试失败：

| 改动 | 失败数 | 其中针对它的测试 |
| --- | --- | --- |
| 头部变了就替换开着的 H（恢复折叠 / 拼接） | 8 | 第三轮 6 个测试、`overBudgetBursts…`、H2 第二个测试 |
| 探测页不计入新增额度 | 6 | 第三轮 6 个测试（报告的新增 ≠ 实际入库） |
| H 开着时探测页是自然末尾也不关 H | 2 | `p2AHeadCheckThatIsTheNaturalEnd…`、H2 第二个测试 |
| 探测页排名落进 H 的排名段 | 1 | H2 第二个测试（排名高于一切） |
| 重读已有 Post 也算新增 | 11 | 第三轮 6 个测试（含 `aBurst…`）、H2 第二个测试 |
| 新 H 锚定探测页自己而不是 B 的窗口 | 32 | `aBurst…`（第 26 条以后漏掉）及 `XLikeCatchupTest` 的追赶用例 |
| H 开着时探测后直接停、不续读 H | 26 | `p2NewLikesBeforeEveryPress…` 及 `XLikeCatchupTest` 的追赶用例 |
| 去掉 `continueHead` 的逐页额度检查 | 4 | `p3BudgetHints…`、`p2AServerAllowingOneRequestPerSync…`；扫描器自身的逐页检查仍挡住超额，`maxNew` 没有被突破 |

### 9267cae 第四轮 C 级复核的修复（2026-12-05）

Codex 对 `20ead3d..9267cae` 的第四轮复核确认方案 B 的事务、额度处理与 2a 边界通过，另提 1 项 P1 与 2 项 P2。

| 项 | 问题 | 修复 | 回归 |
| --- | --- | --- | --- |
| P2-1 | 旧 H 在这次点击合并，但探测页已看到它之上的新赞，结果仍报 `CAUGHT_UP` /「新收藏 +N，已补齐」，只引导回填 | 这种情形头部阶段报 `HEAD_PENDING`、`hasMore=true`，结果的 `headStatus` 报 `ACTIVE`；前端说「上一批新收藏已补齐，这次又发现了更新的收藏，再点“同步最新收藏”把它们补齐」，H 未闭合时不再显示「新收藏已衔接」 | `XLikeHeadFirstSyncTest.p2AHeadSweepMergedUnderNewerLikesTheHeadCheckSawIsNotReportedCaughtUp`（B 为 `ACTIVE` 与 `CAUGHT_UP`：H 距窗口一页时新增 40 条，合并的那次报 `HEAD_PENDING` / `ACTIVE`，之后每次点击只要还缺就不报追平，最终补齐且顺序正确）、`c-x-model`「合并后仍有更新的收藏」 |
| P2-2 | H 的第一页为空但带游标时，H 已预留高排名而库里没有对应行，下一次探测页按库内最高排名置顶，H 之后存下的旧帖排在新赞上面 | 探测页排名起点改为 `max(库内最高排名, H.orderNext) + 单次扫描上限` | `p2NewLikesAboveAHeadSweepWhoseFirstPageWasEmptyRankAboveWhatItHasReserved`（两种模型：每次 1 页，X 对头部探测返回空页带游标，下一次的 3 条新赞排名高于 H 的预留段和 H 之后存下的一切，最终 API 顺序正确）；测试夹具 `Model.emptyFirstPages` |
| P1 | 按原序重新点赞锚点窗口达到衔接阈值时误判衔接（25 条页 23 条、5 条页整窗） | 按用户拍板保留容错衔接，作为已知边界记录（见上文），补对照测试 | `p1LikingTheWholeAnchorWindowAgain…`、`p1LikingTheJoinThresholdOfTheWindowAgain…` |

反证（在仓库外副本重新编译后逐个单独施加；基线 X 测试全部通过）：

| 改动 | 失败的测试 |
| --- | --- |
| 去掉合并时的 `HEAD_PENDING`（恢复 9267cae 行为） | `p2AHeadSweepMerged…`（报 `CAUGHT_UP`） |
| 每次合并都报 `HEAD_PENDING`（不看探测页是否变化） | `p2AHeadSweepMerged…`（补齐后仍报 `ACTIVE`） |
| 探测页排名起点只看库内最高排名（恢复 9267cae 行为） | `p2NewLikesAboveAHeadSweepWhoseFirstPageWasEmpty…` |
| 25 条窗口允许缺 3 条 | 阈值对照（22 条开始漏）、`p1ARunCarriedOverAPageBoundary…`、`p2NewLikesBeforeEveryPress…` |
| 允许缺口改为 0（R5.1 之前的严格规则） | 阈值对照（23 条不再漏）、`p1ARunCarriedOverAPageBoundary…`、`unlikedPostsInTheJoinWindow…`、H2 第一个测试；整窗对照照样通过 |
| 前端去掉 `HEAD_PENDING` 文案 / H 未闭合时仍显示「新收藏已衔接」 | `c-x-model`「合并后仍有更新的收藏」（两个改动各自失败） |

## X API 能力边界

[官方 Likes endpoint](https://docs.x.com/x-api/users/get-liked-posts) 只有 `pagination_token` / `max_results` 等参数，没有可用于增量检查点的 `since_id` 或精确点赞时间。[官方分页说明](https://docs.x.com/x-api/fundamentals/pagination) 允许保存 opaque token 后续使用，也明确提示 token 可能过期；短页面不等于结束，应以 `next_token` 判断。

实施时未找到该 endpoint 对跨请求快照、并发插入 / 删除、游标寿命或与网页版严格同序的保证。因此这是有持久化进度、可测试衔接的保守方案，不宣称在任意上游变化下绝对全量一致。若上游在保留相同头部的同时重排 / 删除中部、静默跳过记录、限制可访问历史，或新增速度长期超过用户批准的预算，仍不能证明没有遗漏。完整窗口和复核是本地证据，不能替代上游契约。页面使用"按 API 观察已衔接"，并独立显示待扫描 / 待验证区间。

## 页面事务与失败

B 的每页由 Spring 代理上的 `saveRecentPage` 在同一个事务中保存条目、媒体、顺序、Unsupported 恢复和 B 检查点（B 在这一页到达自然末尾时也包括 History `COMPLETE`）；任一失败整页回滚，之前成功的页面保留。跨页不做长事务，也没有文件操作。

H 的每页由 `saveHeadPage` 提交，同一事务里依次：

1. 自然末尾探测或重建时先删除旧 H 及其 `sync_id=3` 摘要（这一页失败时一起回滚，旧 H 保留）；
2. 按 H 排名段保存条目；
3. 写 H 检查点，或在接上时删除 H 并改写 B；
4. 需要时标记 History `COMPLETE`。

H 开着时的探测页、头部未变的探测页都不移动任何检查点，用已有的 `saveOrderedPage` 在自己的事务里按最高排名保存（起点为库内最高排名 + 单次扫描上限），重读幂等；H 之后那一页失败只回滚那一页。`20ead3d` 的 `saveAboveHead` 已删除。

History 保留原来的页面事务：页面提交后推进游标；游标持久化失败时已提交页面保留，旧游标不变，下一次显式点击时重读。Post ID 唯一键保证幂等。

HTTP 200 携带 `errors[]`，或声明的 `result_count` 与实际不符时：保存可完整规范化的记录，标记 `API_PARTIAL`，不推进该页的 Recent / History 检查点，也不宣称自然结束。缺作者 / 必需字段等规范化错误使整页不保存，但仍尽可能统计已收到条数。上游返回超过请求大小的页面不保存。

重复、缺失或被上游 400 拒绝的分页游标标记 Invalid（400 本身不能证明一定是过期）。429 / 5xx / 网络 / 保存失败保留旧检查点，下一次点击重试，不自动无限重试。B 失败时本次不继续 History，以明确报告部分完成。

R5.1 的头部情形：

- 探测失败（429、5xx、网络）：H、B、History 都不推进，也不保存任何条目。
- H 的游标被拒（400、重复、循环）或检查点损坏：丢弃 H，报告 `HEAD_REBUILD`，下次点击从头部重建，不需要手动重置。锚点仍是可信的 B 覆盖起点，费用受单次预算限制。
- 中途崩溃：H 行与已保存页面保留，下次先探测，头部未变就续 H。

**手动恢复**：Inbox 初始的只读 GET 返回 `syncProgress`，重开页面即可看到 Invalid 的重置按钮，不必先调用付费 Sync。重置 Recent 保留可信的旧窗口，从头重新衔接；重置失效的 History 会清除旧 History 进度，并安排一次无锚点的 Recent 保守遍历至末尾，因为旧 Recent 的"已追上"状态无法证明历史没有缺失。两种重置都保留全部帖子 / 媒体 / 归档，不自动调用 X API；之后再点击 Sync 才会扫描。顺序空间异常或损坏的 Recent 检查点也需要显式重置。C 图库 X 收藏页与旧 Inbox 都有入口，确认时说明重新读取同样计费；两者都失效时 History 的重置已包含 Recent，C 页面只给这一个操作。

## 进度属于哪个账号（V8）

游标、衔接窗口和完成标记都只描述某一个账号的 Likes，所以进度记录所属的 X 用户 ID（`x_like_sync_account`，单行）。判断只看用户 ID，不看 Client ID：同一账号换一个开发者应用重新授权，进度照常继续。检查复用 Sync 本来就有的 `/users/me`，登录本身不增加读取。

| 情况 | Sync 的行为 | 出口 |
| --- | --- | --- |
| 没有任何进度 | 绑定当前账号，正常扫描 | 不需要 |
| 进度属于当前账号 | 正常继续；重新授权不影响 | 不需要 |
| 进度属于另一个账号 | 只读 `/users/me` 后停止，报告 `ACCOUNT_MISMATCH`，进度不变 | 重新连接原账号；或确认后 `restart` |
| 有进度但没有归属（V8 之前留下的） | 同上，绝不默认属于当前账号 | 用户看到 `@用户名` 后确认 `adopt` 沿用；或确认后 `restart` |

- `observed_x_user_id` / `observed_x_username` 记下被拒绝的账号，Inbox 的 `syncProgress.accountStatus`、`currentAccount` 因此不用再问 X 就能显示。凭据一变就清除，因为这个观察只对旧凭据成立。
- `adopt` 只接受没有归属的进度，已记录的所有者不能这样改写。选错时旧游标会被错误账号使用，所以确认文字写明了账号和 ID。
- `restart` 只有在 Sync 实际发现账号不符后才可用，在一个事务里绑定被拒绝的账号并删除同步进度与游标摘要；不动 Inbox、作品和媒体，也不请求 X。之后由用户点 Sync，从头按“首次没有可信 Recent 边界”的方式重新建立，换回原账号同样要重新扫描。
- **确认绑定用户看到的内容**：`syncProgress.accountConfirmation` 由 owner、observed 和 `updated_at` 组成，页面画出按钮时取定，随请求发回（`{"confirmation":"…"}`）。这一行有任何变化都会得到新值，所以另一个窗口重新连接或同步之后，旧页面的确认返回 409 `CONFIRMATION_EXPIRED`，不执行，页面读回最新状态后重新询问。比较分两层：先在所有同步共用的锁内比较，所以正在进行的同步会先结束；写入时再用条件 UPDATE 比较一次，因为重新连接时清除观察记录的操作不经过这把锁。
- 这不是多账号管理：同一时间只保存一份进度，Inbox 不按账号区分。
- `/sync/continuation` 同样检查账号，所以 History 的 COMPLETE 不再是免费的短路返回，要先读一次 `/users/me`；`/sync/recent` 不读写保存的进度，不需要检查。
- 同步进行中更换登录时，后续页面的路径仍是开始时的用户 ID，进度不会混到新账号上；下一次 Sync 才按新账号判断。

## 顺序与去重

V7 增加 `x_like_item.likes_order BIGINT NOT NULL DEFAULT 0` 并替换 Pending 索引，同时给既有状态 / token 表添加 Recent 检查点和作用域字段。Inbox 排序为 `likes_order DESC, discovered_at DESC, id DESC`：近期观察使用递减的正排名，按 API 数组及分页次序放在最前；历史补齐使用递减的负排名；旧记录保持 0，继续使用原来的发现时间 / ID 稳定回退。相同 `discovered_at` 不再颠倒有排名的记录。

Recent 把递减排名的分配位置随检查点持久化，跨点击 / 重启继续；新的头部探测分配更高排名，旧尾部不得覆盖更早页面或更新头部的位置。重试的部分页面允许校正自己的排名。排序不改变首次发现时间、状态、媒体或归档关联；History 不下移已被 Recent 观察到的帖子。未知的旧数据不会伪造点赞时间或历史精确顺序。

排名只表示本地观察到的 API 顺序，不用帖子发布时间或 Post ID 推断点赞顺序；`discovered_at` 也不是点赞时间。跨批次与网页版的一致性仍需真实验收。Gallery 继续按归档时间组织作品，作品内部 Asset 顺序沿用原有 `sort_order`。

唯一 Post ID 只产生一个 Inbox 记录。`IMPORTED`、`SKIPPED`、`DISMISSED` 均不会在同步中转为 `PENDING`，只有 `UNSUPPORTED` 可以在满足恢复条件时自动转为 `PENDING`。桌面可从「最近跳过」把 `SKIPPED` 移入 `DISMISSED`。该状态保留 Post ID、媒体和原入库行，继续参与同步去重。同图不同 Post 允许进入 Pending，Sync 时不下载文件去重。Archive 才使用 SHA-256 拒绝重复内容，保留原来的整帖多图事务、文件补偿、批次部分成功和 Duplicate 反馈；该修复没有修改 Gallery、下载器、存储或归档的生产逻辑。

## V7 迁移与备份

- V7（`V7__add_x_like_api_order.sql`）只调整字段、索引和 `x_like_sync_seen_token` 主键，不回填或删除数据；已于 2026-10-15 在真实 MySQL 成功应用。
- 同日导出的 SQL 备份已在隔离 MySQL 容器中实际恢复验证。**导出时数据库已经是 V7，该备份保存的是 V7 状态，不能当作迁移前的 V6 恢复点。**
- MySQL ALTER / 建索引可能持有元数据锁，DDL 不能靠普通数据库事务回滚。需要回退时先停用新 Sync，明确目标 schema 并制定独立的回退方案；不修改已应用的 V1–V7，也不声称现有 V7 备份能直接恢复 V6。
- 迁移的自动化证据来自默认禁用的 `XLikeSyncMigrationMySqlTest`：只接受 `X_SYNC_MYSQL_TEST_URL=jdbc:mysql://127.0.0.1:3306/illustration_archive_x_sync_test_<数字>`（或 localhost），测试账号 / 密码由进程环境 `X_SYNC_MYSQL_TEST_USERNAME` / `X_SYNC_MYSQL_TEST_PASSWORD` 提供。
- 该测试创建不存在的专用 schema，构造 V6 数据后验证 V7 的数据保留、索引、重复 migrate、排序、归档去重，以及真实 Spring 事务下检查点写入失败时的整页回滚；结束时只删除自己创建的 schema，不复制真实用户帖子。

## 验证记录

自动化测试使用真实 API 解析器与 Mock HttpClient，不发送真实 X 请求。稳定输入用**期望的完整 Post ID 集合**断言，而不是只比数量；覆盖连续新增、80 / 150 / 170 条多轮追赶、History ACTIVE / COMPLETE、跨重启续传、缺失边界回退、500 / 429 重试、400 / 循环后的手动恢复，以及 API 顺序与帖子日期不一致。JS Mock 测试覆盖初始 GET 显示重置入口、两种进度独立显示和同步结果展示。逐项清单见归档。

R5.1 新增的自动化证据：

- `XLikeHeadFirstSyncTest`：
  - B 为 `ACTIVE` 时新增 10 条：1 个请求，排最前，B 与 History 不变；
  - backfill 跳过探测，只从 B 游标读，History `WAIT_BACKLOG`；
  - H 开着时三次超预算新增都不替换 H，最后完整补齐且顺序正确；
  - 窗口内 1–2 条取消点赞，从 `CAUGHT_UP` 和 `VERIFY` 都走窗口衔接（缺口上限内）；
  - 9727789 C 级复核的回归（见上文表格）；
  - 探测 429 / 500 不改任何状态；
  - 账号不符时两个按钮都不读；
  - 并发第二次点击 `XSyncInProgressException`，且一个 HTTP 请求都不发；
  - 读取上限 25 / 50 / 100 / 200 下两个按钮各读 1 / 2 / 4 / 8 页，上限 25 时报告需要 50。
- `XLikeCatchupTest`：
  - 80 / 150 条：窗口有无排名都在第 4 次合并；
  - 重启续传；
  - H 游标 400 自动重建、B 游标失效需显式重置；
  - 前缀匹配；
  - 单页头部额度仍能推进。
- `XLikeHeadFirstSyncTest` 第二轮（0aeb35b）、第三轮（20ead3d）与第四轮（9267cae）复核的回归，见上文表格。
- `XLikeHeadSweepH2Test`：真实 H2 schema 与真实 Spring 事务代理下，id=3 行与 `sync_id=3` 摘要和 B 互不影响；H 检查点写入失败、合并写入失败时，整页条目与排名回滚；带缺口的跨页位置（`matched_count=2021`）往返不变且校验有效；经 `XLikeSyncService.sync` 入口，H 开着时探测页单独提交、H 那一页失败只回滚那一页，末尾合并失败时 H 保留（详见第三轮复核一节）。
- `XImportControllerTest`：`mode` 透传，未知值 400，进行中 409 `SYNC_IN_PROGRESS`。
- 前端：`c-x-model` / `c-x-page` / `x-import` 覆盖两个按钮的文案、显示条件、`mode` 参数与 409 提示。

两组全量结果运行条件不同，分别记录，不互相替代：

| 来源 | 运行条件 | Java | JavaScript |
| --- | --- | --- | --- |
| 实现阶段（2026-10-14 至 10-15，Codex） | JBR 21，`X_API_ENABLED=false`，另行提供 `X_SYNC_MYSQL_TEST_*`，启用并通过了迁移 MySQL 测试 | 385 tests，382 passed，0 failures / errors，3 skipped（旧 Gallery MySQL、animated persistence MySQL、LocalStack 未启用） | 133/133 |
| 接手健康检查（2026-10-26，Claude Code） | 从 HEAD `4645b22` 导出的干净副本，JDK 17.0.19，`mvnw verify`，未设置任何 opt-in 环境变量 | 385 tests，0 failures / errors，4 skipped（3 个 MySQL opt-in，含本迁移测试，以及 LocalStack） | 133/133 |
| R5.1 实现（2026-12-05，Claude Code + Windows 复跑） | Windows + MS OpenJDK 21，`.\mvnw.cmd test` 与 `node --test src/test/js/*.test.js`，未设置 opt-in 环境变量 | 734 tests，0 failures，0 errors，22 skipped（仅 MySQL / LocalStack opt-in） | 571/571 |
| 9727789 C 级复核修复（2026-12-05，Claude Code + Windows 复跑） | Windows + MS OpenJDK 21，`.\mvnw.cmd test` 与 `node --test src/test/js/*.test.js`，未设置 opt-in 环境变量 | 742 tests，0 failures，0 errors，22 skipped（仅 MySQL / LocalStack opt-in） | 573/573 |
| 0aeb35b 第二轮复核修复（2026-12-05，Claude Code + Windows 复跑） | Windows + MS OpenJDK 21，`.\mvnw.cmd test` 与 `node --test src/test/js/*.test.js`，未设置 opt-in 环境变量 | 748 tests，0 failures，0 errors，22 skipped（仅 MySQL / LocalStack opt-in） | 574/574 |
| 20ead3d 第三轮复核修复（2026-12-05，Claude Code + Windows 复跑） | Windows + MS OpenJDK 21，`.\mvnw.cmd test` 与 `node --test src/test/js/*.test.js`，未设置 opt-in 环境变量 | 750 tests，0 failures，0 errors，22 skipped（仅 MySQL / LocalStack opt-in） | 574/574 |
| 9267cae 第四轮复核修复（2026-12-05，Claude Code + Windows 复跑） | Windows + MS OpenJDK 21，`.\mvnw.cmd test` 与 `node --test src/test/js/*.test.js`，未设置 opt-in 环境变量 | 754 tests，0 failures，0 errors，22 skipped（仅 MySQL / LocalStack opt-in） | 575/575 |

以上都属于自动化证据，不能替代真实 X API 验收。复现命令见 README 的[测试与构建](../README.md#测试与构建)。

## 首次受控真实验收（2026-10-15，用户确认）

以下真实环境结果由用户验收确认，之后的文档整理没有连接数据库、调用真实 X API，也没有重新执行迁移 / 备份 / 恢复。

- Flyway V7 在真实 MySQL 成功迁移；SQL 备份成功导出，并在隔离 MySQL 容器中完成实际恢复验证（V7 状态，见上节）。
- 原有 **351 Pending、14 Imported、4 Skipped、21 Unsupported** 均保留，Gallery 原有 **31 件作品**正常显示。
- 首次受控真实 X Sync 成功：最新发现 **35 条**，历史新发现 **0 条**；Inbox Pending **351 → 384**。此前遗漏的目标 X Post 已真实入库，状态为 **PENDING**。新发现总数与 Pending 增量分别记录，不混为同一指标。
- 当时 **Recent 追赶与 History 补齐均未完成**：这次成功证明目标帖可以找回、首轮同步入库正常，不能证明整个 X Likes 已完整同步。
- 以上数量是验收当时的状态，不代表当前队列。

同步后修复了通知重叠：完整结果与近期 / 历史状态显示在按钮下方的页面结果区，底部只保留单条简短 Toast，6 秒后消失。Codex 使用独立 Mock 服务检查了 1280×720 桌面与 390×844 手机宽度下的换行、滚动和按钮可达性；该 UI 检查不调用真实 X API，不等同于生产页面上追加的真实 Sync 验收。

80 / 150 条新增的跨轮补齐、并发新增模型、重启续传、游标失效 / 错误恢复及完整 ID 集合证明仍属于 Mock / 隔离测试覆盖，不能全部表述为已完成真实 API 验证。尚未完成的 Recent / History 范围和 API 顺序限制仍然存在；后续真实调用须控制费用与扫描预算，不会自动继续同步。
