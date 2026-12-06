package com.yuutara.illustrationarchive.service;

/**
 * The models the user picked in desktop Settings. Read on every analysis, so a change takes effect without a restart.
 * Server mode has none and uses {@code gemini.model} / {@code gemini.fallback-model}.
 */
public interface AiModelSettings {

	AiModelSettings NONE = () -> new Choice(null, null);

	/**
	 * One saved pair, read at once: reading the two models separately could pair a new primary with an old fallback.
	 *
	 * @param model null or blank keeps the configured primary model
	 * @param fallbackModel null keeps the configured fallback; blank means the user chose no fallback
	 */
	record Choice(String model, String fallbackModel) {
	}

	Choice aiModels();
}
