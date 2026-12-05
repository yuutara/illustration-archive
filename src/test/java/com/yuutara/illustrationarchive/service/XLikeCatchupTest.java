package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.*;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository;
import org.junit.jupiter.api.Test;

import java.net.*;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.stream.IntStream;

import static com.yuutara.illustrationarchive.service.XLikeCombinedSyncTest.page;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Models both live offsets and frozen token snapshots; production never decodes a token. */
class XLikeCatchupTest {
	@Test
	void repeatedFiveNewLikesBridgeAWholeVerifiedWindow() throws Exception {
		var run = new Run(false, true);
		for (int round = 0; round < 4; round++) {
			run.add("round-" + round, 5);
			run.finish(30);
			run.assertExactIds();
		}
	}

	@Test
	void eightyAndOneHundredFiftyAreEventuallyCompleteForLiveAndSnapshotTokens() throws Exception {
		for (boolean ranked : List.of(true, false)) for (boolean snapshot : List.of(false, true)) for (int count : List.of(80, 150)) {
			var run = new Run(snapshot, true);
			// Ranked: the old window was saved by an earlier Recent sweep (ranks 10300 down to 10001). Unranked: legacy rank 0.
			if (ranked) for (int i = 0; i < 300; i++) run.f.order.put(run.oldIds.get(i), 10300L - i);
			run.add("new", count);
			var first = run.sync();
			assertEquals(50, first.head().newCount());
			assertEquals("ACTIVE", first.headStatus(), "more new Likes than one press reads stay in the head sweep");
			assertEquals("CAUGHT_UP", first.recentStatus(), "the backlog sweep is not touched");
			assertNotNull(run.f.headState.nextToken());
			// Each later press pays for the head check, so presses two and three each read one more head page. The
			// third reads new-75..79 and old-0..19: 20 of the window, short of the 23 a join needs. Saved ranks make no
			// difference: the window itself must be seen, so the fourth press joins either way.
			run.sync(); run.sync();
			if (count == 80) {
				assertTrue(run.f.stored.keySet().containsAll(ids("new", 80)));
				assertEquals(20, run.f.headState.matched(), "window Posts seen so far");
				run.sync();
				assertNull(run.f.headState, "joined and merged on the fourth press");
				// Joined after its first page, so the head may have moved meanwhile: one head check settles it.
				assertEquals("VERIFY", run.f.recentState.status());
				var check = run.sync();
				assertEquals(1, check.head().pagesRequested() + check.recent().pagesRequested());
				assertEquals("CAUGHT_UP", run.f.recentState.status());
			}
			run.finish(40);
			run.assertExactIds();
			assertEquals("COMPLETE", run.f.saved.status());
		}
	}
	@Test
	void newLikesDuringCatchupAreReconciledAtVerification() throws Exception {
		for (boolean snapshot : List.of(false, true)) {
			var run = new Run(snapshot, true);
			run.add("burst", 80); run.sync();
			run.add("during", 80); run.sync();
			run.add("last", 10);
			run.finish(60);
			run.assertExactIds(); // all 170 new IDs, not merely a matching count
			run.assertApiOrder();
		}
	}

	@Test
	void theNewestButtonLeavesHistoryAndBackfillMovesItFromItsOldCursor() throws Exception {
		var run = new Run(true, false);
		run.add("new", 150);
		String oldCursor = run.f.saved.nextToken();
		var first = run.sync();
		assertTrue(first.head().pagesSaved() >= 1);
		assertEquals(0, first.history().pagesRequested());
		assertEquals(oldCursor, run.f.saved.nextToken());
		assertTrue(first.hasBackfillPending());
		var older = run.backfill();
		assertTrue(older.history().pagesSaved() >= 1);
		assertNotEquals(oldCursor, run.f.saved.nextToken());
		assertTrue(run.model.requestedTokens.contains(oldCursor));
		run.finish(100);
		run.assertExactIds(); // includes the 300 initially missing OLD records as well
		assertEquals("COMPLETE", run.f.saved.status());
	}
	@Test
	void processRestartRestoresCursorAnchorMatcherAndOrder() throws Exception {
		var run = new Run(false, true);
		run.add("restart", 150); run.sync();
		String cursor = run.f.headState.nextToken();
		run.f.service = run.f.newService();
		run.sync();
		assertTrue(run.model.requestedTokens.contains(cursor), "an unchanged head goes on from the saved head cursor");
		for (int i = 0; i < 20 && run.f.headState != null; i++) run.sync();
		assertNull(run.f.headState);
		run.f.service = run.f.newService();
		run.finish(40);
		run.assertExactIds();
		run.assertApiOrder();
	}
	@Test
	void headFailureRetriesTheSameCursorAndARejectedHeadCursorIsRebuiltWithoutAReset() throws Exception {
		for (int status : List.of(500, 429, 400)) {
			var run = new Run(true, true);
			run.add("recover", 80); run.sync();
			String cursor = run.f.headState.nextToken();
			var backlogBefore = run.f.recentState;
			run.model.failToken = cursor; run.model.failStatus = status;
			var failed = run.sync();
			assertTrue(failed.partial());
			assertEquals(backlogBefore, run.f.recentState, "a head failure never touches the backlog sweep");
			if (status == 400) {
				assertEquals("HEAD_REBUILD", failed.head().stopReason());
				assertNull(run.f.headState, "dropped; the next press rebuilds it from the head");
			} else {
				assertEquals(cursor, run.f.headState.nextToken());
				assertEquals(status, failed.head().upstreamStatus());
			}
			run.finish(50); run.assertExactIds();
		}
	}

	@Test
	void anExpiredBacklogCursorNeedsAnExplicitSafeReset() throws Exception {
		var run = new Run(true, true);
		run.f.recentState = null;
		run.sync();
		String cursor = run.f.recentState.nextToken();
		run.model.failToken = cursor; run.model.failStatus = 400;
		var failed = run.backfill();
		assertTrue(failed.partial());
		assertEquals("INVALID", failed.recentStatus());
		var before = Set.copyOf(run.f.stored.keySet());
		run.f.service.resetInvalidRecent();
		assertEquals(before, run.f.stored.keySet());
		run.finish(80); run.assertExactIds();
	}
	@Test
	void oneExistingOrImportedPostCannotTerminateCatchup() throws Exception {
		var run = new Run(false, true);
		run.add("new", 80);
		String imported = run.oldIds.get(200);
		run.f.stored.put(imported, XLikeStatus.IMPORTED);
		run.model.posts.remove(imported); run.model.posts.add(4, imported);
		run.finish(50);
		run.assertExactIds();
		assertEquals(XLikeStatus.IMPORTED, run.f.stored.get(imported));
	}

	@Test
	void missingOldAnchorFallsBackToTheNaturalEndAndDoesNotDeleteLocalData() throws Exception {
		var run = new Run(false, true);
		run.add("new", 80); run.sync();
		String missing = run.oldIds.get(5);
		run.model.posts.remove(missing);
		run.finish(60); run.assertExactIds();
		assertTrue(run.f.stored.containsKey(missing));
		assertEquals("CAUGHT_UP", run.f.recentState.status());
	}
	@Test
	void bootstrapWithoutAnyTrustedAnchorSweepsToEndDespiteAlreadySavedPosts() throws Exception {
		var run = new Run(false, true);
		run.f.recentState = null;
		run.add("bootstrap", 80);
		run.finish(60); run.assertExactIds(); run.assertApiOrder();
		assertTrue(run.f.recentState.coverageToEnd());
	}

	@Test
	void invalidHistoryCanBeResetAfterAReadAndTheRebuiltRangeConverges() throws Exception {
		var run = new Run(true, false);
		run.add("before-reset", 80); run.sync();
		run.f.state(null, 5, "INVALID");
		run.f.service = run.f.newService();
		int requests = run.f.requests.size();
		assertEquals("INVALID", run.f.service.progress().historyStatus());
		run.f.service.resetInvalidContinuation();
		assertEquals(requests, run.f.requests.size()); // GET/reset never consults X.
		assertNull(run.f.recentState.anchorIds());
		run.finish(100); run.assertExactIds();
	}

	@Test
	void onePageHeadAllowancesStillMoveTheHeadSweepAndAReadLimitTooSmallForItSaysSo() throws Exception {
		var tight = new Run(true, true, new XLikeSyncBudget(5, 1, 6, 30, 5));
		tight.add("tiny", 80);
		tight.finish(120); tight.assertExactIds();

		var starved = new Run(true, true, new XLikeSyncBudget(5, 1, 1, 5, 5));
		starved.add("tiny", 80);
		starved.sync();
		String cursor = starved.f.headState.nextToken();
		var stuck = starved.sync();
		assertEquals(10, stuck.readLimitNeeded(), "the head check and one head page");
		assertEquals(cursor, starved.f.headState.nextToken());
	}
	@Test
	void prefixMatchAcrossPagesIsPersistedAndARepeatedTokenDoesNotPretendToComplete() throws Exception {
		var run = new Run(false, true);
		run.add("prefix", 80); run.sync(); run.sync(); run.sync();
		assertEquals(20, run.f.headState.matched());
		run.f.service = run.f.newService();
		run.finish(40); run.assertExactIds();

		var repeated = new Run(false, true);
		repeated.add("loop", 150); repeated.sync();
		repeated.model.repeatToken = repeated.f.headState.nextToken();
		var stopped = repeated.sync();
		assertTrue(stopped.partial()); assertEquals("HEAD_REBUILD", stopped.head().stopReason());
		assertTrue(stopped.head().hasMore());
		assertNull(repeated.f.headState);
	}
	@Test
	void headChangeDuringVerificationStartsAnotherBridgeSweep() throws Exception {
		var run = new Run(true, true);
		run.add("first", 80);
		for (int i = 0; i < 20 && !"VERIFY".equals(run.f.recentState.status()); i++) run.sync();
		assertEquals("VERIFY", run.f.recentState.status());
		run.add("verify-change", 80);
		var report = run.sync();
		assertNotEquals("CAUGHT_UP", report.recentStatus());
		run.finish(60); run.assertExactIds();
	}

	@Test
	void aHistoryPageLargerThanTheLimitSaysWhatItNeedsAndAFittingOneMovesIt() throws Exception {
		var run = new Run(true, false);
		String cursor = run.f.saved.nextToken();
		run.f.state(cursor, 100, "ACTIVE");
		run.f.service.setReadLimit(() -> 25);
		for (int i = 0; i < 2; i++) {
			int before = run.f.requests.size();
			var report = run.f.service.sync(25, XLikeSyncMode.CONTINUE_BACKFILL);
			assertFalse(report.partial());
			assertEquals(before, run.f.requests.size(), "not even the account check");
			assertEquals(100, report.readLimitNeeded());
			assertEquals(cursor, run.f.saved.nextToken());
		}
		run.f.service.setReadLimit(() -> 100);
		var report = run.f.service.sync(100, XLikeSyncMode.CONTINUE_BACKFILL);
		assertTrue(report.history().pagesRequested() > 0, "History moves once the limit fits");
		assertNull(report.readLimitNeeded());
		assertTrue(run.model.requestedTokens.contains(cursor));
		assertNotEquals(cursor, run.f.saved.nextToken());
	}
	@Test
	void theNewestButtonStopsAtItsAllowanceAndBackfillIsTheOneThatReadsHistory() throws Exception {
		var run = new Run(true, false);
		run.f.state(run.f.saved.nextToken(), 25, "ACTIVE");
		String cursor = run.f.saved.nextToken();
		run.f.service.setReadLimit(() -> 50);
		run.add("new", 80);
		var report = run.sync();
		assertEquals("ACTIVE", report.headStatus());
		assertEquals(50, report.head().newCount());
		assertEquals("SKIPPED_BY_MODE", report.history().stopReason());
		assertEquals(cursor, run.f.saved.nextToken());
		assertTrue(report.hasBackfillPending());
		var older = run.backfill();
		assertEquals("HEAD_PENDING", older.head().stopReason(), "the open head sweep is left as it is");
		assertEquals(2, older.history().pagesSaved());
		assertNotEquals(cursor, run.f.saved.nextToken());
	}
	static List<String> ids(String group, int count) {
		return IntStream.range(0, count).mapToObj(i -> group + "-" + i).toList();
	}

	static class Run {
		final XLikeCombinedSyncTest.Fixture f;
		final Model model;
		final List<String> oldIds;
		final Set<String> expected = new HashSet<>();
		Run(boolean snapshot, boolean historyComplete) throws Exception {
			this(snapshot, historyComplete, new XLikeSyncBudget(25, 2, 6, 100, 50));
		}
		Run(boolean snapshot, boolean historyComplete, XLikeSyncBudget limits) throws Exception {
			f = new XLikeCombinedSyncTest.Fixture(limits);
			oldIds = ids("old", historyComplete ? 300 : 600);
			model = new Model(snapshot, oldIds); f.responder = model::respond;
			for (String id : oldIds.subList(0, 300)) { f.stored.put(id, XLikeStatus.PENDING); f.order.put(id, 0L); }
			expected.addAll(oldIds);
			String historyToken = historyComplete ? null : model.token(oldIds, 300);
			f.state(historyToken, 5, historyComplete ? "COMPLETE" : "ACTIVE");
			f.recentState = new XLikeSyncStateRepository.RecentState(null, limits.recentPageSize(), "CAUGHT_UP",
					List.copyOf(oldIds.subList(0, limits.recentPageSize())), List.copyOf(oldIds.subList(0, limits.recentPageSize())),
					0, 10000, 0, historyComplete);
		}
		void add(String group, int count) {
			var fresh = ids(group, count); model.posts.addAll(0, fresh); expected.addAll(fresh);
		}
		/** No longer liked on X; the saved Post stays in the archive, so the expected saved IDs do not change. */
		void unlike(String id) { model.posts.remove(id); }
		XLikeSyncReport sync() { return sync(XLikeSyncMode.LATEST_FIRST); }
		XLikeSyncReport backfill() { return sync(XLikeSyncMode.CONTINUE_BACKFILL); }
		XLikeSyncReport sync(XLikeSyncMode mode) {
			int before = f.likesRequests().size();
			var report = f.service.sync(null, mode);
			var limits = f.service.currentBudget();
			int made = f.likesRequests().size() - before;
			assertTrue(made <= limits.maxPages());
			if (mode == XLikeSyncMode.LATEST_FIRST) assertTrue(made <= limits.recentMaxPages() + 1, "head allowance");
			else assertEquals(0, report.head().pagesRequested(), "backfill never reads the first page");
			assertEquals(made, report.head().pagesRequested() + report.recent().pagesRequested() + report.history().pagesRequested());
			assertTrue(report.head().reservedScanCount() + report.recent().reservedScanCount()
					+ report.history().reservedScanCount() <= limits.maxScanned());
			assertTrue(report.head().newCount() + report.recent().newCount() + report.history().newCount() <= limits.maxNew());
			if (mode == XLikeSyncMode.LATEST_FIRST) assertEquals(0, report.history().pagesRequested(), "the newest button stops");
			return report;
		}
		/** Presses the newest button, and the backfill button while it has older Likes to read, until all is joined. */
		void finish(int limit) {
			for (int i = 0; i < limit; i++) {
				var report = sync();
				assertFalse(report.partial(), report.head().stopReason() + "/" + report.recent().stopReason());
				if (done(report)) return;
				if (report.hasBackfillPending()) {
					report = backfill();
					assertFalse(report.partial(), report.recent().stopReason() + "/" + report.history().stopReason());
					if (done(report)) return;
				}
			}
			fail("Catchup did not converge within the bounded test clicks");
		}
		private static boolean done(XLikeSyncReport report) {
			return "CAUGHT_UP".equals(report.recentStatus()) && "COMPLETE".equals(report.historyStatus())
					&& !"ACTIVE".equals(report.headStatus());
		}
		void assertExactIds() { assertEquals(expected, f.stored.keySet()); }
		void assertApiOrder() {
			// Unswept V6 rows deliberately retain discovery/ID fallback; only API-observed ranks claim API order.
			var ranked = f.order.entrySet().stream().filter(e -> e.getValue() > 0 && model.posts.contains(e.getKey()))
					.sorted(Map.Entry.<String,Long>comparingByValue().reversed()).map(Map.Entry::getKey).toList();
			assertEquals(model.posts.stream().filter(ranked::contains).toList(), ranked);
		}
	}

	static class Model {
		final boolean snapshots;
		final List<String> posts;
		final Map<String, Slice> tokens = new HashMap<>();
		final List<String> requestedTokens = new ArrayList<>();
		String failToken, repeatToken;
		/** X handing out the same opaque cursor again for the next first page (it may, for the same position). */
		String reuseFirstNext;
		int failStatus, serial, failFirstPage;
		/** First pages X answers with no Posts but a cursor to them, as it may. */
		int emptyFirstPages;
		Model(boolean snapshots, List<String> posts) { this.snapshots = snapshots; this.posts = new ArrayList<>(posts); }
		record Slice(List<String> snapshot, int offset) { }
		String token(List<String> data, int offset) {
			String value = "opaque-" + ++serial;
			tokens.put(value, new Slice(snapshots ? List.copyOf(data) : null, offset)); return value;
		}
		HttpResponse<String> respond(HttpRequest request) {
			Map<String,String> query = new HashMap<>();
			for (String part : request.uri().getRawQuery().split("&")) {
				var pair = part.split("=", 2); query.put(pair[0], URLDecoder.decode(pair[1], StandardCharsets.UTF_8));
			}
			String cursor = query.get("pagination_token"); requestedTokens.add(cursor);
			if (cursor == null && failFirstPage != 0) {
				int status = failFirstPage; failFirstPage = 0; return XLikeCombinedSyncTest.Fixture.response(status, "{}");
			}
			if (cursor == null && emptyFirstPages > 0) {
				emptyFirstPages--;
				return XLikeCombinedSyncTest.Fixture.response(200, page(List.of(), token(posts, 0)));
			}
			if (cursor != null && cursor.equals(failToken)) {
				failToken = null; return XLikeCombinedSyncTest.Fixture.response(failStatus, "{}");
			}
			Slice slice = cursor == null ? new Slice(null, 0) : tokens.get(cursor);
			assertNotNull(slice, "Unknown fixture cursor");
			List<String> data = snapshots && slice.snapshot() != null ? slice.snapshot() : posts;
			int start = Math.min(slice.offset(), data.size());
			int end = Math.min(start + Integer.parseInt(query.get("max_results")), data.size());
			String next = end < data.size() ? token(data, end) : null;
			if (cursor == null && next != null && reuseFirstNext != null) {
				tokens.put(reuseFirstNext, tokens.remove(next));
				next = reuseFirstNext;
				reuseFirstNext = null;
			}
			if (cursor != null && cursor.equals(repeatToken)) next = cursor;
			String json = page(data.subList(start, end), next);
			// Post creation times are deliberately unrelated to Likes order.
			json = json.replace("2000-01-01T00:00:00Z", start % 2 == 0 ? "2040-01-01T00:00:00Z" : "1990-01-01T00:00:00Z");
			return XLikeCombinedSyncTest.Fixture.response(200, json);
		}
	}
}
