package com.orbitssh.mobile.ssh

import kotlinx.coroutines.*
import org.connectbot.sshlib.*
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID

private const val CHUNK = 32768
internal fun isSafeSftpComponent(name: String): Boolean =
    name.isNotBlank() && name !in setOf(".", "..") &&
        name.none { it == '/' || it == '\\' || it.isISOControl() } &&
        Charsets.UTF_8.newEncoder().canEncode(name) && name.toByteArray(Charsets.UTF_8).size <= 255
data class SftpEntry(val name: String, val path: String, val isDirectory: Boolean, val size: Long?)
class OrbitSftp internal constructor(private val open: suspend () -> SftpClient) {
    suspend fun list(path: String): List<SftpEntry> = operation(path) { sftp ->
        val handle = value(sftp.opendir(path))
        try {
            val entries = mutableListOf<SftpEntry>()
            while (true) {
                val batch = value(sftp.readdir(handle)) ?: break
                if (batch.isEmpty()) throw SshFailure(SshProblem.SFTP)
                for (entry in batch) {
                    val name = entry.filename
                    if (name.isBlank() || name in setOf(".", "..") || name.any { it == '/' || it == '\\' || it.isISOControl() }) continue
                    if (entries.size >= 10_000) throw SshFailure(SshProblem.SFTP)
                    entries += SftpEntry(name, path.trimEnd('/') + "/" + name,
                        ((entry.attrs.permissions ?: 0) and 0xF000) == 0x4000, entry.attrs.size)
                }
            }
            entries
        } finally { cleanup { sftp.close(handle) } }
    }
    suspend fun download(path: String, out: OutputStream, progress: (Long) -> Unit = {}) = operation(path) { sftp ->
        val handle = value(sftp.open(path, setOf(SftpOpenFlag.READ)))
        try {
            var offset = 0L
            while (true) {
                val bytes = value(sftp.read(handle, offset, CHUNK)) ?: break
                if (bytes.isEmpty()) throw SshFailure(SshProblem.SFTP)
                runInterruptible(Dispatchers.IO) { out.write(bytes) }
                offset += bytes.size
                progress(offset)
            }
            runInterruptible(Dispatchers.IO) { out.flush() }
        } finally { cleanup { sftp.close(handle) } }
    }
    suspend fun upload(path: String, input: InputStream, size: Long? = null, progress: (Long) -> Unit = {}) = operation(path) { sftp ->
        require(path.substringAfterLast('/') !in setOf("", ".", ".."))
        require(size == null || size >= 0)
        val parent = path.substringBeforeLast('/', "")
        val temp = (if ('/' in path) "$parent/" else "") + ".orbitssh-upload-${UUID.randomUUID()}.partial"
        var created = false
        var committed = false
        try {
            val h = value(sftp.open(temp, setOf(SftpOpenFlag.WRITE, SftpOpenFlag.CREATE, SftpOpenFlag.EXCLUDE), SftpAttributes(permissions = 0x180)))
            created = true
            var closed = false
            try {
                var offset = 0L
                val buffer = ByteArray(CHUNK)
                try {
                    while (true) {
                        val n = runInterruptible(Dispatchers.IO) { input.read(buffer) }
                        if (n < 0) break
                        if (n == 0) throw SshFailure(SshProblem.SFTP)
                        value(sftp.write(h, offset, buffer.copyOf(n)))
                        offset += n
                        progress(offset)
                    }
                } finally { buffer.fill(0) }
                if (size != null && offset != size) throw SshFailure(SshProblem.SFTP)
                value(sftp.close(h)); closed = true
            } finally { if (!closed) cleanup { sftp.close(h) } }
            val destination = sftp.lstat(path)
            if (destination !is SftpResult.ServerError || destination.statusCode != SftpStatusCode.NO_SUCH_FILE) throw SshFailure(SshProblem.SFTP)
            currentCoroutineContext().ensureActive()
            value(sftp.rename(temp, path)); committed = true
        } finally { if (created && !committed) cleanup { sftp.remove(temp) } }
    }
    suspend fun createDirectory(parent: String, name: String) {
        require(isSafeSftpComponent(name))
        val path = "${parent.trimEnd('/')}/$name"
        operation(path) { sftp -> value(sftp.mkdir(path, SftpAttributes())) }
    }

    private suspend fun <T> operation(path: String, block: suspend (SftpClient) -> T): T = translated(SshProblem.SFTP) {
        require(path.isNotEmpty() && path.length <= 4096 && path.none(Char::isISOControl))
        val sftp = open()
        try { block(sftp) } finally { runCatching { sftp.close() } }
    }
    private suspend fun <T> value(result: SftpResult<T>): T {
        currentCoroutineContext().ensureActive()
        return when (result) {
            is SftpResult.Success -> result.value
            else -> throw SshFailure(SshProblem.SFTP)
        }
    }
    private suspend fun cleanup(block: suspend () -> Unit) {
        withContext(NonCancellable) { withTimeoutOrNull(1500) { runCatching { block() } } }
    }
}
