package com.yuutara.illustrationarchive.storage;

import java.nio.file.Path;
import java.util.stream.IntStream;

/** Shared between final thumbnail publication and removal of the original plus its thumbnail. */
public final class StorageKeyLocks {
	private static final Object[] STRIPES = IntStream.range(0, 128).mapToObj(i -> new Object()).toArray();

	private StorageKeyLocks() {}

	public static Object forKey(String key) {
		return STRIPES[Math.floorMod(Path.of(key).normalize().hashCode(), STRIPES.length)];
	}
}
