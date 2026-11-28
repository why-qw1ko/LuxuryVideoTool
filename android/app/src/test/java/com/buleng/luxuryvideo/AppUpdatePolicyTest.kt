package com.buleng.luxuryvideo

import com.buleng.luxuryvideo.data.AndroidRelease
import com.buleng.luxuryvideo.data.AppVersion
import com.buleng.luxuryvideo.data.MAX_APP_UPDATE_BYTES
import com.buleng.luxuryvideo.data.appUpdateApkUri
import com.buleng.luxuryvideo.data.appUpdateBrowserUri
import com.buleng.luxuryvideo.data.appUpdateDownloadUri
import com.buleng.luxuryvideo.data.appUpdateRedirectUri
import com.buleng.luxuryvideo.platform.AppUpdateState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URI

class AppUpdatePolicyTest {
    private val release = AndroidRelease(
        id = "release-2",
        versionCode = 2,
        versionName = "1.1",
        changelog = "更新说明",
        forceUpdate = true,
        packageName = "com.buleng.luxuryvideo",
        size = 1024,
        sha256 = "a".repeat(64),
        downloadUrl = "/api/v1/app/android/apks/release-2",
        publishedAt = "2026-11-27T00:00:00Z",
    )

    @Test
    fun validPublishedReleaseKeepsVersionAndForcedPolicy() {
        release.validate("com.buleng.luxuryvideo")
        assertEquals(2L, release.versionCode)
        assertTrue(release.forceUpdate)
    }

    @Test
    fun installationRequiresExpectedPackageAndBoundedRealVersion() {
        assertRejected { release.copy(packageName = "other.package").validate(release.packageName) }
        assertRejected { release.copy(versionCode = 0).validate(release.packageName) }
        assertRejected { release.copy(versionCode = 2_100_000_001L).validate(release.packageName) }
    }

    @Test
    fun updatePayloadMustHaveBoundedSizeAndCompleteHash() {
        assertRejected { release.copy(size = 0).validate(release.packageName) }
        assertRejected { release.copy(size = MAX_APP_UPDATE_BYTES + 1).validate(release.packageName) }
        assertRejected { release.copy(sha256 = "short").validate(release.packageName) }
    }

    @Test
    fun releaseCannotPointAtAnotherServerOrTraversalPath() {
        listOf("https://other.example/update.apk", "//other.example/update.apk", "/updates/../private.apk", "/updates/a.apk?token=secret").forEach { path ->
            assertRejected { release.copy(downloadUrl = path).validate(release.packageName) }
        }
    }

    @Test
    fun updateRequestResolvesOnlyOnConfiguredOrigin() {
        assertEquals("https://capture.example:8443/api/v1/app/android/version",
            appUpdateDownloadUri("https://capture.example:8443", "/api/v1/app/android/version").toASCIIString())
        assertRejected { appUpdateDownloadUri("https://capture.example", "https://other.example/update.apk") }
        assertRejected { appUpdateDownloadUri("https://capture.example", "http://capture.example/update.apk") }
        assertRejected { appUpdateDownloadUri("https://capture.example:8443", "https://capture.example/update.apk") }
    }

    @Test
    fun serverAddressCannotContainCredentialsOrSessionQueries() {
        assertRejected { appUpdateDownloadUri("https://user:password@capture.example", release.downloadUrl) }
        assertRejected { appUpdateDownloadUri("https://capture.example?token=secret", release.downloadUrl) }
        assertRejected { appUpdateDownloadUri("file:///tmp/update.apk", release.downloadUrl) }
    }

    @Test
    fun legacyReleaseDefaultsToInAppDownloadAndEnabledPush() {
        assertFalse(release.browserDownload)
        assertEquals("", release.browserDownloadUrl)
        assertFalse(release.pushDisabled)
        assertEquals("", release.inAppDownloadUrl)
        assertTrue(release.isUpdateFor(1))
    }

    @Test
    fun browserFallbackUsesPublishedApkOnConfiguredServer() {
        assertEquals("https://capture.example:8443" + release.downloadUrl,
            appUpdateBrowserUri("https://capture.example:8443", release).toASCIIString())
        assertRejected { appUpdateBrowserUri("https://user:password@capture.example", release) }
    }

    @Test
    fun browserModeCanUseAnExternalHttpDownloadPage() {
        val browserRelease = release.copy(browserDownload = true,
            browserDownloadUrl = "https://downloads.example/latest?channel=stable#android")
        browserRelease.validate(release.packageName)
        assertEquals(browserRelease.browserDownloadUrl,
            appUpdateBrowserUri("https://capture.example", browserRelease).toASCIIString())
    }

    @Test
    fun browserLinksRejectNonWebSchemesCredentialsAndControlCharacters() {
        listOf("javascript:alert(1)", "intent://download", "file:///sdcard/update.apk",
            "//downloads.example/update.apk", "https://user:password@downloads.example/update.apk",
            "https://downloads.example/update.apk\n", "https://downloads.example/" + "a".repeat(2048),
            "https://downloads.example:65536/update.apk", "https://downloads.example:/update.apk").forEach { url ->
            val invalid = release.copy(browserDownloadUrl = url)
            assertRejected { invalid.validate(release.packageName) }
            assertRejected { appUpdateBrowserUri("https://capture.example", invalid) }
        }
    }

    @Test
    fun disabledPushOverridesForcedUpdates() {
        val disabled = release.copy(forceUpdate = true, pushDisabled = true)
        assertFalse(disabled.isUpdateFor(1))
        assertFalse(AppUpdateState(AppVersion(1, "1.0"), release = disabled).forced)
        assertTrue(AppUpdateState(AppVersion(1, "1.0"), release = release).forced)
    }

    @Test
    fun currentOrNewerInstallationsNeverRequireUpdate() {
        assertFalse(release.isUpdateFor(release.versionCode))
        assertFalse(release.isUpdateFor(release.versionCode + 1))
        assertFalse(AppUpdateState(AppVersion(release.versionCode, "1.1"), release = release).forced)
    }

    @Test
    fun inAppDownloadDefaultsToPublishedApkOnConfiguredServer() {
        assertEquals("https://capture.example:8443" + release.downloadUrl,
            appUpdateApkUri("https://capture.example:8443", release).toASCIIString())
    }

    @Test
    fun inAppDownloadCanUseAnExternalDirectLink() {
        val direct = release.copy(inAppDownloadUrl = "https://downloads.example/android.apk?channel=stable")
        direct.validate(release.packageName)
        assertEquals(direct.inAppDownloadUrl,
            appUpdateApkUri("https://capture.example", direct).toASCIIString())
        assertEquals("https://capture.example" + release.downloadUrl,
            appUpdateBrowserUri("https://capture.example", direct).toASCIIString())
    }

    @Test
    fun inAppDownloadRejectsCredentialsNonWebSchemesAndInvalidPorts() {
        listOf("https://user:password@downloads.example/android.apk", "file:///tmp/update.apk",
            "//downloads.example/android.apk", "https://downloads.example:65536/android.apk", "https://downloads.example:/android.apk",
            "https://downloads.example/android.apk\r\n").forEach { url ->
            val invalid = release.copy(inAppDownloadUrl = url)
            assertRejected { invalid.validate(release.packageName) }
            assertRejected { appUpdateApkUri("https://capture.example", invalid) }
        }
    }

    @Test
    fun downloadRedirectsResolveRelativeLocationsAndValidateExternalTargets() {
        val source = URI("https://downloads.example/releases/start.apk")
        assertEquals("https://downloads.example/apk/final.apk",
            appUpdateRedirectUri(source, "../apk/final.apk").toASCIIString())
        assertEquals("https://cdn.example/final.apk",
            appUpdateRedirectUri(source, "https://cdn.example/final.apk").toASCIIString())
        listOf("https://user:password@cdn.example/final.apk", "file:///tmp/update.apk",
            "intent://install", "https://cdn.example:65536/final.apk", "\nhttps://cdn.example/final.apk").forEach { url ->
            assertRejected { appUpdateRedirectUri(source, url) }
        }
    }

    private fun assertRejected(action: () -> Unit) {
        assertTrue(runCatching(action).isFailure)
    }
}
