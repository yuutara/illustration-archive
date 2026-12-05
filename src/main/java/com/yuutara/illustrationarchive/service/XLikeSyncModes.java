package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.XLikePage;
import com.yuutara.illustrationarchive.dto.XLikeSyncReport;
import com.yuutara.illustrationarchive.repository.XLikeRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository.RecentState;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.List;
import java.util.Set;
import java.util.function.Supplier;

/**
 * The two sync buttons. Progress is at most two sweeps: the backlog sweep B (row id=2, the original Recent progress)
 * and, above it, the head sweep H (row id=3) that joins newer Likes to B's head window and is then merged into B.
 * <ul>
 * <li>{@code LATEST_FIRST} reads X's first page, decides whether anything is new, joins it, and stops: it never spends
 * the rest of the limit on B or History.</li>
 * <li>{@code CONTINUE_BACKFILL} skips the first page: B from its saved cursor, then History once B has finished.</li>
 * </ul>
 * Every page commits its Posts, ranks and checkpoint in one transaction, so stopping anywhere loses nothing.
 */
final class XLikeSyncModes {
	private static final Logger log = LoggerFactory.getLogger(XLikeSyncService.class);

	/** Who is reading: the X user ID, or null when the saved progress belongs to someone else. */
	interface Reader {
		String userId();
	}

	private final XLikePersistenceService persistence;
	private final XLikeRepository items;
	private final XLikeSyncStateRepository syncState;
	private final XLikePageScanner pages;
	private final XLikeRecentSweep backlog;
	private final XLikeRecentSweep head;
	private final Supplier<XLikeSyncReport.Progress> progress;

	XLikeSyncModes(XLikePersistenceService persistence, XLikeRepository items, XLikeSyncStateRepository syncState,
			XLikePageScanner pages, XLikeRecentSweep backlog, XLikeRecentSweep head,
			Supplier<XLikeSyncReport.Progress> progress) {
		this.persistence = persistence;
		this.items = items;
		this.syncState = syncState;
		this.pages = pages;
		this.backlog = backlog;
		this.head = head;
		this.progress = progress;
	}

	/** One press of a button: its phases, budget and the result shown to the user. */
	private final class Run {
		final XLikeSyncMode mode;
		final XLikeSyncBudget limits;
		final XLikeSyncBudget.Usage usage;
		XLikeSyncScan head = new XLikeSyncScan(), recent = new XLikeSyncScan(), history = new XLikeSyncScan();
		Integer needed;
		/** Requests already made when the head check started: it and the head sweep share recentMaxPages. */
		int headStart;
		/** Page size of the head check, for what a press needs to read it and one head sweep page. */
		int probeSize;

		Run(XLikeSyncMode mode, XLikeSyncBudget limits) {
			this.mode = mode;
			this.limits = limits;
			this.usage = new XLikeSyncBudget.Usage(limits);
		}

		/** A page this button needs that no click could ever fit: the limit itself has to go up. */
		boolean tooLarge(int size) {
			return size > Math.min(limits.maxScanned(), limits.maxNew());
		}

		XLikeSyncReport report() {
			var after = progress.get();
			return new XLikeSyncReport(recent.report(), history.report(), limits.maxPages(), limits.maxScanned(),
					limits.maxNew(), head.partial || recent.partial || history.partial, after.historyStatus(),
					after.recentStatus(), needed, head.trashedExisting + recent.trashedExisting + history.trashedExisting,
					head.report(), mode.name(), after.headStatus(), after.hasBackfillPending());
		}
	}

	XLikeSyncReport run(XLikeSyncMode mode, XLikeSyncBudget limits, Reader reader) {
		Run run = new Run(mode, limits);
		if (mode == XLikeSyncMode.CONTINUE_BACKFILL) backfill(run, reader);
		else latest(run, reader);
		return run.report();
	}

	/** The window a new head sweep must reach: where the backlog sweep's coverage starts. */
	static List<String> backlogWindow(RecentState b) {
		if (b == null) return null;
		return "CAUGHT_UP".equals(b.status()) ? b.anchorIds() : b.headIds();
	}

	/** Never read from the head yet: no backlog sweep, or one that has not saved its first page. */
	static boolean freshBacklog(RecentState b) {
		return b == null || ("ACTIVE".equals(b.status()) && b.headIds() == null && XLikeRecentSweep.valid(b));
	}

	static boolean openHead(RecentState h) {
		return h != null && "ACTIVE".equals(h.status()) && XLikeRecentSweep.valid(h);
	}

	/** Older Likes the backfill button would read: the backlog sweep's cursor, or History's. */
	static boolean backlogPending(RecentState b) {
		return b != null && "ACTIVE".equals(b.status()) && b.nextToken() != null && XLikeRecentSweep.valid(b);
	}

	/* ---------------- LATEST_FIRST ---------------- */

	private void latest(Run run, Reader reader) {
		run.recent.reason = "SKIPPED_BY_MODE";
		run.history.reason = "SKIPPED_BY_MODE";
		XLikeSyncScan lead = run.head;
		int startReserved = run.usage.reserved;
		run.headStart = run.usage.pages;
		try {
			RecentState b = syncState.loadRecent().orElse(null);
			RecentState h = syncState.loadHead().orElse(null);
			boolean staleHead = h != null && !openHead(h);
			if (staleHead) h = null;
			List<String> window = h != null ? h.headIds() : backlogWindow(b);
			int size;
			if (h == null && freshBacklog(b)) {
				// First read, or a reset backlog sweep: it starts at the head anyway, so it is the head check.
				lead = run.recent;
				size = b == null ? run.limits.recentPageSize() : b.maxResults();
			} else if (h == null && !XLikeRecentSweep.valid(b) && !XLikeRecentSweep.trusted(window)) {
				// Nothing trustworthy to join new Likes to: the backlog sweep needs its explicit reset first.
				run.recent.reason = "INVALID_TOKEN"; run.recent.partial = true; run.recent.hasMore = true;
				return;
			} else {
				size = h != null ? h.maxResults() : run.limits.recentPageSize();
			}
			String blocked = run.usage.stopBefore(size);
			if (blocked != null) {
				lead.reason = blocked; lead.hasMore = true;
				if (run.tooLarge(size)) run.needed = size;
				return;
			}
			String userId = reader.userId();
			if (userId == null) { refused(run, lead); return; }
			if (staleHead) syncState.clearHead();
			if (lead == run.recent) {
				if (b == null) {
					b = backlog.fresh(null, size, false);
					syncState.restartRecent(b);
				}
				run.recent = pages.scan(userId, b.maxResults(), b.nextToken(), run.limits.recentMaxPages(), false,
						run.usage, true, b, backlog);
				return;
			}
			headCheck(run, userId, b, h, window, size);
		} catch (XApiException failure) {
			lead.reason = "API_FAILURE"; lead.partial = true; lead.scanKnown = false;
			lead.upstreamStatus = failure.upstreamStatus();
		} catch (RuntimeException failure) {
			log.warn("X Likes head check could not be read or saved.", failure);
			lead.reason = "STATE_FAILURE"; lead.partial = true; lead.hasMore = true;
		} finally {
			if (lead == run.head) {
				run.head.requested = run.usage.pages - run.headStart;
				run.head.reserved = run.usage.reserved - startReserved;
			}
		}
	}

	/**
	 * Reads X's first page and decides: nothing new; new Likes above an open head sweep, on a page that leads into its
	 * head window, which go on top while the sweep keeps its cursor; or anything else, which starts the head sweep
	 * anchored at B's window. Above an open head sweep that is the collapse, kept for a page that does not lead into
	 * the sweep's head window at all, or whose short lead the next page does not carry on into it.
	 */
	private void headCheck(Run run, String userId, RecentState b, RecentState h, List<String> window, int size) {
		XLikeSyncScan result = run.head;
		run.probeSize = size;
		XLikePage probe = pages.fetch(userId, size, null, run.usage, result);
		if (probe == null) return;
		List<String> ids = XLikeRecentSweep.postIds(probe);
		long above = Math.addExact(items.highestLikesOrder(), run.limits.maxScanned());
		if (probe.upstreamErrorCount() > 0) {
			// Keep what X did send, ranked above everything, but move no checkpoint: the page is read again.
			result.count(persistence.saveOrderedPage(probe, above, false, Set.of()), run.usage);
			result.reason = "API_PARTIAL"; result.partial = true; result.hasMore = true;
			return;
		}
		if (!probe.hasMore()) {
			// X's whole Likes list is this one page: it covers everything, whatever was open. It becomes a head sweep
			// that ends on its first page, which closes the backlog sweep and History in the page's transaction.
			startHead(run, userId, b, h, size, probe);
			return;
		}
		if (sameHead(ids, window, probe.hasMore())) {
			result.count(persistence.saveOrderedPage(probe, above, false, Set.of()), run.usage);
			if (h != null) { continueHead(run, userId, h, false); return; }
			if ("VERIFY".equals(b.status()) || "CAUGHT_UP".equals(b.status())) backlog.finish(b, ids);
			result.reason = "CAUGHT_UP"; result.hasMore = false;
			return;
		}
		if (h != null && XLikeRecentSweep.trusted(h.headIds())) {
			// New Likes above an unfinished head sweep, on a page that leads into its head window: they go on top and the
			// sweep goes on below from its own cursor. The window seen whole, or a tail of more than half of it ending
			// the page, shows that on this page alone; a shorter tail is followed onto the next page first.
			var lead = XLikeRecentSweep.follow(ids, h.headIds(), XLikeRecentSweep.Run.NONE);
			if (lead.joined() || lead.seen() >= XLikeRecentSweep.trustedTail(h.headIds().size())) {
				aboveHead(run, userId, h, ids, above, List.of(probe));
				return;
			}
			if (lead.seen() >= 2 && headRoom(run, size)) {
				XLikePage next = pages.fetch(userId, size, probe.nextToken(), run.usage, result);
				if (next == null) return; // Nothing saved, nothing moved: the next press checks again.
				if (next.upstreamErrorCount() == 0
						&& XLikeRecentSweep.follow(XLikeRecentSweep.postIds(next), h.headIds(), lead).joined()) {
					aboveHead(run, userId, h, ids, above, List.of(probe, next));
					return;
				}
				// The tail did not lead into the window. The new head sweep reads that page again from its cursor.
			}
		}
		startHead(run, userId, b, h, size, probe);
	}

	/**
	 * New Likes above the open head sweep: the pages read from the head are ranked above everything and the head window
	 * moves up to the first of them, in one transaction. The cursor, anchor, run and rank band stay the sweep's own.
	 */
	private void aboveHead(Run run, String userId, RecentState h, List<String> top, long above, List<XLikePage> read) {
		var moved = new RecentState(h.nextToken(), h.maxResults(), h.status(), h.anchorIds(), top, h.matched(),
				h.orderNext(), h.orderFloor(), h.coverageToEnd());
		for (var page : persistence.saveAboveHead(read, above, moved)) run.head.count(page, run.usage);
		continueHead(run, userId, moved, true);
	}

	/** Whether this press may still read one more head page of {@code size}: head allowance and budget. */
	private static boolean headRoom(Run run, int size) {
		return run.limits.recentMaxPages() > run.usage.pages - run.headStart && run.usage.stopBefore(size) == null;
	}

	/**
	 * A new head sweep from the head check's page, anchored where the backlog sweep's coverage starts. Above an open
	 * one this is the collapse: the old cursor is dropped and the part it had read is read again, so there are never
	 * more than two sweeps. The old sweep and its cursor digests go in the same transaction as the new sweep's first
	 * page, so a failed page leaves the old sweep exactly as it was. Until then the digests are the old sweep's, and X
	 * may hand out the same cursor for the same position, so this first step does not consult them.
	 */
	private void startHead(Run run, String userId, RecentState b, RecentState h, int size, XLikePage probe) {
		RecentState start = head.fresh(backlogWindow(b), size, false);
		RecentState next = head.step(start, probe, true);
		run.head.count(persistence.saveHeadPage(probe, start, head.afterHead(next, true), Set.of()), run.usage);
		if ("ACTIVE".equals(next.status())) continueHead(run, userId, next, true);
		else head.complete(run.head, next);
	}

	/**
	 * The head sweep goes on from its cursor, within the head allowance this press has left (the head check counts).
	 * After an unchanged head check ({@code progressed} false) it may always try one page, page allowance permitting:
	 * otherwise a one-page allowance would pay for the head check on every press and never move the sweep. When no
	 * press could fit the head check and one sweep page at all, the report says what it would take. Each limit is
	 * checked on its own against what a press without retries needs: the request cap ({@code maxPages}) two requests,
	 * reported as {@code PAGE_CONFIG}; the scan reservation ({@code maxScanned}) both pages; new items
	 * ({@code maxNew}) the sweep page, since an unchanged head check adds none. A short item limit is reported as
	 * {@code readLimitNeeded}, the larger of what the short ones need; both kinds of hint can apply at once. When none
	 * is short, only this press ran out (a credential retry, say) and the next one moves the sweep as it is.
	 */
	private void continueHead(Run run, String userId, RecentState h, boolean progressed) {
		int left = run.limits.recentMaxPages() - (run.usage.pages - run.headStart);
		if (left <= 0 && !progressed) left = 1;
		String stop = run.usage.stopBefore(h.maxResults());
		if (left <= 0 || stop != null) {
			run.head.reason = stop == null ? "RECENT_WINDOW" : stop;
			run.head.hasMore = true;
			if (!progressed) {
				int page = h.maxResults(), both = run.probeSize + page;
				int needed = Math.max(both > run.limits.maxScanned() ? both : 0, page > run.limits.maxNew() ? page : 0);
				if (needed > 0) run.needed = needed;
				if (run.limits.maxPages() < 2) run.head.reason = "PAGE_CONFIG";
			}
			return;
		}
		run.head.add(pages.scan(userId, h.maxResults(), h.nextToken(), left, false, run.usage, true, h, head));
	}

	/**
	 * Unchanged when the first k Posts (k = the shorter of the two, at least two different) are the saved window's.
	 * An account with fewer than two Likes can only be compared whole, at the natural end.
	 */
	static boolean sameHead(List<String> ids, List<String> window, boolean hasMore) {
		if (window == null) return false;
		int k = Math.min(ids.size(), window.size());
		if (k >= 2 && XLikeRecentSweep.trusted(window.subList(0, k))) return ids.subList(0, k).equals(window.subList(0, k));
		return !hasMore && ids.equals(window);
	}

	/* ---------------- CONTINUE_BACKFILL ---------------- */

	private void backfill(Run run, Reader reader) {
		try {
			RecentState b = syncState.loadRecent().orElse(null);
			RecentState h = syncState.loadHead().orElse(null);
			var saved = syncState.load();
			run.head.reason = openHead(h) ? "HEAD_PENDING" : "SKIPPED_BY_MODE";
			boolean pending = backlogPending(b);
			boolean historyPending = saved.filter(XLikeSyncService::canContinueHistory).isPresent();
			if (b != null && !XLikeRecentSweep.valid(b)) {
				run.recent.reason = "INVALID_TOKEN"; run.recent.partial = true; run.recent.hasMore = true;
				run.history.reason = "SKIPPED_AFTER_FAILURE";
				return;
			}
			if (!pending) run.recent.reason = freshBacklog(b) ? "NOT_STARTED" : "BACKLOG_DONE";
			if (!pending && !historyPending) {
				historyWithoutReading(run, saved);
				return;
			}
			int first = pending ? b.maxResults() : saved.get().maxResults();
			XLikeSyncScan lead = pending ? run.recent : run.history;
			String blocked = run.usage.stopBefore(first);
			if (blocked != null) {
				lead.reason = blocked; lead.hasMore = true;
				if (pending) run.history.reason = historyPending ? "WAIT_BACKLOG" : historyReason(saved);
				if (run.tooLarge(first)) run.needed = first;
				return;
			}
			String userId;
			try {
				userId = reader.userId();
			} catch (XApiException failure) {
				lead.reason = "API_FAILURE"; lead.partial = true; lead.scanKnown = false;
				lead.upstreamStatus = failure.upstreamStatus();
				if (pending) run.history.reason = "SKIPPED_AFTER_FAILURE";
				return;
			}
			if (userId == null) { refused(run, lead); return; }
			if (pending) {
				run.recent = pages.scan(userId, b.maxResults(), b.nextToken(), run.limits.maxPages(), false,
						run.usage, true, b, backlog);
				var after = syncState.loadRecent().orElse(null);
				if (run.recent.partial) { run.history.reason = "SKIPPED_AFTER_FAILURE"; return; }
				if (backlogPending(after)) {
					// History only gets what is left once the backlog sweep has finished.
					run.history.reason = historyPending ? "WAIT_BACKLOG" : historyReason(syncState.load());
					if (run.recent.stoppedByBudget() && run.recent.saved == 0 && run.tooLarge(b.maxResults())) {
						run.needed = b.maxResults();
					}
					return;
				}
			}
			historyPhase(run, userId);
		} catch (RuntimeException failure) {
			log.warn("X Likes sync state could not be read or saved.", failure);
			run.history.reason = "STATE_FAILURE"; run.history.partial = true;
		}
	}

	private void historyPhase(Run run, String userId) {
		var state = syncState.load();
		if (state.isEmpty() || !"ACTIVE".equals(state.get().status())) {
			historyWithoutReading(run, state);
			return;
		}
		if (!XLikeSyncService.validHistory(state.get())) {
			syncState.markInvalid(state.get().maxResults());
			run.history.reason = "INVALID_TOKEN"; run.history.partial = true; run.history.hasMore = true;
			return;
		}
		int size = state.get().maxResults();
		run.history = pages.scan(userId, size, state.get().nextToken(), run.limits.maxPages(), true, run.usage, true);
		if (run.history.stoppedByBudget() && run.history.saved == 0 && run.tooLarge(size)) run.needed = size;
	}

	/** History needs no request: not started, complete, or waiting for its explicit reset. */
	private static void historyWithoutReading(Run run, java.util.Optional<XLikeSyncStateRepository.State> state) {
		run.history.reason = historyReason(state);
		if ("INVALID_TOKEN".equals(run.history.reason)) {
			run.history.partial = true; run.history.hasMore = true;
		}
	}

	private static String historyReason(java.util.Optional<XLikeSyncStateRepository.State> state) {
		if (state.isEmpty()) return "WAIT_RECENT_BOOTSTRAP";
		if ("COMPLETE".equals(state.get().status())) return "HISTORY_COMPLETE";
		return XLikeSyncService.validHistory(state.get()) ? "WAIT_BACKLOG" : "INVALID_TOKEN";
	}

	/** The signed-in account is not the one this progress belongs to: nothing was read and nothing moved. */
	private static void refused(Run run, XLikeSyncScan lead) {
		run.recent.reason = "ACCOUNT_MISMATCH"; run.recent.partial = true;
		if (lead != run.recent) lead.reason = "SKIPPED_AFTER_FAILURE";
		run.history.reason = "SKIPPED_AFTER_FAILURE";
	}
}
