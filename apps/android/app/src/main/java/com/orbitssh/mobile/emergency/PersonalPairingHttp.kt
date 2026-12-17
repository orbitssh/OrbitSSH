package com.orbitssh.mobile.emergency

import com.orbitssh.mobile.BuildConfig
import java.io.IOException
import java.net.CookieHandler
import java.net.URL
import java.util.Base64
import javax.net.ssl.HttpsURLConnection

internal const val PERSONAL_READ_URL = "${BuildConfig.EMERGENCY_CLOUD_ORIGIN}/api/sync/mobile/v1/personal-hosts"
internal const val PERSONAL_READ_SCOPE = "orbit.mobile.personal-hosts.read"
internal const val PERSONAL_TTL_MS = 7L * 24 * 60 * 60 * 1000
private const val PERSONAL_PAIR_URL = "$PERSONAL_READ_URL/grants/exchange"
private val urlAlphabet = Regex("[A-Za-z0-9_-]{43}")

internal fun canonicalPersonalCode(value: String, prefix: String): Boolean {
    if (value.length != prefix.length + 43 || !value.startsWith(prefix)) return false
    val part = value.substring(prefix.length)
    if (!urlAlphabet.matches(part)) return false
    val decoded = Base64.getUrlDecoder().decode(part)
    return try {
        decoded.size == 32 && Base64.getUrlEncoder().withoutPadding().encodeToString(decoded) == part
    } finally { decoded.fill(0) }
}

internal class PersonalScopedGrant(val token: String, val expiresAtMs: Long) {
    override fun toString() = "PersonalScopedGrant([redacted])"
}

internal sealed interface PersonalGrantExchange {
    class Received(val grant: PersonalScopedGrant) : PersonalGrantExchange
    data object Unavailable : PersonalGrantExchange
    data object Rejected : PersonalGrantExchange
    data object NetworkFailure : PersonalGrantExchange
}

internal class PersonalPairingHttp(
    private val connect: (URL) -> HttpsURLConnection = { url ->
        if (CookieHandler.getDefault() != null) throw IOException("Ambient cookies are not allowed")
        url.openConnection() as HttpsURLConnection
    },
    private val wallClock: () -> Long = System::currentTimeMillis,
) {
    fun exchange(code: String, verifier: ByteArray): PersonalGrantExchange {
        if (!canonicalPersonalCode(code, "opep1_") || verifier.size != 43 || verifier.any {
                val c = it.toInt()
                c !in 65..90 && c !in 97..122 && c !in 48..57 && c != 45 && c != 95
            }) return PersonalGrantExchange.Rejected
        val body = ("{\"pairing_code\":\"$code\",\"verifier\":\"").toByteArray(Charsets.US_ASCII) +
            verifier + "\"}".toByteArray(Charsets.US_ASCII)
        return try {
            val request = connect(URL(PERSONAL_PAIR_URL))
            try {
                request.requestMethod = "POST"
                request.doOutput = true
                request.useCaches = false
                request.instanceFollowRedirects = false
                request.connectTimeout = 8_000
                request.readTimeout = 8_000
                request.setRequestProperty("Content-Type", "application/json")
                request.setRequestProperty("Accept", "application/json")
                request.setRequestProperty("Accept-Encoding", "identity")
                request.setRequestProperty("Cache-Control", "no-store")
                request.setFixedLengthStreamingMode(body.size)
                if (Thread.currentThread().isInterrupted) throw IOException("Pairing interrupted")
                val start = System.nanoTime()
                request.outputStream.use { it.write(body) }
                when (request.responseCode) {
                    200 -> readGrant(request, start)
                    400, 401, 403, 410, 422 -> PersonalGrantExchange.Rejected
                    404, 405, 501 -> PersonalGrantExchange.Unavailable
                    else -> PersonalGrantExchange.NetworkFailure
                }
            } finally { request.disconnect() }
        } catch (_: InvalidPersonalProjection) {
            PersonalGrantExchange.Rejected
        } catch (_: IOException) {
            PersonalGrantExchange.NetworkFailure
        } finally { body.fill(0) }
    }

    private fun readGrant(request: HttpsURLConnection, start: Long): PersonalGrantExchange {
        requireProjection(request.contentType?.substringBefore(';')?.trim().equals("application/json", true))
        requireProjection(request.contentEncoding == null || request.contentEncoding.equals("identity", true))
        val buffer = ByteArray(2049)
        requireProjection(request.contentLengthLong < buffer.size)
        try {
            var length = 0
            request.inputStream.use { input ->
                while (length < buffer.size) {
                    if (Thread.currentThread().isInterrupted || System.nanoTime() - start > 20_000_000_000L) {
                        throw IOException("Pairing interrupted")
                    }
                    val count = input.read(buffer, length, buffer.size - length)
                    if (count == -1) break
                    requireProjection(count > 0)
                    length += count
                }
            }
            requireProjection(length in 1 until buffer.size)
            val response = buffer.copyOf(length)
            return try { parseGrant(response) } finally { response.fill(0) }
        } finally { buffer.fill(0) }
    }

    private fun parseGrant(response: ByteArray): PersonalGrantExchange {
        var token: String? = null
        var type: String? = null
        var scope: String? = null
        var expiry: Long? = null
        readProjectionJson(response) { json ->
            json.fields { field ->
                when (field) {
                    "access_token" -> token = json.string(64)
                    "token_type" -> type = json.string(16)
                    "scope" -> scope = json.string(64)
                    "expires_at_ms" -> expiry = json.positiveLong()
                    else -> throw InvalidPersonalProjection()
                }
            }
        }
        val value = token ?: throw InvalidPersonalProjection()
        val expires = expiry ?: throw InvalidPersonalProjection()
        val now = wallClock()
        requireProjection(type == "Bearer" && scope == PERSONAL_READ_SCOPE && canonicalPersonalCode(value, "oper1_") &&
            expires > now && expires - now <= PERSONAL_TTL_MS + 300_000L)
        return PersonalGrantExchange.Received(PersonalScopedGrant(value, expires))
    }
}
