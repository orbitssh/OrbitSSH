package com.orbitssh.mobile.emergency

import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

internal object TeamEmergencyCrypto {
    val teamIdFormat = Regex("t-[0-9a-f]{32}")
    private val alphabet = Regex("[A-Za-z0-9_-]+")
    private const val LIMIT = 9_007_199_254_740_991L
    fun encode(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    fun digest(bytes: ByteArray): String = encode(MessageDigest.getInstance("SHA-256").digest(bytes))
    fun validId(value: String): Boolean = value.length == 43 && runCatching { decode(value, 32..32) }.isSuccess
    fun decode(value: String, size: IntRange): ByteArray {
        requireProjection(alphabet.matches(value))
        val decoded = try { Base64.getUrlDecoder().decode(value) } catch (_: IllegalArgumentException) { throw InvalidPersonalProjection() }
        requireProjection(decoded.size in size && encode(decoded) == value)
        return decoded
    }
    class Issuer(val key: ECPublicKey, val id: String)
    fun pin(encoded: String?): Issuer? = runCatching {
        val spki = decode(encoded?.takeIf { it.length in 100..200 } ?: return null, 64..128)
        val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(spki)) as ECPublicKey
        val p = AlgorithmParameters.getInstance("EC").run {
            init(ECGenParameterSpec("secp256r1"))
            getParameterSpec(ECParameterSpec::class.java)
        }
        requireProjection(key.params.curve == p.curve && key.params.generator == p.generator &&
            key.params.order == p.order && key.params.cofactor == p.cofactor && key.encoded.contentEquals(spki))
        Issuer(key, digest(spki))
    }.getOrNull()
    fun proof(binding: TeamEmergencyProjection.Binding, nonce: String, clientNonce: String): ByteArray =
        listOf("OrbitSSH Team Device Proof v1", binding.teamId, binding.grantId, binding.deviceKeyId,nonce,clientNonce).joinToString("\n").toByteArray()
    data class Grant(val binding: TeamEmergencyProjection.Binding, val expiresAtMs: Long)
    data class CheckedLease(val lease: TeamEmergencyProjection.Lease, val lifetimeMs: Long)
    fun parseGrant(text: String, actualDeviceKeyId: String): Grant {
        requireProjection(text.length in 1..1024)
        var team = ""; var grant = ""; var device = ""; var expiry = 0L
        readProjectionJson(text.toByteArray()) { json -> json.fields { field -> when (field) {
            "teamId" -> team = json.string(35)
            "grantId" -> grant = json.string(43)
            "deviceKeyId" -> device = json.string(43)
            "expiresAtMs" -> expiry = json.positiveLong()
            else -> throw InvalidPersonalProjection()
        } } }
        requireProjection(teamIdFormat.matches(team) && validId(grant) && validId(device) && device == actualDeviceKeyId && expiry > 0)
        return Grant(TeamEmergencyProjection.Binding(team, grant, device), expiry)
    }
    fun open(envelope: ByteArray, issuer: Issuer, grant: Grant, key: ByteArray, clientNonce: String,
        started: TeamEmergencyProjection.ElapsedClock, previous: Long): CheckedLease? = runCatching {
        requireProjection(key.size == 32 && envelope.size in 1..256 * 1024)
        var payload = ""; var signature = ""; var ciphertext = ""; var outer = ""
        readProjectionJson(envelope) { j -> j.fields { f -> when (f) {
            "payload" -> payload = j.string(8192)
            "signature" -> signature = j.string(128)
            "ciphertext" -> ciphertext = j.string(250 * 1024)
            "keyId" -> outer = j.string(43)
            else -> throw InvalidPersonalProjection()
        } } }
        requireProjection(outer == issuer.id)
        val sig = Signature.getInstance("SHA256withECDSA")
        sig.initVerify(issuer.key)
        sig.update(("OrbitSSH Team Lease v1\n" + payload).toByteArray())
        requireProjection(sig.verify(decode(signature,64..80)))
        val b = grant.binding
        val recipient = digest(key)
        var seen = 0; var rev = 0L; var projection = 0L; var from = 0L; var until = 0L; var encryptedHash = ""
        readProjectionJson(decode(payload,1..6144)) { j -> j.fields { f ->
            seen++
            when (f) {
                "schema" -> requireProjection(j.positiveInteger() == 1)
                "issuer" -> requireProjection(j.string(32) == "orbitssh-team-emergency-v1")
                "scope" -> requireProjection(j.string(32) == TeamEmergencyProjection.READ_SCOPE)
                "keyId" -> requireProjection(j.string(43) == issuer.id)
                "teamId" -> requireProjection(j.string(35) == b.teamId)
                "grantId" -> requireProjection(j.string(43) == b.grantId)
                "deviceKeyId" -> requireProjection(j.string(43) == b.deviceKeyId)
                "recipientKeyId" -> requireProjection(j.string(43) == recipient)
                "clientNonce" -> requireProjection(j.string(43) == clientNonce)
                "revision" -> rev = j.positiveLong()
                "projectionRevision" -> projection = j.positiveLong()
                "issuedAtMs" -> from = j.positiveLong()
                "offlineUntilMs" -> until = j.positiveLong()
                "ciphertextSha256" -> encryptedHash = j.string(43)
                else -> throw InvalidPersonalProjection()
            }
        } }
        requireProjection(seen == 14 && rev in 1..LIMIT && rev > previous && projection in 1..LIMIT &&
            from > 0 && until > from && until <= grant.expiresAtMs && until - from <= 14_400_000L)
        val blob = decode(ciphertext,29..184320)
        requireProjection(digest(blob) == encryptedHash)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE,SecretKeySpec(key,"AES"),GCMParameterSpec(128,blob,0,12))
        cipher.updateAAD(listOf("OrbitSSH Team Projection v1",b.teamId,b.grantId,b.deviceKeyId,recipient,projection.toString()).joinToString("\n").toByteArray())
        val clear = cipher.doFinal(blob,12,blob.size-12)
        val rows = ArrayList<Map<String,Any>>()
        try {
            var found = false
            readProjectionJson(clear) { j -> j.fields { f ->
                requireProjection(f == "hosts"); found = true
                j.items(100) {
                    val row = HashMap<String,Any>()
                    j.fields { column -> row[column] = when(column) {
                        "id" -> j.string(128)
                        "label" -> j.string(120)
                        "address" -> j.string(255)
                        "port" -> j.positiveInteger()
                        "sshFingerprintSha256" -> j.string(50)
                        else -> throw InvalidPersonalProjection()
                    } }
                    rows.add(row)
                }
            } }
            requireProjection(found)
        } finally { clear.fill(0) }
        val manifest = mapOf("schema" to 1, "scope" to TeamEmergencyProjection.READ_SCOPE,
            "teamId" to b.teamId, "grantId" to b.grantId, "deviceKeyId" to b.deviceKeyId,
            "revision" to rev, "issuedAtMs" to from, "offlineUntilMs" to until, "hosts" to rows)
        TeamEmergencyProjection.Lease.acceptRefresh(envelope,{ TeamEmergencyProjection.SignedPayload(manifest,from) },b,
            TeamEmergencyProjection.Workspace.PRIMARY,started,previous,false)?.let { CheckedLease(it,until-from) }
    }.getOrNull()
}
