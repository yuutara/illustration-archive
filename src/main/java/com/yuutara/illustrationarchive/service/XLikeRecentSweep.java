package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.XLikePage;
import com.yuutara.illustrationarchive.dto.XLikeSyncSummary;
import com.yuutara.illustrationarchive.repository.XLikeRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository.RecentState;

import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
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
				&& state.matched() >= 0 && (state.anchorIds() == null || state.matched() <= state.anchorIds().size())
				&& (!"ACTIVE".equals(state.status()) || !trusted(state.anchorIds()) || state.matched() < state.anchorIds().size())
				&& (!"ACTIVE".equals(state.status()) || state.headIds() == null || (state.nextToken() != null && !state.nextToken().isBlank()));
	}

	static RecentState invalid(RecentState s) {
		return new RecentState(s.nextToken(), s.maxResults(), "INVALID", s.anchorIds(),
				s.headIds(), s.matched(), s.orderNext(), s.orderFloor(), s.coverageToEnd());
	}

	/**
	 * The checkpoint after {@code page}: null when the page must be retried, otherwise ACTIVE, VERIFY (joined after
	 * the first page, so the head may have moved meanwhile), CAUGHT_UP (joined on the first page) or INVALID.
	 */
	RecentState step(RecentState current, XLikePage page) {
		if (page.upstreamErrorCount() > 0) return null; // Data may commit; this page must be retried.
		List<String> ids = postIds(page);
		List<String> head = current.headIds() == null ? ids : current.headIds();
		int matched = current.matched();
		boolean joined = false;
		if (trusted(current.anchorIds())) {
			for (String id : ids) {
				if (id.equals(current.anchorIds().get(matched))) matched++;
				else matched = id.equals(current.anchorIds().get(0)) ? 1 : 0;
				if (matched == current.anchorIds().size()) { joined = true; break; }
			}
			if (!joined) joined = tolerantJoin(ids, current.anchorIds(), current.orderFloor());
		}
		String status = (!page.hasMore() || joined) ? (current.headIds() == null ? "CAUGHT_UP" : "VERIFY") : "ACTIVE";
		if ("ACTIVE".equals(status) && (page.nextToken() == null || page.nextToken().isBlank()
				|| page.nextToken().equals(current.nextToken()) || seen(page.nextToken()))) status = "INVALID";
		return new RecentState(page.nextToken(), current.maxResults(), status,
				"CAUGHT_UP".equals(status) ? head : current.anchorIds(), head, "CAUGHT_UP".equals(status) ? 0 : matched,
				Math.subtractExact(current.orderNext(), page.candidates().size()), current.orderFloor(),
				current.coverageToEnd() || !page.hasMore());
	}

	private boolean seen(String token) {
		return isHead() ? syncState.headHasSeen(token) : syncState.recentHasSeen(token);
	}

	/** Whether one page alone reaches {@code anchor}: the whole window in a row, or the tolerant rule. */
	boolean joinsWithin(List<String> ids, List<String> anchor, long floor) {
		if (!trusted(anchor)) return false;
		return Collections.indexOfSubList(ids, anchor) >= 0 || tolerantJoin(ids, anchor, floor);
	}

	/**
	 * Unliking a Post in the anchor window must not send the sweep on to the natural end. Three Posts in a row on this
	 * page whose saved ranks also run one after another (each exactly one lower) were saved in that same order by
	 * earlier coverage, so the page has reached it. Only ranks from before this sweep ({@code floor}) and no higher than
	 * the anchor window's own count: a newer band (an abandoned or collapsed head sweep, a sweep that later failed) can
	 * hold consecutive ranks without proving anything about what lies below it.
	 */
	private boolean tolerantJoin(List<String> ids, List<String> anchor, long floor) {
		if (ids.size() < 3) return false;
		Set<String> asked = new LinkedHashSet<>(ids);
		asked.addAll(anchor);
		Map<String, Long> ranks = items.findLikesOrders(asked);
		long ceiling = anchor.stream().map(ranks::get).filter(r -> r != null && r > 0 && r <= floor)
				.mapToLong(Long::longValue).max().orElse(0);
		if (ceiling <= 0) return false;
		for (int i = 0; i + 2 < ids.size(); i++) {
			Long first = ranks.get(ids.get(i)), second = ranks.get(ids.get(i + 1)), third = ranks.get(ids.get(i + 2));
			if (first == null || second == null || third == null) continue;
			if (first <= ceiling && third > 0 && second == first - 1 && third == first - 2) return true;
		}
		return false;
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
		int history = merged != null && "CAUGHT_UP".equals(merged.status()) && merged.coverageToEnd() ? merged.maxResults() : 0;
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
		if (settled && "CAUGHT_UP".equals(head.status())) {
			return new RecentState(null, backlog.maxResults(), "CAUGHT_UP", top, top, 0,
					backlog.orderNext(), backlog.orderFloor(), toEnd);
		}
		return new RecentState(null, backlog.maxResults(), "VERIFY", backlog.anchorIds(), top, 0,
				backlog.orderNext(), backlog.orderFloor(), toEnd);
	}
}
