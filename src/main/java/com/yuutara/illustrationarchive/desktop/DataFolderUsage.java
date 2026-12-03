package com.yuutara.illustrationarchive.desktop;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.yuutara.illustrationarchive.repository.TrashRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.file.AccessDeniedException;
import java.nio.file.FileStore;
import java.nio.file.FileVisitOption;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.EnumSet;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Read-only background analyzer for the desktop data folder. Never follows symlinks or junctions,
 * never reads outside {@code home}, does not occupy {@link MaintenanceGate} during the filesystem walk,
 * and aborts cleanly if maintenance closes the gate or the application shuts down.
 */
@Component
@Profile(DesktopServer.PROFILE)
public class DataFolderUsage implements DisposableBean {

	static final String TEST_MODE_PROPERTY = "illustration-archive.desktop.storage-usage.test-mode";
	static final Duration DEBOUNCE_WINDOW = Duration.ofSeconds(30);
	static final long LOW_DISK_MIN_BYTES = 1024L * 1024L * 1024L;
	private static final Logger log = LoggerFactory.getLogger(DataFolderUsage.class);

	public enum State {
		IDLE, RUNNING, DONE, FAILED
	}

	public enum Failure {
		ACCESS_DENIED, NOT_FOUND, IO
	}

	public enum PartKey {
		ORIGINALS, THUMBNAILS, DATABASE, TRASH, UPGRADE_BACKUPS, RECOVERY, OTHER
	}

	public record Disk(String root, long usableBytes, long totalBytes, boolean low) {
	}

	public record Part(PartKey key, long bytes, @JsonInclude(JsonInclude.Include.NON_NULL) Long works) {
	}

	public record Result(String finishedAt, long totalBytes, long unreadable, List<Part> parts) {
	}

	public record Snapshot(State state, long scannedFiles, Failure failure, Disk disk, Result result) {
	}

	record DiskReading(String root, long usableBytes, long totalBytes) {
	}

	@FunctionalInterface
	interface DiskProbe {
		DiskReading read(Path home);
	}

	@FunctionalInterface
	interface TrashSource {
		TrashRepository.TrashedStorage read();
	}

	@FunctionalInterface
	interface WalkHook {
		void onEntry(Path path);
	}

	@FunctionalInterface
	interface FileTreeWalker {
		void walk(Path start, java.nio.file.FileVisitor<? super Path> visitor) throws IOException;
	}

	private final Path home;
	private final MaintenanceGate gate;
	private final TrashSource trashSource;
	private final DiskProbe diskProbe;
	private final Clock clock;
	private final String testMode;
	private final WalkHook walkHook;
	private final FileTreeWalker treeWalker;
	private final ExecutorService executor;
	private final AtomicBoolean shutdown = new AtomicBoolean(false);
	private final AtomicLong scannedFiles = new AtomicLong(0);
	private final Object lock = new Object();

	private State state = State.IDLE;
	private Failure lastFailure;
	private Result lastResult;
	private Instant lastSuccessAt;
	private boolean running;
	private long currentRunId;

	@Autowired
	public DataFolderUsage(MaintenanceGate gate, TrashRepository trashRepository,
			@Value("${" + DesktopServer.HOME_PROPERTY + "}") String home,
			@Value("${" + TEST_MODE_PROPERTY + ":}") String testMode) {
		this(Path.of(home), gate, trashRepository::findTrashedStorage, DataFolderUsage::probeDisk,
				Clock.systemUTC(), testMode, null, DataFolderUsage::defaultWalk);
	}

	DataFolderUsage(Path home, MaintenanceGate gate, TrashSource trashSource, DiskProbe diskProbe, Clock clock) {
		this(home, gate, trashSource, diskProbe, clock, "", null, DataFolderUsage::defaultWalk);
	}

	DataFolderUsage(Path home, MaintenanceGate gate, TrashSource trashSource, DiskProbe diskProbe,
			Clock clock, String testMode, WalkHook walkHook) {
		this(home, gate, trashSource, diskProbe, clock, testMode, walkHook, DataFolderUsage::defaultWalk);
	}

	DataFolderUsage(Path home, MaintenanceGate gate, TrashSource trashSource, DiskProbe diskProbe,
			Clock clock, String testMode, WalkHook walkHook, FileTreeWalker treeWalker) {
		this.home = home.toAbsolutePath().normalize();
		this.gate = gate;
		this.trashSource = trashSource;
		this.diskProbe = diskProbe;
		this.clock = clock;
		this.testMode = testMode == null ? "" : testMode.trim().toLowerCase(Locale.ROOT);
		this.walkHook = walkHook;
		this.treeWalker = treeWalker;
		this.executor = Executors.newSingleThreadExecutor(runnable -> {
			Thread thread = new Thread(runnable, "desktop-storage-usage");
			thread.setDaemon(true);
			return thread;
		});
	}

	private static void defaultWalk(Path start, java.nio.file.FileVisitor<? super Path> visitor) throws IOException {
		Files.walkFileTree(start, EnumSet.noneOf(FileVisitOption.class), Integer.MAX_VALUE, visitor);
	}

	/** Returns cached scan state and freshly read disk space without walking the filesystem. */
	public Snapshot snapshot() {
		State currentState;
		Failure failure;
		Result result;
		synchronized (lock) {
			currentState = state;
			failure = lastFailure;
			result = lastResult;
		}
		long files = scannedFiles.get();
		Disk disk = readDisk(result);
		return new Snapshot(currentState, files, failure, disk, result);
	}

	/** Starts a background scan unless one is already running, debounced (< 30s), or the gate is closed. */
	public Snapshot scan(boolean force) {
		long runIdToStart = -1L;
		State currentState;
		Failure failure;
		Result result;
		synchronized (lock) {
			if (!shutdown.get() && !gate.isClosed() && !running && shouldScan(force)) {
				runIdToStart = ++currentRunId;
				running = true;
				state = State.RUNNING;
				lastFailure = null;
				scannedFiles.set(0);
			}
			currentState = state;
			failure = lastFailure;
			result = lastResult;
		}
		if (runIdToStart > 0L) {
			long runId = runIdToStart;
			try {
				executor.submit(() -> executeScan(runId));
			} catch (RuntimeException rejected) {
				synchronized (lock) {
					if (runId == currentRunId && running) {
						running = false;
						state = lastResult != null ? State.DONE : State.IDLE;
					}
					currentState = state;
					failure = lastFailure;
					result = lastResult;
				}
			}
		}
		long files = scannedFiles.get();
		Disk disk = readDisk(result);
		return new Snapshot(currentState, files, failure, disk, result);
	}

	@Override
	public void destroy() {
		shutdown.set(true);
		executor.shutdownNow();
	}

	private boolean shouldScan(boolean force) {
		if (force || lastSuccessAt == null) {
			return true;
		}
		Duration since = Duration.between(lastSuccessAt, clock.instant());
		return since.isNegative() || since.compareTo(DEBOUNCE_WINDOW) >= 0;
	}

	private Disk readDisk(Result result) {
		if ("low-disk".equals(testMode)) {
			Path root = home.getRoot();
			String rootLabel = root == null ? "" : root.toString();
			return new Disk(rootLabel, 512L * 1024L * 1024L, 931L * 1024L * 1024L * 1024L, true);
		}
		DiskReading reading = diskProbe.read(home);
		if (reading == null || reading.totalBytes() <= 0L || reading.usableBytes() < 0L) {
			return null;
		}
		long libraryBytes = result == null ? 0L : libraryBytes(result);
		boolean low = reading.usableBytes() < LOW_DISK_MIN_BYTES
				|| (result != null && reading.usableBytes() < libraryBytes);
		return new Disk(reading.root(), reading.usableBytes(), reading.totalBytes(), low);
	}

	private static long libraryBytes(Result result) {
		long sum = 0L;
		for (Part part : result.parts()) {
			switch (part.key()) {
				case ORIGINALS, THUMBNAILS, TRASH, DATABASE -> sum += part.bytes();
				case UPGRADE_BACKUPS, RECOVERY, OTHER -> {
				}
			}
		}
		return sum;
	}

	static DiskReading probeDisk(Path home) {
		try {
			FileStore store = Files.getFileStore(home);
			long usable = store.getUsableSpace();
			long total = store.getTotalSpace();
			Path root = home.getRoot();
			return new DiskReading(root == null ? "" : root.toString(), usable, total);
		} catch (IOException | SecurityException unavailable) {
			return null;
		}
	}

	private boolean shouldAbort() {
		return shutdown.get() || gate.isClosed() || Thread.currentThread().isInterrupted();
	}

	private void executeScan(long runId) {
		boolean aborted = false;
		try {
			Failure simulatedFailure = simulatedFailure();
			if (simulatedFailure != null) {
				fail(runId, simulatedFailure);
				return;
			}
			if (shouldAbort()) {
				discard(runId);
				return;
			}
			Failure rootCheck = checkHomeRoot();
			if (rootCheck != null) {
				fail(runId, rootCheck);
				return;
			}

			WalkAccumulator acc = new WalkAccumulator();
			try {
				treeWalker.walk(home,
						new SimpleFileVisitor<>() {
							@Override
							public FileVisitResult preVisitDirectory(Path dir, BasicFileAttributes attrs) {
								if (walkHook != null) {
									walkHook.onEntry(dir);
								}
								if (shouldAbort()) {
									acc.aborted = true;
									return FileVisitResult.TERMINATE;
								}
								if (!dir.equals(home) && (attrs.isSymbolicLink() || attrs.isOther())) {
									return FileVisitResult.SKIP_SUBTREE;
								}
								return FileVisitResult.CONTINUE;
							}

							@Override
							public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) {
								if (walkHook != null) {
									walkHook.onEntry(file);
								}
								if (shouldAbort()) {
									acc.aborted = true;
									return FileVisitResult.TERMINATE;
								}
								if (attrs.isSymbolicLink() || attrs.isOther() || !attrs.isRegularFile()) {
									return FileVisitResult.CONTINUE;
								}
								scannedFiles.incrementAndGet();
								acc.addFile(home.relativize(file), Math.max(0L, attrs.size()));
								return FileVisitResult.CONTINUE;
							}

							@Override
							public FileVisitResult visitFileFailed(Path file, IOException exc) {
								if (shouldAbort()) {
									acc.aborted = true;
									return FileVisitResult.TERMINATE;
								}
								if (file.equals(home)) {
									acc.rootFailure = classifyFailure(exc);
									return FileVisitResult.TERMINATE;
								}
								if (!(exc instanceof NoSuchFileException)) {
									acc.unreadable++;
								}
								return FileVisitResult.CONTINUE;
							}

							@Override
							public FileVisitResult postVisitDirectory(Path dir, IOException exc) {
								if (shouldAbort()) {
									acc.aborted = true;
									return FileVisitResult.TERMINATE;
								}
								if (exc != null) {
									if (dir.equals(home)) {
										acc.rootFailure = classifyFailure(exc);
										return FileVisitResult.TERMINATE;
									}
									if (!(exc instanceof NoSuchFileException)) {
										acc.unreadable++;
									}
								}
								return FileVisitResult.CONTINUE;
							}
						});
			} catch (IOException walkError) {
				if (acc.aborted || shouldAbort()) {
					discard(runId);
					return;
				}
				fail(runId, classifyFailure(walkError));
				return;
			}

			if (acc.aborted || shouldAbort()) {
				aborted = true;
				discard(runId);
				return;
			}
			if (acc.rootFailure != null) {
				fail(runId, acc.rootFailure);
				return;
			}

			if (!gate.tryEnterBackground()) {
				aborted = true;
				discard(runId);
				return;
			}
			TrashRepository.TrashedStorage trashed;
			try {
				trashed = trashSource.read();
			} catch (RuntimeException readError) {
				if (shouldAbort()) {
					aborted = true;
					discard(runId);
					return;
				}
				log.warn("Could not read trashed works for storage usage calculation.", readError);
				fail(runId, Failure.IO);
				return;
			} finally {
				gate.leaveBackground();
			}

			if (shouldAbort()) {
				aborted = true;
				discard(runId);
				return;
			}

			TrashBytes trashBytes = measureTrashBytes(trashed.storageKeys());
			if (trashBytes == null || shouldAbort()) {
				aborted = true;
				discard(runId);
				return;
			}

			long trashOriginals = Math.min(acc.originalsBytes, trashBytes.originalsBytes());
			long trashThumbnails = Math.min(acc.thumbnailsBytes, trashBytes.thumbnailsBytes());
			long finalOriginals = acc.originalsBytes - trashOriginals;
			long finalThumbnails = acc.thumbnailsBytes - trashThumbnails;
			long finalTrash = trashOriginals + trashThumbnails;
			long totalBytes = finalOriginals + finalThumbnails + acc.databaseBytes + finalTrash
					+ acc.upgradeBackupsBytes + acc.recoveryBytes + acc.otherBytes;
			long unreadable = "unreadable".equals(testMode) ? Math.max(acc.unreadable, 3L) : acc.unreadable;

			List<Part> parts = List.of(
					new Part(PartKey.ORIGINALS, finalOriginals, null),
					new Part(PartKey.THUMBNAILS, finalThumbnails, null),
					new Part(PartKey.DATABASE, acc.databaseBytes, null),
					new Part(PartKey.TRASH, finalTrash, trashed.works()),
					new Part(PartKey.UPGRADE_BACKUPS, acc.upgradeBackupsBytes, null),
					new Part(PartKey.RECOVERY, acc.recoveryBytes, null),
					new Part(PartKey.OTHER, acc.otherBytes, null)
			);
			Instant finishedAt = clock.instant();
			Result result = new Result(finishedAt.truncatedTo(ChronoUnit.SECONDS).toString(), totalBytes, unreadable, parts);
			commitSuccess(runId, result, finishedAt, aborted);
		} catch (RuntimeException unexpected) {
			if (aborted || shouldAbort()) {
				discard(runId);
				return;
			}
			log.warn("Storage usage scan failed unexpectedly.", unexpected);
			fail(runId, Failure.IO);
		}
	}

	private Failure simulatedFailure() {
		return switch (testMode) {
			case "fail", "fail-access-denied" -> Failure.ACCESS_DENIED;
			case "fail-not-found" -> Failure.NOT_FOUND;
			case "fail-io" -> Failure.IO;
			default -> null;
		};
	}

	private Failure checkHomeRoot() {
		try {
			BasicFileAttributes attrs = Files.readAttributes(home, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
			if (!attrs.isDirectory() || attrs.isSymbolicLink() || attrs.isOther()) {
				return Failure.IO;
			}
			return null;
		} catch (NoSuchFileException missing) {
			return Failure.NOT_FOUND;
		} catch (AccessDeniedException denied) {
			return Failure.ACCESS_DENIED;
		} catch (IOException | SecurityException io) {
			return Failure.IO;
		}
	}

	private static Failure classifyFailure(Throwable failure) {
		if (failure instanceof NoSuchFileException) {
			return Failure.NOT_FOUND;
		}
		if (failure instanceof AccessDeniedException || failure instanceof SecurityException) {
			return Failure.ACCESS_DENIED;
		}
		return Failure.IO;
	}

	private TrashBytes measureTrashBytes(List<String> storageKeys) {
		if (storageKeys.isEmpty()) {
			return new TrashBytes(0L, 0L);
		}
		Path mediaRoot = home.resolve("media").normalize();
		if (!isPlainDirectory(mediaRoot)) {
			return new TrashBytes(0L, 0L);
		}
		Path thumbRoot = mediaRoot.resolve("thumbnails").normalize();
		long originals = 0L;
		long thumbnails = 0L;
		for (String key : new java.util.LinkedHashSet<>(storageKeys)) {
			if (shouldAbort()) {
				return null;
			}
			Path keyPath;
			try {
				keyPath = Path.of(key);
			} catch (InvalidPathException invalid) {
				continue;
			}
			if (keyPath.isAbsolute() || keyPath.getRoot() != null) {
				continue;
			}
			Path normalizedKey = keyPath.normalize();
			if (normalizedKey.toString().isEmpty() || normalizedKey.startsWith("..")) {
				continue;
			}

			Path origNorm = mediaRoot.resolve(normalizedKey).normalize();
			if (origNorm.startsWith(mediaRoot) && !origNorm.equals(mediaRoot) && !origNorm.startsWith(thumbRoot)) {
				originals += regularFileSizeNoFollow(mediaRoot, mediaRoot.relativize(origNorm));
			}

			Path thumbNorm = thumbRoot.resolve(normalizedKey).normalize();
			if (thumbNorm.startsWith(thumbRoot) && !thumbNorm.equals(thumbRoot)) {
				thumbnails += regularFileSizeNoFollow(mediaRoot, mediaRoot.relativize(thumbNorm));
			}
		}
		return new TrashBytes(originals, thumbnails);
	}

	private static boolean isPlainDirectory(Path path) {
		try {
			BasicFileAttributes attrs = Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
			return attrs.isDirectory() && !attrs.isSymbolicLink() && !attrs.isOther();
		} catch (IOException | SecurityException unavailable) {
			return false;
		}
	}

	private static long regularFileSizeNoFollow(Path baseDir, Path relativePath) {
		int count = relativePath.getNameCount();
		if (count == 0) {
			return 0L;
		}
		Path current = baseDir;
		for (int i = 0; i < count; i++) {
			current = current.resolve(relativePath.getName(i));
			try {
				BasicFileAttributes attrs = Files.readAttributes(current, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
				if (attrs.isSymbolicLink() || attrs.isOther()) {
					return 0L;
				}
				if (i < count - 1) {
					if (!attrs.isDirectory()) {
						return 0L;
					}
				} else {
					return attrs.isRegularFile() ? Math.max(0L, attrs.size()) : 0L;
				}
			} catch (IOException | SecurityException unavailable) {
				return 0L;
			}
		}
		return 0L;
	}

	private void commitSuccess(long runId, Result result, Instant finishedAt, boolean aborted) {
		synchronized (lock) {
			if (aborted || shouldAbort() || runId != currentRunId) {
				if (runId == currentRunId) {
					resetAbortedLocked();
				}
				return;
			}
			lastResult = result;
			lastSuccessAt = finishedAt;
			state = State.DONE;
			lastFailure = null;
			running = false;
		}
	}

	private void fail(long runId, Failure failure) {
		synchronized (lock) {
			if (shouldAbort() || runId != currentRunId) {
				if (runId == currentRunId) {
					resetAbortedLocked();
				}
				return;
			}
			state = State.FAILED;
			lastFailure = failure;
			running = false;
		}
	}

	private void discard(long runId) {
		synchronized (lock) {
			if (runId == currentRunId) {
				resetAbortedLocked();
			}
		}
	}

	private void resetAbortedLocked() {
		running = false;
		scannedFiles.set(0);
		state = lastResult != null ? State.DONE : State.IDLE;
	}

	private record TrashBytes(long originalsBytes, long thumbnailsBytes) {
	}

	private static final class WalkAccumulator {
		long originalsBytes;
		long thumbnailsBytes;
		long databaseBytes;
		long upgradeBackupsBytes;
		long recoveryBytes;
		long otherBytes;
		long unreadable;
		boolean aborted;
		Failure rootFailure;

		void addFile(Path relative, long size) {
			if (relative.getNameCount() < 2) {
				otherBytes += size;
				return;
			}
			String top = relative.getName(0).toString().toLowerCase(Locale.ROOT);
			switch (top) {
				case "media" -> {
					if (relative.getNameCount() >= 3 && relative.getName(1).toString().equalsIgnoreCase("thumbnails")) {
						thumbnailsBytes += size;
					} else {
						originalsBytes += size;
					}
				}
				case "data" -> databaseBytes += size;
				case "backups" -> upgradeBackupsBytes += size;
				case "recovery" -> recoveryBytes += size;
				default -> otherBytes += size;
			}
		}
	}
}
