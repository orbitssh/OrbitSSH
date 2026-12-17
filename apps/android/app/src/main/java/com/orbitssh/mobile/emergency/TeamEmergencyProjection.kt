package com.orbitssh.mobile.emergency

import java.util.Base64

/**
 * Proposed, unwired team emergency contract. This package has no bearer token,
 * vault, SSH, SFTP, local persistence, or invitation APIs. Never adapt a legacy
 * /teams/{id}/vault response to this contract.
 */
internal object TeamEmergencyProjection {
    const val READ_SCOPE = "team.emergency.metadata.read"
    private const val MAX_LEASE_MS = 4 * 60 * 60 * 1000L
    private const val MAX_ENVELOPE_BYTES = 256 * 1024
    private const val MAX_HOSTS = 100
    private val teamId = Regex("t-[0-9a-f]{32}")
    private val opaqueId = Regex("[A-Za-z0-9_-]{16,128}")
    private val hostId = Regex("[A-Za-z0-9_-]{1,128}")
    private val address = Regex("[A-Za-z0-9.:-]{1,255}")
    private val manifestFields = setOf(
        "schema", "scope", "teamId", "grantId", "deviceKeyId", "revision",
        "issuedAtMs", "offlineUntilMs", "hosts",
    )
    private val hostFields = setOf("id", "label", "address", "port", "sshFingerprintSha256")

    data class Binding(val teamId: String, val grantId: String, val deviceKeyId: String)
    enum class Workspace { LOCKED, PRIMARY, ALTERNATE }

    /** The elapsed time/boot ID must come from the platform, never the manifest. */
    data class ElapsedClock(val bootId: String, val elapsedMs: Long)

    /**
     * A future transport must bind a nonce to the response and verify its issuer,
     * signature and fresh server time. No verifier or transport is shipped here.
     * The parser must impose size/depth limits and reject duplicate JSON keys.
     */
    fun interface Verifier {
        fun verify(signedEnvelope: ByteArray): SignedPayload?
    }

    class SignedPayload(
        val manifest: Map<String, *>,
        val authenticatedServerNowMs: Long,
    )

    /** Display only: deliberately not a personal host or connectable type. */
    class HostMetadata internal constructor(
        val id: String,
        val label: String,
        val address: String,
        val port: Int,
        val sshFingerprintSha256: String,
    )

    class Lease private constructor(
        val binding: Binding,
        val revision: Long,
        private val hosts: List<HostMetadata>,
        private val requestStarted: ElapsedClock,
        private val validForMs: Long,
    ) {
        fun hostsFor(
            activeBinding: Binding?,
            workspace: Workspace,
            clock: ElapsedClock,
            revoked: Boolean,
        ): List<HostMetadata>? {
            if (revoked || workspace != Workspace.PRIMARY || binding != activeBinding ||
                clock.bootId != requestStarted.bootId || clock.elapsedMs < requestStarted.elapsedMs ||
                clock.elapsedMs - requestStarted.elapsedMs >= validForMs
            ) return null
            return hosts.toList()
        }

        companion object {
            /**
             * Online intake only. [requestStarted] is sampled before transmitting
             * the nonce; delivery/verification latency must not lengthen a lease.
             * [previousRevision] is the protected high-water mark for this binding.
             */
            fun acceptRefresh(
                envelope: ByteArray,
                verifier: Verifier?,
                binding: Binding,
                workspace: Workspace,
                requestStarted: ElapsedClock,
                previousRevision: Long,
                revoked: Boolean,
            ): Lease? {
                if (workspace != Workspace.PRIMARY || revoked || verifier == null ||
                    envelope.isEmpty() || envelope.size > MAX_ENVELOPE_BYTES ||
                    requestStarted.bootId.isBlank() || requestStarted.elapsedMs < 0 || previousRevision < 0 ||
                    !teamId.matches(binding.teamId) || !opaqueId.matches(binding.grantId) ||
                    !opaqueId.matches(binding.deviceKeyId)
                ) return null

                val verified = try {
                    verifier.verify(envelope)
                } catch (_: IllegalArgumentException) {
                    null
                } catch (_: java.security.GeneralSecurityException) {
                    null
                } ?: return null
                val payload = verified.manifest
                if (payload.keys != manifestFields || integral(payload["schema"]) != 1L ||
                    payload["scope"] != READ_SCOPE || payload["teamId"] != binding.teamId ||
                    payload["grantId"] != binding.grantId || payload["deviceKeyId"] != binding.deviceKeyId
                ) return null

                val revision = integral(payload["revision"]) ?: return null
                val issued = integral(payload["issuedAtMs"]) ?: return null
                val until = integral(payload["offlineUntilMs"]) ?: return null
                val now = verified.authenticatedServerNowMs
                if (revision <= previousRevision || issued <= 0 || now < issued ||
                    now >= until || until - issued > MAX_LEASE_MS
                ) return null

                val rows = payload["hosts"] as? List<*> ?: return null
                if (rows.size > MAX_HOSTS) return null
                val ids = HashSet<String>()
                val hosts = rows.map { row ->
                    val columns = row as? Map<*, *> ?: return null
                    if (columns.keys != hostFields) return null
                    val id = columns["id"] as? String ?: return null
                    val label = columns["label"] as? String ?: return null
                    val addr = columns["address"] as? String ?: return null
                    val port = integral(columns["port"]) ?: return null
                    val pin = columns["sshFingerprintSha256"] as? String ?: return null
                    if (!hostId.matches(id) || !ids.add(id) ||
                        label.isBlank() || label.length > 120 ||
                        label.any { it.isISOControl() || Character.getType(it) == Character.FORMAT.toInt() } ||
                        !address.matches(addr) || port !in 1L..65535L || !validPin(pin)
                    ) return null
                    HostMetadata(id, label, addr, port.toInt(), pin)
                }
                return Lease(binding, revision, hosts, requestStarted, until - now)
            }
        }
    }

    private fun integral(value: Any?): Long? = when (value) {
        is Int -> value.toLong()
        is Long -> value
        else -> null
    }

    private fun validPin(value: String): Boolean {
        if (!value.startsWith("SHA256:") || value.length != 50) return false
        val encoded = value.substring(7)
        return try {
            val bytes = Base64.getDecoder().decode(encoded)
            bytes.size == 32 && Base64.getEncoder().withoutPadding().encodeToString(bytes) == encoded
        } catch (_: IllegalArgumentException) {
            false
        }
    }
}
