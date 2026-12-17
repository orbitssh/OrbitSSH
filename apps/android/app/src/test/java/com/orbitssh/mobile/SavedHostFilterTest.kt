package com.orbitssh.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SavedHostFilterTest {
    private val old = OrbitHostUi("old", "开发", "node.example.test", username = "ops", favorite = true, lastConnectedAt = 10)
    private val recent = OrbitHostUi("new", "备份", "backup.example.test", username = "dev", lastConnectedAt = 20)
    private val fresh = OrbitHostUi("fresh", "未连接", "fresh.example.test")

    @Test fun filtersSavedHostsWithoutDuplicatingOrChangingOriginalOrder() {
        val rows = listOf(old, recent, fresh)
        assertEquals(rows, filteredSavedHosts(rows, "", SavedHostFilter.ALL))
        assertEquals(listOf(old), filteredSavedHosts(rows, "", SavedHostFilter.FAVORITES))
        assertEquals(listOf(recent, old), filteredSavedHosts(rows, "", SavedHostFilter.RECENT))
        assertEquals(listOf(old), filteredSavedHosts(rows, " OPS ", SavedHostFilter.RECENT))
        assertEquals(emptyList<OrbitHostUi>(), filteredSavedHosts(rows, "fresh", SavedHostFilter.RECENT))
    }

    @Test fun onlyIdenticalNetworkAccountKeepsRecentStatusOnEdit() {
        assertTrue(old.sameEndpoint(old.copy(name = "新名称", hostname = old.hostname.uppercase())))
        assertFalse(old.sameEndpoint(old.copy(port = 2222)))
        assertFalse(old.sameEndpoint(old.copy(username = "OPS")))
        assertFalse(old.sameEndpoint(old.copy(hostname = "other.example.test")))
        assertFalse(fresh.favorite)
        assertEquals(null, fresh.lastConnectedAt)
    }
}
