package com.yuutara.illustrationarchive.service;

import com.sun.net.httpserver.HttpServer;
import com.yuutara.illustrationarchive.controller.XAnimatedPreviewController;
import com.yuutara.illustrationarchive.desktop.MaintenanceGate;
import com.yuutara.illustrationarchive.dto.XLikeMedia;
import com.yuutara.illustrationarchive.repository.XLikeMediaRepository;
import com.yuutara.illustrationarchive.storage.FileStorageService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.SocketTimeoutException;
import java.net.http.HttpClient;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class CdnBodyDeadlineTest {
	@TempDir Path root;

	@Test
	void deadlineKeepsTheInterruptedReadAsCauseForBothReadOverloads() throws Exception {
		for (boolean bulk : List.of(false, true)) {
			var closed = new CountDownLatch(1);
			var interruptedRead = new IOException("HTTP body closed");
			var body = new InputStream() {
				@Override public int read() throws IOException {
					try {
						assertTrue(closed.await(5, TimeUnit.SECONDS));
					} catch (InterruptedException interrupted) {
						Thread.currentThread().interrupt();
						throw new IOException(interrupted);
					}
					throw interruptedRead;
				}
				@Override public void close() { closed.countDown(); }
			};
			try (var stream = new DeadlineInputStream(body, Duration.ofMillis(400))) {
				var timeout = assertThrows(SocketTimeoutException.class, () -> {
					if (bulk) stream.read(new byte[8]); else stream.read();
				});
				assertSame(interruptedRead, timeout.getCause());
			}
			try (var stream = new DeadlineInputStream(body, Duration.ofMinutes(1))) {
				IOException failure = assertThrows(IOException.class, () -> {
					if (bulk) stream.read(new byte[8]); else stream.read();
				});
				assertSame(interruptedRead, failure);
			}
		}
	}

	@Test
	void stalledResponseReleasesServletGateAndDownloadsRemoveTheirPartialFiles() throws Exception {
		var firstBody = new CountDownLatch(1);
		var releaseServer = new CountDownLatch(1);
		var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		try (var workers = Executors.newVirtualThreadPerTaskExecutor();
				var client = HttpClient.newBuilder().proxy(HttpClient.Builder.NO_PROXY).build()) {
			server.setExecutor(workers);
			server.createContext("/", exchange -> {
				try (exchange) {
					boolean photo = exchange.getRequestURI().getPath().startsWith("/media/");
					exchange.getResponseHeaders().set("Content-Type", photo ? "image/png" : "video/mp4");
					exchange.sendResponseHeaders(200, 4096);
					exchange.getResponseBody().write(new byte[] {(byte) 0x89, 80, 78, 71, 13, 10, 26, 10, 0});
					exchange.getResponseBody().flush();
					firstBody.countDown();
					try {
						releaseServer.await(10, TimeUnit.SECONDS);
					} catch (InterruptedException interrupted) {
						Thread.currentThread().interrupt();
					}
				}
			});
			server.start();
			try {
				String base = "http://127.0.0.1:" + server.getAddress().getPort();
				Duration timeout = Duration.ofMillis(400);
				var media = mock(XLikeMediaRepository.class);
				var gif = new XLikeMedia("gif", 0, "animated_gif", "https://video.twimg.com/sample.mp4", 1, 1);
				var photo = new XLikeMedia("photo", 1, "photo", "https://pbs.twimg.com/media/sample.png", 1, 1);
				when(media.findByItemId(7)).thenReturn(List.of(gif));
				var previews = new XAnimatedPreviewController(new XAnimatedPreviewService(media, () -> client, base, base, timeout));
				var gate = new MaintenanceGate(false);
				var response = new MockHttpServletResponse();
				var serving = workers.submit(() -> {
					gate.doFilter(new MockHttpServletRequest("GET", "/preview"), response,
							(req, res) -> previews.content(7, "gif", null, response));
					return null;
				});
				assertTrue(firstBody.await(3, TimeUnit.SECONDS));
				assertFalse(gate.close(Duration.ZERO, () -> false));
				var failure = assertThrows(ExecutionException.class, () -> serving.get(3, TimeUnit.SECONDS));
				assertInstanceOf(SocketTimeoutException.class, failure.getCause());
				assertTrue(gate.close(Duration.ZERO, () -> false));
				assertEquals(9, response.getContentAsByteArray().length);

				var storage = new FileStorageService(root.toString());
				var photos = new XPhotoDownloadService(() -> client, storage, base, timeout);
				var animated = new XAnimatedDownloadService(() -> client, storage, base, timeout);
				for (Runnable download : List.<Runnable>of(() -> photos.download(photo), () -> animated.download(gif))) {
					var task = workers.submit(download);
					var failed = assertThrows(ExecutionException.class, () -> task.get(3, TimeUnit.SECONDS));
					Throwable cause = failed.getCause();
					while (cause != null && !(cause instanceof IOException)) cause = cause.getCause();
					assertNotNull(cause, "stalled body failed with a read error");
					try (var paths = Files.walk(root)) {
						assertTrue(paths.noneMatch(Files::isRegularFile), "no completed or temporary file remains");
					}
				}
			} finally {
				releaseServer.countDown();
				server.stop(0);
			}
		}
	}
}
