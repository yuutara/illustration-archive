package com.yuutara.illustrationarchive.service;

import java.io.IOException;
import java.io.InputStream;
import java.net.SocketTimeoutException;
import java.time.Duration;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** HttpRequest.timeout ends at headers for ofInputStream(). Bound the remaining body lifetime. */
final class DeadlineInputStream extends InputStream {
	static final Duration DEFAULT = Duration.ofSeconds(60);
	private static final ScheduledThreadPoolExecutor TIMER = new ScheduledThreadPoolExecutor(1,
			Thread.ofPlatform().daemon().name("cdn-body-deadline").factory());
	static {
		TIMER.setRemoveOnCancelPolicy(true);
	}

	private final InputStream body;
	private final ScheduledFuture<?> timeout;
	private volatile boolean expired;

	DeadlineInputStream(InputStream body, Duration duration) {
		this.body = body;
		timeout = TIMER.schedule(() -> {
			expired = true;
			try {
				body.close(); // Cancels the JDK HTTP subscription and wakes a blocked read.
			} catch (IOException ignored) {
				// Readers still observe the deadline.
			}
		}, duration.toNanos(), TimeUnit.NANOSECONDS);
	}

	@Override public int read() throws IOException {
		checkDeadline();
		int result;
		try {
			result = body.read();
		} catch (IOException failure) {
			throw expired ? timeoutException(failure) : failure;
		}
		return completed(result);
	}

	@Override public int read(byte[] buffer, int offset, int length) throws IOException {
		checkDeadline();
		int result;
		try {
			result = body.read(buffer, offset, length);
		} catch (IOException failure) {
			throw expired ? timeoutException(failure) : failure;
		}
		return completed(result);
	}

	private int completed(int result) throws IOException {
		if (result == -1) timeout.cancel(false);
		checkDeadline();
		return result;
	}

	private void checkDeadline() throws SocketTimeoutException {
		if (expired) throw timeoutException(null);
	}

	private static SocketTimeoutException timeoutException(IOException cause) {
		var failure = new SocketTimeoutException("CDN response body deadline exceeded.");
		failure.initCause(cause);
		return failure;
	}

	@Override public int available() throws IOException {
		checkDeadline();
		return body.available();
	}

	@Override public void close() throws IOException {
		timeout.cancel(false);
		body.close();
	}
}
