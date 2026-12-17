package com.orbitssh.mobile.emergency

import com.orbitssh.mobile.BuildConfig
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.CookieHandler
import java.net.URL
import java.security.SecureRandom
import javax.net.ssl.HttpsURLConnection

internal sealed interface TeamExchange {
    class Envelope(val bytes: ByteArray, val clientNonce: String) : TeamExchange
    data object Unavailable : TeamExchange
    data object Rejected : TeamExchange
    data object Revoked : TeamExchange
    data object NeedsPublication : TeamExchange
    data object NetworkFailure : TeamExchange
}
internal class TeamEmergencyHttp(
    private val opener: (URL) -> HttpsURLConnection = { url ->
        if (CookieHandler.getDefault() != null) throw IOException("Ambient cookies are not allowed")
        url.openConnection() as HttpsURLConnection
    },
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val random = SecureRandom()
    fun refresh(b: TeamEmergencyProjection.Binding, sign: (ByteArray) -> ByteArray): TeamExchange {
        require(TeamEmergencyCrypto.teamIdFormat.matches(b.teamId) && TeamEmergencyCrypto.validId(b.grantId) && TeamEmergencyCrypto.validId(b.deviceKeyId))
        val fields = """"teamId":"${b.teamId}","grantId":"${b.grantId}","deviceKeyId":"${b.deviceKeyId}""""
        return try {
            repeat(2) { attempt ->
                val (status, challenge) = post("challenge", "{$fields}", 2048)
                if (status != 200) {
                    if (status == 401 && attempt == 0) return@repeat
                    return map(status)
                }
                var nonce = ""; var expiry = 0L
                readProjectionJson(challenge) { j -> j.fields { field -> when (field) {
                    "nonce" -> nonce = j.string(43)
                    "expiresAtMs" -> expiry = j.positiveLong()
                    else -> throw InvalidPersonalProjection()
                } } }
                val now = clock()
                requireProjection(TeamEmergencyCrypto.validId(nonce) && expiry > now && expiry-now <= 180_000)
                val client = TeamEmergencyCrypto.encode(ByteArray(32).also(random::nextBytes))
                val der = sign(TeamEmergencyCrypto.proof(b,nonce,client))
                requireProjection(der.size in 64..80)
                val signature = TeamEmergencyCrypto.encode(der)
                val (result, frame) = post("refresh", """{$fields,"nonce":"$nonce","clientNonce":"$client","proof":"$signature"}""", 256*1024)
                if (result == 200) return TeamExchange.Envelope(frame,client)
                if (result != 401 || attempt != 0) return map(result)
            }
            TeamExchange.Rejected
        } catch (_: IOException) { TeamExchange.NetworkFailure }
        catch (_: InvalidPersonalProjection) { TeamExchange.Rejected }
    }
    private fun map(status: Int): TeamExchange = when(status) {
        401 -> TeamExchange.Rejected
        403 -> TeamExchange.Revoked
        409 -> TeamExchange.NeedsPublication
        404,405,501 -> TeamExchange.Unavailable
        else -> TeamExchange.NetworkFailure
    }
    private fun post(route: String, json: String, limit: Int): Pair<Int,ByteArray> {
        check(route == "challenge" || route == "refresh")
        val conn = opener(URL("${BuildConfig.EMERGENCY_CLOUD_ORIGIN}/api/sync/mobile/v1/team-hosts/$route"))
        return try {
            conn.requestMethod = "POST"; conn.doOutput = true; conn.useCaches = false; conn.instanceFollowRedirects = false
            conn.connectTimeout = 8000; conn.readTimeout = 8000
            conn.setRequestProperty("Content-Type","application/json")
            conn.setRequestProperty("Accept","application/json")
            conn.setRequestProperty("Accept-Encoding","identity")
            conn.setRequestProperty("Cache-Control","no-store")
            val body = json.toByteArray()
            conn.setFixedLengthStreamingMode(body.size)
            val start = System.nanoTime()
            conn.outputStream.use { it.write(body) }
            val status = conn.responseCode
            if (status != 200) return status to ByteArray(0)
            requireProjection(conn.contentLengthLong <= limit.toLong() &&
                conn.contentType?.substringBefore(';')?.trim().equals("application/json",true) &&
                (conn.contentEncoding == null || conn.contentEncoding.equals("identity",true)))
            val out = ByteArrayOutputStream()
            conn.inputStream.use { input ->
                val buf = ByteArray(4096)
                while (true) {
                    if (Thread.currentThread().isInterrupted || System.nanoTime()-start>20_000_000_000L) throw IOException("Refresh interrupted")
                    val n = input.read(buf,0,minOf(buf.size,limit-out.size()+1))
                    if (n < 0) break
                    requireProjection(n > 0 && n <= limit-out.size())
                    out.write(buf,0,n)
                }
            }
            requireProjection(out.size() > 0)
            status to out.toByteArray()
        } finally { conn.disconnect() }
    }
}
