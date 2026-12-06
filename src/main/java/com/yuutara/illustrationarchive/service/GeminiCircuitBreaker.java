package com.yuutara.illustrationarchive.service;

import java.time.Duration;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Map;
import java.util.function.LongSupplier;

/**
 * Three overloads in a row from one model within two minutes send the next minute straight to the fallback model,
 * instead of making every click wait through the same retries. Any other answer from that model ends the run, but not
 * the cool-down: an answer arriving then is from a request sent before it began, and says nothing about the model now.
 */
final class GeminiCircuitBreaker {

	static final int THRESHOLD = 3;
	static final Duration WINDOW = Duration.ofMinutes(2);
	static final Duration COOL_DOWN = Duration.ofSeconds(60);

	private final LongSupplier nanoClock;
	private final Map<String, State> states = new HashMap<>();

	private static final class State {
		private final ArrayDeque<Long> overloads = new ArrayDeque<>();
		private Long openUntil;
	}

	GeminiCircuitBreaker(LongSupplier nanoClock) {
		this.nanoClock = nanoClock;
	}

	synchronized boolean isOpen(String model) {
		State state = states.get(model);
		if (state == null || state.openUntil == null) return false;
		if (nanoClock.getAsLong() - state.openUntil < 0) return true;
		state.openUntil = null;
		return false;
	}

	synchronized void overloaded(String model) {
		long now = nanoClock.getAsLong();
		State state = states.computeIfAbsent(model, ignored -> new State());
		state.overloads.addLast(now);
		while (now - state.overloads.peekFirst() > WINDOW.toNanos()) state.overloads.removeFirst();
		if (state.overloads.size() >= THRESHOLD) {
			state.overloads.clear();
			state.openUntil = now + COOL_DOWN.toNanos();
		}
	}

	synchronized void answered(String model) {
		if (!isOpen(model)) states.remove(model);
	}
}
