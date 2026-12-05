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
	void tenNewLikesAboveAnUnfinishedBacklogTakeOneRequestAndLeaveTheBacklogAndHistoryAlone() throws Exception {
		var run = ranked(false);
		run.f.recentState = backlogAt(run, 100);
		var backlogBefore = run.f.recentState;
		var historyBefore = run.f.saved;
		run.add("new", 10);

		int before = requests(run);
		var report = run.sync();
		assertEquals(1, requests(run) - before, "one request: the head check is the whole sync");
		assertEquals(10, report.head().newCount());
		assertEquals(0, report.recent().pagesRequested());
		assertEquals("SKIPPED_BY_MODE", report.recent().stopReason());
		assertEquals("CAUGHT_UP", report.head().stopReason());
		assertNull(run.f.headState, "joined on the first page: no head sweep is left behind");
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
	void unlikedPostsInTheJoinWindowStillJoinByRankWithoutRunningToTheEnd() throws Exception {
		// From CAUGHT_UP: two Posts of the anchor window were unliked; ten new Likes join on the first page.
		var run = ranked(true);
		run.unlike("old-3"); run.unlike("old-10");
		run.add("new", 10);
		int before = requests(run);
		run.sync();
		assertEquals(1, requests(run) - before);
		assertNull(run.f.headState);
		assertEquals("CAUGHT_UP", run.f.recentState.status());
		assertEquals("new-0", run.f.recentState.anchorIds().getFirst());

		// From VERIFY: the first two of three window Posts unliked, 30 new Likes, so the join is on the second page.
		var verify = ranked(true);
		var top = List.copyOf(verify.oldIds.subList(0, 25));
		verify.f.recentState = new RecentState(null, 25, "VERIFY", List.copyOf(verify.oldIds.subList(25, 50)), top,
				0, 10000, 0, true);
		verify.unlike("old-0"); verify.unlike("old-2");
		verify.add("new", 30);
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
}
