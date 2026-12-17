package com.orbitssh.mobile.ssh

import java.security.MessageDigest
import java.util.Base64
import java.util.Locale

class SshEndpoint(val host: String, val port: Int, val username: String) {
    init {
        require(dialHost.isNotBlank() && host.none { it.isWhitespace() || it.isISOControl() || it in "/\\@?#" })
        require(port in 1..65535)
        require(username.isNotBlank() && username.none(Char::isISOControl))
    }
    internal val dialHost: String get() = host.removePrefix("[").removeSuffix("]")
    val trustKey: String get() = "[${dialHost.lowercase(Locale.ROOT)}]:$port"
}
class HostIdentity(val algorithm: String, val fingerprint: String) {
    companion object {
        fun fromEncoded(algorithm: String, encoded: ByteArray): HostIdentity {
            val digest = MessageDigest.getInstance("SHA-256").digest(encoded)
            return HostIdentity(algorithm, "SHA256:" + Base64.getEncoder().withoutPadding().encodeToString(digest))
        }
    }
}
interface KnownHostPins {
    suspend fun read(trustKey: String): String?
    suspend fun insertIfAbsent(trustKey: String, fingerprint: String): String
}
class HostIdentityPolicy(private val pins: KnownHostPins, private val confirmNewHost: suspend (SshEndpoint, HostIdentity) -> Boolean) {
    internal suspend fun known(endpoint: SshEndpoint): String? = pins.read(endpoint.trustKey)
    internal suspend fun confirm(endpoint: SshEndpoint, key: HostIdentity): Boolean = confirmNewHost(endpoint, key)
    internal suspend fun commit(endpoint: SshEndpoint, key: HostIdentity): Boolean =
        pins.insertIfAbsent(endpoint.trustKey, key.fingerprint) == key.fingerprint
}
