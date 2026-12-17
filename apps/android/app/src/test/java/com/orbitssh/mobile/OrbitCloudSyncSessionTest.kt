package com.orbitssh.mobile

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class OrbitCloudSyncSessionTest {
    private val host = OrbitCloudHostUi("host", "Test", "server.example.test")

    @Test fun unconfiguredServiceDoesNotRefresh() = runTest {
        val session = OrbitCloudSyncSession(this)
        session.replaceAccess(OrbitCloudAvailability.Available)
        session.refresh()
        runCurrent()
        assertEquals(OrbitCloudAvailability.Unsupported, session.state.value.availability)
        assertFalse(session.state.value.isSyncing)
    }

    @Test fun oneReadPerFeedAndFailureDoesNotHideOtherResult() = runTest {
        val session = OrbitCloudSyncSession(this)
        var calls = 0
        session.replaceAccess(OrbitCloudAvailability.Available, OrbitCloudSyncSession.Readers(
            readPersonal = { calls++; OrbitCloudFeed.Ready(listOf(host)) },
            readTeam = { error("Synthetic failure; do not display this text") },
        ))
        session.refresh()
        session.refresh()
        assertTrue(session.state.value.isSyncing)
        runCurrent()
        assertEquals(1, calls)
        assertEquals(OrbitCloudFeed.Ready(listOf(host)), session.state.value.personal)
        assertEquals(OrbitCloudFeed.Failed, session.state.value.team)
    }

    @Test fun lockOrAccountSwitchClearsTheOldRowsAndInFlightResults() = runTest {
        val session = OrbitCloudSyncSession(this)
        val old = CompletableDeferred<OrbitCloudFeed>()
        session.replaceAccess(OrbitCloudAvailability.Available, OrbitCloudSyncSession.Readers(
            readPersonal = { old.await() }, readTeam = { OrbitCloudFeed.Ready(listOf(host)) },
        ))
        session.refresh()
        runCurrent()
        assertTrue(session.state.value.isSyncing)
        session.clear()
        old.complete(OrbitCloudFeed.Ready(listOf(host)))
        runCurrent()
        assertEquals(OrbitCloudUiState(OrbitCloudAvailability.Unsupported), session.state.value)
        session.replaceAccess(OrbitCloudAvailability.Available, OrbitCloudSyncSession.Readers(
            readPersonal = { OrbitCloudFeed.Ready(emptyList()) },
            readTeam = { OrbitCloudFeed.Ready(emptyList()) },
        ))
        session.refresh()
        runCurrent()
        assertEquals(OrbitCloudFeed.Ready(emptyList()), session.state.value.personal)
        assertEquals(OrbitCloudFeed.Ready(emptyList()), session.state.value.team)
    }
}
