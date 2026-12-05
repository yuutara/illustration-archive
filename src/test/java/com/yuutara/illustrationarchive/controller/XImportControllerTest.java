package com.yuutara.illustrationarchive.controller;

import com.yuutara.illustrationarchive.dto.XLikeInboxItem;
import com.yuutara.illustrationarchive.dto.XLikeInboxPage;
import com.yuutara.illustrationarchive.dto.XLikeMedia;
import com.yuutara.illustrationarchive.dto.XLikeSyncSummary;
import com.yuutara.illustrationarchive.dto.XLikeSyncReport;
import com.yuutara.illustrationarchive.service.XApiException;
import com.yuutara.illustrationarchive.service.XLikeSyncService;
import com.yuutara.illustrationarchive.service.XImportService;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.time.Instant;
import java.util.List;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class XImportControllerTest {
	@Test
	void combinedSyncReturnsStageCountsAndPartialCompletionWithoutExposingTokens() throws Exception {
		var service = mock(XLikeSyncService.class);
		var recent = new XLikeSyncReport.Phase(2, 2, 30, 50, 5, 25, 2, 1, true, true, "RECENT_WINDOW", null);
		var history = new XLikeSyncReport.Phase(1, 0, 0, 5, 0, 0, 0, 0, false, true, "API_FAILURE", 429);
		when(service.sync(null, com.yuutara.illustrationarchive.service.XLikeSyncMode.LATEST_FIRST)).thenReturn(new XLikeSyncReport(recent, history, 6, 100, 50, true, "MORE", "ACTIVE"));
		mvc(service).perform(post("/api/x-import/sync"))
				.andExpect(status().isOk()).andExpect(jsonPath("$.recent.newCount").value(5))
				.andExpect(jsonPath("$.history.pagesRequested").value(1))
				.andExpect(jsonPath("$.history.pagesSaved").value(0))
				.andExpect(jsonPath("$.history.upstreamStatus").value(429))
				.andExpect(jsonPath("$.partial").value(true))
				.andExpect(jsonPath("$.historyStatus").value("MORE"))
				.andExpect(jsonPath("$.recentStatus").value("ACTIVE"))
				.andExpect(content().string(not(containsString("nextToken"))));
		verify(service).sync(null, com.yuutara.illustrationarchive.service.XLikeSyncMode.LATEST_FIRST);
	}
	@Test
	void theSyncModeIsPassedThroughAndAnUnknownModeOrARunningSyncIsRefused() throws Exception {
		var service = mock(XLikeSyncService.class);
		var phase = new XLikeSyncReport.Phase(0, 0, 0, 0, 0, 0, 0, 0, true, false, "SKIPPED_BY_MODE", null);
		when(service.sync(100, com.yuutara.illustrationarchive.service.XLikeSyncMode.CONTINUE_BACKFILL))
				.thenReturn(new XLikeSyncReport(phase, phase, 0, 100, 0, false, "COMPLETE", "CAUGHT_UP"));
		when(service.sync(null, com.yuutara.illustrationarchive.service.XLikeSyncMode.LATEST_FIRST))
				.thenThrow(new com.yuutara.illustrationarchive.service.XSyncInProgressException());
		mvc(service).perform(post("/api/x-import/sync?readLimit=100&mode=CONTINUE_BACKFILL"))
				.andExpect(status().isOk()).andExpect(jsonPath("$.recent.stopReason").value("SKIPPED_BY_MODE"));
		mvc(service).perform(post("/api/x-import/sync?mode=LATEST_FIRST"))
				.andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("SYNC_IN_PROGRESS"));
		mvc(service).perform(post("/api/x-import/sync?mode=EVERYTHING"))
				.andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
		verify(service).sync(100, com.yuutara.illustrationarchive.service.XLikeSyncMode.CONTINUE_BACKFILL);
	}
	@Test
	void importEndpointReturnsPerPostSummary() throws Exception {
		XImportService imports = mock(XImportService.class);
		when(imports.importSelected(List.of(1L, 2L))).thenReturn(new XImportService.Summary(2, 1, 1, 0,
				List.of(new XImportService.ItemResult(1, "SUCCESS", 20L, null),
						new XImportService.ItemResult(2, "DUPLICATE", null, "duplicate photo"))));
		MockMvc mvc = MockMvcBuilders.standaloneSetup(new XImportController(mock(XLikeSyncService.class), imports)).build();
		mvc.perform(post("/api/x-import/inbox/import")
				.contentType("application/json").content("{\"itemIds\":[1,2]}"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.successCount").value(1))
				.andExpect(jsonPath("$.duplicateCount").value(1))
				.andExpect(jsonPath("$.items[0].illustrationId").value(20))
				.andExpect(jsonPath("$.items[1].status").value("DUPLICATE"));
		verify(imports).importSelected(List.of(1L, 2L));
	}

	@Test
	void syncEndpointReturnsSummaryAndUsesDefaultWhenSizeMissing() throws Exception {
		XLikeSyncService service = mock(XLikeSyncService.class);
		MockMvc mvc = mvc(service);
		when(service.syncRecent(null, null)).thenReturn(new XLikeSyncSummary(1, 1, 1, 0, 1, 0, true, true, false));

		mvc.perform(post("/api/x-import/sync/recent"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.fetchedCount").value(1))
				.andExpect(jsonPath("$.newCount").value(1))
				.andExpect(jsonPath("$.hasMore").value(true))
				.andExpect(jsonPath("$.pagesFetched").value(1))
				.andExpect(jsonPath("$.stoppedByMaxPages").value(true));
		verify(service).syncRecent(null, null);
	}

	@Test
	void historyContinuationHasItsOwnEndpoint() throws Exception {
		XLikeSyncService service = mock(XLikeSyncService.class);
		when(service.syncContinuation(5, 2))
				.thenReturn(new XLikeSyncSummary(2, 10, 8, 2, 8, 0, true, true, false));

		mvc(service).perform(post("/api/x-import/sync/continuation?maxResults=5&maxPages=2"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.pagesFetched").value(2))
				.andExpect(jsonPath("$.stoppedByMaxPages").value(true));
		verify(service).syncContinuation(5, 2);
	}

	@Test
	void invalidContinuationCanBeResetExplicitly() throws Exception {
		XLikeSyncService service = mock(XLikeSyncService.class);

		mvc(service).perform(post("/api/x-import/sync/continuation/reset"))
				.andExpect(status().isNoContent());
		verify(service).resetInvalidContinuation();
	}

	@Test
	void localInboxExposesInvalidProgressAndRecentResetRequiresNoSync() throws Exception {
		var service = mock(XLikeSyncService.class);
		when(service.inbox(null, null)).thenReturn(new XLikeInboxPage(List.of(), 0, 24, 351, 15,
				new XLikeSyncReport.Progress("INVALID", "INVALID", true, "OK", null, null, null)));
		mvc(service).perform(get("/api/x-import/inbox"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.syncProgress.recentStatus").value("INVALID"))
				.andExpect(jsonPath("$.syncProgress.historyStatus").value("INVALID"))
				.andExpect(jsonPath("$.syncProgress.unscannedIntervals").value(true))
				.andExpect(jsonPath("$.syncProgress.accountStatus").value("OK"))
				.andExpect(content().string(not(containsString("nextToken"))))
				.andExpect(content().string(not(containsString("anchorIds"))));
		mvc(service).perform(post("/api/x-import/sync/recent/reset")).andExpect(status().isNoContent());
		verify(service).resetInvalidRecent();
		org.mockito.Mockito.verify(service, org.mockito.Mockito.never()).sync(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any());
	}

	@Test
	void inboxReturnsOrderedMediaAndPostTime() throws Exception {
		XLikeSyncService service = mock(XLikeSyncService.class);
		MockMvc mvc = mvc(service);
		when(service.inbox(null, null)).thenReturn(new XLikeInboxPage(List.of(new XLikeInboxItem(7L, "11", "Artist", "artist",
				"text", Instant.parse("2026-09-25T09:00:00Z"), Instant.parse("2026-09-29T09:00:00Z"),
				List.of(new XLikeMedia("p1", 0, "photo", "https://img/1", 100, 200)))), 0, 24, 25, 2));

		mvc.perform(get("/api/x-import/inbox"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.page").value(0))
				.andExpect(jsonPath("$.size").value(24))
				.andExpect(jsonPath("$.totalItems").value(25))
				.andExpect(jsonPath("$.totalPages").value(2))
				.andExpect(jsonPath("$.items[0].id").value(7))
				.andExpect(jsonPath("$.items[0].xPostId").value("11"))
				.andExpect(jsonPath("$.items[0].authorDisplayName").value("Artist"))
				.andExpect(jsonPath("$.items[0].authorUsername").value("artist"))
				.andExpect(jsonPath("$.items[0].postText").value("text"))
				.andExpect(jsonPath("$.items[0].postCreatedAt").value("2026-09-25T09:00:00Z"))
				.andExpect(jsonPath("$.items[0].discoveredAt").value("2026-09-29T09:00:00Z"))
				.andExpect(jsonPath("$.items[0].media[0].sortOrder").value(0))
				.andExpect(jsonPath("$.items[0].media[0].sourceUrl").value("https://img/1"))
				.andExpect(jsonPath("$.items[0].media[0].width").value(100));
		verify(service).inbox(null, null);
	}

	@Test
	void putBackAndRecentlySkippedForwardToTheService() throws Exception {
		XLikeSyncService service = mock(XLikeSyncService.class);
		when(service.unskip(List.of(3L, 4L), "0b6f6e5c-6a7d-4f0e-9b1e-2f6c8a1d3e4f")).thenReturn(new XLikeSyncService.UnskipSummary(2, 1));
		when(service.sync(50, com.yuutara.illustrationarchive.service.XLikeSyncMode.LATEST_FIRST)).thenThrow(new com.yuutara.illustrationarchive.service.XSyncReadLimitChangedException(200));
		when(service.skipped(1, 40)).thenReturn(new XLikeInboxPage(List.of(new XLikeInboxItem(3L, "33", "Artist", "artist",
				null, null, Instant.parse("2026-11-01T09:00:00Z"), List.of())), 1, 40, 41, 2));
		when(service.unskip(List.of(), null)).thenThrow(new IllegalArgumentException("itemIds must contain at least one positive item id."));

		mvc(service).perform(post("/api/x-import/sync?readLimit=50"))
				.andExpect(status().isConflict())
				.andExpect(jsonPath("$.code").value("READ_LIMIT_CHANGED"))
				.andExpect(jsonPath("$.readLimit").value(200));
		mvc(service).perform(patch("/api/x-import/inbox/unskip").contentType("application/json")
						.content("{\"itemIds\":[3,4],\"skipToken\":\"0b6f6e5c-6a7d-4f0e-9b1e-2f6c8a1d3e4f\"}"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.requestedCount").value(2))
				.andExpect(jsonPath("$.restoredCount").value(1));
		mvc(service).perform(patch("/api/x-import/inbox/unskip").contentType("application/json").content("{\"itemIds\":[]}"))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
		mvc(service).perform(get("/api/x-import/inbox/skipped?page=1&size=40"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.items[0].id").value(3))
				.andExpect(jsonPath("$.totalItems").value(41))
				.andExpect(jsonPath("$.syncProgress").doesNotExist());
	}

	@Test
	void inboxForwardsPageParametersAndRejectsInvalidValues() throws Exception {
		XLikeSyncService service = mock(XLikeSyncService.class);
		when(service.inbox(1, 24)).thenReturn(new XLikeInboxPage(List.of(), 1, 24, 24, 1));
		when(service.inbox(-1, 24)).thenThrow(new IllegalArgumentException("page must be greater than or equal to 0."));
		when(service.inbox(0, 101)).thenThrow(new IllegalArgumentException("size must be between 1 and 100."));
		mvc(service).perform(get("/api/x-import/inbox?page=1&size=24"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.items").isEmpty())
				.andExpect(jsonPath("$.page").value(1));
		mvc(service).perform(get("/api/x-import/inbox?page=-1&size=24"))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
		mvc(service).perform(get("/api/x-import/inbox?page=0&size=101"))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
	}

	@Test
	void mapsValidationAndUpstreamErrorsWithoutSecret() throws Exception {
		XLikeSyncService service = mock(XLikeSyncService.class);
		MockMvc mvc = mvc(service);
		String unauthorized = "X rejected the current access credential. Check the credential in X Developer, update the local configuration, restart the application, and retry.";
		String forbidden = "X denied this request. Possible causes include an invalid credential, a credential not valid for this endpoint, insufficient app or user permissions, or other access conditions. Check the credential and app/user permissions in X Developer.";
		when(service.syncRecent(4, null)).thenThrow(new IllegalArgumentException("maxResults must be between 5 and 100."));
		when(service.syncRecent(5, 0)).thenThrow(new IllegalArgumentException("maxPages must be between 1 and 10."));
		when(service.syncRecent(5, null)).thenThrow(new XApiException(unauthorized, 401));
		when(service.syncRecent(6, null)).thenThrow(new XApiException("X API rate limit reached; retry manually later.", 429));
		when(service.syncRecent(7, null)).thenThrow(new XApiException(forbidden, 403));
		when(service.syncRecent(8, null)).thenThrow(new XApiException("X API request failed with HTTP 500.", 500));

		mvc.perform(post("/api/x-import/sync/recent?maxResults=4"))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
		mvc.perform(post("/api/x-import/sync/recent?maxResults=5&maxPages=0"))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.message").value("maxPages must be between 1 and 10."));
		mvc.perform(post("/api/x-import/sync/recent?maxResults=5"))
				.andExpect(status().isBadGateway())
				.andExpect(jsonPath("$.code").value("X_CREDENTIAL_REJECTED"))
				.andExpect(jsonPath("$.upstreamStatus").value(401))
				.andExpect(jsonPath("$.message").value(unauthorized))
				.andExpect(content().string(not(containsString("test-secret"))))
				.andExpect(content().string(not(containsString("Authorization"))));
		mvc.perform(post("/api/x-import/sync/recent?maxResults=7"))
				.andExpect(status().isBadGateway())
				.andExpect(jsonPath("$.code").value("X_ACCESS_DENIED"))
				.andExpect(jsonPath("$.upstreamStatus").value(403))
				.andExpect(jsonPath("$.message").value(forbidden))
				.andExpect(content().string(not(containsString("test-secret"))))
				.andExpect(content().string(not(containsString("Authorization"))));
		mvc.perform(post("/api/x-import/sync/recent?maxResults=6"))
				.andExpect(status().isTooManyRequests())
				.andExpect(jsonPath("$.code").value("X_API_ERROR"))
				.andExpect(jsonPath("$.upstreamStatus").value(429));
		mvc.perform(post("/api/x-import/sync/recent?maxResults=8"))
				.andExpect(status().isBadGateway())
				.andExpect(jsonPath("$.code").value("X_API_ERROR"))
				.andExpect(jsonPath("$.upstreamStatus").value(500));
	}

	@Test
	void skipEndpointReturnsActualCount() throws Exception {
		XLikeSyncService service = mock(XLikeSyncService.class);
		when(service.skip(List.of(1L, 2L, 99L)))
				.thenReturn(new XLikeSyncService.SkipSummary(3, 2));

		mvc(service).perform(patch("/api/x-import/inbox/skip")
				.contentType("application/json")
				.content("{\"itemIds\":[1,2,99]}"))
				.andExpect(status().isOk())
				.andExpect(jsonPath("$.requestedCount").value(3))
				.andExpect(jsonPath("$.skippedCount").value(2));
	}

	@Test
	void emptyIdsReturnClearBadRequest() throws Exception {
		XLikeSyncService service = mock(XLikeSyncService.class);
		when(service.skip(List.of())).thenThrow(new IllegalArgumentException(
				"itemIds must contain at least one positive item id."));

		mvc(service).perform(patch("/api/x-import/inbox/skip")
				.contentType("application/json")
				.content("{\"itemIds\":[]}"))
				.andExpect(status().isBadRequest())
				.andExpect(jsonPath("$.code").value("INVALID_REQUEST"))
				.andExpect(jsonPath("$.message").value("itemIds must contain at least one positive item id."));
	}

	private MockMvc mvc(XLikeSyncService service) {
		return MockMvcBuilders.standaloneSetup(new XImportController(service, mock(XImportService.class))).build();
	}
}
