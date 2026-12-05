package com.yuutara.illustrationarchive.controller;

import com.yuutara.illustrationarchive.service.AssetContent;
import com.yuutara.illustrationarchive.service.AssetContentService;
import com.yuutara.illustrationarchive.service.AssetNotFoundException;
import com.yuutara.illustrationarchive.storage.ThumbnailNotFoundException;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/assets")
public class AssetContentController {

	/*
	 * An asset's file never changes once stored, so its SHA-256 is a strong validator. no-cache makes every
	 * request reach the server, and the lookup runs before the validator is compared: a work moved to the trash
	 * answers 404 at once, and a restored library that hands an old id to another image never shows the old one.
	 * A match costs one database row and no file read.
	 */
	private static final CacheControl CACHE_CONTROL = CacheControl.noCache().cachePrivate();

	private final AssetContentService assetContentService;

	public AssetContentController(AssetContentService assetContentService) {
		this.assetContentService = assetContentService;
	}

	@GetMapping("/{id}/content")
	public ResponseEntity<Resource> getContent(@PathVariable long id) {
		AssetContent content = assetContentService.load(id);
		return response(content, "");
	}

	@GetMapping("/{id}/thumbnail")
	public ResponseEntity<Resource> getThumbnail(@PathVariable long id) {
		AssetContent content = assetContentService.loadThumbnail(id);
		// The thumbnail is another representation of the same file, so it gets its own tag.
		return response(content, "-thumbnail");
	}

	@ExceptionHandler({AssetNotFoundException.class, ThumbnailNotFoundException.class})
	public ResponseEntity<Void> handleMissingAssetOrThumbnail() {
		return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
	}

	private ResponseEntity<Resource> response(AssetContent content, String variant) {
		ResponseEntity.BodyBuilder response = ResponseEntity.ok().cacheControl(CACHE_CONTROL);
		// Assets older than the SHA-256 backfill have no hash yet and are served without a validator.
		if (content.sha256() != null) {
			// Spring MVC answers a GET whose If-None-Match matches this tag with 304 and writes no body.
			response.eTag("\"" + content.sha256() + variant + "\"");
		}
		return response
				.contentType(MediaType.parseMediaType(content.mimeType()))
				.contentLength(content.fileSize())
				.body(content.resource());
	}
}
