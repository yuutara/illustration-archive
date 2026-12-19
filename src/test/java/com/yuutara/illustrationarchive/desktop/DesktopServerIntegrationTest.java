package com.yuutara.illustrationarchive.desktop;

import com.yuutara.illustrationarchive.service.DuplicateIllustrationException;
import com.yuutara.illustrationarchive.service.IllustrationImportResult;
import com.yuutara.illustrationarchive.service.IllustrationImportService;
import com.yuutara.illustrationarchive.service.IllustrationPersistenceService;
import com.yuutara.illustrationarchive.storage.StoredFile;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.support.TransactionTemplate;

import javax.imageio.ImageIO;
import java.awt.Color;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Starts the real desktop PoC (Spring context, Tomcat on 127.0.0.1, file-based H2, Flyway, local media)
 * through the same {@link DesktopServer#start} used by the launcher. Each test uses its own data home.
 */
class DesktopServerIntegrationTest {

	@TempDir
	Path home;

	private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
	private final List<DesktopServer.Running> started = new ArrayList<>();

	@AfterEach
	void closeServers() {
		started.forEach(running -> running.context().close());
		// Logback outlives a closed context inside one JVM; release desktop.log so @TempDir can be deleted.
		((ch.qos.logback.classic.LoggerContext) org.slf4j.LoggerFactory.getILoggerFactory()).reset();
	}

	@Test
	void localWorkflowPersistsAcrossRestartAndReleasesDatabaseAndPort() throws Exception {
		DesktopServer.Running first = start();
		var environment = first.context().getEnvironment();
		assertTrue(environment.getProperty("spring.datasource.url").startsWith("jdbc:h2:file:" + home));
		assertNull(environment.getProperty("ILLUSTRATION_ARCHIVE_DB_URL"), "MySQL local config must not be imported");
		assertEquals("true", environment.getProperty("x.api.enabled"));
		assertEquals("true", environment.getProperty("ai.analysis.enabled"));
		assertEquals("", environment.getProperty("gemini.api-key"), "no key is read from the environment");
		assertEquals("", environment.getProperty("x.oauth.client-secret"), "no secret is read from the environment");
		assertEquals(10, jdbc(first).queryForObject(
				"SELECT COUNT(*) FROM \"flyway_schema_history\" WHERE \"success\" = TRUE AND \"version\" IS NOT NULL", Integer.class));

		String cookie = openSession(first);
		HttpResponse<String> capabilities = send(first, cookie, get(first, "/ui-capabilities.js"));
		assertEquals(200, capabilities.statusCode());
		assertTrue(capabilities.body().contains("xImport: true") && capabilities.body().contains("aiAnalysis: true")
				&& capabilities.body().contains("desktop: true"), capabilities.body());
		byte[] red = png(Color.RED);
		HttpResponse<String> imported = send(first, cookie, multipart(first, "/api/illustrations/import",
				List.of(new Part("red.png", red), new Part("blue.png", png(Color.BLUE)), new Part("red-copy.png", red))));
		assertEquals(200, imported.statusCode(), imported.body());
		assertTrue(imported.body().contains("\"successCount\":2"), imported.body());
		assertTrue(imported.body().contains("\"duplicateCount\":1"), imported.body());

		long illustrationId = jdbc(first).queryForObject(
				"SELECT illustration_id FROM asset WHERE original_filename = 'red.png'", Long.class);
		long assetId = jdbc(first).queryForObject("SELECT id FROM asset WHERE illustration_id = ?", Long.class, illustrationId);
		String storageKey = jdbc(first).queryForObject("SELECT storage_key FROM asset WHERE id = ?", String.class, assetId);
		assertFalse(Path.of(storageKey).isAbsolute(), "storage_key must stay relative");

		String revealPath = "/api/desktop/assets/" + assetId + "/reveal";
		assertEquals(403, send(first, null, json(first, "POST", revealPath, "{}")).statusCode());
		var reveal = send(first, cookie, json(first, "POST", revealPath, "{}"));
		assertEquals(200, reveal.statusCode());
		assertEquals("{\"opened\":false}", reveal.body(), "isolated tests never launch Explorer");
		assertEquals(404, send(first, cookie, json(first, "POST", "/api/desktop/assets/0/reveal", "{}")).statusCode());
		long tagId = createdId(send(first, cookie, json(first, "POST", "/api/tags", "{\"name\":\"Blue Sky\"}")));
		long authorId = createdId(send(first, cookie, json(first, "POST", "/api/authors",
				"{\"displayName\":\"Alice Painter\",\"xUsername\":\"alice_art\"}")));
		HttpResponse<String> patched = send(first, cookie, json(first, "PATCH", "/api/illustrations/" + illustrationId,
				"{\"title\":\"Morning Study\",\"note\":\"Warm light\",\"authorId\":" + authorId
						+ ",\"tagIds\":[" + tagId + "]}"));
		assertEquals(204, patched.statusCode(), patched.body());
		HttpResponse<String> duplicateTag = send(first, cookie, json(first, "POST", "/api/tags", "{\"name\":\"blue sky\"}"));
		assertEquals(409, duplicateTag.statusCode(), duplicateTag.body());
		assertTrue(duplicateTag.body().contains("DUPLICATE_TAG"), duplicateTag.body());
		assertEquals(1, jdbc(first).queryForObject("SELECT COUNT(*) FROM tag", Integer.class),
				"tag names stay case-insensitively unique, as with utf8mb4_unicode_ci");

		for (String query : List.of("morning", "SKY", "@alice_art", "warm")) {
			HttpResponse<String> search = send(first, cookie, get(first, "/api/illustrations?q=" + query));
			assertTrue(search.body().contains("\"totalElements\":1") && search.body().contains("Morning Study"),
					query + " -> " + search.body());
		}

		HttpResponse<byte[]> content = http.send(request(first, cookie, "/api/assets/" + assetId + "/content").GET().build(),
				HttpResponse.BodyHandlers.ofByteArray());
		assertEquals(200, content.statusCode());
		assertArrayEquals(red, content.body());
		assertEquals(200, send(first, cookie, get(first, "/api/assets/" + assetId + "/thumbnail")).statusCode());
		assertEquals(2, originalFiles().size());

		int firstPort = first.port();
		first.context().close();
		started.remove(first);
		try (ServerSocket ignored = new ServerSocket(firstPort, 1, InetAddress.getLoopbackAddress())) {
			// Exit released the port.
		}
		assertFalse(Files.exists(home.resolve("data").resolve("archive.lock.db")), "Exit released the H2 file lock");

		DesktopServer.Running second = start();
		assertEquals(403, send(second, cookie, get(second, "/api/illustrations")).statusCode(),
				"a previous launch's session must not work after restart");
		String secondCookie = openSession(second);
		HttpResponse<String> gallery = send(second, secondCookie, get(second, "/api/illustrations"));
		assertTrue(gallery.body().contains("\"totalElements\":2") && gallery.body().contains("Morning Study"), gallery.body());
		HttpResponse<String> detail = send(second, secondCookie, get(second, "/api/illustrations/" + illustrationId));
		assertTrue(detail.body().contains("Alice Painter") && detail.body().contains("Blue Sky"), detail.body());

		assertEquals(204, send(second, secondCookie, request(second, secondCookie, "/api/illustrations/" + illustrationId)
				.DELETE().build()).statusCode());
		assertEquals(404, send(second, secondCookie, json(second, "POST", revealPath, "{}")).statusCode());
		assertNotNull(jdbc(second).queryForObject("SELECT trashed_at FROM illustration WHERE id = ?", Object.class, illustrationId));
		assertEquals(404, send(second, secondCookie, get(second, "/api/illustrations/" + illustrationId)).statusCode());
		assertEquals(200, send(second, secondCookie, json(second, "POST", "/api/trash/purge",
				"{\"ids\":[" + illustrationId + "]}")).statusCode());
		assertEquals(0, jdbc(second).queryForObject("SELECT COUNT(*) FROM asset WHERE id = ?", Integer.class, assetId));
		assertFalse(Files.exists(media().resolve(storageKey)));
		assertEquals(1, originalFiles().size());
		try (Stream<Path> thumbnails = Files.walk(media().resolve("thumbnails"))) {
			assertEquals(1, thumbnails.filter(Files::isRegularFile).count());
		}
	}

	@Test
	void cGalleryIsServedBehindTheLaunchSessionAndReadsAPagedMultiPageLibraryAcrossRestart() throws Exception {
		DesktopServer.Running first = start();
		List<String> pageFiles = List.of("/c/", "/c/x.html", "/c/trash.html", "/c/settings.html", "/c/archive-client.js", "/c/c-gallery.js", "/c/c-filters.js", "/c/c-editor.js", "/c/c-import.js", "/c/c-delete.js", "/c/c-batch.js", "/c/c-trash.js", "/c/fx.js", "/c/theme-mode.js",
				"/c/shell.js", "/c/c-ai.js", "/c/c-x-model.js", "/c/c-x.js", "/c/c-settings.js", "/c/c-backup.js", "/c/c-usage.js",
				"/c/gallery.css", "/c/motion.css", "/c/fx.css", "/c/theme-quiet.css", "/c/c.css", "/c/app.css");
		for (String path : pageFiles) {
			assertEquals(403, send(first, null, get(first, path)).statusCode(), path + " must need the launch session");
		}
		String cookie = openSession(first);
		for (String path : pageFiles) {
			assertEquals(200, send(first, cookie, get(first, path)).statusCode(), path);
		}
		assertTrue(send(first, cookie, get(first, "/c/")).body().contains("id=\"wall\""));
		String oldGallery = send(first, cookie, get(first, "/")).body();
		assertTrue(oldGallery.contains("browse-toolbar") && oldGallery.contains("app.js"), "old gallery stays at /");
		assertTrue(oldGallery.contains("href=\"/c/\""), "old gallery links to the new one");

		var library = CGalleryTestLibrary.build(first, 24);
		assertEquals(24 - (1 + 2 + 3), library.works(), "groups of 2, 3 and 4 pages merge into three works");
		var gallery = first.context().getBean(com.yuutara.illustrationarchive.service.IllustrationGalleryService.class);
		var query = com.yuutara.illustrationarchive.dto.IllustrationGalleryQuery.withIds(null, null, null);
		var page0 = gallery.getGallery(0, 10, query);
		var page1 = gallery.getGallery(1, 10, query);
		var page2 = gallery.getGallery(2, 10, query);
		assertEquals(library.works(), page0.totalElements());
		assertEquals(2, page0.totalPages());
		assertEquals(List.of(10, 8, 0), List.of(page0.items().size(), page1.items().size(), page2.items().size()));
		var seen = new java.util.HashSet<Long>();
		Stream.of(page0, page1).flatMap(p -> p.items().stream()).forEach(item -> assertTrue(seen.add(item.id()), "no work twice"));
		assertEquals(library.works(), seen.size());
		for (long id : library.multiPageIds()) {
			var item = Stream.of(page0, page1).flatMap(p -> p.items().stream()).filter(i -> i.id() == id).findFirst().orElseThrow();
			assertTrue(item.assetCount() >= 2, "multi-page work " + id);
			assertEquals(item.assetCount(), item.assets().size());
			for (int n = 0; n < item.assets().size(); n++) {
				assertEquals(n, item.assets().get(n).sortOrder(), "pages are listed in order");
			}
			assertEquals(item.assets().get(0).id(), item.coverAssetId(), "the first page is the cover");
		}
		HttpResponse<String> http0 = send(first, cookie, get(first, "/api/illustrations?page=0&size=10"));
		assertEquals(200, http0.statusCode());
		assertTrue(http0.body().contains("\"totalElements\":" + library.works()), http0.body());

		// Thumbnail fallback inputs: a GIF has no thumbnail, and one JPEG lost its thumbnail file; both originals load.
		for (long assetId : List.of(library.gifAssetId(), library.missingThumbnailAssetId())) {
			assertEquals(404, send(first, cookie, get(first, "/api/assets/" + assetId + "/thumbnail")).statusCode());
			assertEquals(200, send(first, cookie, get(first, "/api/assets/" + assetId + "/content")).statusCode());
		}

		first.context().close();
		started.remove(first);
		DesktopServer.Running second = start();
		String secondCookie = openSession(second);
		assertEquals(403, send(second, cookie, get(second, "/c/")).statusCode(), "the previous launch's session is gone");
		assertEquals(200, send(second, secondCookie, get(second, "/c/")).statusCode());
		HttpResponse<String> afterRestart = send(second, secondCookie, get(second, "/api/illustrations?page=1&size=10"));
		assertTrue(afterRestart.body().contains("\"totalElements\":" + library.works()), afterRestart.body());
		long multi = library.multiPageIds().get(library.multiPageIds().size() - 1);
		HttpResponse<String> detail = send(second, secondCookie, get(second, "/api/illustrations/" + multi));
		assertTrue(detail.body().contains("c-test-") && detail.body().contains("系列"), detail.body());
	}

	/**
	 * The C gallery's search and filters rely on the existing list API: authors OR'd, tags OR'd, and the two groups and
	 * the keyword AND'd, over the whole library. Expectations are computed here from raw rows, independent of the SQL.
	 */
	@Test
	void cGallerySearchAndCombinedFiltersSpanPagesAndCandidatesPagePastTheFirstPage() throws Exception {
		DesktopServer.Running running = start();
		String cookie = openSession(running);
		CGalleryTestLibrary.build(running, 48);
		JdbcTemplate jdbc = jdbc(running);
		Map<Long, String> text = new java.util.HashMap<>();
		Map<Long, Long> authorOf = new java.util.HashMap<>();
		Map<Long, java.util.Set<Long>> tagsOf = new java.util.HashMap<>();
		jdbc.query("SELECT i.id, i.title, i.note, i.author_id, a.display_name, a.x_username FROM illustration i "
				+ "LEFT JOIN author a ON a.id = i.author_id", (java.sql.ResultSet row) -> {
			long id = row.getLong("id");
			text.put(id, String.join("\n", java.util.Objects.toString(row.getString("title"), ""),
					java.util.Objects.toString(row.getString("note"), ""), java.util.Objects.toString(row.getString("display_name"), ""),
					java.util.Objects.toString(row.getString("x_username"), "")));
			authorOf.put(id, row.getObject("author_id") == null ? null : row.getLong("author_id"));
			tagsOf.put(id, new java.util.HashSet<>());
		});
		jdbc.query("SELECT it.illustration_id, it.tag_id, t.name FROM illustration_tag it JOIN tag t ON t.id = it.tag_id",
				(java.sql.ResultSet row) -> {
					tagsOf.get(row.getLong(1)).add(row.getLong(2));
					text.merge(row.getLong(1), "\n" + row.getString(3), String::concat);
				});
		long amamiya = jdbc.queryForObject("SELECT id FROM author WHERE display_name = '雨宫ゆき'", Long.class);
		long lumen = jdbc.queryForObject("SELECT id FROM author WHERE display_name = 'Lumen Kiln'", Long.class);
		long sea = jdbc.queryForObject("SELECT id FROM tag WHERE name = '海'", Long.class);
		long warm = jdbc.queryForObject("SELECT id FROM tag WHERE name = '暖色'", Long.class);

		record Case(String q, List<Long> authors, List<Long> tags) {
		}
		for (Case c : List.of(
				new Case("海边", List.of(), List.of()),
				new Case("kiln", List.of(), List.of()), // a title and an author name, case-insensitively
				new Case(null, List.of(amamiya, lumen), List.of()),
				new Case(null, List.of(), List.of(sea, warm)),
				new Case(null, List.of(amamiya, lumen), List.of(sea, warm)),
				new Case("kiln", List.of(amamiya, lumen), List.of(sea, warm)),
				new Case(null, List.of(), List.of(999_999L)))) {
			java.util.Set<Long> expected = new java.util.TreeSet<>();
			text.forEach((id, haystack) -> {
				boolean byText = c.q() == null || haystack.toLowerCase(java.util.Locale.ROOT).contains(c.q().toLowerCase(java.util.Locale.ROOT));
				boolean byAuthor = c.authors().isEmpty() || authorOf.get(id) != null && c.authors().contains(authorOf.get(id));
				boolean byTag = c.tags().isEmpty() || c.tags().stream().anyMatch(tagsOf.get(id)::contains);
				if (byText && byAuthor && byTag) expected.add(id);
			});
			StringBuilder filter = new StringBuilder();
			if (c.q() != null) filter.append("&q=").append(java.net.URLEncoder.encode(c.q(), StandardCharsets.UTF_8));
			c.authors().forEach(id -> filter.append("&authorId=").append(id));
			c.tags().forEach(id -> filter.append("&tagId=").append(id));

			assertEquals(expected, pagesOfFour(running, cookie, filter.toString(), expected.size(), c.toString()), c.toString());
		}
		assertTrue(text.values().stream().filter(t -> t.contains("海边")).count() > 4, "the keyword case spans pages of 4");

		// "@handle" matches the author's X username in any letter case, like the plain username does.
		java.util.Set<Long> byAmamiya = new java.util.TreeSet<>();
		authorOf.forEach((id, author) -> { if (Long.valueOf(amamiya).equals(author)) byAmamiya.add(id); });
		assertTrue(byAmamiya.size() > 4, "the handle case spans pages of 4");
		for (String handle : List.of("@amamiya_yuki", "@AMAMIYA_YUKI", "@Amamiya_Yuki", "AMAMIYA_YUKI", "@amamiya")) {
			String filter = "&q=" + java.net.URLEncoder.encode(handle, StandardCharsets.UTF_8);
			assertEquals(byAmamiya, pagesOfFour(running, cookie, filter, byAmamiya.size(), handle), handle);
		}

		// Untagged combined with an author and with sorts, over HTTP and across pages of 4.
		java.util.Set<Long> untagged = new java.util.TreeSet<>();
		tagsOf.forEach((id, tags) -> { if (tags.isEmpty()) untagged.add(id); });
		java.util.Set<Long> untaggedByAmamiya = new java.util.TreeSet<>(untagged);
		untaggedByAmamiya.retainAll(byAmamiya);
		assertTrue(untagged.size() > 4, "the untagged case spans pages of 4");
		assertEquals(untagged, pagesOfFour(running, cookie, "&untagged=true", untagged.size(), "untagged"));
		assertEquals(untaggedByAmamiya, pagesOfFour(running, cookie, "&untagged=true&authorId=" + amamiya,
				untaggedByAmamiya.size(), "untagged by author"));
		for (String sort : List.of("newest", "oldest", "title", "author")) {
			assertEquals(new java.util.TreeSet<>(text.keySet()),
					pagesOfFour(running, cookie, "&sort=" + sort, text.size(), sort), sort);
		}
		assertEquals(400, send(running, cookie, get(running, "/api/illustrations?sort=size")).statusCode());
		var echoed = mapper.readTree(send(running, cookie, get(running, "/api/illustrations?size=1&untagged=true&sort=TITLE")).body()).get("filters");
		assertTrue(echoed.get("untagged").asBoolean());
		assertEquals("title", echoed.get("sort").asString());

		var filters = mapper.readTree(send(running, cookie, get(running, "/api/illustrations?size=1&authorId=" + amamiya
				+ "&authorId=" + lumen + "&tagId=999999")).body()).get("filters");
		assertEquals(java.util.Set.of("雨宫ゆき", "Lumen Kiln"), names(filters.get("authors"), "displayName"),
				"the response names the selected authors for the filter chips");
		assertEquals(java.util.Set.of(), names(filters.get("tags"), "name"), "a deleted tag id comes back without a name");

		// Candidates: 3 + 40 authors and 5 + 40 tags. Paged the way the picker does (30 at a time), the real CJK names
		// sort past the first page, the pages do not overlap, and a short page ends the list.
		for (String kind : List.of("authors", "tags")) {
			String field = kind.equals("authors") ? "displayName" : "name";
			assertEquals(20, mapper.readTree(send(running, cookie, get(running, "/api/" + kind)).body()).size(), "default limit");
			List<java.util.Set<String>> pages = new ArrayList<>();
			for (int offset = 0; ; offset += 30) {
				var page = mapper.readTree(send(running, cookie, get(running, "/api/" + kind + "?limit=30&offset=" + offset)).body());
				pages.add(names(page, field));
				if (page.size() < 30) break;
			}
			int real = kind.equals("authors") ? 3 : 5;
			int total = real + CGalleryTestLibrary.FILLER_FACETS;
			assertEquals((total + 29) / 30, pages.size(), kind);
			var all = new java.util.HashSet<String>();
			pages.forEach(all::addAll);
			assertEquals(total, all.size(), kind + " pages do not overlap");
			String beyond = kind.equals("authors") ? "千秋" : "海";
			assertFalse(pages.get(0).contains(beyond), beyond + " is not on the first page of " + kind);
			assertTrue(pages.get(pages.size() - 1).contains(beyond), beyond + " is on the last page of " + kind);
			var found = mapper.readTree(send(running, cookie, get(running, "/api/" + kind + "?limit=30&offset=0&keyword="
					+ java.net.URLEncoder.encode(beyond, StandardCharsets.UTF_8))).body());
			assertTrue(names(found, field).contains(beyond), "keyword search finds " + beyond);
		}
	}

	/**
	 * The C gallery's single-work editor relies on the existing PATCH contract on the desktop (H2) server: only the
	 * fields sent change, null clears the author and [] clears the tags, success is 204 with no body, a request naming
	 * an unknown author or tag changes nothing, the launch session still guards writes, and edits survive a restart.
	 */
	@Test
	void cGalleryEditPatchesOnlySentFieldsClearsAuthorAndTagsRejectsUnknownIdsAtomicallyAndPersists() throws Exception {
		DesktopServer.Running first = start();
		String cookie = openSession(first);
		CGalleryTestLibrary.build(first, 24);
		JdbcTemplate jdbc = jdbc(first);
		long id = jdbc.queryForObject("SELECT MIN(i.id) FROM illustration i WHERE i.author_id IS NOT NULL "
				+ "AND EXISTS (SELECT 1 FROM illustration_tag it WHERE it.illustration_id = i.id)", Long.class);
		var before = detail(first, cookie, id);
		long authorId = before.get("author").get("id").asLong();
		List<Long> tagIds = new ArrayList<>();
		before.get("tags").forEach(tag -> tagIds.add(tag.get("id").asLong()));
		long sea = jdbc.queryForObject("SELECT id FROM tag WHERE name = '海'", Long.class);

		// Text fields only: author and tags are not sent and stay as they were
		HttpResponse<String> text = patch(first, cookie, id, "{\"title\":\"编辑后的标题\",\"note\":\"新的备注\",\"sourceUrl\":null}");
		assertEquals(204, text.statusCode(), text.body());
		assertEquals("", text.body(), "204 carries no body");
		var afterText = detail(first, cookie, id);
		assertEquals("编辑后的标题", afterText.get("title").asString());
		assertEquals("新的备注", afterText.get("note").asString());
		assertTrue(afterText.get("sourceUrl").isNull());
		assertEquals(authorId, afterText.get("author").get("id").asLong());
		assertEquals(tagIds.size(), afterText.get("tags").size());

		// Unknown author or tag: the whole request fails and nothing in it is applied
		for (String body : List.of("{\"title\":\"不应写入\",\"authorId\":999999}",
				"{\"note\":\"不应写入\",\"tagIds\":[" + sea + ",999999]}",
				"{\"title\":\"不应写入\",\"tagIds\":null}")) {
			HttpResponse<String> rejected = patch(first, cookie, id, body);
			assertTrue(rejected.statusCode() >= 400, body + " -> " + rejected.statusCode());
			var unchanged = detail(first, cookie, id);
			assertEquals("编辑后的标题", unchanged.get("title").asString(), body);
			assertEquals("新的备注", unchanged.get("note").asString(), body);
			assertEquals(authorId, unchanged.get("author").get("id").asLong(), body);
			assertEquals(tagIds.size(), unchanged.get("tags").size(), body);
		}

		// The launch session still guards writes
		assertEquals(403, send(first, null, json(first, "PATCH", "/api/illustrations/" + id, "{\"title\":\"x\"}")).statusCode());
		HttpRequest crossOrigin = request(first, cookie, "/api/illustrations/" + id).header("Origin", "http://localhost:3000")
				.header("Content-Type", "application/json").method("PATCH", HttpRequest.BodyPublishers.ofString("{\"title\":\"x\"}")).build();
		assertEquals(403, send(first, cookie, crossOrigin).statusCode());
		assertEquals("编辑后的标题", detail(first, cookie, id).get("title").asString());

		// Clear author (null) and tags ([]); the work then leaves a tag filter it used to match
		boolean hadSea = tagIds.contains(sea);
		assertEquals(204, patch(first, cookie, id, "{\"authorId\":null,\"tagIds\":[]}").statusCode());
		var cleared = detail(first, cookie, id);
		assertTrue(cleared.get("author").isNull());
		assertEquals(0, cleared.get("tags").size());
		assertEquals("编辑后的标题", cleared.get("title").asString(), "fields not sent are kept");
		var seaList = mapper.readTree(send(first, cookie, get(first, "/api/illustrations?size=100&tagId=" + sea)).body());
		List<Long> seaIds = new ArrayList<>();
		seaList.get("items").forEach(item -> seaIds.add(item.get("id").asLong()));
		assertFalse(seaIds.contains(id), "the cleared work no longer matches the tag filter");
		if (hadSea) {
			assertEquals(jdbc.queryForObject("SELECT COUNT(DISTINCT illustration_id) FROM illustration_tag WHERE tag_id = ?",
					Long.class, sea), seaList.get("totalElements").asLong());
		}

		// Edits persist across a restart of the desktop server on the same home
		first.context().close();
		started.remove(first);
		DesktopServer.Running second = start();
		String secondCookie = openSession(second);
		var persisted = detail(second, secondCookie, id);
		assertEquals("编辑后的标题", persisted.get("title").asString());
		assertEquals("新的备注", persisted.get("note").asString());
		assertTrue(persisted.get("author").isNull());
		assertEquals(0, persisted.get("tags").size());
	}

	/**
	 * The C gallery imports one file per request to the existing batch endpoint and reads each item's result. On the
	 * desktop (H2) server: same names with different content are separate works, the same content under another name
	 * is reported as a duplicate of the first, forged images fail without leaving rows or files, a mixed request keeps
	 * its items in order, and the launch session still guards the endpoint.
	 */
	@Test
	void cGalleryImportOneFilePerRequestKeepsDedupValidationAndCleanupOnH2() throws Exception {
		DesktopServer.Running running = start();
		String cookie = openSession(running);
		byte[] red = png(Color.RED);
		byte[] blue = png(Color.BLUE);
		byte[] green = png(Color.GREEN);

		var first = importOne(running, cookie, "red.png", red);
		assertEquals("SUCCESS", first.get("status").asString());
		long redId = first.get("illustrationId").asLong();
		assertEquals("SUCCESS", importOne(running, cookie, "blue.png", blue).get("status").asString());
		var sameName = importOne(running, cookie, "red.png", green);
		assertEquals("SUCCESS", sameName.get("status").asString(), "a different picture with the same name is a new work");
		assertNotEquals(redId, sameName.get("illustrationId").asLong());
		var renamed = importOne(running, cookie, "renamed-red.png", red);
		assertEquals("DUPLICATE", renamed.get("status").asString(), "the same content under another name is a duplicate");
		assertEquals(redId, renamed.get("illustrationId").asLong(), "the duplicate points at the work already in the library");
		var forged = importOne(running, cookie, "forged.png", "not an image at all".getBytes(StandardCharsets.UTF_8));
		assertEquals("FAILED", forged.get("status").asString());
		assertEquals("INVALID_FILE", forged.get("errorCode").asString());
		var mismatch = importOne(running, cookie, "photo.jpg", png(Color.MAGENTA));
		assertEquals("FAILED", mismatch.get("status").asString(), "a PNG named .jpg is rejected");
		assertEquals("INVALID_FILE", mismatch.get("errorCode").asString());

		// One request with several files: results stay in file order and one failure does not stop the others
		HttpResponse<String> mixed = send(running, cookie, multipart(running, "/api/illustrations/import", List.of(
				new Part("yellow.png", png(Color.YELLOW)), new Part("blue-again.png", blue),
				new Part("notes.gif", "just some text".getBytes(StandardCharsets.US_ASCII)), new Part("cyan.png", png(Color.CYAN)))));
		assertEquals(200, mixed.statusCode(), mixed.body());
		var items = mapper.readTree(mixed.body()).get("items");
		List<String> statuses = new ArrayList<>();
		items.forEach(item -> statuses.add(item.get("filename").asString() + ":" + item.get("status").asString()));
		assertEquals(List.of("yellow.png:SUCCESS", "blue-again.png:DUPLICATE", "notes.gif:FAILED", "cyan.png:SUCCESS"), statuses);

		// Rows and files: 5 works (red, blue, green, yellow, cyan), one asset and one original file each; failures left nothing
		assertEquals(5, jdbc(running).queryForObject("SELECT COUNT(*) FROM illustration", Integer.class));
		assertEquals(5, jdbc(running).queryForObject("SELECT COUNT(*) FROM asset", Integer.class));
		assertEquals(5, originalFiles().size());
		try (Stream<Path> thumbnails = Files.walk(media().resolve("thumbnails"))) {
			assertEquals(5, thumbnails.filter(Files::isRegularFile).count());
		}
		var list = mapper.readTree(send(running, cookie, get(running, "/api/illustrations?page=0&size=30")).body());
		assertEquals(5, list.get("totalElements").asLong(), "the gallery list sees the new works");

		// A header-only file used to count as imported and then never display
		var headerOnly = importOne(running, cookie, "truncated.gif", "GIF89a?".getBytes(StandardCharsets.US_ASCII));
		assertEquals("FAILED", headerOnly.get("status").asString());
		assertEquals(5, originalFiles().size(), "a rejected file leaves nothing on disk");

		// The launch session still guards imports, and a rejected request stores nothing
		assertEquals(403, send(running, null, multipart(running, "/api/illustrations/import",
				List.of(new Part("intruder.png", png(Color.ORANGE))))).statusCode());
		HttpRequest crossOrigin = HttpRequest.newBuilder(multipart(running, "/api/illustrations/import",
				List.of(new Part("intruder.png", png(Color.ORANGE)))), (name, value) -> true)
				.header("Origin", "http://localhost:3000").build();
		assertEquals(403, send(running, cookie, crossOrigin).statusCode());
		assertEquals(5, jdbc(running).queryForObject("SELECT COUNT(*) FROM illustration", Integer.class));
		assertEquals(5, originalFiles().size());
	}

	/**
	 * The C gallery deletes through the existing DELETE endpoint: the rows go in one transaction and the original and
	 * thumbnail files are removed after it commits. Every other work keeps its rows and files, and a refused request
	 * deletes nothing.
	 */
	@Test
	void cGalleryDeleteRemovesOneWorkWithAllItsPagesAndFilesAndLeavesTheRestIntact() throws Exception {
		DesktopServer.Running running = start();
		String cookie = openSession(running);
		var library = CGalleryTestLibrary.build(running, 12);
		assertEquals(12 - 1 - 2, library.works(), "pages {2,3} and {8,9,10} form two multi-page works");
		JdbcTemplate jdbc = jdbc(running);
		long multi = library.multiPageIds().get(1);
		long single = jdbc.queryForObject("SELECT MIN(illustration_id) FROM asset GROUP BY illustration_id HAVING COUNT(*) = 1"
				+ " ORDER BY MIN(illustration_id) LIMIT 1", Long.class);
		List<String> multiKeys = jdbc.queryForList("SELECT storage_key FROM asset WHERE illustration_id = ?", String.class, multi);
		List<String> singleKeys = jdbc.queryForList("SELECT storage_key FROM asset WHERE illustration_id = ?", String.class, single);
		assertEquals(3, multiKeys.size());
		assertEquals(1, singleKeys.size());
		long tagId = jdbc.queryForObject("SELECT MIN(id) FROM tag", Long.class);
		assertEquals(204, patch(running, cookie, multi, "{\"tagIds\":[" + tagId + "]}").statusCode(), "give it a tag link to clean up");
		assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM illustration_tag WHERE illustration_id = ?", Integer.class, multi));
		int tags = jdbc.queryForObject("SELECT COUNT(*) FROM tag", Integer.class);
		int authors = jdbc.queryForObject("SELECT COUNT(*) FROM author", Integer.class);
		java.util.Set<Path> filesBefore = allFiles();
		for (String key : multiKeys) {
			assertTrue(filesBefore.contains(media().resolve(key)), key);
			assertTrue(filesBefore.contains(media().resolve("thumbnails").resolve(key)), "JPEG / PNG pages have thumbnails: " + key);
		}

		// Without the launch session, or from another origin, nothing is deleted
		assertEquals(403, send(running, null, request(running, null, "/api/illustrations/" + multi).DELETE().build()).statusCode());
		HttpRequest crossOrigin = request(running, cookie, "/api/illustrations/" + multi).header("Origin", "http://localhost:3000")
				.DELETE().build();
		assertEquals(403, send(running, cookie, crossOrigin).statusCode());
		assertEquals(library.works(), jdbc.queryForObject("SELECT COUNT(*) FROM illustration", Integer.class));
		assertEquals(filesBefore, allFiles());

		// The multi-page work moves to Trash on desktop DELETE; its files stay until permanently purged.
		assertEquals(204, send(running, cookie, request(running, cookie, "/api/illustrations/" + multi).DELETE().build()).statusCode());
		assertNotNull(jdbc.queryForObject("SELECT trashed_at FROM illustration WHERE id = ?", Object.class, multi));
		assertEquals(filesBefore, allFiles(), "trashing keeps originals and thumbnails until purge");
		assertEquals(404, send(running, cookie, request(running, cookie, "/api/illustrations/" + multi).DELETE().build()).statusCode());
		assertEquals(404, send(running, cookie, get(running, "/api/illustrations/" + multi)).statusCode());
		assertEquals(404, patch(running, cookie, multi, "{\"title\":\"too late\"}").statusCode());

		HttpResponse<String> purged = send(running, cookie, json(running, "POST", "/api/trash/purge", "{\"ids\":[" + multi + "]}"));
		assertEquals(200, purged.statusCode(), purged.body());
		assertTrue(purged.body().contains("\"purgedCount\":1"), purged.body());
		assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM illustration WHERE id = ?", Integer.class, multi));
		assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM asset WHERE illustration_id = ?", Integer.class, multi));
		assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM illustration_tag WHERE illustration_id = ?", Integer.class, multi));
		java.util.Set<Path> expected = new java.util.HashSet<>(filesBefore);
		multiKeys.forEach(key -> {
			expected.remove(media().resolve(key));
			expected.remove(media().resolve("thumbnails").resolve(key));
		});
		assertEquals(expected, allFiles(), "exactly the purged work's originals and thumbnails are gone");
		assertEquals(tags, jdbc.queryForObject("SELECT COUNT(*) FROM tag", Integer.class), "tags themselves stay");
		assertEquals(authors, jdbc.queryForObject("SELECT COUNT(*) FROM author", Integer.class), "authors themselves stay");

		// What the C gallery sees afterwards: deleting again is 404, and re-reading the detail (its check after a lost
		// reply) is 404 too
		assertEquals(404, send(running, cookie, request(running, cookie, "/api/illustrations/" + multi).DELETE().build()).statusCode());
		assertEquals(404, send(running, cookie, get(running, "/api/illustrations/" + multi)).statusCode());
		assertEquals(404, patch(running, cookie, multi, "{\"title\":\"too late\"}").statusCode());
		long neverExisted = 999_999;
		assertEquals(404, send(running, cookie, get(running, "/api/illustrations/" + neverExisted)).statusCode());
		assertEquals(404, patch(running, cookie, neverExisted, "{\"title\":\"x\"}").statusCode());
		assertEquals(404, send(running, cookie, request(running, cookie, "/api/illustrations/" + neverExisted).DELETE().build())
				.statusCode());
		assertEquals(403, send(running, null, request(running, null, "/api/illustrations/" + neverExisted).DELETE().build())
				.statusCode(), "the access guard still answers first");
		assertEquals(expected, allFiles(), "the 404 requests changed nothing");

		// A single-image work: desktop DELETE moves to Trash, then Trash purge removes its row & files
		assertEquals(204, send(running, cookie, request(running, cookie, "/api/illustrations/" + single).DELETE().build()).statusCode());
		assertEquals(200, send(running, cookie, json(running, "POST", "/api/trash/purge", "{\"ids\":[" + single + "]}")).statusCode());
		assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM asset WHERE illustration_id = ?", Integer.class, single));
		expected.remove(media().resolve(singleKeys.get(0)));
		expected.remove(media().resolve("thumbnails").resolve(singleKeys.get(0)));
		assertEquals(expected, allFiles());

		// The other works are untouched and still readable, and the list pages through them once each
		var remaining = pagesOfFour(running, cookie, "", library.works() - 2, "after deleting two works");
		assertFalse(remaining.contains(multi) || remaining.contains(single));
		long otherMulti = library.multiPageIds().get(0);
		assertTrue(remaining.contains(otherMulti));
		assertEquals(2, detail(running, cookie, otherMulti).get("assets").size());
		for (long assetId : jdbc.queryForList("SELECT id FROM asset", Long.class)) {
			assertEquals(200, send(running, cookie, get(running, "/api/assets/" + assetId + "/content")).statusCode(), "asset " + assetId);
		}
	}

	private java.util.Set<Path> allFiles() throws IOException {
		try (Stream<Path> files = Files.walk(media())) {
			return files.filter(Files::isRegularFile).collect(java.util.stream.Collectors.toSet());
		}
	}

	/**
	 * The C gallery's batch panel over real HTTP, the launch session and the isolated H2 database. The rollback case
	 * forces the tag insert to fail after the author update has run, so it proves the transaction spans the whole
	 * request through Spring, which a hand-built service could not show.
	 */
	@Test
	void cGalleryBatchUpdateAppliesToEverySelectedWorkOrToNone() throws Exception {
		DesktopServer.Running running = start();
		String cookie = openSession(running);
		CGalleryTestLibrary.build(running, 24);
		JdbcTemplate jdbc = jdbc(running);
		List<Long> ids = jdbc.queryForList("SELECT id FROM illustration ORDER BY id LIMIT 3", Long.class);
		long other = jdbc.queryForObject("SELECT MAX(id) FROM illustration", Long.class);
		String idList = ids.toString();
		long lumen = jdbc.queryForObject("SELECT id FROM author WHERE display_name = 'Lumen Kiln'", Long.class);
		long sea = jdbc.queryForObject("SELECT id FROM tag WHERE name = '海'", Long.class);
		jdbc.update("DELETE FROM illustration_tag WHERE illustration_id = ?", ids.get(0));
		jdbc.update("INSERT INTO illustration_tag (illustration_id, tag_id) VALUES (?, ?)", ids.get(0), sea);
		String otherAuthor = String.valueOf(jdbc.queryForObject("SELECT author_id FROM illustration WHERE id = ?", Long.class, other));

		// No session: the launch guard still covers both endpoints
		for (String path : List.of("/metadata", "/tags")) {
			assertEquals(403, send(running, null, request(running, null, "/api/illustrations/batch" + path)
					.header("Content-Type", "application/json")
					.POST(HttpRequest.BodyPublishers.ofString("{\"ids\":" + idList + "}")).build()).statusCode());
		}

		HttpResponse<String> done = batch(running, cookie, "/metadata",
				"{\"ids\":" + idList + ",\"authorId\":" + lumen + ",\"addTagIds\":[" + sea + "]}");
		assertEquals(204, done.statusCode(), done.body());
		assertEquals("", done.body());
		for (long id : ids) {
			var work = detail(running, cookie, id);
			assertEquals(lumen, work.get("author").get("id").asLong());
			assertEquals(1, names(work.get("tags"), "name").stream().filter("海"::equals).count());
		}
		assertEquals(otherAuthor, String.valueOf(jdbc.queryForObject("SELECT author_id FROM illustration WHERE id = ?", Long.class, other)));
		var counts = mapper.readTree(batch(running, cookie, "/tags", "{\"ids\":" + idList + "}").body());
		assertTrue(java.util.stream.StreamSupport.stream(counts.spliterator(), false)
				.anyMatch(tag -> tag.get("id").asLong() == sea && tag.get("count").asLong() == 3));

		// An explicit null clears the author; leaving it out keeps it
		assertEquals(204, batch(running, cookie, "/metadata", "{\"ids\":" + idList + ",\"removeTagIds\":[" + sea + "]}").statusCode());
		assertEquals(lumen, detail(running, cookie, ids.get(1)).get("author").get("id").asLong());
		assertEquals(204, batch(running, cookie, "/metadata", "{\"ids\":" + idList + ",\"authorId\":null}").statusCode());
		assertTrue(detail(running, cookie, ids.get(1)).get("author").isNull());

		// A missing work, or nothing to change: refused, nothing applied
		assertEquals(404, batch(running, cookie, "/metadata", "{\"ids\":[" + ids.get(0) + ",999999],\"authorId\":" + lumen + "}").statusCode());
		assertTrue(detail(running, cookie, ids.get(0)).get("author").isNull());
		assertEquals(400, batch(running, cookie, "/metadata", "{\"ids\":" + idList + "}").statusCode());
		assertEquals(400, batch(running, cookie, "/metadata", "{\"ids\":[],\"authorId\":null}").statusCode());

		// The tag insert fails after the author update already ran: the whole request rolls back
		jdbc.update("INSERT INTO tag (name) VALUES ('批量回滚用')");
		long blocked = jdbc.queryForObject("SELECT id FROM tag WHERE name = '批量回滚用'", Long.class);
		jdbc.execute("ALTER TABLE illustration_tag ADD CONSTRAINT batch_rollback_probe CHECK (tag_id <> " + blocked + ")");
		HttpResponse<String> failed = batch(running, cookie, "/metadata",
				"{\"ids\":" + idList + ",\"authorId\":" + lumen + ",\"addTagIds\":[" + blocked + "]}");
		assertTrue(failed.statusCode() >= 500, "status " + failed.statusCode());
		assertEquals(0L, jdbc.queryForObject("SELECT COUNT(author_id) FROM illustration WHERE id IN ("
				+ idList.substring(1, idList.length() - 1) + ")", Long.class), "the author update was rolled back");
		jdbc.execute("ALTER TABLE illustration_tag DROP CONSTRAINT batch_rollback_probe");
	}

	private HttpResponse<String> batch(DesktopServer.Running running, String cookie, String path, String body) throws Exception {
		return send(running, cookie, request(running, cookie, "/api/illustrations/batch" + path)
				.header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(body)).build());
	}

	private tools.jackson.databind.JsonNode importOne(DesktopServer.Running running, String cookie, String name, byte[] content)
			throws Exception {
		HttpResponse<String> response = send(running, cookie, multipart(running, "/api/illustrations/import",
				List.of(new Part(name, content))));
		assertEquals(200, response.statusCode(), response.body());
		var result = mapper.readTree(response.body());
		assertEquals(1, result.get("total").asInt());
		return result.get("items").get(0);
	}

	private HttpResponse<String> patch(DesktopServer.Running running, String cookie, long id, String body) throws Exception {
		return send(running, cookie, json(running, "PATCH", "/api/illustrations/" + id, body));
	}

	private tools.jackson.databind.JsonNode detail(DesktopServer.Running running, String cookie, long id) throws Exception {
		HttpResponse<String> response = send(running, cookie, get(running, "/api/illustrations/" + id));
		assertEquals(200, response.statusCode(), response.body());
		return mapper.readTree(response.body());
	}

	private final tools.jackson.databind.ObjectMapper mapper = new tools.jackson.databind.ObjectMapper();

	/** Reads every page of 4 for a list filter; each page reports the same total and no work appears twice. */
	private java.util.Set<Long> pagesOfFour(DesktopServer.Running running, String cookie, String filter, int expectedTotal,
			String label) throws Exception {
		List<Long> seen = new ArrayList<>();
		int pages = 0;
		for (int page = 0; ; page++) {
			var body = mapper.readTree(send(running, cookie, get(running, "/api/illustrations?page=" + page + "&size=4" + filter)).body());
			assertEquals(expectedTotal, body.get("totalElements").asLong(), label + " page " + page);
			if (body.get("items").isEmpty()) break;
			body.get("items").forEach(item -> seen.add(item.get("id").asLong()));
			pages++;
		}
		assertEquals(seen.size(), new java.util.HashSet<>(seen).size(), label + ": no work twice across pages");
		assertEquals((expectedTotal + 3) / 4, pages, label);
		return new java.util.TreeSet<>(seen);
	}

	private static java.util.Set<String> names(tools.jackson.databind.JsonNode list, String field) {
		var names = new java.util.HashSet<String>();
		list.forEach(node -> names.add(node.get(field).asString()));
		return names;
	}

	/**
	 * The control window opens {@code sessionUri()} on first start and on "打开图库". Like a browser (cookies kept,
	 * redirects followed), that lands on the C gallery; the old gallery stays one link away behind the same session.
	 */
	@Test
	void launchSessionOpensTheCGalleryAndKeepsTheOldGalleryBehindTheSameGuard() throws Exception {
		DesktopServer.Running running = start();
		assertEquals(LocalAccessFilter.SESSION_PATH, running.sessionUri().getPath(), "the launcher still opens the session entry");

		HttpResponse<String> session = send(running, null, get(running, LocalAccessFilter.SESSION_PATH + "?token="
				+ running.accessToken()));
		assertEquals(302, session.statusCode());
		assertEquals(running.baseUri().resolve("/c/"), running.baseUri().resolve(session.headers().firstValue("Location").orElseThrow()));
		assertEquals("no-store", session.headers().firstValue("Cache-Control").orElseThrow());
		assertTrue(session.headers().firstValue("Set-Cookie").orElseThrow().contains("SameSite=Strict"));
		for (String bad : List.of("", "?token=", "?token=" + "0".repeat(64))) {
			HttpResponse<String> refused = send(running, null, get(running, LocalAccessFilter.SESSION_PATH + bad));
			assertEquals(403, refused.statusCode(), bad);
			assertTrue(refused.headers().firstValue("Set-Cookie").isEmpty(), "no session for " + bad);
		}

		HttpClient browser = HttpClient.newBuilder().cookieHandler(new java.net.CookieManager())
				.followRedirects(HttpClient.Redirect.NORMAL).connectTimeout(Duration.ofSeconds(5)).build();
		HttpResponse<String> landed = browser.send(HttpRequest.newBuilder(running.sessionUri()).GET().build(),
				HttpResponse.BodyHandlers.ofString());
		assertEquals(200, landed.statusCode());
		assertEquals("/c/", landed.uri().getPath());
		assertTrue(landed.body().contains("id=\"wall\"") && landed.body().contains("href=\"/\""), "C gallery, with its old-gallery link");
		HttpResponse<String> script = browser.send(HttpRequest.newBuilder(running.baseUri().resolve("/c/c-x.js")).GET().build(),
				HttpResponse.BodyHandlers.ofString());
		assertEquals("no-cache", script.headers().firstValue("Cache-Control").orElseThrow(), "an update must reach the window's profile");
		assertTrue(script.headers().firstValue("Last-Modified").isEmpty(), "the packaged jar's timestamp never changes between versions");
		HttpResponse<String> revalidated = browser.send(HttpRequest.newBuilder(running.baseUri().resolve("/c/c-x.js"))
				.header("If-Modified-Since", "Fri, 01 Jan 2100 00:00:00 GMT").GET().build(), HttpResponse.BodyHandlers.ofString());
		assertEquals(200, revalidated.statusCode(), "a page cached by an earlier version must be replaced");
		HttpResponse<String> old = browser.send(HttpRequest.newBuilder(running.baseUri().resolve("/")).GET().build(),
				HttpResponse.BodyHandlers.ofString());
		assertEquals(200, old.statusCode());
		assertTrue(old.body().contains("app.js") && old.body().contains("href=\"/c/\""), "old gallery stays reachable");

		for (String path : List.of("/c/", "/", "/api/illustrations")) {
			assertEquals(403, send(running, null, get(running, path)).statusCode(), path + " still needs the session");
		}
	}

	@Test
	void localAccessGuardRejectsRequestsWithoutTheLaunchSession() throws Exception {
		DesktopServer.Running running = start();
		assertEquals(403, send(running, null, get(running, "/api/illustrations")).statusCode());
		assertEquals(403, send(running, null, get(running, "/")).statusCode());
		assertEquals(403, send(running, null, get(running, LocalAccessFilter.SESSION_PATH + "?token=" + "0".repeat(64)))
				.statusCode());

		HttpResponse<String> session = send(running, null, get(running, LocalAccessFilter.SESSION_PATH + "?token="
				+ running.accessToken()));
		String setCookie = session.headers().firstValue("Set-Cookie").orElseThrow();
		assertTrue(setCookie.contains("HttpOnly") && setCookie.contains("SameSite=Strict"), setCookie);
		String cookie = setCookie.substring(0, setCookie.indexOf(';'));

		assertTrue(rawGet(running, "evil.example:" + running.port(), cookie).startsWith("HTTP/1.1 403"),
				"DNS-rebinding Host header must be rejected");
		assertTrue(rawGet(running, "localhost:" + running.port(), cookie).startsWith("HTTP/1.1 200"));

		HttpRequest crossOrigin = request(running, cookie, "/api/tags").header("Origin", "http://localhost:3000")
				.header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString("{\"name\":\"x\"}")).build();
		assertEquals(403, send(running, cookie, crossOrigin).statusCode());
		assertEquals(0, jdbc(running).queryForObject("SELECT COUNT(*) FROM tag", Integer.class));
		HttpRequest sameOrigin = request(running, cookie, "/api/tags").header("Origin", "http://127.0.0.1:" + running.port())
				.header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString("{\"name\":\"x\"}")).build();
		assertEquals(201, send(running, cookie, sameOrigin).statusCode());

		InetAddress lanAddress = reachableSiteLocalAddress();
		if (lanAddress != null) {
			try (Socket socket = new Socket()) {
				// Windows retries a refused SYN for about two seconds, so a timeout is also "not listening".
				assertThrows(IOException.class,
						() -> socket.connect(new InetSocketAddress(lanAddress, running.port()), 5000),
						"server must listen on 127.0.0.1 only");
			}
		}
	}

	@Test
	void desktopIgnoresOutsideConnectionSettingsAndBlankIntegrationNumbers() throws Exception {
		// System properties outrank config files like environment variables do (SPRING_FLYWAY_URL, X_SYNC_MAX_PAGES=).
		String elsewhere = "jdbc:h2:mem:elsewhere;MODE=MySQL";
		Map<String, String> hostile = new java.util.LinkedHashMap<>();
		hostile.put("spring.flyway.url", elsewhere);
		hostile.put("spring.flyway.user", "intruder");
		hostile.put("spring.flyway.password", "x");
		hostile.put("spring.datasource.hikari.jdbc-url", elsewhere);
		hostile.put("spring.datasource.hikari.username", "intruder");
		for (String variable : List.of("AI_ANALYSIS_TIMEOUT_SECONDS", "X_API_DEFAULT_PAGE_SIZE", "X_API_DEFAULT_MAX_PAGES",
				"X_SYNC_RECENT_PAGE_SIZE", "X_SYNC_RECENT_MAX_PAGES", "X_SYNC_MAX_PAGES", "X_SYNC_MAX_SCANNED", "X_SYNC_MAX_NEW")) {
			hostile.put(variable, "");
		}
		hostile.forEach(System::setProperty);
		try {
			DesktopServer.Running running = start();
			String expected = "jdbc:h2:file:" + home.resolve("data").resolve("archive");
			var flyway = running.context().getBean(org.flywaydb.core.Flyway.class);
			try (var connection = flyway.getConfiguration().getDataSource().getConnection()) {
				assertTrue(connection.getMetaData().getURL().startsWith(expected), connection.getMetaData().getURL());
			}
			try (var connection = running.context().getBean(javax.sql.DataSource.class).getConnection()) {
				assertTrue(connection.getMetaData().getURL().startsWith(expected), connection.getMetaData().getURL());
			}
			assertEquals(10, flyway.info().applied().length, "migrations ran against the PoC database");
			var environment = running.context().getEnvironment();
			assertEquals("90", environment.getProperty("ai.analysis.timeout-seconds"));
			assertEquals("6", environment.getProperty("x.sync.max-pages"));
		} finally {
			hostile.keySet().forEach(System::clearProperty);
		}
	}

	@Test
	void nothingOutsideTheAppCanSupplyCredentialsOrRedirectThem() throws Exception {
		// The development settings by name, in the one local file the desktop app does read, and as system properties,
		// which outrank config files like environment variables do.
		Path config = Files.createDirectories(home.resolve("config"));
		Files.writeString(config.resolve("desktop.properties"), """
				X_OAUTH_CLIENT_ID=from-development
				X_OAUTH_CLIENT_SECRET=from-development
				GEMINI_API_KEY=from-development
				gemini.api-key=from-development
				""");
		Map<String, String> hostile = Map.of("GEMINI_API_KEY", "from-outside", "X_OAUTH_CLIENT_SECRET", "from-outside",
				"gemini.base-url", "http://outside.example", "x.api.base-url", "http://outside.example",
				"illustration-archive.desktop.x-authorize-url", "http://outside.example/authorize");
		hostile.forEach(System::setProperty);
		try {
			DesktopServer.Running running = start();
			var environment = running.context().getEnvironment();
			assertEquals("", environment.getProperty("x.oauth.client-id"));
			assertEquals("", environment.getProperty("x.oauth.client-secret"));
			assertEquals("https://generativelanguage.googleapis.com", environment.getProperty("gemini.base-url"));
			assertEquals("https://api.x.com", environment.getProperty("x.api.base-url"));
			assertEquals("https://x.com/i/oauth2/authorize", environment.getProperty("illustration-archive.desktop.x-authorize-url"));
			assertEquals(config.resolve("x-oauth-tokens.properties").toString(), environment.getProperty("x.oauth.credential-file"));
			assertEquals("", running.context().getBean(com.yuutara.illustrationarchive.service.GeminiKeyStore.class).apiKey());
		} finally {
			hostile.keySet().forEach(System::clearProperty);
		}
	}

	@Test
	void springTransactionRollsBackIllustrationWhenAssetInsertFails() {
		DesktopServer.Running running = start();
		var persistence = running.context().getBean(IllustrationPersistenceService.class);
		persistence.persist(new StoredFile("a.png", "2026-10/same-key.png", "image/png", 1, "a".repeat(64)));

		assertThrows(DuplicateKeyException.class, () -> persistence.persist(
				new StoredFile("b.png", "2026-10/same-key.png", "image/png", 1, "b".repeat(64))));
		assertEquals(1, jdbc(running).queryForObject("SELECT COUNT(*) FROM illustration", Integer.class),
				"the illustration row inserted before the failing asset insert must be rolled back");
	}

	@Test
	void galleryMapperJoinsTheJdbcTransactionOnTheSameDataSourceAndRereadsFreshRows() {
		DesktopServer.Running running = start();
		var context = running.context();
		var mybatis = context.getBean(org.apache.ibatis.session.SqlSessionFactory.class).getConfiguration();
		assertEquals(context.getBean(javax.sql.DataSource.class), mybatis.getEnvironment().getDataSource());
		assertInstanceOf(org.mybatis.spring.transaction.SpringManagedTransactionFactory.class,
				mybatis.getEnvironment().getTransactionFactory());
		assertEquals(org.apache.ibatis.session.LocalCacheScope.STATEMENT, mybatis.getLocalCacheScope());

		var repository = context.getBean(com.yuutara.illustrationarchive.repository.IllustrationRepository.class);
		var everything = new com.yuutara.illustrationarchive.dto.IllustrationGalleryQuery(null, null, null);
		var transactions = new TransactionTemplate(context.getBean(
				org.springframework.transaction.PlatformTransactionManager.class));
		transactions.executeWithoutResult(status -> {
			assertEquals(0, repository.count(everything));
			// Uncommitted JdbcTemplate writes are only visible to MyBatis through the same transaction's connection;
			// repeating the identical MyBatis read must also bypass any cached first result.
			jdbc(running).update("INSERT INTO illustration (title) VALUES ('written by jdbc')");
			assertEquals(1, repository.count(everything));
			assertEquals("written by jdbc", repository.findGalleryPage(everything, 10, 0).get(0).title());
			jdbc(running).update("UPDATE illustration SET title = 'renamed by jdbc'");
			assertEquals("renamed by jdbc", repository.findGalleryPage(everything, 10, 0).get(0).title());
			status.setRollbackOnly();
		});
		assertEquals(0, repository.count(everything), "the JDBC insert rolled back with the shared transaction");
	}

	@Test
	void databaseDuplicateFoundAfterLockWaitDeletesTheStoredFile() throws Exception {
		DesktopServer.Running running = start();
		var importService = running.context().getBean(IllustrationImportService.class);
		var transactions = new TransactionTemplate(running.context().getBean(
				org.springframework.transaction.PlatformTransactionManager.class));
		byte[] image = png(Color.GREEN);
		String sha256 = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(image));
		ExecutorService executor = Executors.newSingleThreadExecutor();
		try {
			Future<?>[] racingImport = new Future<?>[1];
			long existingIllustrationId = transactions.execute(status -> {
				jdbc(running).update("INSERT INTO illustration (title) VALUES ('first writer')");
				long illustrationId = jdbc(running).queryForObject("SELECT MAX(id) FROM illustration", Long.class);
				jdbc(running).update("INSERT INTO asset (illustration_id, original_filename, storage_key, mime_type, "
						+ "file_size, sort_order, sha256) VALUES (?, 'first.png', '2026-10/first.png', 'image/png', 1, 0, ?)",
						illustrationId, sha256);
				// The uncommitted row is invisible to the import's pre-check, so the import reaches its own
				// INSERT and must wait on H2's unique-index lock until this transaction commits.
				racingImport[0] = executor.submit(() -> importService.importSingle(
						new MockMultipartFile("file", "green.png", "image/png", image)));
				awaitStoredFileWhileImportWaits(racingImport[0]);
				return illustrationId;
			});

			var failure = assertThrows(java.util.concurrent.ExecutionException.class,
					() -> racingImport[0].get(20, TimeUnit.SECONDS));
			var duplicate = assertInstanceOf(DuplicateIllustrationException.class, failure.getCause());
			assertEquals(existingIllustrationId, duplicate.illustrationId());
			assertEquals(1, jdbc(running).queryForObject("SELECT COUNT(*) FROM asset", Integer.class));
			assertEquals(List.of(), originalFiles(), "the losing import's stored file must be compensated");
		} finally {
			executor.shutdownNow();
		}
	}

	@Test
	void concurrentImportsOfTheSameImageKeepOneAssetAndOneFile() throws Exception {
		DesktopServer.Running running = start();
		var importService = running.context().getBean(IllustrationImportService.class);
		byte[] image = png(Color.ORANGE);
		int threads = 8;
		CountDownLatch ready = new CountDownLatch(threads);
		CountDownLatch go = new CountDownLatch(1);
		ExecutorService executor = Executors.newFixedThreadPool(threads);
		try {
			List<Callable<IllustrationImportResult>> imports = Collections.nCopies(threads, () -> {
				ready.countDown();
				go.await();
				return importService.importSingle(new MockMultipartFile("file", "orange.png", "image/png", image));
			});
			List<Future<IllustrationImportResult>> futures = new ArrayList<>();
			imports.forEach(task -> futures.add(executor.submit(task)));
			ready.await();
			go.countDown();

			int successes = 0;
			int duplicates = 0;
			for (Future<IllustrationImportResult> future : futures) {
				try {
					future.get(30, TimeUnit.SECONDS);
					successes++;
				} catch (java.util.concurrent.ExecutionException exception) {
					assertInstanceOf(DuplicateIllustrationException.class, exception.getCause());
					duplicates++;
				}
			}
			assertEquals(1, successes);
			assertEquals(threads - 1, duplicates);
			assertEquals(1, jdbc(running).queryForObject("SELECT COUNT(*) FROM asset", Integer.class));
			assertEquals(1, jdbc(running).queryForObject("SELECT COUNT(*) FROM illustration", Integer.class));
			assertEquals(1, originalFiles().size());
		} finally {
			executor.shutdownNow();
		}
	}

	private DesktopServer.Running start() {
		DesktopServer.Running running = DesktopServer.start(home, 0, true);
		started.add(running);
		return running;
	}

	private static JdbcTemplate jdbc(DesktopServer.Running running) {
		return running.context().getBean(JdbcTemplate.class);
	}

	private Path media() {
		return home.resolve("media");
	}

	private List<Path> originalFiles() throws IOException {
		if (!Files.exists(media())) {
			return List.of();
		}
		try (Stream<Path> files = Files.walk(media())) {
			return files.filter(Files::isRegularFile)
					.filter(path -> !media().relativize(path).startsWith("thumbnails"))
					.toList();
		}
	}

	/**
	 * The import stores its file before touching the database. Once the file exists and the import is still
	 * running well afterwards, it is waiting on H2's unique index (H2 does not list this wait in BLOCKER_ID).
	 */
	private void awaitStoredFileWhileImportWaits(Future<?> racingImport) {
		try {
			for (int attempt = 0; attempt < 100 && originalFiles().isEmpty(); attempt++) {
				java.util.concurrent.locks.LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(50));
			}
			assertEquals(1, originalFiles().size(), "the racing import should have stored its file");
		} catch (IOException exception) {
			throw new java.io.UncheckedIOException(exception);
		}
		java.util.concurrent.locks.LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(1000));
		assertFalse(racingImport.isDone(), "the racing import must wait for the uncommitted row, not fail fast");
	}

	private String openSession(DesktopServer.Running running) throws Exception {
		HttpResponse<String> response = http.send(HttpRequest.newBuilder(running.sessionUri()).GET().build(),
				HttpResponse.BodyHandlers.ofString());
		assertEquals(302, response.statusCode());
		String setCookie = response.headers().firstValue("Set-Cookie").orElseThrow();
		return setCookie.substring(0, setCookie.indexOf(';'));
	}

	private HttpRequest.Builder request(DesktopServer.Running running, String cookie, String path) {
		HttpRequest.Builder builder = HttpRequest.newBuilder(running.baseUri().resolve(path)).timeout(Duration.ofSeconds(30));
		return cookie == null ? builder : builder.header("Cookie", cookie);
	}

	private HttpRequest get(DesktopServer.Running running, String path) {
		return HttpRequest.newBuilder(running.baseUri().resolve(path)).GET().build();
	}

	private HttpRequest json(DesktopServer.Running running, String method, String path, String body) {
		return HttpRequest.newBuilder(running.baseUri().resolve(path)).header("Content-Type", "application/json")
				.method(method, HttpRequest.BodyPublishers.ofString(body)).build();
	}

	private record Part(String filename, byte[] content) {
	}

	private HttpRequest multipart(DesktopServer.Running running, String path, List<Part> parts) throws IOException {
		String boundary = "----desktop-poc-test";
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

	/** Adds the session cookie to a prepared request; null sends the request without one. */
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

	private static long createdId(HttpResponse<String> response) {
		assertEquals(201, response.statusCode(), response.body());
		var matcher = java.util.regex.Pattern.compile("\"id\"\\s*:\\s*(\\d+)").matcher(response.body());
		assertTrue(matcher.find(), response.body());
		return Long.parseLong(matcher.group(1));
	}

	/** java.net.http forbids overriding Host, so the rebinding case uses a raw HTTP/1.1 request. */
	private static String rawGet(DesktopServer.Running running, String host, String cookie) throws IOException {
		try (Socket socket = new Socket(InetAddress.getLoopbackAddress(), running.port())) {
			socket.setSoTimeout(5000);
			OutputStream out = socket.getOutputStream();
			out.write(("GET /api/tags HTTP/1.1\r\nHost: " + host + "\r\nCookie: " + cookie
					+ "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
			out.flush();
			InputStream in = socket.getInputStream();
			return new String(in.readAllBytes(), StandardCharsets.UTF_8);
		}
	}

	/** A LAN address this host can actually connect to (control socket), or null when none exists. */
	private static InetAddress reachableSiteLocalAddress() throws IOException {
		for (NetworkInterface network : Collections.list(NetworkInterface.getNetworkInterfaces())) {
			if (!network.isUp() || network.isLoopback()) {
				continue;
			}
			for (InetAddress address : Collections.list(network.getInetAddresses())) {
				if (!(address instanceof Inet4Address) || !address.isSiteLocalAddress()) {
					continue;
				}
				try (ServerSocket control = new ServerSocket(0, 1, address); Socket probe = new Socket()) {
					probe.connect(new InetSocketAddress(address, control.getLocalPort()), 1000);
					return address;
				} catch (IOException unreachable) {
					// Virtual or filtered adapter; try the next one.
				}
			}
		}
		return null;
	}

	private static byte[] png(Color color) throws IOException {
		BufferedImage image = new BufferedImage(64, 48, BufferedImage.TYPE_INT_RGB);
		var graphics = image.createGraphics();
		graphics.setColor(color);
		graphics.fillRect(0, 0, 64, 48);
		graphics.dispose();
		ByteArrayOutputStream out = new ByteArrayOutputStream();
		ImageIO.write(image, "png", out);
		return out.toByteArray();
	}
}
