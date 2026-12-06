package com.yuutara.illustrationarchive.dto;

import java.util.List;

/**
 * Ephemeral translation; media mappings are supplied by the archive, never by the model.
 *
 * @param model the model version Google reports, or the requested ID when it reports none
 * @param attempts requests sent for this result, retries and fallback included (each one may be billed)
 * @param triedModels model IDs in the order they were tried
 * @param fallbackUsed the answer came from the fallback model
 */
public record AiAnalysisResponse(List<Page> pages, String model,
		List<Media> analyzedAssets, List<Media> skippedAssets, int attempts, List<String> triedModels, boolean fallbackUsed) {
	public record Page(int index, String description, List<PageText> texts) { }
	public record PageText(String source, String translation, String note) { }
	public record Media(long assetId, int position, String mimeType) { }

	public AiAnalysisResponse(List<Page> pages, String model, List<Media> analyzedAssets, List<Media> skippedAssets) {
		this(pages, model, analyzedAssets, skippedAssets, 1, List.of(), false);
	}

	public AiAnalysisResponse withAttempts(int attempts, List<String> triedModels, boolean fallbackUsed) {
		return new AiAnalysisResponse(pages, model, analyzedAssets, skippedAssets, attempts, List.copyOf(triedModels), fallbackUsed);
	}
}
