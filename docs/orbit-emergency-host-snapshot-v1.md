# Android emergency hosts v1

Status: desktop publisher, Android pairing/reader, and isolated end-to-end
wire checks are implemented behind release gates. The compatible private
backend is staged but not enabled on the production service. Existing vault
formats and backup behavior are unchanged. See the
[release checklist](android-emergency-sync-staging.md).

## Client-side production

1. Require an explicitly initiated export, in the current unlocked primary
   personal workspace. Use trusted state, not a caller-provided flag, to enforce
   this at the invocation and delivery boundaries. Recheck that the same
   workspace is still primary and unlocked after encryption and before export.
2. Present the user with the exact selected personal hosts. Derive provenance from
   the actual store; exclude shared/team views, temporary hosts, and everything
   in the alternate workspace. Resolve SSH protocol, group defaults, global
   proxy and jump rules before determining whether a host is directly reachable.
   `domain/groupConfig.ts` (`resolveGroupDefaults`, `applyGroupDefaults`) and
   `domain/terminalHostResolution.ts` are the current desktop reference for that
   wiring. Unknown routes are ineligible. Do not silently turn a jump/proxy
   endpoint into a direct one. Shapes passed to the encoder are assertions by
   this trusted call site, not a substitute for implementing these checks.
3. The selected host must have a usable effective username, address and port.
   Warn that saved authentication, environment/scripts, and host fingerprints
   are not transferred; Android will authenticate independently, including
   ordinary first-use fingerprint confirmation. Preview blocked selections
   without transparently reducing an export. Do not publish an empty export as
   an implicit delete.
4. Encrypt locally with a distinct, high-entropy emergency recovery passphrase
   (ideally generated from at least 128 random bits); never use a short PIN,
   ordinary Orbit Cloud account sign-in, full vault master password, or app-lock
   password as an implicit fallback. Reject blank or overly weak choices in the
   UI. Do not upload, log, or persist the passphrase or decrypted snapshot. The
   standalone encoder validates inputs and does not itself prompt or store data.

## Wire format

Outer JSON object contains exactly `version`, `kdf`, `iterations`, `salt`, `iv`,
`ciphertext`. Maximum serialized size: 512 KiB. Version `1`, KDF
`PBKDF2-HMAC-SHA256`, iterations `600000`. Decode `salt`, `iv`, and `ciphertext`
from standard padded Base64. Each export creates fresh random 32-byte salt and
12-byte IV. Derive a 256-bit key from the exact UTF-8 recovery passphrase (no
normalization). Encrypt UTF-8 inner JSON using AES-256-GCM, 16-byte tag appended
at the end of the ciphertext. AAD is exactly UTF-8 `OrbitSSH Android emergency
hosts v1` (a single string, with an ordinary space before `hosts`). Reject
unknown versions, malformed lengths, unsupported KDF, and authentication failure.

Inner JSON is `{ "version": 1, "hosts": [...] }` with at most 250 records, each
allowlisted to `id`, `label`, `hostname`, `port`, `username`. Unique IDs and
strict connection metadata are required. No SSH keys, passwords, OTP seeds,
known-host pins, snippets, scripts, forwarding, team or proxy configuration is
included. `domain/orbitEmergencyHostSnapshot.ts` is the producer reference;
The Android decoder validates the exact schema and treats rows as inventory, not permission to connect.
The envelope is format-authenticated, not account-bound by its v1 AAD. Do not
claim replay protection or backend authorization from encryption; the service
must enforce ownership, revision and grant semantics separately.

## Proposed server contract (requires Orbit Cloud backend)

The public desktop repository only contains the client transports to the existing
Orbit Cloud, including `/api/sync/desktop/v1/vault`. That endpoint is for the full
vault and must not be used for this snapshot. No new routes or backend migration
are shipped in this public repository; service changes live in the private backend.

- A separate per-personal-account resource, for example
  `/api/sync/mobile/v1/personal-hosts`, holds at most one opaque encrypted object with
  a strong revision/ETag. No server-side recovery key or passphrase is stored.
  Validate body size and outer structure before commit. Enforce account partition
  on insert, read, delete, token issuance and account cleanup.
- `HEAD`/`GET` may be authorized to an explicitly enrolled Android device using
  a short-lived, separately issued `orbit.emergency.read` credential. The issuer
  and middleware must restrict its audience and scope to *this personal
  snapshot only*. A dedicated restricted credential cannot call normal account,
  full backup, team or write/delete endpoints. A revoked/expired device must fail
  closed. Send `Cache-Control: private, no-store`; don't log bearer/snapshot data.
- Prefer external-browser native-app authorization code with PKCE S256 and verified
  redirects, not a general user password or full-account bearer passed to the
  emergency screen. If short-lived codes/QR are offered, make them single-use,
  explicit, account- and device-bound, and never embed the read token or recovery
  passphrase. Store any renewable credential using Android Keystore protections,
  and support separate device revocation. Sender-constrained auth (e.g. DPoP)
  is a possible strengthening, not a substitute for scope controls.
- Desktop `PUT`/`DELETE` need a distinct account-authorized write path and
  explicit publish/replace/delete through the verified primary desktop state.
  Use `If-None-Match: *` for creation or `If-Match` against the object revision
  for replacement and deletion. Treat stale revisions as conflicts, not retry
  permission to overwrite. Ship no automatic uploads and do not attach the new
  object to current full-vault protection/purge flows by default. Account-level
  deletion and explicit emergency-snapshot deletion/revocation need specifically
  defined backend lifecycle behavior.

Native app authorization guidance: [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252),
[PKCE](https://www.rfc-editor.org/rfc/rfc7636),
[DPoP](https://www.rfc-editor.org/rfc/rfc9449).

Android must cancel pending work and discard results on lock, account or
workspace change. Never mount the production page or create a transport in the
alternate workspace. Do not merge cloud rows into the local writable host list.
See [team policy](android-team-emergency-contract.md) for the separate team scope.
