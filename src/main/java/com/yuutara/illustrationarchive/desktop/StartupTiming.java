package com.yuutara.illustrationarchive.desktop;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.lang.management.ManagementFactory;
import java.util.concurrent.TimeUnit;

/**
 * Captures desktop startup milestones in memory and writes one structured summary line to {@code desktop.log} once the
 * window is revealed (after Spring Boot has initialized logging). Keeps startup overhead near zero and logs no paths or
 * credentials.
 */
final class StartupTiming {

	private static final Logger log = LoggerFactory.getLogger(StartupTiming.class);

	private final long mainStartJvmMs;
	private final long mainStartNanos;
	private boolean logged;
	private boolean lateReadyLogged;

	private volatile long lockMs = -1;
	private volatile long recoverMs = -1;
	private volatile long bgStartMs = -1;
	private volatile long windowOpenDurationMs = -1;
	private volatile long windowOpenDoneMs = -1;
	private volatile long upgradeCheckDurationMs = -1;
	private volatile String upgradeCheckState = "skipped";
	private volatile long upgradeBackupDurationMs = -1;
	private volatile long serverStartDurationMs = -1;
	private volatile long serverStartDoneMs = -1;
	private volatile boolean flywaySkipped;
	private volatile long windowLoadMs = -1;
	private volatile long pageLoadedMs = -1;
	private volatile long pageReadyMs = -1;
	private volatile long revealedMs = -1;

	private StartupTiming(long mainStartJvmMs, long mainStartNanos) {
		this.mainStartJvmMs = mainStartJvmMs;
		this.mainStartNanos = mainStartNanos;
	}

	static StartupTiming begin() {
		return new StartupTiming(ManagementFactory.getRuntimeMXBean().getUptime(), System.nanoTime());
	}

	static StartupTiming forTest(long mainStartJvmMs, long mainStartNanos) {
		return new StartupTiming(mainStartJvmMs, mainStartNanos);
	}

	private long sinceMain(long nowNanos) {
		return Math.max(0L, TimeUnit.NANOSECONDS.toMillis(nowNanos - mainStartNanos));
	}

	private static long duration(long startNanos, long endNanos) {
		return Math.max(0L, TimeUnit.NANOSECONDS.toMillis(endNanos - startNanos));
	}

	void markLockAcquired() {
		lockMs = sinceMain(System.nanoTime());
	}

	void markRecoverDone() {
		recoverMs = sinceMain(System.nanoTime());
	}

	void markBackgroundStart() {
		bgStartMs = sinceMain(System.nanoTime());
	}

	void recordWindowOpen(long startNanos) {
		long now = System.nanoTime();
		windowOpenDurationMs = duration(startNanos, now);
		windowOpenDoneMs = sinceMain(now);
	}

	void recordUpgradeCheck(long startNanos, UpgradeBackup.SchemaState state) {
		upgradeCheckDurationMs = duration(startNanos, System.nanoTime());
		upgradeCheckState = state == null ? "unknown" : state.name();
	}

	void recordUpgradeBackup(long startNanos) {
		upgradeBackupDurationMs = duration(startNanos, System.nanoTime());
	}

	void recordServerStart(long startNanos, boolean flywaySkipped) {
		long now = System.nanoTime();
		serverStartDurationMs = duration(startNanos, now);
		serverStartDoneMs = sinceMain(now);
		this.flywaySkipped = flywaySkipped;
	}

	void markWindowLoad() {
		if (windowLoadMs < 0) {
			windowLoadMs = sinceMain(System.nanoTime());
		}
	}

	void markPageLoaded() {
		if (pageLoadedMs < 0) {
			pageLoadedMs = sinceMain(System.nanoTime());
		}
	}

	synchronized void markPageReady() {
		if (pageReadyMs < 0) {
			pageReadyMs = sinceMain(System.nanoTime());
			if (logged && !lateReadyLogged) {
				lateReadyLogged = true;
				log.info(formatLateReadySummary());
			}
		}
	}

	synchronized void markRevealedAndLog() {
		if (revealedMs < 0) {
			revealedMs = sinceMain(System.nanoTime());
		}
		logSummary();
	}

	synchronized void logSummary() {
		if (!logged) {
			logged = true;
			log.info(formatSummary());
		}
	}

	String formatLateReadySummary() {
		long totalJvmMs = mainStartJvmMs + pageReadyMs;
		long loadToReadyMs = windowLoadMs >= 0 ? Math.max(0L, pageReadyMs - windowLoadMs) : -1;
		long revealToReadyMs = revealedMs >= 0 ? Math.max(0L, pageReadyMs - revealedMs) : -1;
		return "Startup timing (late page ready): totalJvmMs=" + totalJvmMs
				+ ", pageReadyAt=" + pageReadyMs + "ms"
				+ ", revealedAt=" + revealedMs + "ms"
				+ ", loadToReady=" + loadToReadyMs + "ms"
				+ ", revealToReady=" + revealToReadyMs + "ms";
	}

	String formatSummary() {
		long endSinceMain = revealedMs >= 0 ? revealedMs : (serverStartDoneMs >= 0 ? serverStartDoneMs : sinceMain(System.nanoTime()));
		long totalJvmMs = mainStartJvmMs + endSinceMain;
		long loadToReadyMs = (windowLoadMs >= 0 && pageReadyMs >= 0) ? Math.max(0L, pageReadyMs - windowLoadMs) : -1;
		long readyToRevealMs = (pageReadyMs >= 0 && revealedMs >= 0) ? Math.max(0L, revealedMs - pageReadyMs) : -1;
		StringBuilder sb = new StringBuilder(256);
		sb.append("Startup timing: totalJvmMs=").append(totalJvmMs)
				.append(", mainStartJvmMs=").append(mainStartJvmMs)
				.append(", mainToRevealMs=").append(endSinceMain)
				.append(" | lockAt=").append(lockMs).append("ms")
				.append(", recoverAt=").append(recoverMs).append("ms")
				.append(", bgStartAt=").append(bgStartMs).append("ms")
				.append(", windowOpen=").append(windowOpenDurationMs).append("ms(doneAt=").append(windowOpenDoneMs).append("ms)")
				.append(", upgradeCheck=").append(upgradeCheckDurationMs).append("ms(").append(upgradeCheckState).append(')');
		if (upgradeBackupDurationMs >= 0) {
			sb.append(", upgradeBackup=").append(upgradeBackupDurationMs).append("ms");
		}
		sb.append(", serverStart=").append(serverStartDurationMs).append("ms(doneAt=").append(serverStartDoneMs)
				.append("ms,flywaySkipped=").append(flywaySkipped).append(')')
				.append(", windowLoadAt=").append(windowLoadMs).append("ms")
				.append(", pageLoadedAt=").append(pageLoadedMs).append("ms")
				.append(", pageReadyAt=").append(pageReadyMs).append("ms")
				.append(", revealedAt=").append(revealedMs).append("ms")
				.append(", loadToReady=").append(loadToReadyMs).append("ms")
				.append(", readyToReveal=").append(readyToRevealMs).append("ms");
		return sb.toString();
	}
}
