package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.XLikeInboxItem;
import com.yuutara.illustrationarchive.dto.XLikeCandidate;
import com.yuutara.illustrationarchive.dto.XLikePage;
import com.yuutara.illustrationarchive.dto.XLikeStatus;
import com.yuutara.illustrationarchive.dto.XLikeSyncSummary;
import com.yuutara.illustrationarchive.dto.XLikeMedia;
import com.yuutara.illustrationarchive.repository.XLikeMediaRepository;
import com.yuutara.illustrationarchive.repository.XLikeRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.when;

class XLikeSyncServiceTest {
	@Test
	void inboxKeepsNewestFirstAndOrdersEachItemsMedia() {
		XLikeRepository items = mock(XLikeRepository.class);
		XLikeMediaRepository media = mock(XLikeMediaRepository.class);
		XLikeSyncService service = new XLikeSyncService(mock(XApiClient.class),
				mock(XLikePersistenceService.class), items, media, mock(XLikeSyncStateRepository.class), 5, 3, new XLikeSyncBudget(25, 2, 6, 100, 50));
		Instant recent = Instant.parse("2026-09-25T09:00:00Z");
		Instant older = Instant.parse("2026-09-24T09:00:00Z");
		when(items.countPending()).thenReturn(3L);
		when(items.findPendingPage(2, 0L)).thenReturn(List.of(
				new XLikeInboxItem(2, "new", "New", "new", "recent", older, recent, List.of()),
				new XLikeInboxItem(1, "old", "Old", "old", "older", recent, older, List.of())));
		when(media.findForItemIds(List.of(2L, 1L))).thenReturn(List.of(
				new XLikeMediaRepository.PendingMedia(1, new XLikeMedia("old-photo", 0, "photo", "https://img/old", 1, 2)),
				new XLikeMediaRepository.PendingMedia(2, new XLikeMedia("first", 0, "photo", "https://img/1", 3, 4)),
				new XLikeMediaRepository.PendingMedia(2, new XLikeMedia("second", 1, "photo", "https://img/2", 5, 6))));

		var result = service.inbox(0, 2);
		List<XLikeInboxItem> inbox = result.items();

		assertEquals(List.of("new", "old"), inbox.stream().map(XLikeInboxItem::xPostId).toList());
		assertEquals(List.of("first", "second"), inbox.get(0).media().stream().map(XLikeMedia::mediaKey).toList());
		assertEquals(3, result.totalItems());
		assertEquals(2, result.totalPages());
		verify(media).findForItemIds(List.of(2L, 1L));
	}

	@Test
	void inboxValidatesPaginationAndLeavesOutOfRangePageEmpty() {
		XLikeRepository items = mock(XLikeRepository.class);
		XLikeMediaRepository media = mock(XLikeMediaRepository.class);
		XLikeSyncService service = new XLikeSyncService(mock(XApiClient.class),
				mock(XLikePersistenceService.class), items, media, mock(XLikeSyncStateRepository.class), 5, 3, new XLikeSyncBudget(25, 2, 6, 100, 50));
		assertThrows(IllegalArgumentException.class, () -> service.inbox(-1, 24));
		assertThrows(IllegalArgumentException.class, () -> service.inbox(0, 0));
		assertThrows(IllegalArgumentException.class, () -> service.inbox(0, 101));
		verifyNoInteractions(items, media);
		when(items.countPending()).thenReturn(25L);
		when(items.findPendingPage(24, 24L)).thenReturn(List.of(
				new XLikeInboxItem(25, "last", "Artist", "artist", null, null,
						Instant.parse("2026-09-29T09:00:00Z"), List.of())));
		when(media.findForItemIds(List.of(25L))).thenReturn(List.of(
				new XLikeMediaRepository.PendingMedia(25, new XLikeMedia("last-photo", 0,
						"photo", "https://img/last", 100, 100))));
		assertEquals(2, service.inbox(1, 24).totalPages());
		assertEquals("last-photo", service.inbox(1, 24).items().get(0).media().get(0).mediaKey());
		verify(items, times(2)).findPendingPage(24, 24L);
		assertTrue(service.inbox(2, 24).items().isEmpty());
		verify(media, times(2)).findForItemIds(List.of(25L));
		verifyNoMoreInteractions(media);
	}

	@Test
	void loginReplacedDuringUserLookupCannotRecordOrBindThePreviousAccount() {
		var client = mock(XApiClient.class);
		var state = mock(XLikeSyncStateRepository.class);
		var service = service(client, mock(XLikePersistenceService.class), state);
		var generation = new AtomicReference<>("before");
		service.setEvidence(new IntegrationEvidence() {
			@Override public String xAttempt() { return generation.get(); }
		});
		when(client.resolveUser()).thenAnswer(call -> {
			generation.set("after");
			return new XApiClient.XUser("9", "fixture");
		});
		when(state.hasProgress()).thenReturn(true);
		assertEquals("ACCOUNT_MISMATCH", service.sync().recent().stopReason());
		generation.set("before");
		assertThrows(XApiException.class, () -> service.syncContinuation(5, 1));
		verify(state, org.mockito.Mockito.never()).observeAccount(anyString(), anyString());
		verify(state, org.mockito.Mockito.never()).bindAccount(anyString());
	}

	@Test
	void invalidSizeStopsBeforeAnyNetworkOrDatabaseAccess() {
		XApiClient client = mock(XApiClient.class);
		XLikePersistenceService persistence = mock(XLikePersistenceService.class);
		XLikeSyncService service = new XLikeSyncService(client, persistence,
				mock(XLikeRepository.class), mock(XLikeMediaRepository.class), mock(XLikeSyncStateRepository.class), 5, 3, new XLikeSyncBudget(25, 2, 6, 100, 50));

		assertThrows(IllegalArgumentException.class, () -> service.syncRecent(4, 1));
		assertThrows(IllegalArgumentException.class, () -> service.syncRecent(101, 1));
		assertThrows(IllegalArgumentException.class, () -> service.syncRecent(5, 0));
		assertThrows(IllegalArgumentException.class, () -> service.syncRecent(5, 11));
		verifyNoInteractions(client, persistence);
	}

	@Test
	void onePageWithoutNextTokenReturnsItsCounts() {
		XApiClient client = mock(XApiClient.class);
		XLikePersistenceService persistence = mock(XLikePersistenceService.class);
		XLikePage page = new XLikePage(List.of(), false, null);
		when(client.fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class))).thenReturn(page);
		when(persistence.saveOrderedPage(eq(page), anyLong(), anyBoolean(), anySet())).thenReturn(new XLikeSyncSummary(1, 2, 1, 1, 1, 0, false, false, false));

		XLikeSyncSummary summary = service(client, persistence).syncRecent(null, null);

		assertEquals(1, summary.pagesFetched());
		assertEquals(2, summary.fetchedCount());
		assertEquals(1, summary.newCount());
		assertEquals(1, summary.existingCount());
		assertFalse(summary.hasMore());
		assertFalse(summary.stoppedByMaxPages());
		verify(client).fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class));
		verify(client).resolveUser();
		verifyNoMoreInteractions(client);
	}

	@Test
	void twoPagesAggregateCountsAndUseReturnedToken() {
		XApiClient client = mock(XApiClient.class);
		XLikePersistenceService persistence = mock(XLikePersistenceService.class);
		MemoryContinuation memory = new MemoryContinuation();
		when(client.resolveUser()).thenReturn(new XApiClient.XUser("999", "me"));
		XLikePage first = new XLikePage(List.of(), true, "second");
		XLikePage second = new XLikePage(List.of(), false, null);
		when(client.fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class))).thenReturn(first);
		when(client.fetchRecentLikes(eq("999"), eq(5), eq("second"), any(Runnable.class))).thenReturn(second);
		when(persistence.saveOrderedPage(eq(first), anyLong(), anyBoolean(), anySet())).thenReturn(new XLikeSyncSummary(1, 3, 2, 1, 2, 1, true, false, false));
		when(persistence.saveOrderedPage(eq(second), anyLong(), anyBoolean(), anySet())).thenReturn(new XLikeSyncSummary(1, 2, 1, 1, 1, 0, false, false, false));

		XLikeSyncSummary summary = service(client, persistence, memory.repo).syncRecent(5, 2);

		assertEquals(2, summary.pagesFetched());
		assertEquals(5, summary.fetchedCount());
		assertEquals(3, summary.newCount());
		assertEquals(2, summary.existingCount());
		assertEquals(3, summary.pendingCount());
		assertEquals(1, summary.unsupportedCount());
		assertFalse(summary.hasMore());
		assertFalse(summary.stoppedByMaxPages());
		assertFalse(summary.stoppedByInvalidToken());
		assertNull(memory.saved.get());
		assertTrue(memory.seen.isEmpty());
		verify(client).fetchRecentLikes(eq("999"), eq(5), eq("second"), any(Runnable.class));
	}

	@Test
	void completedSyncChecksLatestAgainWithoutDuplicatesAndFindsLaterLike() {
		XApiClient client = mock(XApiClient.class);
		XLikeRepository items = mock(XLikeRepository.class);
		XLikeMediaRepository media = mock(XLikeMediaRepository.class);
		MemoryContinuation memory = new MemoryContinuation();
		Map<String, XLikeStatus> stored = new HashMap<>();
		when(items.insertIfAbsent(any(XLikeCandidate.class), anyLong())).thenAnswer(call -> {
			XLikeCandidate candidate = call.getArgument(0);
			if (stored.containsKey(candidate.xPostId())) {
				return null;
			}
			stored.put(candidate.xPostId(), candidate.status());
			return (long) stored.size();
		});
		when(items.findStatusByPostId(anyString())).thenAnswer(call -> stored.get(call.getArgument(0)));
		when(client.resolveUser()).thenReturn(new XApiClient.XUser("999", "me"));
		XLikeCandidate first = photoCandidate("1");
		XLikeCandidate second = photoCandidate("2");
		XLikeCandidate later = photoCandidate("3");
		when(client.fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class))).thenReturn(
				new XLikePage(List.of(first), true, "last-page"),
				new XLikePage(List.of(first, second), false, null),
				new XLikePage(List.of(later, first), false, null));
		when(client.fetchRecentLikes(eq("999"), eq(5), eq("last-page"), any(Runnable.class)))
				.thenReturn(new XLikePage(List.of(second), false, null));
		XLikeSyncService service = new XLikeSyncService(client,
				new XLikePersistenceService(items, media, mock(XLikeSyncStateRepository.class)), items, media, memory.repo, 5, 3, new XLikeSyncBudget(25, 2, 6, 100, 50));

		XLikeSyncSummary initial = service.syncRecent(5, 2);
		assertEquals(2, initial.newCount());
		assertEquals(0, initial.existingCount());
		assertFalse(initial.hasMore());
		assertFalse(initial.stoppedByMaxPages());
		assertFalse(initial.stoppedByInvalidToken());
		assertNull(memory.saved.get());

		memory.repo.advance("history-page", 5);
		stored.put("1", XLikeStatus.IMPORTED);
		stored.put("2", XLikeStatus.SKIPPED);
		XLikeSyncSummary repeated = service.syncRecent(5, 2);
		assertEquals(0, repeated.newCount());
		assertEquals(2, repeated.existingCount());
		assertEquals(0, repeated.pendingCount());
		assertFalse(repeated.hasMore());
		assertEquals("history-page", memory.saved.get().nextToken());
		assertEquals(Map.of("1", XLikeStatus.IMPORTED, "2", XLikeStatus.SKIPPED), stored);

		XLikeSyncSummary withNewLike = service.syncRecent(5, 2);
		assertEquals(1, withNewLike.newCount());
		assertEquals(1, withNewLike.existingCount());
		assertEquals(1, withNewLike.pendingCount());
		assertEquals(XLikeStatus.PENDING, stored.get("3"));
		assertEquals(3, stored.size());
		assertFalse(withNewLike.hasMore());
		assertEquals("history-page", memory.saved.get().nextToken());
		assertEquals(Set.of("history-page"), memory.seen);
		verify(client, times(3)).fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class));
		verify(media).insert(1L, first.media().get(0));
		verify(media).insert(2L, second.media().get(0));
		verify(media).insert(3L, later.media().get(0));
		verifyNoMoreInteractions(media);
	}

	@Test
	void duplicatePostOnSecondPageUsesExistingPersistenceLogic() {
		XApiClient client = mock(XApiClient.class);
		XLikeRepository items = mock(XLikeRepository.class);
		XLikeMediaRepository media = mock(XLikeMediaRepository.class);
		XLikeCandidate candidate = new XLikeCandidate("11", "a", "artist", "Artist", "text",
				Instant.parse("2026-09-25T09:00:00Z"), XLikeStatus.PENDING,
				List.of(new XLikeMedia("p1", 0, "photo", "https://img/1", 1, 1)));
		when(client.resolveUser()).thenReturn(new XApiClient.XUser("999", "me"));
		when(client.fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class))).thenReturn(new XLikePage(List.of(candidate), true, "next"));
		when(client.fetchRecentLikes(eq("999"), eq(5), eq("next"), any(Runnable.class))).thenReturn(new XLikePage(List.of(candidate), false, null));
		when(items.insertIfAbsent(eq(candidate), anyLong())).thenReturn(7L, null);
		when(items.findStatusByPostId("11")).thenReturn(XLikeStatus.PENDING);
		XLikeSyncService service = new XLikeSyncService(client,
				new XLikePersistenceService(items, media, mock(XLikeSyncStateRepository.class)), items, media, mock(XLikeSyncStateRepository.class), 5, 3, new XLikeSyncBudget(25, 2, 6, 100, 50));

		XLikeSyncSummary summary = service.syncRecent(5, 3);

		assertEquals(2, summary.pagesFetched());
		assertEquals(2, summary.fetchedCount());
		assertEquals(1, summary.newCount());
		assertEquals(1, summary.existingCount());
		assertEquals(2, summary.pendingCount());
		verify(media).insert(7L, candidate.media().get(0));
		verifyNoMoreInteractions(media);
	}

	@Test
	void maxPagesStopsEvenIfRemoteKeepsReturningTokens() {
		XApiClient client = mock(XApiClient.class);
		XLikePersistenceService persistence = mock(XLikePersistenceService.class);
		XLikePage first = new XLikePage(List.of(), true, "second");
		XLikePage second = new XLikePage(List.of(), true, "third");
		when(client.fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class))).thenReturn(first);
		when(client.fetchRecentLikes(eq("999"), eq(5), eq("second"), any(Runnable.class))).thenReturn(second);
		when(persistence.saveOrderedPage(eq(first), anyLong(), anyBoolean(), anySet())).thenReturn(new XLikeSyncSummary(1, 1, 1, 0, 1, 0, true, false, false));
		when(persistence.saveOrderedPage(eq(second), anyLong(), anyBoolean(), anySet())).thenReturn(new XLikeSyncSummary(1, 1, 1, 0, 1, 0, true, false, false));

		XLikeSyncSummary summary = service(client, persistence).syncRecent(5, 2);

		assertEquals(2, summary.pagesFetched());
		assertTrue(summary.hasMore());
		assertTrue(summary.stoppedByMaxPages());
		verify(client).fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class));
		verify(client).fetchRecentLikes(eq("999"), eq(5), eq("second"), any(Runnable.class));
		verify(client).resolveUser();
		verifyNoMoreInteractions(client);
	}

	@Test
	void latestStartsAtFirstPageAndPreservesSavedHistoryAfterPageCap() {
		XApiClient client = mock(XApiClient.class);
		XLikePersistenceService persistence = mock(XLikePersistenceService.class);
		MemoryContinuation memory = new MemoryContinuation();
		memory.repo.advance("saved-history", 5);
		when(client.resolveUser()).thenReturn(new XApiClient.XUser("999", "me"));
		XLikePage first = page(1, 5, "latest-page-2");
		when(client.fetchRecentLikes(eq("999"), eq(6), eq(null), any(Runnable.class))).thenReturn(first);
		when(persistence.saveOrderedPage(eq(first), anyLong(), anyBoolean(), anySet())).thenReturn(new XLikeSyncSummary(1, 5, 0, 5, 0, 0, true, false, false));

		XLikeSyncSummary summary = service(client, persistence, memory.repo).syncRecent(6, 1);

		assertEquals(1, summary.pagesFetched());
		assertTrue(summary.stoppedByMaxPages());
		assertEquals("saved-history", memory.saved.get().nextToken());
		assertEquals(5, memory.saved.get().maxResults());
		assertEquals(Set.of("saved-history"), memory.seen);
		verify(client).fetchRecentLikes(eq("999"), eq(6), eq(null), any(Runnable.class));
		verify(client).resolveUser();
		verifyNoMoreInteractions(client);
	}

	@Test
	void continuationStaysCompleteAfterNaturalEndAtPageLimit() {
		XApiClient client = mock(XApiClient.class);
		XLikePersistenceService persistence = mock(XLikePersistenceService.class);
		MemoryContinuation memory = new MemoryContinuation();
		memory.repo.advance("saved-history", 5);
		when(client.resolveUser()).thenReturn(new XApiClient.XUser("999", "me"));
		XLikePage last = page(16, 17, null);
		when(client.fetchRecentLikes(eq("999"), eq(5), eq("saved-history"), any(Runnable.class))).thenReturn(last);
		when(persistence.saveOrderedPage(eq(last), anyLong(), anyBoolean(), anySet())).thenReturn(new XLikeSyncSummary(1, 2, 2, 0, 0, 2, false, false, false));

		XLikeSyncSummary summary = service(client, persistence, memory.repo).syncContinuation(5, 1);

		assertEquals(1, summary.pagesFetched());
		assertFalse(summary.hasMore());
		assertFalse(summary.stoppedByMaxPages());
		assertFalse(summary.stoppedByInvalidToken());
		assertEquals("COMPLETE", memory.saved.get().status());
		assertTrue(memory.seen.isEmpty());
		assertEquals(0, service(client, persistence, memory.repo).syncContinuation(5, 1).pagesFetched());
		verify(client, org.mockito.Mockito.never()).fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class));
		verify(client).fetchRecentLikes(eq("999"), eq(5), eq("saved-history"), any(Runnable.class));
	}

	@Test
	void missingOrRepeatedTokenStopsWithoutLooping() {
		for (String token : List.of("", "same")) {
			XApiClient client = mock(XApiClient.class);
			XLikePersistenceService persistence = mock(XLikePersistenceService.class);
			XLikePage first = new XLikePage(List.of(), true, token);
			when(client.fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class))).thenReturn(first);
			when(persistence.saveOrderedPage(eq(first), anyLong(), anyBoolean(), anySet())).thenReturn(new XLikeSyncSummary(1, 0, 0, 0, 0, 0, true, false, false));
			if (token.isEmpty()) {
				XLikeSyncSummary summary = service(client, persistence).syncRecent(5, 3);
				assertEquals(1, summary.pagesFetched());
				assertTrue(summary.stoppedByInvalidToken());
				verify(client).fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class));
			} else {
				XLikePage second = new XLikePage(List.of(), true, token);
				when(client.fetchRecentLikes(eq("999"), eq(5), eq(token), any(Runnable.class))).thenReturn(second);
				XLikeSyncSummary summary = service(client, persistence).syncRecent(5, 3);
				assertEquals(2, summary.pagesFetched());
				assertTrue(summary.stoppedByInvalidToken());
				verify(client).fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class));
				verify(client).fetchRecentLikes(eq("999"), eq(5), eq(token), any(Runnable.class));
			}
			verify(client).resolveUser();
			verifyNoMoreInteractions(client);
		}
	}

	@Test
	void historyContinuationSavesMaxPagesTokenAndCompletesAtNaturalEnd() {
		XApiClient client = mock(XApiClient.class);
		XLikePersistenceService persistence = mock(XLikePersistenceService.class);
		MemoryContinuation memory = new MemoryContinuation();
		when(client.resolveUser()).thenReturn(new XApiClient.XUser("999", "me"));
		XLikePage first = page(1, 5, "page-2");
		XLikePage second = page(6, 10, "page-3");
		XLikePage third = page(11, 15, "page-4");
		XLikePage fourth = page(16, 16, null);
		XLikePage latest = page(17, 17, null);
		when(client.fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class))).thenReturn(first, latest);
		when(client.fetchRecentLikes(eq("999"), eq(5), eq("page-2"), any(Runnable.class))).thenReturn(second);
		when(client.fetchRecentLikes(eq("999"), eq(5), eq("page-3"), any(Runnable.class))).thenReturn(third);
		when(client.fetchRecentLikes(eq("999"), eq(5), eq("page-4"), any(Runnable.class))).thenReturn(fourth);
		when(persistence.saveOrderedPage(any(XLikePage.class), anyLong(), anyBoolean(), anySet())).thenAnswer(call -> {
			XLikePage page = call.getArgument(0);
			int count = page.candidates().size();
			return new XLikeSyncSummary(1, count, count, 0, count, 0, page.hasMore(), false, false);
		});

		XLikeSyncSummary capped = service(client, persistence, memory.repo).syncContinuation(5, 3);
		assertEquals(3, capped.pagesFetched());
		assertEquals(15, capped.newCount());
		assertTrue(capped.stoppedByMaxPages());
		assertEquals("page-4", memory.saved.get().nextToken());

		XLikeSyncSummary resumed = service(client, persistence, memory.repo).syncContinuation(5, 3);
		assertEquals(1, resumed.pagesFetched());
		assertEquals(1, resumed.newCount());
		assertFalse(resumed.hasMore());
		assertEquals("COMPLETE", memory.saved.get().status());
		verify(client).fetchRecentLikes(eq("999"), eq(5), eq("page-4"), any(Runnable.class));

		XLikeSyncSummary newest = service(client, persistence, memory.repo).syncRecent(5, 3);
		assertEquals(1, newest.newCount());
		verify(client, times(2)).fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class));
		verify(client, times(3)).resolveUser();
	}

	@Test
	void repeatedTokenAcrossManualSyncsBlocksUntilExplicitReset() {
		XApiClient client = mock(XApiClient.class);
		XLikePersistenceService persistence = mock(XLikePersistenceService.class);
		MemoryContinuation memory = new MemoryContinuation();
		when(client.resolveUser()).thenReturn(new XApiClient.XUser("999", "me"));
		XLikePage first = page(1, 1, "same");
		XLikePage repeated = page(2, 2, "same");
		when(client.fetchRecentLikes(eq("999"), eq(5), eq(null), any(Runnable.class))).thenReturn(first);
		when(client.fetchRecentLikes(eq("999"), eq(5), eq("same"), any(Runnable.class))).thenReturn(repeated);
		when(persistence.saveOrderedPage(any(XLikePage.class), anyLong(), anyBoolean(), anySet())).thenReturn(new XLikeSyncSummary(1, 1, 1, 0, 1, 0, true, false, false));

		service(client, persistence, memory.repo).syncContinuation(5, 1);
		XLikeSyncSummary invalid = service(client, persistence, memory.repo).syncContinuation(5, 3);
		assertTrue(invalid.stoppedByInvalidToken());
		assertEquals("INVALID", memory.saved.get().status());
		assertThrows(XApiException.class, () -> service(client, persistence, memory.repo).syncContinuation(5, 3));
		verify(client, times(2)).resolveUser();
		service(client, persistence, memory.repo).resetInvalidContinuation();
		assertNull(memory.saved.get());
	}

	@Test
	void savedContinuationRequiresSamePageSizeAndAUsableToken() {
		XApiClient client = mock(XApiClient.class);
		XLikePersistenceService persistence = mock(XLikePersistenceService.class);
		MemoryContinuation memory = new MemoryContinuation();
		memory.repo.advance("saved", 5);

		assertThrows(IllegalArgumentException.class,
				() -> service(client, persistence, memory.repo).syncContinuation(6, 3));
		assertEquals("saved", memory.saved.get().nextToken());
		memory.saved.set(new XLikeSyncStateRepository.State(null, 5, "ACTIVE"));
		assertThrows(XApiException.class,
				() -> service(client, persistence, memory.repo).syncContinuation(5, 3));
		assertEquals("INVALID", memory.saved.get().status());
		verifyNoInteractions(client, persistence);
	}

	@Test
	void rejectedSavedTokenMarksContinuationInvalidButRateLimitKeepsIt() {
		XApiClient client = mock(XApiClient.class);
		XLikePersistenceService persistence = mock(XLikePersistenceService.class);
		MemoryContinuation memory = new MemoryContinuation();
		memory.repo.advance("saved", 5);
		when(client.resolveUser()).thenReturn(new XApiClient.XUser("999", "me"));
		when(client.fetchRecentLikes(eq("999"), eq(5), eq("saved"), any(Runnable.class)))
				.thenThrow(new XApiException("rate limited", 429))
				.thenThrow(new XApiException("invalid token", 400));

		assertEquals(429, assertThrows(XApiException.class,
				() -> service(client, persistence, memory.repo).syncContinuation(5, 3)).upstreamStatus());
		assertEquals("ACTIVE", memory.saved.get().status());
		XApiException invalid = assertThrows(XApiException.class,
				() -> service(client, persistence, memory.repo).syncContinuation(5, 3));
		assertEquals(400, invalid.upstreamStatus());
		assertEquals("INVALID", memory.saved.get().status());
		verifyNoInteractions(persistence);
	}

	@Test
	void failedPageSaveDoesNotAdvanceSavedToken() {
		XApiClient client = mock(XApiClient.class);
		XLikePersistenceService persistence = mock(XLikePersistenceService.class);
		MemoryContinuation memory = new MemoryContinuation();
		memory.repo.advance("saved", 5);
		when(client.resolveUser()).thenReturn(new XApiClient.XUser("999", "me"));
		XLikePage page = page(6, 10, "next");
		when(client.fetchRecentLikes(eq("999"), eq(5), eq("saved"), any(Runnable.class))).thenReturn(page);
		when(persistence.saveOrderedPage(eq(page), anyLong(), anyBoolean(), anySet())).thenThrow(new IllegalStateException("database failure"));

		assertThrows(IllegalStateException.class,
				() -> service(client, persistence, memory.repo).syncContinuation(5, 3));
		assertEquals("saved", memory.saved.get().nextToken());
	}

	private XLikePage page(int first, int last, String nextToken) {
		List<XLikeCandidate> candidates = java.util.stream.IntStream.rangeClosed(first, last)
				.mapToObj(id -> new XLikeCandidate(String.valueOf(id), "a", "artist", "Artist", null,
						null, XLikeStatus.UNSUPPORTED, List.of())).toList();
		return new XLikePage(candidates, nextToken != null, nextToken);
	}

	private XLikeCandidate photoCandidate(String id) {
		return new XLikeCandidate(id, "author", "artist", "Artist", null, null,
				XLikeStatus.PENDING,
				List.of(new XLikeMedia("photo-" + id, 0, "photo", "https://img/" + id, 1, 1)));
	}

	private static class MemoryContinuation {
		final XLikeSyncStateRepository repo = mock(XLikeSyncStateRepository.class);
		final AtomicReference<XLikeSyncStateRepository.State> saved = new AtomicReference<>();
		final Set<String> seen = new HashSet<>();

		MemoryContinuation() {
			when(repo.load()).thenAnswer(call -> Optional.ofNullable(saved.get()));
			when(repo.hasSeen(anyString())).thenAnswer(call -> seen.contains(call.getArgument(0)));
			doAnswer(call -> {
				String token = call.getArgument(0);
				int size = call.getArgument(1);
				seen.add(token);
				saved.set(new XLikeSyncStateRepository.State(token, size, "ACTIVE"));
				return null;
			}).when(repo).advance(anyString(), anyInt());
			doAnswer(call -> {
				saved.set(new XLikeSyncStateRepository.State(null, call.getArgument(0), "INVALID"));
				return null;
			}).when(repo).markInvalid(anyInt());
			doAnswer(call -> {
				saved.set(new XLikeSyncStateRepository.State(null, call.getArgument(0), "COMPLETE"));
				seen.clear();
				return null;
			}).when(repo).markComplete(anyInt());
			doAnswer(call -> {
				saved.set(null);
				seen.clear();
				return null;
			}).when(repo).clear();
		}
	}

	private XLikeSyncService service(XApiClient client, XLikePersistenceService persistence,
			XLikeSyncStateRepository state) {
		return new XLikeSyncService(client, persistence, mock(XLikeRepository.class),
				mock(XLikeMediaRepository.class), state, 5, 3, new XLikeSyncBudget(25, 2, 6, 100, 50));
	}

	private XLikeSyncService service(XApiClient client, XLikePersistenceService persistence) {
		when(client.resolveUser()).thenReturn(new XApiClient.XUser("999", "me"));
		return new XLikeSyncService(client, persistence, mock(XLikeRepository.class),
				mock(XLikeMediaRepository.class), mock(XLikeSyncStateRepository.class), 5, 3, new XLikeSyncBudget(25, 2, 6, 100, 50));
	}

	@Test
	void skipCountsOnlyPendingTransitionsAndDeduplicatesIds() {
		XLikeRepository items = mock(XLikeRepository.class);
		XLikeSyncService service = new XLikeSyncService(mock(XApiClient.class),
				mock(XLikePersistenceService.class), items, mock(XLikeMediaRepository.class), mock(XLikeSyncStateRepository.class), 5, 3, new XLikeSyncBudget(25, 2, 6, 100, 50));
		when(items.skipIfPending(eq(1L), any(), anyString())).thenReturn(1);
		when(items.skipIfPending(eq(2L), any(), anyString())).thenReturn(1);
		// An already skipped, unsupported or unknown id returns zero from the conditional SQL update.
		var result = service.skip(List.of(1L, 2L, 2L, 3L, 4L, 99L));

		assertEquals(6, result.requestedCount());
		assertEquals(2, result.skippedCount());
		assertEquals(List.of(1L, 2L), result.skippedIds(), "only what this skip changed can be undone");
		var token = org.mockito.ArgumentCaptor.forClass(String.class);
		verify(items, times(5)).skipIfPending(anyLong(), any(), token.capture());
		assertEquals(1, new HashSet<>(token.getAllValues()).size(), "one token for the whole skip");
		assertEquals(token.getValue(), result.skipToken());
		assertNotEquals(result.skipToken(), service.skip(List.of(1L, 2L)).skipToken(), "a token never repeats");
		when(items.skipIfPending(anyLong(), any(), anyString())).thenReturn(0);
		var nothing = service.skip(List.of(1L));
		assertNull(nothing.skipToken(), "a skip that changed nothing has nothing to undo");
		assertTrue(nothing.skippedIds().isEmpty());
	}
	@Test
	void putBackCountsOnlySkippedTransitionsAndRejectsBadIds() {
		XLikeRepository items = mock(XLikeRepository.class);
		XLikeSyncService service = new XLikeSyncService(mock(XApiClient.class),
				mock(XLikePersistenceService.class), items, mock(XLikeMediaRepository.class), mock(XLikeSyncStateRepository.class), 5, 3, new XLikeSyncBudget(25, 2, 6, 100, 50));
		when(items.unskipIfSkipped(1L)).thenReturn(1);
		var result = service.unskip(List.of(1L, 1L, 2L));

		assertEquals(3, result.requestedCount());
		assertEquals(1, result.restoredCount());
		verify(items).unskipIfSkipped(1L);
		verify(items).unskipIfSkipped(2L);
		assertThrows(IllegalArgumentException.class, () -> service.unskip(List.of()));
		assertThrows(IllegalArgumentException.class, () -> service.unskip(java.util.Arrays.asList(1L, null)));
		assertThrows(IllegalArgumentException.class, () -> service.unskip(List.of(0L)));
		verifyNoMoreInteractions(items);
	}

	@Test
	void recentlySkippedPagesWithMediaAndCarriesNoSyncProgress() {
		XLikeRepository items = mock(XLikeRepository.class);
		XLikeMediaRepository media = mock(XLikeMediaRepository.class);
		XLikeSyncStateRepository state = mock(XLikeSyncStateRepository.class);
		XLikeSyncService service = new XLikeSyncService(mock(XApiClient.class),
				mock(XLikePersistenceService.class), items, media, state, 5, 3, new XLikeSyncBudget(25, 2, 6, 100, 50));
		when(items.countSkipped()).thenReturn(3L);
		when(items.findSkippedPage(2, 2L)).thenReturn(List.of(
				new XLikeInboxItem(9, "skipped", "Artist", "artist", null, null, Instant.parse("2026-11-01T09:00:00Z"), List.of())));
		when(media.findForItemIds(List.of(9L))).thenReturn(List.of(
				new XLikeMediaRepository.PendingMedia(9, new XLikeMedia("p", 0, "photo", "https://img/p", 1, 1))));

		var result = service.skipped(1, 2);

		assertEquals(List.of("skipped"), result.items().stream().map(XLikeInboxItem::xPostId).toList());
		assertEquals("p", result.items().get(0).media().get(0).mediaKey());
		assertEquals(3, result.totalItems());
		assertEquals(2, result.totalPages());
		assertNull(result.syncProgress(), "the skipped list has nothing to do with sync progress");
		verifyNoInteractions(state);
		assertThrows(IllegalArgumentException.class, () -> service.skipped(0, 101));
	}
}
