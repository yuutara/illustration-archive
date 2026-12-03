package com.yuutara.illustrationarchive.desktop;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import javax.imageio.ImageIO;
import javax.sql.DataSource;
import java.awt.Color;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DataFolderUsageIntegrationTest {

	@TempDir
	Path home;

	private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
	private final ObjectMapper mapper = new ObjectMapper();
	private final List<DesktopServer.Running> started = new ArrayList<>();

	@AfterEach
	void closeServers() {
		started.forEach(running -> running.context().close());
		((ch.qos.logback.classic.LoggerContext) org.slf4j.LoggerFactory.getILoggerFactory()).reset();
	}

	@Test
	void storageUsageEndpointsRequireSessionMatchActualTrashFilesLeaveSettingsUntouchedAndValidateOpenSubfolder()
			throws Exception {
		DesktopServer.Running running = DesktopServer.start(home, 0, true);
		started.add(running);

		assertEquals(403, send(running, null, get(running, "/api/desktop/storage-usage")).statusCode());
		assertEquals(403, send(running, null, json(running, "POST", "/api/desktop/storage-usage/scan", "{}")).statusCode());

		String cookie = openSession(running);

		// Settings endpoint contract remains untouched
		HttpResponse<String> settingsBefore = send(running, cookie, get(running, "/api/desktop/settings"));
		assertEquals(200, settingsBefore.statusCode());
		JsonNode settingsJson = mapper.readTree(settingsBefore.body());
		assertEquals(List.of("dataDirectory", "version", "proxy", "geminiKeySaved", "geminiVerifiedAt", "closeAction"),
				fieldNames(settingsJson));

		// GET before any scan does not walk the filesystem
		HttpResponse<String> initialResp = send(running, cookie, get(running, "/api/desktop/storage-usage"));
		assertEquals(200, initialResp.statusCode());
		JsonNode initial = mapper.readTree(initialResp.body());
		assertEquals("IDLE", initial.get("state").asString());
		assertTrue(initial.get("result").isNull());
		assertFalse(initial.get("disk").isNull());
		assertTrue(initial.get("disk").get("totalBytes").asLong() > 0);

		// Import two works, move one to Trash, create backups and recovery files
		byte[] red = png(Color.RED);
		byte[] blue = png(Color.BLUE);
		HttpResponse<String> imported = send(running, cookie, multipart(running, "/api/illustrations/import",
				List.of(new Part("red.png", red), new Part("blue.png", blue))));
		assertEquals(200, imported.statusCode(), imported.body());

		JdbcTemplate jdbc = new JdbcTemplate(running.context().getBean(DataSource.class));
		long trashedWorkId = jdbc.queryForObject(
				"SELECT illustration_id FROM asset WHERE original_filename = 'red.png'", Long.class);
		String trashedKey = jdbc.queryForObject(
				"SELECT storage_key FROM asset WHERE illustration_id = ?", String.class, trashedWorkId);
		String activeKey = jdbc.queryForObject(
				"SELECT storage_key FROM asset WHERE original_filename = 'blue.png'", String.class);

		assertEquals(204, send(running, cookie,
				HttpRequest.newBuilder(running.baseUri().resolve("/api/illustrations/" + trashedWorkId)).DELETE().build())
				.statusCode());

		Path backupsDir = Files.createDirectories(home.resolve("backups"));
		Path recoveryDir = Files.createDirectories(home.resolve("recovery").resolve("op-1"));
		Files.write(backupsDir.resolve("auto-v10.zip"), new byte[1234]);
		Files.write(recoveryDir.resolve("marker.txt"), new byte[456]);

		long expectedTrashBytes = Files.size(home.resolve("media").resolve(trashedKey))
				+ Files.size(home.resolve("media").resolve("thumbnails").resolve(trashedKey));
		long expectedActiveOrig = Files.size(home.resolve("media").resolve(activeKey));
		long expectedActiveThumb = Files.size(home.resolve("media").resolve("thumbnails").resolve(activeKey));

		HttpResponse<String> scanResp = send(running, cookie,
				json(running, "POST", "/api/desktop/storage-usage/scan", "{\"force\":true}"));
		assertEquals(200, scanResp.statusCode(), scanResp.body());

		JsonNode done = pollUntilDone(running, cookie);
		JsonNode result = done.get("result");
		assertNotNull(result);
		JsonNode parts = result.get("parts");
		assertEquals(7, parts.size());
		assertEquals(List.of("ORIGINALS", "THUMBNAILS", "DATABASE", "TRASH", "UPGRADE_BACKUPS", "RECOVERY", "OTHER"),
				partKeys(parts));

		assertEquals(expectedActiveOrig, partByKey(parts, "ORIGINALS").get("bytes").asLong());
		assertEquals(expectedActiveThumb, partByKey(parts, "THUMBNAILS").get("bytes").asLong());
		assertTrue(partByKey(parts, "DATABASE").get("bytes").asLong() > 0);
		JsonNode trashPart = partByKey(parts, "TRASH");
		assertEquals(expectedTrashBytes, trashPart.get("bytes").asLong());
		assertEquals(1L, trashPart.get("works").asLong());
		assertEquals(1234L, partByKey(parts, "UPGRADE_BACKUPS").get("bytes").asLong());
		assertEquals(456L, partByKey(parts, "RECOVERY").get("bytes").asLong());

		long sum = 0L;
		for (JsonNode p : parts) {
			sum += p.get("bytes").asLong();
		}
		assertEquals(sum, result.get("totalBytes").asLong());

		// Non-TRASH parts omit `works`
		assertFalse(partByKey(parts, "ORIGINALS").has("works"));

		// Subfolder whitelist on open-data-folder
		assertEquals(200, send(running, cookie, json(running, "POST", "/api/desktop/open-data-folder", "")).statusCode());
		assertEquals(200, send(running, cookie,
				json(running, "POST", "/api/desktop/open-data-folder", "{\"folder\":\"backups\"}")).statusCode());
		assertEquals(200, send(running, cookie,
				json(running, "POST", "/api/desktop/open-data-folder", "{\"folder\":\"recovery\"}")).statusCode());
		for (String bad : List.of("config", "media", "data", "../", "backups/auto-v10.zip")) {
			HttpResponse<String> rejected = send(running, cookie,
					json(running, "POST", "/api/desktop/open-data-folder", "{\"folder\":\"" + bad + "\"}"));
			assertEquals(400, rejected.statusCode(), bad + " -> " + rejected.body());
		}

		// MaintenanceGate.close returns quickly while scan is running
		MaintenanceGate gate = running.context().getBean(MaintenanceGate.class);
		assertEquals(200, send(running, cookie,
				json(running, "POST", "/api/desktop/storage-usage/scan", "{\"force\":true}")).statusCode());
		long t0 = System.nanoTime();
		assertTrue(gate.close(Duration.ofSeconds(2), () -> false));
		long closeMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
		assertTrue(closeMs < 500, "gate.close took " + closeMs + "ms");
		gate.open();
	}

	private JsonNode pollUntilDone(DesktopServer.Running running, String cookie) throws Exception {
		long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
		while (System.nanoTime() < deadline) {
			HttpResponse<String> resp = send(running, cookie, get(running, "/api/desktop/storage-usage"));
			assertEquals(200, resp.statusCode());
			JsonNode node = mapper.readTree(resp.body());
			if ("DONE".equals(node.get("state").asString())) {
				return node;
			}
			Thread.sleep(20);
		}
		throw new AssertionError("Storage usage scan did not reach DONE");
	}

	private static List<String> fieldNames(JsonNode node) {
		List<String> names = new ArrayList<>();
		node.propertyNames().forEach(names::add);
		return names;
	}

	private static List<String> partKeys(JsonNode parts) {
		List<String> keys = new ArrayList<>();
		parts.forEach(p -> keys.add(p.get("key").asString()));
		return keys;
	}

	private static JsonNode partByKey(JsonNode parts, String key) {
		for (JsonNode p : parts) {
			if (key.equals(p.get("key").asString())) {
				return p;
			}
		}
		throw new AssertionError("Missing part " + key);
	}

	private String openSession(DesktopServer.Running running) throws Exception {
		HttpResponse<String> response = http.send(HttpRequest.newBuilder(running.sessionUri()).GET().build(),
				HttpResponse.BodyHandlers.ofString());
		assertEquals(302, response.statusCode());
		String setCookie = response.headers().firstValue("Set-Cookie").orElseThrow();
		return setCookie.substring(0, setCookie.indexOf(';'));
	}

	private HttpRequest get(DesktopServer.Running running, String path) {
		return HttpRequest.newBuilder(running.baseUri().resolve(path)).GET().build();
	}

	private HttpRequest json(DesktopServer.Running running, String method, String path, String body) {
		var pub = body == null || body.isEmpty()
				? HttpRequest.BodyPublishers.noBody()
				: HttpRequest.BodyPublishers.ofString(body);
		var builder = HttpRequest.newBuilder(running.baseUri().resolve(path));
		if (body != null && !body.isEmpty()) {
			builder.header("Content-Type", "application/json");
		}
		return builder.method(method, pub).build();
	}

	private record Part(String filename, byte[] content) {
	}

	private HttpRequest multipart(DesktopServer.Running running, String path, List<Part> parts) throws IOException {
		String boundary = "----usage-integration-test";
		ByteArrayOutputStream body = new ByteArrayOutputStream();
		for (Part part : parts) {
			body.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"files\"; filename=\""
					+ part.filename() + "\"\r\nContent-Type: image/png\r\n\r\n").getBytes(StandardCharsets.UTF_8));
			body.write(part.content());
			body.write("\r\n".getBytes(StandardCharsets.UTF_8));
		}
		body.write(("--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
		return HttpRequest.newBuilder(running.baseUri().resolve(path))
				.header("Content-Type", "multipart/form-data; boundary=" + boundary)
				.POST(HttpRequest.BodyPublishers.ofByteArray(body.toByteArray())).build();
	}

	private HttpResponse<String> send(DesktopServer.Running running, String cookie, HttpRequest prepared) throws Exception {
		HttpRequest.Builder builder = HttpRequest.newBuilder(prepared.uri()).timeout(Duration.ofSeconds(30));
		prepared.headers().map().forEach((name, values) -> {
			if (!name.equalsIgnoreCase("Cookie")) {
				values.forEach(value -> builder.header(name, value));
			}
		});
		if (cookie != null) {
			builder.header("Cookie", cookie);
		}
		builder.method(prepared.method(), prepared.bodyPublisher().orElse(HttpRequest.BodyPublishers.noBody()));
		return http.send(builder.build(), HttpResponse.BodyHandlers.ofString());
	}

	private static byte[] png(Color color) throws IOException {
		BufferedImage image = new BufferedImage(32, 32, BufferedImage.TYPE_INT_RGB);
		var graphics = image.createGraphics();
		graphics.setColor(color);
		graphics.fillRect(0, 0, 32, 32);
		graphics.dispose();
		ByteArrayOutputStream out = new ByteArrayOutputStream();
		ImageIO.write(image, "png", out);
		return out.toByteArray();
	}
}
