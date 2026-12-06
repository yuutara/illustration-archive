package com.yuutara.illustrationarchive.service;

/**
 * The models the user picked in desktop Settings. Read on every analysis, so a change takes effect without a restart.
 * Server mode has none and uses {@code gemini.model} / {@code gemini.fallback-model}.
 */
public interface AiModelSettings {

	AiModelSettings NONE = new AiModelSettings() {
		@Override
		public String aiModel() {
			return null;
		}

		@Override
		public String aiFallbackModel() {
			return null;
		}
	};

	/** Null or blank keeps the configured primary model. */
	String aiModel();

	/** Null keeps the configured fallback; blank means the user chose no fallback. */
	String aiFallbackModel();
}
