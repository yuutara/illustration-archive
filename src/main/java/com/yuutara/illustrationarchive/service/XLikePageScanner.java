package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.XLikePage;
import com.yuutara.illustrationarchive.dto.XLikeSyncSummary;
import com.yuutara.illustrationarchive.repository.XLikeRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository.RecentState;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.HashSet;
import java.util.Set;

/**
 * The shared page engine: reserves budget before each Likes request, saves each page in its own transaction and
 * moves the cursor of whichever range it is scanning. Used by the sync button and the explicit Recent/History routes.
 */
final class XLikePageScanner {
	private static final Logger log = LoggerFactory.getLogger(XLikeSyncService.class);
	private final XApiClient client;
	private final XLikePersistenceService persistence;
	private final XLikeRepository items;
	private final XLikeSyncStateRepository syncState;

	XLikePageScanner(XApiClient client, XLikePersistenceService persistence, XLikeRepository items,
			XLikeSyncStateRepository syncState) {
		this.client = client;
		this.persistence = persistence;
		this.items = items;
		this.syncState = syncState;
	}

	XLikeSyncScan scan(String userId, int size, String token, int phasePages, boolean history,
			XLikeSyncBudget.Usage usage, boolean reportFailures) {
		return scan(userId, size, token, phasePages, history, usage, reportFailures, null, null);
	}

	/**
	 * Fetches one page without saving it, so the head check can decide where it belongs first: the first page
	 * ({@code token} null), or the one after it. A failure is recorded on {@code result} and returns null; nothing is
	 * saved either way.
	 */
	XLikePage fetch(String userId, int size, String token, XLikeSyncBudget.Usage usage, XLikeSyncScan result) {
		String stop = usage.stopBefore(size);
		if (stop != null) {
			result.reason = stop;
			result.hasMore = true;
			return null;
		}
		try {
			XLikePage page = client.fetchRecentLikes(userId, size, token, () -> usage.reserve(size));
			result.scanned += page.candidates().size();
			if (result.firstPage == null) result.firstPage = page;
			return page;
		} catch (XLikeSyncBudget.LimitReached failure) {
			result.reason = failure.reason;
			result.scanKnown = false;
		} catch (XApiException failure) {
			if (failure.scannedCount() == null) result.scanKnown = false;
			else result.scanned += failure.scannedCount();
			result.upstreamStatus = failure.upstreamStatus();
			result.reason = "API_FAILURE";
		}
		result.partial = true;
		result.hasMore = true;
		return null;
	}

	/**
	 * {@code checkpoint} non-null scans that {@code sweep} (backlog or head) from its saved cursor; otherwise History
	 * ({@code history}) or an unsaved run from the head. {@code reportFailures} false is the explicit routes, which
	 * throw instead.
	 */
	XLikeSyncScan scan(String userId, int size, String token, int phasePages, boolean history,
			XLikeSyncBudget.Usage usage, boolean reportFailures, RecentState checkpoint, XLikeRecentSweep sweep) {
		XLikeSyncScan result = new XLikeSyncScan();
		result.hasMore = token != null;
		int initialPages = usage.pages;
		int initialReserved = usage.reserved;
		long order = checkpoint != null ? checkpoint.orderNext() : history ? Math.subtractExact(items.lowestLikesOrder(), 1)
				: Math.addExact(items.highestLikesOrder(), usage.limits.maxScanned());
		Set<String> seenTokens = new HashSet<>();
		Set<String> orderedPosts = new HashSet<>();
		try {
			while (result.saved < phasePages) {
				if (checkpoint != null && checkpoint.orderNext() - checkpoint.orderFloor() < size) {
					sweep.abandon(result, checkpoint, "INVALID_CHECKPOINT"); break;
				}
				String stop = usage.stopBefore(size);
				if (stop != null) {
					if (!reportFailures && result.saved == 0) throw new XApiException("X Likes request budget reached: " + stop, null);
					result.reason = stop;
					break;
				}
				XLikePage page;
				try {
					page = client.fetchRecentLikes(userId, size, token, () -> usage.reserve(size));
				} catch (XLikeSyncBudget.LimitReached failure) {
					if (!reportFailures) throw new XApiException("X Likes request budget reached: " + failure.reason, null);
					result.reason = failure.reason;
					result.partial = true;
					result.scanKnown = false;
					break;
				} catch (XApiException failure) {
					if (!reportFailures) {
						if (history && token != null && Integer.valueOf(400).equals(failure.upstreamStatus())) {
							syncState.markInvalid(size);
							throw new XApiException("X rejected the saved pagination token. Reset the continuation explicitly; the Likes gap may be incomplete.", 400);
						}
						throw failure;
					}
					if (failure.scannedCount() == null) result.scanKnown = false;
					else result.scanned += failure.scannedCount();
					result.upstreamStatus = failure.upstreamStatus();
					result.reason = token != null && Integer.valueOf(400).equals(failure.upstreamStatus())
							? "INVALID_TOKEN" : "API_FAILURE";
					if (history && "INVALID_TOKEN".equals(result.reason)) syncState.markInvalid(size);
					result.partial = true;
					if (checkpoint != null && "INVALID_TOKEN".equals(result.reason)) sweep.abandon(result, checkpoint, "INVALID_TOKEN");
					break;
				}
				result.scanned += page.candidates().size();
				if (result.firstPage == null) result.firstPage = page;
				var nextCheckpoint = checkpoint == null ? null : sweep.step(checkpoint, page);
				XLikeSyncSummary saved;
				try { saved = checkpoint == null ? persistence.saveOrderedPage(page, order, history, orderedPosts)
						: sweep.save(page, checkpoint, nextCheckpoint, orderedPosts); }
				catch (RuntimeException failure) {
					if (!reportFailures) throw failure;
					log.warn("X Likes page could not be saved.", failure);
					result.reason = "SAVE_FAILURE";
					result.partial = true;
					break;
				}
				result.count(saved, usage);
				page.candidates().forEach(candidate -> orderedPosts.add(candidate.xPostId()));
				order = Math.subtractExact(order, page.candidates().size());
				if (page.upstreamErrorCount() > 0) {
					// Keep valid records, but retry this page rather than stepping over omitted records.
					if (!reportFailures) throw new XApiException("X returned a partial Likes page.", 200);
					result.reason = "API_PARTIAL";
					result.hasMore = true;
					result.partial = true;
					break;
				}
				if (checkpoint != null) {
					checkpoint = nextCheckpoint;
					if (!"ACTIVE".equals(checkpoint.status())) { sweep.complete(result, checkpoint); break; }
					token = checkpoint.nextToken();
					result.hasMore = true;
					if (result.saved == phasePages) {
						String reached = usage.stopBefore(size);
						result.reason = reached == null ? "RECENT_WINDOW" : reached;
					}
					continue;
				}
				result.hasMore = page.hasMore();
				if (!result.hasMore) {
					if (history) syncState.markComplete(size);
					result.reason = "NATURAL_END";
					break;
				}
				String next = page.nextToken();
				if (next == null || next.isBlank() || !seenTokens.add(next) || next.equals(token)
						|| (history && syncState.hasSeen(next))) {
					if (history) syncState.markInvalid(size);
					result.reason = "INVALID_TOKEN";
					result.partial = true;
					break;
				}
				if (history) syncState.advance(next, size);
				token = next;
				if (result.saved == phasePages) result.reason = history ? "PAGE_BUDGET" : "RECENT_WINDOW";
			}
		} catch (RuntimeException failure) {
			if (!reportFailures) throw failure;
			result.reason = "STATE_FAILURE";
			result.partial = true;
		} finally {
			result.requested = usage.pages - initialPages;
			result.reserved = usage.reserved - initialReserved;
		}
		return result;
	}
}
