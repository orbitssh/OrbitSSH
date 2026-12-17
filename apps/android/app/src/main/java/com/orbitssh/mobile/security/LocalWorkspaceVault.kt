package com.orbitssh.mobile.security

import android.content.Context
import android.util.AtomicFile
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.security.SecureRandom
import java.util.concurrent.CancellationException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

enum class WorkspaceKind { PRIMARY, ALTERNATE }

/** One instance per activity process; password and record I/O must run off the UI thread. */
class LocalWorkspaceVault internal constructor(private val root: File, private val rounds: Int = 600_000) {
    constructor(context: Context) : this(File(context.applicationContext.noBackupFilesDir, "workspace-v1"))
    private data class OpenWorkspace(val session: VaultSession, val key: ByteArray)
    private val mutex = Any()
    private val random = SecureRandom()
    private val metadata = File(root, "vault.bin")
    private var epoch = 0L
    private var active: OpenWorkspace? = null

    fun isConfigured() = synchronized(mutex) { present(metadata) }

    fun setup(primary: CharArray, alternate: CharArray?): VaultSession {
        require(primary.size in 8..128 && (alternate == null || alternate.size in 8..128))
        require(alternate == null || !primary.contentEquals(alternate))
        val request = synchronized(mutex) {
            check(!present(metadata) && active == null)
            ++epoch
        }
        val main = randomBytes(KEY)
        val decoy = randomBytes(KEY)
        try {
            val data = MAGIC + wrap(primary, main, 0) + (alternate?.let { wrap(it, decoy, 1) } ?: randomBytes(SLOT))
            return synchronized(mutex) {
                if (epoch != request) throw CancellationException()
                check(!present(metadata) && active == null)
                persist(metadata, data)
                activate(WorkspaceKind.PRIMARY, main)
            }
        } finally { main.fill(0); decoy.fill(0) }
    }

    fun unlock(password: CharArray): VaultSession? {
        if (password.size !in 8..128) return null
        val (request, data) = synchronized(mutex) {
            check(active == null)
            Pair(++epoch, readBounded(metadata, MAGIC.size + 2 * SLOT))
        }
        if (data.size != MAGIC.size + 2 * SLOT || !data.copyOf(MAGIC.size).contentEquals(MAGIC))
            throw IOException("Invalid workspace storage")
        var first: ByteArray? = null
        var second: ByteArray? = null
        try {
            first = unwrap(password, data, 0)
            second = unwrap(password, data, 1)
            return synchronized(mutex) {
                if (epoch != request || active != null) return@synchronized null
                when {
                    first != null && second == null -> activate(WorkspaceKind.PRIMARY, checkNotNull(first))
                    first == null && second != null -> activate(WorkspaceKind.ALTERNATE, checkNotNull(second))
                    else -> null
                }
            }
        } finally { first?.fill(0); second?.fill(0) }
    }
    fun lock() = synchronized(mutex) {
        ++epoch
        active?.key?.fill(0)
        active = null
    }
    class VaultSession internal constructor(private val owner: LocalWorkspaceVault, private val kind: WorkspaceKind) : AutoCloseable {
        internal val slot get() = kind.ordinal
        val isOpen get() = synchronized(owner.mutex) { owner.active?.session === this }
        fun read(record: String) = owner.read(this, record)
        fun write(record: String, value: ByteArray) = owner.write(this, record, value)
        override fun close() { synchronized(owner.mutex) { if (owner.active?.session === this) owner.lock() } }
    }
    private fun activate(kind: WorkspaceKind, key: ByteArray) =
        VaultSession(this, kind).also { active = OpenWorkspace(it, key.copyOf()) }
    private fun recordPath(session: VaultSession, record: String): File {
        check(active?.session === session)
        require(record.matches(Regex("[a-z0-9][a-z0-9_-]{0,47}")))
        return File(File(root, "slot${session.slot}"), "$record.bin")
    }
    private fun read(session: VaultSession, record: String): ByteArray? = synchronized(mutex) {
        val path = recordPath(session, record)
        if (!present(path)) null
        else open(checkNotNull(active).key, readBounded(path, MAX_RECORD + IV + TAG), "record:${session.slot}:$record")
    }
    private fun write(session: VaultSession, record: String, data: ByteArray) = synchronized(mutex) {
        require(data.size <= MAX_RECORD)
        val path = recordPath(session, record)
        persist(path, seal(checkNotNull(active).key, data, "record:${session.slot}:$record"))
    }
    private fun wrap(password: CharArray, key: ByteArray, slot: Int): ByteArray {
        val salt = randomBytes(SALT)
        val kek = derive(password, salt)
        return try { salt + seal(kek, key, "envelope:$slot") } finally { kek.fill(0) }
    }
    private fun unwrap(password: CharArray, data: ByteArray, slot: Int): ByteArray? {
        val i = MAGIC.size + slot * SLOT
        val kek = derive(password, data.copyOfRange(i, i + SALT))
        return try { open(kek, data.copyOfRange(i + SALT, i + SLOT), "envelope:$slot") }
        catch (_: AEADBadTagException) { null } finally { kek.fill(0) }
    }
    private fun derive(password: CharArray, salt: ByteArray): ByteArray {
        val spec = PBEKeySpec(password, salt, rounds, KEY * 8)
        return try { SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded }
        finally { spec.clearPassword() }
    }
    private fun seal(key: ByteArray, plaintext: ByteArray, scope: String): ByteArray {
        val nonce = randomBytes(IV)
        return nonce + cipher(Cipher.ENCRYPT_MODE, key, nonce, scope).doFinal(plaintext)
    }
    private fun open(key: ByteArray, encoded: ByteArray, scope: String): ByteArray {
        require(encoded.size >= IV + TAG)
        return cipher(Cipher.DECRYPT_MODE, key, encoded.copyOf(IV), scope).doFinal(encoded, IV, encoded.size - IV)
    }
    private fun cipher(mode: Int, key: ByteArray, nonce: ByteArray, scope: String) =
        Cipher.getInstance("AES/GCM/NoPadding").also {
            it.init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG * 8, nonce))
            it.updateAAD("orbitssh-mobile:v1:$scope".encodeToByteArray())
        }
    private fun randomBytes(size: Int) = ByteArray(size).also(random::nextBytes)
    private fun present(file: File) =
        file.exists() || File(file.path + ".bak").exists() || File(file.path + ".new").exists()
    private fun readBounded(file: File, max: Int): ByteArray = AtomicFile(file).openRead().use { input ->
        val result = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            if (result.size() + n > max) throw IOException("Workspace record too large")
            result.write(buffer, 0, n)
        }
        result.toByteArray()
    }
    private fun persist(file: File, bytes: ByteArray) {
        val parent = checkNotNull(file.parentFile)
        if (!parent.isDirectory && !parent.mkdirs()) throw IOException("Workspace storage unavailable")
        val atomic = AtomicFile(file)
        val out = atomic.startWrite()
        try { out.write(bytes); atomic.finishWrite(out) }
        catch (e: Throwable) { atomic.failWrite(out); throw e }
        if (!readBounded(file, bytes.size).contentEquals(bytes)) throw IOException("Workspace write not verified")
    }
    private companion object {
        val MAGIC = byteArrayOf(79, 83, 86, 1)
        const val KEY = 32
        const val SALT = 16
        const val IV = 12
        const val TAG = 16
        const val SLOT = SALT + IV + KEY + TAG
        const val MAX_RECORD = 2 * 1024 * 1024
    }
}
