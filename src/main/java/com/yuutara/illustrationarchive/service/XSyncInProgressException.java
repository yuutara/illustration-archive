package com.yuutara.illustrationarchive.service;

/** Another sync is still running. This one was turned away before reading X, rather than queued to pay again. */
public class XSyncInProgressException extends RuntimeException {
	public XSyncInProgressException() {
		super("Another X Likes sync is still running. Nothing was read from X.");
	}
}
