package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.XLikeSyncReport;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository.RecentState;
import org.junit.jupiter.api.Test;

import java.util.HashMap;
import java.util.List;
import java.util.Objects;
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
	void threeOverBudgetBurstsCollapseIntoOneHeadSweepAndStillComplete() throws Exception {
		var run = ranked(true);
		var window = run.f.recentState.anchorIds();
		for (String group : List.of("a", "b", "c")) {
			run.add(group, 80);
			int before = requests(run);
			var report = run.sync();
			assertEquals(2, requests(run) - before, "the head check and one head sweep page");
			assertEquals("ACTIVE", report.headStatus());
			// Never more than one head sweep: a new burst that cannot reach the open one replaces it, anchored where
			// the backlog's coverage starts, and rereads what the old one had read.
			assertEquals(window, run.f.headState.anchorIds());
			assertEquals(ids(group, 25), run.f.headState.headIds());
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
	void p2ACollapseThatGetsTheOldCursorBackStillOpensTheNewHeadSweep() throws Exception {
		var run = ranked(true);
		run.add("a", 80);
		run.sync();
		String old = run.f.headState.nextToken();
		run.add("b", 80);
		run.model.reuseFirstNext = old; // X returns the old head sweep's cursor for the new first page
		var collapse = run.sync();
		assertFalse(collapse.partial(), collapse.head().stopReason());
		assertEquals("ACTIVE", run.f.headState.status());
		assertEquals(ids("b", 25), run.f.headState.headIds());
		assertEquals(run.f.recentState.anchorIds(), run.f.headState.anchorIds());
		assertTrue(run.f.headSeen.contains(old), "now the new sweep's own cursor");
		run.finish(40);
		run.assertExactIds();
		run.assertApiOrder();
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
}
