package com.yuutara.illustrationarchive.storage;

import java.io.IOException;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;

/** Pins the trusted ancestor, then checks the configured media tree without following links. */
public final class LocalMediaPaths {
	private final Path anchor;
	private final Path realAnchor;
	private final Path rootBelowAnchor;
	private final Path pinnedRoot;

	public LocalMediaPaths(Path root) {
		this(root, null);
	}

	LocalMediaPaths(Path root, Path desktopHome) {
		Path configured = root.toAbsolutePath().normalize();
		Path boundary = configured.getParent();
		if (desktopHome != null) {
			boundary = desktopHome.toAbsolutePath().normalize();
			if (!configured.startsWith(boundary) || configured.equals(boundary)) {
				throw new FileStorageValidationException("Storage root must stay within the desktop library home.");
			}
		}
		// Missing directories are created and checked individually below the nearest existing ancestor.
		if (boundary == null) boundary = configured;
		while (boundary.getParent() != null && Files.notExists(boundary, LinkOption.NOFOLLOW_LINKS)) {
			boundary = boundary.getParent();
		}
		anchor = boundary;
		rootBelowAnchor = anchor.relativize(configured);
		try {
			realAnchor = anchor.toRealPath();
			Path physical = realAnchor.resolve(rootBelowAnchor);
			// An existing server root can itself have a DOS alias. Pin its spelling without following its leaf.
			pinnedRoot = desktopHome == null && Files.exists(physical, LinkOption.NOFOLLOW_LINKS)
					? physical.toRealPath(LinkOption.NOFOLLOW_LINKS) : null;
		} catch (IOException failure) {
			throw new FileStorageException("Failed to anchor the local media directory.", failure);
		}
	}

	private static Path relativeKey(Path key) {
		Path relative = key.normalize();
		if (key.getRoot() != null || relative.startsWith("..") || relative.toString().isEmpty()) {
			throw invalid();
		}
		return relative;
	}

	public Path existing(Path key) throws IOException {
		Path file = relativeKey(key);
		Path parent = directory(file.getParent(), false);
		return parent == null ? null : existingFile(parent.resolve(file.getFileName()));
	}

	private static Path existingFile(Path file) throws IOException {
		try {
			var attrs = Files.readAttributes(file, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
			if (!attrs.isRegularFile() || attrs.isOther() || attrs.isSymbolicLink()) throw invalid();
			return checkedRealPath(file);
		} catch (NoSuchFileException missing) {
			return null;
		}
	}

	public Path createDirectory(Path key) throws IOException {
		return directory(relativeKey(key), true);
	}

	public Path destination(Path key) throws IOException {
		Path file = relativeKey(key);
		Path parent = directory(file.getParent(), true);
		// Validate an existing leaf too. Callers publish without replacement.
		Path target = parent.resolve(file.getFileName());
		existingFile(target);
		return target;
	}

	void deleteTemporaryFile(Path file) throws IOException {
		Path realRoot = mediaRoot(false);
		if (realRoot == null) return;
		if (!file.startsWith(realRoot)) throw invalid();
		Path safe = existing(realRoot.relativize(file));
		if (safe != null) Files.deleteIfExists(safe);
	}

	private Path mediaRoot(boolean create) throws IOException {
		try {
			if (!anchor.toRealPath().equals(realAnchor)) throw invalid();
		} catch (NoSuchFileException missing) {
			if (!create) return null;
			throw missing;
		}
		// Recreating a vanished DOS alias as a literal directory would silently bind a different root.
		boolean mayCreateRoot = pinnedRoot == null || pinnedRoot.equals(realAnchor.resolve(rootBelowAnchor));
		Path current = directories(realAnchor, rootBelowAnchor, create && mayCreateRoot);
		if (create && current == null) throw invalid();
		if (current != null && pinnedRoot != null && !current.equals(pinnedRoot)) throw invalid();
		return current;
	}

	private Path directory(Path relative, boolean create) throws IOException {
		Path current = mediaRoot(create);
		return current == null ? null : directories(current, relative, create);
	}

	private static Path directories(Path current, Path relative, boolean create) throws IOException {
		if (relative == null || relative.toString().isEmpty()) return current;
		for (Path part : relative) {
			Path next = current.resolve(part);
			BasicFileAttributes attrs;
			try {
				attrs = Files.readAttributes(next, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
			} catch (NoSuchFileException missing) {
				if (!create) return null;
				try {
					Files.createDirectory(next);
				} catch (FileAlreadyExistsException concurrentCreator) {
					// Validate the other creator's directory before entering it.
				}
				attrs = Files.readAttributes(next, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
			}
			if (!attrs.isDirectory() || attrs.isOther() || attrs.isSymbolicLink()) throw invalid();
			current = checkedRealPath(next);
		}
		return current;
	}

	private static Path checkedRealPath(Path path) throws IOException {
		Path real = path.toRealPath();
		// A Windows short name can expand even with NOFOLLOW_LINKS. A redirected entry must not.
		if (!real.equals(path) && (!path.getParent().equals(real.getParent())
				|| !real.equals(path.toRealPath(LinkOption.NOFOLLOW_LINKS)))) throw invalid();
		return real;
	}

	private static FileStorageValidationException invalid() {
		return new FileStorageValidationException("Stored file must stay within the configured storage root.");
	}
}
