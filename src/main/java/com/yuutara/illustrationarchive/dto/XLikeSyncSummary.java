package com.yuutara.illustrationarchive.dto;

public record XLikeSyncSummary(int pagesFetched, int fetchedCount, int newCount, int existingCount,
		int pendingCount, int unsupportedCount, boolean hasMore,
		boolean stoppedByMaxPages, boolean stoppedByInvalidToken, int trashedExistingCount, int existingUnsupportedCount) {
	public XLikeSyncSummary(int pagesFetched, int fetchedCount, int newCount, int existingCount,
			int pendingCount, int unsupportedCount, boolean hasMore,
			boolean stoppedByMaxPages, boolean stoppedByInvalidToken, int trashedExistingCount) {
		this(pagesFetched, fetchedCount, newCount, existingCount, pendingCount, unsupportedCount,
				hasMore, stoppedByMaxPages, stoppedByInvalidToken, trashedExistingCount, 0);
	}

	public XLikeSyncSummary(int pagesFetched, int fetchedCount, int newCount, int existingCount,
			int pendingCount, int unsupportedCount, boolean hasMore,
			boolean stoppedByMaxPages, boolean stoppedByInvalidToken) {
		this(pagesFetched, fetchedCount, newCount, existingCount, pendingCount, unsupportedCount,
				hasMore, stoppedByMaxPages, stoppedByInvalidToken, 0);
	}
}
