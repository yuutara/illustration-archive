package com.yuutara.illustrationarchive.dto;

import java.util.List;

public record TrashPage(
		List<TrashItem> items,
		int page,
		int size,
		long totalItems,
		int totalPages,
		int retentionDays,
		boolean startupPurgePending
) {
	public TrashPage(List<TrashItem> items, int page, int size, long totalItems, int totalPages, int retentionDays) {
		this(items, page, size, totalItems, totalPages, retentionDays, false);
	}

	public TrashPage withStartupPurgePending(boolean pending) {
		return new TrashPage(items, page, size, totalItems, totalPages, retentionDays, pending);
	}
}
