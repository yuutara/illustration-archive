package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.desktop.MaintenanceGate;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.SmartLifecycle;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Runs 30-day Trash expiration and pending file-cleanup retries shortly after desktop startup and periodically
 * while the desktop app remains open, and coordinates shutdown drainage before the database pool closes.
 */
@Component
@ConditionalOnProperty(name = "illustration-archive.ui.desktop", havingValue = "true")
public class TrashPurgeScheduler implements SmartLifecycle, DisposableBean {

	public static final String INITIAL_DELAY_MS_PROPERTY = "illustration-archive.trash.purge-initial-delay-ms";
	private static final Logger log = LoggerFactory.getLogger(TrashPurgeScheduler.class);
	private static final long CHECK_INTERVAL_MINUTES = 60L;
	static final Duration DEFAULT_DRAIN_TIMEOUT = Duration.ofSeconds(60);
	static final Duration DEFAULT_INITIAL_DELAY = Duration.ofSeconds(15);

	private final IllustrationTrashService trashService;
	private final MaintenanceGate maintenanceGate;
	private final Duration drainTimeout;
	private final Duration initialDelay;
	private final AtomicBoolean stopping = new AtomicBoolean(false);
	private final AtomicBoolean lifecycleRunning = new AtomicBoolean(false);
	private final AtomicBoolean scheduled = new AtomicBoolean(false);
	private final AtomicBoolean initialPurgeCompleted = new AtomicBoolean(false);
	private final ScheduledThreadPoolExecutor executor = createExecutor();

	@Autowired
	public TrashPurgeScheduler(IllustrationTrashService trashService,
			@Autowired(required = false) MaintenanceGate maintenanceGate,
			@Value("${" + INITIAL_DELAY_MS_PROPERTY + ":15000}") long initialDelayMillis) {
		this(trashService, maintenanceGate, DEFAULT_DRAIN_TIMEOUT, Duration.ofMillis(Math.max(0L, initialDelayMillis)));
	}

	public TrashPurgeScheduler(IllustrationTrashService trashService) {
		this(trashService, null, DEFAULT_DRAIN_TIMEOUT, DEFAULT_INITIAL_DELAY);
	}

	protected TrashPurgeScheduler(IllustrationTrashService trashService, MaintenanceGate maintenanceGate,
			Duration drainTimeout, Duration initialDelay) {
		this.trashService = trashService;
		this.maintenanceGate = maintenanceGate;
		this.drainTimeout = drainTimeout;
		this.initialDelay = initialDelay == null || initialDelay.isNegative() ? Duration.ZERO : initialDelay;
	}

	private static ScheduledThreadPoolExecutor createExecutor() {
		ScheduledThreadPoolExecutor pool = new ScheduledThreadPoolExecutor(1, runnable -> {
			Thread thread = new Thread(runnable, "trash-purge");
			thread.setDaemon(true);
			return thread;
		});
		// Do not block app exit waiting for a delayed first run that has not started yet; in-flight runs still drain.
		pool.setExecuteExistingDelayedTasksAfterShutdownPolicy(false);
		pool.setContinueExistingPeriodicTasksAfterShutdownPolicy(false);
		return pool;
	}

	Duration initialDelay() {
		return initialDelay;
	}

	@Override
	public void start() {
		lifecycleRunning.set(true);
	}

	@Override
	public boolean isAutoStartup() {
		return true;
	}

	@Override
	public boolean isRunning() {
		return lifecycleRunning.get();
	}

	@Override
	public int getPhase() {
		// Stop before Tomcat and bean destruction so new work is refused as soon as context shutdown starts.
		return Integer.MAX_VALUE;
	}

	@Override
	public void stop() {
		lifecycleRunning.set(false);
		requestStop();
		executor.shutdown();
	}

	@EventListener(ApplicationReadyEvent.class)
	void scheduleOnReady() {
		if (!stopping.get() && scheduled.compareAndSet(false, true)) {
			long delayMillis = Math.max(0L, initialDelay.toMillis());
			executor.scheduleWithFixedDelay(this::runOnce, delayMillis,
					TimeUnit.MINUTES.toMillis(CHECK_INTERVAL_MINUTES), TimeUnit.MILLISECONDS);
		}
	}

	public void requestStop() {
		stopping.set(true);
		if (maintenanceGate != null) {
			maintenanceGate.closeForShutdown();
		}
	}

	public void resumeAfterCancelledStop() {
		stopping.set(false);
	}

	/** True until the initial startup expiration check has finished (or shutdown started). */
	public boolean isInitialPurgePending() {
		return !initialPurgeCompleted.get() && !stopping.get();
	}

	void runOnce() {
		if (stopping.get()) {
			return;
		}
		try {
			trashService.purgeExpiredAndCleanup(stopping::get);
		} catch (RuntimeException exception) {
			log.warn("Scheduled Trash expiration check failed.", exception);
		} finally {
			initialPurgeCompleted.set(true);
		}
	}

	@Override
	public void destroy() {
		lifecycleRunning.set(false);
		requestStop();
		executor.shutdown();
		awaitInFlightPurge();
		awaitMaintenanceGateDrain();
	}

	private void awaitInFlightPurge() {
		long timeoutMillis = Math.max(1L, drainTimeout.toMillis());
		boolean loggedSlow = false;
		try {
			while (!executor.isTerminated()) {
				if (executor.awaitTermination(timeoutMillis, TimeUnit.MILLISECONDS)) {
					return;
				}
				if (!loggedSlow) {
					log.warn("In-flight background Trash cleanup is still running after {}ms; waiting for DB writeback before closing DataSource.",
							timeoutMillis);
					loggedSlow = true;
				}
			}
		} catch (InterruptedException interrupted) {
			Thread.currentThread().interrupt();
			log.warn("Interrupted while waiting for background Trash cleanup during shutdown.");
		}
	}

	private void awaitMaintenanceGateDrain() {
		if (maintenanceGate == null) {
			return;
		}
		long timeoutMillis = Math.max(1L, drainTimeout.toMillis());
		Duration stepTimeout = Duration.ofMillis(timeoutMillis);
		boolean loggedSlow = false;
		try {
			while (!maintenanceGate.close(stepTimeout, () -> false)) {
				if (!loggedSlow) {
					log.warn("MaintenanceGate still has active work after {}ms; waiting before closing DataSource.",
							timeoutMillis);
					loggedSlow = true;
				}
			}
		} catch (InterruptedException interrupted) {
			Thread.currentThread().interrupt();
			log.warn("Interrupted while waiting for MaintenanceGate to drain before closing DataSource.");
		}
	}
}
