# Android emergency sync: staging and release checklist

Emergency sync is separate from the existing complete Orbit Cloud backup.
Standard builds keep it off until a compatible service is deployed. Do not
enable the production service or publish a build pinned to a test issuer.

## Release gates

- Deploy the reviewed server routes to an isolated environment first. The
  personal and team server switches are independent and default off. Configure
  a dedicated team issuer outside source control; ship only its verified P-256
  public SPKI, in unpadded Base64url. Never ship its private component.
- The desktop gate is `ORBIT_MOBILE_EMERGENCY=1`. The Android build gate is
  `-PorbitEmergencyCloud=true`; for team sync also supply the verified public
  pin through `-PorbitEmergencyTeamIssuerSpki=<public SPKI>`. Production
  clients use the fixed service origin, do not follow redirects for emergency
  operations, and do not try the legacy backup when a new endpoint is absent.
- Before release, use staging/test accounts to test Android OS Keystore on a
  real device and test the app in a real desktop window. A debug APK armed
  with a synthetic test issuer is not a distributable production build.
- Confirm desktop MFA and management, Android pairing and display, device
  removal, lock and alternate workspace, cloud outage, token expiration, and
  revocation after issuing but before using a team challenge. Disable both
  emergency switches if rollout must be stopped; existing backups or vault
  administration should not change.

## Personal host workflow

The primary, unlocked desktop user reads current publishing status, selects
eligible direct SSH hosts, and generates an independent emergency recovery
passphrase. Desktop encrypts only the selected host metadata; cloud stores
ciphertext. The desktop user then enters the public challenge shown by Android,
and enters the desktop's short-lived, one-time pairing code back on the same
phone. The unlocked phone uses the read grant to obtain the encrypted metadata
and the recovery passphrase to decrypt it. Connecting to a personal host still
uses separately supplied SSH authentication and the existing host identity
verification; it does not turn synchronized rows into saved local hosts.

## Team host workflow

From the unlocked primary Android workspace, generate the team device pairing
package. This contains device-only decryption material, so transfer it only
to the trusted team manager, never via a group chat or by pasting it to the
server. Desktop manager chooses an accepted team member, selects hosts by
entering independently verified SSH SHA256 fingerprints, then publishes.
Android imports the receipt, authenticates the service's issuer, device proof,
and the signed lease, then decrypts the authorized projection locally.
As long as it is shown in the foreground, Android revalidates at most once
per minute. Lock/background/scope change or a failed authorization clears the
displayed team data. Revocation blocks further online reads; it cannot recall
what was previously seen. The team phone view is read-only inventory: no
membership administration, team credentials, or team SSH authority.

[Personal wire](orbit-emergency-host-snapshot-v1.md) · [Team policy](android-team-emergency-contract.md)
