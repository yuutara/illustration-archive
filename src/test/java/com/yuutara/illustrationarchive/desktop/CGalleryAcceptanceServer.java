package com.yuutara.illustrationarchive.desktop;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.imageio.ImageIO;
import javax.sql.DataSource;
import java.awt.Color;
import java.awt.Font;
import java.awt.GradientPaint;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.LockSupport;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Opt-in tool for browser acceptance of the C gallery, not part of the normal test run.
 *
 * <p>Runs only with {@code -Dc.acceptance.home=<dir>}, a directory outside the repository. It starts the desktop
 * server on that isolated H2 home (never the MySQL setup), builds the test library once when the home is empty
 * (skip with {@code -Dc.acceptance.seed=false} to check the empty gallery), writes the one-time session URL to
 * {@code <home>/acceptance-session.txt}, and keeps serving until {@code <home>/acceptance-stop} appears.
 * Running it again on the same home reads the existing library, which is how restart is checked.
 * {@code -Dc.acceptance.inbox=<n>} also fills the X Inbox with n made-up Posts whose images are local works,
 * so X 收藏 can be reviewed without any X account. Archiving them fails at the download step by design: the
 * downloader only accepts X's CDN, which makes this the way to see a failed archive.
 * {@code -Dc.acceptance.syncState=<recent-invalid|history-invalid|both-invalid|account-changed|unattributed>} writes
 * that sync progress into an empty home, so each recovery on X 收藏 can be reviewed. None of them reads X: the home
 * has no credentials, and the recovery actions only touch the local database.
 * {@code -Dc.acceptance.fakeIntegrations=true} points X and Gemini at {@link FakeIntegrations} on loopback, so Settings
 * can be taken through authorize, sync and analyze with made-up values; {@code <home>/acceptance-fakes.txt} lists them.
 * The server is headless, so no browser opens by itself: the authorize link is copied from Settings.
 */
class CGalleryAcceptanceServer {

	@Test
	@EnabledIfSystemProperty(named = "c.acceptance.home", matches = ".+")
	void serveIsolatedLibraryUntilStopped() throws Exception {
		Path home = Path.of(System.getProperty("c.acceptance.home")).toAbsolutePath().normalize();
		Files.createDirectories(home);
		Path stop = home.resolve("acceptance-stop");
		Files.deleteIfExists(stop);
		FakeIntegrations fakes = Boolean.getBoolean("c.acceptance.fakeIntegrations") ? new FakeIntegrations() : null;
		HttpServer mockCdn = Boolean.getBoolean("c.acceptance.mockCdn") ? startMockCdn() : null;
		Map<String, String> overrides = new HashMap<>();
		if (fakes != null) overrides.putAll(fakes.overrides());
		if (mockCdn != null) {
			String base = "http://127.0.0.1:" + mockCdn.getAddress().getPort();
			overrides.put("x.media.photo-cdn-base-url", base);
			overrides.put("x.media.video-cdn-base-url", base);
		}
		String usageSim = System.getProperty("c.acceptance.usageSim");
		if (usageSim != null && !usageSim.isBlank()) {
			overrides.put(DataFolderUsage.TEST_MODE_PROPERTY, usageSim.trim());
		}
		int usageFiles = Integer.getInteger("c.acceptance.usageFiles", 0);
		if (usageFiles > 0) {
			seedSyntheticUsageFiles(home, usageFiles);
		}
		DesktopServer.Running running = DesktopServer.start(home, 0, true, overrides);
		try {
			if (fakes != null) {
				Files.writeString(home.resolve("acceptance-fakes.txt"), "base=" + fakes.baseUrl() + "\nanyClientId=fake-client-id"
						+ "\nrejectedClientId=" + FakeIntegrations.REJECTED_CLIENT + "\ngoodKey=" + FakeIntegrations.GOOD_KEY
						+ "\nquotaKey=" + FakeIntegrations.QUOTA_KEY + "\nsafetyKey=" + FakeIntegrations.SAFETY_KEY
						+ "\nbusyKey=" + FakeIntegrations.BUSY_KEY + "\nanyOtherKey=refused\naccount=" + FakeIntegrations.ACCOUNT
						+ "\n", StandardCharsets.UTF_8);
			}
			JdbcTemplate jdbc = new JdbcTemplate(running.context().getBean(DataSource.class));
			int existing = jdbc.queryForObject("SELECT COUNT(*) FROM illustration", Integer.class);
			if (existing == 0 && !"false".equals(System.getProperty("c.acceptance.seed"))) {
				var built = CGalleryTestLibrary.build(running, Integer.getInteger("c.acceptance.images", 64));
				// Candidates that the picker (30 per page) shows only after scrolling to its second page, or by searching
				var authorsPast30 = running.context().getBean(com.yuutara.illustrationarchive.service.AuthorService.class)
						.search(null, 100, 30).stream().map(a -> a.displayName()).toList();
				var tagsPast30 = running.context().getBean(com.yuutara.illustrationarchive.service.TagService.class)
						.search(null, 100, 30).stream().map(t -> t.name()).toList();
				Files.writeString(home.resolve("acceptance-library.txt"), "works=" + built.works() + "\nimages=" + built.images()
						+ "\nmultiPageIds=" + built.multiPageIds() + "\nmissingThumbnailAssetId=" + built.missingThumbnailAssetId()
						+ "\ngifAssetId=" + built.gifAssetId() + "\nauthorsPast30=" + authorsPast30 + "\ntagsPast30=" + tagsPast30
						+ "\n", StandardCharsets.UTF_8);
			}
			seedInbox(jdbc, Integer.getInteger("c.acceptance.inbox", 0), mockCdn != null);
			seedSyncState(jdbc, System.getProperty("c.acceptance.syncState"));
			Files.writeString(home.resolve("acceptance-session.txt"), running.sessionUri() + "\n", StandardCharsets.UTF_8);
			Instant deadline = Instant.now().plus(Duration.ofHours(2));
			while (!Files.exists(stop) && Instant.now().isBefore(deadline)) {
				LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(500));
			}
		} finally {
			running.context().close();
			if (mockCdn != null) mockCdn.stop(0);
			if (fakes != null) fakes.close();
			Files.deleteIfExists(home.resolve("acceptance-session.txt"));
			((ch.qos.logback.classic.LoggerContext) org.slf4j.LoggerFactory.getILoggerFactory()).reset();
		}
	}

	private static void seedSyncState(JdbcTemplate jdbc, String scenario) {
		if (scenario == null || jdbc.queryForObject("SELECT COUNT(*) FROM x_like_sync_state", Integer.class) > 0) {
			return;
		}
		boolean recentInvalid = scenario.equals("recent-invalid") || scenario.equals("both-invalid");
		boolean historyInvalid = scenario.equals("history-invalid") || scenario.equals("both-invalid");
		jdbc.update("INSERT INTO x_like_sync_state (id, next_token, max_results, status, updated_at) VALUES (1, ?, 25, ?, CURRENT_TIMESTAMP)",
				historyInvalid ? null : "acceptance-history", historyInvalid ? "INVALID" : "ACTIVE");
		jdbc.update("INSERT INTO x_like_sync_state (id, next_token, max_results, status, updated_at, matched_count, order_next, order_floor,"
				+ " coverage_to_end) VALUES (2, 'acceptance-recent', 25, ?, CURRENT_TIMESTAMP, 0, 100000, 0, FALSE)",
				recentInvalid ? "INVALID" : "ACTIVE");
		if (scenario.equals("account-changed") || scenario.equals("unattributed")) {
			boolean changed = scenario.equals("account-changed");
			jdbc.update("INSERT INTO x_like_sync_account (id, owner_x_user_id, observed_x_user_id, observed_x_username, updated_at)"
					+ " VALUES (1, ?, '200', ?, CURRENT_TIMESTAMP)", changed ? "100" : null, changed ? "another_account" : "my_account");
		}
	}

	private static void seedInbox(JdbcTemplate jdbc, int posts, boolean mockCdn) {
		if (posts == 0 || jdbc.queryForObject("SELECT COUNT(*) FROM x_like_item", Integer.class) > 0) {
			return;
		}
		var assets = jdbc.queryForList("SELECT id FROM asset WHERE mime_type <> 'image/gif' ORDER BY id", Long.class);
		for (int post = 0; post < posts; post++) {
			String id = Long.toString(2_000_000_000_000_000_000L + post);
			jdbc.update("INSERT INTO x_like_item (x_post_id, x_author_id, author_username, author_display_name, post_text,"
					+ " post_created_at, status, discovered_at, updated_at, likes_order) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP,"
					+ " 'PENDING', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)", id, "90" + post % 5, "artist_" + post % 5, "画师 " + post % 5,
					post % 3 == 0 ? "" : "今日のらくがき #" + post + "\n夏の終わりの空を描きました。", posts - post);
			long itemId = jdbc.queryForObject("SELECT id FROM x_like_item WHERE x_post_id = ?", Long.class, id);
			int pictures = post % 4 == 1 ? 3 : 1;
			for (int page = 0; page < pictures; page++) {
				String sourceUrl = mockCdn
						? "https://pbs.twimg.com/media/Mock" + post + "_" + page + ".png"
						: "/api/assets/" + assets.get((post * 3 + page) % assets.size()) + "/content";
				jdbc.update("INSERT INTO x_like_media (x_like_item_id, media_key, sort_order, media_type, source_url, width, height)"
						+ " VALUES (?, ?, ?, 'photo', ?, 900, 1200)", itemId, id + "-" + page, page, sourceUrl);
			}
		}
	}

	private static HttpServer startMockCdn() throws IOException {
		HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/media/", exchange -> {
			String path = exchange.getRequestURI().getPath();
			String query = exchange.getRequestURI().getRawQuery();
			boolean small = query != null && query.contains("name=small");
			int w = small ? 450 : 900;
			int h = small ? 600 : 1200;
			int seed = Math.abs(path.hashCode());
			byte[] body = renderMockPng(w, h, seed, path.substring(path.lastIndexOf('/') + 1));
			exchange.getResponseHeaders().set("Content-Type", "image/png");
			exchange.sendResponseHeaders(200, body.length);
			try (OutputStream out = exchange.getResponseBody()) {
				out.write(body);
			}
		});
		server.start();
		return server;
	}

	private static byte[] renderMockPng(int w, int h, int seed, String label) throws IOException {
		BufferedImage image = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB);
		Graphics2D g = image.createGraphics();
		Color c1 = Color.getHSBColor((seed % 360) / 360f, 0.35f, 0.92f);
		Color c2 = Color.getHSBColor(((seed + 70) % 360) / 360f, 0.45f, 0.72f);
		g.setPaint(new GradientPaint(0, 0, c1, w, h, c2));
		g.fillRect(0, 0, w, h);
		g.setColor(new Color(255, 255, 255, 210));
		g.setFont(new Font("SansSerif", Font.BOLD, w / 10));
		g.drawString(label, w / 12, h / 2);
		g.dispose();
		ByteArrayOutputStream out = new ByteArrayOutputStream();
		ImageIO.write(image, "png", out);
		return out.toByteArray();
	}

	private static void seedSyntheticUsageFiles(Path home, int count) throws IOException {
		Path root = Files.createDirectories(home.resolve("media").resolve("synthetic"));
		byte[] payload = new byte[512];
		for (int i = 0; i < count; i++) {
			Path bucket = root.resolve(String.format("b%03d", i / 500));
			if (i % 500 == 0) {
				Files.createDirectories(bucket);
			}
			Path file = bucket.resolve("f" + i + ".bin");
			if (!Files.exists(file)) {
				Files.write(file, payload);
			}
		}
		Path backupSample = home.resolve("backups").resolve("sample-backup.zip");
		if (!Files.exists(backupSample)) {
			Files.createDirectories(backupSample.getParent());
			Files.write(backupSample, new byte[4096]);
		}
		Path recoverySample = home.resolve("recovery").resolve("sample-op").resolve("note.txt");
		if (!Files.exists(recoverySample)) {
			Files.createDirectories(recoverySample.getParent());
			Files.writeString(recoverySample, "sample recovery marker\n", StandardCharsets.UTF_8);
		}
	}

	@Test
	@EnabledIfSystemProperty(named = "c.acceptance.usageBenchHome", matches = ".+")
	void measureStorageUsagePerformanceWith50kFiles() throws Exception {
		Path benchHome = Path.of(System.getProperty("c.acceptance.usageBenchHome")).toAbsolutePath().normalize();
		Files.createDirectories(benchHome);
		int targetFiles = Integer.getInteger("c.acceptance.usageBenchFiles", 50_000);
		seedSyntheticUsageFiles(benchHome, targetFiles);

		DesktopServer.Running running = DesktopServer.start(benchHome, 0, true);
		try {
			HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
			HttpResponse<String> session = http.send(HttpRequest.newBuilder(running.sessionUri()).GET().build(),
					HttpResponse.BodyHandlers.ofString());
			assertEquals(302, session.statusCode());
			String setCookie = session.headers().firstValue("Set-Cookie").orElseThrow();
			String cookie = setCookie.substring(0, setCookie.indexOf(';'));

			// Warm up DispatcherServlet / Jackson once before timing endpoints
			assertEquals(200, timedGet(http, running, cookie, "/api/desktop/settings").statusCode());

			long settingsBeforeStart = System.nanoTime();
			assertEquals(200, timedGet(http, running, cookie, "/api/desktop/settings").statusCode());
			long settingsBeforeMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - settingsBeforeStart);

			long getIdleStart = System.nanoTime();
			assertEquals(200, timedGet(http, running, cookie, "/api/desktop/storage-usage").statusCode());
			long getIdleMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - getIdleStart);

			long scanStart = System.nanoTime();
			HttpResponse<String> startedScan = http.send(HttpRequest.newBuilder(running.baseUri().resolve("/api/desktop/storage-usage/scan"))
					.header("Cookie", cookie).header("Content-Type", "application/json")
					.POST(HttpRequest.BodyPublishers.ofString("{\"force\":true}")).build(),
					HttpResponse.BodyHandlers.ofString());
			assertEquals(200, startedScan.statusCode());

			long getRunningStart = System.nanoTime();
			HttpResponse<String> runningSnap = timedGet(http, running, cookie, "/api/desktop/storage-usage");
			long getRunningMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - getRunningStart);
			assertEquals(200, runningSnap.statusCode());

			String finalBody = null;
			long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(60);
			while (System.nanoTime() < deadline) {
				HttpResponse<String> poll = timedGet(http, running, cookie, "/api/desktop/storage-usage");
				assertEquals(200, poll.statusCode());
				if (poll.body().contains("\"state\":\"DONE\"")) {
					finalBody = poll.body();
					break;
				}
				Thread.sleep(20);
			}
			long scanDurationMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - scanStart);
			assertTrue(finalBody != null, "50k scan must complete within 60s");

			long getDoneStart = System.nanoTime();
			assertEquals(200, timedGet(http, running, cookie, "/api/desktop/storage-usage").statusCode());
			long getDoneMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - getDoneStart);

			long settingsAfterStart = System.nanoTime();
			assertEquals(200, timedGet(http, running, cookie, "/api/desktop/settings").statusCode());
			long settingsAfterMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - settingsAfterStart);

			// Hard gate 2: MaintenanceGate.close() returns quickly during active 50k scan
			assertEquals(200, http.send(HttpRequest.newBuilder(running.baseUri().resolve("/api/desktop/storage-usage/scan"))
					.header("Cookie", cookie).header("Content-Type", "application/json")
					.POST(HttpRequest.BodyPublishers.ofString("{\"force\":true}")).build(),
					HttpResponse.BodyHandlers.ofString()).statusCode());
			MaintenanceGate gate = running.context().getBean(MaintenanceGate.class);
			long gateStart = System.nanoTime();
			boolean gateClosed = gate.close(Duration.ofSeconds(5), () -> false);
			long gateCloseMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - gateStart);
			gate.open();

			System.out.printf("USAGE_BENCH files=%d settingsBeforeMs=%d settingsAfterMs=%d getIdleMs=%d getRunningMs=%d getDoneMs=%d scanDurationMs=%d gateClosed=%s gateCloseMs=%d%n",
					targetFiles, settingsBeforeMs, settingsAfterMs, getIdleMs, getRunningMs, getDoneMs, scanDurationMs, gateClosed, gateCloseMs);

			assertTrue(getIdleMs <= 50, "GET idle took " + getIdleMs + " ms");
			assertTrue(getRunningMs <= 50, "GET running took " + getRunningMs + " ms");
			assertTrue(getDoneMs <= 50, "GET done took " + getDoneMs + " ms");
			assertTrue(gateClosed, "MaintenanceGate.close() must return true while scan is active");
			assertTrue(gateCloseMs <= 50, "MaintenanceGate.close() took " + gateCloseMs + " ms");
		} finally {
			running.context().close();
			((ch.qos.logback.classic.LoggerContext) org.slf4j.LoggerFactory.getILoggerFactory()).reset();
		}
	}

	private static HttpResponse<String> timedGet(HttpClient http, DesktopServer.Running running, String cookie, String path)
			throws IOException, InterruptedException {
		return http.send(HttpRequest.newBuilder(running.baseUri().resolve(path)).header("Cookie", cookie).GET().build(),
				HttpResponse.BodyHandlers.ofString());
	}
}
