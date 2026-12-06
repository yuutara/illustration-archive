package com.yuutara.illustrationarchive.desktop;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

class DesktopSettingsTest {

	@Test
	void aReadLimitEditedByHandIntoSomethingSettingsNeverOffersFallsBackToTheDefault(@TempDir Path home) throws Exception {
		assertEquals(50, new DesktopSettings(home.toString()).reads(), "nothing saved yet");
		Files.createDirectories(home.resolve("config"));
		for (String value : new String[] {"999", "abc", "", "-25"}) {
			Files.writeString(home.resolve("config").resolve("settings.properties"), "x.sync.read-limit=" + value + "\n");
			assertEquals(50, new DesktopSettings(home.toString()).reads(), value);
		}
		Files.writeString(home.resolve("config").resolve("settings.properties"), "x.sync.read-limit=200\n");
		assertEquals(200, new DesktopSettings(home.toString()).reads());
	}

	@Test
	void onlyTheOfferedChoicesCanBeSaved(@TempDir Path home) {
		DesktopSettings settings = new DesktopSettings(home.toString());
		assertThrows(IllegalArgumentException.class, () -> settings.saveReads(30));
		assertEquals(50, settings.reads());
		settings.saveReads(100);
		assertEquals(100, new DesktopSettings(home.toString()).reads());
	}

	@Test
	void theModelChoiceIsUnsetUntilSavedAndBothModelsAreKeptTogether(@TempDir Path home) {
		DesktopSettings settings = new DesktopSettings(home.toString());
		assertNull(settings.aiModels().model(), "the launcher default applies until the user picks one");
		assertNull(settings.aiModels().fallbackModel());
		settings.saveAiModels("gemini-3.1-flash-lite", null);
		DesktopSettings reread = new DesktopSettings(home.toString());
		assertEquals("gemini-3.1-flash-lite", reread.aiModels().model());
		assertEquals("", reread.aiModels().fallbackModel(), "blank means the user chose no fallback");
	}

	@Test
	void aPairSwappedWhileItIsBeingReadIsNeverSeenHalfOldHalfNew(@TempDir Path home) throws Exception {
		DesktopSettings settings = new DesktopSettings(home.toString());
		String a = "gemini-4-hydrogen";
		String b = "gemini-3.1-flash-lite";
		settings.saveAiModels(a, b);
		var stop = new java.util.concurrent.atomic.AtomicBoolean();
		Thread swapper = new Thread(() -> {
			for (int i = 0; !stop.get(); i++) {
				if (i % 2 == 0) settings.saveAiModels(b, a);
				else settings.saveAiModels(a, b);
			}
		});
		swapper.start();
		try {
			for (int i = 0; i < 20_000; i++) {
				var choice = settings.aiModels();
				assertNotEquals(choice.model(), choice.fallbackModel(), "read " + i + " mixed two saved pairs");
			}
		} finally {
			stop.set(true);
			swapper.join();
		}
	}
}
