package com.yuutara.illustrationarchive.service;

/**
 * What went wrong with an AI analysis, for the page to act on instead of reading the Chinese message.
 * {@code retryable}: the same click may work later. {@code openSettings}: the fix is in Settings (key or model).
 */
public enum AiErrorCode {
	AI_DISABLED(503, false, false),
	KEY_MISSING(503, false, true),
	MODEL_NOT_ALLOWED(503, false, true),
	KEY_REJECTED(502, false, true),
	LOCATION_UNSUPPORTED(502, false, false),
	QUOTA_DAILY(429, false, true),
	RATE_LIMITED(429, true, false),
	MODEL_NOT_FOUND(503, false, true),
	UPSTREAM_OVERLOADED(503, true, false),
	UPSTREAM_ERROR(502, true, false),
	AI_SAFETY_BLOCKED(422, false, false),
	TIMEOUT(504, true, false),
	NETWORK(502, true, false),
	TRUNCATED(502, true, false),
	INVALID_RESULT(502, true, false),
	TOO_LARGE(422, false, false),
	NOT_FOUND(404, false, false),
	NO_STATIC_IMAGE(422, false, false);

	private final int httpStatus;
	private final boolean retryable;
	private final boolean openSettings;

	AiErrorCode(int httpStatus, boolean retryable, boolean openSettings) {
		this.httpStatus = httpStatus;
		this.retryable = retryable;
		this.openSettings = openSettings;
	}

	public int httpStatus() {
		return httpStatus;
	}

	public boolean retryable() {
		return retryable;
	}

	public boolean openSettings() {
		return openSettings;
	}
}
