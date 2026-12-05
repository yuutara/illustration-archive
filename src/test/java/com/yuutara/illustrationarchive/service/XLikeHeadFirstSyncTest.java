package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.XLikeSyncReport;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository.RecentState;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static com.yuutara.illustrationarchive.service.XLikeCatchupTest.ids;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.when;

/**
 * R5.1 acceptance for the two sync buttons: "同步最新收藏" (LATEST_FIRST) reads the first page and joins whatever is
 * new above the saved progress; "继续拉取更早收藏" (CONTINUE_BACKFILL) moves the backlog sweep and then History.
 * The 80-new/limit-50 case, the restart, the head cursor rebuild and the prefix match are in {@link XLikeCatchupTest}.
 */
class XLikeHeadFirstSyncTest {
	/** The old Posts as an earlier Recent sweep saved them: old-0 ranked highest, all above the backlog's band. */
	private static XLikeCatchupTest.Run ranked(boolean historyComplete) throws Exception {
		var run = new XLikeCatchupTest.Run(false, historyComplete);
		rank(run);
		return run;
	}

	private static void rank(XLikeCatchupTest.Run run) {
		for (int i = 0; i < 300; i++) run.f.order.put(run.oldIds.get(i), 10300L - i);
	}

	/** A backlog sweep that has read old-0..old-{at-1} and has more below; its head window is old-0..old-24. */
	private static RecentState backlogAt(XLikeCatchupTest.Run run, int at) {
		return new RecentState(run.model.token(run.oldIds, at), 25, "ACTIVE", null,
				List.copyOf(run.oldIds.subList(0, 25)), 0, 10000, 0, false);
	}

	private static int requests(XLikeCatchupTest.Run run) { return run.f.likesRequests().size(); }

	@Test
	void tenNewLikesAboveAnUnfinishedBacklogArriveOnTheFirstPressAndLeaveTheBacklogAndHistoryAlone() throws Exception {
		var run = ranked(false);
		run.f.recentState = backlogAt(run, 100);
		var backlogBefore = run.f.recentState;
		var historyBefore = run.f.saved;
		run.add("new", 10);

		int before = requests(run);
		var report = run.sync();
		// The head check shows 15 of the backlog's 25-Post head window, short of the 23 a join needs; the head sweep's
		// next page shows the rest. Two requests, and nothing of the backlog or History.
		assertEquals(2, requests(run) - before);
		assertEquals(10, report.head().newCount());
		assertEquals(0, report.recent().pagesRequested());
		assertEquals("SKIPPED_BY_MODE", report.recent().stopReason());
		assertEquals("CAUGHT_UP", report.head().stopReason());
		assertNull(run.f.headState, "joined on this press: no head sweep is left behind");
		// The backlog keeps its cursor, anchor and rank band; only where its coverage starts moved up.
		assertEquals(backlogBefore.nextToken(), run.f.recentState.nextToken());
		assertEquals("ACTIVE", run.f.recentState.status());
		assertEquals(backlogBefore.orderNext(), run.f.recentState.orderNext());
		assertEquals(ids("new", 10), run.f.recentState.headIds().subList(0, 10));
		assertEquals(historyBefore, run.f.saved, "History is untouched");
		assertTrue(report.hasBackfillPending());
		// Ranked on top, in Likes order.
		for (int i = 0; i < 10; i++) {
			assertTrue(run.f.order.get("new-" + i) > 10300L);
			if (i > 0) assertTrue(run.f.order.get("new-" + (i - 1)) > run.f.order.get("new-" + i));
		}
		run.assertApiOrder();

		// The backfill button never reads the first page: it starts at the backlog's cursor and leaves History waiting.
		int seen = run.model.requestedTokens.size();
		var backfill = run.backfill();
		assertTrue(run.model.requestedTokens.subList(seen, run.model.requestedTokens.size()).stream().allMatch(Objects::nonNull));
		assertEquals(backlogBefore.nextToken(), run.model.requestedTokens.get(seen));
		assertEquals(4, backfill.recent().pagesRequested(), "the whole limit goes to the backlog");
		assertEquals("WAIT_BACKLOG", backfill.history().stopReason());
		assertEquals(historyBefore, run.f.saved);
	}

	@Test
	void overBudgetBurstsAboveAnOpenHeadSweepNeverReplaceItAndStillComplete() throws Exception {
		var run = ranked(true);
		var window = run.f.recentState.anchorIds();
		RecentState opened = null;
		for (String group : List.of("a", "b", "c")) {
			run.add(group, 80);
			int before = requests(run);
			var report = run.sync();
			assertEquals(2, requests(run) - before, "the head check and one head sweep page");
			assertEquals("ACTIVE", report.headStatus());
			if (opened == null) opened = run.f.headState;
			// One head sweep the whole time, anchored where the backlog's coverage starts: a later burst's newest page is
			// kept on top at once, and the sweep goes on over its own range. Its head window never moves up to them.
			assertEquals(opened.orderFloor(), run.f.headState.orderFloor(), group);
			assertEquals(window, run.f.headState.anchorIds());
			assertEquals(ids("a", 25), run.f.headState.headIds());
			assertTrue(run.f.stored.keySet().containsAll(ids(group, 25)), group + ": the newest page at once");
			assertEquals("CAUGHT_UP", run.f.recentState.status(), "the backlog sweep is not touched");
		}
		run.finish(40);
		run.assertExactIds();
		run.assertApiOrder();
		assertNull(run.f.headState);
	}

	@Test
	void unlikedPostsInTheJoinWindowStillJoinWithoutRunningToTheEnd() throws Exception {
		for (boolean withRanks : List.of(true, false)) { // the rule reads the window, never saved ranks
		// From CAUGHT_UP: two Posts of the anchor window were unliked; ten new Likes. Without the two gaps the run
		// would break at old-4 and the sweep would go on to the natural end, 300 Posts down.
		var run = withRanks ? ranked(true) : new XLikeCatchupTest.Run(false, true);
		run.unlike("old-3"); run.unlike("old-10");
		run.add("new", 10);
		int before = requests(run);
		run.sync();
		assertEquals(2, requests(run) - before, "the window's last Posts are on the head sweep's second page");
		assertNull(run.f.headState);
		assertEquals("VERIFY", run.f.recentState.status());
		before = requests(run);
		run.sync();
		assertEquals(1, requests(run) - before);
		assertEquals("CAUGHT_UP", run.f.recentState.status());
		assertEquals("new-0", run.f.recentState.anchorIds().getFirst());
		run.assertExactIds();

		// From VERIFY: the first and third window Posts unliked, 26 new Likes, so the join is on the second page.
		var verify = withRanks ? ranked(true) : new XLikeCatchupTest.Run(false, true);
		var top = List.copyOf(verify.oldIds.subList(0, 25));
		verify.f.recentState = new RecentState(null, 25, "VERIFY", List.copyOf(verify.oldIds.subList(25, 50)), top,
				0, 10000, 0, true);
		verify.unlike("old-0"); verify.unlike("old-2");
		verify.add("new", 26);
		before = requests(verify);
		verify.sync();
		assertEquals(2, requests(verify) - before);
		assertNull(verify.f.headState, "joined and merged");
		assertEquals("VERIFY", verify.f.recentState.status(), "joined after the first page: one more head check");
		assertEquals(ids("new", 25), verify.f.recentState.headIds());
		before = requests(verify);
		verify.sync();
		assertEquals(1, requests(verify) - before);
		assertEquals("CAUGHT_UP", verify.f.recentState.status());
		verify.assertExactIds();
		verify.assertApiOrder();
		}
	}

	@Test
	void aFailedHeadCheckChangesNothing() throws Exception {
		for (int status : List.of(429, 500)) {
			var run = ranked(true);
			run.add("new", 80);
			run.sync();
			var head = run.f.headState;
			var backlog = run.f.recentState;
			var history = run.f.saved;
			var order = new HashMap<>(run.f.order);
			var stored = new HashMap<>(run.f.stored);
			run.model.failFirstPage = status;
			int before = requests(run);
			var report = run.sync();
			assertEquals(1, requests(run) - before);
			assertTrue(report.partial());
			assertEquals("API_FAILURE", report.head().stopReason());
			assertEquals(status, report.head().upstreamStatus());
			assertEquals(head, run.f.headState);
			assertEquals(backlog, run.f.recentState);
			assertEquals(history, run.f.saved);
			assertEquals(order, run.f.order);
			assertEquals(stored, run.f.stored);
			run.finish(40);
			run.assertExactIds();
		}
	}

	@Test
	void anotherAccountReadsNothingWithEitherButton() throws Exception {
		var run = ranked(false); // History has a page to read, so the backfill button would read too.
		run.add("new", 80);
		run.sync();
		var head = run.f.headState;
		var backlog = run.f.recentState;
		var history = run.f.saved;
		when(run.f.state.hasProgress()).thenReturn(true); // Progress with no recorded owner refuses everyone.
		int before = requests(run);
		for (var mode : XLikeSyncMode.values()) {
			var report = run.sync(mode);
			assertEquals("ACCOUNT_MISMATCH", report.recent().stopReason());
			assertTrue(report.partial());
		}
		assertEquals(before, requests(run));
		assertEquals(head, run.f.headState);
		assertEquals(backlog, run.f.recentState);
		assertEquals(history, run.f.saved);
	}

	@Test
	void aSecondPressWhileOneIsRunningIsTurnedAwayBeforeReadingX() throws Exception {
		var run = ranked(true);
		run.add("new", 10);
		var entered = new CountDownLatch(1);
		var release = new CountDownLatch(1);
		var respond = run.f.responder;
		run.f.responder = request -> {
			entered.countDown();
			try {
				assertTrue(release.await(10, TimeUnit.SECONDS));
			} catch (InterruptedException interrupted) {
				throw new IllegalStateException(interrupted);
			}
			return respond.apply(request);
		};
		var pool = Executors.newSingleThreadExecutor();
		try {
			Future<XLikeSyncReport> first = pool.submit(() -> run.f.service.sync(null, XLikeSyncMode.LATEST_FIRST));
			assertTrue(entered.await(10, TimeUnit.SECONDS));
			int before = run.f.requests.size();
			for (var mode : XLikeSyncMode.values()) {
				assertThrows(XSyncInProgressException.class, () -> run.f.service.sync(null, mode));
			}
			assertEquals(before, run.f.requests.size(), "not even the account check");
			release.countDown();
			assertEquals(10, first.get(10, TimeUnit.SECONDS).head().newCount());
		} finally {
			release.countDown();
			pool.shutdownNow();
		}
		run.f.responder = respond;
		assertFalse(run.sync().partial(), "the lock was released");
	}

	@Test
	void readLimitsSetHowManyPagesEachButtonReads() throws Exception {
		int[] limits = { 25, 50, 100, 200 };
		int[] pages = { 1, 2, 4, 8 };
		for (int i = 0; i < limits.length; i++) {
			int reads = limits[i];
			var latest = ranked(true);
			latest.f.service.setReadLimit(() -> reads);
			latest.add("new", 400);
			int before = requests(latest);
			var report = latest.f.service.sync(reads, XLikeSyncMode.LATEST_FIRST);
			assertEquals(pages[i], requests(latest) - before, "LATEST_FIRST at " + reads);
			assertEquals(pages[i], report.head().pagesRequested());
			if (reads == 25) {
				// The head check uses the whole limit, so the head sweep could never move: say what it would take.
				var stuck = latest.f.service.sync(reads, XLikeSyncMode.LATEST_FIRST);
				assertEquals(50, stuck.readLimitNeeded());
				assertEquals("SCAN_BUDGET", stuck.head().stopReason());
			}

			var backfill = new XLikeCatchupTest.Run(false, false);
			rank(backfill);
			backfill.f.recentState = backlogAt(backfill, 300);
			backfill.f.service.setReadLimit(() -> reads);
			before = requests(backfill);
			report = backfill.f.service.sync(reads, XLikeSyncMode.CONTINUE_BACKFILL);
			assertEquals(pages[i], requests(backfill) - before, "CONTINUE_BACKFILL at " + reads);
			assertEquals(pages[i], report.recent().pagesRequested());
			assertEquals(0, report.head().pagesRequested());
		}
	}

	/* ---------------- C-level review of 9727789: one regression per finding ---------------- */

	/** Liked again on X: back on top, while the archive keeps the Post (and its old ranks). */
	private static void relike(XLikeCatchupTest.Run run, String... ids) { run.model.posts.addAll(0, List.of(ids)); }

	@Test
	void p1StaleRanksFromRecentOrADroppedHeadSweepAreNeverTakenAsAJoin() throws Exception {
		for (boolean droppedHead : List.of(false, true)) {
			var run = ranked(true);
			if (!droppedHead) {
				// /sync/recent ranks x-0..2 one after another on top, then they are unliked.
				run.add("x", 3);
				run.f.service.syncRecent(25, 1);
			} else {
				// A head sweep ranks x-0..2 in its band and is then dropped (its cursor rejected), then all are unliked.
				run.add("y", 30); run.add("x", 3);
				run.sync();
				assertNotNull(run.f.headState);
				run.model.failToken = run.f.headState.nextToken(); run.model.failStatus = 400;
				assertEquals("HEAD_REBUILD", run.sync().head().stopReason());
				assertNull(run.f.headState);
				for (int i = 0; i < 30; i++) run.unlike("y-" + i);
			}
			for (int i = 0; i < 3; i++) run.unlike("x-" + i);
			long stale = run.f.order.get("x-0");
			assertEquals(stale - 1, run.f.order.get("x-1"));
			assertEquals(stale - 2, run.f.order.get("x-2"));
			run.sync(); // an unchanged head check ranks the backlog's window above them
			assertEquals("CAUGHT_UP", run.f.recentState.status());
			assertTrue(run.f.order.get("old-0") > stale);

			// 8 new Likes, x-0..2 liked again, 22 newer: the head check shows the 22 and x-0..2, whose saved ranks run
			// one after another. They are not the window, so the head sweep reads on and the 8 are saved.
			run.add("a", 8);
			relike(run, "x-0", "x-1", "x-2");
			run.add("b", 22);
			var first = run.sync();
			assertEquals("ACTIVE", first.headStatus(), "no join on the stale ranks");
			assertTrue(run.f.stored.keySet().containsAll(ids("a", 8)), "the 8 below the liked-again Posts are read");
			assertTrue(run.f.stored.keySet().containsAll(ids("b", 22)));
			run.finish(20);
			run.assertExactIds();
			assertEquals("CAUGHT_UP", run.f.recentState.status());
			assertEquals("b-0", run.f.recentState.anchorIds().getFirst());
		}
	}

	@Test
	void p1AFewWindowPostsLikedAgainAtTheBottomOfThePageAreNotAJoinEither() throws Exception {
		// The same trap with Posts of the window itself: 3 of it in order are well short of the 23 a join needs.
		var run = ranked(true);
		run.add("a", 8);
		relike(run, "old-0", "old-1", "old-2");
		run.add("b", 22);
		run.sync();
		assertTrue(run.f.stored.keySet().containsAll(ids("a", 8)));
		run.finish(20);
		run.assertExactIds();
	}

	@Test
	void p2AHeadCheckThatIsTheNaturalEndClosesAnOpenHeadSweep() throws Exception {
		var run = ranked(true);
		run.f.service.setReadLimit(() -> 25);
		run.add("new", 80);
		run.sync();
		assertEquals("ACTIVE", run.f.headState.status());
		// Only the head sweep's top two Likes are left on X: the head check sees the whole list in one response.
		run.model.posts.retainAll(List.of("new-0", "new-1"));
		for (int press = 0; press < 2; press++) {
			int before = requests(run);
			var report = run.sync();
			assertEquals(1, requests(run) - before);
			assertNull(report.readLimitNeeded(), "nothing left to read, so no higher limit to ask for");
			assertNull(run.f.headState);
			assertEquals("CAUGHT_UP", report.headStatus());
			assertEquals("CAUGHT_UP", run.f.recentState.status());
			assertEquals(List.of("new-0", "new-1"), run.f.recentState.anchorIds());
			assertEquals("COMPLETE", run.f.saved.status());
			assertFalse(report.hasBackfillPending());
		}
	}

	@Test
	void p2AHeadSweepThatReachesTheNaturalEndCompletesHistoryWhateverTheBacklog() throws Exception {
		for (String status : List.of("ACTIVE", "INVALID", "VERIFY", "CAUGHT_UP")) {
			var run = new XLikeCatchupTest.Run(false, false); // History has a cursor (MORE)
			rank(run);
			var window = List.copyOf(run.oldIds.subList(0, 25));
			String cursor = "ACTIVE".equals(status) || "INVALID".equals(status) ? run.model.token(run.oldIds, 100) : null;
			var anchor = "VERIFY".equals(status) ? List.copyOf(run.oldIds.subList(25, 50)) : "CAUGHT_UP".equals(status) ? window : null;
			run.f.recentState = new RecentState(cursor, 25, status, anchor, window, 0, 10000, 0, false);
			// The window was unliked and the list is now 30 new Likes above old-25..39: the head sweep runs to the end.
			run.model.posts.retainAll(run.oldIds.subList(25, 40));
			run.add("new", 30);
			var report = run.sync();
			assertNull(run.f.headState, status);
			assertEquals("COMPLETE", run.f.saved.status(), status + ": History's range was read by the head sweep");
			assertEquals("VERIFY", run.f.recentState.status(), status + ": the head may still be checked once more");
			assertFalse(report.hasBackfillPending(), status);
			int before = requests(run);
			var backfill = run.backfill();
			assertEquals(before, requests(run), status + ": the backfill button has nothing to pay for");
			assertEquals("HISTORY_COMPLETE", backfill.history().stopReason());
		}
	}

	@Test
	void p2AServerAllowingOneRequestPerSyncSaysSoInsteadOfPayingForNothingSilently() throws Exception {
		var run = new XLikeCatchupTest.Run(false, true, new XLikeSyncBudget(25, 1, 1, 100, 50));
		rank(run);
		run.add("new", 80);
		run.sync(); // the head check opens the head sweep and uses the only request
		assertEquals("ACTIVE", run.f.headState.status());
		var stuck = run.sync();
		assertEquals("PAGE_CONFIG", stuck.head().stopReason());
		assertTrue(stuck.head().hasMore());
		assertFalse(stuck.partial());
		assertNull(stuck.readLimitNeeded(), "a higher read limit would not help here");
	}

	@Test
	void p3ACredentialRetryDoesNotRaiseTheLimitTheNextPressNeeds() throws Exception {
		var run = ranked(true);
		run.f.service.setReadLimit(() -> 50);
		run.add("new", 80);
		run.sync();
		String cursor = run.f.headState.nextToken();
		run.model.failFirstPage = 401; // the head check is sent twice: once rejected, once after the refresh
		var retried = run.sync();
		assertEquals("SCAN_BUDGET", retried.head().stopReason());
		assertNull(retried.readLimitNeeded(), "50 holds the head check and one head page; only this press ran out");
		assertEquals(cursor, run.f.headState.nextToken());
		var next = run.sync();
		assertEquals(2, next.head().pagesRequested(), "the same limit moves the head sweep on the next press");
		assertNotEquals(cursor, run.f.headState == null ? null : run.f.headState.nextToken());
	}

	/* ---------------- Second C-level review (0aeb35b): one regression per finding ---------------- */

	/** old-0..old-22 without old-3 (unliked) and old-21 (only further down): 21 Posts of the window, the last at 22. */
	private static List<String> windowWithTwoGaps() {
		var tail = new ArrayList<String>();
		for (int i = 0; i <= 22; i++) if (i != 3 && i != 21) tail.add("old-" + i);
		return tail;
	}

	@Test
	void p1ARunCarriedOverAPageBoundaryOnlyClimbsTheWindowAndOldCheckpointsReadBackAsTheyWere() {
		var window = ids("old", 25);
		var tail = windowWithTwoGaps();
		var run = XLikeRecentSweep.follow(tail, window, XLikeRecentSweep.Run.NONE);
		assertEquals(21, run.seen());
		assertEquals(22, run.last());
		assertFalse(run.joined());
		assertEquals(2021, run.matched(), "21 seen, 2 window positions passed over");
		assertEquals(run, XLikeRecentSweep.Run.carried(run.matched()));

		// The next page goes back to old-21: below the last position, so the run is broken, not counted on to a join.
		var next = List.of("old-21", "old-23", "old-24", "b-0");
		assertFalse(XLikeRecentSweep.follow(next, window, XLikeRecentSweep.Run.carried(run.matched())).joined());
		var whole = new ArrayList<>(tail);
		whole.addAll(next);
		assertFalse(XLikeRecentSweep.follow(whole, window, XLikeRecentSweep.Run.NONE).joined(), "the same on one page");
		// Without the step back the run joins across the boundary as it would on one page.
		var onward = List.of("old-23", "old-24");
		assertTrue(XLikeRecentSweep.follow(onward, window, XLikeRecentSweep.Run.carried(run.matched())).joined());

		// Checkpoints written before R5.1 only ever hold gap-free runs, stored as the count alone: 20 is old-0..19.
		var legacy = XLikeRecentSweep.Run.carried(20);
		assertEquals(new XLikeRecentSweep.Run(20, 19, false), legacy);
		assertTrue(XLikeRecentSweep.follow(List.of("old-20", "old-21", "old-22"), window, legacy).joined());
		assertEquals(20, legacy.matched(), "and they are written back the same way");

		// What a saved value may decode to: at most the window's allowed gaps, none without a run, all inside it.
		for (int matched : List.of(0, 20, 1020, 2021, 1024, 2023)) {
			assertTrue(XLikeRecentSweep.valid(active(window, matched)), String.valueOf(matched));
		}
		for (int matched : List.of(-1, 3020, 1000, 2000, 2024, 25, 1025)) {
			assertFalse(XLikeRecentSweep.valid(active(window, matched)), String.valueOf(matched));
		}
		assertFalse(XLikeRecentSweep.valid(active(ids("old", 9), 2005)), "a 9-Post window allows one gap");
		assertTrue(XLikeRecentSweep.valid(active(ids("old", 9), 1005)));
	}

	private static RecentState active(List<String> anchor, int matched) {
		return new RecentState("cursor", 25, "ACTIVE", anchor, ids("new", 25), matched, 10_000, 0, false);
	}

	@Test
	void p1AWindowPostSteppingBackAcrossPagesNeverReportsCaughtUpAboveUnreadLikes() throws Exception {
		// Fixed snapshot. The head check is the head sweep's first page: 4 new Likes, then 21 Posts of the backlog's
		// window old-0..24, the last at index 22. The next page starts with old-21 and old-23; counting old-21 there
		// reached the 23 a join needs, closed the head sweep and left b-23..54 unread under a CAUGHT_UP report.
		var run = new XLikeCatchupTest.Run(true, true);
		rank(run);
		var list = new ArrayList<>(ids("a", 4));
		list.addAll(windowWithTwoGaps());
		list.addAll(List.of("old-21", "old-23"));
		list.addAll(ids("b", 55));
		list.addAll(run.oldIds.subList(24, 300));
		run.model.posts.clear();
		run.model.posts.addAll(list);
		run.expected.addAll(ids("a", 4));
		run.expected.addAll(ids("b", 55));

		var first = run.sync();
		assertEquals(2, first.head().pagesRequested());
		assertEquals("ACTIVE", first.headStatus(), "old-21 after old-22 is no join");
		assertEquals(0, run.f.headState.matched(), "the run broke on old-21 and is not carried on");
		assertEquals("CAUGHT_UP", run.f.recentState.status(), "the backlog sweep is not touched");
		assertEquals("ACTIVE", run.sync().headStatus(), "the next press reads on instead of reporting caught up");
		run.finish(40);
		run.assertExactIds();
		assertTrue(run.f.stored.keySet().containsAll(ids("b", 55)));
	}

	/* ---------------- Third C-level review (20ead3d): an open head sweep is finished over its own range ---------------- */

	/** A press of the newest button that also checks every Post it reports as new was not saved before. */
	private static XLikeSyncReport press(XLikeCatchupTest.Run run, String at) {
		int stored = run.f.stored.size();
		var report = run.sync();
		assertEquals(run.f.stored.size() - stored,
				report.head().newCount() + report.recent().newCount() + report.history().newCount(),
				at + ": a Post read again is never counted as new");
		return report;
	}

	private static XLikeCatchupTest.Run opened(boolean snapshot, boolean historyComplete) throws Exception {
		var run = new XLikeCatchupTest.Run(snapshot, historyComplete);
		rank(run);
		run.f.service.setReadLimit(() -> 50);
		run.add("first", 80);
		run.sync();
		assertEquals("ACTIVE", run.f.headState.status(), "80 new Likes: the head sweep has read 50 of them");
		return run;
	}

	private static Set<String> missing(XLikeCatchupTest.Run run) {
		var missing = new TreeSet<>(run.expected);
		missing.removeAll(run.f.stored.keySet());
		return missing;
	}

	@Test
	void p2NewLikesBeforeEveryPressNeverStopTheOpenHeadSweep() throws Exception {
		for (int per : List.of(3, 15)) for (boolean snapshot : List.of(true, false)) {
			// Page size 25, read limit 50: 80 new Likes open a head sweep, then `per` more before each of 12 presses. The
			// head check keeps them on top and the sweep reads on from its own cursor, so the rest of the 80 is in by the
			// third press, in both cursor models.
			var run = opened(snapshot, true);
			var first = run.f.headState;
			boolean merged = false;
			for (int at = 0; at < 12; at++) {
				run.add("more" + at, per);
				String where = (snapshot ? "snapshot" : "live") + " +" + per + " press " + at;
				int before = requests(run);
				var report = press(run, where);
				assertFalse(report.partial(), where);
				assertEquals(2, requests(run) - before, where);
				if (at == 0) assertTrue(run.model.requestedTokens.contains(first.nextToken()), where + ": its own cursor");
				merged |= run.f.headState == null;
				if (!merged) {
					assertEquals(first.orderFloor(), run.f.headState.orderFloor(), where + ": the same sweep, never a new one");
					assertEquals(first.headIds(), run.f.headState.headIds(), where + ": its head window stays where it was");
				}
				assertTrue(run.f.stored.keySet().containsAll(ids("more" + at, per)), where);
				if (at == 2) assertTrue(run.f.stored.keySet().containsAll(ids("first", 80)), where + ": the first 80");
			}
			run.finish(60);
			run.assertExactIds();
			run.assertApiOrder();
		}
	}

	@Test
	void p1NothingAboveAnOpenHeadSweepIsTakenAsJoinedToItEvenItsWindowLikedAgainInOrder() throws Exception {
		for (int again : List.of(3, 13)) {
			// Fixed snapshot. 8 Likes the sweep has not read, then the top `again` Posts of its head window unliked and
			// liked again in the window's order, then 12 newer: with 13 the head check ends with half the window. The
			// sweep's head window does not move up to them; it finishes its own range from its own cursor, and the next
			// head sweep has to join that window, which the 8 between break.
			var run = opened(true, true);
			var first = run.f.headState;
			run.add("a", 8);
			relike(run, ids("first", again).toArray(String[]::new));
			run.add("b", 12);
			press(run, "again " + again);
			assertEquals(first.headIds(), run.f.headState.headIds(), again + ": the head window stays");
			assertTrue(run.model.requestedTokens.contains(first.nextToken()), again + ": the sweep's own cursor");
			for (int i = 0; i < 20 && missing(run).size() > 0; i++) {
				press(run, "again " + again);
			}
			run.finish(40);
			assertEquals(Set.of(), missing(run), again + ": the 8 are read");
		}
	}

	@Test
	void p1OffsetCursorsSkipLikesUnlikedAboveThemWhetherOrNotTheHeadChangedTheDocumentedLimit() throws Exception {
		// Decision 2a: a cursor that is an offset into the live list skips as many Posts as were unliked above it since
		// it was saved. The head sweep with an unchanged head and the backlog sweep lose them alike, and X's cursors are
		// not known to be offsets. These expectations record the limit; a fix would change them.
		var head = opened(false, true);
		for (int i = 30; i < 34; i++) head.unlike("first-" + i);
		head.finish(40);
		assertEquals(new TreeSet<>(List.of("first-50", "first-51", "first-52", "first-53")), missing(head),
				"no new Like at all: the head sweep's cursor skips the 4 below it");

		var backlog = new XLikeCatchupTest.Run(false, false);
		backlog.f.recentState = null;
		backlog.f.service.setReadLimit(() -> 50);
		backlog.sync();
		for (int i = 0; i < 7; i++) backlog.backfill();
		for (int i = 310; i < 314; i++) backlog.unlike("old-" + i);
		backlog.finish(40);
		assertEquals(new TreeSet<>(List.of("old-400", "old-401", "old-402", "old-403")), missing(backlog),
				"the backlog sweep's cursor alike");

		// Repro 1's own shape, 3 new and 4 read ones unliked: the head check adds nothing to that. It keeps the 3 on top,
		// leaves the sweep's head window where it was and the sweep reads on from its own cursor.
		var shape = opened(false, true);
		var first = shape.f.headState;
		for (int i = 30; i < 34; i++) shape.unlike("first-" + i);
		shape.add("n", 3);
		press(shape, "+3 -4");
		assertTrue(shape.f.stored.keySet().containsAll(ids("n", 3)));
		assertEquals(first.headIds(), shape.f.headState.headIds());
		assertTrue(shape.model.requestedTokens.contains(first.nextToken()));
	}

	@Test
	void p2NewLikesKeptOnTopCountAgainstTheNewItemLimitBeforeTheHeadSweepReadsOn() throws Exception {
		// Scan 50, new 25: the head check's 2 new Likes leave 23 of the 25, and the head sweep's next page could bring
		// 25 new ones, so it waits for the next press rather than going over the limit.
		var run = new XLikeCatchupTest.Run(false, true, new XLikeSyncBudget(25, 2, 6, 50, 25));
		rank(run);
		run.add("first", 80);
		run.sync();
		String cursor = run.f.headState.nextToken();
		run.add("n", 2);
		var report = press(run, "+2");
		assertEquals(2, report.head().newCount());
		assertEquals("NEW_BUDGET", report.head().stopReason());
		assertNull(report.readLimitNeeded(), "the limits fit a press without new Likes on the head check");
		assertEquals(cursor, run.f.headState.nextToken());
		var next = press(run, "next");
		// The head check reads n-0, n-1 and first-0..22 again: nothing new. With live offsets the 2 on top move the
		// sweep's offset back by 2, so its page starts at first-23: first-23 and 24 are not new either.
		assertEquals(23, next.head().newCount(), "the head check's 2 are not new again");
		assertNotEquals(cursor, run.f.headState.nextToken());
		run.finish(60);
		run.assertExactIds();
	}

	@Test
	void p2TheNaturalEndAfterAHeadChangeClosesTheHeadSweepAndHistoryInThatPress() throws Exception {
		for (boolean headCheckIsTheEnd : List.of(false, true)) {
			// History has a cursor (MORE). Most Likes are unliked and one new one is on top: 60 left, so the head sweep's
			// next page is the end; or 3, so the head check is the whole list.
			var run = opened(false, false);
			var left = headCheckIsTheEnd ? List.of("first-0", "first-1") : ids("first", 59);
			run.model.posts.clear();
			run.model.posts.add("x-0");
			run.model.posts.addAll(left);
			var report = press(run, String.valueOf(headCheckIsTheEnd));
			assertNull(run.f.headState, "closed on the natural end");
			assertEquals("COMPLETE", run.f.saved.status(), "History's range was read too");
			assertFalse(report.hasBackfillPending());
			assertTrue(run.f.stored.containsKey("x-0"));
			int before = requests(run);
			assertEquals("HISTORY_COMPLETE", run.backfill().history().stopReason());
			assertEquals(before, requests(run), "the backfill button has nothing to pay for");
		}
	}

	@Test
	void aBurstAboveAnOpenHeadSweepIsReadAgainWithoutCountingTwiceAndJoinedPastItsFirstPage() throws Exception {
		for (boolean snapshot : List.of(true, false)) {
			// 40 new Likes above the open head sweep: the head check keeps the newest 25. Once the sweep is merged, the
			// next head sweep is anchored at the window it left and reads the 25 again (not new, not counted) and on
			// past them to the 26th and later, until it joins that window.
			var run = opened(snapshot, true);
			var first = run.f.headState;
			run.add("n", 40);
			press(run, "burst");
			assertTrue(run.f.stored.keySet().containsAll(ids("n", 25)));
			assertFalse(run.f.stored.containsKey("n-25"));
			boolean next = false;
			for (int at = 0; at < 20; at++) {
				var report = press(run, (snapshot ? "snapshot" : "live") + " press " + at);
				assertFalse(report.partial());
				var h = run.f.headState;
				if (h != null && h.orderFloor() != first.orderFloor()) {
					next = true;
					assertEquals(first.headIds(), h.anchorIds(), "the next head sweep joins the window the first one left");
				}
				if ("CAUGHT_UP".equals(report.recentStatus()) && h == null) break;
			}
			assertTrue(next, "the burst took a head sweep of its own");
			assertTrue(run.f.stored.keySet().containsAll(ids("n", 40)), "the 26th and later too");
			run.assertExactIds();
			run.assertApiOrder();
		}
	}

	/* ---------------- Fourth C-level review (9267cae) ---------------- */

	@Test
	void p2AHeadSweepMergedUnderNewerLikesTheHeadCheckSawIsNotReportedCaughtUp() throws Exception {
		for (boolean backlogActive : List.of(true, false)) {
			// Fixed snapshot, read limit 50. The head sweep is one page from joining its window when 40 Likes arrive:
			// the head check keeps the newest 25 on top, and the sweep's own page merges it. The press must not read as
			// caught up: the other 15 are not in, and the next press is what starts their head sweep.
			var run = new XLikeCatchupTest.Run(true, true);
			rank(run);
			if (backlogActive) run.f.recentState = backlogAt(run, 100);
			run.f.service.setReadLimit(() -> 50);
			run.add("first", 80);
			press(run, "open");
			for (int at = 0; run.f.headState != null && XLikeRecentSweep.Run.carried(run.f.headState.matched()).seen() == 0;
					at++) {
				assertTrue(at < 5, "the head sweep gets within one page of its window");
				press(run, "before");
			}
			assertNotNull(run.f.headState);
			run.add("n", 40);
			var report = press(run, backlogActive + " merge");
			assertNull(run.f.headState, "the old head sweep was merged on this press");
			assertTrue(run.f.stored.keySet().containsAll(ids("n", 25)));
			assertFalse(run.f.stored.containsKey("n-25"));
			assertFalse(report.partial());
			assertEquals("HEAD_PENDING", report.head().stopReason());
			assertTrue(report.head().hasMore());
			assertEquals("ACTIVE", report.headStatus(), "the result says new Likes are still to come");
			for (int at = 0; at < 10 && !missing(run).isEmpty(); at++) {
				var next = press(run, backlogActive + " after " + at);
				if (!missing(run).isEmpty()) assertEquals("ACTIVE", next.headStatus(), "never settled with Likes missing");
			}
			assertTrue(run.f.stored.keySet().containsAll(ids("n", 40)));
			var settled = press(run, "settled");
			assertNotEquals("ACTIVE", settled.headStatus());
			assertNotEquals("HEAD_PENDING", settled.head().stopReason());
			run.finish(40);
			run.assertExactIds();
			run.assertApiOrder();
		}
	}

	@Test
	void p2NewLikesAboveAHeadSweepWhoseFirstPageWasEmptyRankAboveWhatItHasReserved() throws Exception {
		for (boolean snapshot : List.of(true, false)) {
			// One page per press. X answers the head check with no Posts and a cursor: the head sweep starts on that
			// empty page and has reserved its ranks, but holds no row yet. 3 newer Likes on the next head check have to
			// rank above everything the sweep saves later, or the archive shows them below older Likes.
			var run = new XLikeCatchupTest.Run(snapshot, true, new XLikeSyncBudget(25, 1, 6, 100, 50));
			rank(run);
			run.add("first", 80);
			run.model.emptyFirstPages = 1;
			press(run, "empty");
			var h = run.f.headState;
			assertNotNull(h, "the empty page starts the head sweep");
			assertEquals(List.of(), h.headIds());
			assertTrue(h.orderNext() > run.f.order.values().stream().mapToLong(Long::longValue).max().orElseThrow(),
					"ranks reserved above every saved row");
			run.add("n", 3);
			press(run, "above");
			long lowestNew = ids("n", 3).stream().mapToLong(run.f.order::get).min().orElseThrow();
			long highestFirst = ids("first", 80).stream().filter(run.f.order::containsKey).mapToLong(run.f.order::get)
					.max().orElseThrow();
			assertTrue(lowestNew > h.orderNext(), "above the sweep's reserved ranks");
			assertTrue(lowestNew > highestFirst, "and so above what it saved since");
			run.finish(120);
			run.assertExactIds();
			run.assertApiOrder();
		}
	}

	/** Likes again {@code ids}, last first, so they end up on top in the order given. */
	private static void likeAgainInOrder(XLikeCatchupTest.Run run, List<String> ids) {
		for (int i = ids.size() - 1; i >= 0; i--) {
			run.model.posts.remove(ids.get(i));
			run.model.posts.add(0, ids.get(i));
		}
	}

	@Test
	void p1LikingTheWholeAnchorWindowAgainInItsOrderLooksExactlyLikeNoNewLikes() throws Exception {
		for (int size : List.of(25, 5)) {
			// Fixed snapshot, B caught up on old-0..old-{size-1}. 8 new Likes, then the whole window liked again in its
			// order on top of them. X's first page is then the same Posts in the same order as with nothing new at all:
			// no first-page check can tell them apart, the strict whole-window check of the versions before R5.1
			// included, so both read as caught up after one request and the 8 stay unread. The decided limit.
			var quiet = new XLikeCatchupTest.Run(true, true, new XLikeSyncBudget(size, 2, 6, 100, 50));
			var hidden = new XLikeCatchupTest.Run(true, true, new XLikeSyncBudget(size, 2, 6, 100, 50));
			var window = quiet.f.recentState.anchorIds();
			hidden.add("a", 8);
			likeAgainInOrder(hidden, window);
			assertEquals(quiet.model.posts.subList(0, size), hidden.model.posts.subList(0, size), "the same first page");
			assertEquals(window, hidden.model.posts.subList(0, size), "a strict whole-window match too");
			for (var run : List.of(quiet, hidden)) {
				int before = requests(run);
				var report = press(run, size + "");
				assertEquals(1, requests(run) - before);
				assertEquals("CAUGHT_UP", report.head().stopReason());
				assertNotEquals("ACTIVE", report.headStatus());
			}
			assertEquals(Set.of(), missing(quiet));
			assertEquals(new TreeSet<>(ids("a", 8)), missing(hidden), size + ": the decided limit");
		}
	}

	@Test
	void p1LikingTheJoinThresholdOfTheWindowAgainIsTheDecidedEdgeOfTheGapToleranceWithOrWithoutAnOpenHeadSweep()
			throws Exception {
		for (boolean headOpen : List.of(false, true)) for (int again : List.of(22, 23, 25)) {
			// Fixed snapshot, page 25. 8 new Likes, then the first `again` Posts of the window the next head sweep will
			// be anchored at liked again in its order on top of them. With no head sweep that window is B's (old-0..24);
			// with one open it is that sweep's head window (first-0..24), which it hands to B when it merges. The
			// 23 of 25 the gap tolerance accepts as a join is the decided edge: 22 never join, and nothing is lost.
			// The open head sweep and the head checks it keeps on top change nothing: the same Posts are lost.
			var run = headOpen ? opened(true, true) : new XLikeCatchupTest.Run(true, true);
			if (!headOpen) rank(run);
			var window = headOpen ? run.f.headState.headIds() : run.f.recentState.anchorIds();
			run.add("a", 8);
			likeAgainInOrder(run, window.subList(0, again));
			String where = (headOpen ? "open " : "closed ") + again;
			run.finish(80);
			Set<String> lost = switch (again) {
				case 22 -> Set.of();
				// The page that joins is window-0..22, a-0, a-1: it is saved whole, a-2..a-7 are below it.
				case 23 -> new TreeSet<>(ids("a", 8).subList(2, 8));
				default -> new TreeSet<>(ids("a", 8));
			};
			assertEquals(lost, missing(run), where);
			if (again == 23) {
				// What the versions before R5.1 compared: the whole window from the top, which this page is not.
				assertNotEquals(window, run.model.posts.subList(0, 25), where + ": a strict match would read on");
			}
		}
	}

	@Test
	void p3BudgetHintsTellTheRequestCapTheScanReserveAndTheNewItemLimitApart() throws Exception {
		// One request and 25 items per sync: the item limit and the request cap are both short. Say both at once.
		var capped = new XLikeCatchupTest.Run(false, true, new XLikeSyncBudget(25, 1, 1, 25, 25));
		rank(capped);
		capped.add("new", 80);
		capped.sync();
		var stuck = capped.sync();
		assertEquals("PAGE_CONFIG", stuck.head().stopReason());
		assertEquals(50, stuck.readLimitNeeded());
		assertFalse(stuck.partial());

		// Scan 50, new 25: a press without retries fits the head check (25 scanned, nothing new) and one head page.
		// A credential retry uses up the scan reserve on this press only, which is no reason to ask for more.
		var split = new XLikeCatchupTest.Run(false, true, new XLikeSyncBudget(25, 2, 6, 50, 25));
		rank(split);
		split.add("new", 80);
		split.sync();
		String cursor = split.f.headState.nextToken();
		split.model.failFirstPage = 401;
		var retried = split.sync();
		assertEquals("SCAN_BUDGET", retried.head().stopReason());
		assertNull(retried.readLimitNeeded(), "the configured limits hold a press without retries");
		assertEquals(cursor, split.f.headState.nextToken());
		var next = split.sync();
		assertEquals(2, next.head().pagesRequested(), "the same configuration moves the head sweep on the next press");
		assertNotEquals(cursor, split.f.headState.nextToken());

		// Only the scan reserve short (scan 40, new 50): what that needs is the head check plus one head page.
		var scan = new XLikeCatchupTest.Run(false, true, new XLikeSyncBudget(25, 2, 6, 40, 50));
		rank(scan);
		scan.add("new", 80);
		scan.sync();
		var short1 = scan.sync();
		assertEquals("SCAN_BUDGET", short1.head().stopReason());
		assertEquals(50, short1.readLimitNeeded());
	}
}
