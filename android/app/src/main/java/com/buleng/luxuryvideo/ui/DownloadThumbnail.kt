package com.buleng.luxuryvideo.ui

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.CancellationSignal
import android.os.SystemClock
import android.util.LruCache
import android.util.Size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.buleng.luxuryvideo.platform.DeviceDownload
import java.io.IOException
import java.util.concurrent.Callable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlin.math.max
import kotlin.math.roundToInt

private data class DownloadThumbnailKey(
    val owner: String,
    val server: String,
    val id: Long,
    val uri: String,
    val pixels: Int,
    val video: Boolean,
)

private fun isLocalThumbnailUri(uri: Uri): Boolean = uri.scheme.equals(ContentResolver.SCHEME_CONTENT, true) &&
    !uri.authority.isNullOrBlank() && uri.userInfo == null

@Composable
internal fun rememberDownloadThumbnail(item: DeviceDownload): Bitmap? {
    val resolver = LocalContext.current.contentResolver
    val pixels = with(LocalDensity.current) { 42.dp.roundToPx() }.coerceIn(42, 256)
    val mime = item.mimeType.substringBefore(';').lowercase()
    val eligible = item.completed && !item.source.archive &&
        (mime.startsWith("image/") || mime.startsWith("video/")) &&
        isLocalThumbnailUri(Uri.parse(item.localUri))
    val key = if (eligible) DownloadThumbnailKey(item.ownerId, item.serverUrl, item.id, item.localUri, pixels, mime.startsWith("video/")) else null
    var bitmap by remember(key) { mutableStateOf<Bitmap?>(null) }
    val cancellation = remember(key) { CancellationSignal() }
    DisposableEffect(cancellation) { onDispose { cancellation.cancel() } }
    LaunchedEffect(key, resolver) {
        if (key != null) bitmap = DownloadThumbnails.load(resolver, key, cancellation)
    }
    return bitmap
}

private object DownloadThumbnails {
    private val slots = Semaphore(2)
    private val cache = object : LruCache<DownloadThumbnailKey, Bitmap>(4 * 1024 * 1024) {
        override fun sizeOf(key: DownloadThumbnailKey, value: Bitmap): Int = value.allocationByteCount
    }
    private val failures = LinkedHashMap<DownloadThumbnailKey, Long>(64, .75f, true)

    suspend fun load(resolver: ContentResolver, key: DownloadThumbnailKey, cancellation: CancellationSignal): Bitmap? = withContext(Dispatchers.IO) {
        slots.withPermit {
            val context = currentCoroutineContext()
            fun checkActive() {
                context.ensureActive()
                cancellation.throwIfCanceled()
            }
            val retryAt = synchronized(failures) { failures[key] }
            if (retryAt != null && retryAt > SystemClock.elapsedRealtime()) return@withPermit null
            var unpublished: Bitmap? = null
            try {
                checkActive()
                val uri = Uri.parse(key.uri)
                if (!isLocalThumbnailUri(uri)) return@withPermit null
                resolver.openAssetFileDescriptor(uri, "r", cancellation)?.use { descriptor ->
                    // 命中内存缓存时仍验证文件可读，避免显示已删除文件的旧图。
                    cache.get(key)?.let { checkActive(); return@withPermit it }
                    unpublished = try {
                        resolver.loadThumbnail(uri, Size(key.pixels, key.pixels), cancellation)
                    } catch (error: Exception) {
                        checkActive()
                        if (key.video) {
                            val retriever = MediaMetadataRetriever()
                            try {
                                if (descriptor.declaredLength >= 0) retriever.setDataSource(descriptor.fileDescriptor, descriptor.startOffset, descriptor.declaredLength)
                                else retriever.setDataSource(descriptor.fileDescriptor)
                                retriever.getScaledFrameAtTime(-1L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, key.pixels, key.pixels)
                                    ?: throw IOException("无法读取视频缩略图")
                            } finally {
                                retriever.release()
                            }
                        } else {
                            val source = ImageDecoder.createSource(Callable {
                                resolver.openAssetFileDescriptor(uri, "r", cancellation) ?: throw IOException("文件不可用")
                            })
                            ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                                val ratio = key.pixels.toFloat() / max(info.size.width, info.size.height).coerceAtLeast(1)
                                if (ratio < 1f) decoder.setTargetSize(max(1, (info.size.width * ratio).roundToInt()), max(1, (info.size.height * ratio).roundToInt()))
                                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                            }
                        }
                    }
                    checkActive()
                    var result = requireNotNull(unpublished)
                    val largest = max(result.width, result.height)
                    if (largest > key.pixels) {
                        val ratio = key.pixels.toFloat() / largest
                        val scaled = Bitmap.createScaledBitmap(result, max(1, (result.width * ratio).roundToInt()), max(1, (result.height * ratio).roundToInt()), true)
                        if (scaled !== result) result.recycle()
                        result = scaled
                        unpublished = result
                    }
                    checkActive()
                    cache.put(key, result)
                    unpublished = null
                    synchronized(failures) { failures.remove(key) }
                    result
                } ?: throw IOException("文件不可用")
            } catch (error: CancellationException) {
                throw error
            } catch (error: OutOfMemoryError) {
                context.ensureActive()
                cache.evictAll()
                null
            } catch (error: Exception) {
                context.ensureActive()
                if (!cancellation.isCanceled) {
                    cache.remove(key)
                    synchronized(failures) {
                        failures[key] = SystemClock.elapsedRealtime() + 30_000L
                        while (failures.size > 64) failures.remove(failures.keys.first())
                    }
                }
                null
            } finally {
                unpublished?.recycle()
            }
        }
    }
}
