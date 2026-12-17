package com.orbitssh.mobile.emergency

import android.os.SystemClock
import com.orbitssh.mobile.security.LocalWorkspaceVault
import java.security.SecureRandom
import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal sealed interface TeamEmergencyResult {
    class Ready(val hosts: List<TeamEmergencyProjection.HostMetadata>, val validForMs: Long) : TeamEmergencyResult
    data object Unavailable : TeamEmergencyResult
    data object Unpaired : TeamEmergencyResult
    data object Rejected : TeamEmergencyResult
    data object NeedsPublication : TeamEmergencyResult
    data object NetworkFailure : TeamEmergencyResult
}
internal class TeamEmergencySession internal constructor(
    private val issuer: TeamEmergencyCrypto.Issuer?,
    private val refresh: (TeamEmergencyProjection.Binding,(ByteArray)->ByteArray)->TeamExchange,
    private val wall: ()->Long = System::currentTimeMillis,
    private val elapsed: ()->Long = SystemClock::elapsedRealtime,
    private val boot: String = UUID.randomUUID().toString(),
) {
    constructor(issuerSpki: String?) : this(TeamEmergencyCrypto.pin(issuerSpki),TeamEmergencyHttp()::refresh)
    val capabilityAvailable get() = issuer != null
    private val gate = Any()
    private val random = SecureRandom()
    private class Access(val device: TeamEmergencyDevice) {
        val jobs = HashSet<Job>()
        val mutex = Mutex()
        var revision = 0L
    }
    private var access: Access? = null
    fun enterPrimary(session: LocalWorkspaceVault.VaultSession) = install(VaultTeamEmergencyDevice(session))
    internal fun install(device: TeamEmergencyDevice) = replace(if (capabilityAvailable && device.open) Access(device) else null)
    fun lock() = replace(null)
    private fun replace(next: Access?) {
        val jobs = synchronized(gate) { access?.jobs?.toList().orEmpty().also { access=next } }
        jobs.forEach { it.cancel() }
    }
    suspend fun createPairing(): String? = operation<String?>(null) { a ->
        synchronized(gate) {
            if (!current(a)) return@synchronized null
            val pub = a.device.publicKey(create=true) ?: return@synchronized null
            val existing = a.device.load()
            val record = existing ?: TeamEmergencyDevice.Record(ByteArray(32).also(random::nextBytes),null)
            record.use {
                if (existing == null) a.device.save(it)
                """{"v":1,"deviceProofSpki":"${TeamEmergencyCrypto.encode(pub)}","projectionKey":"${TeamEmergencyCrypto.encode(it.projectionKey)}"}"""
            }
        }
    }
    suspend fun saveGrant(json: String): Boolean = operation(false) { a ->
        val public = a.device.publicKey(false) ?: return@operation false
        val grant = TeamEmergencyCrypto.parseGrant(json.trim(),TeamEmergencyCrypto.digest(public))
        if (grant.expiresAtMs <= wall()) return@operation false
        a.device.load()?.use { record ->
            synchronized(gate) {
                if (!current(a)) false else {
                    val b = grant.binding
                    val normalized = """{"teamId":"${b.teamId}","grantId":"${b.grantId}","deviceKeyId":"${b.deviceKeyId}","expiresAtMs":${grant.expiresAtMs}}"""
                    a.device.save(TeamEmergencyDevice.Record(record.projectionKey,normalized))
                    a.revision=0
                    true
                }
            }
        } ?: false
    }
    suspend fun hasGrant(): Boolean = operation(false) { a -> a.device.load()?.use { grant(a,it) != null } ?: false }
    suspend fun sync(): TeamEmergencyResult = operation<TeamEmergencyResult>(TeamEmergencyResult.Unavailable) { a ->
        val pinned = issuer ?: return@operation TeamEmergencyResult.Unavailable
        val record = a.device.load() ?: return@operation TeamEmergencyResult.Unpaired
        record.use {
            val g = grant(a,it) ?: return@use TeamEmergencyResult.Unpaired
            val start = TeamEmergencyProjection.ElapsedClock(boot,elapsed())
            when(val response = refresh(g.binding,a.device::sign)) {
                TeamExchange.Unavailable -> TeamEmergencyResult.Unavailable
                TeamExchange.NetworkFailure -> TeamEmergencyResult.NetworkFailure
                TeamExchange.NeedsPublication -> TeamEmergencyResult.NeedsPublication
                TeamExchange.Rejected -> TeamEmergencyResult.Rejected
                TeamExchange.Revoked -> {
                    synchronized(gate) { if (current(a)) { a.device.forget(); a.revision=0 } }
                    TeamEmergencyResult.Rejected
                }
                is TeamExchange.Envelope -> {
                    val checked = TeamEmergencyCrypto.open(response.bytes,pinned,g,it.projectionKey,response.clientNonce,start,a.revision)
                        ?: return@use TeamEmergencyResult.Rejected
                    synchronized(gate) {
                        if (!current(a)) return@synchronized TeamEmergencyResult.Unavailable
                        val now = TeamEmergencyProjection.ElapsedClock(boot,elapsed())
                        val rows = checked.lease.hostsFor(g.binding,TeamEmergencyProjection.Workspace.PRIMARY,now,revoked=false)
                            ?: return@synchronized TeamEmergencyResult.Rejected
                        a.revision = checked.lease.revision
                        TeamEmergencyResult.Ready(rows,checked.lifetimeMs-(now.elapsedMs-start.elapsedMs))
                    }
                }
            }
        }
    }
    suspend fun forget(): Boolean = operation(false) { a -> synchronized(gate) {
        if (!current(a)) false else { a.device.forget(); a.revision=0; true }
    } }
    private fun grant(a: Access, record: TeamEmergencyDevice.Record): TeamEmergencyCrypto.Grant? {
        val pub = a.device.publicKey(false) ?: return null
        val json = record.grantJson ?: return null
        return TeamEmergencyCrypto.parseGrant(json,TeamEmergencyCrypto.digest(pub)).takeIf { it.expiresAtMs > wall() }
    }
    private fun current(a: Access) = access === a && a.device.open
    private suspend fun <T> operation(fallback: T, work: (Access)->T): T = coroutineScope {
        val job = coroutineContext.job
        val a = synchronized(gate) { access?.takeIf(::current)?.also { it.jobs.add(job) } } ?: return@coroutineScope fallback
        try { a.mutex.withLock { if (!synchronized(gate) { current(a) }) fallback else runInterruptible(Dispatchers.IO) { work(a) } } }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { fallback }
        finally { synchronized(gate) { a.jobs.remove(job) } }
    }
}
