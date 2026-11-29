package com.buleng.luxuryvideo

import com.buleng.luxuryvideo.platform.downloadFileNameError
import com.buleng.luxuryvideo.platform.suggestedDownloadFileName
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DownloadFileNameTest {
    @Test
    fun acceptsEditedNameWhileKeepingOriginalExtension() {
        assertNull(downloadFileNameError("我的视频 2026.mp4", "source.mp4"))
        assertNull(downloadFileNameError("新照片.JPG", "photo.jpg"))
        assertNull(downloadFileNameError("下载说明", "说明"))
    }

    @Test
    fun rejectsPathsControlsAndEmptyNames() {
        listOf("", " ", ".", "..", "../片段.mp4", "目录/片段.mp4", "目录\\片段.mp4", "片段\n.mp4",
            "片段\u0000.mp4", "片段?.mp4", "片段:.mp4", " 文件.mp4", "文件.mp4 ", "文件.").forEach { name ->
            assertNotNull(name, downloadFileNameError(name))
        }
    }

    @Test
    fun rejectsRemovedOrChangedExtensionAndEmptyStem() {
        listOf("视频", "视频.mp3", ".mp4").forEach { name ->
            assertNotNull(name, downloadFileNameError(name, "source.mp4"))
        }
    }

    @Test
    fun boundsCharacterCountAndUtf8FilenameBytes() {
        assertNotNull(downloadFileNameError("a".repeat(161) + ".mp4"))
        assertNotNull(downloadFileNameError("中".repeat(73) + ".mp4"))
        assertNull(downloadFileNameError("中".repeat(72) + ".mp4"))
    }

    @Test
    fun suggestedNameCleansLegacyUnsafeNamesWithoutDroppingExtension() {
        assertEquals("作品_标题_.mp4", suggestedDownloadFileName(" 作品/标题?.mp4 "))
        assertEquals("download", suggestedDownloadFileName("..."))
        val suggested = suggestedDownloadFileName("长标题".repeat(100) + ".webp")
        assertTrue(suggested.endsWith(".webp"))
        assertNull(downloadFileNameError(suggested))
    }

    @Test
    fun suggestedNameDoesNotSplitSupplementaryUnicodeCharacters() {
        val stem = "\uD840\uDC00".repeat(100)
        val suggested = suggestedDownloadFileName(stem + ".mp4")
        val shortenedStem = suggested.removeSuffix(".mp4")
        assertEquals(0, shortenedStem.length % 2)
        assertTrue(shortenedStem.chunked(2).all { it == "\uD840\uDC00" })
        assertNull(downloadFileNameError(suggested))
    }
}
