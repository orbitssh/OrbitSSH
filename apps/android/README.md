# OrbitSSH for Android — development build

Standalone Compose app under the desktop repository. It does not change or depend on the Electron desktop runtime. The Android artwork is copied without modification from the same `public/icon.png` used by the desktop project. The Android UI follows the dark Lunar Ledger roles in the project-root `design.tokens.json`; there are no decorative charts or spheres.

## Build

JDK 17, Gradle 8.14.3, Android platform 35 and build tools 35.0.0 are needed. From this directory:

```sh
gradle --no-daemon :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
```

The debug APK is produced under `app/build/outputs/apk/debug/`. It is not a Play Store build or a release-signed package.

## Initial scope

- Password or selected private key, SSH host key fingerprint confirmation and pinning, terminal with a small navigation/control key row.
- One active foreground SSH connection for this slice; reconnect from the same saved host. No promise of background continuity. Navigating to SFTP opens on that connection; Android system document picker handles local file access.
- Local workspace password and an optional alternate password at initial setup. Keys are independent, lock invalidates decrypted workspace handles, and normal data is never deleted by alternate unlock. Alternate mode has no live network sessions. No cloud backup or biometric bypass.
- No host password, private key, active-session transcript, or alternate indicator is saved by the UI. App backups and screenshots are disabled. This is app-level separation, not anti-forensic protection; files exported through Android and records on the remote host are outside its control.
- No RDP/VNC, AI, plugin marketplace, jump host, port forwarding, deployment, or decorative metrics in this build.

SSH transport uses ConnectBot cbssh; terminal renderer uses the pinned repository versions of xterm.js and addon-fit. Licenses for bundled renderer files are in `app/src/main/assets/terminal`. Design reference: [Stringers Lunar Ledger](https://stringers.io/en/styles/lunar-ledger/).
