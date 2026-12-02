package com.yuutara.illustrationarchive.desktop;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.LocalDateTime;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Properties;
import java.util.stream.Stream;
import java.util.zip.ZipFile;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** The backup a new version makes before it upgrades a library, on real files and a file-based H2 without Spring. */
class UpgradeBackupTest {

	private static final LibraryBackup.Progress QUIET = (stage, fraction) -> { };
	private static final ClassLoader LOADER = UpgradeBackupTest.class.getClassLoader();

	@TempDir
	Path home;

	@Test
	void anOlderLibraryIsBackedUpCompletelyAndLeftAsItWas() throws Exception {
		library("7");
		String before = databaseHash(home);

		assertTrue(UpgradeBackup.needsUpgrade(home, LOADER));
		assertEquals(before, databaseHash(home), "reading the version leaves the database byte for byte as it was");
		Path backup = UpgradeBackup.ifNeeded(home, "0.6.1", QUIET).orElseThrow();
		assertEquals(before, databaseHash(home), "so does backing it up");

		assertEquals(home.resolve("backups"), backup.getParent());
		assertTrue(backup.getFileName().toString().startsWith("插画档案备份-升级前-"), backup.toString());
		LibraryBackup.Manifest manifest = LibraryBackup.read(backup, null, QUIET, "", 0, 1);
		assertEquals("7", manifest.migrations().get(manifest.migrations().size() - 1).version(), "the backup is of the library before the upgrade");
		assertEquals(1, manifest.summary().works());
		try (ZipFile zip = new ZipFile(backup.toFile())) {
			assertTrue(zip.getEntry("media/2026-10/work.png") != null, "the originals are in it");
		}
		assertEquals("7", latest(home), "making the backup does not upgrade the library");
		try (Stream<Path> files = Files.list(backup.getParent())) {
			assertEquals(List.of(backup), files.toList(), "no temporary file is left");
		}
	}

	@Test
	void aCurrentLibraryOrNoLibraryGetsNoBackup() throws Exception {
		assertEquals(Optional.empty(), UpgradeBackup.ifNeeded(home, "0.6.1", QUIET), "a first start has nothing to back up");
		assertFalse(Files.exists(home.resolve("data").resolve("archive.mv.db")), "checking creates no database");

		JdbcTemplate seven = library("7");
		assertTrue(UpgradeBackup.needsUpgrade(home, LOADER));
		Flyway.configure().dataSource(seven.getDataSource()).locations("classpath:db/migration-h2").load().migrate();
		String eight = databaseHash(home);

		assertFalse(UpgradeBackup.needsUpgrade(home, LOADER));
		assertEquals(Optional.empty(), UpgradeBackup.ifNeeded(home, "0.6.1", QUIET));
		assertFalse(Files.exists(home.resolve("backups")));
		assertEquals(eight, databaseHash(home), "a current library is only read");
	}

	@Test
	void aBackupThatCannotBeCompletedStopsTheUpgradeAndLeavesNothing() throws Exception {
		library("7");
		Files.delete(home.resolve("media").resolve("2026-10").resolve("work.png"));
		String before = databaseHash(home);

		MaintenanceException failed = assertThrows(MaintenanceException.class, () -> UpgradeBackup.ifNeeded(home, "0.6.1", QUIET));
		assertEquals(before, databaseHash(home), "a failed backup leaves the database byte for byte as it was");

		assertTrue(failed.getMessage().contains("2026-10/work.png"), failed.getMessage());
		try (Stream<Path> files = Files.list(home.resolve("backups"))) {
			assertEquals(0, files.count(), "a failed backup leaves no file that looks like one");
		}
		assertEquals("7", latest(home));
	}

	@Test
	void anUpgradeBackupKeptInTheHomeIsNotPartOfLaterBackups() throws Exception {
		JdbcTemplate seven = library("7");
		UpgradeBackup.ifNeeded(home, "0.6.1", QUIET).orElseThrow();
		Flyway.configure().dataSource(seven.getDataSource()).locations("classpath:db/migration-h2").load().migrate();

		Path later = Files.createDirectories(home.resolveSibling(home.getFileName() + "-out")).resolve("later.zip");
		try {
			LibraryBackup.create(home, later, "0.6.1", QUIET);
			try (ZipFile zip = new ZipFile(later.toFile())) {
				assertTrue(zip.stream().noneMatch(entry -> entry.getName().startsWith(UpgradeBackup.FOLDER)), "backups stay out");
			}
		} finally {
			Files.deleteIfExists(later);
			Files.deleteIfExists(later.getParent());
		}
	}

	@Test
	void aDatabaseThatCannotBeReadIsSaidSoAndLeftAlone() throws Exception {
		library("7");
		Path database = home.resolve("data").resolve("archive.mv.db");
		byte[] damaged = new byte[64 * 1024];
		new java.util.Random(7).nextBytes(damaged);
		Files.write(database, damaged);

		MaintenanceException unreadable = assertThrows(MaintenanceException.class, () -> UpgradeBackup.needsUpgrade(home, LOADER));

		assertTrue(unreadable.getMessage().contains("没能读取图库的版本"), unreadable.getMessage());
		assertArrayEquals(damaged, Files.readAllBytes(database));
	}

	@Test
	void inspectDistinguishesNewOldCurrentAndChecksumMismatchWithoutTouchingCurrentDatabase() throws Exception {
		assertEquals(UpgradeBackup.SchemaState.NO_DATABASE, UpgradeBackup.inspect(home, LOADER));

		JdbcTemplate seven = library("7");
		assertEquals(UpgradeBackup.SchemaState.UPGRADE_NEEDED, UpgradeBackup.inspect(home, LOADER));

		Flyway.configure().dataSource(seven.getDataSource()).locations("classpath:db/migration-h2").load().migrate();
		String currentHash = databaseHash(home);
		assertEquals(UpgradeBackup.SchemaState.UP_TO_DATE_VALID, UpgradeBackup.inspect(home, LOADER));
		assertEquals(currentHash, databaseHash(home), "validating a current library must leave the database byte for byte unchanged");

		// Tamper with a recorded checksum: inspect must NOT report UP_TO_DATE_VALID so Spring Flyway still rejects it.
		seven.update("UPDATE flyway_schema_history SET checksum = checksum + 1 WHERE version = '1'");
		assertEquals(UpgradeBackup.SchemaState.NEEDS_FLYWAY_VALIDATION, UpgradeBackup.inspect(home, LOADER));
	}

	@Test
	void inspectRejectsFutureSchemaVersionV11FromFastSkip() throws Exception {
		JdbcTemplate seven = library("7");
		Flyway.configure().dataSource(seven.getDataSource()).locations("classpath:db/migration-h2").load().migrate();
		seven.update("INSERT INTO flyway_schema_history "
				+ "(installed_rank, version, description, type, script, checksum, installed_by, execution_time, success) "
				+ "VALUES (11, '11', 'future', 'SQL', 'V11__future.sql', 123, 'sa', 1, TRUE)");

		assertEquals(UpgradeBackup.SchemaState.NEEDS_FLYWAY_VALIDATION, UpgradeBackup.inspect(home, LOADER));
	}

	@Test
	void canSkipSpringFlywayGuardsExternalFlywayOverridesAndRejectsV11WithIgnoreMissing() throws Exception {
		JdbcTemplate seven = library("7");
		Flyway.configure().dataSource(seven.getDataSource()).locations("classpath:db/migration-h2").load().migrate();

		assertTrue(UpgradeBackup.canSkipSpringFlyway(home, UpgradeBackup.SchemaState.UP_TO_DATE_VALID,
				Map.of(), new Properties()));
		assertFalse(UpgradeBackup.canSkipSpringFlyway(home, UpgradeBackup.SchemaState.NEEDS_FLYWAY_VALIDATION,
				Map.of(), new Properties()));

		Properties sysOverride = new Properties();
		sysOverride.setProperty("spring.flyway.ignore-migration-patterns", "*:missing");
		assertFalse(UpgradeBackup.canSkipSpringFlyway(home, UpgradeBackup.SchemaState.UP_TO_DATE_VALID,
				Map.of(), sysOverride));

		assertFalse(UpgradeBackup.canSkipSpringFlyway(home, UpgradeBackup.SchemaState.UP_TO_DATE_VALID,
				Map.of("SPRING_FLYWAY_IGNORE_MIGRATION_PATTERNS", "*:missing"), new Properties()));
		assertFalse(UpgradeBackup.canSkipSpringFlyway(home, UpgradeBackup.SchemaState.UP_TO_DATE_VALID,
				Map.of("SPRING_APPLICATION_JSON", "{\"spring\":{\"flyway\":{\"enabled\":true}}}"), new Properties()));

		Path desktopProps = Files.createDirectories(home.resolve("config")).resolve("desktop.properties");
		Files.writeString(desktopProps, "spring.flyway.ignore-migration-patterns=*:missing\n", StandardCharsets.UTF_8);
		assertFalse(UpgradeBackup.canSkipSpringFlyway(home, UpgradeBackup.SchemaState.UP_TO_DATE_VALID,
				Map.of(), new Properties()));

		// Synthetic V11 + ignore-migration-patterns=*:missing: preflight refuses fast-skip, and Spring Flyway rejects startup.
		seven.update("INSERT INTO flyway_schema_history "
				+ "(installed_rank, version, description, type, script, checksum, installed_by, execution_time, success) "
				+ "VALUES (11, '11', 'future', 'SQL', 'V11__future.sql', 123, 'sa', 1, TRUE)");
		UpgradeBackup.SchemaState state = UpgradeBackup.inspect(home, LOADER);
		assertEquals(UpgradeBackup.SchemaState.NEEDS_FLYWAY_VALIDATION, state);
		assertFalse(UpgradeBackup.canSkipSpringFlyway(home, state, Map.of(), new Properties()));

		DesktopServer.Running unexpected = null;
		try {
			assertThrows(RuntimeException.class, () -> DesktopServer.start(home, 0, true));
		} finally {
			if (unexpected != null) {
				unexpected.context().close();
			}
			((ch.qos.logback.classic.LoggerContext) org.slf4j.LoggerFactory.getILoggerFactory()).reset();
		}
	}

	@Test
	void namesSortByTime() {
		assertEquals("插画档案备份-升级前-20261106-093005.zip", UpgradeBackup.name(LocalDateTime.of(2026, 11, 6, 9, 30, 5)));
	}

	/** A closed library at schema {@code version}, with one work and its original. */
	static JdbcTemplate library(Path home, String version) throws Exception {
		String url = "jdbc:h2:file:" + home.resolve("data").resolve("archive") + DesktopServer.H2_COMPATIBILITY + ";DB_CLOSE_ON_EXIT=FALSE";
		DriverManagerDataSource source = new DriverManagerDataSource(url, "sa", "");
		Flyway.configure().dataSource(source).locations("classpath:db/migration-h2").target(version).load().migrate();
		JdbcTemplate jdbc = new JdbcTemplate(source);
		LegacyMigrationTest.seedArchive(jdbc, Files.createDirectories(home.resolve("media")), false);
		return jdbc;
	}

	private JdbcTemplate library(String version) throws Exception {
		return library(home, version);
	}

	/** The newest applied migration, read without touching the file. */
	static String latest(Path home) {
		JdbcTemplate jdbc = new JdbcTemplate(new DriverManagerDataSource(LibraryBackup.readOnlyUrl(home.resolve("data")), "sa", ""));
		return jdbc.queryForObject("SELECT version FROM flyway_schema_history WHERE success = TRUE ORDER BY installed_rank DESC LIMIT 1",
				String.class);
	}

	static String databaseHash(Path home) throws Exception {
		return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
				.digest(Files.readAllBytes(home.resolve("data").resolve("archive.mv.db"))));
	}
}
