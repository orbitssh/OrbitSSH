# OrbitSSH Upstream Merge Guide

OrbitSSH Desktop is maintained as a downstream fork of [binaricat/Netcatty](https://github.com/binaricat/Netcatty).

## Remotes & Branches

- `upstream`: `https://github.com/binaricat/Netcatty.git` (push disabled via `git remote set-url --push upstream DISABLE`)
- `origin`: OrbitSSH's own repository (set via `git remote add origin <repo-url>`)
- `main`: OrbitSSH release branch (tagged `v0.0.x`)
- `merge/upstream-vX.Y.Z`: short-lived branch created for each upstream release tag merge

## Maintenance Rules

1. **Keep OrbitSSH features isolated**: put new cloud/team/security logic in dedicated `orbit*` modules and keep only thin hooks in upstream files.
2. **Only rebrand user-facing strings**: update UI copy, window titles, icons, installer metadata, and data paths. Do not globally rename internal IPC channels (`netcatty:*`), internal symbols, or unrelated upstream tests.
3. **Merge stable upstream release tags with `git merge` (never `git rebase`)** to preserve public GPLv3 history and keep conflict resolution to a single pass.

## Standard Upstream Merge SOP

```bash
# 1. Fetch new upstream release tags
git fetch upstream --tags

# 2. Branch from main
git checkout main
git checkout -b merge/upstream-vX.Y.Z

# 3. Merge the target upstream tag
git merge vX.Y.Z
```

4. **Resolve conflicts by category**:
   - **High-priority hook files** (review line by line to preserve OrbitSSH wiring):
     - `electron/main.cjs`
     - `electron/main/registerBridges.cjs`
     - `electron/bridges/cloudSyncBridge.cjs`
     - `electron/bridges/appLockRuntimeBridge.cjs`
     - `infrastructure/services/adapters/WebDAVAdapter.ts`
     - `infrastructure/services/adapters/index.ts`
     - `package.json` & `electron-builder.config.cjs`
   - **i18n / UI strings**: accept upstream additions and keep user-visible product branding as `OrbitSSH`.

5. **Run the OrbitSSH verification suite and build**:

```bash
npm run verify:orbit
npm run build
```

6. **Finish release**:
   - Merge `merge/upstream-vX.Y.Z` back into `main`.
   - Bump OrbitSSH version, note the merged upstream tag in `CHANGELOG.md`, tag `v0.0.x`, and push to `origin` along with corresponding source for GPLv3 compliance.
