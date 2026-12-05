package com.yuutara.illustrationarchive.storage;

import org.springframework.stereotype.Service;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.io.Resource;

import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.stream.FileImageInputStream;
import javax.imageio.stream.ImageInputStream;
import javax.imageio.stream.ImageOutputStream;
import javax.imageio.stream.MemoryCacheImageOutputStream;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Iterator;
import java.util.Locale;

/** Local filesystem implementation of the thumbnail storage contract. */
@Service
@ConditionalOnProperty(name = "storage.type", havingValue = "local", matchIfMissing = true)
public class ThumbnailService implements ThumbnailStorage {

	private static final int MAX_DIMENSION = 600;
	/*
	 * Decoding needs 3-4 bytes per pixel before resizing. 64 MP (about 256 MB) still covers every X original
	 * (at most 4096 x 4096) and print-size illustrations such as A4 at 600 dpi; larger headers, including
	 * decompression bombs, are refused before any pixel is decoded. The import itself still succeeds.
	 */
	static final long MAX_PIXELS = 64_000_000;
	private static final float JPEG_QUALITY = 0.85f;
	private static final String THUMBNAIL_DIRECTORY = "thumbnails/";

	private final FileStorageService fileStorageService;

	public ThumbnailService(FileStorageService fileStorageService) {
		this.fileStorageService = fileStorageService;
	}

	public String generateThumbnail(String storageKey) {
		rejectParentPathSegments(storageKey);
		Path sourcePath = fileStorageService.resolveStoragePath(storageKey);
		String format = imageFormat(sourcePath);
		String thumbnailKey = thumbnailStorageKey(storageKey);
		Path temporaryFile = null;
		BufferedImage originalImage = null;
		BufferedImage resizedImage = null;
		try {
			if (fileStorageService.existing(thumbnailKey) != null) return thumbnailKey;
			sourcePath = fileStorageService.existing(storageKey);
			if (sourcePath == null) throw new FileStorageException("Stored file does not exist or is not a regular file.");

			originalImage = readImage(sourcePath);
			Path thumbnailPath = fileStorageService.destination(thumbnailKey);
			temporaryFile = Files.createTempFile(thumbnailPath.getParent(), ".thumbnail-", ".tmp");
			if (originalImage.getWidth() <= MAX_DIMENSION && originalImage.getHeight() <= MAX_DIMENSION) {
				Files.copy(sourcePath, temporaryFile, StandardCopyOption.REPLACE_EXISTING);
			} else {
				resizedImage = resize(originalImage, format);
				writeImage(resizedImage, format, temporaryFile);
			}

			synchronized (StorageKeyLocks.forKey(storageKey)) {
				if (fileStorageService.existing(storageKey) == null) return null;
				try {
					Files.move(temporaryFile, fileStorageService.destination(thumbnailKey));
					temporaryFile = null;
				} catch (FileAlreadyExistsException alreadyPublished) {
					return thumbnailKey;
				}
			}
			return thumbnailKey;
		} catch (ThumbnailGenerationException | FileStorageException exception) {
			throw exception;
		} catch (IOException exception) {
			throw new FileStorageException("Failed to write thumbnail file.", exception);
		} finally {
			// Release native and cached surfaces at once rather than at the next GC, as prepareImage does.
			if (originalImage != null) originalImage.flush();
			if (resizedImage != null) resizedImage.flush();
			fileStorageService.deleteTemporaryFile(temporaryFile);
		}
	}

	public void deleteThumbnail(String storageKey) {
		rejectParentPathSegments(storageKey);
		fileStorageService.resolveStoragePath(storageKey);
		fileStorageService.delete(thumbnailStorageKey(storageKey));
	}

	public Resource loadThumbnail(String storageKey) {
		rejectParentPathSegments(storageKey);
		fileStorageService.resolveStoragePath(storageKey);
		String thumbnailKey = thumbnailStorageKey(storageKey);
		try {
			if (fileStorageService.existing(thumbnailKey) == null) throw new ThumbnailNotFoundException();
			return fileStorageService.load(thumbnailKey);
		} catch (IOException failure) {
			throw new FileStorageException("Failed to locate thumbnail.", failure);
		}
	}

	private String thumbnailStorageKey(String storageKey) {
		return THUMBNAIL_DIRECTORY + storageKey;
	}

	private void rejectParentPathSegments(String storageKey) {
		if (storageKey == null || storageKey.isBlank()) {
			return;
		}

		Path keyPath;
		try {
			keyPath = Path.of(storageKey);
		} catch (InvalidPathException exception) {
			return;
		}
		for (Path segment : keyPath) {
			if (segment.toString().equals("..")) {
				throw new FileStorageValidationException("Storage key must not contain parent path segments.");
			}
		}
	}

	private String imageFormat(Path sourcePath) {
		Path filename = sourcePath.getFileName();
		String name = filename == null ? "" : filename.toString();
		int extensionIndex = name.lastIndexOf('.');
		String extension = extensionIndex < 0 ? "" : name.substring(extensionIndex + 1).toLowerCase(Locale.ROOT);
		return switch (extension) {
			case "jpg", "jpeg" -> "jpeg";
			case "png" -> "png";
			case "gif" -> throw new FileStorageValidationException("GIF thumbnails are not supported.");
			default -> throw new FileStorageValidationException("Only JPEG and PNG thumbnails are supported.");
		};
	}

	/*
	 * Reads straight from the file, like IllustrationAiAnalysisService#prepareImage reads from memory: ImageIO.read
	 * would wrap the stream in a temporary disk cache. The header is checked before any pixel is decoded.
	 */
	private BufferedImage readImage(Path sourcePath) {
		try (ImageInputStream input = new FileImageInputStream(sourcePath.toFile())) {
			Iterator<ImageReader> readers = ImageIO.getImageReaders(input);
			if (!readers.hasNext()) {
				throw new ThumbnailGenerationException("Stored image could not be decoded.");
			}
			ImageReader reader = readers.next();
			try {
				reader.setInput(input, true, true);
				long width = reader.getWidth(0);
				long height = reader.getHeight(0);
				if (width <= 0 || height <= 0) {
					throw new ThumbnailGenerationException("Stored image could not be decoded.");
				}
				if (width * height > MAX_PIXELS) {
					throw new ThumbnailGenerationException("Stored image has too many pixels for a thumbnail: "
							+ width + " x " + height + ".");
				}
				return reader.read(0);
			} catch (IOException exception) {
				throw new ThumbnailGenerationException("Failed to decode stored image.", exception);
			} finally {
				reader.dispose();
			}
		} catch (ThumbnailGenerationException exception) {
			throw exception;
		} catch (IOException exception) {
			throw new FileStorageException("Failed to read stored image.", exception);
		}
	}

	private BufferedImage resize(BufferedImage source, String format) {
		double scale = Math.min(
				1.0,
				Math.min((double) MAX_DIMENSION / source.getWidth(), (double) MAX_DIMENSION / source.getHeight())
		);
		int width = Math.max(1, (int) Math.round(source.getWidth() * scale));
		int height = Math.max(1, (int) Math.round(source.getHeight() * scale));
		int imageType = format.equals("png") && source.getColorModel().hasAlpha()
				? BufferedImage.TYPE_INT_ARGB
				: BufferedImage.TYPE_INT_RGB;
		BufferedImage resized = new BufferedImage(width, height, imageType);
		Graphics2D graphics = resized.createGraphics();
		try {
			graphics.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC);
			graphics.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
			graphics.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
			graphics.drawImage(source, 0, 0, width, height, null);
		} finally {
			graphics.dispose();
		}
		return resized;
	}

	private void writeImage(BufferedImage image, String format, Path targetPath) {
		Iterator<ImageWriter> writers = ImageIO.getImageWritersByFormatName(format);
		if (!writers.hasNext()) {
			throw new ThumbnailGenerationException("No image encoder is available for the thumbnail format.");
		}

		ImageWriter writer = writers.next();
		try {
			OutputStream fileOutputStream;
			try {
				fileOutputStream = Files.newOutputStream(targetPath);
			} catch (IOException exception) {
				throw new FileStorageException("Failed to open temporary thumbnail file.", exception);
			}

			// An explicit memory cache: ImageIO.createImageOutputStream would buffer through a temporary disk file.
			try (OutputStream outputStream = fileOutputStream;
				 ImageOutputStream imageOutputStream = new MemoryCacheImageOutputStream(outputStream)) {
				writer.setOutput(imageOutputStream);
				ImageWriteParam writeParam = writer.getDefaultWriteParam();
				if (format.equals("jpeg") && writeParam.canWriteCompressed()) {
					writeParam.setCompressionMode(ImageWriteParam.MODE_EXPLICIT);
					writeParam.setCompressionQuality(JPEG_QUALITY);
				}
				writer.write(null, new IIOImage(image, null, null), writeParam);
				imageOutputStream.flush();
			} catch (ThumbnailGenerationException | FileStorageException exception) {
				throw exception;
			} catch (IOException exception) {
				throw new ThumbnailGenerationException("Failed to encode thumbnail image.", exception);
			}
		} finally {
			writer.dispose();
		}
	}

}
