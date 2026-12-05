package com.yuutara.illustrationarchive.service;

/**
 * What one press of a sync button pays for. {@code LATEST_FIRST} reads from X's first page until the newest Likes
 * join what is already saved, then stops. {@code CONTINUE_BACKFILL} skips the first page and spends the read limit on
 * the backlog sweep and then History.
 */
public enum XLikeSyncMode {
	LATEST_FIRST, CONTINUE_BACKFILL;

	/** Null keeps the default; anything else unknown is a bad request. */
	public static XLikeSyncMode parse(String value) {
		if (value == null || value.isBlank()) return LATEST_FIRST;
		try {
			return valueOf(value);
		} catch (IllegalArgumentException unknown) {
			throw new IllegalArgumentException("mode must be LATEST_FIRST or CONTINUE_BACKFILL.");
		}
	}
}
