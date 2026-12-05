package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.XLikePage;
import com.yuutara.illustrationarchive.dto.XLikeSyncSummary;
import com.yuutara.illustrationarchive.repository.XLikeRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository.RecentState;

import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * The rules of one Recent sweep: how a checkpoint starts, advances a page, joins the window it is anchored to and
 * completes. A sweep runs from the head towards its anchor (or the API's natural end) and allocates its own band of
 * descending ranks, so everything it saves sorts above what was saved before it started.
 * <p>
 * Two sweeps use these rules. The backlog sweep (row id=2) is the original Recent progress. The head sweep (row id=3)
 * joins newer Likes to the backlog sweep's head window and is then merged into it, so at most two exist.
 */
final class XLikeRecentSweep {
	enum Slot { BACKLOG, HEAD }

	private final Slot slot;
	private final XLikeSyncStateRepository syncState;
	private final XLikeRepository items;
	private final XLikePersistenceService persistence;

	XLikeRecentSweep(Slot slot, XLikeSyncStateRepository syncState, XLikeRepository items,
			XLikePersistenceService persistence) {
		this.slot = slot;
		this.syncState = syncState;
		this.items = items;
		this.persistence = persistence;
	}

	boolean isHead() { return slot == Slot.HEAD; }

	/** A new sweep. Its rank band starts above every rank already saved. */
	RecentState fresh(List<String> anchor, int size, boolean toEnd) {
		long floor = items.highestLikesOrder();
		return new RecentState(null, size, "ACTIVE", anchor, null, 0, Math.addExact(floor, 1L << 32), floor, toEnd);
	}

	static boolean valid(RecentState state) {
		return state.status() != null && Set.of("ACTIVE", "VERIFY", "CAUGHT_UP").contains(state.status())
				&& state.maxResults() >= 5 && state.maxResults() <= 100 && state.orderNext() > state.orderFloor()
				&& state.matched() >= 0 && (state.anchorIds() == null || runFits(state.matched(), state.anchorIds().size()))
				&& (!"ACTIVE".equals(state.status()) || !trusted(state.anchorIds())
						|| Run.carried(state.matched()).seen() < state.anchorIds().size())
				&& (!"ACTIVE".equals(state.status()) || state.headIds() == null || (state.nextToken() != null && !state.nextToken().isBlank()));
	}

	static RecentState invalid(RecentState s) {
		return new RecentState(s.nextToken(), s.maxResults(), "INVALID", s.anchorIds(),
				s.headIds(), s.matched(), s.orderNext(), s.orderFloor(), s.coverageToEnd());
	}

	RecentState step(RecentState current, XLikePage page) {
		return step(current, page, false);
	}

	/**
	 * The checkpoint after {@code page}: null when the page must be retried, otherwise ACTIVE, VERIFY (joined after
	 * the first page, so the head may have moved meanwhile), CAUGHT_UP (joined on the first page) or INVALID.
	 * {@code replacing}: the first page of a sweep that replaces this slot's old one in the same transaction. The
	 * saved cursor digests are still the old sweep's then, and X may hand out the same cursor for the same position.
	 */
	RecentState step(RecentState current, XLikePage page, boolean replacing) {
		if (page.upstreamErrorCount() > 0) return null; // Data may commit; this page must be retried.
		List<String> ids = postIds(page);
		List<String> head = current.headIds() == null ? ids : current.headIds();
		int matched = current.matched();
		boolean joined = false;
		if (trusted(current.anchorIds())) {
			var run = follow(ids, current.anchorIds(), Run.carried(matched));
			matched = run.matched();
			joined = run.joined();
		}
		String status = (!page.hasMore() || joined) ? (current.headIds() == null ? "CAUGHT_UP" : "VERIFY") : "ACTIVE";
		if ("ACTIVE".equals(status) && (page.nextToken() == null || page.nextToken().isBlank()
				|| page.nextToken().equals(current.nextToken()) || (!replacing && seen(page.nextToken())))) status = "INVALID";
		return new RecentState(page.nextToken(), current.maxResults(), status,
				"CAUGHT_UP".equals(status) ? head : current.anchorIds(), head, "CAUGHT_UP".equals(status) ? 0 : matched,
				Math.subtractExact(current.orderNext(), page.candidates().size()), current.orderFloor(),
				current.coverageToEnd() || !page.hasMore());
	}

	private boolean seen(String token) {
		return isHead() ? syncState.headHasSeen(token) : syncState.recentHasSeen(token);
	}

	/** Window Posts that may be missing (unliked since the window was saved) and still let a run reach the window. */
	static int gapsAllowed(int size) {
		return size >= 10 ? 2 : size >= 6 ? 1 : 0;
	}

	/**
	 * Posts of a window a page has to end with to show, on its own, that the window now starts right below the Posts
	 * above them: more than half of it. A shorter tail may be Posts unliked and liked again in the window's order on top
	 * of Likes not read yet, so it has to be followed onto the next page first.
	 */
	static int trustedTail(int size) {
		return size / 2 + 1;
	}

	/**
	 * How far a run has got through the anchor window: Posts of it seen so far, the window position of the last of
	 * them (-1 before the first), and whether that is a join.
	 * <p>
	 * A run that ends a page goes on on the next one, so the checkpoint keeps both numbers in its one {@code matched}
	 * field, without a new column: {@code seen + GAP_UNIT * skipped}, where {@code skipped = last + 1 - seen} is how many
	 * window positions the run has passed over, at most {@link #gapsAllowed} (2). A run without gaps is stored as
	 * {@code seen} alone, which is all that checkpoints written before R5.1 ever hold: those joined only whole windows
	 * from the first position, so they read back exactly as they were meant.
	 */
	record Run(int seen, int last, boolean joined) {
		static final int GAP_UNIT = 1000;
		static final Run NONE = new Run(0, -1, false);

		static Run carried(int matched) {
			int seen = matched % GAP_UNIT;
			return seen == 0 ? NONE : new Run(seen, seen - 1 + matched / GAP_UNIT, false);
		}

		int matched() { return seen == 0 ? 0 : seen + GAP_UNIT * (last + 1 - seen); }
	}

	/** Whether a saved {@code matched} decodes to a run that fits a window of {@code size}: see {@link Run}. */
	static boolean runFits(int matched, int size) {
		int seen = matched % Run.GAP_UNIT, skipped = matched / Run.GAP_UNIT;
		return seen <= size && skipped <= gapsAllowed(size) && (seen > 0 || skipped == 0) && seen + skipped <= size;
	}

	/**
	 * A sweep has reached what it is anchored to only when the page shows the anchor window itself: its Posts one after
	 * another, in the window's order. Up to {@link #gapsAllowed} of them may be missing, because a Post unliked since must
	 * not send the sweep on to the natural end; so a run joins once it has seen all but that many. Nothing else counts as
	 * evidence: saved ranks, in particular, are not, because a Post liked again (or ranked by {@code /sync/recent}, a probe
	 * or a dropped head sweep) keeps ranks that say nothing about what now lies below it on X.
	 * <p>
	 * {@code carried} is the run the previous page ended with. Its next Post must be past the last one's window position
	 * and at most {@code allowed} positions past {@code seen}: positions only ever go up, so no Post is counted twice or
	 * out of order, and the gaps over the whole run stay within {@code allowed} exactly, whether or not it crosses pages.
	 * The skipped positions themselves never need storing.
	 */
	static Run follow(List<String> ids, List<String> window, Run carried) {
		int size = window.size(), allowed = gapsAllowed(size);
		int seen = carried.seen(), last = carried.last();
		for (String id : ids) {
			int at = seen > 0 ? position(window, id, last + 1, seen + allowed) : -1;
			if (at < 0) {
				seen = 0; // the run is broken; this Post may start a new one
				at = position(window, id, 0, allowed);
			}
			if (at < 0) continue;
			seen++;
			last = at;
			if (seen >= size - allowed) return new Run(seen, last, true);
		}
		return seen == 0 ? Run.NONE : new Run(seen, last, false);
	}

	private static int position(List<String> window, String id, int from, int to) {
		for (int i = from; i <= to && i < window.size(); i++) if (window.get(i).equals(id)) return i;
		return -1;
	}

	static List<String> postIds(XLikePage page) { return page.candidates().stream().map(c -> c.xPostId()).toList(); }

	/** A window proves a join only with at least two different Posts: one shared Post is not an ordering. */
	static boolean trusted(List<String> ids) { return ids != null && new HashSet<>(ids).size() >= 2; }

	/** Saves one page of this sweep with its checkpoint in one transaction. */
	XLikeSyncSummary save(XLikePage page, RecentState current, RecentState next, Set<String> previouslyOrdered) {
		if (!isHead()) return persistence.saveRecentPage(page, current, next, previouslyOrdered);
		return persistence.saveHeadPage(page, current, next == null ? null : afterHead(next, false), previouslyOrdered);
	}

	/** The cursor cannot go on. A backlog sweep waits for an explicit reset; a head sweep is rebuilt from the head. */
	void abandon(XLikeSyncScan result, RecentState current, String backlogReason) {
		if (isHead()) {
			syncState.clearHead();
			result.reason = "HEAD_REBUILD";
		} else {
			syncState.saveRecent(invalid(current));
			result.reason = backlogReason;
		}
		result.partial = true;
		result.hasMore = true;
	}

	void finish(RecentState current, List<String> head) {
		syncState.saveRecent(new RecentState(null, current.maxResults(), "CAUGHT_UP", head,
				head, 0, current.orderNext(), current.orderFloor(), current.coverageToEnd()));
		if (current.coverageToEnd()) syncState.markComplete(current.maxResults());
	}

	/** Reports a sweep that left ACTIVE on this page. */
	void complete(XLikeSyncScan result, RecentState current) {
		if (isHead()) {
			// The page transaction already merged or dropped the head sweep.
			boolean merged = !"INVALID".equals(current.status());
			result.hasMore = !merged;
			result.reason = merged ? "CAUGHT_UP" : "HEAD_REBUILD";
			result.partial |= !merged;
			return;
		}
		result.hasMore = !"CAUGHT_UP".equals(current.status());
		result.reason = switch (current.status()) {
			case "CAUGHT_UP" -> "CAUGHT_UP";
			case "VERIFY" -> "VERIFY_PENDING";
			default -> "INVALID_TOKEN";
		};
		if ("CAUGHT_UP".equals(current.status())) finish(current, current.headIds());
		if ("INVALID".equals(current.status())) result.partial = true;
	}

	/**
	 * What the head sweep leaves after a page: still open, dropped (its cursor failed) or merged into the backlog
	 * sweep, which then starts at the head sweep's head window.
	 */
	XLikePersistenceService.HeadCheckpoint afterHead(RecentState next, boolean restart) {
		if ("ACTIVE".equals(next.status())) return new XLikePersistenceService.HeadCheckpoint(restart, next, null, 0);
		if ("INVALID".equals(next.status())) return new XLikePersistenceService.HeadCheckpoint(restart, null, null, 0);
		RecentState merged = syncState.loadRecent().map(backlog -> merge(backlog, next)).orElse(null);
		// A head sweep that reached the natural end has read every older Like too: History has nothing left either.
		int history = merged != null && next.coverageToEnd() ? merged.maxResults() : 0;
		return new XLikePersistenceService.HeadCheckpoint(restart, null, merged, history);
	}

	/**
	 * The backlog sweep once a head sweep has joined its window ({@code head} VERIFY or CAUGHT_UP). Its coverage now
	 * starts at the head sweep's head window; the cursor, anchor and rank band of the backlog stay as they were.
	 * <ul>
	 * <li>ACTIVE or INVALID: still backlog below, only its head window moves up. A head sweep that ran to the natural
	 * end covered everything, so the backlog is done and waits for the usual head check (VERIFY).</li>
	 * <li>VERIFY or CAUGHT_UP: joined on the very first page means the head and the join were seen in one response, so
	 * the observation is complete (CAUGHT_UP), as before; joined later, the head may have moved meanwhile (VERIFY).</li>
	 * <li>Whatever the backlog: a first page that was also the natural end is the whole list in one response
	 * (CAUGHT_UP); the backlog's cursor has nothing left to read.</li>
	 * </ul>
	 */
	static RecentState merge(RecentState backlog, RecentState head) {
		boolean toEnd = backlog.coverageToEnd() || head.coverageToEnd();
		List<String> top = head.headIds();
		boolean settled = "VERIFY".equals(backlog.status()) || "CAUGHT_UP".equals(backlog.status());
		if (!settled && !head.coverageToEnd()) {
			return new RecentState(backlog.nextToken(), backlog.maxResults(), backlog.status(), backlog.anchorIds(), top,
					backlog.matched(), backlog.orderNext(), backlog.orderFloor(), backlog.coverageToEnd());
		}
		if ((settled || head.coverageToEnd()) && "CAUGHT_UP".equals(head.status())) {
			return new RecentState(null, backlog.maxResults(), "CAUGHT_UP", top, top, 0,
					backlog.orderNext(), backlog.orderFloor(), toEnd);
		}
		return new RecentState(null, backlog.maxResults(), "VERIFY", backlog.anchorIds(), top, 0,
				backlog.orderNext(), backlog.orderFloor(), toEnd);
	}
}
