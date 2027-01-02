<p align="center">
  <img src="public/icon.png" width="96" height="96" alt="OrbitSSH">
</p>

<h1 align="center">OrbitSSH</h1>

<p align="center"><strong>SSH terminals, file transfers and team access in one desktop app.</strong></p>

<p align="center">
  <a href="https://orbitssh.com">Website</a> ·
  <a href="https://github.com/orbitssh/OrbitSSH/releases/tag/v0.0.27-beta.1"><strong>Download v0.0.27-beta.1</strong></a> ·
  <a href="https://github.com/orbitssh/OrbitSSH/releases">Releases</a> ·
  <a href="https://github.com/orbitssh/OrbitSSH/issues">Report an issue</a> ·
  <a href="LICENSE">GPL-3.0-or-later</a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja-JP.md">日本語</a>
</p>

OrbitSSH is an open-source SSH client for macOS, Windows and Linux. Open a shell, inspect a log in a second pane and transfer a configuration file over SFTP without leaving the session. You can start with local hosts and add an OrbitSSH account when you need cloud backups or team access.

## First connection

1. Choose a build for your system from [Releases](https://github.com/orbitssh/OrbitSSH/releases). On an Apple silicon Mac, choose the `mac-arm64.dmg` file. If a build is unavailable, follow the source instructions below.
2. Select **New Host**, enter the address, port and username, then choose a password or SSH key.
3. Connect and verify the server fingerprint with a trusted source before accepting it. Open **SFTP** to browse remote files.

## Working with servers

| Task | In OrbitSSH |
| --- | --- |
| Manage multiple hosts | Group hosts, split terminals and save frequently used commands as snippets. |
| Move files and reach services | Transfer files over SFTP and configure SSH port forwarding. |
| Back up a personal vault | Set a separate backup password to encrypt your vault locally before upload. Keep the password available for restores. |
| Work with a team | Switch to a team workspace to access shared hosts according to your role. |
| Investigate a problem | Ask the AI assistant to explain terminal output. Review the proposed command and target host before approving a change. |

### App lock and duress password

An optional duress password disconnects active sessions and opens a separate workspace. You can configure local data deletion and choose whether to keep, hide or delete cloud backups.

> **Deletion is permanent.** Test your settings with disposable data first. Keep an independent backup before enabling deletion.

## Run from source

Use Node.js 22.13+ in the 22.x line or Node.js 24+, npm and the native build tools for your platform. OrbitSSH uses Electron, React, TypeScript and xterm.js.

```sh
git clone https://github.com/orbitssh/OrbitSSH.git
cd OrbitSSH
npm ci
npm run dev
```

See the [platform build instructions](CONTRIBUTING.md#build--package) for local installers and the macOS ad-hoc test commands.

Run `npm run verify:orbit` for the OrbitSSH regression suite. When [reporting an issue](https://github.com/orbitssh/OrbitSSH/issues), include your OS, app version and steps to reproduce. Remove credentials and identifying host details from logs and screenshots.

## Acknowledgments

We used the [Netcatty](https://github.com/binaricat/Netcatty) source code as a reference while developing OrbitSSH. Thank you to [binaricat](https://github.com/binaricat) and all Netcatty contributors for sharing your work and continuing to maintain the project.

## License

The OrbitSSH desktop client is licensed under the [GNU General Public License, version 3 or later](LICENSE) (`GPL-3.0-or-later`). See [project origins and third-party notices](NOTICE.md).
