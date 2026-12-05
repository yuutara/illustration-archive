package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.XLikePage;
import com.yuutara.illustrationarchive.dto.XLikeSyncReport;
import com.yuutara.illustrationarchive.dto.XLikeSyncSummary;

import java.util.Set;

/** What one phase of a sync did. Counts describe this operation only, never the whole Inbox. */
final class XLikeSyncScan {
	int requested, reserved, saved, savedFetched, scanned, added, existing, trashedExisting, pending, unsupported;
	int existingUnsupported;
	boolean scanKnown = true, hasMore, partial;
	String reason = "NOT_STARTED";
	XLikePage firstPage;
	Integer upstreamStatus;

	XLikeSyncScan() { }

	XLikeSyncScan(String reason) { this.reason = reason; }

	void add(XLikeSyncScan other) {
		saved += other.saved; savedFetched += other.savedFetched; scanned += other.scanned;
		added += other.added; existing += other.existing; trashedExisting += other.trashedExisting;
		pending += other.pending; unsupported += other.unsupported; existingUnsupported += other.existingUnsupported;
		scanKnown &= other.scanKnown; partial |= other.partial; hasMore = other.hasMore;
		reason = other.reason; upstreamStatus = other.upstreamStatus;
	}

	/** Adds one saved page. New items also count against the operation's new-item budget. */
	void count(XLikeSyncSummary page, XLikeSyncBudget.Usage usage) {
		saved++;
		savedFetched += page.fetchedCount();
		added += page.newCount();
		usage.added += page.newCount();
		existing += page.existingCount();
		trashedExisting += page.trashedExistingCount();
		pending += page.pendingCount();
		unsupported += page.unsupportedCount();
		existingUnsupported += page.existingUnsupportedCount();
	}

	boolean stoppedByBudget() {
		return Set.of("SCAN_BUDGET", "NEW_BUDGET", "PAGE_BUDGET").contains(reason);
	}

	XLikeSyncReport.Phase report() {
		return new XLikeSyncReport.Phase(requested, saved, scanned, reserved, added, existing,
				savedFetched - pending - unsupported, unsupported, scanKnown, hasMore, reason, upstreamStatus,
				unsupported - existingUnsupported, existingUnsupported);
	}
}
