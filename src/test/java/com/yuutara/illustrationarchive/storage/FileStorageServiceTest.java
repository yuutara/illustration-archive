package com.yuutara.illustrationarchive.storage;

import com.yuutara.illustrationarchive.support.WindowsPathFixtures;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.core.io.Resource;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.SequenceInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HexFormat;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class FileStorageServiceTest {

	private static final byte[] JPEG_BYTES = {(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 0x00};
	private static final byte[] JPEG_WITH_BODY_BYTES = {
			(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 0x00,
			0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08
	};
	private static final byte[] PNG_BYTES = {(byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};
	private static final byte[] GIF_BYTES = {'G', 'I', 'F', '8', '9', 'a'};

	@TempDir
	Path temporaryStorageRoot;

	private FileStorageService fileStorageService;

	@BeforeEach
	void setUp() {
		fileStorageService = new FileStorageService(temporaryStorageRoot.toString());
	}

	@Test
	void storesValidJpegAndPreservesOriginalFilename() throws IOException {
		StoredFile storedFile = store("spring.PNG.JPG", JPEG_BYTES);

		assertEquals("spring.PNG.JPG", storedFile.originalFilename());
		assertEquals("image/jpeg", storedFile.mimeType());
		assertEquals(JPEG_BYTES.length, storedFile.fileSize());
		assertTrue(storedFile.storageKey().matches("\\d{4}-\\d{2}/[0-9a-f]{32}\\.jpg"));
		assertTrue(Files.exists(temporaryStorageRoot.resolve(storedFile.storageKey())));
	}

	@Test
	void storesValidPng() {
		StoredFile storedFile = store("drawing.PNG", PNG_BYTES);

		assertEquals("image/png", storedFile.mimeType());
		assertTrue(storedFile.storageKey().endsWith(".png"));
	}

	@Test
	void storesValidGif() throws Exception {
		StoredFile storedFile = store("animation.gif", GIF_BYTES);
		MessageDigest digest = MessageDigest.getInstance("SHA-256");
		String expectedSha256 = HexFormat.of().formatHex(digest.digest(GIF_BYTES));

		assertEquals("image/gif", storedFile.mimeType());
		assertEquals(GIF_BYTES.length, storedFile.fileSize());
		assertTrue(storedFile.storageKey().endsWith(".gif"));
		assertTrue(Files.isRegularFile(temporaryStorageRoot.resolve(storedFile.storageKey())));
		assertArrayEquals(GIF_BYTES, Files.readAllBytes(temporaryStorageRoot.resolve(storedFile.storageKey())));
		assertEquals(expectedSha256, storedFile.sha256());
	}

	@Test
	void calculatesSha256ForCompleteFileIncludingMagicNumber() {
		StoredFile storedFile = store("hash.jpg", JPEG_WITH_BODY_BYTES);

		assertEquals(
				"b3eea2ea6200fe4a401f2541343a9143b35bf6b10e908182a5b3ce86a8192d2d",
				storedFile.sha256()
		);
	}

	@Test
	void streamStoragePreservesFilenameContentAndSha256() throws IOException {
		StoredFile storedFile = fileStorageService.store("stream.PNG", new ByteArrayInputStream(PNG_BYTES));

		assertEquals("stream.PNG", storedFile.originalFilename());
		assertEquals("image/png", storedFile.mimeType());
		assertEquals(PNG_BYTES.length, storedFile.fileSize());
		assertTrue(storedFile.storageKey().endsWith(".png"));
		assertArrayEquals(PNG_BYTES, Files.readAllBytes(temporaryStorageRoot.resolve(storedFile.storageKey())));
		assertEquals("4c4b6a3be1314ab86138bef4314dde022e600960d8689a2c8f8631802d20dab6", storedFile.sha256());
	}

	@Test
	void streamStorageKeepsExtensionAndMagicNumberValidation() {
		assertThrows(FileStorageValidationException.class,
				() -> fileStorageService.store("image.webp", new ByteArrayInputStream(JPEG_BYTES)));
		assertThrows(FileStorageValidationException.class,
				() -> fileStorageService.store("image.png", new ByteArrayInputStream(JPEG_BYTES)));
		assertThrows(FileStorageValidationException.class,
				() -> fileStorageService.store("image.jpg", new ByteArrayInputStream(new byte[] {1, 2, 3, 4})));
	}

	@Test
	void streamStorageRejectsMoreThan50MbOfBytesActuallyReadAndRemovesTemporaryFile() throws IOException {
		InputStream oversizedStream = new SequenceInputStream(
				new ByteArrayInputStream(JPEG_BYTES),
				new InputStream() {
					private long remaining = 50L * 1024 * 1024 + 1 - JPEG_BYTES.length;

					@Override
					public int read() {
						if (remaining-- <= 0) {
							return -1;
						}
						return 0;
					}

					@Override
					public int read(byte[] buffer, int offset, int length) {
						if (remaining == 0) {
							return -1;
						}
						int count = (int) Math.min(remaining, length);
						Arrays.fill(buffer, offset, offset + count, (byte) 0);
						remaining -= count;
						return count;
					}
				}
		);

		assertThrows(FileStorageValidationException.class,
				() -> fileStorageService.store("large.jpg", oversizedStream));
		try (var files = Files.walk(temporaryStorageRoot)) {
			assertEquals(0, files.filter(Files::isRegularFile).count());
		}
	}

	@Test
	void calculatesSameSha256ForSameContentWithDifferentFilenames() {
		StoredFile first = store("first.jpg", JPEG_WITH_BODY_BYTES);
		StoredFile second = store("second.jpg", JPEG_WITH_BODY_BYTES);

		assertEquals(first.sha256(), second.sha256());
	}

	@Test
	void calculatesDifferentSha256ForDifferentContent() {
		StoredFile first = store("first.jpg", JPEG_WITH_BODY_BYTES);
		StoredFile second = store("second.jpg", new byte[] {
				(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 0x00,
				0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x09
		});

		assertNotEquals(first.sha256(), second.sha256());
	}

	@Test
	void calculatesSha256ForExistingFileWithoutChangingIt() throws IOException {
		Path storedPath = temporaryStorageRoot.resolve("2026-09/historical.jpg");
		Files.createDirectories(storedPath.getParent());
		Files.write(storedPath, JPEG_WITH_BODY_BYTES);

		String sha256 = fileStorageService.calculateSha256("2026-09/historical.jpg");

		assertEquals(
				"b3eea2ea6200fe4a401f2541343a9143b35bf6b10e908182a5b3ce86a8192d2d",
				sha256
		);
		assertArrayEquals(JPEG_WITH_BODY_BYTES, Files.readAllBytes(storedPath));
	}

	@Test
	void calculatesSha256ForLargeExistingFileUsingExpectedDigest() throws Exception {
		byte[] content = new byte[1024 * 1024 + 123];
		Arrays.fill(content, (byte) 0x5A);
		Path storedPath = temporaryStorageRoot.resolve("2026-09/large.jpg");
		Files.createDirectories(storedPath.getParent());
		Files.write(storedPath, content);

		MessageDigest digest = MessageDigest.getInstance("SHA-256");
		String expectedSha256 = HexFormat.of().formatHex(digest.digest(content));

		assertEquals(expectedSha256, fileStorageService.calculateSha256("2026-09/large.jpg"));
	}

	@Test
	void rejectsUnsupportedExtension() {
		assertThrows(FileStorageValidationException.class,
				() -> store("not-supported.webp", JPEG_BYTES));
	}

	@Test
	void rejectsExtensionThatDoesNotMatchContent() {
		assertThrows(FileStorageValidationException.class,
				() -> store("actually-jpeg.png", JPEG_BYTES));
	}

	@Test
	void deletesStoredFile() {
		StoredFile storedFile = store("delete-me.jpeg", JPEG_BYTES);
		Path storedPath = temporaryStorageRoot.resolve(storedFile.storageKey());

		fileStorageService.delete(storedFile.storageKey());

		assertFalse(Files.exists(storedPath));
		// Deleting an already-missing file in a real or absent directory remains an idempotent no-op
		fileStorageService.delete(storedFile.storageKey());
		fileStorageService.delete("2026-01/never-existed.png");
	}

	@Test
	@EnabledOnOs(OS.WINDOWS)
	void originalsThumbnailsAndUploadCleanupWorkThroughShortNames() throws Exception {
		Path parent = Files.createDirectory(temporaryStorageRoot.resolve("Long parent directory name"));
		checkMediaThroughAlias(WindowsPathFixtures.shortPath(parent));
	}

	@Test
	@EnabledOnOs(OS.WINDOWS)
	void originalsThumbnailsAndUploadCleanupWorkThroughAParentJunction() throws Exception {
		Path parent = Files.createDirectory(temporaryStorageRoot.resolve("parent"));
		Path link = temporaryStorageRoot.resolve("alias");
		WindowsPathFixtures.junction(link, parent);
		try {
			checkMediaThroughAlias(link);
		} finally {
			Files.delete(link);
		}
	}

	private void checkMediaThroughAlias(Path alias) throws IOException {
		var image = new java.awt.image.BufferedImage(2, 2, java.awt.image.BufferedImage.TYPE_INT_RGB);
		var content = new ByteArrayOutputStream();
		assertTrue(javax.imageio.ImageIO.write(image, "png", content));
		for (boolean desktop : new boolean[]{false, true}) {
			Path root = alias.resolve(desktop ? "desktop-media" : "server-media");
			var storage = new FileStorageService(root.toString(), desktop ? alias.toString() : null);
			var thumbnails = new ThumbnailService(storage);
			var saved = storage.store("tiny.png", new ByteArrayInputStream(content.toByteArray()));
			assertArrayEquals(content.toByteArray(), storage.load(saved.storageKey()).getContentAsByteArray());
			thumbnails.generateThumbnail(saved.storageKey());
			assertArrayEquals(content.toByteArray(), thumbnails.loadThumbnail(saved.storageKey()).getContentAsByteArray());
			thumbnails.deleteThumbnail(saved.storageKey());
			storage.delete(saved.storageKey());
			assertThrows(FileStorageValidationException.class,
					() -> storage.store("invalid.mp4", new ByteArrayInputStream(PNG_BYTES)));
			try (var paths = Files.walk(root)) {
				assertTrue(paths.noneMatch(Files::isRegularFile), "failed upload must remove its canonical temporary file");
			}
		}
	}

	@Test
	@EnabledOnOs(OS.WINDOWS)
	void serverRejectsReassignmentOfAnExistingMediaRootsShortName() throws Exception {
		Path original = Files.createDirectory(temporaryStorageRoot.resolve("Long media root directory"));
		Path alias = WindowsPathFixtures.shortPath(original);
		org.junit.jupiter.api.Assumptions.assumeFalse(alias.getFileName().equals(original.getFileName()),
				"the root itself needs a DOS alias");
		var server = new FileStorageService(alias.toString());
		var saved = server.store("tiny.png", new ByteArrayInputStream(PNG_BYTES));
		Files.move(original, original.resolveSibling("retained"));
		assertThrows(FileStorageValidationException.class, () -> server.store("new.png", new ByteArrayInputStream(PNG_BYTES)));
		assertTrue(Files.notExists(alias), "a vanished DOS alias must not be created as a literal directory");
		Files.createDirectory(alias);
		Path sentinel = Files.write(alias.resolve("keep.png"), PNG_BYTES);

		assertThrows(FileStorageValidationException.class, () -> server.delete("keep.png"));
		assertThrows(FileStorageValidationException.class, () -> server.store("new.png", new ByteArrayInputStream(PNG_BYTES)));
		assertArrayEquals(PNG_BYTES, Files.readAllBytes(sentinel));
		assertTrue(Files.isRegularFile(original.resolveSibling("retained").resolve(saved.storageKey())));
	}

	@Test
	void deletingAbsentMediaRemainsIdempotentIfThePinnedHomeDisappeared() throws IOException {
		Path home = Files.createDirectory(temporaryStorageRoot.resolve("home"));
		var storage = new FileStorageService(home.resolve("media").toString(), home.toString());
		Files.delete(home);
		storage.delete("old.png");
		assertTrue(Files.notExists(home));
	}

	@Test
	@EnabledOnOs(OS.WINDOWS)
	void retargetingAnAcceptedAncestorAfterConstructionIsRejected() throws Exception {
		Path original = Files.createDirectory(temporaryStorageRoot.resolve("original"));
		Path other = Files.createDirectory(temporaryStorageRoot.resolve("other"));
		Path alias = temporaryStorageRoot.resolve("alias");
		WindowsPathFixtures.junction(alias, original);
		try {
			var root = alias.resolve("media");
			var desktop = new FileStorageService(root.toString(), alias.toString());
			var server = new FileStorageService(root.toString());
			Files.delete(alias);
			WindowsPathFixtures.junction(alias, other);
			Path sentinel = Files.write(Files.createDirectory(other.resolve("media")).resolve("keep.png"), PNG_BYTES);
			for (var storage : java.util.List.of(desktop, server)) {
				assertThrows(FileStorageValidationException.class, () -> storage.delete("keep.png"));
				assertThrows(FileStorageValidationException.class, () -> storage.load("keep.png"));
				assertThrows(FileStorageValidationException.class,
						() -> storage.store("new.png", new ByteArrayInputStream(PNG_BYTES)));
			}
			assertArrayEquals(PNG_BYTES, Files.readAllBytes(sentinel));
		} finally {
			Files.deleteIfExists(alias);
		}
	}

	@Test
	void invalidTemporaryEntryCannotReplaceThePublicationFailure() throws IOException {
		var failure = new IOException("fixture publication failure");
		var storage = new FileStorageService(temporaryStorageRoot.toString()) {
			private int calls;
			@Override Path destination(String key) throws IOException {
				Path destination = super.destination(key);
				if (++calls == 2) {
					try (var entries = Files.newDirectoryStream(destination.getParent(), ".upload-*.tmp")) {
						Path temporary = entries.iterator().next();
						Files.delete(temporary);
						Files.createDirectory(temporary);
					}
					throw failure;
				}
				return destination;
			}
		};
		var thrown = assertThrows(FileStorageException.class,
				() -> storage.store("new.png", new ByteArrayInputStream(PNG_BYTES)));
		assertSame(failure, thrown.getCause());
		try (var paths = Files.walk(temporaryStorageRoot)) {
			assertTrue(paths.anyMatch(p -> p.getFileName().toString().endsWith(".tmp") && Files.isDirectory(p)));
		}
	}

	@Test
	@EnabledOnOs(OS.WINDOWS)
	void deleteRejectsWindowsJunctionEscapeForOriginalsAndThumbnails(@TempDir Path outsideRoot) throws Exception {
		Path outsideOriginal = Files.write(outsideRoot.resolve("secret.png"), PNG_BYTES);
		Path monthJunction = temporaryStorageRoot.resolve("2026-10");
		Path thumbOutside = Files.createDirectories(outsideRoot.resolve("thumbs-outside"));
		Path outsideThumb = Files.write(thumbOutside.resolve("secret.png"), PNG_BYTES);
		Path thumbsDir = Files.createDirectories(temporaryStorageRoot.resolve("thumbnails"));
		Path thumbMonthJunction = thumbsDir.resolve("2026-10");
		WindowsPathFixtures.junction(monthJunction, outsideRoot);
		try {
			WindowsPathFixtures.junction(thumbMonthJunction, thumbOutside);
			assertThrows(FileStorageValidationException.class,
					() -> fileStorageService.delete("2026-10/secret.png"));
			assertTrue(Files.exists(outsideOriginal), "outside original must remain untouched");
			ThumbnailService thumbnailService = new ThumbnailService(fileStorageService);
			assertThrows(FileStorageValidationException.class,
					() -> thumbnailService.deleteThumbnail("2026-10/secret.png"));
			assertTrue(Files.exists(outsideThumb), "outside thumbnail must remain untouched");
		} finally {
			Files.deleteIfExists(thumbMonthJunction);
			Files.delete(monthJunction);
		}
	}

	@Test
	@EnabledOnOs(OS.WINDOWS)
	void desktopHomeAnchorRejectsMediaRootJunctionWhilePreservingServerModeExternalRoot(@TempDir Path tempWorkspace) throws Exception {
		Path home = Files.createDirectories(tempWorkspace.resolve("home"));
		Path mediaDir = home.resolve("media");
		FileStorageService anchored = new FileStorageService(mediaDir.toString(), home.toString());
		// Missing media dir under valid home stays idempotent
		anchored.delete("2026-10/absent.png");

		Path outsideMedia = Files.createDirectories(tempWorkspace.resolve("outside-media"));
		Path outsideOrig = Files.write(Files.createDirectories(outsideMedia.resolve("2026-10")).resolve("pic.png"), PNG_BYTES);
		Path outsideThumb = Files.write(Files.createDirectories(outsideMedia.resolve("thumbnails").resolve("2026-10")).resolve("pic.png"), PNG_BYTES);

		Process mkRootJunction = new ProcessBuilder("cmd", "/c", "mklink", "/J", mediaDir.toString(), outsideMedia.toString())
				.redirectErrorStream(true).start();
		assertEquals(0, mkRootJunction.waitFor(), new String(mkRootJunction.getInputStream().readAllBytes()));

		ThumbnailService anchoredThumbs = new ThumbnailService(anchored);
		assertThrows(FileStorageValidationException.class, () -> anchored.load("2026-10/pic.png"));
		assertThrows(FileStorageValidationException.class, () -> anchored.store("new.png", new java.io.ByteArrayInputStream(PNG_BYTES)));
		assertThrows(FileStorageValidationException.class, () -> anchoredThumbs.generateThumbnail("2026-10/pic.png"));
		assertThrows(FileStorageValidationException.class, () -> anchoredThumbs.loadThumbnail("2026-10/pic.png"));
		assertThrows(FileStorageValidationException.class, () -> anchored.delete("2026-10/pic.png"));
		assertThrows(FileStorageValidationException.class, () -> anchoredThumbs.deleteThumbnail("2026-10/pic.png"));
		assertTrue(Files.exists(outsideOrig), "outside original behind replaced media junction must remain intact");
		assertTrue(Files.exists(outsideThumb), "outside thumbnail behind replaced media junction must remain intact");

		// Server mode explicitly configured to another path / drive continues to delete inside its configured root
		FileStorageService serverMode = new FileStorageService(outsideMedia.toString());
		serverMode.delete("2026-10/pic.png");
		new ThumbnailService(serverMode).deleteThumbnail("2026-10/pic.png");
		assertFalse(Files.exists(outsideOrig));
		assertFalse(Files.exists(outsideThumb));

		// Repair desktop media dir back to a real directory under home and verify normal deletion resumes
		Files.delete(mediaDir);
		Path realOrig = Files.write(Files.createDirectories(mediaDir.resolve("2026-10")).resolve("pic.png"), PNG_BYTES);
		anchored.delete("2026-10/pic.png");
		assertFalse(Files.exists(realOrig));
	}

	@Test
	void rejectsStorageKeyThatEscapesStorageRoot() {
		assertThrows(FileStorageValidationException.class,
				() -> fileStorageService.delete("../outside-storage-root.jpg"));
	}

	@Test
	void loadsStoredFileAsResource() throws IOException {
		Path storedPath = temporaryStorageRoot.resolve("2026-09/image.jpg");
		Files.createDirectories(storedPath.getParent());
		Files.write(storedPath, JPEG_BYTES);

		Resource resource = fileStorageService.load("2026-09/image.jpg");

		assertTrue(resource.exists());
		assertEquals(storedPath.toRealPath(), resource.getFile().toPath().toRealPath());
	}

	@Test
	void rejectsNullOrBlankStorageKeyWhenLoading() {
		assertThrows(FileStorageValidationException.class, () -> fileStorageService.load(null));
		assertThrows(FileStorageValidationException.class, () -> fileStorageService.load("  "));
	}

	@Test
	void rejectsAbsoluteStorageKeyWhenLoading() {
		String absolutePath = temporaryStorageRoot.resolve("outside.jpg").toAbsolutePath().toString();

		assertThrows(FileStorageValidationException.class, () -> fileStorageService.load(absolutePath));
	}

	@Test
	void rejectsStorageKeyThatEscapesStorageRootWhenLoading() {
		assertThrows(FileStorageValidationException.class,
				() -> fileStorageService.load("../outside-storage-root.jpg"));
	}

	@Test
	void rejectsStorageKeyThatEscapesStorageRootWhenCalculatingSha256() {
		assertThrows(FileStorageValidationException.class,
				() -> fileStorageService.calculateSha256("../outside-storage-root.jpg"));
	}

	@Test
	void failsWhenLoadingMissingFile() {
		assertThrows(FileStorageException.class, () -> fileStorageService.load("2026-09/missing.jpg"));
	}

	@Test
	void failsWhenCalculatingSha256ForMissingFile() {
		assertThrows(FileStorageException.class,
				() -> fileStorageService.calculateSha256("2026-09/missing.jpg"));
	}

	private StoredFile store(String filename, byte[] content) {
		return fileStorageService.store(filename, new ByteArrayInputStream(content));
	}
}
