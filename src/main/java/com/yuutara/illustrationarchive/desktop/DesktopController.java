package com.yuutara.illustrationarchive.desktop;

import com.yuutara.illustrationarchive.repository.AssetRepository;
import com.yuutara.illustrationarchive.storage.FileStorage;
import com.yuutara.illustrationarchive.storage.FileStorageService;
import com.yuutara.illustrationarchive.storage.FileStorageException;
import com.yuutara.illustrationarchive.storage.FileStorageValidationException;
import com.yuutara.illustrationarchive.service.GeminiClient;
import com.yuutara.illustrationarchive.service.GeminiKeyStore;
import com.yuutara.illustrationarchive.service.GeminiModels;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.List;
import java.util.Set;

/** Everything the Settings page and the app shell need from the desktop launcher's side of the server. */
@RestController
@Profile(DesktopServer.PROFILE)
public class DesktopController {

	private static final Logger log = LoggerFactory.getLogger(DesktopController.class);
	/** Where the app may send the default browser; anything else stays in the app window. */
	private static final Set<String> EXTERNAL_HOSTS = Set.of("x.com", "console.x.com", "developer.x.com", "docs.x.com",
			"aistudio.google.com", "ai.google.dev");
	private static final Set<String> OPEN_SUBFOLDERS = Set.of("backups", "recovery");

	private final XAuthorizationService authorization;
	private final DesktopSettings settings;
	private final DesktopExternal external;
	private final DesktopActivation activation;
	private final DesktopEvidence evidence;
	private final GeminiKeyStore geminiKeys;
	private final GeminiClient gemini;
	private final DataFolderUsage storageUsage;
	private final Path home;
	private final AssetRepository assets;
	private final FileStorage storage;

	public DesktopController(XAuthorizationService authorization, DesktopSettings settings, DesktopExternal external,
			DesktopActivation activation, DesktopEvidence evidence, GeminiKeyStore geminiKeys, GeminiClient gemini,
			DataFolderUsage storageUsage, AssetRepository assets, FileStorage storage, @Value("${" + DesktopServer.HOME_PROPERTY + "}") String home) {
		this.authorization = authorization;
		this.settings = settings;
		this.external = external;
		this.activation = activation;
		this.evidence = evidence;
		this.geminiKeys = geminiKeys;
		this.gemini = gemini;
		this.storageUsage = storageUsage;
		this.home = Path.of(home);
		this.assets = assets;
		this.storage = storage;
	}

	/**
	 * {@code verifiedAt} and {@code verifiedAccount} come only from a finished sync on the current login, never from a
	 * guess. {@code scanBudget} is the saved read limit, one of {@code scanBudgets}.
	 */
	public record XConnection(XAuthorizationService.Status status, String clientId, String callbackUrl, String scopes,
			int scanBudget, List<Integer> scanBudgets, String verifiedAt, String verifiedAccount) {
	}

	public record SettingsView(String dataDirectory, String version, boolean geminiKeySaved,
			String geminiVerifiedAt, CloseAction closeAction) {
	}

	public record ClientIdRequest(String clientId) {
	}

	public record ReadLimitRequest(Integer reads) {
	}

	public record CloseActionRequest(CloseAction action) {
	}

	public record KeyRequest(String apiKey) {
	}

	/**
	 * The models analysis uses now. {@code fallbackModel} is null when there is none; {@code catalog} lists the built-in
	 * models, and any other valid ID is allowed as an experiment while {@code customAllowed}.
	 */
	public record AiModelsView(String model, String fallbackModel, String defaultModel, boolean customAllowed,
			List<CatalogModel> catalog) {
	}

	public record CatalogModel(String id, String displayName, GeminiModels.Tier tier) {
	}

	/** {@code fallbackModel} null or blank turns the fallback off. */
	public record AiModelsRequest(String model, String fallbackModel) {
	}

	public record LinkRequest(String url) {
	}

	public record DisconnectResult(boolean revoked) {
	}

	public record OpenResult(boolean opened) {
	}

	public record OpenFolderRequest(String folder) {
	}

	public record StorageScanRequest(boolean force) {
	}

	public record ErrorResponse(String message) {
	}

	/** Called by a second launch of the app, which holds the same session as the first. */
	@PostMapping("/api/desktop/show")
	public ResponseEntity<Void> show() {
		activation.show();
		return ResponseEntity.noContent().build();
	}

	@GetMapping("/api/x-auth/status")
	public XConnection xStatus() {
		return connection(authorization.status());
	}

	@PostMapping("/api/x-auth/start")
	public XConnection xStart(@RequestBody ClientIdRequest request) {
		return connection(authorization.start(request.clientId() == null ? null : request.clientId().trim()));
	}

	@PostMapping("/api/x-auth/cancel")
	public XConnection xCancel() {
		authorization.cancel();
		return connection(authorization.status());
	}

	@PostMapping("/api/x-auth/disconnect")
	public DisconnectResult xDisconnect() {
		return new DisconnectResult(authorization.disconnect());
	}

	@GetMapping("/api/desktop/settings")
	public SettingsView settings() {
		// jpackage writes the release number here; the jar's manifest only has Maven's version.
		return new SettingsView(home.toString(), System.getProperty("jpackage.app-version", "开发版"),
				geminiKeys.saved(), evidence.aiVerifiedAt(), settings.closeAction());
	}

	@PutMapping("/api/desktop/settings/close-action")
	public ResponseEntity<Void> saveCloseAction(@RequestBody CloseActionRequest request) {
		if (request.action() == null) {
			throw new IllegalArgumentException("Close action is required.");
		}
		settings.saveCloseAction(request.action());
		return ResponseEntity.noContent().build();
	}

	@PutMapping("/api/desktop/settings/x-read-limit")
	public XConnection saveReadLimit(@RequestBody ReadLimitRequest request) {
		if (request.reads() == null) {
			throw new IllegalArgumentException("Read limit is required.");
		}
		settings.saveReads(request.reads());
		return connection(authorization.status());
	}

	@PutMapping("/api/desktop/settings/gemini-key")
	public ResponseEntity<Void> saveGeminiKey(@RequestBody KeyRequest request) {
		String key = request.apiKey() == null ? "" : request.apiKey().trim();
		// Only what an HTTP header can carry: anything else would fail later, inside the request, with the key in the error.
		if (!GeminiKeyStore.sendable(key)) {
			throw new IllegalArgumentException("API key format is not valid.");
		}
		geminiKeys.save(key);
		evidence.keyChanged();
		return ResponseEntity.noContent().build();
	}

	@DeleteMapping("/api/desktop/settings/gemini-key")
	public ResponseEntity<Void> clearGeminiKey() {
		geminiKeys.clear();
		evidence.keyChanged();
		return ResponseEntity.noContent().build();
	}

	@GetMapping("/api/desktop/settings/ai-models")
	public AiModelsView aiModels() {
		var options = gemini.modelOptions();
		var choice = settings.aiModels();
		String chosen = choice.model();
		String chosenFallback = choice.fallbackModel();
		String model = chosen == null || chosen.isBlank() ? options.defaultModel() : chosen.trim();
		String fallback = chosenFallback == null ? options.defaultFallback() : chosenFallback.trim();
		return new AiModelsView(model, fallback == null || fallback.isEmpty() ? null : fallback, options.defaultModel(),
				options.customAllowed(), options.catalog().stream()
						.map(entry -> new CatalogModel(entry.id(), entry.displayName(), entry.tier())).toList());
	}

	/** Takes effect from the next analysis; nothing is sent to Google here. */
	@PutMapping("/api/desktop/settings/ai-models")
	public AiModelsView saveAiModels(@RequestBody AiModelsRequest request) {
		String model = gemini.allowedModel(request.model()).id();
		String fallback = request.fallbackModel() == null || request.fallbackModel().isBlank()
				? "" : gemini.allowedModel(request.fallbackModel()).id();
		if (fallback.equals(model)) {
			throw new IllegalArgumentException("备用模型不能和主模型相同。");
		}
		settings.saveAiModels(model, fallback);
		return aiModels();
	}

	@GetMapping("/api/desktop/storage-usage")
	public DataFolderUsage.Snapshot storageUsage() {
		return storageUsage.snapshot();
	}

	@PostMapping("/api/desktop/storage-usage/scan")
	public DataFolderUsage.Snapshot scanStorageUsage(@RequestBody(required = false) StorageScanRequest request) {
		return storageUsage.scan(request != null && request.force());
	}

	/** The caller supplies only an active asset id, never a filesystem path. */
	@PostMapping("/api/desktop/assets/{id}/reveal")
	public ResponseEntity<OpenResult> reveal(@PathVariable long id) {
		if (id <= 0 || !(storage instanceof FileStorageService local)) return ResponseEntity.notFound().build();
		var asset = assets.findContentInfoById(id);
		if (asset.isEmpty()) return ResponseEntity.notFound().build();
		try {
			// local.load uses LocalMediaPaths.existing: pinned root, checked parents and regular leaf.
			Path safe = local.load(asset.get().storageKey()).getFile().toPath();
			return ResponseEntity.ok(new OpenResult(external.reveal(safe)));
		} catch (IOException | SecurityException | FileStorageException | FileStorageValidationException unavailable) {
			return ResponseEntity.notFound().build();
		}
	}

	@PostMapping("/api/desktop/open-data-folder")
	public OpenResult openDataFolder(@RequestBody(required = false) OpenFolderRequest request) {
		if (request == null || request.folder() == null || request.folder().isBlank()) {
			return new OpenResult(external.open(home));
		}
		String folder = request.folder();
		if (!OPEN_SUBFOLDERS.contains(folder)) {
			throw new IllegalArgumentException("Only backups and recovery subfolders can be opened.");
		}
		Path root = home.toAbsolutePath().normalize();
		Path target = root.resolve(folder).normalize();
		if (!target.startsWith(root) || target.equals(root)) {
			return new OpenResult(false);
		}
		try {
			BasicFileAttributes attrs = Files.readAttributes(target, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
			if (!attrs.isDirectory() || attrs.isSymbolicLink() || attrs.isOther()) {
				return new OpenResult(false);
			}
		} catch (IOException | SecurityException unavailable) {
			return new OpenResult(false);
		}
		return new OpenResult(external.open(target));
	}

	@PostMapping("/api/desktop/open-external")
	public OpenResult openExternal(@RequestBody LinkRequest request) {
		URI uri = URI.create(request.url() == null ? "" : request.url());
		if (!"https".equals(uri.getScheme()) || uri.getHost() == null || !EXTERNAL_HOSTS.contains(uri.getHost())) {
			throw new IllegalArgumentException("Only X and Google AI Studio links can be opened.");
		}
		return new OpenResult(external.browse(uri));
	}

	@ExceptionHandler(IllegalArgumentException.class)
	public ResponseEntity<ErrorResponse> invalid(IllegalArgumentException failure) {
		return ResponseEntity.badRequest().body(new ErrorResponse(failure.getMessage()));
	}

	/** Writes to the data folder failed. The page keeps what the user typed, so saving can simply be tried again. */
	@ExceptionHandler(UncheckedIOException.class)
	public ResponseEntity<ErrorResponse> unsaved(UncheckedIOException failure) {
		log.warn("A desktop setting could not be written.", failure);
		return ResponseEntity.internalServerError().body(new ErrorResponse("写入数据文件夹失败，可能是磁盘已满或没有写入权限"));
	}

	private XConnection connection(XAuthorizationService.Status status) {
		return new XConnection(status, settings.xClientId(), authorization.callbackUrl(), XAuthorizationService.SCOPES,
				settings.reads(), DesktopSettings.X_READ_LIMITS, evidence.xVerifiedAt(), evidence.xVerifiedAccount());
	}
}
