# Security and privacy

Use LinkNix only with your own account on a network where you are authorized to automate sign-in. Confirm the portal with the network operator before saving credentials. Prefer HTTPS with a valid certificate.

## What leaves the device

| Destination | Data and purpose |
| --- | --- |
| `https://www.gstatic.com/generate_204` | Primary internet check |
| `https://detectportal.firefox.com/success.txt` | Secondary internet check if the first is slow or fails |
| `http://detectportal.brave-http-only.com/` | Captive redirect check after failed internet probes |
| Your configured portal | A reachability check, the login page, and on a qualifying attempt the form submission with your credentials |
| Local native host, if enabled | Route or portal checks, then credentials through the local messaging pipe during a login request |

Public probes carry no portal credentials. Endpoint operators can observe connection metadata such as IP address and request timing. The popup checks connectivity when opened and while visible. The extension has no LinkNix telemetry server. System DNS can resolve public hosts over a different network from the selected Ethernet path.

**HTTP is unencrypted.** A party on the network could read the password or change the login page. Adapter and next-hop checks help identify a network but cannot establish the identity of an HTTP server. Treat the portal and any scripts it serves as trusted code when using browser mode.

## Data on disk

- The browser stores credentials and settings under `chrome.storage.local` with access limited to trusted extension contexts. The extension does not use browser sync or encrypt the password separately. Someone with access to your browser profile may be able to recover it.
- The native installer stores the full URL, adapter identity and next-hop information locally. A URL can contain sensitive query parameters. Use a stable URL without secrets. The helper does not save your username or password.
- Disabling monitoring retains settings. Remove the extension and separately [remove the optional helper](docs/SETUP.md#update-or-remove) when retiring the device.

## Permissions

| Permission | Why it is needed |
| --- | --- |
| `storage` | Settings, saved login, timestamps and attempt state |
| `alarms` and `offscreen` | Scheduling, background checks and verification |
| `scripting` | Temporarily register the portal form script when opening a managed tab |
| `declarativeNetRequest` | Restrict requests and add a content security policy in the managed tab |
| Three fixed hosts | Connectivity and redirect probes listed above |
| Optional HTTP or HTTPS host access | Save requests the configured scheme and host. Browser grants span ports. The extension checks the exact origin at submission. |
| Optional `nativeMessaging` | Talk to the Brave helper for separate Ethernet login and route diagnosis |

The packaged extension compares runtime files to a local SHA-256 table. This detects accidental changes. Someone able to replace the verifier and its table could change both. The table does not cover the installed native host. Editable source mode skips the table check. Review any unpacked extension and native installer before use.

## Reporting a problem

For a security issue, use **Security → Report a vulnerability** if available. If private reporting is unavailable, open a minimal issue asking the maintainer for a private channel. Keep exploit details, real portal HTML, URLs, passwords, cookies, extension storage, adapter addresses and unredacted logs out of public issues.
