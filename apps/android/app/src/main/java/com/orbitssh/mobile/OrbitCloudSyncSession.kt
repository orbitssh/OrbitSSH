package com.orbitssh.mobile

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** A session-scoped display controller. It does not enroll a device or persist any cloud data. */
internal class OrbitCloudSyncSession(private val scope: CoroutineScope) {
    /** Supply only from the active, unlocked primary workspace after validating service capability. */
    class Readers(
        val readPersonal: suspend () -> OrbitCloudFeed,
        val readTeam: suspend () -> OrbitCloudFeed,
    )

    private val gate = Any()
    private val mutableState = MutableStateFlow(OrbitCloudUiState(OrbitCloudAvailability.Unsupported))
    val state = mutableState.asStateFlow()
    private var readers: Readers? = null
    private var epoch: Any = Any()
    private var operation: Job? = null

    /** Every call starts a new authority epoch, including account switch, lock and revocation. */
    fun replaceAccess(availability: OrbitCloudAvailability, verifiedReaders: Readers? = null) {
        synchronized(gate) {
            epoch = Any()
            readers = verifiedReaders?.takeIf { availability == OrbitCloudAvailability.Available }
            mutableState.value = OrbitCloudUiState(
                if (availability == OrbitCloudAvailability.Available && readers == null)
                    OrbitCloudAvailability.Unsupported else availability,
            )
            operation?.cancel()
            operation = null
        }
    }

    fun clear() = replaceAccess(OrbitCloudAvailability.Unsupported)

    fun refresh() {
        val pending = synchronized(gate) {
            val source = readers ?: return
            if (operation != null) return
            val requestEpoch = epoch
            mutableState.value = OrbitCloudUiState(OrbitCloudAvailability.Available, isSyncing = true)
            scope.launch(start = CoroutineStart.LAZY) {
                try {
                    val (personal, team) = coroutineScope {
                        val p = async { safeRead(source.readPersonal) }
                        val t = async { safeRead(source.readTeam) }
                        p.await() to t.await()
                    }
                    synchronized(gate) {
                        if (epoch === requestEpoch) {
                            mutableState.value = OrbitCloudUiState(OrbitCloudAvailability.Available, personal, team)
                        }
                    }
                } finally {
                    synchronized(gate) {
                        if (epoch === requestEpoch) {
                            operation = null
                            if (mutableState.value.isSyncing) {
                                mutableState.value = OrbitCloudUiState(OrbitCloudAvailability.Available)
                            }
                        }
                    }
                }
            }.also { operation = it }
        }
        if (!pending.start()) {
            synchronized(gate) {
                if (operation === pending) {
                    operation = null
                    mutableState.value = OrbitCloudUiState(OrbitCloudAvailability.Available)
                }
            }
        }
    }

    private suspend fun safeRead(read: suspend () -> OrbitCloudFeed): OrbitCloudFeed =
        try { read() }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { OrbitCloudFeed.Failed }
}
