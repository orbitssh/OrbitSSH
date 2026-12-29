# OrbitSSH Privacy Policy

Effective date: December 24, 2026

This policy applies to the OrbitSSH desktop application distributed through
the official OrbitSSH GitHub repository. It does not cover third-party
websites, services, plugins, command-line agents, or servers that you choose to
use with OrbitSSH.

## Summary

Local connections do not require an Orbit Cloud account. Optional Orbit Cloud
features use a service operated by OrbitSSH. See [the service notice](https://orbitssh.com/privacy.html)
for account, subscription, payment and data deletion information.

OrbitSSH stores application data on your device by default. It connects to
external services only when required for a feature you use, including update
checks, remote connections, cloud sync, AI providers, and user-installed or
user-configured integrations.

## Data stored on your device

Depending on the features you use, OrbitSSH may store:

- hosts, groups, usernames, notes, snippets, terminal settings, and workspace
  state;
- passwords, private keys, passphrases, access tokens, and provider
  credentials;
- terminal, file-transfer, editor, and AI conversation state;
- preferences, update settings, permission decisions, and local diagnostic
  information.

Sensitive fields are protected using operating-system-backed storage where it
is available in the packaged desktop application. You remain responsible for
protecting your device, operating-system account, exported backups, and any
unencrypted files that you create or export.

You can remove local OrbitSSH data by deleting it in the application or by
uninstalling OrbitSSH and removing its application-data directory. Data kept
by a third-party service must be removed through that service.

## Network connections and third parties

The following features can exchange information with Orbit Cloud or third parties.

- **Updates:** OrbitSSH may contact GitHub to check for and download official
  releases. GitHub receives normal connection information such as your IP
  address and request metadata.
- **Remote access and file transfer:** When you connect through SSH, Telnet,
  serial, Mosh, SFTP, SCP, port forwarding, or related tools, connection data,
  terminal input and output, authentication data, and transferred files are
  exchanged with the destination systems that you select. Enabling backups or team sharing may include encrypted credentials.
- **Orbit Cloud:** Signing in exchanges authentication and session information.
  The service processes email, subscription, usage and billing metadata.
  Personal backups and team vaults are encrypted on the device. The service
  processes ciphertext, revision, size, timestamps, team names, membership
  and roles. Members with access can retain copies of data they received.
- **Backup protection:** Configuring a cloud action registers a random local
  installation ID, the chosen action and duration. The server stores ticket
  hashes and execution receipts. Pending requests are saved locally and
  retried after reconnecting. A local action while offline does not confirm
  a cloud change. Hiding data differs from deleting a live backup.
- **Orbit Cloud AI:** If selected, requests and related context go through
  Orbit Cloud to the model service. The chat sidebar sends the current
  prompt and explicitly attached selections or screenshot only. It does not
  send chat history or give the model terminal tools. Screenshots are blocked
  while AI privacy filtering is enabled. Usage may be metered. When AI privacy
  filtering is enabled, supported sensitive patterns are redacted locally before
  transmission. Automated filtering cannot recognize every possible secret.
- **AI and agent features:** If you configure or use an AI provider or coding
  agent, prompts, conversation content, selected terminal or workspace
  context, tool inputs and outputs, and related request metadata may be sent to
  that provider. The exact data and retention rules are controlled by the
  provider and your provider account or configuration.
- **Plugins and custom endpoints:** User-installed plugins, custom AI
  endpoints, proxy servers, WebDAV servers, S3-compatible services, and other
  integrations may process data under their own policies.

Third-party services have separate operators. Review their
privacy policies and terms before enabling the corresponding feature.

## Diagnostics and support

OrbitSSH does not automatically upload application logs or crash reports to
the maintainers. If you attach logs, screenshots, configuration, or other
diagnostic material to a GitHub issue, discussion, or support request, that
information is shared by your choice and is governed by the service through
which you submit it. Remove passwords, private keys, access tokens, host
details, and other secrets before sharing diagnostic material.

## Changes to this policy

Material changes to this policy will be published in the OrbitSSH repository.
The effective date at the top of this document identifies the current version.

## Contact

For privacy questions or account data requests, email [cs@orbitssh.com](mailto:cs@orbitssh.com).
Do not include passwords, API keys or private keys.
