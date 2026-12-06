package com.yuutara.illustrationarchive.service;

import com.sun.net.httpserver.HttpServer;
import com.yuutara.illustrationarchive.dto.AiAnalysisResponse.Media;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;

import java.io.ByteArrayOutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Flow;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class GeminiClientTest {
	private static final String MODEL = "gemini-4-hydrogen";
	private static final String LITE_MODEL = "gemini-3.1-flash-lite";
	private static final String IMAGE = "data:image/jpeg;base64,AQ==";
	private static final String BASE = "https://generativelanguage.googleapis.com";
	private final HttpClient http = mock(HttpClient.class);
	private final ObjectMapper mapper = new ObjectMapper();
	private final List<java.time.Duration> sleeps = new java.util.ArrayList<>();
	private final GeminiClient client = client(true, "test-only-key", MODEL, 90);
	private final List<Media> media = List.of(new Media(11, 1, "image/png"));
	private final Logger logger = (Logger) LoggerFactory.getLogger(GeminiClient.class);
	private final ListAppender<ILoggingEvent> capturedLogs = new ListAppender<>();
	private Level previousLevel;
	private boolean previousAdditive;
	private static final String RESULT = """
			{"pages":[{"index":1,"description":"无法读清对白","texts":[]}]}
			""";

	@BeforeEach
	void captureLogs() {
		previousLevel = logger.getLevel();
		previousAdditive = logger.isAdditive();
		logger.setLevel(Level.WARN);
		logger.setAdditive(false);
		capturedLogs.start();
		logger.addAppender(capturedLogs);
	}

	@AfterEach
	void detachLogs() {
		logger.detachAppender(capturedLogs);
		capturedLogs.stop();
		logger.setLevel(previousLevel);
		logger.setAdditive(previousAdditive);
	}

	private GeminiClient client(boolean enabled, String key, String model, int timeoutSeconds) {
		return client(enabled, () -> key, model, "", false, timeoutSeconds);
	}

	/** Retries wait on {@link #sleeps}, not the clock, so a retried branch costs no real time. */
	private GeminiClient client(boolean enabled, java.util.function.Supplier<String> key, String model, String fallback,
			boolean allowCustom, int timeoutSeconds) {
		return new GeminiClient(() -> http, mapper, enabled, key, model, fallback, allowCustom, timeoutSeconds, 2, BASE,
				System::nanoTime, sleeps::add);
	}

	@SuppressWarnings("unchecked")
	private void reply(int status, String body) {
		HttpResponse<String> response = mock(HttpResponse.class);
		when(response.statusCode()).thenReturn(status);
		when(response.body()).thenReturn(body);
		when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
				.thenReturn(CompletableFuture.completedFuture(response));
	}

	private String envelope(String result) {
		return mapper.writeValueAsString(java.util.Map.of("modelVersion", MODEL + "-001", "candidates", List.of(
				java.util.Map.of("finishReason", "STOP", "content", java.util.Map.of("parts", List.of(java.util.Map.of("text", result)))))));
	}

	@Test
	void requestUsesGeminiRestOrderedInlineImagesJsonSchemaAndBackendKey() {
		var twoPages = (tools.jackson.databind.node.ObjectNode) mapper.readTree(RESULT);
		twoPages.set("pages", mapper.valueToTree(List.of(java.util.Map.of("index", 1, "description", "图1", "texts", List.of()),
				java.util.Map.of("index", 2, "description", "图2", "texts", List.of()))));
		reply(200, envelope(twoPages.toString()));
		var skipped = List.of(new Media(12, 2, "video/mp4"));
		var inputs = List.of(media.get(0), new Media(13, 3, "image/png"));
		var result = client.analyze(List.of(IMAGE, "data:image/jpeg;base64,Ag=="), inputs, skipped);
		assertEquals(2, result.pages().size());
		assertEquals(inputs, result.analyzedAssets());
		assertEquals(skipped, result.skippedAssets());
		assertEquals(MODEL + "-001", result.model());
		verify(http).sendAsync(argThat(request -> {
			assertEquals("https://generativelanguage.googleapis.com/v1beta/models/" + MODEL + ":generateContent", request.uri().toString());
			assertEquals("POST", request.method());
			assertEquals("test-only-key", request.headers().firstValue("x-goog-api-key").orElseThrow());
			assertNull(request.uri().getQuery());
			assertTrue(request.headers().firstValue("Authorization").isEmpty());
			var timeout = request.timeout().orElseThrow();
			assertTrue(timeout.compareTo(java.time.Duration.ofSeconds(89)) > 0 && timeout.compareTo(java.time.Duration.ofSeconds(90)) <= 0,
					"the first attempt gets what is left of the shared 90 s");
			var json = mapper.readTree(body(request));
			assertEquals(3, json.size());
			var generationConfig = json.path("generationConfig");
			assertEquals(3000, generationConfig.path("maxOutputTokens").asInt());
			assertEquals("low", generationConfig.path("thinkingConfig").path("thinkingLevel").asText(),
					"Default Hydrogen sends explicit low thinkingLevel");
			assertFalse(generationConfig.has("responseFormat"), "Do not send the rejected responseFormat.text.mimeType path");
			assertEquals("application/json", generationConfig.path("responseMimeType").asText());
			var schema = generationConfig.path("responseSchema");
			assertEquals("object", schema.path("type").asText());
			assertEquals(mapper.valueToTree(List.of("pages")), schema.path("required"));
			assertEquals(1, schema.path("properties").size());
			assertTrue(schema.findValues("additionalProperties").isEmpty(), "No additionalProperties at any schema depth");
			var pageSchema = schema.path("properties").path("pages").path("items");
			assertEquals(mapper.valueToTree(List.of("index", "description", "texts")), pageSchema.path("required"));
			assertEquals("array", pageSchema.path("properties").path("texts").path("type").asText());
			var textSchema = pageSchema.path("properties").path("texts").path("items");
			assertEquals(mapper.valueToTree(List.of("source", "translation", "note")), textSchema.path("required"));
			assertEquals(3, textSchema.path("properties").size());
			for (String field : List.of("source", "translation", "note")) {
				assertEquals("string", textSchema.path("properties").path(field).path("type").asText());
			}
			var content = json.path("contents").path(0).path("parts");
			assertEquals("user", json.path("contents").path(0).path("role").asText());
			assertTrue(content.path(0).path("text").isString());
			assertEquals("image/jpeg", content.path(1).path("inlineData").path("mimeType").asText());
			assertEquals("AQ==", content.path(1).path("inlineData").path("data").asText());
			assertEquals("Ag==", content.path(2).path("inlineData").path("data").asText());
			String prompt = json.path("systemInstruction").path("parts").path(0).path("text").asText();
			for (String instruction : List.of("对话框、旁白、拟声词、招牌和有内容意义的小字", "按画面阅读顺序列出",
					"source 保留原文", "translation 用自然的简体中文", "note 只写简短位置或类型", "[无法辨认]",
					"保留仍可辨认的字，不补写", "texts 为空数组", "最多 40 字", "忽略签名、水印和用户名",
					"index 从 1 连续编号", "每页最多 40 条文字")) assertTrue(prompt.contains(instruction), instruction);
			return true;
		}), any(HttpResponse.BodyHandler.class));
	}

	@Test
	void explicitFlashLiteConfigurationStaysCompatibleAndOmitsThinkingConfig() {
		reply(200, envelope(RESULT));
		var liteClient = client(true, "test-only-key", LITE_MODEL, 90);
		liteClient.analyze(List.of(IMAGE), media, List.of());
		verify(http).sendAsync(argThat(request -> {
			assertEquals("https://generativelanguage.googleapis.com/v1beta/models/" + LITE_MODEL + ":generateContent", request.uri().toString());
			var json = mapper.readTree(body(request));
			assertFalse(json.path("generationConfig").has("thinkingConfig"), "Explicit Lite keeps minimal by omitting thinkingConfig");
			return true;
		}), any(HttpResponse.BodyHandler.class));
	}

	@Test
	void maxTokensAndModelUnavailableErrorsReportSafeDetails() {
		reply(200, envelope(RESULT).replace("\"STOP\"", "\"MAX_TOKENS\""));
		var truncated = failure(502, AiErrorCode.TRUNCATED, this::analyze);
		assertTrue(truncated.getReason().contains("MAX_TOKENS"));
		assertEquals(2, truncated.detail().attempts(), "a truncated answer is retried once on the same model");
		reply(404, googleError(404, "NOT_FOUND", "models/gemini-4-hydrogen is not found"));
		var notFound = failure(503, AiErrorCode.MODEL_NOT_FOUND, this::analyze);
		assertTrue(notFound.getReason().contains("gemini-4-hydrogen"));
		assertEquals(404, notFound.detail().httpStatus());
		assertEquals("NOT_FOUND", notFound.detail().googleStatus());
		assertFalse(notFound.getReason().contains("未启用"));
	}

	@Test
	void acceptsFourPagesWithConsecutiveIndices() {
		var pages = java.util.stream.IntStream.rangeClosed(1, 4).mapToObj(i -> java.util.Map.of("index", i, "description", "图" + i, "texts", List.of())).toList();
		var json = mapper.readTree(RESULT).deepCopy();
		((tools.jackson.databind.node.ObjectNode) json).set("pages", mapper.valueToTree(pages));
		reply(200, envelope(json.toString()));
		String largestJpeg = "data:image/jpeg;base64," + "A".repeat(4 * 1024 * 1024);
		assertEquals(4, client.analyze(List.of(largestJpeg, largestJpeg, largestJpeg, largestJpeg),
				List.of(media.get(0), media.get(0), media.get(0), media.get(0)), List.of()).pages().size());
		verify(http).sendAsync(argThat(request -> {
			assertTrue(request.bodyPublisher().orElseThrow().contentLength() < 20_000_000,
					"Four processed JPEGs at the 3 MiB cap must fit the inline request limit");
			return true;
		}), any(HttpResponse.BodyHandler.class));
	}

	@Test
	void rejectsAnOversizedSerializedInlineRequestBeforeNetwork() {
		String image = "data:image/jpeg;base64," + "A".repeat(20_000_000);
		assertTrue(failure(422, AiErrorCode.TOO_LARGE, () -> client.analyze(List.of(image), media, List.of())).getReason().contains("较小版本"));
		verifyNoInteractions(http);
	}

	@Test
	void preservesTextReadingOrderOriginalTranslationNotesAndEmptyPages() {
		var entries = List.of(java.util.Map.of("source", "こんにちは！", "translation", "你好！", "note", "右上对话框"),
				java.util.Map.of("source", "[无法辨认]", "translation", "[无法辨认]", "note", "左侧旁白模糊"));
		var json = (tools.jackson.databind.node.ObjectNode) mapper.readTree(RESULT);
		json.set("pages", mapper.valueToTree(List.of(java.util.Map.of("index", 1, "description", "交谈", "texts", entries),
				java.util.Map.of("index", 2, "description", "无文字画面", "texts", List.of()))));
		reply(200, envelope(json.toString()));
		var pages = client.analyze(List.of(IMAGE, IMAGE), List.of(media.get(0), new Media(13, 3, "image/jpeg")), List.of()).pages();
		assertEquals(2, pages.get(0).texts().size());
		assertEquals("こんにちは！", pages.get(0).texts().get(0).source());
		assertEquals("你好！", pages.get(0).texts().get(0).translation());
		assertEquals("右上对话框", pages.get(0).texts().get(0).note());
		assertEquals("[无法辨认]", pages.get(0).texts().get(1).source());
		assertEquals("[无法辨认]", pages.get(0).texts().get(1).translation());
		assertEquals("左侧旁白模糊", pages.get(0).texts().get(1).note());
		assertTrue(pages.get(1).texts().isEmpty());
	}

	@Test
	void rejectsMissingMalformedOrExcessivePageTexts() {
		String entry = "{\"source\":\"Hello\",\"translation\":\"你好\",\"note\":\"右上对话框\"}";
		for (String texts : List.of("null", "{}", "[null]", "[\"Hello\"]", "[{\"source\":\"Hello\",\"translation\":\"你好\"}]",
				"[" + entry.replace("\"Hello\"", "22") + "]", "[" + entry.replace("\"你好\"", "null") + "]",
				"[" + entry.replace("\"右上对话框\"", "[]") + "]", "[" + entry.replace("\"Hello\"", "\"" + "a".repeat(2001) + "\"") + "]",
				"[" + entry.replace("\"你好\"", "\"" + "中".repeat(2001) + "\"") + "]",
				"[" + entry.replace("\"右上对话框\"", "\"" + "位".repeat(201) + "\"") + "]",
				"[" + entry.replace("}", ",\"extra\":true}") + "]", "[" + String.join(",", java.util.Collections.nCopies(41, entry)) + "]")) {
			reply(200, envelope(RESULT.replace("\"texts\":[]", "\"texts\":" + texts)));
			status(502, this::analyze);
		}
		reply(200, envelope(RESULT.replace(",\"texts\":[]", "")));
		status(502, this::analyze);
	}

	@Test
	void rejectsDisabledMissingKeyUnsupportedModelAndInvalidTimeoutWithoutRequest() {
		assertEquals(AiErrorCode.AI_DISABLED, failure(503, null, client(false, "key", MODEL, 90)::checkAvailable).code());
		assertEquals(AiErrorCode.KEY_MISSING, failure(503, null, client(true, "", MODEL, 90)::checkAvailable).code());
		assertEquals(AiErrorCode.MODEL_NOT_ALLOWED,
				failure(503, null, client(true, "key", "gemini-3.1-pro-preview", 90)::checkAvailable).code());
		assertEquals(AiErrorCode.AI_DISABLED, failure(503, null, client(true, "key", MODEL, 0)::checkAvailable).code());
		verifyNoInteractions(http);
	}

	@Test
	void disabledClientOrInvalidConfigReturns503WithoutReadingUnreadableCredentialFile(@TempDir Path credentialDirectory) {
		var keys = new GeminiKeyStore("", credentialDirectory.toString());
		for (var disabledOrMisconfigured : List.of(
				new GeminiClient(mapper, false, keys, MODEL, "", false, 90, 2, "http://127.0.0.1:1"),
				client(false, keys::apiKey, MODEL, "", false, 90),
				client(true, keys::apiKey, "gemini-3.1-pro-preview", "", false, 90),
				client(true, keys::apiKey, MODEL, "../files", true, 90),
				client(true, keys::apiKey, MODEL, "", false, 0))) {
			status(503, disabledOrMisconfigured::checkAvailable);
			status(503, () -> disabledOrMisconfigured.analyze(List.of(IMAGE), media, List.of()));
		}
		verifyNoInteractions(http);
	}

	@Test
	void mapsHttpFailuresAndErrorInside200WithoutLeakingUpstreamBody() {
		var expected = new java.util.LinkedHashMap<Integer, AiErrorCode>();
		expected.put(400, AiErrorCode.KEY_REJECTED);
		expected.put(401, AiErrorCode.KEY_REJECTED);
		expected.put(403, AiErrorCode.KEY_REJECTED);
		expected.put(429, AiErrorCode.RATE_LIMITED);
		expected.put(404, AiErrorCode.MODEL_NOT_FOUND);
		expected.put(500, AiErrorCode.UPSTREAM_OVERLOADED);
		expected.put(502, AiErrorCode.UPSTREAM_ERROR);
		expected.put(503, AiErrorCode.UPSTREAM_OVERLOADED);
		expected.put(504, AiErrorCode.TIMEOUT);
		for (var entry : expected.entrySet()) {
			int code = entry.getKey();
			int status = entry.getValue().httpStatus();
			reply(code, "SECRET upstream body");
			var failure = failure(status, entry.getValue(), this::analyze);
			assertFalse(failure.getReason().contains("SECRET"));
			assertEquals(code, failure.detail().httpStatus());
			reply(200, "{\"error\":{\"code\":" + code + ",\"message\":\"SECRET\"}}");
			failure(status, entry.getValue(), this::analyze);
		}
	}

	@Test
	void readsGoogleErrorDetailsToTellKeyLocationQuotaRateAndModelApart() {
		String keyInvalid = googleError(400, "INVALID_ARGUMENT", "API key not valid. Please pass a valid API key.",
				"{\"@type\":\"type.googleapis.com/google.rpc.ErrorInfo\",\"reason\":\"API_KEY_INVALID\",\"domain\":\"googleapis.com\"}");
		reply(400, keyInvalid);
		var key = failure(502, AiErrorCode.KEY_REJECTED, this::analyze);
		assertEquals("API_KEY_INVALID", key.detail().googleReason());
		assertTrue(key.getReason().contains("到设置检查"));

		reply(400, googleError(400, "FAILED_PRECONDITION", "User location is not supported for the API use."));
		failure(502, AiErrorCode.LOCATION_UNSUPPORTED, this::analyze);

		reply(400, googleError(400, "INVALID_ARGUMENT", "Thinking level is not supported for this model."));
		failure(503, AiErrorCode.MODEL_NOT_FOUND, this::analyze);

		for (String daily : List.of(
				googleError(429, "RESOURCE_EXHAUSTED", "Quota exceeded",
						"{\"@type\":\"type.googleapis.com/google.rpc.QuotaFailure\",\"violations\":[{\"quotaMetric\":\"generativelanguage.googleapis.com/generate_content_free_tier_requests\",\"quotaId\":\"GenerateRequestsPerDayPerProjectPerModel-FreeTier\",\"quotaValue\":\"250\"}]}",
						"{\"@type\":\"type.googleapis.com/google.rpc.RetryInfo\",\"retryDelay\":\"2s\"}"),
				googleError(429, "RESOURCE_EXHAUSTED", "Quota exceeded for metric: x, limit: 0, model: gemini-4-hydrogen"))) {
			clearInvocations(http);
			reply(429, daily);
			var quota = failure(429, AiErrorCode.QUOTA_DAILY, this::analyze);
			assertEquals(1, quota.detail().attempts(), "a used-up daily quota is not retried on the same model");
			assertFalse(AiErrorCode.QUOTA_DAILY.retryable());
		}
		assertEquals("GenerateRequestsPerDayPerProjectPerModel-FreeTier", failureFor(429, googleError(429, "RESOURCE_EXHAUSTED", "Quota exceeded",
				"{\"@type\":\"type.googleapis.com/google.rpc.QuotaFailure\",\"violations\":[{\"quotaId\":\"GenerateRequestsPerDayPerProjectPerModel-FreeTier\"}]}"))
				.detail().googleReason());
		assertTrue(sleeps.isEmpty());
	}

	@Test
	void aShortRateLimitHintIsWaitedOnceAndALongOneIsNot() {
		String shortHint = googleError(429, "RESOURCE_EXHAUSTED", "Rate limited",
				"{\"@type\":\"type.googleapis.com/google.rpc.RetryInfo\",\"retryDelay\":\"3.5s\"}");
		reply(429, shortHint);
		var limited = failure(429, AiErrorCode.RATE_LIMITED, this::analyze);
		assertEquals(List.of(java.time.Duration.ofMillis(3500)), sleeps);
		assertEquals(2, limited.detail().attempts());
		assertEquals(java.time.Duration.ofMillis(3500), limited.detail().retryAfter());
		assertTrue(limited.getReason().contains("4 秒"));

		sleeps.clear();
		reply(429, googleError(429, "RESOURCE_EXHAUSTED", "Rate limited",
				"{\"@type\":\"type.googleapis.com/google.rpc.RetryInfo\",\"retryDelay\":\"30s\"}"));
		assertEquals(1, failure(429, AiErrorCode.RATE_LIMITED, this::analyze).detail().attempts());
		assertTrue(sleeps.isEmpty());
	}

	@Test
	void anOverloadedModelIsRetriedTwiceWithJitteredExponentialDelays() {
		reply(503, googleError(503, "UNAVAILABLE", "The model is overloaded. Please try again later."));
		var overloaded = failure(503, AiErrorCode.UPSTREAM_OVERLOADED, this::analyze);
		assertEquals(3, overloaded.detail().attempts());
		assertEquals(2, sleeps.size());
		assertTrue(sleeps.get(0).toMillis() >= 1000 && sleeps.get(0).toMillis() <= 1500, sleeps.toString());
		// Spring's jitter grows with the multiplier: the second delay is 2 s ± 1 s, never below the first interval.
		assertTrue(sleeps.get(1).toMillis() >= 1000 && sleeps.get(1).toMillis() < 3000, sleeps.toString());
		assertTrue(overloaded.getReason().contains("繁忙"));
		assertFalse(overloaded.getReason().contains("API Key"));
		verify(http, times(3)).sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class));
	}

	@Test
	void customModelIdsAreCheckedBeforeTheyCanReachTheRequestPath() {
		for (String hostile : List.of("../v1beta/files", "gemini-4-hydrogen:generateContent?alt=sse", "Gemini-4", "a..b", "-a", "a-",
				".a", "a/b", "a b", "a%2fb", "a\nb", "ｇemini", "x".repeat(65))) {
			assertEquals(AiErrorCode.MODEL_NOT_ALLOWED,
					failure(503, null, () -> client(true, () -> "key", hostile, "", true, 90).checkAvailable()).code(), hostile);
			assertEquals(AiErrorCode.MODEL_NOT_ALLOWED,
					failure(503, null, () -> client(true, () -> "key", MODEL, hostile, true, 90).checkAvailable()).code(), hostile);
			assertThrows(IllegalArgumentException.class, () -> client.allowedModel(hostile), hostile);
		}
		assertEquals(AiErrorCode.MODEL_NOT_ALLOWED, failure(503, null,
				() -> client(true, () -> "key", "gemini-9-test.preview-1", "", false, 90).checkAvailable()).code(),
				"a valid but unknown ID needs custom models switched on");
		verifyNoInteractions(http);

		String custom = "gemini-9-test.preview-1";
		assertEquals(GeminiModels.Tier.EXPERIMENTAL, GeminiModels.resolve("a".repeat(64), true).orElseThrow().tier());
		reply(200, envelope(RESULT));
		client(true, () -> "test-only-key", custom, "", true, 90).analyze(List.of(IMAGE), media, List.of());
		verify(http).sendAsync(argThat(request -> {
			assertEquals(BASE + "/v1beta/models/" + custom + ":generateContent", request.uri().toString());
			var config = mapper.readTree(body(request)).path("generationConfig");
			assertFalse(config.has("thinkingConfig"), "an experimental model gets no thinking parameter");
			assertEquals("application/json", config.path("responseMimeType").asText());
			return true;
		}), any(HttpResponse.BodyHandler.class));
	}

	@Test
	void rejectsInvalidJsonMissingFieldsWrongTypesPageCountIndicesAndExtraFields() {
		for (String invalid : List.of("not json", "null", "{}", RESULT + " {}", RESULT.replace("\"index\":1", "\"index\":2"),
				RESULT.replace("\"index\":1", "\"index\":1.0"), RESULT.replace("\"texts\":[]", "\"texts\":null"),
				RESULT.replace("\"description\":\"无法读清对白\"", "\"description\":22"),
				RESULT.replace("}", ",\"summary\":\"摘要\"}"))) {
			reply(200, envelope(invalid)); status(502, this::analyze);
		}
		reply(200, "not json"); status(502, this::analyze);
		reply(200, envelope(RESULT).replace("\"STOP\"", "\"MAX_TOKENS\"")); status(502, this::analyze);
		reply(200, envelope(RESULT));
		status(502, () -> client.analyze(List.of(IMAGE, IMAGE), List.of(media.get(0), media.get(0)), List.of()));
	}

	@Test
	void safetyBlocksMissingCandidatesEmptyPartsAndMissingFinishReasonFailSafely() {
		for (String response : List.of("null", "{}", "{\"candidates\":[]}",
				"{\"candidates\":[{\"finishReason\":\"STOP\",\"content\":{\"parts\":[]}}]}",
				envelope(RESULT).replace("\"STOP\"", "\"OTHER\""),
				"{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"{}\"}]}}]}")) {
			reply(200, response);
			failure(502, AiErrorCode.INVALID_RESULT, this::analyze);
		}
	}

	@Test
	void safetyBlocksAreTheirOwnFailureAndAreNeitherRetriedNorSentToTheFallback() {
		var withFallback = client(true, () -> "test-only-key", MODEL, LITE_MODEL, false, 90);
		var cases = new java.util.ArrayList<java.util.Map.Entry<String, String>>();
		for (String reason : List.of("SAFETY", "IMAGE_SAFETY", "PROHIBITED_CONTENT", "RECITATION", "BLOCKLIST", "SPII",
				"IMAGE_PROHIBITED_CONTENT", "IMAGE_RECITATION", "ESCALATION", "PUP_LIMITED_DISABLED")) {
			cases.add(java.util.Map.entry(reason, envelope(RESULT).replace("\"STOP\"", "\"" + reason + "\"")));
		}
		for (String reason : List.of("SAFETY", "IMAGE_SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "OTHER")) {
			cases.add(java.util.Map.entry(reason, "{\"promptFeedback\":{\"blockReason\":\"" + reason + "\"}}"));
		}
		for (var safetyCase : cases) {
			String reason = safetyCase.getKey();
			for (String response : List.of(safetyCase.getValue())) {
				clearInvocations(http);
				capturedLogs.list.clear();
				reply(200, response);
				var blocked = failure(422, AiErrorCode.AI_SAFETY_BLOCKED, () -> withFallback.analyze(List.of(IMAGE), media, List.of()));
				assertEquals(1, blocked.detail().attempts());
				assertEquals(List.of(MODEL), blocked.detail().triedModels());
				assertEquals(reason, blocked.detail().googleReason());
				assertTrue(blocked.getReason().contains(reason) && blocked.getReason().contains("安全策略"));
				assertFalse(blocked.getReason().contains("API Key 无效"));
				verify(http, times(1)).sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class));
				assertTrue(onlyLog().contains(response.contains("promptFeedback")
						? "promptBlockReason=" + reason : "finishReason=" + reason), onlyLog());
			}
		}
		assertTrue(sleeps.isEmpty());
	}

	@Test
	void eachValidationRuleThatFailsIsNamedInTheLog() {
		var rules = new java.util.LinkedHashMap<String, String>();
		rules.put("page-count", envelope(RESULT.replace("{\"pages\":[", "{\"pages\":[{\"index\":2,\"description\":\"\",\"texts\":[]},")));
		rules.put("page-index", envelope(RESULT.replace("\"index\":1", "\"index\":2")));
		rules.put("root-fields", envelope(RESULT.replace("}", ",\"summary\":\"摘要\"}")));
		rules.put("texts-count", envelope(RESULT.replace("\"texts\":[]", "\"texts\":["
				+ String.join(",", java.util.Collections.nCopies(41, "{\"source\":\"a\",\"translation\":\"b\",\"note\":\"\"}")) + "]")));
		rules.put("result-json", envelope("not json"));
		rules.put("response-json", "not json");
		for (var rule : rules.entrySet()) {
			capturedLogs.list.clear();
			reply(200, rule.getValue());
			var invalid = failure(502, AiErrorCode.INVALID_RESULT, this::analyze);
			assertEquals(2, invalid.detail().attempts(), "an invalid result is retried once");
			assertEquals(2, capturedLogs.list.size());
			for (var event : capturedLogs.list) {
				assertTrue(event.getFormattedMessage().contains("validationRule=" + rule.getKey()), event.getFormattedMessage());
				assertTrue(event.getFormattedMessage().contains("model=" + MODEL));
			}
			assertEquals("attempt=1", attemptOf(capturedLogs.list.get(0).getFormattedMessage()));
			assertEquals("attempt=2", attemptOf(capturedLogs.list.get(1).getFormattedMessage()));
		}
	}

	@Test
	void joinsFinalTextPartsWithoutExposingThoughtsAndKeepsConfiguredModelWhenVersionAbsent() {
		int split = RESULT.length() / 2;
		String response = mapper.writeValueAsString(java.util.Map.of("candidates", List.of(java.util.Map.of(
				"finishReason", "STOP", "content", java.util.Map.of("parts", List.of(
						java.util.Map.of("thought", true, "text", "private reasoning"),
						java.util.Map.of("text", RESULT.substring(0, split)),
						java.util.Map.of("text", RESULT.substring(split))))))));
		reply(200, response);
		var result = client.analyze(List.of(IMAGE), media, List.of());
		assertEquals("无法读清对白", result.pages().get(0).description());
		assertEquals(MODEL, result.model());
	}

	@Test
	void networkAndHttpTimeoutFailuresAreSafe() {
		for (var error : List.of(new java.io.IOException("secret"), new HttpTimeoutException("timeout"))) {
			when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
					.thenReturn(CompletableFuture.failedFuture(error));
			var failure = status(error instanceof HttpTimeoutException ? 504 : 502, this::analyze);
			assertNull(failure.getCause(), "the raw exception can carry the key or request data");
		}
	}

	@Test
	void fullBodyDeadlineCancelsUnfinishedRequest() {
		var pending = new CompletableFuture<HttpResponse<String>>();
		when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenReturn(pending);
		var shortClient = client(true, "key", MODEL, 1);
		assertNull(failure(504, AiErrorCode.TIMEOUT, () -> shortClient.analyze(List.of(IMAGE), media, List.of())).getCause());
		assertTrue(pending.isCancelled());
	}

	@Test
	void logsStandardGoogleErrorFieldsWhileKeepingBrowserMessageFriendly() {
		String error = googleError(400, "INVALID_ARGUMENT", "Unknown name responseFormat at generation_config");
		reply(400, error);
		var failure = failure(503, AiErrorCode.MODEL_NOT_FOUND, this::analyze);
		String logged = onlyLog();
		assertTrue(logged.contains("httpStatus=400"));
		assertTrue(logged.contains("google.error.code=400"));
		assertTrue(logged.contains("google.error.status=INVALID_ARGUMENT"));
		assertTrue(logged.contains("google.error.messageMatch=model-parameter"), logged);
		assertFalse(logged.contains("responseFormat"), "Google's own words are never logged");
		assertTrue(logged.contains("model=" + MODEL + " attempt=1"));
		assertTrue(logged.contains("latencyMs="));
		assertFalse(failure.getReason().contains("responseFormat"));
		assertNull(capturedLogs.list.get(0).getThrowableProxy());
	}

	@Test
	void errorInside200LogsActualHttpStatusAndGoogleCodeSeparately() {
		reply(200, googleError(429, "RESOURCE_EXHAUSTED", "Quota exhausted"));
		status(429, this::analyze);
		assertTrue(onlyLog().contains("httpStatus=200 google.error.code=429"));
		assertTrue(onlyLog().contains("google.error.status=RESOURCE_EXHAUSTED"));
	}

	@Test
	void aMalformedBodyIsDescribedByItsShapeAndLengthOnly() {
		String body = "Bad gateway\r\nfor test-only-key " + "timeout ".repeat(200);
		reply(502, body);
		status(502, this::analyze);
		String logged = onlyLog();
		assertTrue(logged.contains("httpStatus=502 responseShape=text responseChars=" + body.length()), logged);
		assertFalse(logged.contains("Bad gateway"));
		assertFalse(logged.contains("test-only-key"));
		assertFalse(logged.contains("\n"));
		for (var shape : java.util.Map.of("<html>proxy</html>", "markup", "{\"oops\":1}", "json-object", " ", "empty").entrySet()) {
			capturedLogs.list.clear();
			reply(502, shape.getKey());
			status(502, this::analyze);
			assertTrue(onlyLog().contains("responseShape=" + shape.getValue()), onlyLog());
		}
	}

	@Test
	void noTextGoogleSendsBackReachesTheLogHoweverItIsSplitOrEncoded() {
		// Redaction cannot catch these: the sent key split over two lines, in pieces, and an image fragment.
		String key = "test-only-key";
		var echoes = List.of("Authorization: Bearer other-secret", "x-goog-api-key: other-secret", "GEMINI_API_KEY=other-secret",
				"data:image/jpeg;base64,AQ==", "inlineData: other-image", "Image bytes AQ== and " + "Ab9/".repeat(100),
				"Rejected test-only-\nkey", "Rejected test-on ly-key", "part one test-o, part two nly-key",
				"Key AIzaSyFAKE0123456789abcdefghijklmnopq denied", "/9j/4AAQSkZJRgABAQ fragment");
		for (String echo : echoes) {
			for (int status : List.of(400, 403, 404, 429, 503)) {
				capturedLogs.list.clear();
				reply(status, googleError(status, "INVALID_ARGUMENT", echo));
				assertThrows(AiFailure.class, this::analyze);
				for (var event : capturedLogs.list) {
					String logged = event.getFormattedMessage();
					for (String piece : List.of("test-o", "ly-key", "other-secret", "AQ==", "Ab9/", "AIzaSy", "/9j/4AAQ", "Rejected",
							"Bearer", "inlineData", "fragment", key)) {
						assertFalse(logged.contains(piece), piece + " in " + logged);
					}
					assertFalse(logged.contains("\n"));
				}
			}
		}
		for (boolean echoFullBody : List.of(false, true)) {
			capturedLogs.list.clear();
			when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenAnswer(call -> {
				String requestBody = body(call.getArgument(0));
				String prompt = mapper.readTree(requestBody).path("systemInstruction").path("parts").path(0).path("text").asText();
				@SuppressWarnings("unchecked") HttpResponse<String> response = mock(HttpResponse.class);
				when(response.statusCode()).thenReturn(400);
				when(response.body()).thenReturn(echoFullBody ? requestBody : googleError(400, "INVALID_ARGUMENT", prompt));
				return CompletableFuture.completedFuture(response);
			});
			status(502, this::analyze);
			assertFalse(onlyLog().contains("按提供的图片顺序"));
			assertFalse(onlyLog().contains("inlineData"));
			assertFalse(onlyLog().contains("generationConfig"));
		}
	}

	@Test
	void nestedNetworkRootCauseIsLoggedSafelyAndNoRawChainIsKept() {
		var root = new javax.net.ssl.SSLHandshakeException("Handshake failed for test-only-key\nAQ==");
		var io = new java.io.IOException("transport failure", root);
		when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
				.thenReturn(CompletableFuture.failedFuture(io));
		var failure = failure(502, AiErrorCode.NETWORK, this::analyze);
		assertTrue(failure.getReason().contains("TLS"));
		assertTrue(onlyLog().contains("networkKind=TLS"));
		assertNull(failure.getCause(), "the TLS message carries the key: only class names are kept");
		String logged = onlyLog();
		assertTrue(logged.contains("exceptionClass=java.util.concurrent.ExecutionException"));
		assertTrue(logged.contains("rootCauseClass=javax.net.ssl.SSLHandshakeException"));
		assertFalse(logged.contains("rootCauseMessage"), "an exception's message is never logged");
		assertFalse(logged.contains("Handshake failed"));
		assertFalse(logged.contains("test-only-key"));
		assertFalse(logged.contains("AQ=="));
		assertFalse(logged.contains("\n"));
		assertNull(capturedLogs.list.get(0).getThrowableProxy(), "Raw Throwable logging would bypass redaction");
		assertFalse(failure.getReason().contains("Handshake"));
	}

	@Test
	void inFlightKeyReplacementAndRemovalStillRedactTheSentKeyInHttpAndNetworkErrors(@TempDir Path tempHome) throws Exception {
		String oldKey = "fake-inflight-old-key";
		String newKey = "fake-inflight-new-key";
		GeminiKeyStore keys = new GeminiKeyStore("", tempHome.resolve("gemini-key.txt").toString());
		AtomicBoolean sawExpectedHeader = new AtomicBoolean(false);
		var requestIndex = new java.util.concurrent.atomic.AtomicInteger();
		HttpServer upstream = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
		try {
			upstream.createContext("/v1beta/models/", exchange -> {
				try (exchange) {
					exchange.getRequestBody().readAllBytes();
					String sent = exchange.getRequestHeaders().getFirst("x-goog-api-key");
					sawExpectedHeader.set(oldKey.equals(sent));
					byte[] responseBody;
					int code;
					if (requestIndex.getAndIncrement() == 0) {
						keys.save(newKey);
						code = 400;
						responseBody = googleError(400, "INVALID_ARGUMENT", "Rejected credential " + sent)
								.getBytes(StandardCharsets.UTF_8);
					} else {
						keys.clear();
						code = 404;
						responseBody = googleError(404, "NOT_FOUND", "Unavailable for " + sent)
								.getBytes(StandardCharsets.UTF_8);
					}
					exchange.sendResponseHeaders(code, responseBody.length);
					exchange.getResponseBody().write(responseBody);
				}
			});
			upstream.start();
			var liveClient = new GeminiClient(mapper, true, keys, MODEL, "", false, 10, 2,
					"http://127.0.0.1:" + upstream.getAddress().getPort());

			// 1. Concurrent replacement during HTTP 400
			keys.save(oldKey);
			var replacedFailure = status(502, () -> liveClient.analyze(List.of(IMAGE), media, List.of()));
			assertTrue(sawExpectedHeader.get());
			assertTrue(replacedFailure.getReason().contains("到设置检查"));
			String replacedLog = onlyLog();
			assertFalse(replacedLog.contains(oldKey));
			assertFalse(replacedLog.contains("Rejected credential"), replacedLog);

			// 2. Concurrent removal during HTTP 404
			capturedLogs.list.clear();
			sawExpectedHeader.set(false);
			keys.save(oldKey);
			var removedFailure = status(503, () -> liveClient.analyze(List.of(IMAGE), media, List.of()));
			assertTrue(sawExpectedHeader.get());
			assertTrue(removedFailure.getReason().contains(MODEL));
			assertEquals("NOT_FOUND", ((AiFailure) removedFailure).detail().googleStatus());
			String removedLog = onlyLog();
			assertFalse(removedLog.contains(oldKey));
			assertFalse(removedLog.contains("Unavailable for"), removedLog);
		} finally {
			upstream.stop(0);
		}

		// 3. Concurrent replacement and removal during network exception
		for (boolean removeKey : List.of(false, true)) {
			capturedLogs.list.clear();
			keys.save(oldKey);
			when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenAnswer(call -> {
				HttpRequest req = call.getArgument(0);
				assertEquals(oldKey, req.headers().firstValue("x-goog-api-key").orElseThrow());
				if (removeKey) keys.clear(); else keys.save(newKey);
				return CompletableFuture.failedFuture(new javax.net.ssl.SSLHandshakeException("Handshake failed for " + oldKey));
			});
			var netClient = client(true, keys::apiKey, MODEL, "", false, 90);
			var netFailure = status(502, () -> netClient.analyze(List.of(IMAGE), media, List.of()));
			assertFalse(netFailure.getReason().contains("Handshake"));
			String netLog = onlyLog();
			assertFalse(netLog.contains(oldKey));
			assertTrue(netLog.contains("rootCauseClass=javax.net.ssl.SSLHandshakeException"), netLog);
			assertFalse(netLog.contains("Handshake failed"), netLog);
		}
	}

	@Test
	void synchronousFailuresAreLoggedSafelyAndKeepNoCause() {
		var failure = new java.io.UncheckedIOException(new java.io.IOException("Connection refused"));
		when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenThrow(failure);
		assertNull(status(502, this::analyze).getCause());
		assertTrue(onlyLog().contains("exceptionClass=java.io.UncheckedIOException"));
		assertTrue(onlyLog().contains("rootCauseClass=java.io.IOException"));
		assertFalse(onlyLog().contains("Connection refused"), onlyLog());

		// Any other exception from sending is a failed request too, never an unhandled one carrying the key to the servlet.
		capturedLogs.list.clear();
		when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
				.thenThrow(new IllegalStateException("closed while sending test-only-key"));
		assertNull(failure(502, AiErrorCode.NETWORK, this::analyze).getCause());
		assertFalse(onlyLog().contains("test-only-key"), onlyLog());
	}

	@Test
	void aKeyNoRequestHeaderCanCarryIsRefusedBeforeAnythingIsBuilt() {
		for (String unsendable : List.of("bad\u0001key-secret", "bad-\u043a\u043b\u044e\u0447-secret", "bad key-secret")) {
			capturedLogs.list.clear();
			var refused = failure(502, AiErrorCode.KEY_REJECTED, () -> client(true, unsendable, MODEL, 90).analyze(List.of(IMAGE), media, List.of()));
			assertTrue(refused.getReason().contains("重新填写"));
			assertTrue(refused.code().openSettings());
			assertEquals(0, refused.detail().attempts());
			assertNull(refused.getCause());
			assertTrue(capturedLogs.list.stream().noneMatch(event -> event.getFormattedMessage().contains("secret")));
		}
		verifyNoInteractions(http);

		// The request builder is still guarded: the JDK's message quotes the header value.
		var call = new GeminiCall(() -> http, mapper, BASE, System::nanoTime);
		var model = GeminiModels.resolve(MODEL, false).orElseThrow();
		var ran = new AtomicBoolean();
		var refused = assertThrows(AiFailure.class, () -> call.send(model, "bad\u0001key-secret", call.body(model, List.of(IMAGE)),
				media, List.of(), System.nanoTime() + 10_000_000_000L, 1, () -> ran.set(true)));
		assertEquals(AiErrorCode.KEY_REJECTED, refused.code());
		assertNull(refused.getCause());
		assertFalse(ran.get(), "a request that was never built is not counted as sent");
		assertTrue(onlyLog().contains("reason=unsendable-key"));
		assertFalse(onlyLog().contains("secret"));
		verifyNoInteractions(http);
	}

	@Test
	void anErrorInsideA200KeepsTheRealHttpStatusForDiagnosis() {
		reply(200, googleError(404, "NOT_FOUND", "models/gemini-4-hydrogen is not found"));
		var notFound = failure(503, AiErrorCode.MODEL_NOT_FOUND, this::analyze);
		assertEquals(200, notFound.detail().httpStatus(), "the embedded code decides, the HTTP status is reported as sent");
		assertEquals(200, com.yuutara.illustrationarchive.dto.AiErrorResponse.of(notFound).httpStatus());
		assertEquals("NOT_FOUND", notFound.detail().googleStatus());
		assertTrue(onlyLog().contains("httpStatus=200 google.error.code=404"), onlyLog());
	}

	@Test
	void googleStatusesReasonsAndQuotaIdsAreShownOnlyWhenTheyAreKnownValues() {
		var unknown = failureFor(403, googleError(403, "NOT_A_GOOGLE_CODE_0123", "Denied",
				"{\"@type\":\"type.googleapis.com/google.rpc.ErrorInfo\",\"reason\":\"SOMETHING_ELSE_0123456789\"}"));
		assertEquals(GeminiCall.UNRECOGNIZED, unknown.detail().googleStatus());
		assertEquals(GeminiCall.UNRECOGNIZED, unknown.detail().googleReason());

		var newKeyReason = failureFor(400, googleError(400, "INVALID_ARGUMENT", "Rejected",
				"{\"@type\":\"type.googleapis.com/google.rpc.ErrorInfo\",\"reason\":\"API_KEY_SOMETHING_NEW\"}"));
		assertEquals(AiErrorCode.KEY_REJECTED, newKeyReason.code(), "an unknown reason still decides; it is only not shown");
		assertEquals(GeminiCall.UNRECOGNIZED, newKeyReason.detail().googleReason());

		for (String quotaId : List.of("test-only-key", "GenerateRequestsPerDay_test_only_key", "Generate.Requests", "Per Day")) {
			var quota = failureFor(429, googleError(429, "RESOURCE_EXHAUSTED", "Quota exceeded",
					"{\"@type\":\"type.googleapis.com/google.rpc.QuotaFailure\",\"violations\":[{\"quotaId\":\"" + quotaId + "\"}]}"));
			assertNull(quota.detail().googleReason(), quotaId);
		}
		assertEquals("GenerateContentInputTokensPerModelPerMinute-FreeTier", failureFor(429, googleError(429, "RESOURCE_EXHAUSTED", "Quota exceeded",
				"{\"@type\":\"type.googleapis.com/google.rpc.QuotaFailure\",\"violations\":[{\"quotaId\":\"GenerateContentInputTokensPerModelPerMinute-FreeTier\"}]}"))
				.detail().googleReason());
	}

	@Test
	void modelVersionNamesOnlyTheRequestedModelWithANumericOrDateVersion() {
		var versions = new java.util.LinkedHashMap<Object, String>();
		versions.put(MODEL + "-001", MODEL + "-001");
		versions.put(MODEL + "-05-20", MODEL + "-05-20");
		versions.put(MODEL + "-2026-01-01", MODEL + "-2026-01-01");
		versions.put(MODEL, MODEL);
		versions.put(MODEL + "-version", MODEL);
		versions.put(MODEL + "-preview", MODEL);
		versions.put(MODEL + "-9j4aaqskzjrgabaq", MODEL);
		versions.put(MODEL + "-0001", MODEL);
		versions.put(MODEL + "-001-abc", MODEL);
		versions.put(MODEL + "-2026-01-01x", MODEL);
		versions.put("gemini-2.5-pro", MODEL);
		versions.put("test-only-key", MODEL);
		versions.put(MODEL + "-test-only-key", MODEL);
		versions.put(MODEL + "-ok\nforged log line", MODEL);
		versions.put(MODEL + "-" + "a".repeat(40), MODEL);
		versions.put(42, MODEL);
		for (var entry : versions.entrySet()) {
			reply(200, mapper.writeValueAsString(java.util.Map.of("modelVersion", entry.getKey(), "candidates", List.of(
					java.util.Map.of("finishReason", "STOP", "content", java.util.Map.of("parts", List.of(java.util.Map.of("text", RESULT))))))));
			assertEquals(entry.getValue(), client.analyze(List.of(IMAGE), media, List.of()).model(), String.valueOf(entry.getKey()));
		}
	}

	@Test
	void networkFailuresSayWhetherNameLookupConnectionOrHandshakeFailed() {
		var cases = new java.util.LinkedHashMap<Throwable, String>();
		var unresolved = new java.net.ConnectException("x");
		unresolved.initCause(new java.nio.channels.UnresolvedAddressException());
		cases.put(unresolved, "DNS");
		cases.put(new java.net.UnknownHostException("generativelanguage.googleapis.com"), "DNS");
		cases.put(new java.net.ConnectException("Connection refused"), "CONNECT");
		cases.put(new javax.net.ssl.SSLHandshakeException("PKIX path building failed"), "TLS");
		cases.put(new java.io.IOException("connection reset"), "IO");
		for (var entry : cases.entrySet()) {
			capturedLogs.list.clear();
			when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
					.thenReturn(CompletableFuture.failedFuture(entry.getKey()));
			var network = failure(502, AiErrorCode.NETWORK, this::analyze);
			assertEquals(1, network.detail().attempts(), "a network failure is not retried");
			assertTrue(onlyLog().contains("networkKind=" + entry.getValue()), onlyLog());
		}
		capturedLogs.list.clear();
		when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
				.thenReturn(CompletableFuture.failedFuture(new java.net.http.HttpConnectTimeoutException("connect timed out")));
		failure(504, AiErrorCode.TIMEOUT, this::analyze);
		assertTrue(onlyLog().contains("networkKind=CONNECT_TIMEOUT"));
	}

	private String googleError(int code, String status, String message, String... details) {
		var error = new java.util.LinkedHashMap<String, Object>(java.util.Map.of("code", code, "status", status, "message", message));
		if (details.length > 0) error.put("details", java.util.Arrays.stream(details).map(mapper::readTree).toList());
		return mapper.writeValueAsString(java.util.Map.of("error", error));
	}

	private AiFailure failureFor(int status, String body) {
		reply(status, body);
		return assertThrows(AiFailure.class, this::analyze);
	}

	private static String attemptOf(String logged) {
		var matcher = java.util.regex.Pattern.compile("attempt=\\d+").matcher(logged);
		assertTrue(matcher.find(), logged);
		return matcher.group();
	}

	private String onlyLog() {
		assertEquals(1, capturedLogs.list.size());
		return capturedLogs.list.get(0).getFormattedMessage();
	}

	@Test
	void springCreatesDisabledClientWithDefaultConfiguration() {
		try (var factory = mockStatic(HttpClient.class); var context = new AnnotationConfigApplicationContext()) {
			factory.when(HttpClient::newHttpClient).thenReturn(http);
			context.registerBean(ObjectMapper.class, () -> new ObjectMapper());
			context.register(GeminiKeyStore.class, GeminiClient.class); context.refresh();
			status(503, context.getBean(GeminiClient.class)::checkAvailable);
		}
	}

	private void analyze() { client.analyze(List.of(IMAGE), media, List.of()); }
	/** @param code null when any code will do */
	private static AiFailure failure(int expected, AiErrorCode code, Runnable call) {
		var error = assertThrows(AiFailure.class, call::run);
		assertEquals(expected, error.getStatusCode().value());
		if (code != null) assertEquals(code, error.code());
		return error;
	}

	private static ResponseStatusException status(int expected, Runnable call) {
		var error = assertThrows(ResponseStatusException.class, call::run);
		assertEquals(expected, error.getStatusCode().value()); return error;
	}
	private static String body(HttpRequest request) {
		var bytes = new ByteArrayOutputStream();
		request.bodyPublisher().orElseThrow().subscribe(new Flow.Subscriber<ByteBuffer>() {
			public void onSubscribe(Flow.Subscription subscription) { subscription.request(Long.MAX_VALUE); }
			public void onNext(ByteBuffer buffer) { byte[] part = new byte[buffer.remaining()]; buffer.get(part); bytes.writeBytes(part); }
			public void onError(Throwable error) { throw new AssertionError(error); }
			public void onComplete() { }
		});
		return bytes.toString(StandardCharsets.UTF_8);
	}
}
