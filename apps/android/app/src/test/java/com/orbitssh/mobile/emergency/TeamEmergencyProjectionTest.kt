package com.orbitssh.mobile.emergency

import com.orbitssh.mobile.emergency.TeamEmergencyProjection.Binding
import com.orbitssh.mobile.emergency.TeamEmergencyProjection.ElapsedClock
import com.orbitssh.mobile.emergency.TeamEmergencyProjection.Lease
import com.orbitssh.mobile.emergency.TeamEmergencyProjection.SignedPayload
import com.orbitssh.mobile.emergency.TeamEmergencyProjection.Verifier
import com.orbitssh.mobile.emergency.TeamEmergencyProjection.Workspace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import java.security.SignatureException

class TeamEmergencyProjectionTest {
    private val binding = Binding("t-" + "b".repeat(32), "grant-".padEnd(20, 'g'), "device-".padEnd(20, 'd'))
    private val received = ElapsedClock("boot1", 150)
    private val initialTime = 1_000_000L
    private val ttl = 14_400_000L
    private val host = mapOf(
        "id" to "prod-1", "label" to "生产服务器", "address" to "2001:db8::1",
        "port" to 22, "sshFingerprintSha256" to "SHA256:" + "A".repeat(43),
    )
    private val manifest = mapOf(
        "schema" to 1, "teamId" to binding.teamId, "deviceKeyId" to binding.deviceKeyId,
        "grantId" to binding.grantId, "scope" to TeamEmergencyProjection.READ_SCOPE,
        "revision" to 3, "issuedAtMs" to initialTime, "offlineUntilMs" to initialTime + ttl,
        "hosts" to listOf(host),
    )

    private fun accept(
        fields: Map<String, *> = manifest,
        workspace: Workspace = Workspace.PRIMARY,
        revoked: Boolean = false,
        highWaterMark: Long = 0,
        now: Long = initialTime,
        verifier: Verifier? = Verifier { SignedPayload(fields, now) },
    ) = Lease.acceptRefresh(byteArrayOf(1), verifier, binding, workspace, received, highWaterMark, revoked)

    @Test fun noSourceInstalledByDefaultOrAcceptedAfterSignatureFailure() {
        assertNull(accept(verifier = null))
        assertNull(accept(verifier = Verifier { null }))
        assertNull(accept(verifier = Verifier { throw SignatureException("bad signature") }))
    }

    @Test fun oversizedEmptyOrOverscopedInputsFailClosed() {
        val noCall = Verifier { error("not allowed") }
        for (unbounded in listOf(ByteArray(0), ByteArray(256 * 1024 + 1))) {
            assertNull(Lease.acceptRefresh(unbounded, noCall, binding, Workspace.PRIMARY, received, 0, false))
        }
        val rows = (1..101).map { host + ("id" to "host-$it") }
        assertNull(accept(manifest + ("hosts" to rows)))
        assertNull(Lease.acceptRefresh(
            byteArrayOf(1), noCall, binding, Workspace.PRIMARY, received.copy(bootId = ""), 0, false,
        ))
    }

    @Test fun lockAndAlternateNeitherInvokeVerifierNorRevealEntries() {
        val noCall = Verifier { error("not allowed") }
        assertNull(accept(workspace = Workspace.LOCKED, verifier = noCall))
        assertNull(accept(workspace = Workspace.ALTERNATE, verifier = noCall))
        val lease = checkNotNull(accept())
        for (workspace in listOf(Workspace.LOCKED, Workspace.ALTERNATE)) {
            assertNull(lease.hostsFor(binding, workspace, received, false))
        }
    }

    @Test fun validMetadataIsDisplayOnlyAndBoundToActiveGrant() {
        val lease = checkNotNull(accept())
        assertEquals(3L, lease.revision)
        val row = checkNotNull(lease.hostsFor(binding, Workspace.PRIMARY, received, false)).single()
        assertEquals("2001:db8::1", row.address)
        assertEquals("生产服务器", row.label)
        assertEquals(22, row.port)
        assertNull(lease.hostsFor(binding.copy(grantId = "anothergrant-001"), Workspace.PRIMARY, received, false))
        assertNull(lease.hostsFor(null, Workspace.PRIMARY, received, false))
    }

    @Test fun serverRevocationBlocksBothIntakeAndCachedView() {
        assertNull(accept(revoked = true, verifier = Verifier { error("not allowed") }))
        assertNull(checkNotNull(accept()).hostsFor(binding, Workspace.PRIMARY, received, true))
    }

    @Test fun replayedRevisionOrWrongTeamGrantDeviceScopeAndFormatFailClosed() {
        assertNull(accept(highWaterMark = 3))
        assertNull(accept(highWaterMark = 4))
        assertNotNull(accept(highWaterMark = 2))
        val wrong = mapOf(
            "teamId" to ("t-" + "0".repeat(32)), "deviceKeyId" to "other-device-key-id",
            "grantId" to "other-grant-number", "scope" to "team.admin",
            "schema" to 2, "revision" to 3.0,
        )
        wrong.forEach { (key, value) -> assertNull(key, accept(manifest + (key to value))) }
    }

    @Test fun expiryUsesAuthenticatedRemainingLeaseAndSameBootOnly() {
        val reduction = 10_000L
        val lease = checkNotNull(accept(now = initialTime + reduction))
        val boundary = received.elapsedMs + ttl - reduction
        assertNotNull(lease.hostsFor(binding, Workspace.PRIMARY, received.copy(elapsedMs = boundary - 1), false))
        assertNull(lease.hostsFor(binding, Workspace.PRIMARY, received.copy(elapsedMs = boundary), false))
        assertNull(lease.hostsFor(binding, Workspace.PRIMARY, received.copy(elapsedMs = 149), false))
        assertNull(lease.hostsFor(binding, Workspace.PRIMARY, received.copy(bootId = "boot2"), false))
        assertNull(accept(now = initialTime - 1))
        assertNull(accept(now = initialTime + ttl))
        assertNull(accept(manifest + ("offlineUntilMs" to (initialTime + ttl + 1))))
        assertNull(accept(manifest + ("issuedAtMs" to Long.MIN_VALUE)))
    }

    @Test fun legacyFieldsCredentialsOrExtrasAreRejectedNotProjected() {
        for (key in listOf("ciphertext", "credsProtected", "keys", "bearerToken")) {
            assertNull(key, accept(manifest + (key to "not-used")))
        }
        for (key in listOf("username", "password", "privateKey", "notes", "onConnect")) {
            assertNull(key, accept(manifest + ("hosts" to listOf(host + (key to "not-used")))))
        }
    }

    @Test fun hostIdsPinsAddressesAndPortsMustMatchTheNarrowDisplayContract() {
        val wrong = mapOf(
            "id" to "not/a/path", "label" to "label\u202e", "address" to "https://example.com",
            "port" to 65536, "sshFingerprintSha256" to ("SHA256:" + "A".repeat(42) + "B"),
        )
        wrong.forEach { (key, value) ->
            assertNull(key, accept(manifest + ("hosts" to listOf(host + (key to value)))))
        }
        assertNull(accept(manifest + ("hosts" to listOf(host - "sshFingerprintSha256"))))
        assertNull(accept(manifest + ("hosts" to listOf(host, host))))
        val empty = checkNotNull(accept(manifest + ("hosts" to emptyList<Any>())))
        assertEquals(emptyList<Any>(), empty.hostsFor(binding, Workspace.PRIMARY, received, false))
    }
}
