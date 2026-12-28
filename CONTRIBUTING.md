# Contributing to OrbitSSH

Thank you for your interest in contributing to OrbitSSH — an AI-powered SSH client, SFTP browser, and terminal manager built with Electron, React, and xterm.js.

Please read this guide before submitting issues or pull requests.

## Code of Conduct

This project follows the [Contributor Covenant Code of Conduct](./CODE_OF_CONDUCT.md). By participating, you agree to uphold this standard.

## Ways to Contribute

- Report bugs via [GitHub Issues](https://github.com/orbitssh/OrbitSSH/issues)
- Suggest features or improvements
- Fix bugs or implement features listed in Issues
- Improve documentation

## Reporting Issues

Issues that do not follow the required format are closed automatically by the
issue-format bot.

- **Title prefix (required):** start with `[Bug]`, `[Feature]`, or `[Other]`,
  then a short summary of at least 4 characters.
  Example: `[Bug] SFTP upload fails on Windows`
- **Template (required):** open from
  [New Issue](https://github.com/orbitssh/OrbitSSH/issues/new/choose) and pick
  **Bug Report** or **Feature Request**. Fill every required field. Blank
  issues are disabled (`blank_issues_enabled: false`).
- **Templates live in**
  [`.github/ISSUE_TEMPLATE/`](https://github.com/orbitssh/OrbitSSH/tree/main/.github/ISSUE_TEMPLATE).
- Questions and open-ended discussion belong in
  [GitHub Discussions](https://github.com/orbitssh/OrbitSSH/discussions), not Issues.

If you open an issue via the API or `gh`, you must still use a valid title
prefix and a body that matches the Bug Report or Feature Request template
structure (required headings such as "Steps to reproduce" or
"Problem / pain point").

## Development Setup

**Prerequisites:** Node.js 22.13 or later in the 22.x line, or Node.js 24
or later, and npm. Node.js 22.0–22.12 and 23.x are not supported by the
locked build/test dependencies. Install native build tools for the platform:

- **macOS:** Xcode Command Line Tools and a native-architecture Node installation
  (Apple Silicon or Intel). A Developer ID certificate and notarization credentials
  are required only for the signed production release path.
- **Windows:** Visual Studio Build Tools with Desktop development with C++ and
  the Windows SDK, plus Python for native npm modules. Use the matching MSVC
  developer prompt. Official Windows packaging currently targets x64.
- **Linux:** Python 3, a C/C++ toolchain capable of C++20, make, and distribution
  packaging tools for the chosen package type. Use matching host/target
  architecture and a supported distribution. DEB requires dpkg tools; RPM
  requires rpmbuild; pacman archives require bsdtar. Native modules must match
  Electron's ABI and the intended Linux GLIBC baseline.

```bash
# Clone the repository
git clone https://github.com/orbitssh/OrbitSSH.git
cd OrbitSSH

# Install dependencies
npm ci

# Start in development mode (Vite + Electron)
npm run dev
```

## Build & Package

```bash
npm run build               # Build the frontend and bundled runtime
npm run pack                # Package for current platform and architecture
npm run pack:mac:test       # Local macOS ad-hoc test package for native architecture
npm run pack:mac-arm64:test # Local Apple Silicon DMG + ZIP
npm run pack:mac-x64:test   # Local Intel DMG + ZIP
npm run pack:mac            # Both macOS architectures; release path uses signing credentials
npm run pack:win-x64        # Windows x64 NSIS installer, portable EXE, and ZIP
npm run pack:linux-x64      # Linux x64 AppImage, DEB, RPM, and pacman
npm run pack:linux-arm64    # Linux ARM64 AppImage, DEB, RPM, and pacman
```

Package outputs are written to `release/`. The explicit macOS test commands
use a temporary ad-hoc signature and do not notarize or publish artifacts.
They are for local testing, not a substitute for signed releases. The
production release path is described in [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md).
For Windows ARM64, `pack:win` attempts both architectures, but ARM64 is
experimental and must not be treated as an officially validated release.
For Linux, `pack:linux` builds for the current architecture; use the
architecture-specific command for reproducibility. Newer distribution builds
are not a guarantee of compatibility with older GLIBC versions. On Linux
the installed desktop entry is now `com.orbitssh.desktop.desktop`, matching
Electron's reverse-DNS application ID for Wayland and desktop portals. Existing
dock/taskbar favorites using the old `orbitssh.desktop` may need to be re-pinned
after upgrading. The executable remains `orbitssh`. Raw AppImage desktop
integration is managed by the host's AppImage integration tool; validate its
installed filename and GNOME portal shortcuts on a real desktop.

Windows system notifications are normally verified using the installed NSIS
application with its Start Menu shortcut, not the portable EXE or ZIP. macOS
ad-hoc builds and Windows portable/unsigned builds may not provide all native
notification behavior; test notification delivery with the actual installed
application and system permission settings.

These commands do not publish a release. Do not run GitHub packaging workflows
without the maintainer's approval; source-level checks and local tests can be
run separately.

## Linting and Tests

```bash
npm run lint           # Run ESLint
npm test               # Run the test suite
```

## Pull Request Process

1. Fork the repository.
2. Create a feature branch:
   ```bash
   git checkout -b feature/your-feature-name
   ```
3. Make your changes, following the existing project style.
4. Commit with a clear message:
   ```bash
   git commit -m 'feat: add amazing feature'
   ```
5. Push the branch and open a Pull Request against `main`. Use the checklist in
   [`.github/PULL_REQUEST_TEMPLATE.md`](https://github.com/orbitssh/OrbitSSH/blob/main/.github/PULL_REQUEST_TEMPLATE.md).
6. Run `npm run lint` and `npm test` before requesting review.
7. If you changed the capability catalog, run `npm run generate:capability-tools`
   and commit any generated updates.
8. Ensure all CI checks pass before requesting review.

## Commit Message Convention

We recommend following [Conventional Commits](https://www.conventionalcommits.org/):

- `feat:` — new feature
- `fix:` — bug fix
- `docs:` — documentation only
- `refactor:` — code change without feature or fix
- `chore:` — build process or tooling changes

## Architecture & Coding Guidelines

OrbitSSH is organized around three layers:

- Domain logic in `domain/`
- Application state in `application/state/`
- UI components in `components/`

Keep side effects in application or infrastructure code, avoid direct
`localStorage` or network calls from components, and update relevant
documentation when behavior changes.

## License

By contributing, you agree that your contributions will be licensed under the [GPL-3.0-or-later License](./LICENSE). OrbitSSH is based on the open-source Netcatty project; see [NOTICE.md](NOTICE.md) for attribution.
