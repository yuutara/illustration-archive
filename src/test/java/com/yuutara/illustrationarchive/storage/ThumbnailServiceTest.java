package com.yuutara.illustrationarchive.storage;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import javax.imageio.ImageIO;
import java.awt.Color;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.zip.CRC32;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ThumbnailServiceTest {

	@TempDir
	Path storageRoot;

	private FileStorageService fileStorageService;
	private ThumbnailService thumbnailService;

	@BeforeEach
	void setUp() {
		fileStorageService = new FileStorageService(storageRoot.toString());
		thumbnailService = new ThumbnailService(fileStorageService);
	}

	@Test
	void cleanupDuringEncodingPreventsPublishingAnOrphan() throws Exception {
		String key = "2026-09/race.png";
		writeImage(key, 1200, 800, "png", Color.BLUE);
		var ready = new java.util.concurrent.CountDownLatch(1);
		var storage = new FileStorageService(storageRoot.toString()) {
			@Override Path destination(String path) throws IOException {
				Path destination = super.destination(path);
				ready.countDown();
				return destination;
			}
		};
		try (var executor = java.util.concurrent.Executors.newVirtualThreadPerTaskExecutor()) {
			java.util.concurrent.Future<String> published;
			synchronized (StorageKeyLocks.forKey(key)) {
				published = executor.submit(() -> new ThumbnailService(storage).generateThumbnail(key));
				assertTrue(ready.await(5, java.util.concurrent.TimeUnit.SECONDS), "preparing the thumbnail must not need the publication lock");
				thumbnailService.deleteThumbnail(key);
				fileStorageService.delete(key);
			}
			org.junit.jupiter.api.Assertions.assertNull(published.get(5, java.util.concurrent.TimeUnit.SECONDS));
			try (var paths = Files.walk(storageRoot)) {
				assertTrue(paths.noneMatch(Files::isRegularFile));
			}
		}
	}

	@Test
	void resizesLandscapeJpegWithoutChangingAspectRatio() throws IOException {
		String storageKey = "2026-09/landscape.jpg";
		writeImage(storageKey, 3000, 2000, "jpeg", Color.BLUE);
		byte[] originalBytes = Files.readAllBytes(storageRoot.resolve(storageKey));

		String thumbnailKey = thumbnailService.generateThumbnail(storageKey);

		assertEquals("thumbnails/" + storageKey, thumbnailKey);
		assertImageDimensions(thumbnailKey, 600, 400);
		assertArrayEquals(originalBytes, Files.readAllBytes(storageRoot.resolve(storageKey)));
	}

	@Test
	void resizesPortraitPngWithoutChangingAspectRatio() throws IOException {
		String storageKey = "2026-09/portrait.png";
		writeImage(storageKey, 1200, 1800, "png", Color.GREEN);

		String thumbnailKey = thumbnailService.generateThumbnail(storageKey);

		assertImageDimensions(thumbnailKey, 400, 600);
	}

	@Test
	void resizesSquareImageToMaximumDimensions() throws IOException {
		String storageKey = "2026-09/square.png";
		writeImage(storageKey, 2508, 2508, "png", Color.RED);

		String thumbnailKey = thumbnailService.generateThumbnail(storageKey);

		assertImageDimensions(thumbnailKey, 600, 600);
	}

	@Test
	void preservesPngTransparencyWhenResizing() throws IOException {
		String storageKey = "2026-09/transparent.png";
		BufferedImage source = new BufferedImage(1200, 1200, BufferedImage.TYPE_INT_ARGB);
		for (int y = 300; y < 900; y++) {
			for (int x = 300; x < 900; x++) {
				source.setRGB(x, y, Color.RED.getRGB());
			}
		}
		writeImage(storageKey, source, "png");

		String thumbnailKey = thumbnailService.generateThumbnail(storageKey);
		BufferedImage thumbnail = readImage(thumbnailKey);

		assertTrue(thumbnail.getColorModel().hasAlpha());
		assertEquals(0, thumbnail.getRGB(20, 20) >>> 24);
		assertEquals(255, thumbnail.getRGB(300, 300) >>> 24);
	}

	@Test
	void copiesSmallImageWithoutUpscalingOrReencodingAndKeepsOriginalUnchanged() throws IOException {
		String storageKey = "2026-09/small.png";
		writeImage(storageKey, 320, 200, "png", Color.ORANGE);
		Path sourcePath = storageRoot.resolve(storageKey);
		byte[] originalBytes = Files.readAllBytes(sourcePath);

		String thumbnailKey = thumbnailService.generateThumbnail(storageKey);

		assertEquals("thumbnails/" + storageKey, thumbnailKey);
		assertImageDimensions(thumbnailKey, 320, 200);
		assertArrayEquals(originalBytes, Files.readAllBytes(storageRoot.resolve(thumbnailKey)));
		assertArrayEquals(originalBytes, Files.readAllBytes(sourcePath));
	}

	@Test
	void returnsExistingThumbnailWithoutReadingOrOverwritingSource() throws IOException {
		String storageKey = "2026-09/not-present.jpg";
		String thumbnailKey = "thumbnails/" + storageKey;
		Path thumbnailPath = storageRoot.resolve(thumbnailKey);
		Files.createDirectories(thumbnailPath.getParent());
		byte[] existingThumbnail = "already generated".getBytes(java.nio.charset.StandardCharsets.UTF_8);
		Files.write(thumbnailPath, existingThumbnail);

		assertEquals(thumbnailKey, thumbnailService.generateThumbnail(storageKey));
		assertArrayEquals(existingThumbnail, Files.readAllBytes(thumbnailPath));
	}

	@Test
	void deletesDerivedThumbnailWithoutDeletingOriginalAndIsIdempotent() throws IOException {
		String storageKey = "2026-09/delete-me.png";
		writeImage(storageKey, 24, 18, "png", Color.MAGENTA);
		Path sourcePath = storageRoot.resolve(storageKey);
		String thumbnailKey = thumbnailService.generateThumbnail(storageKey);
		Path thumbnailPath = storageRoot.resolve(thumbnailKey);

		thumbnailService.deleteThumbnail(storageKey);
		thumbnailService.deleteThumbnail(storageKey);

		assertTrue(Files.isRegularFile(sourcePath));
		assertTrue(Files.notExists(thumbnailPath));
	}

	@Test
	void rejectsParentTraversalAndAbsoluteStorageKeys() {
		assertThrows(
				FileStorageValidationException.class,
				() -> thumbnailService.generateThumbnail("nested/../outside.png")
		);
		assertThrows(
				FileStorageValidationException.class,
				() -> thumbnailService.generateThumbnail(storageRoot.resolve("outside.png").toString())
		);
		assertThrows(
				FileStorageValidationException.class,
				() -> thumbnailService.deleteThumbnail("nested/../outside.png")
		);
		assertThrows(
				FileStorageValidationException.class,
				() -> thumbnailService.deleteThumbnail(storageRoot.resolve("outside.png").toString())
		);
		assertThrows(
				FileStorageValidationException.class,
				() -> thumbnailService.loadThumbnail("nested/../outside.png")
		);
		assertThrows(
				FileStorageValidationException.class,
				() -> thumbnailService.loadThumbnail(storageRoot.resolve("outside.png").toString())
		);
	}

	@Test
	void missingOriginalFileFailsClearly() {
		assertThrows(
				FileStorageException.class,
				() -> thumbnailService.generateThumbnail("2026-09/missing.jpg")
		);
	}

	@Test
	void doesNotGenerateThumbnailForGif() throws IOException {
		String storageKey = "2026-09/animated.gif";
		Path sourcePath = storageRoot.resolve(storageKey);
		Files.createDirectories(sourcePath.getParent());
		BufferedImage gifImage = new BufferedImage(1, 1, BufferedImage.TYPE_INT_RGB);
		assertTrue(ImageIO.write(gifImage, "gif", sourcePath.toFile()));

		assertThrows(
				FileStorageValidationException.class,
				() -> thumbnailService.generateThumbnail(storageKey)
		);
		assertTrue(Files.exists(sourcePath));
		assertTrue(Files.notExists(storageRoot.resolve("thumbnails").resolve(storageKey)));
	}

	@Test
	void decodeFailureDoesNotLeaveTemporaryThumbnailFile() throws IOException {
		String storageKey = "2026-09/corrupt.jpg";
		Path sourcePath = storageRoot.resolve(storageKey);
		Files.createDirectories(sourcePath.getParent());
		Files.write(sourcePath, new byte[]{1, 2, 3, 4});

		assertThrows(ThumbnailGenerationException.class, () -> thumbnailService.generateThumbnail(storageKey));
		Path thumbnailDirectory = storageRoot.resolve("thumbnails").resolve("2026-09");
		assertTrue(Files.notExists(thumbnailDirectory));
	}

	@Test
	void refusesImagesAbovePixelLimitFromTheHeaderWithoutDecodingOrLeavingFiles() throws IOException {
		// Header-only PNGs: a decode would fail on the missing pixel data, so only the size check can reject them
		// with this message. 20000 x 20000 is a classic bomb; 8000 x 8001 is the smallest step past the limit.
		for (int[] size : new int[][] {{20_000, 20_000}, {8_000, 8_001}}) {
			assertTrue((long) size[0] * size[1] > ThumbnailService.MAX_PIXELS);
			String storageKey = "2026-12/bomb-" + size[0] + "x" + size[1] + ".png";
			writePngHeader(storageKey, size[0], size[1]);

			ThumbnailGenerationException refused = assertThrows(ThumbnailGenerationException.class,
					() -> thumbnailService.generateThumbnail(storageKey));
			assertTrue(refused.getMessage().contains("too many pixels"), refused.getMessage());
			assertTrue(refused.getMessage().contains(size[0] + " x " + size[1]), refused.getMessage());
		}
		assertTrue(Files.notExists(storageRoot.resolve("thumbnails")), "no thumbnail or temporary file");
	}

	@Test
	void largeImageWithinPixelLimitIsStillResized() throws IOException {
		// X originals reach 4096 x 4096, above the 16 MP the AI preparation allows; thumbnails must keep them.
		String storageKey = "2026-12/x-original.jpg";
		writeImage(storageKey, 4096, 4096, "jpeg", Color.ORANGE);

		String thumbnailKey = thumbnailService.generateThumbnail(storageKey);

		assertEquals("thumbnails/" + storageKey, thumbnailKey);
		assertImageDimensions(thumbnailKey, 600, 600);
	}

	/** Signature, IHDR (8-bit RGBA) and IEND with valid CRCs, but no image data. */
	private void writePngHeader(String storageKey, int width, int height) throws IOException {
		ByteArrayOutputStream png = new ByteArrayOutputStream();
		png.writeBytes(new byte[] {(byte) 0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'});
		pngChunk(png, "IHDR", ByteBuffer.allocate(13).putInt(width).putInt(height)
				.put((byte) 8).put((byte) 6).put((byte) 0).put((byte) 0).put((byte) 0).array());
		pngChunk(png, "IEND", new byte[0]);
		Path path = storageRoot.resolve(storageKey);
		Files.createDirectories(path.getParent());
		Files.write(path, png.toByteArray());
	}

	private static void pngChunk(ByteArrayOutputStream png, String type, byte[] data) {
		byte[] typeBytes = type.getBytes(StandardCharsets.US_ASCII);
		CRC32 crc = new CRC32();
		crc.update(typeBytes);
		crc.update(data);
		png.writeBytes(ByteBuffer.allocate(4).putInt(data.length).array());
		png.writeBytes(typeBytes);
		png.writeBytes(data);
		png.writeBytes(ByteBuffer.allocate(4).putInt((int) crc.getValue()).array());
	}

	private void writeImage(String storageKey, int width, int height, String format, Color color) throws IOException {
		BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
		var graphics = image.createGraphics();
		graphics.setColor(color);
		graphics.fillRect(0, 0, width, height);
		graphics.dispose();
		writeImage(storageKey, image, format);
	}

	private void writeImage(String storageKey, BufferedImage image, String format) throws IOException {
		Path path = storageRoot.resolve(storageKey);
		Files.createDirectories(path.getParent());
		assertTrue(ImageIO.write(image, format, path.toFile()));
	}

	private void assertImageDimensions(String storageKey, int expectedWidth, int expectedHeight) throws IOException {
		BufferedImage image = readImage(storageKey);
		assertEquals(expectedWidth, image.getWidth());
		assertEquals(expectedHeight, image.getHeight());
	}

	private BufferedImage readImage(String storageKey) throws IOException {
		return ImageIO.read(storageRoot.resolve(storageKey).toFile());
	}
}
