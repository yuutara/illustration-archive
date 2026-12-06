package com.yuutara.illustrationarchive.dto;

import com.yuutara.illustrationarchive.service.AiErrorCode;
import com.yuutara.illustrationarchive.service.AiFailure;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;

/**
 * Why an analysis failed, for the page to act on by {@code code}, {@code retryable} and {@code openSettings}.
 * {@code message} stays for older pages. Only checked values go in: no Google message, key or image.
 *
 * @param httpStatus Google's status, not this response's
 * @param fallbackModel set when the page should offer "retry with the fallback model"
 */
public record AiErrorResponse(String code, String message, boolean retryable, boolean openSettings, String model,
		Integer httpStatus, String googleStatus, String googleReason, Long retryAfterSeconds, int attempts,
		List<String> triedModels, String fallbackModel) {

	public static AiErrorResponse of(ResponseStatusException exception) {
		if (exception instanceof AiFailure failure) {
			var d = failure.detail();
			Long retryAfter = d.retryAfter() == null ? null : Math.max(1, (d.retryAfter().toMillis() + 999) / 1000);
			return new AiErrorResponse(d.code().name(), failure.getReason(), d.code().retryable(), d.code().openSettings(),
					d.model(), d.httpStatus(), d.googleStatus(), d.googleReason(), retryAfter, d.attempts(), d.triedModels(),
					d.fallbackModel());
		}
		int status = exception.getStatusCode().value();
		return new AiErrorResponse(AiErrorCode.UPSTREAM_ERROR.name(), exception.getReason(), status >= 500 || status == 429,
				false, null, null, null, null, null, 0, List.of(), null);
	}
}
