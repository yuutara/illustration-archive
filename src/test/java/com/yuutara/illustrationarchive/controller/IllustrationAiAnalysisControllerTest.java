package com.yuutara.illustrationarchive.controller;

import com.yuutara.illustrationarchive.dto.AiAnalysisResponse;
import com.yuutara.illustrationarchive.service.AiErrorCode;
import com.yuutara.illustrationarchive.service.AiFailure;
import com.yuutara.illustrationarchive.service.IllustrationAiAnalysisService;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;

import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class IllustrationAiAnalysisControllerTest {
	private final IllustrationAiAnalysisService service = mock(IllustrationAiAnalysisService.class);
	private final org.springframework.test.web.servlet.MockMvc mvc = MockMvcBuilders
			.standaloneSetup(new IllustrationAiAnalysisController(service)).build();

	@Test
	void returnsEphemeralTranslationWithServerMediaMappings() throws Exception {
		when(service.analyze(7, false)).thenReturn(new AiAnalysisResponse(
				List.of(new AiAnalysisResponse.Page(1, "室内对话场景",
						List.of(new AiAnalysisResponse.PageText("Hello", "你好", "右上对话框")))),
				"gemini-4-hydrogen",
				List.of(new AiAnalysisResponse.Media(11, 1, "image/jpeg")),
				List.of(new AiAnalysisResponse.Media(12, 2, "video/mp4"))));
		mvc.perform(post("/api/illustrations/7/ai-analysis")).andExpect(status().isOk())
				.andExpect(header().string("Cache-Control", "no-store"))
				.andExpect(jsonPath("$.model").value("gemini-4-hydrogen"))
				.andExpect(jsonPath("$.pages[0].index").value(1))
				.andExpect(jsonPath("$.pages[0].description").value("室内对话场景"))
				.andExpect(jsonPath("$.pages[0].texts[0].source").value("Hello"))
				.andExpect(jsonPath("$.pages[0].texts[0].translation").value("你好"))
				.andExpect(jsonPath("$.pages[0].texts[0].note").value("右上对话框"))
				.andExpect(jsonPath("$.analyzedAssets[0].assetId").value(11))
				.andExpect(jsonPath("$.skippedAssets[0].assetId").value(12))
				.andExpect(jsonPath("$.attempts").value(1))
				.andExpect(jsonPath("$.fallbackUsed").value(false));
		verify(service).analyze(7, false);
	}

	@Test
	void retryWithTheFallbackModelIsAQueryParameter() throws Exception {
		when(service.analyze(7, true)).thenReturn(new AiAnalysisResponse(List.of(), "gemini-3.1-flash-lite", List.of(), List.of())
				.withAttempts(1, List.of("gemini-3.1-flash-lite"), true));
		mvc.perform(post("/api/illustrations/7/ai-analysis").param("useFallback", "true")).andExpect(status().isOk())
				.andExpect(jsonPath("$.fallbackUsed").value(true))
				.andExpect(jsonPath("$.triedModels[0]").value("gemini-3.1-flash-lite"));
	}

	@Test
	void failuresCarryTheStructuredContractNextToTheMessage() throws Exception {
		doThrow(new AiFailure(AiErrorCode.KEY_MISSING, "还没有填写 Gemini API Key。")).when(service).analyze(7, false);
		mvc.perform(post("/api/illustrations/7/ai-analysis")).andExpect(status().is(503))
				.andExpect(jsonPath("$.code").value("KEY_MISSING"))
				.andExpect(jsonPath("$.message").value("还没有填写 Gemini API Key。"))
				.andExpect(jsonPath("$.openSettings").value(true))
				.andExpect(jsonPath("$.retryable").value(false))
				.andExpect(jsonPath("$.attempts").value(0));
		doThrow(new AiFailure(AiErrorCode.AI_SAFETY_BLOCKED, "安全拦截")).when(service).analyze(7, false);
		mvc.perform(post("/api/illustrations/7/ai-analysis")).andExpect(status().is(422))
				.andExpect(jsonPath("$.code").value("AI_SAFETY_BLOCKED"))
				.andExpect(jsonPath("$.retryable").value(false))
				.andExpect(jsonPath("$.openSettings").value(false))
				.andExpect(header().string("Cache-Control", "no-store"));
	}

	@Test
	void returnsSafeMessagesForSupportedFailures() throws Exception {
		for (int code : List.of(404, 422, 429, 502, 503, 504)) {
			doThrow(new ResponseStatusException(HttpStatus.valueOf(code), "安全提示")).when(service).analyze(7, false);
			mvc.perform(post("/api/illustrations/7/ai-analysis")).andExpect(status().is(code))
					.andExpect(jsonPath("$.message").value("安全提示"))
					.andExpect(header().string("Cache-Control", "no-store"));
		}
	}
}
