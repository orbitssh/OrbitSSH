# OrbitSSH Code Signing and Release Policy

## Official artifacts

- Source repository: [orbitssh/OrbitSSH](https://github.com/orbitssh/OrbitSSH)
- Release downloads: [OrbitSSH GitHub Releases](https://github.com/orbitssh/OrbitSSH/releases)
- Platform packaging scripts do not publish a release by themselves.
- The project derives from open-source Netcatty. Upstream project information
  and attribution are listed in [NOTICE.md](NOTICE.md); upstream signing
  arrangements do not imply approval or certification of OrbitSSH.

## Signing status and local testing

- **macOS production:** the public release workflow runs a distinct
  Developer ID signing and Apple notarization path. It requires its configured
  signing/notarization credentials and verifies the resulting distribution
  before publication. A test artifact is not a verified production release.
- **macOS test builds:** the local `pack:mac:test`, `pack:mac-arm64:test` and
  `pack:mac-x64:test` commands explicitly select ad-hoc signing without Apple
  notarization. They are intended for local testing and must not be represented
  as Developer ID-signed or notarized distributions.
- **Windows:** the current package workflow does not configure publisher code
  signing. Test or release artifacts may be unsigned; OrbitSSH does not claim
  an approved SignPath certificate or signing affiliation based on upstream
  arrangements. Users should obtain artifacts from the official release page
  and verify available checksums and signatures before installing.
- **Linux:** use packages for the matching architecture from the official
  releases. Binary compatibility and checksum/signature verification are
  separate from Windows/macOS publisher signing.

Separate test builds from production releases. Do not publish unofficial
artifacts under a production update channel or disable operating-system
security checks to distribute them.

## Maintenance and key protection

Production signing and release changes require maintainer review. Signing
credentials belong in protected secret storage, never in the repository,
logs, issue reports, or chat. The source revision and artifact provenance
must be checked before approving a production signing request. Third-party
binaries retain their own signatures and licenses; no upstream certificate
is assumed to cover them.

If a release workflow, artifact, signing credential or maintainer account
may be compromised, pause publication, investigate, rotate or revoke
affected credentials through the appropriate service, and replace affected
artifacts only after verification.

See [PRIVACY.md](PRIVACY.md) for the OrbitSSH privacy policy.
