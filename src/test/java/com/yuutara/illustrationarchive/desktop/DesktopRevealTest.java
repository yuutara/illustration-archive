package com.yuutara.illustrationarchive.desktop;

import com.yuutara.illustrationarchive.dto.AssetContentInfo;
import com.yuutara.illustrationarchive.repository.AssetRepository;
import com.yuutara.illustrationarchive.storage.FileStorage;
import com.yuutara.illustrationarchive.storage.FileStorageService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class DesktopRevealTest {
    @TempDir Path home;
    final DesktopExternal shell = mock(DesktopExternal.class);
    final AssetRepository assets = mock(AssetRepository.class);

    DesktopController controller(FileStorage storage) {
        return new DesktopController(null, null, shell, null, null, null, null, null, assets, storage, home.toString());
    }

    @Test void selectsTheOriginalResolvedByActiveIdNotByDisplayName() throws Exception {
        Path media = Files.createDirectories(home.resolve("media")), album = Files.createDirectory(media.resolve("2026-12"));
        Path file = Files.write(album.resolve("sample art.png"), new byte[]{1,2,3});
        when(assets.findContentInfoById(31L)).thenReturn(Optional.of(new AssetContentInfo("2026-12/sample art.png","image/png",3,"test")));
        when(shell.reveal(file.toRealPath())).thenReturn(true);
        var answer = controller(new FileStorageService(media.toString(), home.toString())).reveal(31L);
        assertEquals(200,answer.getStatusCode().value());
        assertTrue(answer.getBody().opened());
        verify(shell).reveal(file.toRealPath());
        verifyNoMoreInteractions(shell);
    }

    @Test void missingFilesAndNonlocalStorageNeverLaunchExplorer() {
        when(assets.findContentInfoById(4L)).thenReturn(Optional.of(new AssetContentInfo("missing.png","image/png",1,"test")));
        var local = controller(new FileStorageService(home.resolve("media").toString(), home.toString()));
        assertEquals(404,local.reveal(4L).getStatusCode().value());
        var remote = controller(mock(FileStorage.class));
        assertEquals(404,remote.reveal(4L).getStatusCode().value());
        verify(assets,times(1)).findContentInfoById(4L);
        verifyNoInteractions(shell);
    }
}
