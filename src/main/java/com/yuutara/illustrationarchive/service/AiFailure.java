package com.yuutara.illustrationarchive.service;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

import java.time.Duration;
import java.util.List;

/**
 * An AI analysis failure the page can act on. Every field is safe to show: Google's status and reason only pass
 * through a strict pattern, and no Google message, key or image ever goes into one.
 */
public class AiFailure extends ResponseStatusException {

	/**
	 * @param httpStatus Google's HTTP status (or {@code error.code} inside a 200), not this app's
	 * @param fallbackModel set only when the page should offer "retry with the fallback model"
	 */
	public record Detail(AiErrorCode code, String model, Integer httpStatus, String googleStatus, String googleReason,
			Duration retryAfter, int attempts, List<String> triedModels, String fallbackModel) {
	}

	private final Detail detail;

	public AiFailure(AiErrorCode code, String message) {
		this(new Detail(code, null, null, null, null, null, 0, List.of(), null), message, null);
	}

	AiFailure(Detail detail, String message, Throwable cause) {
		super(HttpStatus.valueOf(detail.code().httpStatus()), message, cause);
		this.detail = detail;
	}

	public Detail detail() {
		return detail;
	}

	public AiErrorCode code() {
		return detail.code();
	}

	/** The same failure, told with everything the whole request tried. */
	AiFailure withContext(int attempts, List<String> triedModels, String fallbackModel) {
		var d = detail;
		var told = new Detail(d.code(), d.model(), d.httpStatus(), d.googleStatus(), d.googleReason(), d.retryAfter(),
				attempts, List.copyOf(triedModels), fallbackModel);
		return new AiFailure(told, getReason(), getCause());
	}
}
