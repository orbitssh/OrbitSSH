package com.orbitssh.mobile.emergency

import org.junit.Assert.*
import org.junit.Test

/** Fixtures contain only synthetic values from Node publishers and the actual Rust integration routes. */
class CrossLanguageEmergencyTest {
    private fun fixture(name: String): ByteArray = requireNotNull(javaClass.getResourceAsStream("/" + name)).use { it.readBytes() }

    @Test fun opensExactPersonalBytesPublishedByNodeAndReturnedByAxum() {
        val passphrase = "e\u0301mergency 🗝️ 备份𠮷".toCharArray()
        try {
            val bytes = fixture("orbit-emergency-axum-personal.sample.json")
            val hosts = PersonalEmergencyHosts.open(bytes, passphrase)
            assertEquals(listOf(PersonalEmergencyHost("example-1", "应急 🗝️", "db.example.test", 22, "运维")), hosts)
        } finally { passphrase.fill('\u0000') }
    }

    @Test fun opensExactRustSignedLeaseForDesktopProjectionAndRejectsReplayOrWrongBinding() {
        val bytes = fixture("orbit-emergency-axum-team.sample.json")
        val issuer = checkNotNull(TeamEmergencyCrypto.pin("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEWRq3ceu8_W2cuQlNEGUordGmnUTCwfYn8InsWLnGGt-fTmq_DQRcDGk6PGitfJfKcr5k3vSib-zSY92YqSeA8A"))
        val key = TeamEmergencyCrypto.decode("HBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBw",32..32)
        val binding = TeamEmergencyProjection.Binding("t-6620cd6b89574fb3b2b2ca43f1569112","dth2Bo3djNJcxh1_B0nfrVbuf-iK31_Juy4E4fr1Y38","zpfsINQ2YaGbIVyy43ammNC0qiqltMeFTpFr0FCC_O4")
        val grant = TeamEmergencyCrypto.Grant(binding,1797518415462L)
        val elapsed = TeamEmergencyProjection.ElapsedClock("synthetic-test-boot",1000)
        try {
            val nonce = "lux4W2v9RKM0r3jDeaF3YQRCrAbFNr8z-amIeg1M5N8"
            val result = checkNotNull(TeamEmergencyCrypto.open(bytes,issuer,grant,key,nonce,elapsed,0))
            val row = result.lease.hostsFor(binding,TeamEmergencyProjection.Workspace.PRIMARY,
                elapsed.copy(elapsedMs=1001),revoked=false)?.single()
            assertEquals("演练主机",row?.label)
            assertEquals("rescue-orbit.example.invalid",row?.address)
            assertEquals(2222,row?.port)
            assertNull(result.lease.hostsFor(binding,TeamEmergencyProjection.Workspace.ALTERNATE,elapsed,revoked=false))
            assertNull(result.lease.hostsFor(binding,TeamEmergencyProjection.Workspace.PRIMARY,elapsed,revoked=true))
            assertNull(TeamEmergencyCrypto.open(bytes,issuer,grant,key,nonce,elapsed,result.lease.revision))
            assertNull(TeamEmergencyCrypto.open(bytes,issuer,grant,key,"A".repeat(43),elapsed,0))
        } finally { key.fill(0) }
    }
}
