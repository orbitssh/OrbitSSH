# Changelog

## OrbitSSH 0.0.21-beta.1 — 2026-12-27

- 修复团队解锁按钮和密码框的错位，窄面板下按钮自动移至说明下方。

## OrbitSSH 0.0.20-beta.1 — 2026-12-27

- 增加 GitHub 测试版构建，提供 Apple 芯片、Intel Mac 和 Windows x64 安装包，附带 SHA-256 校验文件。

## OrbitSSH 0.0.19 — 2026-12-26

- OrbitSSH 云端同步支持加密保存后通知其他设备，网络恢复时自动核对版本。团队面板会在打开并解锁时刷新。
- 同步状态页增加连接状态、已登录设备与历史版本入口。恢复旧版本会暂停本机自动同步。

## OrbitSSH 0.0.18 — 2026-12-26

- 个人云备份支持选择历史版本恢复到本机。显示来源、时间和大小。网页与桌面端使用同一份备份。

## OrbitSSH 0.0.17 — 2026-12-26

- 修复 SFTP 编辑保存、远程截图和插件日志导出：先完整写入临时文件后再原子替换；不支持安全替换时明确失败，保留原文件。
- 备份还原互斥、云保护待办回执、应用锁异常处理、Cloud AI 脱敏和 MCP 会话同步可靠性改进。
- 插件云同步凭据改为加密暂存、验证后提交；插件本地数据库升级至版本 8。团队只自动清理可识别的、无其他引用的新建主机专用密钥。
- RDP/VNC 隧道证书按连接路径隔离。旧信任记录保留，首次连接需要重新核对证书。主机配置与错误提示修复；保留 0.0.16 的 AVC 和全屏改动。
- 修复开发构建与发布校验、依赖来源和 Linux 包元数据。

## OrbitSSH 0.0.16 — 2026-12-25

- 远程桌面的助手按钮改用文字，移除旧助手图标。统一设置、插件源和导出文件的显示名称。
- 快捷命令导出使用 OrbitSSH 格式标识，继续兼容旧文件导入。补齐远程桌面图形状态的多语言文案。

## OrbitSSH 0.0.15 — 2026-12-25

- 优化 Retina 高分辨率远程桌面的 H.264 AVC420 播放。使用离屏画布转换颜色，按变化区域读取像素，减少整屏复制。
- 保持原有远端分辨率和缩放设置。画布失效时自动用原解码路径处理当前帧。

## OrbitSSH 0.0.14 — 2026-12-25

- 支持 RDP 10 图形协商与 AVC444、AVC444 v2 解码。遇到兼容性问题时依次尝试 AVC420 和普通图形模式。
- 主机信息显示图形通道状态，区分等待视频帧、实际解码和回退。

## OrbitSSH 0.0.13 — 2026-12-25

- 远程桌面支持 H.264 AVC420，优先使用硬件解码。解码失败时自动按原显示方式重连一次。
- 减少视频区域的重复像素复制和重绘，在远程桌面主机信息中显示 H.264 与画布刷新率。

## OrbitSSH 0.0.12 — 2026-12-24

- 云端保护按安装实例分别配置。配置或撤销需要支持 v2 的 Orbit Cloud 服务。
- 收到服务端确认后才移除待执行任务。修复启动时空队列可能遗漏后续请求的问题。
- 安装包附带隐私说明、开源协议和修改声明。

## OrbitSSH 0.0.11

- 修复远程桌面全屏时窗口拖动区域拦截顶部点击，导致远端浏览器标签可悬停但无法切换的问题。

## OrbitSSH 0.0.10

- 同步 Netcatty 主分支从 `394c975` 到 `d0d5de3` 的改动，包括 RDP 重定向、终端输入、AI 上下文压缩和文件传输改进。
- 保留 OrbitSSH 账号、团队、胁迫密码、备份与更新服务。云端恢复时保留下载期间的 AI 会话改动。
- 补充阿拉伯语界面的 OrbitSSH 专属文案。

## [Unreleased] - 2026-03-11

### 功能
- Linux deb/rpm/pacman 安装包启用应用内自动更新；未标记的开发包和 Snap 继续提供手动下载入口
- 终端新增"粘贴时自动上传剪贴板图片"选项：剪贴板含图片时，在远程会话中粘贴（快捷键/右键/中键）自动通过 SFTP 上传图片到远端 `.netcatty-paste-images/` 目录并输入远端路径，否则保持原有文本粘贴行为（设置 > 终端 > 行为，默认关闭）
- 修复自动更新 IPC 事件仅发送到单个窗口的问题，改为广播所有窗口（主窗口 + 设置窗口均可收到）
- 统一手动检查更新与自动更新的状态机，消除三套并行状态
- 手动"检查更新"通过 GitHub API 检测版本，发现更新后异步触发 electron-updater 下载
- 设置窗口中点击"检查更新"后，下载进度可实时反映在 UI 中
- 应用启动后 5 秒自动触发 `electron-updater` 检查更新，无需用户手动点击
- 发现新版本后自动开始下载（`autoDownload=true`）
- 下载完成后弹出持久 toast 通知，用户点击"立即重启"即可安装
- 下载失败时弹出错误 toast，提供"打开 Releases"降级入口
- Settings > System 进度条实时展示自动下载进度，由 `useUpdateCheck` 统一驱动
- Linux Snap、未标记的开发包等不支持 electron-updater 的平台自动跳过，保持原有 GitHub API 通知行为

### 设计原理
- `broadcastToAllWindows` 替换 `getSenderWindow` 单点发送，保证所有窗口都能收到 IPC 事件
- `manualCheckStatus` 字段追踪手动检查 UI 状态（idle/checking/available/up-to-date/error），与 `autoDownloadStatus` 在 UI 层按优先级渲染
- `SettingsSystemTab` 不再持有本地 update state，单向接收 `useUpdateCheck` 统一数据
- 将原有两套独立系统（GitHub API 通知 + electron-updater 手动下载）合并为统一状态机：`useUpdateCheck` 作为唯一事实来源，同时驱动 `App.tsx` toast 和 `SettingsSystemTab` 进度条
- 全局持久化 IPC 监听器在 `autoUpdateBridge.init()` 时一次性注册，避免每次手动下载请求重复注册/清理监听器
- `autoInstallOnAppQuit=false`，不做静默安装，由用户主动触发重启

### 接口变更（SettingsSystemTabProps）
- 移除：`autoDownloadStatus`、`downloadPercent`
- 新增：`updateState`（完整 UpdateState）、`checkNow`、`installUpdate`、`openReleasePage`

### 注意事项
- `checkNow` 语义：使用 GitHub API（`performCheck`）检测是否有新版本，若发现更新且 electron-updater 尚未开始下载，则异步触发 `bridge.checkForUpdate()` 启动自动下载流程
- 此功能仅对打包后的应用（Windows NSIS、macOS dmg/zip、Linux AppImage/deb/rpm/pacman）生效，dev 模式需配合 `forceDevUpdateConfig=true` + `dev-app-update.yml` 测试（见 `.gitignore`）
- `hasUpdate` 旧 toast 在 `autoDownloadStatus !== 'idle'` 时自动抑制，避免与新 toast 重复
