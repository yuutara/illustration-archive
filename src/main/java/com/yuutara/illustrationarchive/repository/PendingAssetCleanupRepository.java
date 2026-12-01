package com.yuutara.illustrationarchive.repository;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;

/**
 * Durable queue of relative {@code storage_key} values waiting to be deleted after their owning
 * {@code illustration} rows have committed deletion.
 */
@Repository
public class PendingAssetCleanupRepository {

	private final JdbcTemplate jdbcTemplate;

	public PendingAssetCleanupRepository(JdbcTemplate jdbcTemplate) {
		this.jdbcTemplate = jdbcTemplate;
	}

	public void enqueueAll(List<AssetFile> files, Instant createdAt) {
		if (files.isEmpty()) return;
		LocalDateTime utc = LocalDateTime.ofInstant(createdAt.truncatedTo(ChronoUnit.MILLIS), ZoneOffset.UTC);
		jdbcTemplate.batchUpdate("INSERT INTO pending_asset_cleanup (storage_key, mime_type, created_at) VALUES (?, ?, ?)",
				files, 100, (ps, file) -> {
					ps.setString(1, file.storageKey());
					ps.setString(2, file.mimeType());
					ps.setObject(3, utc);
				});
	}

	public long findMaxId() {
		return jdbcTemplate.queryForObject("SELECT COALESCE(MAX(id), 0) FROM pending_asset_cleanup", Long.class);
	}

	public List<PendingCleanupEntry> findBatchAfter(long afterId, long maxId, int limit) {
		return jdbcTemplate.query("SELECT id, storage_key, mime_type FROM pending_asset_cleanup WHERE id > ? AND id <= ? ORDER BY id LIMIT ?",
				(rs, row) -> new PendingCleanupEntry(rs.getLong(1), rs.getString(2), rs.getString(3)),
				afterId, maxId, limit);
	}

	public int count() {
		Integer count = jdbcTemplate.queryForObject("SELECT COUNT(*) FROM pending_asset_cleanup", Integer.class);
		return count == null ? 0 : count;
	}

	public void deleteById(long id) {
		jdbcTemplate.update("DELETE FROM pending_asset_cleanup WHERE id = ?", id);
	}

	public record AssetFile(String storageKey, String mimeType) {
	}

	public record PendingCleanupEntry(long id, String storageKey, String mimeType) {
	}
}
