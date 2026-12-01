package com.yuutara.illustrationarchive.support;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeFalse;

public final class WindowsPathFixtures {
	private WindowsPathFixtures() {}

	public static void junction(Path link, Path target) throws Exception {
		var command = new ProcessBuilder("cmd", "/d", "/u", "/c", "mklink /J \"%IA_LINK%\" \"%IA_TARGET%\"");
		command.environment().put("IA_LINK", link.toString());
		command.environment().put("IA_TARGET", target.toString());
		run(command);
	}

	public static Path shortPath(Path directory) throws Exception {
		var command = new ProcessBuilder("cmd", "/d", "/u", "/c", "for %I in (\"%IA_TARGET%\") do @echo %~sI");
		command.environment().put("IA_TARGET", directory.toRealPath().toString());
		Path alias = Path.of(run(command));
		assumeFalse(alias.equals(directory.toRealPath()), "8.3 names are unavailable on this volume");
		assertTrue(Files.isSameFile(directory, alias));
		return alias;
	}

	private static String run(ProcessBuilder command) throws Exception {
		var process = command.redirectErrorStream(true).start();
		String output = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_16LE).strip();
		assertEquals(0, process.waitFor(), output);
		return output;
	}
}
