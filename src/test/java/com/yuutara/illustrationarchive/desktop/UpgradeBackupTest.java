package com.yuutara.illustrationarchive.desktop;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.env.RandomValuePropertySource;
import org.springframework.core.env.CommandLinePropertySource;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.PropertiesPropertySource;
import org.springframework.core.env.PropertySource;
import org.springframework.core.env.SimpleCommandLinePropertySource;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.LocalDateTime;
import java.util.HexFormat;
import java.util.LinkedHashMap;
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

	@AfterEach
	void resetLogging() {
		((ch.qos.logback.classic.LoggerContext) org.slf4j.LoggerFactory.getILoggerFactory()).reset();
	}

	@Test
	void anOlderLibraryIsBackedUpCompletelyAndLeftAsItWas() throws Exception {
		library("7");
		String before = databaseHash(home);

		assertTrue(UpgradeBackup.needsUpgrade(home, LOADER));
		assertEquals(before, databaseHash(home), "reading the version leaves the database byte for byte as it was");
		Path backup = UpgradeBackup.ifNeeded(home, "0.6.1", QUIET).orElseThrow();
		assertEquals(before, databaseHash(home), "so does backing it up");

		assertEquals(home.resolve("backups"), backup.getParent());
		assertTrue(backup.getFileName().toString().startsWith("Amairo-备份-升级前-"), backup.toString());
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
	void canSkipSpringFlywayInspectsEffectiveEnvironmentAndFailsClosedOnAnyOverride() throws Exception {
		Map<String, String> expected = DesktopServer.defaultFlywayProperties(home);
		assertTrue(UpgradeBackup.canSkipSpringFlyway(cleanEnvironment(home, expected), expected));

		StandardEnvironment withDesktopApplicationConfig = cleanEnvironment(home, expected);
		withDesktopApplicationConfig.getPropertySources().addLast(new MapPropertySource(
				"Config resource 'file [./config/application-desktop.properties]'",
				Map.of("spring.flyway.table", "review_history")));
		assertFalse(UpgradeBackup.canSkipSpringFlyway(withDesktopApplicationConfig, expected));

		StandardEnvironment withEnvVar = cleanEnvironment(home, expected);
		withEnvVar.getPropertySources().addFirst(new SystemEnvironmentPropertySource(
				StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
				Map.of("SPRING_FLYWAY_IGNORE_MIGRATION_PATTERNS", "*:missing")));
		assertFalse(UpgradeBackup.canSkipSpringFlyway(withEnvVar, expected));

		StandardEnvironment withSysProp = cleanEnvironment(home, expected);
		Properties sysProps = new Properties();
		sysProps.setProperty("spring.flyway.validate-on-migrate", "false");
		withSysProp.getPropertySources().addFirst(new PropertiesPropertySource(
				StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME, sysProps));
		assertFalse(UpgradeBackup.canSkipSpringFlyway(withSysProp, expected));

		StandardEnvironment withAppJson = cleanEnvironment(home, expected);
		withAppJson.getPropertySources().addFirst(new MapPropertySource(
				"spring.application.json", Map.of("spring.flyway.enabled", "true")));
		assertFalse(UpgradeBackup.canSkipSpringFlyway(withAppJson, expected));

		Map<String, String> extraCmd = new LinkedHashMap<>(expected);
		extraCmd.put("spring.flyway.table", "review_history");
		assertFalse(UpgradeBackup.canSkipSpringFlyway(cleanEnvironment(home, extraCmd), expected));

		StandardEnvironment withUnknownNonEnumerable = cleanEnvironment(home, expected);
		withUnknownNonEnumerable.getPropertySources().addLast(new PropertySource<>("opaque") {
			@Override
			public Object getProperty(String name) {
				return null;
			}
		});
		assertFalse(UpgradeBackup.canSkipSpringFlyway(withUnknownNonEnumerable, expected));
	}

	@Test
	void desktopServerSkipsFlywayOnlyWhenEffectiveEnvironmentMatchesDefaultPinnedSchema() throws Exception {
		JdbcTemplate seven = library("7");
		Flyway.configure().dataSource(seven.getDataSource()).locations("classpath:db/migration-h2").load().migrate();

		DesktopServer.Running clean = DesktopServer.start(
				home, 0, true, DesktopServer.newAccessToken(), Map.of(), true);
		try {
			assertTrue(DesktopServer.wasFlywaySkipped(clean));
			assertEquals(null, clean.context().getBeanProvider(Flyway.class).getIfAvailable());
		} finally {
			DesktopServer.stop(clean);
		}

		// Working-dir style config/application-desktop.properties overriding spring.flyway.table must NOT skip Flyway.
		Path externalWorkDir = Files.createTempDirectory(home.getParent(), "ext-workdir-");
		try {
			Path extConfigDir = Files.createDirectories(externalWorkDir.resolve("config"));
			Files.writeString(extConfigDir.resolve("application-desktop.properties"),
					"spring.flyway.table=review_history\n", StandardCharsets.UTF_8);
			Map<String, String> overrides = Map.of(
					"spring.config.additional-location", extConfigDir.toUri().toString());
			assertThrows(RuntimeException.class, () -> DesktopServer.start(
					home, 0, true, DesktopServer.newAccessToken(), overrides, true));
		} finally {
			try (Stream<Path> walk = Files.walk(externalWorkDir)) {
				walk.sorted(java.util.Comparator.reverseOrder()).forEach(path -> {
					try {
						Files.deleteIfExists(path);
					} catch (Exception ignored) {
					}
				});
			}
		}

		// <home>/config/desktop.properties setting ignore-migration-patterns prevents fast-skip on V10 and rejects V11.
		Path desktopProps = Files.createDirectories(home.resolve("config")).resolve("desktop.properties");
		Files.writeString(desktopProps, "spring.flyway.ignore-migration-patterns=*:missing\n", StandardCharsets.UTF_8);

		DesktopServer.Running withDesktopOverride = DesktopServer.start(
				home, 0, true, DesktopServer.newAccessToken(), Map.of(), true);
		try {
			assertFalse(DesktopServer.wasFlywaySkipped(withDesktopOverride));
			assertTrue(withDesktopOverride.context().getBeanProvider(Flyway.class).getIfAvailable() != null);
		} finally {
			DesktopServer.stop(withDesktopOverride);
		}

		seven.update("INSERT INTO flyway_schema_history "
				+ "(installed_rank, version, description, type, script, checksum, installed_by, execution_time, success) "
				+ "VALUES (11, '11', 'future', 'SQL', 'V11__future.sql', 123, 'sa', 1, TRUE)");
		assertEquals(UpgradeBackup.SchemaState.NEEDS_FLYWAY_VALIDATION, UpgradeBackup.inspect(home, LOADER));
		assertThrows(RuntimeException.class, () -> DesktopServer.start(
				home, 0, true, DesktopServer.newAccessToken(), Map.of(), false));
	}

	private static StandardEnvironment cleanEnvironment(Path home, Map<String, String> cmdFlyway) {
		StandardEnvironment env = new StandardEnvironment();
		while (env.getPropertySources().size() > 0) {
			env.getPropertySources().remove(env.getPropertySources().iterator().next().getName());
		}
		Map<String, String> args = new LinkedHashMap<>(cmdFlyway);
		args.put("spring.datasource.url", cmdFlyway.get("spring.flyway.url"));
		String[] cli = args.entrySet().stream()
				.map(entry -> "--" + entry.getKey() + "=" + entry.getValue())
				.toArray(String[]::new);
		env.getPropertySources().addFirst(new SimpleCommandLinePropertySource(cli));
		env.getPropertySources().addLast(new PropertySource.StubPropertySource("servletConfigInitParams"));
		env.getPropertySources().addLast(new RandomValuePropertySource());
		return env;
	}

	@Test
	void namesSortByTime() {
		assertEquals("Amairo-备份-升级前-20261106-093005.zip", UpgradeBackup.name(LocalDateTime.of(2026, 11, 6, 9, 30, 5)));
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
