# OrbitSSH for Android — development build

Standalone Compose app under the desktop repository. It does not change or depend on the Electron desktop runtime. The Android artwork is copied without modification from the same `public/icon.png` used by the desktop project. The Android UI follows the desktop OrbitSSH Midnight design language, adapted to a single-column touch interface. See the project-root [design specification](../../DESIGN.md) and [token mirror](../../design.tokens.json).

## Product scope

[Termius for Android](https://termius.com/free-ssh-client-for-android) is the workflow benchmark, not a feature-parity claim. Prioritize finding a saved host quickly, getting a usable touch terminal, and working with files over the same SSH connection. Next priorities are separately protected reusable local credentials, switching between active sessions, and single-hop SSH. Test the direct SSH path first; do not silently treat unsupported jump-host configurations as direct connections.

Desktop keeps team administration. Any later mobile cloud feature is a separate, read-only project: personal host metadata can be cached for outages, team access must be rechecked online, and the alternate password workspace stays offline.

## Build

JDK 17, Gradle 8.14.3, Android platform 35 and build tools 35.0.0 are needed. From this directory:

```sh
gradle --no-daemon :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
```

The debug APK is produced under `app/build/outputs/apk/debug/`. It is not a Play Store build or a release-signed package.

## Current scope

- Search and filter saved hosts by all, favorites, or recently connected. Favorites and successful connection times stay in the encrypted local workspace.
- Password or selected private key, SSH host key fingerprint confirmation and pinning. The terminal includes touch control keys, common symbols, screen selection, and explicit clipboard operations. Multi-line paste requires confirmation.
- One active foreground SSH connection for this slice; reconnect from the same saved host. No promise of background continuity. Navigating to SFTP opens on that connection; Android system document picker handles local file access. A failed directory read can be retried without replaying any upload.
- Local workspace password and an optional alternate password at initial setup. Keys are independent, lock invalidates decrypted workspace handles, and normal data is never deleted by alternate unlock. Alternate mode has no live network sessions. No cloud backup or biometric bypass.
- No host password, private key, active-session transcript, or alternate indicator is saved by the UI. App backups and screenshots are disabled. This is app-level separation, not anti-forensic protection; files exported through Android and records on the remote host are outside its control.
- No RDP/VNC, AI, plugin marketplace, jump host, port forwarding, deployment, or decorative metrics in this build.

SSH transport uses ConnectBot cbssh; terminal renderer uses the pinned repository versions of xterm.js and addon-fit. Licenses for bundled renderer files are in `app/src/main/assets/terminal`.

## Development status: transfers and cloud

- SFTP supports transfer direction, file name, byte count and progress, manual retry through a fresh Android picker, and creating directories. It does not automatically replay writes, resume transfers, or replace an existing remote file.
- The emergency sync clients are gated off in standard builds. See [staging and release](../../docs/android-emergency-sync-staging.md) for the desktop and Android pairing workflows and release requirements. Emergency sync does not use the complete desktop or team vault.

### Isolated emergency-sync staging

Build with all three properties; use only the approved staging DNS origin and its independently generated issuer public key:

```sh
gradle --no-daemon :app:testDebugUnitTest :app:lintDebug :app:assembleDebug \
  -PorbitEmergencyCloud=true \
  -PorbitEmergencyStagingOrigin=https://staging.example.test \
  -PorbitEmergencyTeamIssuerSpki="$STAGING_TEAM_ISSUER_SPKI"
```

The example hostname is not deployable. Substitute the exact staging HTTPS origin (no
port, path, or trailing slash) with a certificate trusted by Android. Do not use
a production issuer, database, recovery secret, or account. The staging APK has
application ID `com.orbitssh.mobile.staging` and launcher name `OrbitSSH Staging`:
it installs alongside the normal APK with different app data and keystore
namespaces. Personal pairing, personal retrieval, and team challenge/refresh
are restricted to this build origin, with no production fallback or redirects.
Without the staging property, the normal APK retains its production origin,
existing package ID, and default-off emergency sync.
