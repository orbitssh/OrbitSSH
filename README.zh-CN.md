<p align="center">
  <img src="public/icon.png" width="96" height="96" alt="OrbitSSH">
</p>

<h1 align="center">OrbitSSH</h1>

<p align="center"><strong>在同一个桌面应用里连接服务器、传输文件、与团队共享主机。</strong></p>

<p align="center">
  <a href="https://orbitssh.com">官网</a> ·
  <a href="https://github.com/orbitssh/OrbitSSH/releases/tag/v0.0.26-beta.1"><strong>下载 v0.0.26-beta.1</strong></a> ·
  <a href="https://github.com/orbitssh/OrbitSSH/releases">版本下载</a> ·
  <a href="https://github.com/orbitssh/OrbitSSH/issues">问题反馈</a> ·
  <a href="LICENSE">GPL-3.0-or-later</a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja-JP.md">日本語</a>
</p>

OrbitSSH 是一款适用于 macOS、Windows 和 Linux 的开源 SSH 客户端。排查故障时，你可以在一个窗格里执行命令，在另一个窗格里查看日志，再通过 SFTP 传输配置文件。管理本地主机无需登录，需要云备份或团队协作时再连接 OrbitSSH 账号。

## 第一次连接

1. 在[版本下载](https://github.com/orbitssh/OrbitSSH/releases)中选择对应系统的安装包。M 系列 Mac 请选择文件名以 `mac-arm64.dmg` 结尾的版本。若暂无对应安装包，可按下方步骤从源码运行。
2. 点击**新建主机**，填写地址、端口和用户名，选择密码或 SSH 密钥。
3. 首次连接时，通过可信渠道核对服务器指纹，确认一致后再接受。打开 **SFTP** 即可浏览远程文件。

## 日常使用

| 任务 | 操作 |
| --- | --- |
| 管理多台服务器 | 按项目对主机分组，分屏查看多个终端，把常用命令保存为命令片段。 |
| 传输文件与访问服务 | 通过 SFTP 上传、下载文件，使用 SSH 端口转发访问远程服务。 |
| 备份个人数据 | 设置独立的备份密码，保险库在本机加密后上传。请妥善保管密码，恢复时需要使用。 |
| 团队协作 | 切换到团队空间，按成员权限访问共享主机。 |
| 排查故障 | 让 AI 助手解释终端输出。批准修改前，请核对目标主机和具体命令。 |

### 应用锁与胁迫密码

设置胁迫密码后，在锁屏输入该密码会断开当前连接并进入独立工作区。你可以单独设置是否删除本机真实资料，并为云备份选择保留、隐藏或删除。

> **删除操作不可撤销。** 请先用测试数据验证设置，启用删除前另存一份独立备份。

## 从源码运行

准备 Node.js 22.13 以上的 22.x 版本，或 Node.js 24 及以上版本、npm 和当前系统的原生编译工具。客户端使用 Electron、React、TypeScript 和 xterm.js。

```sh
git clone https://github.com/orbitssh/OrbitSSH.git
cd OrbitSSH
npm ci
npm run dev
```

本地安装包的构建方法及 macOS 临时签名测试命令见[各平台构建说明](CONTRIBUTING.md#build--package)。

运行 `npm run verify:orbit` 执行 OrbitSSH 回归测试。[提交问题](https://github.com/orbitssh/OrbitSSH/issues)时请附上操作系统、客户端版本和复现步骤，并隐去日志及截图中的凭据和主机信息。

## 致谢

OrbitSSH 在开发过程中参考了 [Netcatty](https://github.com/binaricat/Netcatty) 的代码。感谢 [binaricat](https://github.com/binaricat) 和所有 Netcatty 贡献者开源并持续维护这个项目。

## 开源协议

OrbitSSH 桌面客户端采用 [GNU 通用公共许可证第 3 版或更高版本](LICENSE)（`GPL-3.0-or-later`）。详见[项目来源与第三方声明](NOTICE.md)。
