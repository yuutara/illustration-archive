package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.XLikeInboxItem;
import com.yuutara.illustrationarchive.dto.XLikeInboxPage;
import com.yuutara.illustrationarchive.dto.XLikeMedia;
import com.yuutara.illustrationarchive.dto.XLikeSyncSummary;
import com.yuutara.illustrationarchive.dto.XLikeSyncReport;
import com.yuutara.illustrationarchive.repository.XLikeMediaRepository;
import com.yuutara.illustrationarchive.repository.XLikeRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

@Service
public class XLikeSyncService {
	private final XApiClient client;
	private final XLikeRepository items;
	private final XLikeMediaRepository media;
	private final XLikeSyncStateRepository syncState;
	private final int defaultPageSize;
	private final int defaultMaxPages;
	private final XLikeSyncBudget budget;
	private final XLikeRecentSweep backlog;
	private final XLikeRecentSweep head;
	private final XLikePageScanner pages;
	private final XLikeSyncModes modes;
	/**
	 * Every operation on saved progress holds this. A sync that finds it taken is turned away (409) instead of queueing
	 * to read and pay again; resets and account answers wait, so they never interleave with a running sync.
	 */
	private final ReentrantLock lock = new ReentrantLock();
	private IntegrationEvidence evidence = new IntegrationEvidence() { };
	private XLikeSyncReadLimit readLimit = () -> null;

	public XLikeSyncService(XApiClient client, XLikePersistenceService persistence,
			XLikeRepository items, XLikeMediaRepository media, XLikeSyncStateRepository syncState,
			@Value("${x.api.default-page-size:5}") int defaultPageSize,
			@Value("${x.api.default-max-pages:3}") int defaultMaxPages, XLikeSyncBudget budget) {
		this.client = client;
		this.items = items;
		this.media = media;
		this.syncState = syncState;
		this.defaultPageSize = defaultPageSize;
		this.defaultMaxPages = defaultMaxPages;
		this.budget = budget;
		this.backlog = new XLikeRecentSweep(XLikeRecentSweep.Slot.BACKLOG, syncState, items, persistence);
		this.head = new XLikeRecentSweep(XLikeRecentSweep.Slot.HEAD, syncState, items, persistence);
		this.pages = new XLikePageScanner(client, persistence, items, syncState);
		this.modes = new XLikeSyncModes(persistence, items, syncState, pages, backlog, head, this::progress);
	}

	@Autowired(required = false)
	public void setEvidence(IntegrationEvidence evidence) {
		this.evidence = evidence;
	}

	@Autowired(required = false)
	public void setReadLimit(XLikeSyncReadLimit readLimit) {
		this.readLimit = readLimit;
	}

	/** The configured budget, with the user's read limit when there is one. Read once per sync. */
	public XLikeSyncBudget currentBudget() {
		Integer reads = readLimit.reads();
		return reads == null ? budget : budget.withReadLimit(reads);
	}

	public XLikeSyncReport sync() {
		return sync(null);
	}

	public XLikeSyncReport sync(Integer expectedReads) {
		return sync(expectedReads, XLikeSyncMode.LATEST_FIRST);
	}

	/**
	 * One press of a sync button; see {@link XLikeSyncModes}. {@code expectedReads} is the limit the user saw when
	 * pressing it. When the saved limit has changed since, X is not contacted at all: the user decides again with the
	 * new figure in front of them. A sync already running turns this one away the same way.
	 */
	public XLikeSyncReport sync(Integer expectedReads, XLikeSyncMode mode) {
		if (!lock.tryLock()) throw new XSyncInProgressException();
		try {
			var limits = currentBudget();
			if (expectedReads != null && expectedReads != limits.maxScanned()) {
				throw new XSyncReadLimitChangedException(limits.maxScanned());
			}
			String attempt = evidence.xAttempt();
			XApiClient.XUser[] reader = { null };
			XLikeSyncReport finished = modes.run(mode, limits, () -> {
				XApiClient.XUser user = client.resolveUser();
				if (!ownsProgress(user, attempt)) return null;
				reader[0] = user;
				return user.id();
			});
			if (reader[0] != null && !finished.partial()) evidence.xWorked(attempt, reader[0].username());
			return finished;
		} finally {
			lock.unlock();
		}
	}

	static boolean canContinueHistory(XLikeSyncStateRepository.State state) {
		return "ACTIVE".equals(state.status()) && validHistory(state);
	}

	/**
	 * Cursors, anchor windows and completion marks all describe one account's Likes, so nobody else may continue
	 * them. The check uses the /users/me read a sync makes anyway, which is why signing in stays free of reads. A
	 * refused account changes nothing but the note of who was refused. Progress with no recorded owner refuses
	 * everyone: it may well be this account's, but only the user can know that.
	 */
	private boolean ownsProgress(XApiClient.XUser user, String attempt) {
		synchronized (evidence) {
			if (!java.util.Objects.equals(attempt, evidence.xAttempt())) return false;
			String owner = syncState.loadAccount().map(XLikeSyncStateRepository.Account::ownerId).orElse(null);
			if (!user.id().equals(owner) && syncState.hasProgress()) {
				syncState.observeAccount(user.id(), user.username());
				return false;
			}
			syncState.bindAccount(user.id());
			return true;
		}
	}

	/** The user says progress with no recorded owner is this account's. A recorded owner cannot be overruled this way. */
	public void adoptProgress(String confirmation) {
		lock.lock();
		try {
			var seen = confirmed(confirmation);
			if (seen.ownerId() != null) throw new IllegalArgumentException("This X Likes progress already has an owner.");
			if (!syncState.settleAccount(seen)) throw new XSyncConfirmationExpiredException();
		} finally {
			lock.unlock();
		}
	}

	/**
	 * Drops the saved progress for the account a sync refused, once the user has confirmed it. Only progress goes:
	 * the Inbox, works and media stay, X is not contacted, and scanning waits for the next sync the user starts.
	 */
	public void restartForRefusedAccount(String confirmation) {
		lock.lock();
		try {
			if (!syncState.restartFor(confirmed(confirmation))) throw new XSyncConfirmationExpiredException();
		} finally {
			lock.unlock();
		}
	}

	/**
	 * A confirmation answers one question about one account. Another window may have changed that question since
	 * the page was drawn, so it only counts while the saved state is still exactly what the page showed. Comparing
	 * here, under the lock every sync holds, also makes it wait for a sync already running.
	 */
	private XLikeSyncStateRepository.Account confirmed(String confirmation) {
		return syncState.loadAccount().filter(a -> a.observedId() != null && a.confirmation().equals(confirmation))
				.orElseThrow(XSyncConfirmationExpiredException::new);
	}

	public XLikeSyncReport.Progress progress() {
		var b = syncState.loadRecent();
		var h = syncState.loadHead().orElse(null);
		var saved = syncState.load();
		String recent = b.map(s -> XLikeRecentSweep.valid(s) ? s.status() : "INVALID").orElse("UNKNOWN");
		String history = saved.map(s -> !validHistory(s) ? "INVALID"
				: "COMPLETE".equals(s.status()) ? "COMPLETE" : "MORE").orElse("UNKNOWN");
		String headStatus = headStatus(b.orElse(null), h);
		boolean backfill = XLikeSyncModes.backlogPending(b.orElse(null))
				|| saved.filter(XLikeSyncService::canContinueHistory).isPresent();
		var refused = syncState.loadAccount().filter(a -> a.observedId() != null);
		return new XLikeSyncReport.Progress(recent, history,
				!"CAUGHT_UP".equals(recent) || !"COMPLETE".equals(history) || "ACTIVE".equals(headStatus),
				refused.map(a -> a.ownerId() == null ? "UNATTRIBUTED" : "CHANGED").orElse("OK"),
				refused.map(a -> a.observedUsername() == null ? "ID " + a.observedId() : "@" + a.observedUsername()).orElse(null),
				refused.map(XLikeSyncStateRepository.Account::observedId).orElse(null),
				refused.map(XLikeSyncStateRepository.Account::confirmation).orElse(null), headStatus, backfill);
	}

	private static String headStatus(XLikeSyncStateRepository.RecentState b, XLikeSyncStateRepository.RecentState h) {
		if (XLikeSyncModes.openHead(h)) return "ACTIVE";
		if (XLikeSyncModes.freshBacklog(b) || !XLikeRecentSweep.trusted(XLikeSyncModes.backlogWindow(b))) return "UNKNOWN";
		return "VERIFY".equals(b.status()) ? "VERIFY" : "CAUGHT_UP";
	}

	static boolean validHistory(XLikeSyncStateRepository.State state) {
		return "COMPLETE".equals(state.status()) || ("ACTIVE".equals(state.status()) && state.nextToken() != null
				&& !state.nextToken().isBlank() && state.maxResults() >= 5 && state.maxResults() <= 100);
	}

	/** Restarts an invalid backlog sweep from the head, back to its old anchor. The head sweep goes with it. */
	@Transactional
	public void resetInvalidRecent() {
		lock.lock();
		try {
			var current = syncState.loadRecent().orElseThrow(() -> new IllegalArgumentException("There is no Recent progress to reset."));
			if (XLikeRecentSweep.valid(current)) throw new IllegalArgumentException("Recent progress is not invalid.");
			syncState.clearHead();
			syncState.restartRecent(backlog.fresh(current.anchorIds(), budget.recentPageSize(), false));
		} finally {
			lock.unlock();
		}
	}

	public XLikeSyncSummary syncRecent(Integer maxResults, Integer maxPages) {
		lock.lock();
		try {
			return syncPages(maxResults, maxPages, false);
		} finally {
			lock.unlock();
		}
	}

	public XLikeSyncSummary syncContinuation(Integer maxResults, Integer maxPages) {
		lock.lock();
		try {
			return syncPages(maxResults, maxPages, true);
		} finally {
			lock.unlock();
		}
	}

	private XLikeSyncSummary syncPages(Integer maxResults, Integer maxPages, boolean continuationMode) {
		int size = maxResults == null ? defaultPageSize : maxResults;
		int limit = maxPages == null ? defaultMaxPages : maxPages;
		if (size < 5 || size > 100) {
			throw new IllegalArgumentException("maxResults must be between 5 and 100.");
		}
		if (limit < 1 || limit > 10) {
			throw new IllegalArgumentException("maxPages must be between 1 and 10.");
		}
		Optional<XLikeSyncStateRepository.State> continuation = continuationMode ? syncState.load() : Optional.empty();
		boolean complete = continuation.filter(state -> "COMPLETE".equals(state.status())).isPresent();
		if (continuation.isPresent() && "INVALID".equals(continuation.get().status())) {
			throw new XApiException("X Likes continuation is invalid. Reset it explicitly before continuing history.", null);
		}
		if (!complete && continuation.isPresent() && continuation.get().maxResults() != size) {
			throw new IllegalArgumentException("Finish the saved continuation with maxResults="
					+ continuation.get().maxResults() + " before changing maxResults.");
		}
		String token = complete ? null : continuation.map(XLikeSyncStateRepository.State::nextToken).orElse(null);
		if (!complete && continuation.isPresent() && (token == null || token.isBlank())) {
			syncState.markInvalid(size);
			throw new XApiException("Saved X Likes continuation has no token. Reset it explicitly before continuing history.", null);
		}
		String attempt = evidence.xAttempt();
		XApiClient.XUser user = client.resolveUser();
		// Recent mode neither reads nor writes saved progress; this mode continues it, and "complete" is part of it.
		if (continuationMode && !ownsProgress(user, attempt)) {
			throw new XApiException("The saved X Likes progress does not belong to this account.", null);
		}
		if (complete) return new XLikeSyncSummary(0, 0, 0, 0, 0, 0, false, false, false);
		var limits = new XLikeSyncBudget(size, limit, limit, size * limit, size * limit);
		XLikeSyncScan result = pages.scan(user.id(), size, token, limit, continuationMode, new XLikeSyncBudget.Usage(limits), false);
		boolean invalidToken = "INVALID_TOKEN".equals(result.reason);
		// Standalone scans throw on fetch/save failures. Only a limit or an invalid cursor leaves more pages.
		return new XLikeSyncSummary(result.saved, result.savedFetched, result.added, result.existing,
				result.pending, result.unsupported, result.hasMore, result.hasMore && !invalidToken, invalidToken,
				result.trashedExisting, result.existingUnsupported);
	}

	@Transactional
	public void resetInvalidContinuation() {
		lock.lock();
		try {
			if (syncState.load().filter(state -> !validHistory(state)).isEmpty()) {
				throw new IllegalArgumentException("There is no invalid X Likes continuation to reset.");
			}
			syncState.clear();
			syncState.clearHead();
			// The old History cursor is gone. Rebuild from the head to the natural end;
			// a previously caught-up Recent anchor alone cannot establish the missing old range.
			syncState.restartRecent(backlog.fresh(null, budget.recentPageSize(), false));
		} finally {
			lock.unlock();
		}
	}

	public XLikeInboxPage inbox(Integer requestedPage, Integer requestedSize) {
		return page(requestedPage, requestedSize, items::countPending, items::findPendingPage, this::progress);
	}

	public XLikeInboxPage mobileInbox(Integer requestedPage, Integer requestedSize) {
		return page(requestedPage, requestedSize, items::countPending, items::findPendingPage, () -> null);
	}

	/** Skipped items, most recently skipped first, so a skip made by mistake is found at the top. */
	public XLikeInboxPage skipped(Integer requestedPage, Integer requestedSize) {
		return page(requestedPage, requestedSize, items::countSkipped, items::findSkippedPage, () -> null);
	}

	private interface PageQuery {
		List<XLikeInboxItem> find(int size, long offset);
	}

	/** Validates before touching the database, so a bad request reads nothing. */
	private XLikeInboxPage page(Integer requestedPage, Integer requestedSize, LongSupplier count, PageQuery query,
			Supplier<XLikeSyncReport.Progress> progress) {
		int page = requestedPage == null ? 0 : requestedPage;
		int size = requestedSize == null ? 24 : requestedSize;
		if (page < 0) throw new IllegalArgumentException("page must be greater than or equal to 0.");
		if (size < 1 || size > 100) throw new IllegalArgumentException("size must be between 1 and 100.");
		long totalItems = count.getAsLong();
		int totalPages = Math.toIntExact(totalItems == 0 ? 0 : (totalItems - 1) / size + 1);
		List<XLikeInboxItem> found = page >= totalPages ? List.of() : query.find(size, (long) page * size);
		Map<Long, List<XLikeMedia>> byItem = new HashMap<>();
		if (!found.isEmpty()) {
			for (XLikeMediaRepository.PendingMedia row : media.findForItemIds(found.stream().map(XLikeInboxItem::id).toList())) {
				byItem.computeIfAbsent(row.itemId(), ignored -> new ArrayList<>()).add(row.media());
			}
		}
		List<XLikeInboxItem> pageItems = found.stream().map(item -> new XLikeInboxItem(item.id(), item.xPostId(),
				item.authorDisplayName(), item.authorUsername(), item.postText(),
				item.postCreatedAt(), item.discoveredAt(),
				List.copyOf(byItem.getOrDefault(item.id(), List.of())))).toList();
		return new XLikeInboxPage(pageItems, page, size, totalItems, totalPages, progress.get());
	}

	/**
	 * Skips the items still pending. The summary names exactly those, with a token new to this skip: together they are
	 * what an undo may take back. Items another window skipped first are not in it, and a token never repeats, so
	 * timing cannot make two skips look like one.
	 */
	@Transactional
	public SkipSummary skip(List<Long> itemIds) {
		requireIds(itemIds);
		LocalDateTime at = XLikeRepository.utcNow();
		String token = UUID.randomUUID().toString();
		List<Long> skipped = new ArrayList<>();
		for (long itemId : itemIds.stream().distinct().toList()) {
			if (items.skipIfPending(itemId, at, token) == 1) skipped.add(itemId);
		}
		return new SkipSummary(itemIds.size(), skipped.size(), List.copyOf(skipped), skipped.isEmpty() ? null : token);
	}

	/**
	 * Skipped items go back to Pending, in their old place. With {@code skipToken} it is the undo of that one skip, and
	 * an item skipped again since then stays skipped. Without it, it is Recently skipped's put back, which takes
	 * whatever skipped item the user chose. Only SKIPPED rows ever change, and an id sent twice counts once.
	 */
	@Transactional
	public UnskipSummary unskip(List<Long> itemIds, String skipToken) {
		requireIds(itemIds);
		int restored = 0;
		for (long itemId : itemIds.stream().distinct().toList()) {
			restored += skipToken == null ? items.unskipIfSkipped(itemId) : items.unskipIfSkippedBy(itemId, skipToken);
		}
		return new UnskipSummary(itemIds.size(), restored);
	}

	public UnskipSummary unskip(List<Long> itemIds) {
		return unskip(itemIds, null);
	}

	@Transactional
	public DismissSummary dismiss(List<Long> itemIds) {
		requireIds(itemIds);
		int dismissed = 0;
		for (long itemId : itemIds.stream().distinct().sorted().toList()) {
			dismissed += items.dismissIfSkipped(itemId);
		}
		return new DismissSummary(itemIds.size(), dismissed);
	}

	public record DismissSummary(int requestedCount, int dismissedCount) { }

	private static void requireIds(List<Long> itemIds) {
		if (itemIds == null || itemIds.isEmpty() || itemIds.stream().anyMatch(id -> id == null || id <= 0)) {
			throw new IllegalArgumentException("itemIds must contain at least one positive item id.");
		}
	}

	public record SkipSummary(int requestedCount, int skippedCount, List<Long> skippedIds, String skipToken) {
		public SkipSummary(int requestedCount, int skippedCount) {
			this(requestedCount, skippedCount, List.of(), null);
		}
	}

	public record UnskipSummary(int requestedCount, int restoredCount) {
	}
}
