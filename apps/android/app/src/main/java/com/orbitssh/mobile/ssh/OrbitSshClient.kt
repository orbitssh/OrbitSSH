package com.orbitssh.mobile.ssh

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.connectbot.sshlib.AuthResult
import org.connectbot.sshlib.ConnectResult
import org.connectbot.sshlib.HostKeyVerifier
import org.connectbot.sshlib.PublicKey
import org.connectbot.sshlib.SftpResult
import org.connectbot.sshlib.SshClient
import org.connectbot.sshlib.SshClientConfig
import org.connectbot.sshlib.SshSession
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean

sealed interface SshAuthentication {
    class Password(internal val value: String) : SshAuthentication
    class PrivateKey(internal val data: ByteArray, internal val passphrase: String? = null) : SshAuthentication
}
enum class SshProblem {
    CONNECTION, HOST_KEY_DECLINED, HOST_KEY_CHANGED, HOST_TRUST_UNAVAILABLE,
    AUTHENTICATION, TERMINAL, SFTP, CLOSED,
}
class SshFailure(val problem: SshProblem) : IOException(problem.name)

class OrbitSshClient {
    suspend fun connect(endpoint: SshEndpoint, authentication: SshAuthentication, hostIdentityPolicy: HostIdentityPolicy): OrbitSshConnection {
        var unpinned: HostIdentity? = null
        var trustFailure: SshProblem? = null
        val client = SshClient(SshClientConfig {
            host = endpoint.dialHost
            port = endpoint.port
            clientVersion = "SSH-2.0-OrbitSSH_Android"
            handshakeTimeoutMs = 120_000L
            autoDisconnectOnLastChannelClose = false
            hostKeyVerifier = object : HostKeyVerifier {
                override suspend fun verify(key: PublicKey): Boolean {
                    val identity = HostIdentity.fromEncoded(key.type, key.encoded)
                    return try {
                        val known = hostIdentityPolicy.known(endpoint)
                        when {
                            known == identity.fingerprint -> true
                            known != null -> { trustFailure = SshProblem.HOST_KEY_CHANGED; false }
                            hostIdentityPolicy.confirm(endpoint, identity) -> { unpinned = identity; true }
                            else -> { trustFailure = SshProblem.HOST_KEY_DECLINED; false }
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        trustFailure = SshProblem.HOST_TRUST_UNAVAILABLE
                        false
                    }
                }
            }
        })
        var connected = false
        try {
            val connection = withContext(Dispatchers.IO) {
                withTimeout(130_000L) {
                    val result = client.connect()
                    if (result !is ConnectResult.Success) throw SshFailure(trustFailure ?: SshProblem.CONNECTION)
                    unpinned?.let { identity ->
                        val pinned = try { hostIdentityPolicy.commit(endpoint, identity) }
                        catch (e: CancellationException) { throw e }
                        catch (_: Exception) { throw SshFailure(SshProblem.HOST_TRUST_UNAVAILABLE) }
                        if (!pinned) throw SshFailure(SshProblem.HOST_KEY_CHANGED)
                    }
                    val auth = when (authentication) {
                        is SshAuthentication.Password -> client.authenticatePassword(endpoint.username, authentication.value)
                        is SshAuthentication.PrivateKey -> {
                            val copy = authentication.data.copyOf()
                            try { client.authenticatePublicKey(endpoint.username, copy, authentication.passphrase) }
                            finally { copy.fill(0) }
                        }
                    }
                    currentCoroutineContext().ensureActive()
                    if (auth !is AuthResult.Success) throw SshFailure(SshProblem.AUTHENTICATION)
                    OrbitSshConnection(client)
                }
            }
            connected = true
            return connection
        } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
            currentCoroutineContext().ensureActive()
            throw SshFailure(SshProblem.CONNECTION)
        } catch (e: CancellationException) { throw e }
        catch (e: SshFailure) { throw e }
        catch (_: Exception) { throw SshFailure(SshProblem.CONNECTION) }
        finally {
            if (!connected) withContext(NonCancellable + Dispatchers.IO) { runCatching { client.disconnect() } }
        }
    }
}
class OrbitSshConnection internal constructor(private val client: SshClient) {
    private val closed = AtomicBoolean(false)
    suspend fun openTerminal(columns: Int, rows: Int): OrbitTerminal = translated(SshProblem.TERMINAL) {
        if (closed.get()) throw SshFailure(SshProblem.CLOSED)
        val channel = client.openSession() ?: throw SshFailure(SshProblem.TERMINAL)
        try {
            if (!channel.requestPty(terminalType = "xterm-256color", widthChars = columns.coerceIn(1, 1000), heightRows = rows.coerceIn(1, 1000)) ||
                !channel.requestShell()) throw SshFailure(SshProblem.TERMINAL)
            currentCoroutineContext().ensureActive()
            OrbitTerminal(channel)
        } catch (e: Exception) { runCatching { channel.close() }; throw e }
    }
    fun openSftp(): OrbitSftp = OrbitSftp {
        if (closed.get()) throw SshFailure(SshProblem.CLOSED)
        when (val result = client.openSftp()) {
            is SftpResult.Success -> result.value
            else -> throw SshFailure(SshProblem.SFTP)
        }
    }
    suspend fun disconnect() {
        if (closed.compareAndSet(false, true)) withContext(NonCancellable + Dispatchers.IO) { runCatching { client.disconnect() } }
    }
}
class OrbitTerminal internal constructor(private val channel: SshSession) {
    val output: Flow<ByteArray> = merge(channel.stdout.receiveAsFlow(), channel.stderr.receiveAsFlow())
    suspend fun write(bytes: ByteArray) = translated(SshProblem.TERMINAL) { channel.write(bytes) }
    suspend fun resize(cols: Int, rows: Int) = translated(SshProblem.TERMINAL) {
        if (!channel.resizeTerminal(cols.coerceIn(1, 1000), rows.coerceIn(1, 1000), 0, 0)) throw SshFailure(SshProblem.TERMINAL)
    }
    fun close() { runCatching { channel.close() } }
}
internal suspend inline fun <T> translated(problem: SshProblem, crossinline block: suspend () -> T): T = try {
    block().also { currentCoroutineContext().ensureActive() }
} catch (e: CancellationException) { throw e }
catch (e: SshFailure) { throw e }
catch (_: Exception) { currentCoroutineContext().ensureActive(); throw SshFailure(problem) }
