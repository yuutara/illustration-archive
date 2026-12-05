package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.XLikeCandidate;
import com.yuutara.illustrationarchive.dto.XLikeMedia;
import com.yuutara.illustrationarchive.dto.XLikePage;
import com.yuutara.illustrationarchive.dto.XLikeStatus;
import com.yuutara.illustrationarchive.dto.XLikeSyncSummary;
import com.yuutara.illustrationarchive.repository.XLikeMediaRepository;
import com.yuutara.illustrationarchive.repository.XLikeRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

@Service
public class XLikePersistenceService {
	private final XLikeRepository items;
	private final XLikeMediaRepository media;
	private final XLikeSyncStateRepository syncState;

	public XLikePersistenceService(XLikeRepository items, XLikeMediaRepository media, XLikeSyncStateRepository syncState) {
		this.items = items;
		this.media = media;
		this.syncState = syncState;
	}

	/** A fetched page is saved atomically; no filesystem operation is involved. */
	@Transactional
	public XLikeSyncSummary savePage(XLikePage page) {
		return save(page, null, false, Set.of(), null);
	}

	@Transactional
	public XLikeSyncSummary saveOrderedPage(XLikePage page, long firstOrder, boolean history) {
		return save(page, firstOrder, history, Set.of(), null);
	}

	@Transactional
	public XLikeSyncSummary saveOrderedPage(XLikePage page, long firstOrder, boolean history, Set<String> previouslyOrdered) {
		return save(page, firstOrder, history, previouslyOrdered, null);
	}

	@Transactional
	public XLikeSyncSummary saveRecentPage(XLikePage page, XLikeSyncStateRepository.RecentState current,
			XLikeSyncStateRepository.RecentState next, Set<String> previouslyOrdered) {
		XLikeSyncSummary saved = save(page, current.orderNext(), false, previouslyOrdered, current.orderFloor());
		if (next != null) {
			syncState.saveRecent(next);
			// This page reached the natural end: the sweep has read every older Like, so History has nothing left.
			if (next.coverageToEnd() && !current.coverageToEnd()) syncState.markComplete(next.maxResults());
		}
		return saved;
	}

	/**
	 * What a head page leaves behind, written with the page. {@code restart} first drops any older head sweep;
	 * {@code head} null drops the head sweep; {@code backlog} non-null is the backlog sweep the head was merged into;
	 * {@code completeHistory} non-zero marks History complete with that page size.
	 */
	public record HeadCheckpoint(boolean restart, XLikeSyncStateRepository.RecentState head,
			XLikeSyncStateRepository.RecentState backlog, int completeHistory) { }

	/** A head page: its Posts, their ranks in the head band and the head or merged backlog checkpoint commit together. */
	@Transactional
	public XLikeSyncSummary saveHeadPage(XLikePage page, XLikeSyncStateRepository.RecentState current,
			HeadCheckpoint after, Set<String> previouslyOrdered) {
		if (after != null && after.restart()) syncState.clearHead();
		XLikeSyncSummary saved = save(page, current.orderNext(), false, previouslyOrdered, current.orderFloor());
		if (after == null) return saved;
		if (after.head() != null) syncState.saveHead(after.head());
		else syncState.clearHead();
		if (after.backlog() != null) syncState.saveRecent(after.backlog());
		if (after.completeHistory() > 0) syncState.markComplete(after.completeHistory());
		return saved;
	}

	/**
	 * New Likes above an open head sweep, on the pages read from the head in order: ranked above everything, one after
	 * another, and the head window moves up with them, all in one transaction.
	 */
	@Transactional
	public List<XLikeSyncSummary> saveAboveHead(List<XLikePage> pages, long firstOrder,
			XLikeSyncStateRepository.RecentState head) {
		List<XLikeSyncSummary> saved = new ArrayList<>();
		Set<String> ordered = new HashSet<>();
		long order = firstOrder;
		for (XLikePage page : pages) {
			saved.add(save(page, order, false, ordered, null));
			page.candidates().forEach(candidate -> ordered.add(candidate.xPostId()));
			order = Math.subtractExact(order, page.candidates().size());
		}
		syncState.saveHead(head);
		return saved;
	}

	private XLikeSyncSummary save(XLikePage page, Long firstOrder, boolean history, Set<String> previouslyOrdered, Long floor) {
		int added = 0;
		int existing = 0;
		int trashedExisting = 0;
		int pending = 0;
		int unsupported = 0;
		int existingUnsupported = 0;
		int position = 0;
		Set<String> seen = new HashSet<>(previouslyOrdered);
		for (XLikeCandidate candidate : page.candidates()) {
			long order = firstOrder == null ? 0 : Math.subtractExact(firstOrder, position++);
			boolean firstObservation = seen.add(candidate.xPostId());
			Long itemId = firstOrder == null ? items.insertIfAbsent(candidate) : items.insertIfAbsent(candidate, order);
			XLikeStatus storedStatus;
			if (itemId == null) {
				existing++;
				storedStatus = items.findStatusByPostId(candidate.xPostId());
				if (storedStatus == XLikeStatus.IMPORTED && items.isImportedIllustrationTrashed(candidate.xPostId())) {
					trashedExisting++;
				}
				if (firstOrder != null && firstObservation) {
					if (floor != null) items.updateRecentOrder(candidate.xPostId(), order, floor, firstOrder,
							Math.subtractExact(firstOrder, page.candidates().size() - 1));
					else items.updateLikesOrder(candidate.xPostId(), order, history);
				}
				Long reopened = storedStatus == XLikeStatus.UNSUPPORTED && candidate.status() == XLikeStatus.PENDING
						? items.reopenUnsupported(candidate.xPostId()) : null;
				if (reopened != null) {
					media.deleteForItem(reopened);
					for (XLikeMedia attachment : candidate.media()) media.insert(reopened, attachment);
					storedStatus = XLikeStatus.PENDING;
				}
			} else {
				added++;
				storedStatus = candidate.status();
				for (XLikeMedia attachment : candidate.media()) {
					media.insert(itemId, attachment);
				}
			}
			if (storedStatus == XLikeStatus.PENDING) {
				pending++;
			} else if (storedStatus == XLikeStatus.UNSUPPORTED) {
				unsupported++;
				if (itemId == null) existingUnsupported++;
			}
		}
		return new XLikeSyncSummary(1, page.candidates().size(), added, existing,
				pending, unsupported, page.hasMore(), false, false, trashedExisting, existingUnsupported);
	}
}
