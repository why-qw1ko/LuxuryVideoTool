package com.buleng.luxuryvideo.data

import java.net.URI

const val MAX_APP_UPDATE_BYTES = 256L * 1024 * 1024

data class AndroidRelease(
    val id: String,
    val versionCode: Long,
    val versionName: String,
    val changelog: String,
    val forceUpdate: Boolean,
    val packageName: String,
    val size: Long,
    val sha256: String,
    val downloadUrl: String,
    val publishedAt: String,
    val browserDownload: Boolean = false,
    val browserDownloadUrl: String = "",
    val pushDisabled: Boolean = false,
    val inAppDownloadUrl: String = "",
) {
    fun isUpdateFor(version: Long): Boolean = !pushDisabled && versionCode > version

    fun validate(expectedPackage: String) {
        require(id.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "更新包标识不正确。" }
        require(versionCode in 1..2_100_000_000L && versionName.isNotBlank() && versionName.length <= 128) { "新版版本信息不正确。" }
        require(changelog.codePointCount(0, changelog.length) <= 10_000) { "更新说明过长。" }
        require(packageName == expectedPackage) { "更新包不属于当前应用。" }
        require(size in 1..MAX_APP_UPDATE_BYTES) { "更新包大小不正确。" }
        require(sha256.matches(Regex("[a-f0-9]{64}"))) { "更新包校验信息不正确。" }
        val path = URI(downloadUrl)
        require(downloadUrl.startsWith("/") && !downloadUrl.startsWith("//") && !path.isAbsolute &&
            path.rawAuthority == null && path.rawQuery == null && path.rawFragment == null &&
            path.normalize().rawPath == path.rawPath
        ) { "更新包下载地址不正确。" }
        if (browserDownloadUrl.isNotEmpty()) appUpdateWebUri(browserDownloadUrl)
        if (inAppDownloadUrl.isNotEmpty()) appUpdateWebUri(inAppDownloadUrl)
    }
}

fun appUpdateBrowserUri(server: String, release: AndroidRelease): URI =
    if (release.browserDownloadUrl.isBlank()) appUpdateDownloadUri(server, release.downloadUrl)
    else appUpdateWebUri(release.browserDownloadUrl)

fun appUpdateApkUri(server: String, release: AndroidRelease): URI =
    if (release.inAppDownloadUrl.isBlank()) appUpdateDownloadUri(server, release.downloadUrl)
    else appUpdateWebUri(release.inAppDownloadUrl)

fun appUpdateRedirectUri(source: URI, location: String): URI {
    require(location.isNotBlank() && location.length <= 2048 &&
        location.none { it.isISOControl() || it.isWhitespace() }
    ) { "更新包重定向地址不正确。" }
    return appUpdateWebUri(source.resolve(URI(location)).toASCIIString())
}

private fun appUpdateWebUri(url: String): URI {
    require(url.toByteArray(Charsets.UTF_8).size <= 2048 &&
        url.none { it.isISOControl() || it.isWhitespace() }
    ) { "下载地址不正确。" }
    val uri = URI(url)
    require(uri.scheme?.lowercase() in setOf("http", "https") && !uri.host.isNullOrBlank() &&
        uri.rawUserInfo == null && uri.port in -1..65535 && uri.rawAuthority?.endsWith(":") != true
    ) { "下载地址必须是有效的 HTTP 或 HTTPS 链接。" }
    return uri
}

fun appUpdateDownloadUri(server: String, path: String): URI {
    val base = URI(server.trim().trimEnd('/'))
    require(base.scheme in setOf("http", "https") && !base.host.isNullOrBlank() &&
        base.rawUserInfo == null && base.rawQuery == null && base.rawFragment == null
    ) { "请先设置有效的服务器地址。" }
    val target = base.resolve(path)
    require(target.scheme == base.scheme && target.host.equals(base.host, true) && target.port == base.port &&
        target.rawUserInfo == null && target.rawFragment == null
    ) { "更新包必须由当前服务器提供。" }
    return target
}
