# Android team emergency inventory: proposed contract

**Status: compatible backend and clients are implemented in staging, not enabled
in production.** Scope is signed, per-device, display-only team inventory.
No team SSH credentials, terminal, SFTP, invitation or membership operations
are available via this Android feature. See the
[release checklist](android-emergency-sync-staging.md).

## Why the existing desktop contract does not qualify

| Desktop surface | Behavior in the main-process bridge |
| --- | --- |
| `GET /api/teams` | Lists teams in the account's current Orbit Cloud session, not per-device emergency grants. |
| `GET /api/teams/{teamId}/keys` | Owner/admin/member/viewer receive a key for team vault metadata; non-viewers may also receive a distinct credential key. The team key is not scoped to selected hosts. |
| `GET /api/teams/{teamId}/vault` | Carries a version and the whole vault ciphertext. Even a viewer receives access to the full outer document, which can contain hosts, identities, keys, snippets and known hosts. Modern credentials are separately sealed, but the bridge supports legacy vaults without that protection. Android must neither fetch nor decrypt this document for emergency use. |
| Host list / open host | Desktop list returns id, label, address, username, port and protocol; it does not return an administrator-attested SSH host fingerprint. Desktop denies open-host to viewers; users with the credential key are on the ordinary SSH path, not a remote read-only account. |

Sources: [desktop team request and permissions](../electron/bridges/orbitTeams.cjs),
[desktop vault and credential formats](../electron/bridges/orbitTeamVault.cjs),
[desktop team roles](../domain/orbitTeams.ts). This is client-source evidence,
not an audit of the deployed backend. Do not test access with a real account to
fill the gap, reuse the broad desktop bearer, use a dedicated viewer account
as a shortcut, or ask for the user's Orbit Cloud password just to read inventory.

## Minimum separate production contract

1. On desktop, an authorized team owner/admin chooses exactly which hosts an
   Android device may see and explicitly opts in to sharing their limited
   metadata. The backend checks admin permissions and active team state,
   individually audits grants/revocations without logging addresses or
   credentials, and binds the grant to a device key. Existing join or invitation
   semantics do not grant this scope automatically; Android has no team
   invitation or permissions management. How to approve/provision that device,
   including the use or not of a one-time code, is separate from sync.
2. Only a dedicated device-authenticated read scope
   (`team.emergency.metadata.read`) can retrieve one projection. It can't
   read legacy team keys/vault, mutate a host, enumerate users, manage
   invitations, connect, or request a credential. The server responds only
   with the authorized team's per-grant host subset, not a document to filter
   later. It must enforce device proof, expiration, current authorization and
   revocation on every online request. Default is no grant. Use TLS, no
   redirects, no caching at intermediaries, and no request/response payload
   logs. A failed or unsupported endpoint has no legacy fallback.
3. Bind the verified issuer, request nonce, fresh signed server time,
   device key, team, grant, schema, numeric increasing revision and lease to
   the signed response. Declare a specific signature format, key distribution,
   rotation, strict parser behavior (including duplicate key rejection) and
   response limits before integration. The module accepts only the candidate
   that an actual cryptographic verifier authenticates. Use a new monotonic
   revision for each signed renewal, including when host data is unchanged.
4. The decoded v1 manifest accepts exactly `schema`, `scope`, `teamId`,
   `grantId`, `deviceKeyId`, `revision`, `issuedAtMs`, `offlineUntilMs`,
   and `hosts`. Each entry has only an opaque `id`, `label`, `address`,
   `port` and administrator-verified canonical OpenSSH SHA-256
   `sshFingerprintSha256`. There are no usernames, passwords, private keys,
   arbitrary notes, login commands, tokens or credential containers. Desktop
   must explicitly verify the fingerprint before publishing; there is no
   Android TOFU/bypass. Fingerprints here are display-only and authorize no
   connection. Do not upload the already end-to-end encrypted team vault's
   data in plaintext to the service without separate explicit opt-in and
   disclosure that the service can see the projection. If the product
   promises end-to-end confidentiality, design and review per-device
   encryption for the projection before launch.

## Local lifecycle after production integration

- Only an explicitly opened primary workspace can ask the transport for a
  refresh; the alternate workspace and locked states have no route, cache,
  connection or background refresh. Give emergency projections their own
  Keystore-encrypted, no-backup storage, distinct from each local workspace.
  Keep a protected high-water revision and revocation tombstone per binding.
- The offline window is bounded to four hours from the signed issuance time.
  Use the authenticated server time and an elapsed clock anchored no later than
  request start. Require a trustworthy same-boot marker; after reboot, missing
  marker, clock regression or expiry, require online validation instead of
  extending the lease with device wall time. Offline mode is metadata display,
  not a team connection. Process relaunch does not reset expiry.
- Revocation blocks further requests server-side. On confirmed denial or
  revocation, purge/hide the projection, invalidate its epoch, discard
  outstanding results, and retain the tombstone until a distinct grant is
  authorized. A transport error is not a revocation; it can leave a previous
  valid lease visible until expiry, marked offline. Offline devices cannot
  learn of revocation until they reconnect or the signed lease expires.
  Lock, backgrounding, workspace changes and expiry must immediately hide
  already rendered rows, not merely guard the next read.
- A future real remote read-only feature requires a separate, server-enforced
  identity and narrow ACLs, no terminal/forwarding/write capability and
  short-lived online authorization. It is not part of the projection. Never
  convert a team metadata entry into a personal saved or connectable host.

## Verification boundary

`TeamEmergencyProjectionTest` covers the pure Kotlin intake and visibility
policy with synthetic verifier responses. These tests do not prove server
authorization, production signatures, real Android clock/Keystore behavior,
UI lifecycle, revocation delivery, or transport. Those are release blockers,
along with endpoint verification, not implied by the parser and policy tests.
