package com.yuutara.illustrationarchive.desktop;

import java.io.IOException;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.function.Supplier;

final class OwnedDirectory {
	private static final int MAX_ATTEMPTS = 64;

	private OwnedDirectory() {}

	static Path create(Path parent, Supplier<String> names) throws IOException {
		for (int attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
			try {
				return Files.createDirectory(parent.resolve(names.get()));
			} catch (FileAlreadyExistsException collision) {
				// Only a successful atomic create transfers ownership to this caller.
			}
		}
		throw new IOException("Could not allocate a unique operation directory after " + MAX_ATTEMPTS + " attempts.");
	}
}
