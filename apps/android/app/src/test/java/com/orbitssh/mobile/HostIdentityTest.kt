package com.orbitssh.mobile

import com.orbitssh.mobile.ssh.HostIdentity
import com.orbitssh.mobile.ssh.SshEndpoint
import com.orbitssh.mobile.ssh.HostIdentityPolicy
import com.orbitssh.mobile.ssh.KnownHostPins
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class HostIdentityTest {
    @Test fun pinUsesOpenSshFingerprintFormatAndIncludesPort() {
        assertEquals("SHA256:ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0",
            HostIdentity.fromEncoded("ssh-ed25519", "abc".encodeToByteArray()).fingerprint)
        assertEquals("[2001:db8::1]:2222", SshEndpoint("[2001:DB8::1]", 2222, "test").trustKey)
        assertThrows(IllegalArgumentException::class.java) { SshEndpoint("[]", 22, "test") }
        assertThrows(IllegalArgumentException::class.java) { SshEndpoint("ssh://bad", 22, "test") }
    }

    @Test fun concurrentFirstUseCannotReplaceAnExistingPin() = runTest {
        val pins = mutableMapOf<String, String>()
        val policy = HostIdentityPolicy(object : KnownHostPins {
            override suspend fun read(trustKey: String) = pins[trustKey]
            override suspend fun insertIfAbsent(trustKey: String, fingerprint: String) =
                pins.getOrPut(trustKey) { fingerprint }
        }) { _, _ -> true }
        val endpoint = SshEndpoint("host.invalid", 22, "test")
        assertTrue(policy.commit(endpoint, HostIdentity("key", "first")))
        assertFalse(policy.commit(endpoint, HostIdentity("key", "changed")))
        assertEquals("first", policy.known(endpoint))
    }
}
