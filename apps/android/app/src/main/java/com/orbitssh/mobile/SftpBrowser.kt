package com.orbitssh.mobile

import android.provider.DocumentsContract
import android.provider.OpenableColumns
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.orbitssh.mobile.ssh.OrbitSftp
import com.orbitssh.mobile.ssh.SftpEntry
import java.io.IOException
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.*

private fun safeName(name: String) = name.isNotBlank() && name !in setOf(".", "..") &&
    name.none { it == '/' || it == '\\' || it.isISOControl() }

private sealed interface DirectoryRead {
    object Loading : DirectoryRead
    object Failed : DirectoryRead
    data class Ready(val files: List<SftpEntry>) : DirectoryRead
}

@Composable
fun SftpBrowser(backend: OrbitSftp, onBack: () -> Unit, modifier: Modifier = Modifier) {
    val resolver = LocalContext.current.contentResolver
    val scope = rememberCoroutineScope()
    var folders by remember(backend) { mutableStateOf(emptyList<String>()) }
    val path = if (folders.isEmpty()) "." else "./${folders.joinToString("/")}"
    var notice by remember(backend) { mutableStateOf<String?>(null) }
    var reload by remember(backend) { mutableIntStateOf(0) }
    // A new path or explicit retry gets a new state cell immediately. A cancelled
    // previous request cannot make the current directory look empty or failed.
    var directory by remember(backend, path, reload) { mutableStateOf<DirectoryRead>(DirectoryRead.Loading) }
    var job by remember(backend) { mutableStateOf<Job?>(null) }
    var download by remember(backend) { mutableStateOf<SftpEntry?>(null) }
    var uploadPath by remember(backend) { mutableStateOf<String?>(null) }
    var transfer by remember(backend) { mutableStateOf<AtomicLong?>(null) }
    var bytes by remember(transfer) { mutableLongStateOf(0L) }

    LaunchedEffect(backend, path, reload) {
        try {
            val files = backend.list(path).filter { safeName(it.name) }.distinctBy { it.name }
                .sortedWith(compareByDescending<SftpEntry> { it.isDirectory }.thenBy { it.name.lowercase() }.thenBy { it.name })
            ensureActive()
            directory = DirectoryRead.Ready(files)
        }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) {
            ensureActive()
            directory = DirectoryRead.Failed
        }
    }
    LaunchedEffect(transfer) {
        val count = transfer ?: return@LaunchedEffect
        while (isActive) { bytes = count.get(); delay(100) }
    }
    fun start(action: String, operation: suspend (AtomicLong) -> Unit) {
        if (job?.isActive == true) return
        val count = AtomicLong()
        transfer = count
        notice = null
        job = scope.launch {
            try { operation(count); notice = "$action 完成。"; reload++ }
            catch (e: CancellationException) { notice = "$action 已取消。"; throw e }
            catch (_: Exception) { notice = "$action 失败，请检查连接和文件权限。" }
            finally { transfer = null; job = null }
        }
    }
    val pickUpload = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val folder = uploadPath
        uploadPath = null
        if (uri != null && folder != null) start("上传") { count ->
            withContext(Dispatchers.IO) {
                val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                    val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (index >= 0 && cursor.moveToFirst() && !cursor.isNull(index)) cursor.getString(index) else null
                }?.takeIf(::safeName) ?: throw IOException("Invalid document name")
                (resolver.openInputStream(uri) ?: throw IOException("Cannot read file")).use { input ->
                    backend.upload("${folder.trimEnd('/')}/$name", input) { count.set(it) }
                }
            }
        }
    }
    val pickDownload = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val item = download
        download = null
        if (uri != null && item != null) start("下载") { count ->
            try {
                withContext(Dispatchers.IO) {
                    (resolver.openOutputStream(uri, "w") ?: throw IOException("Cannot write file")).use {
                        backend.download(item.path, it) { n -> count.set(n) }
                    }
                }
            } catch (e: Exception) {
                val deleted = withContext(NonCancellable + Dispatchers.IO) {
                    runCatching { DocumentsContract.deleteDocument(resolver, uri) }.getOrDefault(false)
                }
                if (!deleted && e !is CancellationException) throw IOException("Partial destination retained")
                throw e
            }
        }
    }
    fun up() {
        if (transfer != null || uploadPath != null || download != null) return
        if (folders.isEmpty()) onBack() else {
            notice = null
            folders = folders.dropLast(1)
        }
    }
    BackHandler { up() }
    val pickerIdle = uploadPath == null && download == null
    val directoryIdle = transfer == null && pickerIdle
    val files = (directory as? DirectoryRead.Ready)?.files.orEmpty()
    Column(modifier.fillMaxSize().padding(horizontal = OrbitLedger.Page)) {
        LedgerHeader("文件")
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            TextButton(::up, enabled = directoryIdle) { Text(if (folders.isEmpty()) "返回" else "上一级") }
            TextButton({ reload++ }, enabled = directoryIdle && directory != DirectoryRead.Loading) {
                Text(if (directory == DirectoryRead.Failed) "重试" else "刷新")
            }
        }
        Text(path, style = OrbitLedger.Datum, color = OrbitLedger.Secondary)
        LedgerAction("上传文件", {
            uploadPath = path
            runCatching { pickUpload.launch(arrayOf("*/*")) }.onFailure { uploadPath = null; notice = "无法打开系统文件选择器。" }
        }, directoryIdle && directory is DirectoryRead.Ready)
        LedgerRule()
        when (val current = directory) {
            DirectoryRead.Loading -> Text("读取目录中…", Modifier.padding(vertical = 12.dp))
            DirectoryRead.Failed -> Text("无法读取目录。请检查连接后重试。", Modifier.padding(vertical = 12.dp))
            is DirectoryRead.Ready -> if (current.files.isEmpty()) {
                Text("此目录为空。", Modifier.padding(vertical = 12.dp))
            }
        }
        if (transfer != null) Row {
            Text("已传输 $bytes 字节", Modifier.weight(1f), style = OrbitLedger.Datum)
            TextButton({ job?.cancel() }) { Text("取消") }
        }
        notice?.let { Text(it, color = OrbitLedger.Secondary) }
        LazyColumn(Modifier.weight(1f)) {
            items(files, key = { it.name }) { item ->
                val action: (() -> Unit)? = if (!directoryIdle) null else ({
                    if (item.isDirectory) {
                        notice = null
                        folders = folders + item.name
                    }
                    else {
                        download = item
                        runCatching { pickDownload.launch(item.name) }.onFailure { download = null; notice = "无法打开系统文件选择器。" }
                    }
                })
                LedgerEntry(item.name, if (item.isDirectory) "目录" else item.size?.let { "$it B" } ?: "文件", action)
            }
        }
    }
}
