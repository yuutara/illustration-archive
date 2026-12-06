package com.yuutara.illustrationarchive.desktop;

import com.yuutara.illustrationarchive.desktop.DataFolderUsage.DiskReading;
import com.yuutara.illustrationarchive.desktop.DataFolderUsage.Failure;
import com.yuutara.illustrationarchive.desktop.DataFolderUsage.Part;
import com.yuutara.illustrationarchive.desktop.DataFolderUsage.PartKey;
import com.yuutara.illustrationarchive.desktop.DataFolderUsage.Snapshot;
import com.yuutara.illustrationarchive.desktop.DataFolderUsage.State;
import com.yuutara.illustrationarchive.repository.TrashRepository.TrashedStorage;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.AccessDeniedException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DataFolderUsageTest {

	@TempDir
	Path tempRoot;

	@Test
	void classifiesAllSevenPartsDeductsTrashAndNeverOverflows() throws Exception {
		Path home = Files.createDirectories(tempRoot.resolve("home"));
		writeBytes(home, "media/2026-12/a.png", 100);
		writeBytes(home, "media/2026-12/b.png", 250);
		writeBytes(home, "media/thumbnails/2026-12/a.png", 30);
		writeBytes(home, "media/thumbnails/2026-12/b.png", 70);
		writeBytes(home, "data/archive.mv.db", 500);
		writeBytes(home, "backups/pre-upgrade.zip", 400);
		writeBytes(home, "recovery/op1/previous/note.txt", 150);
		writeBytes(home, "webview2/cache.bin", 60);
		writeBytes(home, "logs/desktop.log", 40);
		writeBytes(home, "config/settings.properties", 20);
		writeBytes(home, "top-level.txt", 15);

		// Work 1 (b.png) is trashed; work 2 has no assets on disk; key deduplication keeps single deduction.
		TrashedStorage trashed = new TrashedStorage(2L, List.of("2026-12/b.png", "2026-12/b.png", "2026-12/missing.png"));
		DataFolderUsage usage = new DataFolderUsage(home, new MaintenanceGate(false), () -> trashed,
				h -> new DiskReading("E:\\", 10L * 1024 * 1024 * 1024, 100L * 1024 * 1024 * 1024),
				Clock.fixed(Instant.parse("2026-12-03T06:02:15Z"), ZoneOffset.UTC));
		try {
			Snapshot initial = usage.snapshot();
			assertEquals(State.IDLE, initial.state());
			assertNull(initial.result());
			assertNotNull(initial.disk());

			usage.scan(false);
			Snapshot done = awaitDone(usage);
			assertEquals(State.DONE, done.state());
			assertNotNull(done.result());
			assertEquals("2026-12-03T06:02:15Z", done.result().finishedAt());
			assertEquals(0L, done.result().unreadable());
			assertEquals(11L, done.scannedFiles());

			List<Part> parts = done.result().parts();
			assertEquals(List.of(PartKey.ORIGINALS, PartKey.THUMBNAILS, PartKey.DATABASE, PartKey.TRASH,
					PartKey.UPGRADE_BACKUPS, PartKey.RECOVERY, PartKey.OTHER),
					parts.stream().map(Part::key).toList());

			assertEquals(100L, part(parts, PartKey.ORIGINALS).bytes());
			assertEquals(30L, part(parts, PartKey.THUMBNAILS).bytes());
			assertEquals(500L, part(parts, PartKey.DATABASE).bytes());
			assertEquals(320L, part(parts, PartKey.TRASH).bytes());
			assertEquals(2L, part(parts, PartKey.TRASH).works());
			assertEquals(400L, part(parts, PartKey.UPGRADE_BACKUPS).bytes());
			assertEquals(150L, part(parts, PartKey.RECOVERY).bytes());
			assertEquals(135L, part(parts, PartKey.OTHER).bytes());

			long sum = parts.stream().mapToLong(Part::bytes).sum();
			assertEquals(1635L, sum);
			assertEquals(sum, done.result().totalBytes());
		} finally {
			usage.destroy();
		}
	}

	@Test
	void ignoresJunctionsSymlinksAndOutOfMediaTrashKeys() throws Exception {
		Path home = Files.createDirectories(tempRoot.resolve("home-links"));
		Path outside = Files.createDirectories(tempRoot.resolve("outside"));
		writeBytes(home, "media/2026-12/in.png", 120);
		writeBytes(home, "media/thumbnails/2026-12/in.png", 25);
		writeBytes(home, "config/secret.txt", 999);
		writeBytes(outside, "external.bin", 50_000);

		Path linkedDir = home.resolve("media").resolve("linked-outside");
		if (OS.WINDOWS.isCurrentOs()) {
			Process process = new ProcessBuilder("cmd.exe", "/c", "mklink", "/J", linkedDir.toString(), outside.toString())
					.redirectErrorStream(true).start();
			assertTrue(process.waitFor(10, TimeUnit.SECONDS));
			assertEquals(0, process.exitValue(), "Windows mklink /J should create a junction without elevation");
		} else {
			Files.createSymbolicLink(linkedDir, outside);
		}

		// Attempt file symlink as well if environment permits; linkedDir already proves directory link skipping.
		try {
			Files.createSymbolicLink(home.resolve("media").resolve("sym-outside.bin"), outside.resolve("external.bin"));
		} catch (IOException | UnsupportedOperationException ignored) {
		}

		// Malicious / malformed storage keys must never deduct from config, outside files, or thumbnails as originals.
		TrashedStorage malicious = new TrashedStorage(1L, List.of(
				"../config/secret.txt",
				"..\\outside\\external.bin",
				"thumbnails/2026-12/in.png",
				outside.resolve("external.bin").toString(),
				"linked-outside/external.bin"
		));

		DataFolderUsage usage = new DataFolderUsage(home, new MaintenanceGate(false), () -> malicious,
				h -> new DiskReading("D:\\", 5L * 1024 * 1024 * 1024, 10L * 1024 * 1024 * 1024),
				Clock.fixed(Instant.parse("2026-12-03T06:00:00Z"), ZoneOffset.UTC));
		try {
			usage.scan(false);
			Snapshot done = awaitDone(usage);
			assertEquals(State.DONE, done.state());
			assertEquals(120L, part(done.result().parts(), PartKey.ORIGINALS).bytes());
			assertEquals(25L, part(done.result().parts(), PartKey.THUMBNAILS).bytes());
			assertEquals(0L, part(done.result().parts(), PartKey.TRASH).bytes());
			assertEquals(999L, part(done.result().parts(), PartKey.OTHER).bytes());
			assertEquals(1144L, done.result().totalBytes());
		} finally {
			usage.destroy();
			Files.deleteIfExists(linkedDir);
		}
	}

	@Test
	void countsUnreadableFilesSkipsDisappearedOnesAndHandlesRootFailuresKeepingPreviousResult() throws Exception {
		Path home = Files.createDirectories(tempRoot.resolve("home-errors"));
		Path good = writeBytes(home, "media/2026-12/ok.png", 300);

		AtomicInteger mode = new AtomicInteger(0);
		DataFolderUsage.FileTreeWalker walker = (start, visitor) -> {
			if (mode.get() == 1) {
				throw new AccessDeniedException(start.toString());
			}
			BasicFileAttributes attrs = Files.readAttributes(good, BasicFileAttributes.class);
			visitor.preVisitDirectory(start, Files.readAttributes(start, BasicFileAttributes.class));
			visitor.visitFile(good, attrs);
			visitor.visitFileFailed(start.resolve("media/locked.png"), new AccessDeniedException("locked"));
			visitor.visitFileFailed(start.resolve("media/vanished.png"), new NoSuchFileException("vanished"));
			visitor.postVisitDirectory(start.resolve("logs"), new IOException("dir unreadable"));
			visitor.postVisitDirectory(start, null);
		};

		DataFolderUsage usage = new DataFolderUsage(home, new MaintenanceGate(false),
				() -> new TrashedStorage(0L, List.of()),
				h -> new DiskReading("D:\\", 5L * 1024 * 1024 * 1024, 10L * 1024 * 1024 * 1024),
				Clock.fixed(Instant.parse("2026-12-03T06:10:00Z"), ZoneOffset.UTC),
				"", null, walker);
		try {
			usage.scan(false);
			Snapshot first = awaitDone(usage);
			assertEquals(State.DONE, first.state());
			assertEquals(2L, first.result().unreadable(), "locked file + unreadable dir count; NoSuchFileException is skipped");
			assertEquals(300L, first.result().totalBytes());

			mode.set(1);
			usage.scan(true);
			Snapshot failed = awaitSettled(usage);
			assertEquals(State.FAILED, failed.state());
			assertEquals(Failure.ACCESS_DENIED, failed.failure());
			assertNotNull(failed.result(), "previous successful result is preserved");
			assertEquals(300L, failed.result().totalBytes());
		} finally {
			usage.destroy();
		}
	}

	@Test
	void coalescesConcurrentScansDebouncesFor30SecondsAndForcesWhenRequested() throws Exception {
		Path home = Files.createDirectories(tempRoot.resolve("home-debounce"));
		writeBytes(home, "media/2026-12/a.png", 100);

		CountDownLatch walkStarted = new CountDownLatch(1);
		CountDownLatch releaseWalk = new CountDownLatch(1);
		AtomicInteger walkCount = new AtomicInteger();
		AtomicReference<Instant> now = new AtomicReference<>(Instant.parse("2026-12-03T06:00:00Z"));
		Clock mutableClock = new Clock() {
			@Override public ZoneOffset getZone() { return ZoneOffset.UTC; }
			@Override public Clock withZone(java.time.ZoneId zone) { return this; }
			@Override public Instant instant() { return now.get(); }
		};

		DataFolderUsage usage = new DataFolderUsage(home, new MaintenanceGate(false),
				() -> new TrashedStorage(0L, List.of()),
				h -> new DiskReading("D:\\", 10L * 1024 * 1024 * 1024, 20L * 1024 * 1024 * 1024),
				mutableClock, "", path -> {
					if (path.equals(home)) {
						walkCount.incrementAndGet();
						walkStarted.countDown();
						try {
							releaseWalk.await(5, TimeUnit.SECONDS);
						} catch (InterruptedException e) {
							Thread.currentThread().interrupt();
						}
					}
				});
		try {
			Snapshot first = usage.scan(false);
			assertEquals(State.RUNNING, first.state());
			assertTrue(walkStarted.await(5, TimeUnit.SECONDS));

			Snapshot coalesced = usage.scan(true);
			assertEquals(State.RUNNING, coalesced.state());
			releaseWalk.countDown();

			Snapshot done = awaitDone(usage);
			assertEquals(1, walkCount.get(), "concurrent scan calls coalesce into one execution");

			writeBytes(home, "media/2026-12/b.png", 200);
			now.set(now.get().plusSeconds(29));
			Snapshot debounced = usage.scan(false);
			assertEquals(State.DONE, debounced.state());
			assertEquals(100L, debounced.result().totalBytes());
			assertEquals(1, walkCount.get(), "within 30 seconds force=false does not rescan");

			usage.scan(true);
			Snapshot forced = awaitDone(usage);
			assertEquals(300L, forced.result().totalBytes());
			assertEquals(2, walkCount.get(), "force=true bypasses 30 second debounce");

			now.set(now.get().plusSeconds(30));
			usage.scan(false);
			awaitDone(usage);
			assertEquals(3, walkCount.get(), "after 30 seconds force=false rescans");
		} finally {
			releaseWalk.countDown();
			usage.destroy();
		}
	}

	@Test
	void abortsAndDiscardsResultWhenGateClosesMidScanAndDoesNotBlockGateClose() throws Exception {
		Path home = Files.createDirectories(tempRoot.resolve("home-abort"));
		writeBytes(home, "media/2026-12/a.png", 100);
		writeBytes(home, "media/2026-12/b.png", 200);

		MaintenanceGate gate = new MaintenanceGate(false);
		CountDownLatch inWalk = new CountDownLatch(1);
		CountDownLatch releaseWalk = new CountDownLatch(1);
		DataFolderUsage usage = new DataFolderUsage(home, gate, () -> new TrashedStorage(0L, List.of()),
				h -> new DiskReading("D:\\", 10L * 1024 * 1024 * 1024, 20L * 1024 * 1024 * 1024),
				Clock.fixed(Instant.parse("2026-12-03T06:00:00Z"), ZoneOffset.UTC),
				"", path -> {
					if (Files.isRegularFile(path)) {
						inWalk.countDown();
						try {
							releaseWalk.await(5, TimeUnit.SECONDS);
						} catch (InterruptedException e) {
							Thread.currentThread().interrupt();
						}
					}
				});
		try {
			assertEquals(State.RUNNING, usage.scan(false).state());
			assertTrue(inWalk.await(5, TimeUnit.SECONDS));

			long startNanos = System.nanoTime();
			boolean closed = gate.close(Duration.ofSeconds(2), () -> false);
			long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNanos);
			assertTrue(closed, "MaintenanceGate.close() must return true without waiting for background scan");
			assertTrue(elapsedMs < 500, "gate.close() must not be blocked by scan: " + elapsedMs + "ms");

			// Release the walk while the gate is closed; the scan must abort and discard its partial result.
			releaseWalk.countDown();
			Snapshot settled = awaitSettled(usage);
			assertEquals(State.IDLE, settled.state());
			assertNull(settled.result(), "result from a scan interrupted by gate closure must be discarded");

			gate.open();
		} finally {
			releaseWalk.countDown();
			usage.destroy();
		}
	}

	@Test
	void computesDiskLowBoundariesAgainstOneGigabyteAndLibraryPartsOnly() throws Exception {
		Path home = Files.createDirectories(tempRoot.resolve("home-disk"));
		long gib = 1024L * 1024L * 1024L;
		writeBytes(home, "media/2026-12/orig.bin", 1024);
		writeBytes(home, "data/archive.mv.db", 1024);
		// Huge backups/recovery must NOT raise the libraryBytes threshold used for disk.low
		writeBytes(home, "backups/big.zip", 5 * 1024 * 1024);

		AtomicReference<DiskReading> reading = new AtomicReference<>(new DiskReading("E:\\", gib, 100 * gib));
		DataFolderUsage usage = new DataFolderUsage(home, new MaintenanceGate(false),
				() -> new TrashedStorage(0L, List.of()),
				h -> reading.get(),
				Clock.fixed(Instant.parse("2026-12-03T06:00:00Z"), ZoneOffset.UTC));
		try {
			usage.scan(false);
			Snapshot atOneGib = awaitDone(usage);
			assertFalse(atOneGib.disk().low(), "1 GiB free with ~2 KB library is not low");

			reading.set(new DiskReading("E:\\", gib - 1, 100 * gib));
			assertTrue(usage.snapshot().disk().low(), "below 1 GiB is always low");

			reading.set(null);
			assertNull(usage.snapshot().disk(), "unreadable disk returns null");
		} finally {
			usage.destroy();
		}

		// Library larger than 1 GiB (simulated via custom walker sizes): threshold equals libraryBytes (orig+thumb+trash+db)
		Path largeHome = Files.createDirectories(tempRoot.resolve("home-disk-large"));
		Path dummy = writeBytes(largeHome, "media/2026-12/o.bin", 1);
		long twoGib = 2L * gib;
		DataFolderUsage.FileTreeWalker largeWalker = (start, visitor) -> {
			BasicFileAttributes baseAttrs = Files.readAttributes(dummy, BasicFileAttributes.class);
			BasicFileAttributes fakeLarge = new BasicFileAttributes() {
				@Override public java.nio.file.attribute.FileTime lastModifiedTime() { return baseAttrs.lastModifiedTime(); }
				@Override public java.nio.file.attribute.FileTime lastAccessTime() { return baseAttrs.lastAccessTime(); }
				@Override public java.nio.file.attribute.FileTime creationTime() { return baseAttrs.creationTime(); }
				@Override public boolean isRegularFile() { return true; }
				@Override public boolean isDirectory() { return false; }
				@Override public boolean isSymbolicLink() { return false; }
				@Override public boolean isOther() { return false; }
				@Override public long size() { return twoGib; }
				@Override public Object fileKey() { return baseAttrs.fileKey(); }
			};
			visitor.preVisitDirectory(start, Files.readAttributes(start, BasicFileAttributes.class));
			visitor.visitFile(start.resolve("media/2026-12/big.png"), fakeLarge);
			visitor.visitFile(start.resolve("backups/huge.zip"), fakeLarge);
			visitor.postVisitDirectory(start, null);
		};
		AtomicReference<DiskReading> largeDisk = new AtomicReference<>(new DiskReading("E:\\", twoGib, 20 * gib));
		DataFolderUsage largeUsage = new DataFolderUsage(largeHome, new MaintenanceGate(false),
				() -> new TrashedStorage(0L, List.of()), h -> largeDisk.get(),
				Clock.fixed(Instant.parse("2026-12-03T06:00:00Z"), ZoneOffset.UTC),
				"", null, largeWalker);
		try {
			largeUsage.scan(false);
			Snapshot equalLib = awaitDone(largeUsage);
			assertFalse(equalLib.disk().low(), "usable == libraryBytes (backups excluded) is not low");

			largeDisk.set(new DiskReading("E:\\", twoGib - 1, 20 * gib));
			assertTrue(largeUsage.snapshot().disk().low(), "usable < libraryBytes is low");
		} finally {
			largeUsage.destroy();
		}
	}

	@Test
	void missingHomeRootFailsWithNotFound() throws Exception {
		Path missing = tempRoot.resolve("does-not-exist");
		DataFolderUsage usage = new DataFolderUsage(missing, new MaintenanceGate(false),
				() -> new TrashedStorage(0L, List.of()), DataFolderUsage::probeDisk, Clock.systemUTC());
		try {
			usage.scan(false);
			Snapshot failed = awaitSettled(usage);
			assertEquals(State.FAILED, failed.state());
			assertEquals(Failure.NOT_FOUND, failed.failure());
			assertNull(failed.disk());
			assertNull(failed.result());
		} finally {
			usage.destroy();
		}
	}

	private static Path writeBytes(Path root, String relative, int size) throws IOException {
		Path file = root.resolve(relative);
		Files.createDirectories(file.getParent());
		Files.write(file, new byte[size]);
		return file;
	}

	private static Part part(List<Part> parts, PartKey key) {
		return parts.stream().filter(p -> p.key() == key).findFirst().orElseThrow();
	}

	private static Snapshot awaitDone(DataFolderUsage usage) throws InterruptedException {
		Snapshot snap = awaitSettled(usage);
		assertEquals(State.DONE, snap.state(), "expected DONE, got " + snap);
		return snap;
	}

	private static Snapshot awaitSettled(DataFolderUsage usage) throws InterruptedException {
		long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
		while (System.nanoTime() < deadline) {
			Snapshot snap = usage.snapshot();
			if (snap.state() != State.RUNNING) {
				return snap;
			}
			Thread.sleep(15);
		}
		throw new AssertionError("Scan did not finish in time");
	}
}
