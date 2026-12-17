package com.orbitssh.mobile.emergency

import com.orbitssh.mobile.security.LocalWorkspaceVault
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal class PersonalPairChallenge(val challenge: String)
internal enum class PersonalPairResult { Paired, Unavailable, NoChallenge, InvalidCode, Rejected, NetworkFailure, StorageFailure }

internal class PersonalEmergencySession internal constructor(
    val capabilityAvailable: Boolean,
    private val exchangeGrant: (String, ByteArray) -> PersonalGrantExchange,
    private val readHosts: (String, CharArray) -> PersonalSyncResult,
    private val wallClock: () -> Long = System::currentTimeMillis,
    private val elapsed: () -> Long = System::nanoTime,
) {
    constructor(enabled: Boolean) : this(enabled, PersonalPairingHttp()::exchange,
        { token, pass -> PersonalEmergencyHttp(URI(PERSONAL_READ_URL)).sync(PersonalSyncWorkspace.PRIMARY, token, pass) })

    private class Pending(val bytes: ByteArray, val start: Long, val revision: Any)
    private class Access(val records: PersonalGrantStorage) {
        val serial = Mutex()
        val jobs = HashSet<Job>()
        var pending: Pending? = null
        var pairRevision: Any = Any()
        var readRevision: Any = Any()
    }
    private val gate = Any()
    private val random = SecureRandom()
    private var access: Access? = null

    fun enterPrimary(session: LocalWorkspaceVault.VaultSession) = install(VaultPersonalGrantStorage(session))
    internal fun install(records: PersonalGrantStorage) = replace(if (capabilityAvailable && records.isOpen) Access(records) else null)
    fun lock() = replace(null)
    private fun replace(next: Access?) {
        val jobs = synchronized(gate) {
            val old = access
            access = next
            old?.pending?.bytes?.fill(0)
            if (old != null) old.pending = null
            old?.jobs?.toList().orEmpty()
        }
        jobs.forEach { it.cancel() }
    }

    fun beginPairing(): PersonalPairChallenge? = synchronized(gate) {
        val a = access?.takeIf(::current) ?: return@synchronized null
        a.pending?.bytes?.fill(0)
        a.pairRevision = Any()
        val raw = ByteArray(32).also(random::nextBytes)
        val b64 = Base64.getUrlEncoder().withoutPadding()
        val verifier = try { b64.encode(raw) } finally { raw.fill(0) }
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier)
        val challenge = try { b64.encodeToString(digest) } finally { digest.fill(0) }
        a.pending = Pending(verifier, elapsed(), a.pairRevision)
        PersonalPairChallenge(challenge)
    }

    suspend fun exchange(pairingCode: String): PersonalPairResult = active(PersonalPairResult.Unavailable) { a ->
        val code = pairingCode.trim()
        if (!canonicalPersonalCode(code, "opep1_")) return@active PersonalPairResult.InvalidCode
        val proof = synchronized(gate) {
            val p = a.pending
            a.pending = null
            if (!current(a) || p == null || elapsed() - p.start >= 300_000_000_000L) {
                p?.bytes?.fill(0); null
            } else p
        } ?: return@active PersonalPairResult.NoChallenge
        val reply = try { runInterruptible(Dispatchers.IO) { exchangeGrant(code, proof.bytes) } }
        finally { proof.bytes.fill(0) }
        when (reply) {
            PersonalGrantExchange.Unavailable -> PersonalPairResult.Unavailable
            PersonalGrantExchange.Rejected -> PersonalPairResult.Rejected
            PersonalGrantExchange.NetworkFailure -> PersonalPairResult.NetworkFailure
            is PersonalGrantExchange.Received -> safely(PersonalPairResult.StorageFailure) {
                runInterruptible(Dispatchers.IO) {
                    synchronized(gate) {
                        if (!current(a) || a.pairRevision !== proof.revision) PersonalPairResult.NoChallenge
                        else if (!valid(reply.grant)) PersonalPairResult.Rejected
                        else {
                            a.records.save(reply.grant)
                            a.readRevision = Any()
                            PersonalPairResult.Paired
                        }
                    }
                }
            }
        }
    }

    suspend fun hasGrant(): Boolean = active(false) { a ->
        safely(false) { runInterruptible(Dispatchers.IO) { a.records.load()?.let(::valid) == true } }
    }

    suspend fun sync(pass: CharArray): PersonalSyncResult = try {
        active<PersonalSyncResult>(PersonalSyncResult.Unavailable) { a ->
            val revision = synchronized(gate) { a.readRevision }
            val grant = safely<PersonalScopedGrant?>(null) { runInterruptible(Dispatchers.IO) { a.records.load() } }
                ?.takeIf(::valid) ?: return@active PersonalSyncResult.AccessDenied
            if (!synchronized(gate) { current(a) && a.readRevision === revision }) return@active PersonalSyncResult.Unavailable
            val result = runInterruptible(Dispatchers.IO) { readHosts(grant.token, pass) }
            if (result == PersonalSyncResult.AccessDenied) {
                safely(false) {
                    runInterruptible(Dispatchers.IO) {
                        synchronized(gate) { if (current(a) && a.readRevision === revision) a.records.save(null) }
                        true
                    }
                }
            }
            if (synchronized(gate) { current(a) && a.readRevision === revision }) result else PersonalSyncResult.Unavailable
        }
    } finally { pass.fill('\u0000') }

    suspend fun forget(): Boolean {
        val target = synchronized(gate) {
            access?.takeIf(::current)?.also {
                it.pending?.bytes?.fill(0); it.pending = null
                it.pairRevision = Any(); it.readRevision = Any()
            }
        } ?: return false
        return active(false) { a ->
            if (a !== target) return@active false
            safely(false) {
                runInterruptible(Dispatchers.IO) {
                    synchronized(gate) {
                        if (!current(a)) false else { a.records.save(null); true }
                    }
                }
            }
        }
    }

    private fun valid(grant: PersonalScopedGrant): Boolean {
        val now = wallClock()
        return canonicalPersonalCode(grant.token, "oper1_") && grant.expiresAtMs > now &&
            grant.expiresAtMs - now <= PERSONAL_TTL_MS + 300_000L
    }
    private fun current(a: Access) = access === a && a.records.isOpen
    private suspend fun <T> active(fallback: T, work: suspend (Access) -> T): T = coroutineScope {
        val job = coroutineContext.job
        val a = synchronized(gate) { access?.takeIf(::current)?.also { it.jobs.add(job) } }
            ?: return@coroutineScope fallback
        try { a.serial.withLock { if (!synchronized(gate) { current(a) }) fallback else work(a) } }
        finally { synchronized(gate) { a.jobs.remove(job) } }
    }
    private suspend fun <T> safely(fallback: T, work: suspend () -> T): T =
        try { work() } catch (e: CancellationException) { throw e } catch (_: Exception) { fallback }
}
