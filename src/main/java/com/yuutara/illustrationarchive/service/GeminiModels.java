package com.yuutara.illustrationarchive.service;

import java.util.List;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * The models the app knows how to call, and the one rule for any other ID. A model ID goes straight into
 * {@code /v1beta/models/{id}:generateContent}, so an ID that is not checked here could reach another path.
 */
public final class GeminiModels {

	/** How a model takes its thinking setting; {@link #NONE} sends no {@code thinkingConfig} at all. */
	public enum Thinking { NONE, LEVEL, BUDGET }

	/** {@link #EXPERIMENTAL} is any ID the user typed: no known settings, so the most conservative request. */
	public enum Tier { RECOMMENDED, FALLBACK, EXPERIMENTAL }

	public record Model(String id, String displayName, Thinking thinking, String thinkingValue, boolean structuredOutput,
			Tier tier) {
	}

	public static final int MAX_ID_LENGTH = 64;
	private static final Pattern ID = Pattern.compile("[a-z0-9]+(?:[.-][a-z0-9]+)*");

	/** Updated with each release. The first entry is the default primary model. */
	public static final List<Model> CATALOG = List.of(
			new Model("gemini-4-hydrogen", "Gemini 4 Hydrogen", Thinking.LEVEL, "low", true, Tier.RECOMMENDED),
			new Model("gemini-3.1-flash-lite", "Gemini 3.1 Flash-Lite", Thinking.NONE, null, true, Tier.FALLBACK));

	private GeminiModels() {
	}

	/** Lowercase letters and digits, joined by single dots or hyphens, at most 64 characters. */
	public static boolean validId(String id) {
		return id != null && id.length() <= MAX_ID_LENGTH && ID.matcher(id).matches();
	}

	public static Optional<Model> known(String id) {
		return CATALOG.stream().filter(model -> model.id().equals(id)).findFirst();
	}

	/** Empty when the ID may not be sent: unknown while custom IDs are off, or not a valid ID at all. */
	public static Optional<Model> resolve(String id, boolean allowCustom) {
		Optional<Model> known = known(id);
		if (known.isPresent() || !allowCustom || !validId(id)) return known;
		return Optional.of(new Model(id, id, Thinking.NONE, null, true, Tier.EXPERIMENTAL));
	}
}
