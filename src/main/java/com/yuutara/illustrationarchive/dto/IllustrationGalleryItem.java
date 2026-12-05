package com.yuutara.illustrationarchive.dto;

import java.time.LocalDateTime;
import java.util.List;

public record IllustrationGalleryItem(
		Long id,
		String title,
		AuthorSummary author,
		Long coverAssetId,
		String coverMimeType,
		int assetCount,
		LocalDateTime createdAt,
		List<GalleryAsset> assets
) {

	/** A list row before the service attaches its page assets, cover and count (used by the gallery mapper). */
	public IllustrationGalleryItem(Long id, String title, AuthorSummary author, LocalDateTime createdAt) {
		this(id, title, author, null, null, 0, createdAt, List.of());
	}
}
