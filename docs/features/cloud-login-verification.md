# Cloud account login verification

Windows, macOS and Linux use the same Electron login client. Only the Cloud backend decides when verification is required. The client does not count failures locally. Existing MFA is a separate, subsequent step. Local app unlock and SSH/RDP server authentication do not use this flow.

When the Cloud account login endpoint returns HTTP 403 with `code: "captcha_required"`, the app displays **Open verification page**. Complete the human check in the system browser, return to OrbitSSH, and select **Sign in**. The client checks the status only on that explicit attempt: opening or completing the browser page alone cannot sign in. First-time Teams identity creation uses the same service contract; return and enter your account password again to unlock. Wrong credentials remain wrong even after the check.

## Service contract

- `POST /api/auth/login` accepts the existing login body and, only on a verified retry, `captchaProof: {challengeId, pollToken}`.
- The 403 response includes `captcha: {challengeId, pollToken, challengeUrl, expiresAt, siteKey}`. The ID is a lowercase UUID v4, the private polling token is 43 URL-safe characters, and the deadline is Unix milliseconds. The server issues a maximum ten-minute lifetime.
- `POST /api/auth/login/captcha/poll` takes the ID and polling token in its JSON body. Only `pending` and `ready` are valid status values. HTTP 400/410 requires a fresh challenge. Polling cannot issue a session or create an identity.
- The dedicated Orbit Cloud client currently uses its fixed official service origin (`https://orbitssh.com`). A separately configured generic WebDAV provider is not an alternate Cloud sign-in endpoint. Only the exact HTTPS service-origin URL `/login-verification.html#<challengeId>` can be opened externally. Never put passwords, account names, auth keys or polling tokens in this URL. The main process holds the private challenge in memory for the initiating renderer. Lock, navigation, sign-out, cancellation or expiry invalidates local access to it. Any ensuing MFA challenge must belong to the same trusted, unlocked top-level window; pending login and MFA sessions are discarded or revoked when that window is closed or locked. No embedded vendor page, automatic credential retries, CAPTCHA-solving integration, or alternate authentication route.
- Roll out client support before enabling mandatory checks on the server. Older clients remain unable to sign in after the server requires a challenge; users should upgrade. The backend must enforce the challenge before checking a gated password even when an outdated client omits the proof.

When creating a new team, a service response of HTTP 403 with `EMAIL_VERIFICATION_REQUIRED` opens no mail or verification automatically. A separately labeled button takes the user to the Cloud account security panel, where a user-initiated verification email requires its own human check. Existing team access is unaffected.

## Mock-only checks

Run `node --test electron/bridges/orbitCloudHumanLogin.test.cjs electron/bridges/orbitCloudAuth.test.cjs electron/bridges/orbitTeams.test.cjs electron/bridges/orbitTeamsHumanLogin.test.cjs` and `node --import tsx --test components/cloud-sync/OrbitCloudLoginDialog.test.tsx`. No live provider or real account is needed. New tests generate all credential-shaped values in memory and use reserved invalid example domains.
