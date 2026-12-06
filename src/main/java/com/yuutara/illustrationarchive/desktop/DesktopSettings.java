package com.yuutara.illustrationarchive.desktop;

import com.yuutara.illustrationarchive.service.AiModelSettings;
import com.yuutara.illustrationarchive.service.XLikeSyncReadLimit;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.Reader;
import java.io.UncheckedIOException;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.util.List;
import java.util.Properties;

/** Non-secret preferences from Settings, in {@code <home>\config\settings.properties}. Tokens and keys live elsewhere. */
@Component
@Profile(DesktopServer.PROFILE)
public class DesktopSettings implements XLikeSyncReadLimit, AiModelSettings {

	/** The choices Settings offers for "read at most this many Likes per sync". Every one fits the page budget. */
	public static final List<Integer> X_READ_LIMITS = List.of(25, 50, 100, 200);
	static final int DEFAULT_X_READ_LIMIT = 50;

	private static final String X_CLIENT_ID = "x.client-id";
	private static final String CLOSE_ACTION = "window.close-action";
	private static final String X_READ_LIMIT = "x.sync.read-limit";
	private static final String X_VERIFIED_LOGIN = "x.verified-login";
	private static final String X_VERIFIED_AT = "x.verified-at";
	private static final String X_VERIFIED_ACCOUNT = "x.verified-account";
	private static final String AI_VERIFIED_KEY = "ai.verified-key";
	private static final String AI_VERIFIED_AT = "ai.verified-at";
	private static final String AI_MODEL = "ai.model";
	private static final String AI_FALLBACK_MODEL = "ai.fallback-model";
	private static final String MOBILE_ENABLED = "mobile.enabled";
	private static final String MOBILE_ADDRESS = "mobile.address";
	private static final String MOBILE_X_INBOX_ENABLED = "mobile.x-inbox.enabled";

	private final Path file;
	private final Properties values = new Properties();

	public DesktopSettings(@Value("${" + DesktopServer.HOME_PROPERTY + "}") String home) {
		file = Path.of(home).resolve("config").resolve("settings.properties");
		if (Files.exists(file)) {
			try (Reader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
				values.load(reader);
			} catch (IOException | IllegalArgumentException unreadable) {
				throw new IllegalStateException("Cannot read " + file, unreadable);
			}
		}
	}

	public synchronized String xClientId() {
		return values.getProperty(X_CLIENT_ID, "");
	}

	public synchronized void saveXClientId(String clientId) {
		change(() -> values.setProperty(X_CLIENT_ID, clientId));
	}

	/** A value edited by hand into something Settings never offers counts as unset, so a sync never reads more by accident. */
	@Override
	public synchronized Integer reads() {
		try {
			int saved = Integer.parseInt(values.getProperty(X_READ_LIMIT, "").trim());
			return X_READ_LIMITS.contains(saved) ? saved : DEFAULT_X_READ_LIMIT;
		} catch (NumberFormatException unset) {
			return DEFAULT_X_READ_LIMIT;
		}
	}

	public synchronized void saveReads(int reads) {
		if (!X_READ_LIMITS.contains(reads)) {
			throw new IllegalArgumentException("Read limit must be one of " + X_READ_LIMITS + ".");
		}
		change(() -> values.setProperty(X_READ_LIMIT, Integer.toString(reads)));
	}

	/** The login the saved X proof is about. {@link DesktopEvidence} decides whether the proof applies. */
	synchronized String xVerifiedLogin() {
		return values.getProperty(X_VERIFIED_LOGIN);
	}

	synchronized String xVerifiedAt() {
		return values.getProperty(X_VERIFIED_AT);
	}

	/** Null when X gave no name worth showing, which does not make the sync any less real. */
	synchronized String xVerifiedAccount() {
		return values.getProperty(X_VERIFIED_ACCOUNT);
	}

	synchronized void saveXVerified(String login, String account, Instant at) {
		change(() -> {
			values.setProperty(X_VERIFIED_LOGIN, login);
			values.setProperty(X_VERIFIED_AT, at.toString());
			if (account == null) values.remove(X_VERIFIED_ACCOUNT);
			else values.setProperty(X_VERIFIED_ACCOUNT, account);
		});
	}

	synchronized void forgetXVerified() {
		change(() -> {
			values.remove(X_VERIFIED_LOGIN);
			values.remove(X_VERIFIED_AT);
			values.remove(X_VERIFIED_ACCOUNT);
		});
	}

	/** The key the saved analysis proof is about, as a fingerprint. */
	synchronized String aiVerifiedKey() {
		return values.getProperty(AI_VERIFIED_KEY);
	}

	synchronized String aiVerifiedAt() {
		return values.getProperty(AI_VERIFIED_AT);
	}

	synchronized void saveAiVerified(String key, Instant at) {
		change(() -> {
			values.setProperty(AI_VERIFIED_KEY, key);
			values.setProperty(AI_VERIFIED_AT, at.toString());
		});
	}

	synchronized void forgetAiVerified() {
		change(() -> {
			values.remove(AI_VERIFIED_KEY);
			values.remove(AI_VERIFIED_AT);
		});
	}

	/** Null until the user picks one in Settings; the launcher's {@code gemini.model} applies until then. */
	@Override
	public synchronized String aiModel() {
		return values.getProperty(AI_MODEL);
	}

	/** Null until the user saves a choice; blank means they chose no fallback. */
	@Override
	public synchronized String aiFallbackModel() {
		return values.getProperty(AI_FALLBACK_MODEL);
	}

	/** Both at once, so a request never sees a new primary with the old fallback. Callers check the IDs first. */
	public synchronized void saveAiModels(String model, String fallbackModel) {
		change(() -> {
			values.setProperty(AI_MODEL, model);
			values.setProperty(AI_FALLBACK_MODEL, fallbackModel == null ? "" : fallbackModel);
		});
	}

	/** Off unless the user turned it on: the app is loopback-only by default. */
	public synchronized boolean mobileEnabled() {
		return Boolean.parseBoolean(values.getProperty(MOBILE_ENABLED, "false").trim());
	}

	public synchronized void saveMobileEnabled(boolean enabled) {
		change(() -> values.setProperty(MOBILE_ENABLED, Boolean.toString(enabled)));
	}

	/** Off unless the user explicitly enables X Likes inbox triage from Desktop Settings. */
	public synchronized boolean mobileXInboxEnabled() {
		return Boolean.parseBoolean(values.getProperty(MOBILE_X_INBOX_ENABLED, "false").trim());
	}

	public synchronized void saveMobileXInboxEnabled(boolean enabled) {
		change(() -> values.setProperty(MOBILE_X_INBOX_ENABLED, Boolean.toString(enabled)));
	}

	/** The one LAN address the user authorized, so a restart restores exactly that address instead of the first. */
	public synchronized String mobileAddress() {
		return values.getProperty(MOBILE_ADDRESS, "").trim();
	}

	public synchronized void saveMobileAddress(String address) {
		String normalized = address == null ? "" : address.trim();
		change(() -> {
			if (normalized.isEmpty()) {
				values.remove(MOBILE_ADDRESS);
			} else {
				values.setProperty(MOBILE_ADDRESS, normalized);
			}
		});
	}

	public synchronized CloseAction closeAction() {
		return CloseAction.stored(values.getProperty(CLOSE_ACTION));
	}

	public synchronized void saveCloseAction(CloseAction action) {
		change(() -> values.setProperty(CLOSE_ACTION, action.stored()));
	}

	/** What the page reads back must be what is on disk, so a value that could not be saved does not stay in memory. */
	private void change(Runnable edit) {
		Properties before = new Properties();
		before.putAll(values);
		edit.run();
		values.remove("proxy.address");
		try {
			write();
		} catch (UncheckedIOException failed) {
			values.clear();
			values.putAll(before);
			throw failed;
		}
	}

	private void write() {
		try {
			Files.createDirectories(file.getParent());
			Path temporary = Files.createTempFile(file.getParent(), ".settings-", ".tmp");
			try {
				try (Writer writer = Files.newBufferedWriter(temporary, StandardCharsets.UTF_8)) {
					values.store(writer, "Illustration Archive settings");
				}
				Files.move(temporary, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
			} finally {
				Files.deleteIfExists(temporary);
			}
		} catch (IOException e) {
			throw new UncheckedIOException("Cannot save settings.", e);
		}
	}
}
