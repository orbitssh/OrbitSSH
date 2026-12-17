package com.orbitssh.mobile

import android.provider.DocumentsContract
import android.provider.OpenableColumns
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.orbitssh.mobile.ssh.OrbitSftp
import com.orbitssh.mobile.ssh.SftpEntry
import com.orbitssh.mobile.ssh.isSafeSftpComponent
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.*

private sealed interface DirectoryRead {
    object Loading : DirectoryRead
    object Failed : DirectoryRead
    data class Ready(val files: List<SftpEntry>) : DirectoryRead
}

private enum class TransferDirection(val label: String) { Upload("上传"), Download("下载") }
private data class TransferRetry(val direction: TransferDirection, val folder: String, val item: SftpEntry? = null)
private class ActiveTransfer(val request: TransferRetry) {
    val bytes = AtomicLong(0)
    val total = AtomicLong(request.item?.size?.takeIf { it >= 0 } ?: -1)
    val name = AtomicReference(request.item?.name)
    val localCleanupFailed = AtomicBoolean(false)
}

@Composable
fun SftpBrowser(backend: OrbitSftp, onBack: () -> Unit, modifier: Modifier = Modifier, hostLabel: String? = null) {
    val context = LocalContext.current
    val resolver = context.contentResolver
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
    var transfer by remember(backend) { mutableStateOf<ActiveTransfer?>(null) }
    var retry by remember(backend) { mutableStateOf<TransferRetry?>(null) }
    var bytes by remember(transfer) { mutableLongStateOf(0L) }
    var total by remember(transfer) { mutableLongStateOf(transfer?.total?.get() ?: -1) }
    var transferName by remember(transfer) { mutableStateOf(transfer?.name?.get()) }
    var folderOpen by remember(backend, path) { mutableStateOf(false) }
    var folderName by remember(backend, path) { mutableStateOf("") }
    var folderError by remember(backend, path) { mutableStateOf<String?>(null) }
    var creatingFolder by remember(backend, path) { mutableStateOf(false) }

    LaunchedEffect(backend, path, reload) {
        try {
            val files = backend.list(path).filter { isSafeSftpComponent(it.name) }.distinctBy { it.name }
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
        val state = transfer ?: return@LaunchedEffect
        while (isActive) {
            bytes = state.bytes.get()
            total = state.total.get()
            transferName = state.name.get()
            delay(100)
        }
    }
    fun start(request: TransferRetry, operation: suspend (ActiveTransfer) -> Unit) {
        if (transfer != null || creatingFolder) return
        val state = ActiveTransfer(request)
        val label = request.direction.label
        transfer = state
        notice = null
        retry = null
        job = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                operation(state)
                notice = "$label 完成。"
                if (request.direction == TransferDirection.Upload) reload++
            } catch (e: CancellationException) {
                notice = if (request.direction == TransferDirection.Upload) "已停止上传，请刷新确认远程文件是否已写入。"
                else "下载已取消。" + if (state.localCleanupFailed.get()) "请在文件管理器中移除未完成的文件。" else ""
                throw e
            } catch (_: Exception) {
                notice = if (request.direction == TransferDirection.Upload)
                    "上传失败。请检查连接、远程权限及是否已有同名文件。"
                else "下载失败。请检查连接和文件保存权限。" + if (state.localCleanupFailed.get()) "请在文件管理器中移除未完成的文件。" else ""
                retry = request
            } finally {
                transfer = null
                job = null
            }
        }
    }
    val pickUpload = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val folder = uploadPath
        uploadPath = null
        if (uri != null && folder != null) start(TransferRetry(TransferDirection.Upload, folder)) { state ->
            withContext(Dispatchers.IO) {
                val metadata = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
                    ?.use { cursor ->
                        val nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        val sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE)
                        if (!cursor.moveToFirst() || nameColumn < 0 || cursor.isNull(nameColumn)) null else {
                            val size = if (sizeColumn < 0 || cursor.isNull(sizeColumn)) null else cursor.getLong(sizeColumn).takeIf { it >= 0 }
                            cursor.getString(nameColumn) to size
                        }
                    }
                val (name, size) = metadata?.takeIf { isSafeSftpComponent(it.first) } ?: throw IOException("Invalid document name")
                state.name.set(name)
                state.total.set(size ?: -1)
                (resolver.openInputStream(uri) ?: throw IOException("Cannot read file")).use { input ->
                    backend.upload("${folder.trimEnd('/')}/$name", input, size) { state.bytes.set(it) }
                }
            }
        }
    }
    val pickDownload = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val item = download
        download = null
        if (uri != null && item != null) start(TransferRetry(TransferDirection.Download, path, item)) { state ->
            var safeToDelete = false
            var attemptedWrite = false
            try {
                withContext(Dispatchers.IO) {
                    val size = runCatching {
                        resolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { cursor ->
                            val i = cursor.getColumnIndex(OpenableColumns.SIZE)
                            if (i >= 0 && cursor.moveToFirst() && !cursor.isNull(i)) cursor.getLong(i) else null
                        }
                    }.getOrNull()
                    if (size != null && size > 0L) throw IOException("Refusing to overwrite a nonempty document")
                    // ACTION_CREATE_DOCUMENT returns a new document. Guard cleanup on a
                    // confirmed empty target in case a provider reports ambiguous metadata.
                    safeToDelete = size == 0L && DocumentsContract.isDocumentUri(context, uri)
                    attemptedWrite = true
                    (resolver.openOutputStream(uri, "w") ?: throw IOException("Cannot write file")).use {
                        backend.download(item.path, it) { n -> state.bytes.set(n) }
                    }
                }
            } catch (e: Exception) {
                if (attemptedWrite) {
                    val deleted = safeToDelete && withContext(NonCancellable + Dispatchers.IO) {
                        runCatching { DocumentsContract.deleteDocument(resolver, uri) }.getOrDefault(false)
                    }
                    state.localCleanupFailed.set(!deleted)
                }
                throw e
            }
        }
    }
    fun chooseUpload() {
        uploadPath = path
        runCatching { pickUpload.launch(arrayOf("*/*")) }.onFailure {
            uploadPath = null
            notice = "无法打开系统文件选择器。"
        }
    }
    fun chooseDownload(item: SftpEntry) {
        download = item
        runCatching { pickDownload.launch(item.name) }.onFailure {
            download = null
            notice = "无法打开系统文件选择器。"
        }
    }
    fun up() {
        if (transfer != null || uploadPath != null || download != null || creatingFolder || folderOpen) return
        if (folders.isEmpty()) onBack() else {
            notice = null
            retry = null
            folders = folders.dropLast(1)
        }
    }
    BackHandler { up() }
    val pickerIdle = uploadPath == null && download == null
    val directoryIdle = transfer == null && pickerIdle && !creatingFolder && !folderOpen
    val files = (directory as? DirectoryRead.Ready)?.files.orEmpty()
    val colors = MaterialTheme.colorScheme
    Column(modifier.fillMaxSize()) {
        Surface(color = colors.surface) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                SftpTool(FileMark.Back, "返回终端", directoryIdle, onBack, framed = false)
                Column(Modifier.weight(1f).padding(start = 4.dp, end = 8.dp)) {
                    Text("文件", style = MaterialTheme.typography.titleMedium)
                    Text(hostLabel?.takeIf { it.isNotBlank() }?.let { "$it · SFTP" } ?: "SFTP",
                        style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        HorizontalDivider(color = colors.outlineVariant)
        Column(Modifier.weight(1f).fillMaxWidth().padding(horizontal = OrbitMidnight.Page, vertical = 14.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("远程目录", Modifier.weight(1f), style = MaterialTheme.typography.headlineSmall)
                Button(onClick = ::chooseUpload, enabled = directoryIdle && directory is DirectoryRead.Ready, shape = RoundedCornerShape(8.dp),
                    modifier = Modifier.heightIn(min = 48.dp), contentPadding = PaddingValues(horizontal = 12.dp)) {
                    FileIcon(FileMark.Upload, LocalContentColor.current)
                    Spacer(Modifier.width(6.dp))
                    Text("上传文件")
                }
            }
            Spacer(Modifier.height(8.dp))
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                SftpTool(FileMark.Back, "上一级", directoryIdle && folders.isNotEmpty(), ::up)
                Surface(Modifier.weight(1f).heightIn(min = 48.dp), shape = RoundedCornerShape(8.dp),
                    color = colors.surface, border = BorderStroke(1.dp, colors.outlineVariant)) {
                    Row(Modifier.padding(horizontal = 10.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FileIcon(FileMark.Folder, colors.onSurfaceVariant)
                        Text(path, Modifier.weight(1f), style = OrbitMidnight.Datum, color = colors.onSurfaceVariant,
                            maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
                SftpTool(FileMark.Refresh, if (directory == DirectoryRead.Failed) "重试" else "刷新",
                    directoryIdle && directory != DirectoryRead.Loading, { reload++ })
            }
            when (val current = directory) {
                DirectoryRead.Loading -> Text("读取目录中…", Modifier.padding(vertical = 12.dp), color = colors.onSurfaceVariant)
                DirectoryRead.Failed -> Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("无法读取目录。请检查连接后重试。", Modifier.weight(1f).padding(vertical = 12.dp), color = colors.onSurfaceVariant)
                    TextButton(onClick = { reload++ }, enabled = directoryIdle) { Text("重试") }
                }
                is DirectoryRead.Ready -> if (current.files.isEmpty())
                    Text("此目录为空。", Modifier.padding(vertical = 12.dp), color = colors.onSurfaceVariant)
            }
            transfer?.let { state ->
                Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(state.request.direction.label + (transferName?.let { " · $it" } ?: ""),
                                maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(if (total > 0) "$bytes / $total 字节" else "已传输 $bytes 字节", style = OrbitMidnight.Datum)
                        }
                        TextButton({ job?.cancel() }) { Text("取消") }
                    }
                    if (total > 0) LinearProgressIndicator(progress = { (bytes.toDouble() / total).coerceIn(0.0, 1.0).toFloat() },
                        modifier = Modifier.fillMaxWidth())
                    else LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                }
            }
            notice?.let { status ->
                Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(status, Modifier.weight(1f), color = colors.onSurfaceVariant)
                    val failed = retry
                    if (failed != null && failed.folder == path && directoryIdle && directory is DirectoryRead.Ready) {
                        TextButton(onClick = {
                            if (failed.direction == TransferDirection.Upload) chooseUpload()
                            else failed.item?.let(::chooseDownload)
                        }) { Text("重试${failed.direction.label}") }
                    }
                }
            }
            if (directory is DirectoryRead.Ready) TextButton(onClick = {
                folderName = ""
                folderError = null
                folderOpen = true
            }, enabled = directoryIdle) { Text("新建目录") }
            if (files.isNotEmpty()) {
                Spacer(Modifier.height(10.dp))
                Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp), color = colors.surface,
                    border = BorderStroke(1.dp, colors.outlineVariant)) {
                    LazyColumn {
                        items(files, key = { it.name }) { item ->
                            val action: (() -> Unit)? = if (!directoryIdle) null else ({
                                if (item.isDirectory) {
                                    notice = null
                                    retry = null
                                    folders = folders + item.name
                                } else {
                                    chooseDownload(item)
                                }
                            })
                            SftpFileRow(item, action)
                            if (item != files.last()) HorizontalDivider(color = colors.outlineVariant)
                        }
                    }
                }
            }
        }
    }
    if (folderOpen) {
        val valid = isSafeSftpComponent(folderName)
        fun dismissFolder() { if (!creatingFolder) folderOpen = false }
        AlertDialog(onDismissRequest = ::dismissFolder, title = { Text("新建目录") }, text = {
            Column {
                OutlinedTextField(folderName, { folderName = it.take(255); folderError = null },
                    label = { Text("目录名称") }, singleLine = true, enabled = !creatingFolder,
                    isError = folderError != null)
                folderError?.let { Text(it, color = colors.error) }
            }
        }, dismissButton = { TextButton(::dismissFolder, enabled = !creatingFolder) { Text("取消") } },
            confirmButton = { TextButton(onClick = {
                val name = folderName
                creatingFolder = true
                scope.launch {
                    try {
                        backend.createDirectory(path, name)
                        folderOpen = false
                        notice = "目录已创建。"
                        retry = null
                        reload++
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        folderError = "无法创建目录。请检查名称、同名目录和权限。"
                    } finally { creatingFolder = false }
                }
            }, enabled = valid && !creatingFolder) { Text(if (creatingFolder) "创建中…" else "创建") } })
    }
}

private enum class FileMark { Back, Next, Refresh, Folder, File, Upload, Download }

@Composable
private fun SftpTool(mark: FileMark, label: String, enabled: Boolean, onClick: () -> Unit, framed: Boolean = true) {
    val colors = MaterialTheme.colorScheme
    val target = Modifier.size(48.dp).semantics { contentDescription = label }
    if (framed) {
        OutlinedButton(onClick, modifier = target, enabled = enabled, shape = RoundedCornerShape(8.dp),
            contentPadding = PaddingValues(0.dp), border = BorderStroke(1.dp, colors.outlineVariant),
            colors = ButtonDefaults.outlinedButtonColors(containerColor = colors.surfaceVariant, contentColor = colors.onSurface)) {
            FileIcon(mark, LocalContentColor.current)
        }
    } else {
        IconButton(onClick, target, enabled) { FileIcon(mark, LocalContentColor.current) }
    }
}

@Composable
private fun SftpFileRow(item: SftpEntry, action: (() -> Unit)?) {
    val colors = MaterialTheme.colorScheme
    val sub = if (item.isDirectory) "目录" else item.size?.let { "$it B" } ?: "文件"
    Row(Modifier.fillMaxWidth().heightIn(min = 64.dp)
        .clickable(enabled = action != null, role = Role.Button,
            onClickLabel = if (item.isDirectory) "打开目录" else "下载文件", onClick = { action?.invoke() })
        .padding(horizontal = 12.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Surface(Modifier.size(36.dp), shape = RoundedCornerShape(8.dp), color = colors.surfaceVariant,
            border = BorderStroke(1.dp, colors.outlineVariant)) {
            Box(contentAlignment = Alignment.Center) {
                FileIcon(if (item.isDirectory) FileMark.Folder else FileMark.File,
                    if (item.isDirectory) colors.primary else colors.onSurfaceVariant)
            }
        }
        Column(Modifier.weight(1f)) {
            Text(item.name, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(sub, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
        }
        FileIcon(if (item.isDirectory) FileMark.Next else FileMark.Download, colors.onSurfaceVariant)
    }
}

@Composable
private fun FileIcon(mark: FileMark, tint: Color) {
    Canvas(Modifier.size(18.dp)) {
        val u = size.width / 24f
        val stroke = Stroke(1.7.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        fun line(vararg points: Int) {
            val p = Path()
            p.moveTo(points[0] * u, points[1] * u)
            for (index in 2 until points.size step 2) p.lineTo(points[index] * u, points[index + 1] * u)
            drawPath(p, tint, style = stroke)
        }
        when (mark) {
            FileMark.Back -> line(14, 5, 7, 12, 14, 19)
            FileMark.Next -> line(9, 5, 16, 12, 9, 19)
            FileMark.Folder -> line(3, 7, 3, 19, 21, 19, 21, 8, 11, 8, 9, 5, 3, 5, 3, 7)
            FileMark.File -> {
                line(6, 3, 14, 3, 19, 8, 19, 21, 6, 21, 6, 3)
                line(14, 3, 14, 8, 19, 8); line(9, 12, 16, 12); line(9, 16, 15, 16)
            }
            FileMark.Upload -> {
                line(4, 15, 4, 20, 20, 20, 20, 15); line(12, 4, 12, 16); line(8, 8, 12, 4, 16, 8)
            }
            FileMark.Download -> {
                line(4, 15, 4, 20, 20, 20, 20, 15); line(12, 4, 12, 15); line(8, 11, 12, 15, 16, 11)
            }
            FileMark.Refresh -> {
                val top = androidx.compose.ui.geometry.Offset(4 * u, 4 * u)
                val dim = androidx.compose.ui.geometry.Size(16 * u, 16 * u)
                drawArc(tint, 190f, 130f, false, top, dim, style = stroke)
                drawArc(tint, 10f, 130f, false, top, dim, style = stroke)
                line(19, 3, 19, 7, 15, 7); line(5, 21, 5, 17, 9, 17)
            }
        }
    }
}
