package com.yuutara.illustrationarchive.service;

import org.springframework.core.io.Resource;

/**
 * Internal result that combines a stored file resource with its response metadata. {@code sha256} is the
 * original file's hash (null until the SHA-256 backfill has run for an older asset).
 */
public record AssetContent(
		Resource resource,
		String mimeType,
		long fileSize,
		String sha256
) {
}
