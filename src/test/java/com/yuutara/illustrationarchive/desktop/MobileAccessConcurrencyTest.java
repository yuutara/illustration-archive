package com.yuutara.illustrationarchive.desktop;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class MobileAccessConcurrencyTest {

	@TempDir
	Path home;

	private MobileAccess createMobileAccess(java.util.function.Supplier<List<String>> lanAddresses) throws Exception {
		Files.createDirectories(home.resolve("config"));
		Files.writeString(home.resolve("config").resolve("settings.properties"),
				"mobile.enabled=true\nmobile.address=192.0.2.10\n", StandardCharsets.UTF_8);
		DesktopSettings settings = new DesktopSettings(home.toString());
		MobileDeviceStore devices = new MobileDeviceStore(home.toString());
		return new MobileAccess(settings, null, devices, home.toString(), 0, lanAddresses);
	}

	@Test
	void writeRacingWithStartupRestoreDoesNotDeadlock() throws Exception {
		CountDownLatch entered = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		MobileAccess mobile = createMobileAccess(() -> {
			entered.countDown();
			try {
				release.await(5, TimeUnit.SECONDS);
			} catch (InterruptedException interrupted) {
				Thread.currentThread().interrupt();
			}
			return List.of();
		});

		mobile.onReady();
		assertTrue(entered.await(5, TimeUnit.SECONDS));

		CompletableFuture<MobileAccess.Status> writeFuture = CompletableFuture.supplyAsync(() -> mobile.setXInboxEnabled(true));
		Thread.sleep(60);
		assertFalse(writeFuture.isDone(), "write must wait for in-flight startup restore before mutating");

		release.countDown();
		MobileAccess.Status updated = writeFuture.get(5, TimeUnit.SECONDS);
		assertTrue(updated.xInboxEnabled());
		assertFalse(updated.active());
	}

	@Test
	void closeWaitsForInFlightStartupRestoreAndNeverLeaks() throws Exception {
		CountDownLatch entered = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		MobileAccess mobile = createMobileAccess(() -> {
			entered.countDown();
			try {
				release.await(5, TimeUnit.SECONDS);
			} catch (InterruptedException interrupted) {
				Thread.currentThread().interrupt();
			}
			return List.of("192.0.2.10");
		});

		mobile.onReady();
		assertTrue(entered.await(5, TimeUnit.SECONDS));

		CountDownLatch closeDone = new CountDownLatch(1);
		CompletableFuture<Void> closeFuture = CompletableFuture.runAsync(() -> {
			mobile.close();
			closeDone.countDown();
		});

		assertFalse(closeDone.await(150, TimeUnit.MILLISECONDS), "close must not return before startup restore finishes");
		release.countDown();
		closeFuture.get(5, TimeUnit.SECONDS);
		assertTrue(closeDone.await(5, TimeUnit.SECONDS));
		assertEquals(-1, mobile.port());
	}

	@Test
	void closeBeforeOnReadyPreventsStartupRestore() throws Exception {
		AtomicInteger calls = new AtomicInteger();
		MobileAccess mobile = createMobileAccess(() -> {
			calls.incrementAndGet();
			return List.of("192.0.2.10");
		});

		mobile.close();
		mobile.onReady();

		assertEquals(0, calls.get());
		assertEquals(-1, mobile.port());
	}
}
