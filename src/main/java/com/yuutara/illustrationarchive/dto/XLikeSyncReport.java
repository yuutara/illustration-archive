package com.yuutara.illustrationarchive.dto;

/**
 * Counts describe this operation, never the full Pending Inbox. No pagination tokens are exposed.
 * {@code readLimitNeeded} is the per-sync item allowance required for a blocked saved page or both phases.
 * Phase stop reasons identify what actually blocked or advanced in this run.
 */
public record XLikeSyncReport(Phase recent, Phase history, int pageBudget, int scanBudget,
		int newBudget, boolean partial, String historyStatus, String recentStatus, Integer readLimitNeeded,
		int trashedExistingCount) {
	public XLikeSyncReport(Phase recent, Phase history, int pageBudget, int scanBudget,
			int newBudget, boolean partial, String historyStatus, String recentStatus, Integer readLimitNeeded) {
		this(recent, history, pageBudget, scanBudget, newBudget, partial, historyStatus, recentStatus, readLimitNeeded, 0);
	}
	public XLikeSyncReport(Phase recent, Phase history, int pageBudget, int scanBudget,
			int newBudget, boolean partial, String historyStatus, String recentStatus) {
		this(recent, history, pageBudget, scanBudget, newBudget, partial, historyStatus, recentStatus, null, 0);
	}
	public XLikeSyncReport(Phase recent, Phase history, int pageBudget, int scanBudget,
			int newBudget, boolean partial, String historyStatus) {
		this(recent, history, pageBudget, scanBudget, newBudget, partial, historyStatus, "UNKNOWN");
	}
	/**
	 * accountStatus: OK, CHANGED (progress belongs to another account) or UNATTRIBUTED (saved before owners were
	 * recorded). currentAccount and currentAccountId name the signed-in account a sync refused, and are null while the
	 * status is OK. accountConfirmation is sent back with the user's answer, which only counts while it still matches.
	 */
	public record Progress(String recentStatus, String historyStatus, boolean unscannedIntervals, String accountStatus,
			String currentAccount, String currentAccountId, String accountConfirmation) { }
	public record Phase(int pagesRequested, int pagesSaved, int scannedCount, int reservedScanCount,
			int newCount, int existingCount, int processedCount, int unsupportedCount,
			boolean scanCountKnown, boolean hasMore, String stopReason, Integer upstreamStatus,
			int newUnsupportedCount, int existingUnsupportedCount) {
		public Phase(int pagesRequested, int pagesSaved, int scannedCount, int reservedScanCount,
				int newCount, int existingCount, int processedCount, int unsupportedCount,
				boolean scanCountKnown, boolean hasMore, String stopReason, Integer upstreamStatus) {
			this(pagesRequested, pagesSaved, scannedCount, reservedScanCount, newCount, existingCount, processedCount,
					unsupportedCount, scanCountKnown, hasMore, stopReason, upstreamStatus, unsupportedCount, 0);
		}
	}
}
