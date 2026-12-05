package com.yuutara.illustrationarchive.service;

import com.yuutara.illustrationarchive.desktop.DesktopServer;
import com.yuutara.illustrationarchive.dto.XLikeCandidate;
import com.yuutara.illustrationarchive.dto.XLikeMedia;
import com.yuutara.illustrationarchive.dto.XLikePage;
import com.yuutara.illustrationarchive.dto.XLikeStatus;
import com.yuutara.illustrationarchive.repository.XLikeMediaRepository;
import com.yuutara.illustrationarchive.repository.XLikeRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository;
import com.yuutara.illustrationarchive.repository.XLikeSyncStateRepository.RecentState;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import tools.jackson.databind.ObjectMapper;

import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * The head sweep (row id=3) against the real H2 schema the desktop app uses, with a real Spring transaction proxy:
 * its row and cursor digests live beside the backlog sweep's without touching them, and a head page commits its
 * Posts, ranks and checkpoint (or the merged backlog checkpoint) together or not at all. No DDL: row id=3 and
 * sync_id=3 fit the existing tables.
 */
class XLikeHeadSweepH2Test {
	@Configuration(proxyBeanMethods = false)
	@EnableTransactionManagement
	static class Transactions { }

	private static XLikeCandidate candidate(String id) {
		return new XLikeCandidate(id, "7", "fixture", "Fixture", null, Instant.parse("2020-01-01T00:00:00Z"),
				XLikeStatus.PENDING, List.of(new XLikeMedia(id, 0, "photo", "https://example.test/" + id + ".jpg", 10, 10)));
	}

	private static long rank(JdbcTemplate jdbc, String postId) {
		return jdbc.queryForObject("SELECT likes_order FROM x_like_item WHERE x_post_id=?", Long.class, postId);
	}

	private static XLikePage page(String next, String... ids) {
		return new XLikePage(java.util.Arrays.stream(ids).map(XLikeHeadSweepH2Test::candidate).toList(), next != null, next);
	}

	@Test
	void headRowsAreSeparateFromTheBacklogAndAHeadPageCommitsOrRollsBackWithItsCheckpoint() {
		var dataSource = new DriverManagerDataSource("jdbc:h2:mem:x-head-" + UUID.randomUUID()
				+ DesktopServer.H2_COMPATIBILITY + ";DB_CLOSE_DELAY=-1", "sa", "");
		Flyway.configure().dataSource(dataSource).locations("classpath:db/migration-h2").load().migrate();
		var jdbc = new JdbcTemplate(dataSource);
		try {
			var items = new XLikeRepository(jdbc);
			var fail = new AtomicBoolean();
			var states = new XLikeSyncStateRepository(jdbc) {
				@Override public void saveHead(RecentState state) {
					super.saveHead(state);
					if (fail.get()) throw new IllegalStateException("fixture head checkpoint failure");
				}
				@Override public void saveRecent(RecentState state) {
					super.saveRecent(state);
					if (fail.get()) throw new IllegalStateException("fixture merge failure");
				}
			};
			try (var context = new AnnotationConfigApplicationContext()) {
				context.register(Transactions.class);
				context.registerBean(PlatformTransactionManager.class, () -> new DataSourceTransactionManager(dataSource));
				context.registerBean(XLikeRepository.class, () -> items);
				context.registerBean(XLikeMediaRepository.class, () -> new XLikeMediaRepository(jdbc));
				context.registerBean(XLikeSyncStateRepository.class, () -> states);
				context.registerBean(XLikePersistenceService.class);
				context.refresh();
				var persistence = context.getBean(XLikePersistenceService.class);
				var state = context.getBean(XLikeSyncStateRepository.class);

				// The backlog sweep has saved old-1..old-3; its head window is old-1, old-2.
				var backlog = new RecentState("shared-cursor", 25, "ACTIVE", null, List.of("old-1", "old-2"), 0,
						10_000, 0, false);
				state.restartRecent(backlog);
				persistence.saveOrderedPage(page(null, "old-1", "old-2", "old-3"), 10_003, false);

				// Row id=3 round-trips, and its cursor digests are its own even for the same opaque token.
				long floor = items.highestLikesOrder();
				var head = new RecentState("shared-cursor", 25, "ACTIVE", List.of("old-1", "old-2"), List.of("new-1", "new-2"),
						0, floor + (1L << 32), floor, false);
				state.saveHead(head);
				assertEquals(head, state.loadHead().orElseThrow());
				assertEquals(backlog, state.loadRecent().orElseThrow());
				assertTrue(state.recentHasSeen("shared-cursor"));
				assertTrue(state.headHasSeen("shared-cursor"));
				state.clearHead();
				assertTrue(state.loadHead().isEmpty());
				assertFalse(state.headHasSeen("shared-cursor"));
				assertTrue(state.recentHasSeen("shared-cursor"), "dropping the head sweep keeps the backlog's digests");
				assertEquals(backlog, state.loadRecent().orElseThrow());

				// A head page whose checkpoint fails rolls back its new Posts and their ranks.
				var start = new RecentState(null, 25, "ACTIVE", List.of("old-1", "old-2"), null, 0,
						floor + (1L << 32), floor, false);
				var next = new RecentState("head-next", 25, "ACTIVE", List.of("old-1", "old-2"), List.of("new-1", "new-2"),
						0, floor + (1L << 32) - 2, floor, false);
				var first = page("head-next", "new-1", "new-2");
				var open = new XLikePersistenceService.HeadCheckpoint(true, next, null, 0);
				fail.set(true);
				assertThrows(IllegalStateException.class, () -> persistence.saveHeadPage(first, start, open, Set.of()));
				assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM x_like_item WHERE x_post_id LIKE 'new-%'", Integer.class));
				assertTrue(state.loadHead().isEmpty());
				assertFalse(state.headHasSeen("head-next"));
				fail.set(false);
				persistence.saveHeadPage(first, start, open, Set.of());
				assertEquals(next, state.loadHead().orElseThrow());
				assertTrue(state.headHasSeen("head-next"));
				assertEquals(floor + (1L << 32), rank(jdbc, "new-1"));
				assertEquals(floor + (1L << 32) - 1, rank(jdbc, "new-2"));

				// The joining page: the head sweep is dropped and the backlog takes its head window, in one transaction.
				var merged = new RecentState("shared-cursor", 25, "ACTIVE", null, List.of("new-1", "new-2"), 0,
						10_000, 0, false);
				var join = page("after-join", "new-3", "old-1", "old-2");
				var done = new XLikePersistenceService.HeadCheckpoint(false, null, merged, 0);
				fail.set(true);
				assertThrows(IllegalStateException.class, () -> persistence.saveHeadPage(join, next, done, Set.of()));
				assertEquals(next, state.loadHead().orElseThrow(), "the head sweep is still there");
				assertEquals(backlog, state.loadRecent().orElseThrow());
				assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM x_like_item WHERE x_post_id='new-3'", Integer.class));
				assertEquals(10_003L, rank(jdbc, "old-1"), "no rank moved");
				fail.set(false);
				persistence.saveHeadPage(join, next, done, Set.of());
				assertTrue(state.loadHead().isEmpty());
				assertFalse(state.headHasSeen("head-next"));
				assertEquals(merged, state.loadRecent().orElseThrow());
				assertTrue(state.recentHasSeen("shared-cursor"));
				assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM x_like_item WHERE x_post_id='new-3'", Integer.class));

				// A run with gaps is kept in matched_count (21 seen, last at 22) and reads back as a valid checkpoint: no
				// new column.
				var gapped = new RecentState("head-cursor", 25, "ACTIVE", XLikeCatchupTest.ids("old", 25),
						List.of("new-1", "new-2"), 2021, floor + (1L << 32) - 2, floor, false);
				state.saveHead(gapped);
				assertEquals(gapped, state.loadHead().orElseThrow());
				assertTrue(XLikeRecentSweep.valid(state.loadHead().orElseThrow()));
			}
		} finally {
			jdbc.execute("DROP ALL OBJECTS");
		}
	}

	/**
	 * Third C-level review of 20ead3d. A head check that finds new Likes above an open head sweep keeps their Posts on
	 * top in its own transaction and lets the sweep go on over its own range from its own cursor: through the ordinary
	 * sync entry, a failed checkpoint write for the sweep's page rolls back only that page, and the sweep, its sync_id=3
	 * cursor digests and the backlog sweep stay exactly as they were. The natural end closes the head sweep and merges
	 * it in one transaction: a failed backlog write there leaves the head sweep open.
	 */
	@Test
	@SuppressWarnings("unchecked")
	void newLikesAboveAnOpenHeadSweepNeverMoveItsCheckpointsThroughTheSyncEntry() throws Exception {
		var dataSource = new DriverManagerDataSource("jdbc:h2:mem:x-head-above-" + UUID.randomUUID()
				+ DesktopServer.H2_COMPATIBILITY + ";DB_CLOSE_DELAY=-1", "sa", "");
		Flyway.configure().dataSource(dataSource).locations("classpath:db/migration-h2").load().migrate();
		var jdbc = new JdbcTemplate(dataSource);
		try {
			var model = new XLikeCatchupTest.Model(false, XLikeCatchupTest.ids("old", 20));
			var http = mock(HttpClient.class);
			when(http.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenAnswer(call -> {
				HttpRequest request = call.getArgument(0);
				if (request.uri().getPath().endsWith("/me")) {
					return XLikeCombinedSyncTest.Fixture.response(200, "{\"data\":{\"id\":\"9\"}}");
				}
				return model.respond(request);
			});
			var tokens = mock(XTokenManager.class);
			when(tokens.currentAccessToken()).thenReturn("fixture-credential");
			when(tokens.refreshAfterRejection(anyString())).thenReturn("fixture-refreshed");
			var api = new XApiClient(http, new ObjectMapper(), true, "https://example.test", tokens);
			var failHead = new AtomicBoolean();
			var failBacklog = new AtomicBoolean();
			var states = new XLikeSyncStateRepository(jdbc) {
				@Override public void saveHead(RecentState state) {
					super.saveHead(state);
					if (failHead.get()) throw new IllegalStateException("fixture head checkpoint failure");
				}
				@Override public void saveRecent(RecentState state) {
					super.saveRecent(state);
					if (failBacklog.get()) throw new IllegalStateException("fixture backlog checkpoint failure");
				}
			};
			try (var context = new AnnotationConfigApplicationContext()) {
				context.register(Transactions.class);
				context.registerBean(PlatformTransactionManager.class, () -> new DataSourceTransactionManager(dataSource));
				context.registerBean(XLikeRepository.class, () -> new XLikeRepository(jdbc));
				context.registerBean(XLikeMediaRepository.class, () -> new XLikeMediaRepository(jdbc));
				context.registerBean(XLikeSyncStateRepository.class, () -> states);
				context.registerBean(XLikePersistenceService.class);
				context.refresh();
				var persistence = context.getBean(XLikePersistenceService.class);
				var items = context.getBean(XLikeRepository.class);
				var media = context.getBean(XLikeMediaRepository.class);
				var service = new XLikeSyncService(api, persistence, items, media, states, 5, 3,
						new XLikeSyncBudget(25, 2, 6, 100, 50));

				// The whole list fits one page: the backlog sweep starts and is caught up at once.
				assertFalse(service.sync().partial());
				assertEquals("CAUGHT_UP", states.loadRecent().orElseThrow().status());
				// 80 new Likes: the head check opens a head sweep, which cannot finish in one press.
				model.posts.addAll(0, XLikeCatchupTest.ids("new", 80));
				assertFalse(service.sync().partial());
				var old = states.loadHead().orElseThrow();
				assertEquals("ACTIVE", old.status());
				assertEquals(XLikeCatchupTest.ids("new", 25), old.headIds());
				assertTrue(states.headHasSeen(old.nextToken()));
				var backlog = states.loadRecent().orElseThrow();
				int digests = digests(jdbc, 3);
				int saved = count(jdbc, "%");
				long top = jdbc.queryForObject("SELECT MAX(likes_order) FROM x_like_item", Long.class);

				// 30 newer Likes: the head check keeps the newest 25 on top in their own transaction, then the head
				// sweep reads on from its own cursor, and that page's checkpoint write fails.
				model.posts.addAll(0, XLikeCatchupTest.ids("b", 30));
				failHead.set(true);
				int asked = model.requestedTokens.size();
				var failed = service.sync();
				assertTrue(failed.partial());
				assertEquals("SAVE_FAILURE", failed.head().stopReason());
				assertTrue(model.requestedTokens.subList(asked, model.requestedTokens.size()).contains(old.nextToken()),
						"the head sweep reads on from its own cursor");
				assertEquals(old, states.loadHead().orElse(null), "the head sweep stays as it was");
				assertTrue(states.headHasSeen(old.nextToken()), "and so do its cursor digests");
				assertEquals(digests, digests(jdbc, 3));
				assertEquals(backlog, states.loadRecent().orElseThrow());
				assertEquals(25, failed.head().newCount(), "counted against the press's new-item limit");
				assertEquals(25, count(jdbc, "b-%"), "the head check's page is kept");
				assertEquals(saved + 25, count(jdbc, "%"), "the sweep's page is not");
				assertTrue(jdbc.queryForObject("SELECT MIN(likes_order) FROM x_like_item WHERE x_post_id LIKE 'b-%'",
						Long.class) > top, "ranked above everything, the head sweep's band included");

				// The write works again: the head sweep finishes, the next one joins the window it left, and every
				// Post is in, once, in API order. The 25 kept on top are read again and are never counted as new.
				failHead.set(false);
				for (int press = 0; press < 12 && (states.loadHead().isPresent() || count(jdbc, "%") < 130); press++) {
					int before = count(jdbc, "%");
					var report = service.sync();
					assertFalse(report.partial());
					assertEquals(count(jdbc, "%") - before,
							report.head().newCount() + report.recent().newCount() + report.history().newCount());
				}
				assertTrue(states.loadHead().isEmpty());
				assertEquals(0, digests(jdbc, 3));
				assertEquals(130, count(jdbc, "%"));
				assertEquals(model.posts, jdbc.queryForList(
						"SELECT x_post_id FROM x_like_item ORDER BY likes_order DESC", String.class), "API order");

				// Another head sweep is open when X's list shrinks to one page. That page closes it and merges it into
				// the backlog sweep in one transaction: a failed backlog write leaves the head sweep open.
				model.posts.addAll(0, XLikeCatchupTest.ids("c", 80));
				assertFalse(service.sync().partial());
				var open = states.loadHead().orElseThrow();
				backlog = states.loadRecent().orElseThrow();
				digests = digests(jdbc, 3);
				model.posts.subList(10, model.posts.size()).clear();
				failBacklog.set(true);
				var end = service.sync();
				assertTrue(end.partial());
				assertEquals("STATE_FAILURE", end.head().stopReason());
				assertEquals(open, states.loadHead().orElse(null));
				assertEquals(digests, digests(jdbc, 3));
				assertEquals(backlog, states.loadRecent().orElseThrow());
				failBacklog.set(false);
				assertFalse(service.sync().partial());
				assertTrue(states.loadHead().isEmpty());
				assertEquals(0, digests(jdbc, 3));
				assertTrue(states.loadRecent().orElseThrow().coverageToEnd());
			}
		} finally {
			jdbc.execute("DROP ALL OBJECTS");
		}
	}

	private static int digests(JdbcTemplate jdbc, int syncId) {
		return jdbc.queryForObject("SELECT COUNT(*) FROM x_like_sync_seen_token WHERE sync_id=?", Integer.class, syncId);
	}

	private static int count(JdbcTemplate jdbc, String pattern) {
		return jdbc.queryForObject("SELECT COUNT(*) FROM x_like_item WHERE x_post_id LIKE ?", Integer.class, pattern);
	}
}
