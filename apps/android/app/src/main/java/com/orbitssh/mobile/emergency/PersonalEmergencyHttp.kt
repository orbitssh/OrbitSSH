package com.orbitssh.mobile.emergency

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.net.CookieHandler
import java.net.URI
import java.net.URL
import javax.net.ssl.HttpsURLConnection

internal enum class PersonalSyncWorkspace { PRIMARY, ALTERNATE }

internal sealed interface PersonalSyncResult {
    data class Ready(val hosts: List<PersonalEmergencyHost>) : PersonalSyncResult
    data object Unavailable : PersonalSyncResult
    data object AccessDenied : PersonalSyncResult
    data object NetworkFailure : PersonalSyncResult
    data object InvalidOrLocked : PersonalSyncResult
}

/** Only for the future account-bound projection API. Never supply a desktop token. */
internal class PersonalEmergencyHttp(
    private val configuredEndpoint: URI? = null,
    private val openConnection: (URL) -> HttpsURLConnection = { url ->
        if (CookieHandler.getDefault() != null) throw IOException("Ambient cookies unavailable for sync")
        url.openConnection() as HttpsURLConnection
    },
) {
    private val bearerFormat = Regex("[A-Za-z0-9._~+/\\-]+={0,2}")

    /** Blocking; run off the UI thread. Discard results if workspace or account changed. */
    fun sync(
        workspace: PersonalSyncWorkspace,
        scopedBearer: String?,
        projectionPassphrase: CharArray,
    ): PersonalSyncResult {
        if (workspace != PersonalSyncWorkspace.PRIMARY) return PersonalSyncResult.Unavailable
        val endpoint = configuredEndpoint ?: return PersonalSyncResult.Unavailable
        if (endpoint.toString() != "https://orbitssh.com/api/sync/mobile/v1/personal-hosts") {
            return PersonalSyncResult.Unavailable
        }
        if (scopedBearer == null || scopedBearer.length !in 1..8192 || !bearerFormat.matches(scopedBearer)) {
            return PersonalSyncResult.AccessDenied
        }
        if (projectionPassphrase.size !in 1..4096) return PersonalSyncResult.InvalidOrLocked
        return try {
            val request = openConnection(endpoint.toURL())
            try {
                readSnapshot(request, scopedBearer, projectionPassphrase)
            } finally {
                request.disconnect()
            }
        } catch (_: InvalidPersonalProjection) {
            PersonalSyncResult.InvalidOrLocked
        } catch (_: PersonalProjectionCryptoUnavailable) {
            PersonalSyncResult.Unavailable
        } catch (_: IOException) {
            PersonalSyncResult.NetworkFailure
        }
    }

    private fun readSnapshot(request: HttpsURLConnection, scopedBearer: String, passphrase: CharArray): PersonalSyncResult {
        request.requestMethod = "GET"
        request.doOutput = false
        request.useCaches = false
        request.instanceFollowRedirects = false
        request.connectTimeout = 8_000
        request.readTimeout = 8_000
        request.setRequestProperty("Authorization", "Bearer $scopedBearer")
        request.setRequestProperty("Accept", "application/json")
        request.setRequestProperty("Accept-Encoding", "identity")
        request.setRequestProperty("Cache-Control", "no-store")
        val startedAt = System.nanoTime()
        when (request.responseCode) {
            200 -> Unit
            401, 403 -> return PersonalSyncResult.AccessDenied
            404, 410, 501 -> return PersonalSyncResult.Unavailable
            else -> return PersonalSyncResult.NetworkFailure
        }
        val encoding = request.contentEncoding
        requireProjection(encoding == null || encoding.equals("identity", ignoreCase = true))
        requireProjection(request.contentType?.substringBefore(';')?.trim().equals("application/json", ignoreCase = true))
        val cap = PersonalEmergencyHosts.MAX_ENVELOPE_BYTES
        requireProjection(request.contentLengthLong <= cap.toLong())
        val encrypted = request.inputStream.use { readBounded(it, cap, startedAt) }
        return try {
            PersonalSyncResult.Ready(PersonalEmergencyHosts.open(encrypted, passphrase))
        } finally {
            encrypted.fill(0)
        }
    }

    private fun readBounded(input: InputStream, cap: Int, startedAt: Long): ByteArray {
        val bytes = ByteArrayOutputStream(8192)
        val buffer = ByteArray(8192)
        while (true) {
            requireTime(startedAt)
            val count = input.read(buffer, 0, minOf(buffer.size, cap - bytes.size() + 1))
            requireTime(startedAt)
            if (count == -1) break
            requireProjection(count > 0 && count <= cap - bytes.size())
            bytes.write(buffer, 0, count)
        }
        requireProjection(bytes.size() > 0)
        return bytes.toByteArray()
    }

    private fun requireTime(startedAt: Long) {
        if (Thread.currentThread().isInterrupted || System.nanoTime() - startedAt > 20_000_000_000L) {
            throw InterruptedIOException("Personal projection request timed out or was interrupted")
        }
    }
}
