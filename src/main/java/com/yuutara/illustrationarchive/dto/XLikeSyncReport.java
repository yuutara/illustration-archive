package com.yuutara.illustrationarchive.dto;

/**
 * Counts describe this operation, never the full Pending Inbox. No pagination tokens are exposed.
 * {@code readLimitNeeded} is the per-sync item allowance a page this button needs would take: the limit is set too low
 * for it ever to fit. Phase stop reasons identify what actually blocked or advanced in this run.
 * <p>
 * {@code mode} is the button pressed. {@code head} is the head check and the head sweep ({@code LATEST_FIRST});
 * {@code recent} is the backlog sweep and {@code history} the older History cursor. {@code headStatus} and
 * {@code hasBackfillPending} are the progress after this run, as in {@link Progress}.
 */
public record XLikeSyncReport(Phase recent, Phase history, int pageBudget, int scanBudget,
		int newBudget, boolean partial, String historyStatus, String recentStatus, Integer readLimitNeeded,
		int trashedExistingCount, Phase head, String mode, String headStatus, boolean hasBackfillPending) {
	public XLikeSyncReport(Phase recent, Phase history, int pageBudget, int scanBudget,
			int newBudget, boolean partial, String historyStatus, String recentStatus, Integer readLimitNeeded,
			int trashedExistingCount) {
		this(recent, history, pageBudget, scanBudget, newBudget, partial, historyStatus, recentStatus, readLimitNeeded,
				trashedExistingCount, null, null, null, false);
	}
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
	 * <p>
	 * headStatus: UNKNOWN (nothing read from the head yet), ACTIVE (a head sweep is still joining newer Likes),
	 * VERIFY (joined, the head is checked again next time) or CAUGHT_UP (the newest Likes joined the saved ones when
	 * last looked at). hasBackfillPending: the backlog sweep or History still has older Likes to read.
	 */
	public record Progress(String recentStatus, String historyStatus, boolean unscannedIntervals, String accountStatus,
			String currentAccount, String currentAccountId, String accountConfirmation, String headStatus,
			boolean hasBackfillPending) {
		public Progress(String recentStatus, String historyStatus, boolean unscannedIntervals, String accountStatus,
				String currentAccount, String currentAccountId, String accountConfirmation) {
			this(recentStatus, historyStatus, unscannedIntervals, accountStatus, currentAccount, currentAccountId,
					accountConfirmation, "UNKNOWN", false);
		}
	}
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
