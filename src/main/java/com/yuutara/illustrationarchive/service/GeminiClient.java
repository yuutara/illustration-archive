package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.dto.AiAnalysisResponse;
import com.yuutara.illustrationarchive.dto.AiAnalysisResponse.Media;
import com.yuutara.illustrationarchive.service.GeminiModels.Model;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.util.backoff.BackOffExecution;
import org.springframework.util.backoff.ExponentialBackOff;
import tools.jackson.databind.ObjectMapper;

import java.net.http.HttpClient;
import java.time.Duration;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * Runs one manual translation against Gemini: picks the models, then retries, falls back and gives up within one
 * shared deadline. Each attempt is a new request that Google may bill. One request is sent by {@link GeminiCall}.
 *
 * <p>Spring 7's {@code RetryTemplate} and {@code @ConcurrencyLimit} were checked and not used: the back-off cannot see
 * which failure happened (Google's {@code RetryInfo}, different retry counts per failure), its sleep cannot be
 * replaced in tests, and the concurrency limit can only block without a deadline or reject. Spring's
 * {@link ExponentialBackOff} still computes the overload delays.
 */
@Component
public class GeminiClient {
	private static final Logger log = LoggerFactory.getLogger(GeminiClient.class);
	private static final String DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com";
	static final int OVERLOAD_RETRIES = 2;
	static final Duration MAX_RATE_LIMIT_WAIT = Duration.ofSeconds(5);
	/** Failures another model may not share: models have separate capacity and quotas, and support different parameters. */
	private static final Set<AiErrorCode> FALLBACK_ON = EnumSet.of(AiErrorCode.UPSTREAM_OVERLOADED, AiErrorCode.RATE_LIMITED,
			AiErrorCode.QUOTA_DAILY, AiErrorCode.MODEL_NOT_FOUND);

	/** Waits between attempts. Tests replace it so a retry needs no real time. */
	@FunctionalInterface
	interface Sleeper {
		Sleeper REAL = duration -> TimeUnit.NANOSECONDS.sleep(duration.toNanos());

		void sleep(Duration duration) throws InterruptedException;
	}

	/** What Settings offers. {@code defaultFallback} is null when none is configured. */
	public record ModelOptions(String defaultModel, String defaultFallback, boolean customAllowed, List<Model> catalog) {
	}

	private record Selection(Model primary, Model fallback, String apiKey) {
	}

	/** What this analysis really sent: a model counts as tried only once a request to it left. */
	private static final class Sent {
		private int attempts;
		private final List<String> models = new ArrayList<>();

		void request(Model model) {
			attempts++;
			if (!models.contains(model.id())) models.add(model.id());
		}
	}

	private final GeminiCall call;
	private final boolean enabled;
	private final Supplier<String> apiKey;
	private final String model;
	private final String fallbackModel;
	private final boolean allowCustom;
	private final int timeoutSeconds;
	private final Semaphore slots;
	private final LongSupplier nanoClock;
	private final Sleeper sleeper;
	private final GeminiCircuitBreaker breaker;
	private AiModelSettings modelSettings = AiModelSettings.NONE;

	@Autowired
	public GeminiClient(ObjectMapper mapper,
			@Value("${ai.analysis.enabled:false}") boolean enabled,
			GeminiKeyStore keys,
			@Value("${gemini.model:gemini-4-hydrogen}") String model,
			@Value("${gemini.fallback-model:}") String fallbackModel,
			@Value("${gemini.allow-custom-model:false}") boolean allowCustom,
			@Value("${ai.analysis.timeout-seconds:90}") int timeoutSeconds,
			@Value("${ai.analysis.max-concurrent:2}") int maxConcurrent,
			@Value("${gemini.base-url:" + DEFAULT_BASE_URL + "}") String baseUrl) {
		this(new LazyHttpClient(), mapper, enabled, keys::apiKey, model, fallbackModel, allowCustom, timeoutSeconds,
				maxConcurrent, baseUrl, System::nanoTime, Sleeper.REAL);
	}

	GeminiClient(Supplier<HttpClient> http, ObjectMapper mapper, boolean enabled, Supplier<String> apiKey, String model,
			String fallbackModel, boolean allowCustom, int timeoutSeconds, int maxConcurrent, String baseUrl,
			LongSupplier nanoClock, Sleeper sleeper) {
		this.call = new GeminiCall(http, mapper, baseUrl, nanoClock);
		this.enabled = enabled;
		this.apiKey = apiKey;
		this.model = model == null ? "" : model.trim();
		this.fallbackModel = fallbackModel == null ? "" : fallbackModel.trim();
		this.allowCustom = allowCustom;
		this.timeoutSeconds = timeoutSeconds;
		this.slots = new Semaphore(Math.max(1, maxConcurrent), true);
		this.nanoClock = nanoClock;
		this.sleeper = sleeper;
		this.breaker = new GeminiCircuitBreaker(nanoClock);
	}

	@Autowired(required = false)
	public void setModelSettings(AiModelSettings modelSettings) {
		this.modelSettings = modelSettings;
	}

	public ModelOptions modelOptions() {
		return new ModelOptions(model, fallbackModel.isEmpty() ? null : fallbackModel, allowCustom, GeminiModels.CATALOG);
	}

	/** The model Settings may save, or an {@link IllegalArgumentException} saying why not. */
	public Model allowedModel(String id) {
		String trimmed = id == null ? "" : id.trim();
		if (!GeminiModels.validId(trimmed)) {
			throw new IllegalArgumentException("模型 ID 只能包含小写字母、数字，以及夹在中间的点或连字符，最长 "
					+ GeminiModels.MAX_ID_LENGTH + " 个字符。");
		}
		return GeminiModels.resolve(trimmed, allowCustom)
				.orElseThrow(() -> new IllegalArgumentException("只能选择内置模型列表里的模型。"));
	}

	public void checkAvailable() {
		select(false);
	}

	public AiAnalysisResponse analyze(List<String> images, List<Media> analyzed, List<Media> skipped) {
		return analyze(images, analyzed, skipped, false);
	}

	/** @param useFallback start with the fallback model: the page's "retry with the fallback model" after a timeout */
	public AiAnalysisResponse analyze(List<String> images, List<Media> analyzed, List<Media> skipped, boolean useFallback) {
		Selection selection = select(useFallback);
		long deadline = nanoClock.getAsLong() + TimeUnit.SECONDS.toNanos(timeoutSeconds);
		try {
			if (!slots.tryAcquire(Math.max(0, deadline - nanoClock.getAsLong()), TimeUnit.NANOSECONDS)) {
				throw new AiFailure(AiErrorCode.TIMEOUT, "前面还有翻译在进行，等待超时，请稍后再试。");
			}
		} catch (InterruptedException interrupted) {
			Thread.currentThread().interrupt();
			throw new AiFailure(AiErrorCode.NETWORK, "AI 分析请求已中断。");
		}
		try {
			return run(selection, useFallback, deadline, images, analyzed, skipped);
		} finally {
			slots.release();
		}
	}

	private AiAnalysisResponse run(Selection selection, boolean useFallback, long deadline, List<String> images,
			List<Media> analyzed, List<Media> skipped) {
		Model primary = selection.primary();
		Model fallback = selection.fallback();
		var plan = new ArrayList<Model>();
		if (useFallback) {
			plan.add(fallback);
		} else if (fallback != null && breaker.isOpen(primary.id())) {
			log.info("Gemini model {} was overloaded {} times in a row; using fallback model {} for now.", primary.id(),
					GeminiCircuitBreaker.THRESHOLD, fallback.id());
			plan.add(fallback);
		} else {
			plan.add(primary);
			if (fallback != null) plan.add(fallback);
		}
		var sent = new Sent();
		var bodies = new HashMap<String, byte[]>();
		AiFailure last = null;
		for (Model current : plan) {
			byte[] body = bodies.computeIfAbsent(current.id(), ignored -> call.body(current, images));
			BackOffExecution overloadDelays = overloadBackOff().start();
			int rateLimitRetries = 0;
			int resultRetries = 0;
			boolean coolingDown = false;
			while (true) {
				if (deadline - nanoClock.getAsLong() <= 0) {
					throw new AiFailure(AiErrorCode.TIMEOUT, "AI 分析超时，请稍后再试。")
							.withContext(sent.attempts, sent.models, offeredFallback(fallback, sent.models));
				}
				// Another analysis may have opened the breaker while this one was waiting or retrying.
				if (current == primary && fallback != null && breaker.isOpen(primary.id())) {
					log.info("Gemini model {} is cooling down after repeated overloads; this analysis moves to fallback model {}.",
							primary.id(), fallback.id());
					coolingDown = true;
					break;
				}
				int attempt = sent.attempts + 1;
				try {
					var result = call.send(current, selection.apiKey(), body, analyzed, skipped, deadline, attempt,
							() -> sent.request(current));
					if (current == primary) breaker.answered(primary.id());
					return result.withAttempts(sent.attempts, sent.models, current != primary);
				} catch (AiFailure failure) {
					last = failure;
					// Only Google's answers count for the breaker: a request that never left says nothing about the model.
					if (current == primary && sent.attempts == attempt) {
						if (failure.code() == AiErrorCode.UPSTREAM_OVERLOADED) breaker.overloaded(primary.id());
						else breaker.answered(primary.id());
					}
					Duration wait = switch (failure.code()) {
						case UPSTREAM_OVERLOADED -> delay(overloadDelays.nextBackOff());
						case RATE_LIMITED -> {
							Duration hinted = failure.detail().retryAfter();
							boolean shortWait = hinted != null && hinted.compareTo(MAX_RATE_LIMIT_WAIT) <= 0;
							yield shortWait && rateLimitRetries++ == 0 ? hinted : null;
						}
						case TRUNCATED, INVALID_RESULT -> resultRetries++ == 0 ? Duration.ZERO : null;
						default -> null;
					};
					if (wait == null || nanoClock.getAsLong() + wait.toNanos() >= deadline) break;
					pause(wait, sent, fallback);
				}
			}
			if (!coolingDown && !FALLBACK_ON.contains(last.code())) break;
		}
		throw last.withContext(sent.attempts, sent.models, offeredFallback(fallback, sent.models, last));
	}

	private static ExponentialBackOff overloadBackOff() {
		var backOff = new ExponentialBackOff(1000, 2.0);
		backOff.setJitter(500);
		backOff.setMaxAttempts(OVERLOAD_RETRIES);
		return backOff;
	}

	private static Duration delay(long millis) {
		return millis == BackOffExecution.STOP ? null : Duration.ofMillis(millis);
	}

	private void pause(Duration wait, Sent sent, Model fallback) {
		if (wait.isZero()) return;
		try {
			sleeper.sleep(wait);
		} catch (InterruptedException interrupted) {
			Thread.currentThread().interrupt();
			throw new AiFailure(AiErrorCode.NETWORK, "AI 分析请求已中断。").withContext(sent.attempts, sent.models, null);
		}
	}

	/** After a timeout the page offers the fallback by hand: trying it automatically would wait a second full deadline. */
	private static String offeredFallback(Model fallback, List<String> tried, AiFailure last) {
		return last.code() == AiErrorCode.TIMEOUT ? offeredFallback(fallback, tried) : null;
	}

	private static String offeredFallback(Model fallback, List<String> tried) {
		return fallback != null && !tried.contains(fallback.id()) ? fallback.id() : null;
	}

	/** Configuration is checked before the key file is read, so a disabled client never touches it. */
	private Selection select(boolean useFallback) {
		if (!enabled || timeoutSeconds < 1) throw new AiFailure(AiErrorCode.AI_DISABLED, "AI 分析未启用。");
		var choice = modelSettings.aiModels();
		String chosen = choice.model();
		Model primary = allowed(chosen == null || chosen.isBlank() ? model : chosen.trim());
		String chosenFallback = choice.fallbackModel();
		String fallbackId = chosenFallback == null ? fallbackModel : chosenFallback.trim();
		Model fallback = fallbackId.isEmpty() || fallbackId.equals(primary.id()) ? null : allowed(fallbackId);
		if (useFallback && fallback == null) {
			throw new AiFailure(AiErrorCode.MODEL_NOT_ALLOWED, "还没有设置备用模型，可以到设置里选择。");
		}
		String key = apiKey.get();
		if (key == null || key.isBlank()) throw new AiFailure(AiErrorCode.KEY_MISSING, "还没有填写 Gemini API Key。");
		// Checked before any request is built: the JDK's own rejection would quote the key in its message.
		if (!GeminiKeyStore.sendable(key)) throw new AiFailure(AiErrorCode.KEY_REJECTED, GeminiCall.KEY_UNSENDABLE);
		return new Selection(primary, fallback, key);
	}

	private Model allowed(String id) {
		Optional<Model> resolved = GeminiModels.resolve(id, allowCustom);
		if (resolved.isPresent()) return resolved.get();
		throw new AiFailure(AiErrorCode.MODEL_NOT_ALLOWED, GeminiModels.validId(id)
				? "模型 " + id + " 不在允许使用的范围内，请到设置改选模型。" : "配置的模型名格式无效，请到设置改选模型。");
	}
}
