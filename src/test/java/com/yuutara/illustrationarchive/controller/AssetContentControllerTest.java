package com.yuutara.illustrationarchive.controller;

import com.yuutara.illustrationarchive.service.AssetContent;
import com.yuutara.illustrationarchive.service.AssetContentService;
import com.yuutara.illustrationarchive.dto.AssetContentInfo;
import com.yuutara.illustrationarchive.repository.AssetRepository;
import com.yuutara.illustrationarchive.storage.FileStorageService;
import com.yuutara.illustrationarchive.storage.ThumbnailService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Optional;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class AssetContentControllerTest {
	private static final String SHA = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

	@TempDir
	Path storageRoot;

	@Test
	void returnsAssetResourceWithContentHeaders() throws Exception {
		AssetContentService assetContentService = mock(AssetContentService.class);
		MockMvc mockMvc = MockMvcBuilders
				.standaloneSetup(new AssetContentController(assetContentService))
				.build();
		byte[] imageBytes = {1, 2, 3, 4};
		when(assetContentService.load(3L)).thenReturn(new AssetContent(
				new ByteArrayResource(imageBytes),
				"image/jpeg",
				imageBytes.length,
				null
		));

		mockMvc.perform(get("/api/assets/3/content"))
				.andExpect(status().isOk())
				.andExpect(content().contentType("image/jpeg"))
				.andExpect(header().string("Content-Length", String.valueOf(imageBytes.length)))
				.andExpect(content().bytes(imageBytes));

		verify(assetContentService).load(3L);
	}

	@Test
	void returnsJpgAndJpegThumbnailBytes() throws Exception {
		assertThumbnail(10L, "first.jpg", "image/jpeg", new byte[] {1, 2, 3, 4});
		assertThumbnail(11L, "second.jpeg", "image/jpeg", new byte[] {5, 6, 7, 8});
	}

	@Test
	void returnsPngThumbnailBytes() throws Exception {
		assertThumbnail(12L, "image.png", "image/png", new byte[] {9, 8, 7, 6});
	}

	@Test
	void returnsNotFoundForUnknownAsset() throws Exception {
		AssetRepository repository = mock(AssetRepository.class);
		when(repository.findContentInfoById(99L)).thenReturn(Optional.empty());

		mvc(repository).perform(get("/api/assets/99/thumbnail"))
				.andExpect(status().isNotFound());
	}

	@Test
	void returnsNotFoundWithoutGeneratingMissingThumbnail() throws Exception {
		String storageKey = "2026-09/missing.jpg";
		AssetRepository repository = repository(13L, storageKey, "image/jpeg", 20);

		mvc(repository).perform(get("/api/assets/13/thumbnail"))
				.andExpect(status().isNotFound());
		org.junit.jupiter.api.Assertions.assertFalse(Files.exists(storageRoot.resolve("thumbnails").resolve(storageKey)));
	}

	@Test
	void gifHasNoThumbnailButContentRemainsAvailable() throws Exception {
		String storageKey = "2026-09/animation.gif";
		byte[] originalBytes = {1, 3, 5};
		write(storageKey, originalBytes);
		AssetRepository repository = repository(14L, storageKey, "image/gif", originalBytes.length);
		MockMvc mockMvc = mvc(repository);

		mockMvc.perform(get("/api/assets/14/thumbnail"))
				.andExpect(status().isNotFound());
		mockMvc.perform(get("/api/assets/14/content"))
				.andExpect(status().isOk())
				.andExpect(content().contentType("image/gif"))
				.andExpect(content().bytes(originalBytes));
	}

	@Test
	void contentStillReturnsOriginalWhenThumbnailExists() throws Exception {
		String storageKey = "2026-09/original.jpg";
		byte[] originalBytes = {1, 2, 3};
		byte[] thumbnailBytes = {7, 8};
		write(storageKey, originalBytes);
		write("thumbnails/" + storageKey, thumbnailBytes);
		AssetRepository repository = repository(15L, storageKey, "image/jpeg", originalBytes.length);

		mvc(repository).perform(get("/api/assets/15/content"))
				.andExpect(status().isOk())
				.andExpect(content().contentType("image/jpeg"))
				.andExpect(content().bytes(originalBytes));
	}

	@Test
	void mp4HasOriginalContentHeadersAndNoThumbnail() throws Exception {
		byte[] bytes = {0, 0, 0, 20, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm', 0, 0, 0, 0, 'm', 'p', '4', '2'};
		write("2026-10/a.mp4", bytes);
		var mvc = mvc(repository(16L, "2026-10/a.mp4", "video/mp4", bytes.length));
		mvc.perform(get("/api/assets/16/content"))
				.andExpect(status().isOk()).andExpect(content().contentType("video/mp4"))
				.andExpect(header().string("Content-Length", String.valueOf(bytes.length)))
				.andExpect(content().bytes(bytes));
		mvc.perform(get("/api/assets/16/thumbnail")).andExpect(status().isNotFound());
	}

	@Test
	void contentAndThumbnailCarryDistinctShaTagsAndAlwaysRevalidate() throws Exception {
		String storageKey = "2026-12/cached.jpg";
		byte[] originalBytes = {1, 2, 3};
		write(storageKey, originalBytes);
		write("thumbnails/" + storageKey, new byte[] {9});
		MockMvc mockMvc = mvc(repository(17L, storageKey, "image/jpeg", originalBytes.length, SHA));

		mockMvc.perform(get("/api/assets/17/content"))
				.andExpect(status().isOk())
				.andExpect(header().string("ETag", "\"" + SHA + "\""))
				.andExpect(header().string("Cache-Control", "no-cache, private"))
				.andExpect(content().bytes(originalBytes));
		mockMvc.perform(get("/api/assets/17/thumbnail"))
				.andExpect(status().isOk())
				.andExpect(header().string("ETag", "\"" + SHA + "-thumbnail\""))
				.andExpect(header().string("Cache-Control", "no-cache, private"));
	}

	@Test
	void matchingIfNoneMatchAnswersNotModifiedWithoutABody() throws Exception {
		String storageKey = "2026-12/cached.png";
		write(storageKey, new byte[] {1, 2, 3});
		write("thumbnails/" + storageKey, new byte[] {4, 5});
		MockMvc mockMvc = mvc(repository(18L, storageKey, "image/png", 3, SHA));

		mockMvc.perform(get("/api/assets/18/content").header("If-None-Match", "\"" + SHA + "\""))
				.andExpect(status().isNotModified())
				.andExpect(header().string("ETag", "\"" + SHA + "\""))
				.andExpect(header().string("Cache-Control", "no-cache, private"))
				.andExpect(content().bytes(new byte[0]));
		mockMvc.perform(get("/api/assets/18/thumbnail").header("If-None-Match", "\"other\", \"" + SHA + "-thumbnail\""))
				.andExpect(status().isNotModified())
				.andExpect(content().bytes(new byte[0]));
	}

	@Test
	void staleOrCrossRepresentationTagGetsTheFullBody() throws Exception {
		String storageKey = "2026-12/changed.png";
		byte[] originalBytes = {7, 7, 7};
		byte[] thumbnailBytes = {8};
		write(storageKey, originalBytes);
		write("thumbnails/" + storageKey, thumbnailBytes);
		MockMvc mockMvc = mvc(repository(19L, storageKey, "image/png", originalBytes.length, SHA));

		// A tag cached for another image under the same id (e.g. before a library restore) must not match.
		mockMvc.perform(get("/api/assets/19/content").header("If-None-Match", "\"" + "0".repeat(64) + "\""))
				.andExpect(status().isOk())
				.andExpect(content().bytes(originalBytes));
		// The original's tag never validates the thumbnail, and vice versa.
		mockMvc.perform(get("/api/assets/19/thumbnail").header("If-None-Match", "\"" + SHA + "\""))
				.andExpect(status().isOk())
				.andExpect(content().bytes(thumbnailBytes));
		mockMvc.perform(get("/api/assets/19/content").header("If-None-Match", "\"" + SHA + "-thumbnail\""))
				.andExpect(status().isOk())
				.andExpect(content().bytes(originalBytes));
	}

	@Test
	void trashedOrMissingAssetIsNotFoundEvenWithAMatchingTag() throws Exception {
		// The active-asset lookup excludes trashed works, so both cases reach the controller as an empty row.
		AssetRepository repository = mock(AssetRepository.class);
		when(repository.findContentInfoById(20L)).thenReturn(Optional.empty());
		MockMvc mockMvc = mvc(repository);

		mockMvc.perform(get("/api/assets/20/content").header("If-None-Match", "\"" + SHA + "\""))
				.andExpect(status().isNotFound())
				.andExpect(header().doesNotExist("ETag"));
		mockMvc.perform(get("/api/assets/20/thumbnail").header("If-None-Match", "*"))
				.andExpect(status().isNotFound())
				.andExpect(header().doesNotExist("ETag"));
	}

	@Test
	void assetWithoutHashYetIsServedWithoutAValidator() throws Exception {
		String storageKey = "2026-12/legacy.jpg";
		byte[] originalBytes = {3, 2, 1};
		write(storageKey, originalBytes);
		MockMvc mockMvc = mvc(repository(21L, storageKey, "image/jpeg", originalBytes.length));

		mockMvc.perform(get("/api/assets/21/content").header("If-None-Match", "\"" + SHA + "\""))
				.andExpect(status().isOk())
				.andExpect(header().doesNotExist("ETag"))
				.andExpect(header().string("Cache-Control", "no-cache, private"))
				.andExpect(content().bytes(originalBytes));
	}

	private void assertThumbnail(long id, String filename, String mimeType, byte[] thumbnailBytes) throws Exception {
		String storageKey = "2026-09/" + filename;
		write("thumbnails/" + storageKey, thumbnailBytes);
		AssetRepository repository = repository(id, storageKey, mimeType, 100);

		mvc(repository).perform(get("/api/assets/{id}/thumbnail", id))
				.andExpect(status().isOk())
				.andExpect(content().contentType(mimeType))
				.andExpect(header().string("Content-Length", String.valueOf(thumbnailBytes.length)))
				.andExpect(content().bytes(thumbnailBytes));
	}

	private AssetRepository repository(long id, String storageKey, String mimeType, long originalSize) {
		return repository(id, storageKey, mimeType, originalSize, null);
	}

	private AssetRepository repository(long id, String storageKey, String mimeType, long originalSize, String sha256) {
		AssetRepository repository = mock(AssetRepository.class);
		when(repository.findContentInfoById(id)).thenReturn(Optional.of(
				new AssetContentInfo(storageKey, mimeType, originalSize, sha256)));
		return repository;
	}

	private MockMvc mvc(AssetRepository repository) {
		FileStorageService fileStorageService = new FileStorageService(storageRoot.toString());
		ThumbnailService thumbnailService = new ThumbnailService(fileStorageService);
		AssetContentService assetContentService = new AssetContentService(repository, fileStorageService, thumbnailService);
		return MockMvcBuilders.standaloneSetup(new AssetContentController(assetContentService)).build();
	}

	private void write(String storageKey, byte[] bytes) throws Exception {
		Path file = storageRoot.resolve(storageKey);
		Files.createDirectories(file.getParent());
		Files.write(file, bytes);
	}
}
