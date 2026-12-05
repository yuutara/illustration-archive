package com.yuutara.illustrationarchive.repository;

/**
 * LIKE patterns that match a keyword literally. Every LIKE that binds one must declare {@code ESCAPE '!'}: the
 * keyword's {@code %} and {@code _} stay plain characters, and {@code !} itself is doubled.
 */
final class LikePatterns {

	private LikePatterns() {
	}

	/** Matches any value that contains {@code keyword}. */
	static String containing(String keyword) {
		return "%" + keyword.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
	}
}
