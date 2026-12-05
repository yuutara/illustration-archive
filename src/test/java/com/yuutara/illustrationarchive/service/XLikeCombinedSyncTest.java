package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.*;
import com.yuutara.illustrationarchive.repository.*;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

import java.net.http.*;
import java.util.*;
import java.util.stream.IntStream;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** The real API parser is exercised against a mocked HttpClient; no sockets or X requests. */
class XLikeCombinedSyncTest {
	@Test
	void springUsesConfiguredBudgetAndRejectsUnsafeOrImpossibleLimits() {
		try (var context = new org.springframework.context.annotation.AnnotationConfigApplicationContext()) {
			org.springframework.test.context.support.TestPropertySourceUtils.addInlinedPropertiesToEnvironment(context,
					"x.sync.recent-page-size=10", "x.sync.recent-max-pages=1", "x.sync.max-pages=3",
					"x.sync.max-scanned=30", "x.sync.max-new=20");
			context.register(XLikeSyncBudget.class);
			context.refresh();
			assertEquals(new XLikeSyncBudget(10, 1, 3, 30, 20), context.getBean(XLikeSyncBudget.class));
		}
		assertThrows(IllegalArgumentException.class, () -> new XLikeSyncBudget(25, 2, 1, 100, 50));
		assertThrows(IllegalArgumentException.class, () -> new XLikeSyncBudget(25, 2, 6, 10, 50));
		assertThrows(IllegalArgumentException.class, () -> new XLikeSyncBudget(25, 2, 6, 100, 10));
	}

	@Test
	void readLimitCapsReadsAndNewItemsAndGrowsPagesOnlyAsFarAsNeeded() {
		var configured = new XLikeSyncBudget(25, 2, 6, 100, 50);
		assertEquals(new XLikeSyncBudget(25, 2, 6, 25, 25), configured.withReadLimit(25));
		assertEquals(new XLikeSyncBudget(25, 2, 6, 50, 50), configured.withReadLimit(50));
		// Recent may spend the whole limit, so a backlog of new Likes catches up as fast as the user chose.
		assertEquals(new XLikeSyncBudget(25, 4, 6, 100, 100), configured.withReadLimit(100));
		// 8 full pages plus one head probe; never past the 10-page safety cap.
		assertEquals(new XLikeSyncBudget(25, 8, 9, 200, 200), configured.withReadLimit(200));
		assertEquals(new XLikeSyncBudget(25, 9, 10, 1000, 1000), configured.withReadLimit(1000));
	}

	@Test
	void aSyncForALimitThePageNoLongerShowsReadsNothing() throws Exception {
		var f = new Fixture();
		f.service.setReadLimit(() -> 200);
		var changed = assertThrows(XSyncReadLimitChangedException.class, () -> f.service.sync(50));
		assertEquals(200, changed.readLimit());
		assertTrue(f.requests.isEmpty(), "not even the account check");

		f.reply(page(ids(1, 25), null));
		assertEquals(200, f.service.sync(200).scanBudget(), "the limit the page shows is accepted");
	}

	@Test
	void aLargerReadLimitLetsRecentReadFurtherInOneSync() throws Exception {
		var f = new Fixture();
		f.service.setReadLimit(() -> 100);
		f.reply(page(ids(1, 25), "r2"));
		f.reply(page(ids(26, 50), "r3"));
		f.reply(page(ids(51, 75), "r4"));
		f.reply(page(ids(76, 100), "r5"));
		var result = f.service.sync();
		assertEquals(4, f.likesRequests().size());
		assertEquals(100, result.recent().newCount());
		assertEquals("ACTIVE", result.recentStatus(), "more to read next time, from where this one stopped");
		assertEquals(4, f.order.entrySet().stream().filter(e -> Set.of("1", "25", "26", "100").contains(e.getKey())).count());
		assertTrue(f.order.get("1") > f.order.get("100"), "newest first across all four pages");
	}

	@Test
	void savedReadLimitStopsTheSyncAndIsWhatTheReportShows() throws Exception {
		var f = new Fixture();
		f.service.setReadLimit(() -> 25);
		f.reply(page(ids(1, 25), "recent-2"));
		var result = f.service.sync();
		assertEquals(1, f.likesRequests().size(), "a second page would read past the limit");
		assertEquals(25, result.recent().scannedCount());
		assertEquals("SCAN_BUDGET", result.recent().stopReason());
		assertEquals(25, result.scanBudget());
		assertEquals(25, result.newBudget());

		var unset = new Fixture();
		unset.service.setReadLimit(() -> null);
		assertEquals(new XLikeSyncBudget(25, 2, 6, 100, 50), unset.service.currentBudget(), "server mode keeps x.sync.*");
	}

	@Test
	void oversizedApiPageCannotExceedTheNewItemBudget() throws Exception {
		var f = new Fixture(new XLikeSyncBudget(5, 1, 1, 5, 5));
		f.reply(page(ids(1, 6), null));
		var result = f.service.sync();
		assertEquals("API_FAILURE", result.recent().stopReason());
		assertEquals(6, result.recent().scannedCount());
		assertEquals(0, result.recent().newCount());
		assertTrue(f.stored.isEmpty());
	}
	@Test
	void latestReadsTheNewestThenBackfillFinishesTheSweepAndHistoryKeepsItsPageSize() throws Exception {
		var f = new Fixture();
		f.state("saved", 5, "ACTIVE");
		// A backlog sweep restarted from the head towards a trusted older window (as after a reset), nothing read yet.
		f.recentState = new XLikeSyncStateRepository.RecentState(null, 25, "ACTIVE", List.of("9", "10"), null, 0,
				1L << 32, 0, false);
		f.reply(page(ids(1, 5), "recent-2"));
		f.reply(page(ids(1, 5), "recent-tail"));
		var latest = f.latest();
		assertEquals("LATEST_FIRST", latest.mode());
		assertEquals(5, latest.recent().newCount());
		assertEquals(5, latest.recent().existingCount());
		assertEquals(0, latest.history().pagesRequested(), "the newest button never reads History");
		assertEquals("SKIPPED_BY_MODE", latest.history().stopReason());
		assertEquals("saved", f.saved.nextToken());
		assertTrue(latest.hasBackfillPending());

		f.reply(page(ids(6, 10), "past-anchor"));
		f.reply(page(ids(11, 15), null));
		var older = f.backfill();
		assertEquals("CONTINUE_BACKFILL", older.mode());
		assertEquals("VERIFY", older.recentStatus(), "joined its window, so History still had older Likes to read");
		assertEquals(0, older.head().pagesRequested());
		assertEquals(5, older.recent().newCount());
		assertEquals(5, older.history().newCount());
		assertEquals("COMPLETE", older.historyStatus());
		assertTrue(f.likesRequests().get(2).uri().toString().contains("pagination_token=recent-tail"));
		assertTrue(f.likesRequests().get(3).uri().toString().contains("max_results=5"));
		assertTrue(f.likesRequests().get(3).uri().toString().contains("pagination_token=saved"));
		assertTrue(f.order.get("1") > f.order.get("6") && f.order.get("6") > f.order.get("11"));
		assertFalse(older.hasBackfillPending());

		f.reply(page(ids(1, 15), null));
		var verified = f.latest();
		assertEquals("CAUGHT_UP", verified.recentStatus());
		assertEquals("CAUGHT_UP", verified.headStatus());

		// One new Like above a 15-Post window: the head check shows only 4 of it, which is not a join (13 needed), so
		// the head sweep reads on until the window itself is seen. Saved ranks are never taken as evidence.
		f.reply(page(List.of("16", "1", "2", "3", "4"), "next"));
		f.reply(page(ids(5, 15), null));
		var one = f.latest();
		assertEquals(1, one.head().newCount());
		assertEquals(2, one.head().pagesRequested());
		assertEquals("VERIFY", one.recentStatus(), "joined after the head check's page");
		assertEquals(List.of("16", "1", "2", "3", "4"), f.recentState.headIds());
		assertNull(f.headState);
		assertTrue(f.order.get("16") > f.order.get("1"));
	}
	@Test
	void recordsAtSixteenThroughThirtyAreNotLimitedToFifteenAndKeepApiOrder() throws Exception {
		var f = new Fixture();
		var first = new ArrayList<>(ids(1, 25));
		Collections.reverse(first); // Neither Post ID nor post_created_at defines this sequence.
		var second = new ArrayList<>(ids(26, 29));
		second.add("9000000000000000030");
		f.reply(page(first, "page-2"));
		f.reply(page(second, null));
		var report = f.service.sync();
		assertEquals(30, report.recent().newCount());
		assertEquals(2, report.recent().pagesRequested());
		assertTrue(f.stored.containsKey("9000000000000000030"));
		var expected = new ArrayList<>(first); expected.addAll(second);
		assertEquals(expected, f.order.entrySet().stream().sorted(Map.Entry.<String, Long>comparingByValue().reversed())
				.map(Map.Entry::getKey).toList());
	}

	@Test
	void duplicatesIncludingImportedSkippedAndSamePhotoDifferentPostsRemainDistinct() throws Exception {
		var f = new Fixture();
		f.stored.put("1", XLikeStatus.IMPORTED); f.stored.put("2", XLikeStatus.SKIPPED);
		// All fixture posts refer to the same media URL; Sync does not perform content deduplication.
		f.reply(page(List.of("1", "2", "3", "4"), null));
		var report = f.service.sync();
		assertEquals(2, report.recent().newCount());
		assertEquals(2, report.recent().existingCount());
		assertEquals(2, report.recent().processedCount());
		assertEquals(XLikeStatus.IMPORTED, f.stored.get("1"));
		assertEquals(XLikeStatus.SKIPPED, f.stored.get("2"));
		assertEquals(XLikeStatus.PENDING, f.stored.get("3"));
		assertEquals(XLikeStatus.PENDING, f.stored.get("4"));
		f.reply(page(List.of("1", "2", "3", "4"), null));
		assertEquals(0, f.service.sync().recent().newCount());
		verify(f.media, times(2)).insert(anyLong(), any());
	}

	@Test
	void aPostRepeatedAcrossRecentPagesKeepsItsFirstApiPosition() throws Exception {
		var f = new Fixture();
		f.reply(page(List.of("9", "1", "8"), "second"));
		f.reply(page(List.of("8", "7", "9"), null));
		var report = f.service.sync();
		assertEquals(4, report.recent().newCount());
		assertEquals(2, report.recent().existingCount());
		assertEquals(List.of("9", "1", "8", "7"), f.order.entrySet().stream()
				.sorted(Map.Entry.<String, Long>comparingByValue().reversed()).map(Map.Entry::getKey).toList());
	}

	@Test
	void historyPageOverlapKeepsTheFirstPositionAndStillCountsDuplicates() throws Exception {
		var f = new Fixture(new XLikeSyncBudget(5, 1, 4, 20, 50));
		f.state("old", 5, "ACTIVE");
		f.backlog("latest-tail", 5, List.of("5", "6"));
		f.reply(page(List.of("5", "6"), "past-anchor"));
		f.reply(page(List.of("9", "8"), "history-next"));
		f.reply(page(List.of("8", "7", "9"), null));
		var report = f.backfill();
		assertEquals(3, report.history().newCount());
		assertEquals(2, report.history().existingCount());
		assertTrue(f.order.get("9") > f.order.get("8") && f.order.get("8") > f.order.get("7"));
	}
	@Test
	void incorrectResultCountDoesNotClaimNaturalEnd() throws Exception {
		var f = new Fixture();
		f.reply(page(ids(1, 2), null).replace("\"meta\":{", "\"meta\":{\"result_count\":5"));
		var report = f.service.sync();
		assertEquals("API_PARTIAL", report.recent().stopReason());
		assertEquals("UNKNOWN", report.historyStatus());
		assertEquals(2, report.recent().newCount());
		assertTrue(report.partial());
	}

	@Test
	void optionalNullErrorsAndCountAreNotPartialFailures() throws Exception {
		var f = new Fixture();
		f.reply(page(ids(1, 2), null).replace("\"meta\":{}", "\"errors\":null,\"meta\":{\"result_count\":null}"));
		var result = f.service.sync();
		assertFalse(result.partial());
		assertEquals("COMPLETE", result.historyStatus());
		assertEquals(2, result.recent().newCount());
	}

	@Test
	void failedCredentialRefreshDoesNotCountASecondLikesHttpAttempt() throws Exception {
		var f = new Fixture(new XLikeSyncBudget(5, 1, 2, 10, 50));
		f.reply(401, "{}");
		when(f.tokens.refreshAfterRejection(anyString())).thenThrow(new XApiException("fixture refresh failure", null));
		var result = f.service.sync();
		assertEquals(1, result.recent().pagesRequested());
		assertEquals(1, f.likesRequests().size());
		assertTrue(result.partial());
	}

	@Test
	void allExistingPagesDoNotStopHistoryAndBudgetsAreSharedAcrossStages() throws Exception {
		var f = new Fixture(new XLikeSyncBudget(5, 1, 3, 15, 10));
		f.state("old", 5, "ACTIVE");
		f.backlog("latest-tail", 5, List.of("4", "5"));
		ids(1, 5).forEach(id -> f.stored.put(id, XLikeStatus.PENDING));
		f.reply(page(ids(1, 5), "past-anchor"));
		f.reply(page(ids(1, 5), "history-next"));
		f.reply(page(ids(6, 10), "history-more"));
		var report = f.backfill();
		assertEquals(5, report.history().newCount());
		assertEquals(5, report.history().existingCount());
		assertEquals(3, f.likesRequests().size());
		assertEquals("PAGE_BUDGET", report.history().stopReason());
		assertEquals("history-more", f.saved.nextToken());
	}
	@Test
	void scanBudgetAndNewBudgetStopBeforeSendingAnotherWholePage() throws Exception {
		for (var limits : List.of(new XLikeSyncBudget(5, 1, 6, 5, 50), new XLikeSyncBudget(5, 1, 6, 100, 5))) {
			var f = new Fixture(limits);
			f.reply(page(ids(1, 5), "tail"));
			var result = f.service.sync();
			assertEquals(1, f.likesRequests().size());
			assertEquals(limits.maxScanned() == 5 ? "SCAN_BUDGET" : "NEW_BUDGET", result.recent().stopReason());
			assertEquals("tail", f.recentState.nextToken());
			assertNull(f.saved); // No handoff from a limited Recent window to a possibly distant History cursor.
			assertFalse(result.partial());
		}
	}

	@Test
	void failedHistoryPageKeepsBacklogDataAndCursorThenManualRetryResumes() throws Exception {
		var f = new Fixture(new XLikeSyncBudget(5, 1, 3, 15, 50));
		f.state("old", 5, "ACTIVE");
		f.backlog("tail", 5, List.of("4", "5"));
		f.reply(page(ids(1, 5), "past-anchor")); f.reply(429, "{}");
		var partial = f.backfill();
		assertTrue(partial.partial());
		assertEquals(5, partial.recent().newCount());
		assertEquals(1, partial.history().pagesRequested());
		assertEquals(0, partial.history().pagesSaved());
		assertFalse(partial.history().scanCountKnown());
		assertEquals("old", f.saved.nextToken());
		f.reply(page(ids(6, 10), null));
		var retry = f.backfill();
		assertEquals(0, retry.recent().pagesRequested(), "the finished backlog sweep is not read again");
		assertEquals(5, retry.history().newCount());
		assertEquals("COMPLETE", retry.historyStatus());
	}
	@Test
	void secondPageFailureRetainsTheFirstPageAndBackfillResumesWithoutAHeadCheck() throws Exception {
		var f = new Fixture();
		f.state("saved", 5, "ACTIVE");
		f.reply(page(ids(1, 5), "second")); f.reply(500, "{}");
		var partial = f.latest();
		assertTrue(partial.partial());
		assertEquals(5, partial.recent().newCount());
		assertEquals(2, partial.recent().pagesRequested());
		assertEquals(1, partial.recent().pagesSaved());
		assertEquals("SKIPPED_BY_MODE", partial.history().stopReason());
		assertEquals("saved", f.saved.nextToken());
		f.reply(page(ids(6, 10), null));
		var retry = f.backfill();
		assertEquals(5, retry.recent().newCount());
		assertEquals(0, retry.recent().existingCount());
		assertEquals(10, f.stored.size());
		assertTrue(f.likesRequests().get(2).uri().toString().contains("pagination_token=second"));
		// The sweep from the head reached X's natural end, so the old History cursor has nothing left: no paid read.
		assertEquals(3, f.likesRequests().size());
		assertEquals(0, retry.history().pagesRequested());
		assertEquals("COMPLETE", retry.historyStatus());
		assertFalse(retry.hasBackfillPending());
	}
	@Test
	void partialApiPageSavesValidPostsButDoesNotAdvanceHistoryOrClaimCompletion() throws Exception {
		var f = new Fixture(new XLikeSyncBudget(5, 1, 3, 15, 50));
		f.state("old", 5, "ACTIVE");
		f.backlog("tail", 5, List.of("4", "5"));
		f.reply(page(ids(1, 5), "past-anchor"));
		f.reply(page(ids(6, 7), "unsafe-next").replace("\"meta\":", "\"errors\":[{\"title\":\"omitted\"}],\"meta\":"));
		var report = f.backfill();
		assertTrue(report.partial());
		assertEquals("API_PARTIAL", report.history().stopReason());
		assertEquals(2, report.history().newCount());
		assertEquals("old", f.saved.nextToken());
		assertEquals("MORE", report.historyStatus());
		f.reply(page(ids(6, 8), null));
		var retry = f.backfill();
		assertEquals(1, retry.history().newCount());
		assertEquals(2, retry.history().existingCount());
		assertTrue(f.order.get("6") > f.order.get("7") && f.order.get("7") > f.order.get("8"));
	}
	@Test
	void expiredHistoryResetsToAnExplicitConservativeTraversalWithoutDroppingPosts() throws Exception {
		var f = new Fixture(new XLikeSyncBudget(5, 1, 3, 15, 50));
		f.state("expired", 5, "ACTIVE");
		f.backlog("tail", 5, List.of("4", "5"));
		f.reply(page(ids(1, 5), "past-anchor")); f.reply(400, "{}");
		assertEquals("INVALID", f.backfill().historyStatus());
		var blocked = f.backfill();
		assertEquals(0, blocked.history().pagesRequested());
		assertEquals("INVALID_TOKEN", blocked.history().stopReason());
		assertEquals(2, f.requests.stream().filter(r -> r.uri().getPath().endsWith("liked_tweets")).count());
		var beforeReset = Set.copyOf(f.stored.keySet());
		f.service.resetInvalidContinuation();
		assertEquals(beforeReset, f.stored.keySet());
		assertNull(f.recentState.anchorIds());
		f.reply(page(ids(1, 5), "fresh-tail"));
		var rebuilt = f.latest();
		assertEquals("SKIPPED_BY_MODE", rebuilt.history().stopReason());
		assertTrue(rebuilt.hasBackfillPending());
		f.reply(page(ids(6, 10), null));
		var older = f.backfill();
		assertEquals(5, older.recent().newCount());
		// The conservative traversal reached X's natural end: every older Like has been read, History included.
		assertEquals("HISTORY_COMPLETE", older.history().stopReason());
		assertEquals("COMPLETE", older.historyStatus());
		assertEquals(0, older.history().pagesRequested());
		assertTrue(f.likesRequests().get(3).uri().toString().contains("pagination_token=fresh-tail"));
		f.reply(page(ids(1, 5), "probe-only-2"));
		assertEquals("COMPLETE", f.latest().historyStatus());
	}
	@Test
	void repeatedHistoryTokenStopsAndMissingAuthorCountsReceivedDataWithoutSavingPage() throws Exception {
		var f = new Fixture(new XLikeSyncBudget(5, 1, 3, 15, 50));
		f.state("old", 5, "ACTIVE");
		f.backlog("tail", 5, List.of("4", "5"));
		f.reply(page(ids(1, 5), "past-anchor")); f.reply(page(ids(6, 10), "old"));
		assertEquals("INVALID", f.backfill().historyStatus());
		var missing = new Fixture();
		missing.reply("{\"data\":[{\"id\":\"1\",\"author_id\":\"7\"}]}");
		var report = missing.service.sync();
		assertTrue(report.partial());
		assertEquals(1, report.recent().scannedCount());
		assertTrue(report.recent().scanCountKnown());
		assertEquals(0, report.recent().pagesSaved());
		assertTrue(missing.stored.isEmpty());
	}
	@Test
	void standaloneSyncReturnsTheSavedPageWhenIts401RetryUsesTheLastRequest() throws Exception {
		for (boolean history : List.of(false, true)) {
			var f = new Fixture();
			f.state("resume-here", 5, "ACTIVE");
			f.reply(401, "{}");
			f.reply(page(ids(1, 5), "next-page"));
			var result = history ? f.service.syncContinuation(5, 2) : f.service.syncRecent(5, 2);

			assertEquals(2, f.likesRequests().size());
			assertEquals(f.likesRequests().getFirst().uri(), f.likesRequests().getLast().uri());
			assertEquals(1, result.pagesFetched());
			assertEquals(5, result.newCount());
			assertEquals(5, f.stored.size());
			assertTrue(result.hasMore());
			assertTrue(result.stoppedByMaxPages());
			assertFalse(result.stoppedByInvalidToken());
			assertEquals(history ? "next-page" : "resume-here", f.saved.nextToken());
		}
	}

	@Test
	void standaloneRetryDeniedInsideALaterPageStillFailsAndKeepsTheLastSavedCursor() throws Exception {
		var f = new Fixture();
		f.state("resume-here", 5, "ACTIVE");
		f.reply(page(ids(1, 5), "retry-this-page"));
		f.reply(401, "{}");

		var failure = assertThrows(XApiException.class, () -> f.service.syncContinuation(5, 2));
		assertTrue(failure.getMessage().contains("PAGE_BUDGET"));
		assertEquals(2, f.likesRequests().size());
		assertEquals(5, f.stored.size());
		assertEquals("retry-this-page", f.saved.nextToken());
	}

	@Test
	void legacyRoutesReserveEveryHttpAttemptAndPreserveHistoryOnBudgetExhaustion() throws Exception {
		for (boolean history : List.of(false, true)) {
			var f = new Fixture();
			f.state("resume-here", 5, "ACTIVE");
			f.reply(401, "{}");
			var failure = assertThrows(XApiException.class, () -> {
				if (history) f.service.syncContinuation(5, 1);
				else f.service.syncRecent(5, 1);
			});
			assertTrue(failure.getMessage().contains("PAGE_BUDGET"));
			assertEquals(1, f.likesRequests().size());
			assertEquals("resume-here", f.saved.nextToken());
		}
	}

	@Test
	void credentialRetryConsumesBudgetAndCannotSendAnUnbudgetedSecondRequest() throws Exception {
		for (int pages : List.of(1, 2)) {
			var f = new Fixture(new XLikeSyncBudget(5, 1, pages, 10, 50));
			f.reply(401, "{}"); f.reply(page(ids(1, 5), null));
			var report = f.service.sync();
			assertEquals(pages, f.likesRequests().size());
			assertEquals(pages, report.recent().pagesRequested());
			assertEquals(pages == 1 ? "PAGE_BUDGET" : "CAUGHT_UP", report.recent().stopReason());
			assertEquals(pages == 1, report.partial());
		}
	}

	@Test
	void saveOrCursorFailureReportsCommittedDataAndDoesNotLoseRetryPosition() throws Exception {
		for (boolean cursorFailure : List.of(false, true)) {
			var f = new Fixture(new XLikeSyncBudget(5, 1, 3, 15, 50));
			f.state("old", 5, "ACTIVE");
			f.backlog("tail", 5, List.of("4", "5"));
			f.reply(page(ids(1, 5), "past-anchor")); f.reply(page(ids(6, 10), "next"));
			if (cursorFailure) doThrow(new IllegalStateException("fixture")).when(f.state).advance("next", 5);
			else doThrow(new IllegalStateException("fixture")).when(f.persistence)
					.saveOrderedPage(any(), anyLong(), eq(true), anySet());
			var report = f.backfill();
			assertTrue(report.partial());
			assertEquals(cursorFailure ? "STATE_FAILURE" : "SAVE_FAILURE", report.history().stopReason());
			assertEquals(cursorFailure ? 5 : 0, report.history().newCount());
			assertEquals("old", f.saved.nextToken());
		}
	}
	@Test
	void backfillSpendsTheWholeLimitOnTheBacklogAndHistoryOnlyGetsWhatIsLeftOnceItIsDone() throws Exception {
		for (var limits : List.of(new XLikeSyncBudget(25, 4, 4, 200, 200), new XLikeSyncBudget(25, 4, 6, 100, 200))) {
			var f = new Fixture(limits);
			f.recentState = new XLikeSyncStateRepository.RecentState("r1", 25, "ACTIVE", null,
					ids(1, 25), 0, 10000, 0, false);
			f.state("h1", 5, "ACTIVE");
			f.reply(page(ids(26, 50), "r2"));
			f.reply(page(ids(51, 75), "r3"));
			f.reply(page(ids(76, 100), "r4"));
			f.reply(page(ids(101, 125), "r5"));
			var report = f.backfill();
			assertFalse(report.partial());
			assertEquals(4, report.recent().pagesSaved(), "no request slot or reads held back for History");
			assertEquals(0, report.history().pagesRequested());
			assertEquals("WAIT_BACKLOG", report.history().stopReason());
			assertTrue(f.likesRequests().stream().allMatch(r -> r.uri().getQuery().contains("pagination_token=")),
					"backfill never reads the first page");
			assertTrue(f.likesRequests().getFirst().uri().getQuery().contains("pagination_token=r1"));
			assertEquals("h1", f.saved.nextToken());
		}
		var f = new Fixture(new XLikeSyncBudget(25, 4, 4, 200, 200));
		f.recentState = new XLikeSyncStateRepository.RecentState("r1", 25, "ACTIVE", ids(29, 30), ids(1, 25), 0, 10000, 0, false);
		f.state("h1", 5, "ACTIVE");
		f.reply(page(ids(26, 30), "past-anchor"));
		f.reply(page(ids(501, 505), "h2"));
		f.reply(page(ids(506, 510), "h3"));
		f.reply(page(ids(511, 515), "h4"));
		var report = f.backfill();
		assertEquals("VERIFY", report.recentStatus());
		assertEquals(3, report.history().pagesSaved(), "History gets the rest once the backlog is done");
		assertTrue(f.likesRequests().get(1).uri().getQuery().contains("pagination_token=h1"));
		assertEquals("h4", f.saved.nextToken());
	}
	@Test
	void preflightUsesSavedPageSizesAndAvoidsEvenAnAccountRequestWhenTheNextPageCannotFit() throws Exception {
		for (String status : List.of("ACTIVE", "VERIFY", "CAUGHT_UP")) {
			var f = new Fixture();
			f.service.setReadLimit(() -> 25);
			f.recentState = new XLikeSyncStateRepository.RecentState("recent", 50, status, ids(1, 50),
					ids(1, 50), 0, 10000, 0, false);
			f.state("history", 100, "ACTIVE");
			var report = f.service.sync(25, XLikeSyncMode.CONTINUE_BACKFILL);
			assertTrue(f.requests.isEmpty());
			assertFalse(report.partial());
			boolean backlog = "ACTIVE".equals(status);
			assertEquals(backlog ? 50 : 100, report.readLimitNeeded(), "the next page this button would read");
			assertEquals(status, report.recentStatus());
			assertEquals("MORE", report.historyStatus());
			assertEquals("SCAN_BUDGET", (backlog ? report.recent() : report.history()).stopReason());
			assertEquals("recent", f.recentState.nextToken());
			assertEquals("history", f.saved.nextToken());
		}
		var f = new Fixture();
		f.service.setReadLimit(() -> 25);
		f.backlog("recent", 25);
		f.headState = new XLikeSyncStateRepository.RecentState("head", 50, "ACTIVE", List.of("b1", "b2"), ids(1, 50),
				0, 20000, 10000, false);
		var report = f.service.sync(25, XLikeSyncMode.LATEST_FIRST);
		assertTrue(f.requests.isEmpty(), "an open head sweep is checked with its own page size");
		assertEquals(50, report.readLimitNeeded());
		assertEquals("SCAN_BUDGET", report.head().stopReason());
	}
	@Test
	void theHeadCheckUsesThisSyncsPageSizeAndComparesTheSavedWindowPrefix() throws Exception {
		var f = new Fixture();
		f.service.setReadLimit(() -> 25);
		f.recentState = new XLikeSyncStateRepository.RecentState(null, 100, "VERIFY", ids(1, 100),
				ids(1, 100), 0, 10000, 0, false);
		f.state("history", 5, "ACTIVE");
		f.reply(page(ids(1, 25), "more"));
		var report = f.latest();
		assertTrue(f.likesRequests().getFirst().uri().getQuery().contains("max_results=25"));
		assertEquals("CAUGHT_UP", report.recentStatus(), "the first 25 of the saved 100 are unchanged");
		assertEquals(0, report.history().pagesRequested());
		assertNull(report.readLimitNeeded());
	}
	@Test
	void aHistoryPageLargerThanTheLimitSaysWhatItNeedsOnceTheBacklogIsDone() throws Exception {
		var f = new Fixture();
		f.service.setReadLimit(() -> 25);
		f.recentState = new XLikeSyncStateRepository.RecentState("recent", 25, "ACTIVE", List.of("1", "2"),
				List.of("9", "10"), 0, 10000, 0, false);
		f.state("history", 100, "ACTIVE");
		f.reply(page(ids(3, 4), "still-recent"));
		var active = f.backfill();
		assertEquals("ACTIVE", active.recentStatus());
		assertEquals("WAIT_BACKLOG", active.history().stopReason());
		assertNull(active.readLimitNeeded(), "the backlog page fits; History simply waits for it");
		f.reply(page(ids(1, 2), "after-anchor"));
		var verify = f.backfill();
		assertEquals("VERIFY", verify.recentStatus());
		assertEquals("VERIFY_PENDING", verify.recent().stopReason());
		assertEquals("MORE", verify.historyStatus());
		assertEquals(100, verify.readLimitNeeded());
		assertEquals("history", f.saved.nextToken());
	}
	@Test
	void reportSeparatesNewUnsupportedFromThoseAlreadySeen() throws Exception {
		var f = new Fixture();
		f.stored.put("1", XLikeStatus.UNSUPPORTED);
		f.reply(page(ids(1, 3), null)
				.replace(",\"attachments\":{\"media_keys\":[\"photo\"]}", ""));
		var phase = f.service.sync().recent();
		assertEquals(3, phase.scannedCount());
		assertEquals(1, phase.existingCount());
		assertEquals(1, phase.existingUnsupportedCount());
		assertEquals(2, phase.newCount());
		assertEquals(2, phase.newUnsupportedCount());
	}

	private static List<String> ids(int first, int last) {
		return IntStream.rangeClosed(first, last).mapToObj(Integer::toString).toList();
	}

	static String page(List<String> ids, String next) {
		String posts = String.join(",", ids.stream().map(id -> "{\"id\":\"" + id
				+ "\",\"author_id\":\"7\",\"created_at\":\"2000-01-01T00:00:00Z\",\"attachments\":{\"media_keys\":[\"photo\"]}}").toList());
		return "{\"data\":[" + posts + "],\"includes\":{\"users\":[{\"id\":\"7\",\"username\":\"artist\",\"name\":\"Artist\"}],"
				+ "\"media\":[{\"media_key\":\"photo\",\"type\":\"photo\",\"url\":\"https://example.test/same.jpg\"}]},\"meta\":{"
				+ (next == null ? "" : "\"next_token\":\"" + next + "\"") + "}}";
	}

	static class Fixture {
		final List<HttpRequest> requests = new ArrayList<>();
		final Queue<HttpResponse<String>> replies = new ArrayDeque<>();
		final Map<String, XLikeStatus> stored = new HashMap<>();
		final Map<String, Long> order = new HashMap<>();
		final Set<String> seen = new HashSet<>();
		final XLikeRepository items = mock(XLikeRepository.class);
		final XLikeMediaRepository media = mock(XLikeMediaRepository.class);
		final XLikeSyncStateRepository state = mock(XLikeSyncStateRepository.class);
		final XTokenManager tokens = mock(XTokenManager.class);
		final XLikePersistenceService persistence = spy(new XLikePersistenceService(items, media, state));
		XLikeSyncService service;
		final XApiClient api;
		final XLikeSyncBudget limits;
		java.util.function.Function<HttpRequest,HttpResponse<String>> responder;
		XLikeSyncStateRepository.RecentState recentState;
		final Set<String> recentSeen = new HashSet<>();
		XLikeSyncStateRepository.RecentState headState;
		final Set<String> headSeen = new HashSet<>();
		XLikeSyncStateRepository.State saved;

		Fixture() throws Exception { this(new XLikeSyncBudget(25, 2, 6, 100, 50)); }
		@SuppressWarnings("unchecked")
		Fixture(XLikeSyncBudget budget) throws Exception {
			limits = budget;
			var http = mock(HttpClient.class);
			when(http.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenAnswer(call -> {
				HttpRequest request = call.getArgument(0); requests.add(request);
				if (request.uri().getPath().endsWith("/me")) return response(200, "{\"data\":{\"id\":\"9\"}}");
				if (responder != null) return responder.apply(request);
				assertFalse(replies.isEmpty(), "Unexpected extra Likes request");
				return replies.remove();
			});
			when(tokens.currentAccessToken()).thenReturn("fixture-credential");
			when(tokens.refreshAfterRejection(anyString())).thenReturn("fixture-refreshed");
			when(items.insertIfAbsent(any(), anyLong())).thenAnswer(call -> {
				XLikeCandidate candidate = call.getArgument(0);
				if (stored.containsKey(candidate.xPostId())) return null;
				stored.put(candidate.xPostId(), candidate.status()); order.put(candidate.xPostId(), call.getArgument(1));
				return (long) stored.size();
			});
			when(items.findStatusByPostId(anyString())).thenAnswer(call -> stored.get(call.getArgument(0)));
			when(items.highestLikesOrder()).thenAnswer(call -> Math.max(0, order.values().stream().mapToLong(Long::longValue).max().orElse(0)));
			when(items.lowestLikesOrder()).thenAnswer(call -> Math.min(0, order.values().stream().mapToLong(Long::longValue).min().orElse(0)));
			doAnswer(call -> {
				String id = call.getArgument(0); boolean history = call.getArgument(2);
				long rank = call.getArgument(1);
				if (history ? order.getOrDefault(id, 0L) <= 0 : order.getOrDefault(id, 0L) < rank) order.put(id, rank);
				return null;
			}).when(items).updateLikesOrder(anyString(), anyLong(), anyBoolean());
			doAnswer(call -> {
				String id = call.getArgument(0); long rank = call.getArgument(1), floor = call.getArgument(2);
				long first = call.getArgument(3), last = call.getArgument(4), old = order.getOrDefault(id,0L);
				if (old <= floor || (old >= last && old <= first)) order.put(id,rank);
				return null;
			}).when(items).updateRecentOrder(anyString(),anyLong(),anyLong(),anyLong(),anyLong());
			when(state.loadRecent()).thenAnswer(call -> Optional.ofNullable(recentState));
			when(state.recentHasSeen(anyString())).thenAnswer(call -> recentSeen.contains(call.getArgument(0)));
			doAnswer(call -> { saveRecent(call.getArgument(0)); return null; }).when(state).saveRecent(any());
			doAnswer(call -> { recentSeen.clear(); saveRecent(call.getArgument(0)); return null; }).when(state).restartRecent(any());
			when(state.loadHead()).thenAnswer(call -> Optional.ofNullable(headState));
			when(state.headHasSeen(anyString())).thenAnswer(call -> headSeen.contains(call.getArgument(0)));
			doAnswer(call -> {
				headState = call.getArgument(0);
				if (headState.nextToken() != null && "ACTIVE".equals(headState.status())) headSeen.add(headState.nextToken());
				return null;
			}).when(state).saveHead(any());
			doAnswer(call -> { headState = null; headSeen.clear(); return null; }).when(state).clearHead();
			when(state.load()).thenAnswer(call -> Optional.ofNullable(saved));
			when(state.hasSeen(anyString())).thenAnswer(call -> seen.contains(call.getArgument(0)));
			doAnswer(call -> { state(call.getArgument(0), call.getArgument(1), "ACTIVE"); return null; })
					.when(state).advance(anyString(), anyInt());
			doAnswer(call -> { saved = new XLikeSyncStateRepository.State(null, call.getArgument(0), "INVALID"); return null; })
					.when(state).markInvalid(anyInt());
			doAnswer(call -> { saved = new XLikeSyncStateRepository.State(null, call.getArgument(0), "COMPLETE"); seen.clear(); return null; })
					.when(state).markComplete(anyInt());
			doAnswer(call -> { saved = null; seen.clear(); return null; }).when(state).clear();
			api = new XApiClient(http, new ObjectMapper(), true, "https://example.test", tokens);
			service = newService();
		}
		XLikeSyncService newService() { return new XLikeSyncService(api,persistence,items,media,state,5,3,limits); }
		XLikeSyncReport latest() { return service.sync(null, XLikeSyncMode.LATEST_FIRST); }
		XLikeSyncReport backfill() { return service.sync(null, XLikeSyncMode.CONTINUE_BACKFILL); }
		/** A backlog sweep with a saved cursor and a head window of Posts that are not in the fixture. */
		void backlog(String cursor, int size) { backlog(cursor, size, null); }
		/**
		 * With {@code anchor}, the sweep ends by joining it (VERIFY) instead of at X's natural end. A sweep that reaches
		 * the natural end has read every older Like, so History would be complete and the History tests had nothing to read.
		 */
		void backlog(String cursor, int size, List<String> anchor) {
			recentState = new XLikeSyncStateRepository.RecentState(cursor, size, "ACTIVE", anchor, List.of("b1", "b2"),
					0, 10000, 0, false);
		}
		void saveRecent(XLikeSyncStateRepository.RecentState value) {
			recentState = value;
			if (value.nextToken()!=null && "ACTIVE".equals(value.status())) recentSeen.add(value.nextToken());
		}
		void state(String token, int size, String status) { saved = new XLikeSyncStateRepository.State(token, size, status); if (token != null) seen.add(token); }
		void reply(String body) { reply(200, body); }
		void reply(int status, String body) { replies.add(response(status, body)); }
		List<HttpRequest> likesRequests() { return requests.stream().filter(r -> r.uri().getPath().endsWith("liked_tweets")).toList(); }
		@SuppressWarnings("unchecked")
		static HttpResponse<String> response(int status, String body) {
			HttpResponse<String> response = mock(HttpResponse.class);
			when(response.statusCode()).thenReturn(status); when(response.body()).thenReturn(body);
			return response;
		}
	}
}
