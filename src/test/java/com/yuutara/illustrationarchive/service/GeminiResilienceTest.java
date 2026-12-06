package com.yuutara.illustrationarchive.service;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.yuutara.illustrationarchive.dto.AiAnalysisResponse;
import com.yuutara.illustrationarchive.dto.AiAnalysisResponse.Media;
import com.yuutara.illustrationarchive.dto.AiErrorResponse;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import tools.jackson.databind.ObjectMapper;

import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Function;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Retries, fallback, the shared deadline, the circuit breaker and the concurrency limit, against a scripted Gemini. */
class GeminiResilienceTest {
	private static final String PRIMARY = "gemini-4-hydrogen";
	private static final String FALLBACK = "gemini-3.1-flash-lite";
	private static final String KEY = "fake-resilience-key-0123";
	private static final String IMAGE_DATA = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=";
	private static final String IMAGE = "data:image/jpeg;base64," + IMAGE_DATA;
	private static final String RESULT = "{\"pages\":[{\"index\":1,\"description\":\"对话\",\"texts\":[]}]}";

	private final HttpClient http = mock(HttpClient.class);
	private final ObjectMapper mapper = new ObjectMapper();
	private final List<Media> media = List.of(new Media(11, 1, "image/png"));
	/** Fake time: only sleeps and scripted latency move it. */
	private final AtomicLong now = new AtomicLong(1_000_000_000L);
	private final List<Duration> sleeps = new CopyOnWriteArrayList<>();
	/** Model ID and request timeout of every request, in order. */
	private final List<String> calls = new CopyOnWriteArrayList<>();
	private final List<Duration> timeouts = new CopyOnWriteArrayList<>();
	private final Deque<Function<HttpRequest, Reply>> script = new ArrayDeque<>();
	private final Logger logger = (Logger) LoggerFactory.getLogger(GeminiClient.class);
	private final ListAppender<ILoggingEvent> logs = new ListAppender<>();
	private Level previousLevel;

	private record Reply(int status, String body, long latencyNanos) {
	}

	@BeforeEach
	void setUp() {
		previousLevel = logger.getLevel();
		logger.setLevel(Level.INFO);
		logs.start();
		logger.addAppender(logs);
		when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenAnswer(invocation -> {
			HttpRequest request = invocation.getArgument(0);
			String path = request.uri().getPath();
			calls.add(path.substring(path.lastIndexOf('/') + 1, path.indexOf(':')));
			timeouts.add(request.timeout().orElseThrow());
			var next = script.isEmpty() ? null : script.removeFirst();
			if (next == null) throw new AssertionError("unexpected request to " + request.uri());
			Reply reply = next.apply(request);
			now.addAndGet(reply.latencyNanos());
			@SuppressWarnings("unchecked") HttpResponse<String> response = mock(HttpResponse.class);
			when(response.statusCode()).thenReturn(reply.status());
			when(response.body()).thenReturn(reply.body());
			return CompletableFuture.completedFuture(response);
		});
	}

	@AfterEach
	void tearDown() {
		logger.detachAppender(logs);
		logger.setLevel(previousLevel);
	}

	private GeminiClient client(String fallback, int timeoutSeconds) {
		return new GeminiClient(() -> http, mapper, true, () -> KEY, PRIMARY, fallback, false, timeoutSeconds, 2,
				"https://generativelanguage.googleapis.com", now::get, duration -> {
					sleeps.add(duration);
					now.addAndGet(duration.toNanos());
				});
	}

	private void then(int times, int status, String body) {
		then(times, status, body, 0);
	}

	private void then(int times, int status, String body, long latencySeconds) {
		for (int i = 0; i < times; i++) script.add(request -> new Reply(status, body, TimeUnit.SECONDS.toNanos(latencySeconds)));
	}

	private void ok(String version) {
		script.add(request -> new Reply(200, success(version), 0));
	}

	private String success(String version) {
		return mapper.writeValueAsString(Map.of("modelVersion", version, "candidates", List.of(Map.of("finishReason", "STOP",
				"content", Map.of("parts", List.of(Map.of("text", RESULT)))))));
	}

	private String error(int code, String status, String message, String... details) {
		var error = new java.util.LinkedHashMap<String, Object>(Map.of("code", code, "status", status, "message", message));
		if (details.length > 0) error.put("details", java.util.Arrays.stream(details).map(mapper::readTree).toList());
		return mapper.writeValueAsString(Map.of("error", error));
	}

	private String overloaded() {
		return error(503, "UNAVAILABLE", "The model is overloaded. Please try again later.");
	}

	private AiAnalysisResponse analyze(GeminiClient client) {
		return client.analyze(List.of(IMAGE), media, List.of());
	}

	private AiFailure fails(GeminiClient client, boolean useFallback) {
		return assertThrows(AiFailure.class, () -> client.analyze(List.of(IMAGE), media, List.of(), useFallback));
	}

	@Test
	void anOverloadedPrimaryFallsBackAndTheResultSaysSo() {
		then(3, 503, overloaded());
		ok(FALLBACK + "-001");
		var result = analyze(client(FALLBACK, 90));
		assertEquals(List.of(PRIMARY, PRIMARY, PRIMARY, FALLBACK), calls);
		assertEquals(4, result.attempts());
		assertEquals(List.of(PRIMARY, FALLBACK), result.triedModels());
		assertTrue(result.fallbackUsed());
		assertEquals(FALLBACK + "-001", result.model());
	}

	@Test
	void withoutAFallbackTheOverloadIsReportedAfterTheRetries() {
		then(3, 503, overloaded());
		var failure = fails(client("", 90), false);
		assertEquals(AiErrorCode.UPSTREAM_OVERLOADED, failure.code());
		assertEquals(3, failure.detail().attempts());
		assertEquals(List.of(PRIMARY), failure.detail().triedModels());
		assertNull(failure.detail().fallbackModel());
	}

	@Test
	void quotaRateLimitAndMissingModelGoToTheFallbackWithoutUselessRetries() {
		for (String body : List.of(
				error(429, "RESOURCE_EXHAUSTED", "Quota exceeded for metric x, limit: 0"),
				error(404, "NOT_FOUND", "models/gemini-4-hydrogen is not found for API version v1beta"),
				error(400, "INVALID_ARGUMENT", "Thinking level is not supported for this model."))) {
			calls.clear();
			int status = body.contains("\"code\":429") ? 429 : body.contains("\"code\":404") ? 404 : 400;
			then(1, status, body);
			ok(FALLBACK);
			var result = analyze(client(FALLBACK, 90));
			assertEquals(List.of(PRIMARY, FALLBACK), calls, body);
			assertEquals(2, result.attempts());
			assertTrue(result.fallbackUsed());
		}
		calls.clear();
		then(2, 429, error(429, "RESOURCE_EXHAUSTED", "Rate limited",
				"{\"@type\":\"type.googleapis.com/google.rpc.RetryInfo\",\"retryDelay\":\"2s\"}"));
		ok(FALLBACK);
		assertEquals(3, analyze(client(FALLBACK, 90)).attempts(), "a short hint is waited once, then the fallback is used");
		assertEquals(List.of(PRIMARY, PRIMARY, FALLBACK), calls);
		assertEquals(List.of(Duration.ofSeconds(2)), sleeps);
	}

	@Test
	void keySafetyAndLocationProblemsAreNotSentToTheFallback() {
		for (String body : List.of(
				error(400, "INVALID_ARGUMENT", "API key not valid. Please pass a valid API key.",
						"{\"@type\":\"type.googleapis.com/google.rpc.ErrorInfo\",\"reason\":\"API_KEY_INVALID\"}"),
				error(400, "FAILED_PRECONDITION", "User location is not supported for the API use."),
				error(403, "PERMISSION_DENIED", "Permission denied"))) {
			calls.clear();
			then(1, body.contains("403") ? 403 : 400, body);
			var failure = fails(client(FALLBACK, 90), false);
			assertEquals(List.of(PRIMARY), calls);
			assertEquals(1, failure.detail().attempts());
			assertNull(failure.detail().fallbackModel());
		}
		calls.clear();
		script.add(request -> new Reply(200, success(PRIMARY).replace("\"STOP\"", "\"IMAGE_SAFETY\""), 0));
		assertEquals(AiErrorCode.AI_SAFETY_BLOCKED, fails(client(FALLBACK, 90), false).code());
		assertEquals(List.of(PRIMARY), calls);
	}

	@Test
	void aTimeoutOffersTheFallbackByHandAndThatRequestGoesStraightToIt() {
		script.add(request -> new Reply(504, error(504, "DEADLINE_EXCEEDED", "Deadline exceeded"), 0));
		var client = client(FALLBACK, 90);
		var timeout = fails(client, false);
		assertEquals(AiErrorCode.TIMEOUT, timeout.code());
		assertEquals(List.of(PRIMARY), calls, "a timeout does not spend a second deadline automatically");
		assertEquals(FALLBACK, timeout.detail().fallbackModel());
		assertEquals(FALLBACK, AiErrorResponse.of(timeout).fallbackModel());

		calls.clear();
		ok(FALLBACK);
		var result = client.analyze(List.of(IMAGE), media, List.of(), true);
		assertEquals(List.of(FALLBACK), calls);
		assertTrue(result.fallbackUsed());
		assertEquals(List.of(FALLBACK), result.triedModels());

		calls.clear();
		script.add(request -> new Reply(504, error(504, "DEADLINE_EXCEEDED", "Deadline exceeded"), 0));
		assertNull(fails(client("", 90), false).detail().fallbackModel(), "no fallback configured, nothing to offer");
		var none = fails(client("", 90), true);
		assertEquals(AiErrorCode.MODEL_NOT_ALLOWED, none.code());
		assertTrue(none.detail().triedModels().isEmpty());
	}

	@Test
	void truncatedAndInvalidAnswersAreRetriedOnceOnTheSameModelOnly() {
		script.add(request -> new Reply(200, success(PRIMARY).replace("\"STOP\"", "\"MAX_TOKENS\""), 0));
		ok(PRIMARY);
		assertEquals(2, analyze(client(FALLBACK, 90)).attempts());
		assertEquals(List.of(PRIMARY, PRIMARY), calls);

		calls.clear();
		then(2, 200, "{\"candidates\":[]}");
		var invalid = fails(client(FALLBACK, 90), false);
		assertEquals(AiErrorCode.INVALID_RESULT, invalid.code());
		assertEquals(List.of(PRIMARY, PRIMARY), calls, "a broken answer is not the fallback's problem");
		assertTrue(sleeps.isEmpty());
	}

	@Test
	void everyAttemptSharesOneDeadlineAndGetsOnlyWhatIsLeftOfIt() {
		// Each primary request takes 4 s of the 10 s budget; after two, the next overload delay no longer fits.
		then(2, 503, overloaded(), 4);
		ok(FALLBACK);
		var result = analyze(client(FALLBACK, 10));
		assertEquals(List.of(PRIMARY, PRIMARY, FALLBACK), calls);
		assertEquals(1, sleeps.size(), "the second overload delay would pass the deadline, so the fallback runs instead");
		assertEquals(Duration.ofSeconds(10), timeouts.get(0));
		assertTrue(timeouts.get(1).compareTo(Duration.ofSeconds(6)) < 0 && timeouts.get(1).compareTo(Duration.ofSeconds(4)) > 0);
		assertTrue(timeouts.get(2).compareTo(Duration.ofSeconds(2)) < 0, timeouts.toString());
		assertTrue(result.fallbackUsed());

		calls.clear();
		sleeps.clear();
		then(2, 503, overloaded(), 6);
		var spent = fails(client(FALLBACK, 10), false);
		assertEquals(AiErrorCode.TIMEOUT, spent.code(), "nothing is left for the fallback");
		assertEquals(List.of(PRIMARY, PRIMARY), calls);
		assertEquals(2, spent.detail().attempts());
		assertEquals(List.of(PRIMARY), spent.detail().triedModels(), "the fallback was never sent, so it was not tried");
		assertEquals(FALLBACK, spent.detail().fallbackModel(), "and the page can still offer it by hand");
		assertEquals(FALLBACK, AiErrorResponse.of(spent).fallbackModel());
	}

	@Test
	void anAnswerAlreadyCompleteWhenTheDeadlineHasPassedIsATimeoutEvenWhenItIsGood() {
		// The 91st second of a 90 second budget: an already completed future would still hand its answer to get(0).
		script.add(request -> new Reply(200, success(PRIMARY), TimeUnit.SECONDS.toNanos(91)));
		var late = fails(client(FALLBACK, 90), false);
		assertEquals(AiErrorCode.TIMEOUT, late.code());
		assertEquals(List.of(PRIMARY), calls);
		assertEquals(1, late.detail().attempts());
		assertEquals(List.of(PRIMARY), late.detail().triedModels());
		assertEquals(FALLBACK, late.detail().fallbackModel());
		assertTrue(logs.list.stream().anyMatch(event -> event.getFormattedMessage().contains("stage=before-wait")));
	}

	@Test
	void anAnswerThatArrivesDuringTheWaitButAfterTheDeadlineIsATimeoutEvenWhenItIsGood() {
		when(http.sendAsync(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenAnswer(invocation -> {
			calls.add(PRIMARY);
			@SuppressWarnings("unchecked") HttpResponse<String> response = mock(HttpResponse.class);
			when(response.statusCode()).thenReturn(200);
			when(response.body()).thenReturn(success(PRIMARY));
			var pending = new CompletableFuture<HttpResponse<String>>();
			Thread.ofVirtual().start(() -> {
				try {
					Thread.sleep(50);
				} catch (InterruptedException e) {
					return;
				}
				now.addAndGet(TimeUnit.SECONDS.toNanos(91));
				pending.complete(response);
			});
			return pending;
		});
		var late = fails(client(FALLBACK, 90), false);
		assertEquals(AiErrorCode.TIMEOUT, late.code());
		assertEquals(List.of(PRIMARY), calls);
		assertEquals(FALLBACK, late.detail().fallbackModel());
		assertTrue(logs.list.stream().anyMatch(event -> event.getFormattedMessage().contains("stage=after-response httpStatus=200")));
		assertTrue(logs.list.stream().noneMatch(event -> event.getFormattedMessage().contains("succeeded")));
	}

	@Test
	void aClientThatTakesTheWholeBudgetToBuildSendsNothing() {
		var builds = new java.util.concurrent.atomic.AtomicInteger();
		var slowToBuild = new GeminiClient(() -> {
			if (builds.getAndIncrement() == 0) now.addAndGet(TimeUnit.SECONDS.toNanos(11));
			return http;
		}, mapper, true, () -> KEY, PRIMARY, FALLBACK, false, 10, 2, "https://generativelanguage.googleapis.com", now::get,
				sleeps::add);
		ok(PRIMARY);
		var spent = assertThrows(AiFailure.class, () -> analyze(slowToBuild));
		assertEquals(AiErrorCode.TIMEOUT, spent.code());
		assertTrue(calls.isEmpty(), "no request leaves after the deadline, even one that would have succeeded");
		assertEquals(0, spent.detail().attempts());
		assertTrue(spent.detail().triedModels().isEmpty());
		assertEquals(FALLBACK, spent.detail().fallbackModel());
		assertTrue(logs.list.stream().anyMatch(event -> event.getFormattedMessage().contains("Gemini request not sent")));
	}

	@Test
	void whatIsLeftIsReadAgainAfterTheClientIsBuilt() {
		var slowToBuild = new GeminiClient(() -> {
			now.addAndGet(TimeUnit.SECONDS.toNanos(4));
			return http;
		}, mapper, true, () -> KEY, PRIMARY, "", false, 10, 2, "https://generativelanguage.googleapis.com", now::get,
				sleeps::add);
		ok(PRIMARY);
		analyze(slowToBuild);
		assertEquals(Duration.ofSeconds(6), timeouts.get(0), "the request gets only what building the client left");
	}

	@Test
	void onARealClockASlowClientBuildCannotStretchTheDeadline() {
		var slowToBuild = new GeminiClient(() -> {
			try {
				Thread.sleep(1_100);
			} catch (InterruptedException e) {
				throw new AssertionError(e);
			}
			return http;
		}, mapper, true, () -> KEY, PRIMARY, FALLBACK, false, 1, 2, "https://generativelanguage.googleapis.com",
				System::nanoTime, sleeps::add);
		ok(PRIMARY);
		var spent = assertThrows(AiFailure.class, () -> analyze(slowToBuild));
		assertEquals(AiErrorCode.TIMEOUT, spent.code());
		assertTrue(calls.isEmpty());
		assertEquals(FALLBACK, spent.detail().fallbackModel());
	}

	@Test
	void threeOverloadsInARowSendTheNextMinuteStraightToTheFallback() {
		var client = client(FALLBACK, 90);
		then(3, 503, overloaded());
		ok(FALLBACK);
		analyze(client);

		calls.clear();
		ok(FALLBACK);
		var during = analyze(client);
		assertEquals(List.of(FALLBACK), calls, "the cooling-down primary is skipped");
		assertTrue(during.fallbackUsed());
		assertEquals(1, during.attempts());
		assertTrue(logs.list.stream().anyMatch(event -> event.getFormattedMessage().contains("using fallback model " + FALLBACK)));

		now.addAndGet(TimeUnit.SECONDS.toNanos(61));
		calls.clear();
		ok(PRIMARY);
		assertFalse(analyze(client).fallbackUsed());
		assertEquals(List.of(PRIMARY), calls, "after a minute the primary is tried again");
	}

	@Test
	void aRequestSentBeforeTheBreakerOpenedCannotEndItsCoolDown() {
		var client = client(FALLBACK, 90);
		var during = new java.util.concurrent.atomic.AtomicReference<AiAnalysisResponse>();
		// The first request is in flight while a second one sees three overloads in a row and opens the breaker.
		script.add(request -> {
			during.set(analyze(client));
			return new Reply(200, success(PRIMARY), 0);
		});
		then(3, 503, overloaded());
		ok(FALLBACK);
		var stale = analyze(client);
		assertFalse(stale.fallbackUsed());
		assertTrue(during.get().fallbackUsed());

		calls.clear();
		ok(FALLBACK);
		var next = analyze(client);
		assertEquals(List.of(FALLBACK), calls, "the late success did not reopen the primary during the minute");
		assertTrue(next.fallbackUsed());
	}

	@Test
	void anAnalysisAlreadyInFlightMovesToTheFallbackOnceAnotherOneOpensTheBreaker() {
		var client = client(FALLBACK, 90);
		var other = new java.util.concurrent.atomic.AtomicReference<AiAnalysisResponse>();
		// While the first analysis waits for its first answer, a second one sees three overloads and opens the breaker.
		script.add(request -> {
			other.set(analyze(client));
			return new Reply(503, overloaded(), 0);
		});
		then(3, 503, overloaded());
		ok(FALLBACK);
		ok(FALLBACK);
		var first = analyze(client);
		assertTrue(other.get().fallbackUsed());
		assertEquals(List.of(PRIMARY, PRIMARY, PRIMARY, PRIMARY, FALLBACK, FALLBACK), calls,
				"after its back-off the first analysis does not retry the cooling-down primary");
		assertTrue(first.fallbackUsed());
		assertEquals(2, first.attempts());
		assertEquals(List.of(PRIMARY, FALLBACK), first.triedModels());
		assertTrue(logs.list.stream().anyMatch(event -> event.getFormattedMessage().contains("is cooling down")));
	}

	@Test
	void withoutAFallbackAnOpenBreakerDoesNotStopTheRetries() {
		var client = client("", 90);
		var other = new java.util.concurrent.atomic.AtomicReference<AiFailure>();
		script.add(request -> {
			other.set(assertThrows(AiFailure.class, () -> analyze(client)));
			return new Reply(503, overloaded(), 0);
		});
		then(3, 503, overloaded());
		ok(PRIMARY);
		assertFalse(analyze(client).fallbackUsed(), "with nowhere else to go, the primary is retried as before");
		assertEquals(AiErrorCode.UPSTREAM_OVERLOADED, other.get().code());
	}

	@Test
	void theBreakerCountsOnlyAnUnbrokenRunWithinTwoMinutes() {
		var breaker = new GeminiCircuitBreaker(now::get);
		breaker.overloaded(PRIMARY);
		now.addAndGet(TimeUnit.SECONDS.toNanos(70));
		breaker.overloaded(PRIMARY);
		now.addAndGet(TimeUnit.SECONDS.toNanos(60));
		breaker.overloaded(PRIMARY);
		assertFalse(breaker.isOpen(PRIMARY), "the first overload is more than two minutes old");
		breaker.answered(PRIMARY);
		breaker.overloaded(PRIMARY);
		breaker.overloaded(PRIMARY);
		breaker.answered(PRIMARY);
		breaker.overloaded(PRIMARY);
		assertFalse(breaker.isOpen(PRIMARY), "any other answer ends the run");
		breaker.overloaded(PRIMARY);
		breaker.overloaded(PRIMARY);
		assertTrue(breaker.isOpen(PRIMARY));
		breaker.answered(PRIMARY);
		assertTrue(breaker.isOpen(PRIMARY), "an answer during the cool-down is from a request sent before it");
		assertFalse(breaker.isOpen(FALLBACK));
		now.addAndGet(TimeUnit.SECONDS.toNanos(60));
		assertFalse(breaker.isOpen(PRIMARY));
	}

	@Test
	void atMostTwoTranslationsTalkToGeminiAtOnceAndTheThirdWaitsItsTurn() throws Exception {
		var realClock = new GeminiClient(() -> http, mapper, true, () -> KEY, PRIMARY, "", false, 30, 2,
				"https://generativelanguage.googleapis.com", System::nanoTime, sleeps::add);
		var release = new CountDownLatch(1);
		var started = new CountDownLatch(2);
		for (int i = 0; i < 3; i++) {
			script.add(request -> {
				started.countDown();
				try {
					assertTrue(release.await(20, TimeUnit.SECONDS));
				} catch (InterruptedException e) {
					throw new AssertionError(e);
				}
				return new Reply(200, success(PRIMARY), 0);
			});
		}
		var pool = Executors.newFixedThreadPool(3);
		try {
			var results = new ArrayList<Future<AiAnalysisResponse>>();
			for (int i = 0; i < 3; i++) results.add(pool.submit(() -> analyze(realClock)));
			assertTrue(started.await(10, TimeUnit.SECONDS));
			Thread.sleep(300);
			assertEquals(2, calls.size(), "the third request waits for a free slot instead of reaching Gemini");
			release.countDown();
			for (var result : results) assertEquals(1, result.get(20, TimeUnit.SECONDS).attempts());
			assertEquals(3, calls.size());
		} finally {
			release.countDown();
			pool.shutdownNow();
		}
	}

	@Test
	void aRequestThatCannotGetASlotBeforeTheDeadlineTimesOutWithoutSendingAnything() throws Exception {
		var oneSlot = new GeminiClient(() -> http, mapper, true, () -> KEY, PRIMARY, "", false, 1, 1,
				"https://generativelanguage.googleapis.com", System::nanoTime, sleeps::add);
		var release = new CountDownLatch(1);
		var holding = new CountDownLatch(1);
		script.add(request -> {
			holding.countDown();
			try {
				assertTrue(release.await(20, TimeUnit.SECONDS));
			} catch (InterruptedException e) {
				throw new AssertionError(e);
			}
			return new Reply(200, success(PRIMARY), 0);
		});
		var pool = Executors.newSingleThreadExecutor();
		try {
			var first = pool.submit(() -> analyze(oneSlot));
			assertTrue(holding.await(10, TimeUnit.SECONDS));
			var queued = assertThrows(AiFailure.class, () -> analyze(oneSlot));
			assertEquals(AiErrorCode.TIMEOUT, queued.code());
			assertEquals(0, queued.detail().attempts());
			assertEquals(1, calls.size());
			release.countDown();
			// The held request answered after its own 1 s budget, so even its good answer is a timeout.
			var held = assertThrows(java.util.concurrent.ExecutionException.class, () -> first.get(20, TimeUnit.SECONDS));
			assertEquals(AiErrorCode.TIMEOUT, assertInstanceOf(AiFailure.class, held.getCause()).code());
		} finally {
			release.countDown();
			pool.shutdownNow();
		}
	}

	@Test
	void noErrorBodyOrLogLineCarriesTheKeyOrTheImage() {
		String echo = "key " + KEY + " image " + IMAGE + " bare " + IMAGE_DATA;
		List<Reply> replies = List.of(
				new Reply(400, error(400, "INVALID_ARGUMENT", echo,
						"{\"@type\":\"type.googleapis.com/google.rpc.ErrorInfo\",\"reason\":\"API_KEY_INVALID\"}"), 0),
				new Reply(400, error(400, "FAILED_PRECONDITION", "User location is not supported. " + echo), 0),
				new Reply(401, error(401, "UNAUTHENTICATED", echo), 0),
				new Reply(403, error(403, "PERMISSION_DENIED", echo), 0),
				new Reply(404, error(404, "NOT_FOUND", echo), 0),
				new Reply(429, error(429, "RESOURCE_EXHAUSTED", echo + " limit: 0"), 0),
				new Reply(429, error(429, "RESOURCE_EXHAUSTED", echo,
						"{\"@type\":\"type.googleapis.com/google.rpc.RetryInfo\",\"retryDelay\":\"60s\"}"), 0),
				new Reply(500, error(500, "INTERNAL", echo), 0),
				new Reply(502, echo, 0),
				new Reply(503, error(503, "UNAVAILABLE", echo), 0),
				new Reply(504, error(504, "DEADLINE_EXCEEDED", echo), 0),
				new Reply(200, "{\"error\":{\"code\":503,\"status\":\"UNAVAILABLE\",\"message\":\"" + echo + "\"}}", 0),
				new Reply(200, success(PRIMARY).replace("\"STOP\"", "\"SAFETY\""), 0),
				new Reply(200, "{\"promptFeedback\":{\"blockReason\":\"PROHIBITED_CONTENT\"},\"echo\":\"" + echo + "\"}", 0),
				new Reply(200, success(PRIMARY).replace("\"STOP\"", "\"MAX_TOKENS\""), 0),
				new Reply(200, echo, 0),
				new Reply(200, success(PRIMARY).replace(RESULT.replace("\"", "\\\""), echo), 0));
		var seen = new java.util.HashSet<AiErrorCode>();
		for (Reply reply : replies) {
			script.clear();
			logs.list.clear();
			for (int i = 0; i < 4; i++) script.add(request -> reply);
			var failure = fails(client("", 90), false);
			seen.add(failure.code());
			String body = mapper.writeValueAsString(AiErrorResponse.of(failure));
			for (String secret : List.of(KEY, IMAGE_DATA, "QUJDREVG")) {
				assertFalse(body.contains(secret), body);
				assertFalse(failure.getReason().contains(secret));
				for (var event : logs.list) assertFalse(event.getFormattedMessage().contains(secret), event.getFormattedMessage());
			}
			assertFalse(logs.list.isEmpty());
			assertTrue(logs.list.stream().allMatch(event -> event.getThrowableProxy() == null));
			assertNull(failure.getCause());
		}
		assertTrue(seen.containsAll(List.of(AiErrorCode.KEY_REJECTED, AiErrorCode.LOCATION_UNSUPPORTED, AiErrorCode.MODEL_NOT_FOUND,
				AiErrorCode.QUOTA_DAILY, AiErrorCode.RATE_LIMITED, AiErrorCode.UPSTREAM_OVERLOADED, AiErrorCode.UPSTREAM_ERROR,
				AiErrorCode.TIMEOUT, AiErrorCode.AI_SAFETY_BLOCKED, AiErrorCode.TRUNCATED, AiErrorCode.INVALID_RESULT)), seen.toString());
	}

	@Test
	void googlesStatusReasonsQuotaIdsAndModelVersionCannotCarryTheKeyTheImageOrALineBreak() {
		// Shaped to pass the old character checks: upper case, digits and underscores only.
		String key = "FAKE_UPPER_KEY_0123456789";
		String imageData = "QUFBQUFBQUFBQUFBQUFBQUFB";
		String image = "data:image/jpeg;base64," + imageData;
		var client = new GeminiClient(() -> http, mapper, true, () -> key, PRIMARY, "", false, 90, 2,
				"https://generativelanguage.googleapis.com", now::get, sleeps::add);
		String errorInfo = "{\"@type\":\"type.googleapis.com/google.rpc.ErrorInfo\",\"reason\":\"%s\"}";
		String quotaFailure = "{\"@type\":\"type.googleapis.com/google.rpc.QuotaFailure\",\"violations\":[{\"quotaId\":\"%s\"}]}";
		List<Reply> replies = List.of(
				new Reply(429, error(429, key, "Quota exceeded", quotaFailure.formatted(key)), 0),
				new Reply(429, error(429, "RESOURCE_EXHAUSTED", "Quota exceeded", quotaFailure.formatted("GenerateRequestsPerDay" + key)), 0),
				new Reply(403, error(403, "PERMISSION_DENIED", "Denied", errorInfo.formatted(key)), 0),
				new Reply(403, error(403, imageData, "Denied", errorInfo.formatted(imageData)), 0),
				new Reply(200, "{\"promptFeedback\":{\"blockReason\":\"" + imageData + "\"}}", 0),
				new Reply(200, "{\"promptFeedback\":{\"blockReason\":\"SAFETY\\n" + key + "\"}}", 0),
				new Reply(200, success(PRIMARY).replace("\"STOP\"", "\"" + key + "\""), 0),
				new Reply(200, success(PRIMARY).replace("\"STOP\"", "\"" + imageData + "\""), 0));
		for (Reply reply : replies) {
			script.clear();
			logs.list.clear();
			for (int i = 0; i < 4; i++) script.add(request -> reply);
			var failure = assertThrows(AiFailure.class, () -> client.analyze(List.of(image), media, List.of()));
			var body = AiErrorResponse.of(failure);
			String json = mapper.writeValueAsString(body);
			for (String secret : List.of(key, imageData)) {
				assertFalse(json.contains(secret), json);
				assertFalse(failure.getReason().contains(secret), failure.getReason());
				for (var event : logs.list) assertFalse(event.getFormattedMessage().contains(secret), event.getFormattedMessage());
			}
			for (String field : java.util.Arrays.asList(body.googleStatus(), body.googleReason(), body.model())) {
				assertTrue(field == null || field.matches("[A-Za-z0-9_.-]+"), json);
			}
			for (var event : logs.list) assertFalse(event.getFormattedMessage().matches("(?s).*[\\r\\n].*"), event.getFormattedMessage());
		}

		for (String version : List.of(key, imageData, PRIMARY + "\n" + key, PRIMARY + "-" + imageData)) {
			script.clear();
			logs.list.clear();
			script.add(request -> new Reply(200, success(version), 0));
			var result = client.analyze(List.of(image), media, List.of());
			assertEquals(PRIMARY, result.model(), version);
			for (var event : logs.list) {
				assertFalse(event.getFormattedMessage().contains(key));
				assertFalse(event.getFormattedMessage().contains(imageData));
			}
		}
	}

	private static List<String> names(tools.jackson.databind.JsonNode node) {
		var names = new ArrayList<String>();
		node.propertyNames().forEach(names::add);
		return names;
	}

	@Test
	void theErrorBodyIsTheStructuredContract() throws Exception {
		then(1, 429, error(429, "RESOURCE_EXHAUSTED", "Quota exceeded",
				"{\"@type\":\"type.googleapis.com/google.rpc.QuotaFailure\",\"violations\":[{\"quotaId\":\"GenerateRequestsPerDayPerProjectPerModel-FreeTier\",\"quotaValue\":\"250\"}]}",
				"{\"@type\":\"type.googleapis.com/google.rpc.RetryInfo\",\"retryDelay\":\"41.2s\"}"));
		then(1, 404, error(404, "NOT_FOUND", "models/gemini-3.1-flash-lite is not found"));
		var json = mapper.readTree(mapper.writeValueAsString(AiErrorResponse.of(fails(client(FALLBACK, 90), false))));
		assertEquals(List.of("code", "message", "retryable", "openSettings", "model", "httpStatus", "googleStatus",
				"googleReason", "retryAfterSeconds", "attempts", "triedModels", "fallbackModel"),
				names(json));
		assertEquals("MODEL_NOT_FOUND", json.path("code").asText(), "the last failure is the one reported");
		assertTrue(json.path("openSettings").asBoolean());
		assertFalse(json.path("retryable").asBoolean());
		assertEquals(FALLBACK, json.path("model").asText());
		assertEquals(404, json.path("httpStatus").asInt());
		assertEquals("NOT_FOUND", json.path("googleStatus").asText());
		assertEquals(2, json.path("attempts").asInt());
		assertEquals(List.of(PRIMARY, FALLBACK), mapper.convertValue(json.path("triedModels"), List.class));
		assertTrue(json.path("fallbackModel").isNull());

		calls.clear();
		then(1, 429, error(429, "RESOURCE_EXHAUSTED", "Quota exceeded",
				"{\"@type\":\"type.googleapis.com/google.rpc.RetryInfo\",\"retryDelay\":\"41.2s\"}"));
		var limited = mapper.readTree(mapper.writeValueAsString(AiErrorResponse.of(fails(client("", 90), false))));
		assertEquals("RATE_LIMITED", limited.path("code").asText());
		assertEquals(42, limited.path("retryAfterSeconds").asInt());
		assertTrue(limited.path("retryable").asBoolean());
		assertEquals("RESOURCE_EXHAUSTED", limited.path("googleStatus").asText());
	}
}
