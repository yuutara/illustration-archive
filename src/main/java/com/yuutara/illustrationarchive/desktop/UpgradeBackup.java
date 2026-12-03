package com.yuutara.illustrationarchive.desktop;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.FlywayException;
import org.flywaydb.core.api.MigrationInfo;
import org.flywaydb.core.api.MigrationInfoService;
import org.flywaydb.core.api.MigrationState;
import org.flywaydb.core.api.output.ValidateResult;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.properties.source.ConfigurationPropertyName;
import org.springframework.boot.context.properties.source.ConfigurationPropertySource;
import org.springframework.boot.context.properties.source.ConfigurationPropertySources;
import org.springframework.boot.context.properties.source.IterableConfigurationPropertySource;
import org.springframework.boot.env.RandomValuePropertySource;
import org.springframework.core.env.CommandLinePropertySource;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.EnumerablePropertySource;
import org.springframework.core.env.PropertySource;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;

/**
 * A backup made before a new version upgrades the library's schema. The upgrade runs when the server starts, and a
 * database transaction cannot undo it, so the launcher calls this first and starts the server only once the backup is
 * written in full and read back ({@link LibraryBackup#createAt}). A library that needs no upgrade, or a home without
 * a library yet, gets no backup.
 *
 * <p>Backups go to {@code <home>/backups}, next to the library rather than in a folder the user picks: nobody is asked
 * anything at start-up, and the backup is for undoing an upgrade, not for losing the disk. Nothing there is ever
 * deleted by the app; a backup is a normal one and restores from Settings.
 */
final class UpgradeBackup {

	static final String FOLDER = "backups";
	private static final String MIGRATIONS = "classpath:db/migration-h2";
	private static final DateTimeFormatter FILE_TIME = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss");
	private static final Logger log = LoggerFactory.getLogger(UpgradeBackup.class);

	private UpgradeBackup() {
	}

	/** @return the new backup, or empty when the library needs no upgrade */
	static Optional<Path> ifNeeded(Path home, String appVersion, LibraryBackup.Progress progress)
			throws MaintenanceException {
		return needsUpgrade(home, UpgradeBackup.class.getClassLoader())
				? Optional.of(create(home, appVersion, progress)) : Optional.empty();
	}

	/**
	 * Backs the closed library up into {@code <home>/backups}. A failure or a cancel through {@code progress} leaves no
	 * file there that looks like a backup, and the library as it was.
	 */
	static Path create(Path home, String appVersion, LibraryBackup.Progress progress) throws MaintenanceException {
		Path target;
		try {
			target = Files.createDirectories(home.resolve(FOLDER)).resolve(name(LocalDateTime.now()));
		} catch (IOException unwritable) {
			throw new MaintenanceException("无法创建备份文件夹：" + LibraryBackup.reason(unwritable), unwritable);
		}
		LibraryBackup.Manifest manifest = LibraryBackup.createAt(home, target, appVersion, progress);
		log.info("Backed up the library before upgrading it: {} ({} works, {} files)", target,
				manifest.summary().works(), manifest.summary().files());
		return target;
	}

	static String name(LocalDateTime time) {
		return "Amairo-备份-升级前-" + FILE_TIME.format(time) + ".zip";
	}

	/** Result of inspecting the library schema read-only before starting Spring Boot. */
	enum SchemaState {
		/** No database file yet; Spring Flyway must initialize the schema. */
		NO_DATABASE,
		/** Pending migrations exist; back up first, then let Spring Flyway migrate. */
		UPGRADE_NEEDED,
		/** Existing database has no pending migrations and passed Flyway validation; Spring Flyway can be skipped. */
		UP_TO_DATE_VALID,
		/** No pending migrations, but Flyway validation failed (e.g., future schema or checksum mismatch); let Spring Flyway report it. */
		NEEDS_FLYWAY_VALIDATION
	}

	/**
	 * Whether starting this version would apply a migration to an existing library. The database is opened read-only,
	 * so the file stays byte for byte as it was.
	 *
	 * @throws MaintenanceException when the database cannot be read at all, which is a library that does not open
	 */
	static boolean needsUpgrade(Path home, ClassLoader loader) throws MaintenanceException {
		return inspect(home, loader) == SchemaState.UPGRADE_NEEDED;
	}

	/**
	 * Inspects an existing library database read-only over a single connection: checks pending migrations and, when
	 * none are pending, validates the applied schema history so startup does not need to run Flyway a second time.
	 *
	 * @throws MaintenanceException when the database cannot be read at all, which is a library that does not open
	 */
	static SchemaState inspect(Path home, ClassLoader loader) throws MaintenanceException {
		Path data = home.resolve("data");
		if (!Files.isRegularFile(data.resolve("archive.mv.db"))) {
			return SchemaState.NO_DATABASE;
		}
		try (Connection connection = DriverManager.getConnection(LibraryBackup.readOnlyUrl(data), "sa", "")) {
			SingleConnectionDataSource single = new SingleConnectionDataSource(connection, true);
			Flyway flyway = Flyway.configure(loader).dataSource(single).locations(MIGRATIONS).load();
			MigrationInfoService info = flyway.info();
			if (info.pending().length > 0) {
				return SchemaState.UPGRADE_NEEDED;
			}
			MigrationInfo[] all = info.all();
			if (all.length == 0) {
				return SchemaState.NEEDS_FLYWAY_VALIDATION;
			}
			for (MigrationInfo migration : all) {
				if (migration.getState() != MigrationState.SUCCESS) {
					return SchemaState.NEEDS_FLYWAY_VALIDATION;
				}
			}
			ValidateResult validation = flyway.validateWithResult();
			return validation.validationSuccessful ? SchemaState.UP_TO_DATE_VALID : SchemaState.NEEDS_FLYWAY_VALIDATION;
		} catch (FlywayException | SQLException unreadable) {
			throw new MaintenanceException("没能读取图库的版本，所以没有升级：" + unreadable.getMessage(), unreadable);
		}
	}

	static boolean canSkipSpringFlyway(ConfigurableEnvironment environment, Map<String, String> expectedFlyway) {
		if (environment == null || expectedFlyway == null || expectedFlyway.isEmpty()) {
			return false;
		}
		ConfigurationPropertyName flywayRoot = ConfigurationPropertyName.of("spring.flyway");
		Set<ConfigurationPropertyName> allowed = new HashSet<>(expectedFlyway.size());
		for (String key : expectedFlyway.keySet()) {
			allowed.add(ConfigurationPropertyName.of(key));
		}
		for (ConfigurationPropertySource source : ConfigurationPropertySources.get(environment)) {
			Object underlying = source.getUnderlyingSource();
			if (!(source instanceof IterableConfigurationPropertySource iterable)) {
				if (underlying instanceof PropertySource.StubPropertySource
						|| underlying instanceof RandomValuePropertySource) {
					continue;
				}
				return false;
			}
			boolean isCommandLine = underlying instanceof CommandLinePropertySource<?> cmd
					&& CommandLinePropertySource.COMMAND_LINE_PROPERTY_SOURCE_NAME.equals(cmd.getName());
			for (ConfigurationPropertyName name : iterable) {
				if (flywayRoot.equals(name) || flywayRoot.isAncestorOf(name)) {
					if (!isCommandLine || !allowed.contains(name)) {
						return false;
					}
				}
			}
			if (underlying instanceof EnumerablePropertySource<?> enumerable) {
				for (String rawName : enumerable.getPropertyNames()) {
					if (isRawFlywayKey(rawName) && (!isCommandLine || !expectedFlyway.containsKey(rawName))) {
						return false;
					}
				}
			}
		}
		for (Map.Entry<String, String> entry : expectedFlyway.entrySet()) {
			if (!Objects.equals(entry.getValue(), environment.getProperty(entry.getKey()))) {
				return false;
			}
		}
		String expectedUrl = expectedFlyway.get("spring.flyway.url");
		return expectedUrl == null || Objects.equals(expectedUrl, environment.getProperty("spring.datasource.url"));
	}

	private static boolean isRawFlywayKey(String key) {
		if (key == null) {
			return false;
		}
		String normalized = key.toLowerCase(Locale.ROOT).replace('_', '.').replace("-", "");
		return normalized.equals("spring.flyway")
				|| normalized.startsWith("spring.flyway.")
				|| normalized.startsWith("spring.flyway[");
	}
}
