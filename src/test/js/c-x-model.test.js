const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

/* X 收藏的文字与逐件归档流程：不依赖页面。 */
const source = readFileSync(path.resolve(__dirname, "../../main/resources/static/c/c-x-model.js"), "utf8");

function model() {
    const context = { window: {} };
    vm.createContext(context);
    vm.runInContext(source, context);
    return context.window.XInboxModel;
}

const phase = (overrides = {}) => ({ newCount: 0, existingCount: 0, newUnsupportedCount: 0, existingUnsupportedCount: 0, scannedCount: 0, pagesSaved: 0, pagesRequested: 0, stopReason: "NATURAL_END", upstreamStatus: null, ...overrides });
const report = (recent, history = phase(), extra = {}) => ({ recent, history, partial: false, recentStatus: "CAUGHT_UP", historyStatus: "COMPLETE", ...extra });

test("a sync groups previously seen unsupported posts under existing and new unsupported under new", () => {
    const summary = model().syncSummary(report(phase({ newCount: 12, existingCount: 5, newUnsupportedCount: 2, existingUnsupportedCount: 1, scannedCount: 17 })));
    assert.equal(summary.headline, "新发现 12 件收藏");
    assert.equal(summary.detail, "5 条已见过（其中 1 条仍无可归档图片），新发现中有 2 条无可归档图片，读取 17 条。");
    assert.equal(summary.problem, null);
});

test("Recent resume, verification and History advancement are reported separately", () => {
    const M = model();
    const active = M.syncSummary(report(phase({ pagesSaved: 3 }), phase({ pagesSaved: 1 }),
        { recentStatus: "ACTIVE", historyStatus: "MORE" }));
    assert.match(active.detail, /已继续扫描近期收藏/);
    assert.match(active.detail, /已继续读取更早的收藏/);
    const verify = M.syncSummary(report(phase({ pagesSaved: 1 }), phase({ stopReason: "SCAN_BUDGET" }),
        { recentStatus: "VERIFY", historyStatus: "MORE" }));
    assert.match(verify.detail, /待复核最新一页/);
    assert.match(verify.detail, /预算不足以读取一页更早的收藏/);
    assert.doesNotMatch(verify.detail, /再同步一次/);
});

test("a blocked preflight says no posts were read and shows the unblocked setting", () => {
    const summary = model().syncSummary(report(phase({ stopReason: "SCAN_BUDGET" }), phase({ stopReason: "SCAN_BUDGET" }),
        { recentStatus: "ACTIVE", historyStatus: "MORE", readLimitNeeded: 50 }), [25, 50, 100]);
    assert.equal(summary.headline, "读取上限不足，这次没有读取收藏");
    assert.match(summary.detail, /本次未推进近期扫描/);
    assert.match(summary.detail, /设置里选 50 条/);
});

test("upstream failures become an action the user can take", () => {
    const M = model();
    const failed = (status) => M.syncSummary(report(phase({ stopReason: "API_FAILURE", upstreamStatus: status }), phase({ stopReason: "SKIPPED_AFTER_FAILURE" }), { partial: true })).problem;
    assert.match(failed(401), /重新连接/);
    assert.match(failed(402), /额度不足/);
    assert.match(failed(403), /权限/);
    assert.match(failed(429), /过一会儿/);
    assert.match(failed(503), /暂时不可用/);
    assert.match(failed(null), /检查网络连接.*进度已保存/);
});

test("an invalid cursor is named instead of being reported as a network problem", () => {
    const summary = model().syncSummary(report(phase({ stopReason: "INVALID_TOKEN" }), phase(), { partial: true }));
    assert.match(summary.problem, /进度已失效/);
});

test("a checkpoint that needs resetting is not reported as something another try would fix", () => {
    const summary = model().syncSummary(report(phase({ stopReason: "INVALID_CHECKPOINT" }), phase(), { partial: true }));
    assert.match(summary.problem, /进度已失效/);
});

test("an account the progress does not belong to reads nothing, and the result says so", () => {
    const summary = model().syncSummary(report(phase({ stopReason: "ACCOUNT_MISMATCH" }), phase({ stopReason: "SKIPPED_AFTER_FAILURE" }), { partial: true }));
    assert.equal(summary.headline, "这次没有读取收藏");
    assert.match(summary.problem, /不能继续这份同步进度/);
});

test("the recovery offered follows what actually failed", () => {
    const M = model();
    const progress = (recentStatus, historyStatus) => ({ recentStatus, historyStatus, unscannedIntervals: true, accountStatus: "OK" });
    assert.equal(M.recovery(null), null);
    assert.equal(M.recovery(progress("ACTIVE", "MORE")), null);
    assert.equal(M.recovery(progress("CAUGHT_UP", "COMPLETE")), null);
    assert.equal(M.recovery(progress("UNKNOWN", "UNKNOWN")), null);
    const only = (found) => { assert.equal(found.actions.length, 1); return found.actions[0].url; };
    assert.equal(only(M.recovery(progress("INVALID", "COMPLETE"))), "/api/x-import/sync/recent/reset");
    assert.equal(only(M.recovery(progress("ACTIVE", "INVALID"))), "/api/x-import/sync/continuation/reset");
    assert.equal(only(M.recovery(progress("INVALID", "INVALID"))), "/api/x-import/sync/continuation/reset", "this reset restarts Recent as well");
});

test("every reset says the collection is kept and that scanning again is billed", () => {
    const M = model();
    for (const found of [M.recovery({ historyStatus: "INVALID" }, 40), M.recovery({ recentStatus: "INVALID" }, 40)]) {
        assert.match(found.detail, /已保存的收藏和作品都会保留/);
        assert.match(found.detail, /同样计费/);
        assert.match(found.actions[0].confirmText, /同样计费/);
        assert.match(found.actions[0].confirmText, /最多读 40 条/);
    }
});

test("another signed-in account gets one way forward, named, and the account question comes first", () => {
    const found = model().recovery({ accountStatus: "CHANGED", currentAccount: "@other", recentStatus: "INVALID", historyStatus: "INVALID" });
    assert.match(found.title, /@other/);
    assert.match(found.detail, /没有读取收藏/);
    assert.match(found.detail, /重新连接原来的账号/, "signing in to the wrong account is not a reason to drop anything");
    assert.deepEqual([...found.actions.map((action) => action.url)], ["/api/x-import/sync/account/restart"]);
    assert.match(found.actions[0].confirmText, /Inbox、作品和媒体都会保留/);
    assert.match(found.actions[0].confirmText, /同样计费/);
});

test("progress with no owner asks about the named account and offers both answers", () => {
    const found = model().recovery({ accountStatus: "UNATTRIBUTED", currentAccount: "@me" });
    assert.match(found.title, /@me/);
    assert.deepEqual([...found.actions.map((action) => action.url)],
        ["/api/x-import/sync/account/adopt", "/api/x-import/sync/account/restart"]);
    assert.match(found.actions[0].label, /@me/);
    assert.match(found.actions[0].doneDetail, /没有读取 X/);
});

test("each account answer carries what the user was shown, and the question names the exact account", () => {
    const shown = { accountStatus: "UNATTRIBUTED", currentAccount: "@me", currentAccountId: "42", accountConfirmation: "null/42/t1" };
    for (const action of model().recovery(shown).actions) {
        assert.equal(action.body.confirmation, "null/42/t1");
        assert.match(action.confirmText, /@me（ID 42）/);
    }
    const nameless = model().recovery({ ...shown, currentAccount: "ID 42" }).actions[0];
    assert.match(nameless.confirmText, /ID 42 会接着/, "an id alone is not repeated");
    assert.equal(model().recovery({ recentStatus: "INVALID" }).actions[0].body, undefined, "resets have no account to bind");
});

test("an expired confirmation says nothing was done, whatever the page reads next", async () => {
    const M = model();
    const adopt = M.recovery({ accountStatus: "UNATTRIBUTED", currentAccount: "@me", accountConfirmation: "old" }).actions[0];
    const expired = () => ({ expired: true });
    const samePage = await M.runRecovery(adopt, async () => expired(), async () => ({ accountStatus: "UNATTRIBUTED", currentAccount: "@other", accountConfirmation: "new" }));
    const settled = await M.runRecovery(adopt, async () => expired(), async () => ({ accountStatus: "OK" }));
    for (const outcome of [samePage, settled]) {
        assert.equal(outcome.head, "账号状态已经变化");
        assert.equal(outcome.problem, true);
        assert.match(outcome.detail, /没有执行/);
    }
    assert.notEqual(settled.head, adopt.doneHead, "another window settling it is not this answer succeeding");
});

test("a lost receipt on an account answer is not reported as that answer succeeding", async () => {
    const M = model();
    const adopt = M.recovery({ accountStatus: "UNATTRIBUTED", currentAccount: "@me", accountConfirmation: "old" }).actions[0];
    const lost = await M.runRecovery(adopt, async () => { throw new Error("connection reset"); }, async () => ({ accountStatus: "OK" }));
    assert.equal(lost.head, "无法确认操作结果");
    assert.equal(lost.problem, true);
});

test("an account that is fine adds nothing to the page", () => {
    assert.equal(model().recovery({ accountStatus: "OK", currentAccount: null, recentStatus: "ACTIVE", historyStatus: "MORE" }), null);
});

test("each answer reports its own outcome, and a leftover other problem does not count against it", async () => {
    const M = model();
    const adopt = M.recovery({ accountStatus: "UNATTRIBUTED", currentAccount: "@me" }).actions[0];
    const outcome = await M.runRecovery(adopt, async () => null, async () => ({ accountStatus: "OK", recentStatus: "INVALID", historyStatus: "MORE" }));
    assert.equal(outcome.problem, false);
    assert.equal(outcome.head, "已确认账号");
});

test("a reset is judged by the progress the server reports afterwards", async () => {
    const M = model();
    const invalid = { recentStatus: "INVALID", historyStatus: "MORE" };
    const fixed = { recentStatus: "ACTIVE", historyStatus: "MORE" };
    const action = M.recovery(invalid).actions[0];

    assert.equal((await M.runRecovery(action, async () => null, async () => fixed)).head, "同步进度已重置");
    const lostReceipt = await M.runRecovery(action, async () => { throw new Error("connection reset"); }, async () => fixed);
    assert.equal(lostReceipt.problem, false, "the reset happened; only its receipt was lost");
    const otherWindow = await M.runRecovery(action, async () => "Recent progress is not invalid.", async () => fixed);
    assert.equal(otherWindow.problem, false, "already done is not a failure");

    const failed = await M.runRecovery(action, async () => "HTTP 500", async () => invalid);
    assert.equal(failed.problem, true);
    assert.match(failed.detail, /HTTP 500/);
    assert.match(failed.detail, /已保存的收藏不受影响/);

    const unknown = await M.runRecovery(action, async () => { throw new Error("offline"); }, async () => null);
    assert.equal(unknown.head, "无法确认操作结果");
});

test("archiving goes one post at a time and keeps going past a post that fails", async () => {
    const M = model();
    const sent = [];
    const progress = [];
    const replies = {
        1: { status: "SUCCESS" },
        2: { status: "DUPLICATE" },
        3: { status: "FAILED", reason: "X photo CDN request failed with HTTP 404." },
        4: { status: "SUCCESS" }
    };
    const outcome = await M.archiveAll([1, 2, 3, 4], async (id) => { sent.push(id); return { items: [replies[id]] }; }, (done, total) => progress.push(`${done}/${total}`));
    assert.deepEqual(sent, [1, 2, 3, 4]);
    assert.deepEqual(progress, ["0/4", "1/4", "2/4", "3/4"]);
    assert.deepEqual([...outcome.archived], [1, 4]);
    assert.equal(outcome.problems.get(2), "图库里已有这张图，可以跳过");
    assert.equal(outcome.problems.get(3), "X 的图片服务器找不到这张图，可以到 X 上确认");
    assert.equal(M.archiveSummary(outcome), "已归档 2 件，2 件没有归档");
});

test("a CDN refusal never claims the work was deleted", async () => {
    const M = model();
    const notFound = M.archiveProblem({ status: "FAILED", reason: "X photo CDN request failed with HTTP 404." });
    const refused = M.archiveProblem({ status: "FAILED", reason: "X photo CDN request failed with HTTP 403." });
    assert.doesNotMatch(notFound + refused, /删除/);
    assert.match(refused, /拒绝访问/);
});

test("photo sizes use X's documented form, and any other address stays as it is", () => {
    const M = model();
    assert.equal(M.photoVariant("https://pbs.twimg.com/media/AbC_d-1.jpg", "small"), "https://pbs.twimg.com/media/AbC_d-1?format=jpg&name=small");
    assert.equal(M.photoVariant("https://pbs.twimg.com/media/AbC.JPEG", "large"), "https://pbs.twimg.com/media/AbC?format=jpg&name=large");
    assert.equal(M.photoVariant("https://pbs.twimg.com/media/AbC.png", "small"), "https://pbs.twimg.com/media/AbC?format=png&name=small");
    for (const other of ["/api/assets/7/content", "https://pbs.twimg.com/media/AbC?format=jpg&name=small", "https://example.com/media/AbC.jpg"]) {
        assert.equal(M.photoVariant(other, "small"), other);
    }
});

test("both inbox pages hide the local Referer, which X's CDN answers with 351 Forbidden", () => {
    for (const page of ["c/x.html", "x-import.html"]) {
        const html = readFileSync(path.resolve(__dirname, "../../main/resources/static", page), "utf8");
        assert.match(html, /<meta name="referrer" content="no-referrer">/, page);
    }
});

test("a lost connection stops the run: that post is unknown, and the rest are never sent", async () => {
    const M = model();
    const sent = [];
    const outcome = await M.archiveAll([1, 2, 3], async (id) => {
        sent.push(id);
        if (id === 2) throw new Error("connection reset");
        return { items: [{ status: "SUCCESS" }] };
    });
    assert.deepEqual(sent, [1, 2]);
    assert.equal(outcome.unconfirmed, 2);
    assert.deepEqual([...outcome.notSent], [3]);
    assert.match(M.archiveSummary(outcome), /无法确认.*1 件未发送/);
});

test("every authorization failure code has its own explanation", () => {
    const M = model();
    for (const code of ["CALLBACK_PORT_BUSY", "TIMED_OUT", "DENIED", "REJECTED", "EXCHANGE_FAILED", "NETWORK", "SAVE_FAILED"]) {
        assert.notEqual(M.connectionProblem(code), M.connectionProblem("UNKNOWN"), code);
    }
});

const connection = (state, savedLogin, rest = {}) => ({ status: { state, savedLogin }, clientId: "", verifiedAt: null, verifiedAccount: null, ...rest });
const values = (steps) => steps.map((step) => step.value);

test("saved, connected and verified are three separate lines that never stand in for each other", () => {
    const M = model();
    const [app, login, check] = values(M.connectionSteps(connection("DISCONNECTED", "NONE", { clientId: "client-id-123" })));
    assert.match(app, /已保存/);
    assert.equal(login, "未连接");
    assert.doesNotMatch(check, /已验证/);

    const authorized = values(M.connectionSteps(connection("CONNECTED", "USABLE", { clientId: "client-id-123" })));
    assert.equal(authorized[1], "已连接");
    assert.match(authorized[2], /^尚未验证/);
    assert.doesNotMatch(authorized.join(), /@/, "no account until X has been read");
});

test("only a finished sync gives an account, and it is shown as X returned it", () => {
    const M = model();
    const verified = connection("CONNECTED", "USABLE", { verifiedAt: "2026-11-02T06:03:00Z", verifiedAccount: "someone" });
    assert.match(M.connectionSteps(verified)[2].value, /^已验证：@someone，\d{4}-11-0\d \d\d:\d\d 同步成功$/);
    const nameless = connection("CONNECTED", "USABLE", { verifiedAt: "2026-11-02T06:03:00Z" });
    assert.match(M.connectionSteps(nameless)[2].value, /^已验证：\d{4}/);
    assert.doesNotMatch(M.connectionSteps(connection("DISCONNECTED", "NONE", { verifiedAccount: "someone" })).map((s) => s.value).join(), /someone/);
});

test("each authorization state reads as itself", () => {
    const M = model();
    const login = (state, saved) => M.connectionSteps(connection(state, saved))[1];
    assert.equal(login("WAITING", "NONE").value, "正在等待浏览器授权");
    assert.equal(login("WAITING", "USABLE").value, "已连接，正在重新授权");
    assert.equal(login("FAILED", "NONE").value, "这次授权没有完成");
    assert.equal(login("FAILED", "NONE").tone, "bad");
    assert.equal(login("FAILED", "USABLE").value, "已连接，这次重新授权没有完成");
    assert.equal(login("DISCONNECTED", "UNUSABLE").tone, "bad");
    assert.doesNotMatch(login("DISCONNECTED", "UNUSABLE").value, /已连接/);
});

test("a saved Gemini key is not a working one until an analysis says so", () => {
    const M = model();
    assert.equal(values(M.aiSteps({ saved: false, verifiedAt: null }))[0], "未保存");
    const saved = values(M.aiSteps({ saved: true, verifiedAt: null }));
    assert.equal(saved[0], "已保存在本机");
    assert.match(saved[1], /^尚未验证/);
    assert.match(values(M.aiSteps({ saved: true, verifiedAt: "2026-11-02T06:03:00Z" }))[1], /^已验证：\d{4}.* 分析成功$/);
});

test("X 收藏 needs no card when a login is usable, and otherwise says what to do next", () => {
    const M = model();
    assert.equal(M.connectionCard(connection("WAITING", "USABLE")), null);
    assert.equal(M.connectionCard(connection("FAILED", "USABLE")), null);
    assert.equal(M.connectionCard(connection("DISCONNECTED", "NONE")).action, "去设置");
    assert.equal(M.connectionCard(connection("DISCONNECTED", "NONE", { clientId: "client-id-123" })).action, "去授权");
    assert.match(M.connectionCard(connection("WAITING", "NONE")).title, /等待/);
    assert.match(M.connectionCard({ status: { state: "FAILED", savedLogin: "NONE", failure: "TIMED_OUT" } }).text, /超时/);
    assert.match(M.connectionCard(connection("DISCONNECTED", "UNUSABLE")).title, /不能使用/);
    assert.match(M.connectionCard(null).title, /读不到/);
});

test("the read limit counts posts and expanded authors and media can also be billed", () => {
    const M = model();
    assert.equal(M.syncReadLimit(50), "每次同步最多读 50 条");
    assert.equal(M.readLimitLabel(200), "200 条");
    assert.match(M.syncBillingNotice, /展开的作者和图片信息一并计费/);
    assert.match(M.syncBillingNotice, /开发者控制台为准/);
    assert.doesNotMatch(M.syncBillingNotice, /US\$/);
});

test("archive-and-skip names both counts and says which part can be taken back", () => {
    const M = model();
    const ask = M.archiveRestConfirm(3, 37);
    assert.equal(ask.title, "归档 3 件，跳过本页其余 37 件？");
    assert.match(ask.text, /10 秒内可以撤销/);
    assert.match(ask.text, /最近跳过/);
    assert.equal(ask.ok, "归档并跳过");
});

test("history a limit cannot reach says how much it needs instead of inviting another sync", () => {
    const M = model();
    const summary = M.syncSummary(report(phase({ scannedCount: 25, pagesRequested: 1, stopReason: "CAUGHT_UP" }), phase({ stopReason: "SCAN_BUDGET" }),
        { historyStatus: "MORE", readLimitNeeded: 125 }), [25, 50, 100, 200]);
    assert.equal(summary.problem, null);
    assert.equal(summary.readLimit, true);
    assert.match(summary.detail, /至少需要 125 条/);
    assert.match(summary.detail, /选 200 条/);
    assert.doesNotMatch(summary.detail, /再同步一次会接着往下/);
    assert.doesNotMatch(M.summaryText ? "" : M.syncSummary(report(phase(), phase(), { historyStatus: "MORE", readLimitNeeded: 50 })).detail, /选 /,
        "without the choices it only names the count");
});

test("trash-related sync summaries and duplicate-in-trash archive results surface clear guidance", async () => {
    const M = model();
    const sync = M.syncSummary(report(phase({ existingCount: 2 }), phase(), { trashedExistingCount: 1 }));
    assert.equal(sync.trashedCount, 1);
    assert.match(sync.detail, /回收站/);

    const problem = M.archiveProblem({ status: "DUPLICATE", inTrash: true, illustrationId: 88 });
    assert.match(problem, /回收站/);

    const outcome = await M.archiveAll([10, 11], async (id) => ({
        items: [id === 10
            ? { status: "DUPLICATE", inTrash: true, illustrationId: 88 }
            : { status: "DUPLICATE", inTrash: false, illustrationId: 89 }]
    }));
    assert.equal(outcome.trashedDuplicates.get(10), 88);
    assert.equal(outcome.trashedDuplicates.has(11), false);
    assert.match(outcome.problems.get(10), /回收站/);
    assert.equal(outcome.problems.get(11), "图库里已有这张图，可以跳过");
});

test("the newest button says how many new Likes it joined and whether they are all in", () => {
    const M = model();
    const latest = (head, extra = {}) => M.syncSummary(report(phase({ stopReason: "SKIPPED_BY_MODE" }), phase({ stopReason: "SKIPPED_BY_MODE" }),
        { mode: "LATEST_FIRST", head: phase(head), headStatus: "CAUGHT_UP", hasBackfillPending: false, ...extra }));
    assert.equal(latest({ newCount: 10, scannedCount: 25, pagesRequested: 1, stopReason: "CAUGHT_UP" }).headline, "新收藏 +10，已补齐");
    const open = latest({ newCount: 50, pagesRequested: 2, pagesSaved: 2, stopReason: "RECENT_WINDOW" }, { headStatus: "ACTIVE" });
    assert.equal(open.headline, "新收藏 +50，还没补齐");
    assert.match(open.detail, /再点“同步最新收藏”会接着补齐/);
    assert.equal(latest({ existingCount: 25, pagesRequested: 1, stopReason: "CAUGHT_UP" }).headline, "没有发现新的收藏");
    const older = latest({ newCount: 2, stopReason: "CAUGHT_UP" }, { hasBackfillPending: true, recentStatus: "ACTIVE", historyStatus: "MORE" });
    assert.match(older.detail, /可以点“继续拉取更早收藏”/);
    assert.doesNotMatch(older.detail, /更早的收藏本次尚未读取|近期还有待核对/, "the newest button never pretends it should have read older Likes");
});

test("a server allowing one request per sync says which setting to change instead of asking to press again", () => {
    const M = model();
    const stuck = M.syncSummary(report(phase({ stopReason: "SKIPPED_BY_MODE" }), phase({ stopReason: "SKIPPED_BY_MODE" }),
        { mode: "LATEST_FIRST", head: phase({ pagesRequested: 1, existingCount: 25, scannedCount: 25, stopReason: "PAGE_CONFIG" }),
            headStatus: "ACTIVE", hasBackfillPending: false }));
    assert.equal(stuck.headline, "新收藏还没补齐");
    assert.equal(stuck.problem, null);
    assert.match(stuck.detail, /X_SYNC_MAX_PAGES 调到 2 或以上/);
    assert.doesNotMatch(stuck.detail, /会接着补齐|额度/, "pressing again or a higher read limit would not help");
});

test("a server short of both requests and items per sync names both settings at once", () => {
    // 1 request and 25 items per sync: raising only one of them would still leave the head sweep stuck.
    const both = model().syncSummary(report(phase({ stopReason: "SKIPPED_BY_MODE" }), phase({ stopReason: "SKIPPED_BY_MODE" }),
        { mode: "LATEST_FIRST", head: phase({ pagesRequested: 1, pagesSaved: 1, existingCount: 25, scannedCount: 25, stopReason: "PAGE_CONFIG" }),
            headStatus: "ACTIVE", hasBackfillPending: false, readLimitNeeded: 50 }), [25, 50, 100]);
    assert.equal(both.problem, null);
    assert.equal(both.headline, "新收藏还没补齐");
    assert.match(both.detail, /X_SYNC_MAX_PAGES 调到 2 或以上/);
    assert.match(both.detail, /至少需要 50 条额度/);
});

test("head check failures and a rebuilt head sweep are explained without asking for a reset", () => {
    const M = model();
    const failed = M.syncSummary(report(phase({ stopReason: "SKIPPED_BY_MODE" }), phase({ stopReason: "SKIPPED_BY_MODE" }),
        { mode: "LATEST_FIRST", partial: true, head: phase({ stopReason: "API_FAILURE", upstreamStatus: 429 }) }));
    assert.match(failed.problem, /过一会儿/);
    const rebuilt = M.syncSummary(report(phase({ stopReason: "SKIPPED_BY_MODE" }), phase({ stopReason: "SKIPPED_BY_MODE" }),
        { mode: "LATEST_FIRST", partial: true, head: phase({ pagesSaved: 1, newCount: 25, stopReason: "HEAD_REBUILD" }) }));
    assert.match(rebuilt.problem, /重新衔接/);
    assert.match(rebuilt.problem, /不需要重置/);
});

test("the backfill button reports older Likes and says when there is nothing left", () => {
    const M = model();
    const backfill = (recent, history, extra = {}) => M.syncSummary(report(phase(recent), phase(history),
        { mode: "CONTINUE_BACKFILL", head: phase({ stopReason: "SKIPPED_BY_MODE" }), headStatus: "CAUGHT_UP", ...extra }));
    const moved = backfill({ newCount: 25, pagesRequested: 1, pagesSaved: 1, stopReason: "RECENT_WINDOW" },
        { stopReason: "WAIT_BACKLOG" }, { recentStatus: "ACTIVE", historyStatus: "MORE", hasBackfillPending: true });
    assert.equal(moved.headline, "拉取到 25 件更早的收藏");
    assert.match(moved.detail, /已继续拉取更早的收藏，还没拉完/);
    assert.doesNotMatch(moved.detail, /一页更早的收藏/, "History waiting for the backlog is not a budget problem");
    const done = backfill({ stopReason: "BACKLOG_DONE" }, { stopReason: "HISTORY_COMPLETE" }, { hasBackfillPending: false });
    assert.equal(done.headline, "更早的收藏都已拉取");
    const pending = backfill({ stopReason: "BACKLOG_DONE" }, { stopReason: "HISTORY_COMPLETE" }, { headStatus: "ACTIVE" });
    assert.match(pending.detail, /新收藏还没补齐，点“同步最新收藏”继续/);
});

test("a head sweep merged under newer Likes the head check saw is not reported as caught up", () => {
    // Fourth C-level review (P2-1): the old head sweep merges on this press, but the first page already showed newer
    // Likes above it. The server says HEAD_PENDING and keeps headStatus ACTIVE; the page must say they are still to come.
    const pending = model().syncSummary(report(phase({ stopReason: "SKIPPED_BY_MODE" }), phase({ stopReason: "SKIPPED_BY_MODE" }),
        { mode: "LATEST_FIRST", head: phase({ newCount: 50, pagesRequested: 2, pagesSaved: 2, stopReason: "HEAD_PENDING" }),
            headStatus: "ACTIVE", recentStatus: "VERIFY", historyStatus: "MORE", hasBackfillPending: true }));
    assert.equal(pending.headline, "新收藏 +50，还没补齐");
    assert.equal(pending.problem, null);
    assert.match(pending.detail, /再点“同步最新收藏”把它们补齐/);
    assert.doesNotMatch(pending.detail, /新收藏已衔接/, "nothing above the merged sweep has been joined yet");
    assert.match(pending.detail, /可以点“继续拉取更早收藏”/, "older Likes are still mentioned, but not as the only next step");
});
