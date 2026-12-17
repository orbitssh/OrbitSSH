package com.orbitssh.mobile.emergency

import java.nio.CharBuffer
import java.security.GeneralSecurityException
import java.util.Base64
import javax.crypto.BadPaddingException
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

internal data class PersonalEmergencyHost(
    val id: String, val label: String, val hostname: String, val port: Int, val username: String,
) {
    override fun toString() = "PersonalEmergencyHost([redacted])"
}

internal class PersonalProjectionCryptoUnavailable : Exception("Personal projection cryptography unavailable")

/** Accepts only the emergency host projection, never the desktop vault format. */
internal object PersonalEmergencyHosts {
    const val MAX_ENVELOPE_BYTES = 512 * 1024
    private const val MAX_HOSTS = 250
    private const val KDF = "PBKDF2-HMAC-SHA256"
    private const val ITERATIONS = 600_000
    private const val TAG_BYTES = 16
    private val AAD = "OrbitSSH Android emergency hosts v1".toByteArray(Charsets.UTF_8)
    private val hostIdFormat = Regex("[A-Za-z0-9._:-]{1,128}")
    private val ipLikeLabel = Regex("(?:0[xX][0-9A-Fa-f]+|[0-9]+)")
    private val dnsLabel = Regex("[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")
    private val prohibitedText = Regex("[\\p{Cc}\\p{Cf}\\p{Cs}\\p{Zl}\\p{Zp}]")

    /** Caller owns and wipes passphrase; do not call on the main thread. */
    fun open(envelope: ByteArray, passphrase: CharArray): List<PersonalEmergencyHost> {
        requireProjection(envelope.size in 1..MAX_ENVELOPE_BYTES)
        requireProjection(passphrase.size in 1..4096 && hasValidSurrogates(CharBuffer.wrap(passphrase)))
        var version: Int? = null
        var kdf: String? = null
        var iterations: Int? = null
        var saltText: String? = null
        var ivText: String? = null
        var ciphertextText: String? = null
        readProjectionJson(envelope) { json ->
            json.fields { key ->
                when (key) {
                    "version" -> version = json.positiveInteger()
                    "kdf" -> kdf = json.string(32)
                    "iterations" -> iterations = json.positiveInteger()
                    "salt" -> saltText = json.string(44)
                    "iv" -> ivText = json.string(16)
                    "ciphertext" -> ciphertextText = json.string(MAX_ENVELOPE_BYTES)
                    else -> throw InvalidPersonalProjection()
                }
            }
        }
        requireProjection(version == 1 && kdf == KDF && iterations == ITERATIONS)
        val salt = decode(saltText, 32..32)
        val iv = decode(ivText, 12..12)
        val ciphertext = decode(ciphertextText, (TAG_BYTES + 1)..MAX_ENVELOPE_BYTES)
        val spec = PBEKeySpec(passphrase, salt, ITERATIONS, 256)
        val plaintext = try {
            val derived = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
            try {
                Cipher.getInstance("AES/GCM/NoPadding").run {
                    init(Cipher.DECRYPT_MODE, SecretKeySpec(derived, "AES"), GCMParameterSpec(TAG_BYTES * 8, iv))
                    updateAAD(AAD)
                    doFinal(ciphertext)
                }
            } finally {
                derived.fill(0)
            }
        } catch (_: BadPaddingException) {
            throw InvalidPersonalProjection()
        } catch (_: GeneralSecurityException) {
            throw PersonalProjectionCryptoUnavailable()
        } finally {
            spec.clearPassword()
            salt.fill(0)
            iv.fill(0)
            ciphertext.fill(0)
        }
        return try {
            readProjectionJson(plaintext, ::readHostList)
        } finally {
            plaintext.fill(0)
        }
    }

    private fun decode(text: String?, size: IntRange): ByteArray {
        val input = text ?: throw InvalidPersonalProjection()
        val decoded = try {
            Base64.getDecoder().decode(input)
        } catch (_: IllegalArgumentException) {
            throw InvalidPersonalProjection()
        }
        requireProjection(decoded.size in size && Base64.getEncoder().encodeToString(decoded) == input)
        return decoded
    }

    private fun readHostList(json: ProjectionJson): List<PersonalEmergencyHost> {
        var version: Int? = null
        var foundHosts = false
        val hosts = ArrayList<PersonalEmergencyHost>()
        val hostIds = HashSet<String>()
        json.fields { key ->
            when (key) {
                "version" -> version = json.positiveInteger()
                "hosts" -> {
                    foundHosts = true
                    json.items(MAX_HOSTS) {
                        val host = readHost(json)
                        requireProjection(hostIds.add(host.id))
                        hosts.add(host)
                    }
                }
                else -> throw InvalidPersonalProjection()
            }
        }
        requireProjection(version == 1 && foundHosts)
        return hosts.toList()
    }

    private fun readHost(json: ProjectionJson): PersonalEmergencyHost {
        var id: String? = null
        var label: String? = null
        var hostname: String? = null
        var port: Int? = null
        var username: String? = null
        json.fields { key ->
            when (key) {
                "id" -> id = json.string(128).also { requireProjection(hostIdFormat.matches(it)) }
                "label" -> label = json.string(120).also { requireProjection(safeText(it)) }
                "hostname" -> hostname = json.string(253).also { requireProjection(validHostname(it)) }
                "port" -> port = json.positiveInteger().also { requireProjection(it in 1..65535) }
                "username" -> username = json.string(128).also {
                    requireProjection(safeText(it) && it.none { ch -> ch.isWhitespace() || ch == '@' })
                }
                else -> throw InvalidPersonalProjection()
            }
        }
        return PersonalEmergencyHost(
            id ?: throw InvalidPersonalProjection(),
            label ?: throw InvalidPersonalProjection(),
            hostname ?: throw InvalidPersonalProjection(),
            port ?: throw InvalidPersonalProjection(),
            username ?: throw InvalidPersonalProjection(),
        )
    }

    private fun safeText(value: String) = value.isNotEmpty() && !value.first().isWhitespace() &&
        !value.last().isWhitespace() && !prohibitedText.containsMatchIn(value)

    private fun validHostname(value: String): Boolean {
        if (':' in value) return validIpv6(value)
        if (value.all { it in '0'..'9' || it == '.' }) return validIpv4(value)
        val parts = value.split('.')
        return parts.all(dnsLabel::matches) && !parts.all(ipLikeLabel::matches)
    }

    private fun validIpv4(value: String): Boolean {
        val fields = value.split('.')
        return fields.size == 4 && fields.all {
            it.isNotEmpty() && it.length <= 3 && it.all { ch -> ch in '0'..'9' } &&
                (it.length == 1 || it.first() != '0') && (it.toIntOrNull() ?: 256) <= 255
        }
    }

    private fun validIpv6(value: String): Boolean {
        if (value.length > 45) return false
        val sides = value.split("::", limit = 3)
        if (sides.size > 2) return false
        var words = 0
        for (side in sides) {
            if (side.isEmpty() && sides.size == 2) continue
            for (group in side.split(':')) {
                if ('.' in group) {
                    if (!value.endsWith(":" + group) || !validIpv4(group)) return false
                    words += 2
                } else {
                    if (group.length !in 1..4 || !group.all {
                            it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F'
                        }) return false
                    words++
                }
            }
        }
        return if (sides.size == 2) words < 8 else words == 8
    }
}
