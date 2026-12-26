# How LinkNix works

[Overview](../README.md) · [Setup](SETUP.md) · [Data and permissions](../SECURITY.md)

LinkNix has two local components. A Manifest V3 extension coordinates sign-in and keeps settings in the browser. An optional native program gives Brave access to a specific Ethernet adapter. There is no LinkNix account service or application server.

## Components

```mermaid
flowchart TD
    UI["Settings and popup"] --> SW["Service worker · background.js"]
    UI -->|Route request| Bridge["Native messaging · lan.js"]
    SW <--> Store[("Local and session storage")]
    Alarm["Startup and alarms"] --> SW
    SW <--> Monitor["Offscreen document and worker"]
    Monitor --> Checks["Connectivity checks · core.js"]
    SW --> Checks
    SW --> Integrity["Runtime file checks"]
    SW -->|Browser sign-in| Tab["Inactive tab · launch.js and portal.js"]
    SW -->|Wired status or login| Bridge
    Bridge --> Launcher["Brave host launcher"]
    Launcher --> Host["Python helper · lan_host.py"]
    Host -->|Adapter-bound checks| Net["Connectivity endpoints"]
    Checks --> Net
    Checks -->|Read-only check| Portal["Approved portal"]
    Tab -->|Same-origin form| Portal
    Host -->|Bound GET and POST| Portal
```

| Entry point | Responsibility |
| --- | --- |
| `options.js` and `popup.js` | Configure one portal, request permissions, report browser connectivity and display the latest verified sign-in. |
| `background.js` | Serialize events, restore session state, enforce the schedule, coordinate retries and manage the portal tab. |
| `core.js` | Normalize URLs and settings, compute the IST schedule and classify connectivity. |
| `offscreen.js` and `monitor-worker.js` | Run non-overlapping check cycles and forward changed results to the service worker. |
| `launch.js` and `portal.js` | Identify the managed tab, observe form readiness and request credentials for one approved submission. |
| `lan.js` | Send route, status or login messages to `com.rio.wired_portal`. |
| `mac-helper/lan_host.py` | Shared macOS and Windows network checks, interface binding and static form handling. |
| `integrity.js` and `build_release.py` | Generate and verify the packaged runtime file digests. |

## Browser sign-in

```mermaid
sequenceDiagram
    participant M as Monitor
    participant W as Service worker
    participant T as Managed tab
    participant P as Approved portal
    M->>M: Check HTTPS access
    alt Internet reachable
        M-->>W: Online
    else Both checks failed
        M->>P: Check exact URL without credentials
        M->>M: Check captive redirect
        alt Portal needs authentication
            M-->>W: Portal detected
            W->>W: Check permissions, holds and file integrity
            W->>T: Open inactive tab with temporary request rules
            T->>P: Load page
            T->>W: Request one submission for validated form
            W->>W: Recheck tab, origin, time and destination
            W-->>T: Saved login
            T->>P: Submit same-origin POST
            W->>M: Verify internet access
            M-->>W: Result
            W->>T: Close tab on completion or timeout
        else Ordinary outage or unknown portal
            M-->>W: Remain offline without a login attempt
        end
    end
```

- The first probe expects HTTP 204 from Google. On failure or after about 170 ms a second probe looks for a small success response from Mozilla. An individual browser request has a 950 ms timeout. The first valid internet response wins.
- After both fail, a separate HTTP redirect check runs alongside a read-only request to the exact saved portal URL. The portal must serve HTML. A portal HTTP 511 or an observed redirect to its approved origin can trigger a login. Direct mode can also proceed without a redirect, subject to the form checks. A detected foreign redirect does not qualify for direct mode.
- A temporary extension page identifies the managed tab before navigation. Session rules restrict requests in that tab. The service worker checks the top frame, tab ID, origin including port, current attempt and submission destination. A content script observes delayed HTML forms. It rejects ambiguous matches, unsupported challenges and cross-origin actions.
- A browser attempt has a 75-second deadline, shortened at the end of a scheduled window. Successful access records a timestamp. A failed automatic attempt in anytime mode pauses further automatic submissions for the outage. Explicit rejection requires corrected credentials. Scheduled mode tracks a spent window.

## Wired sign-in

Brave starts a per-user native host on demand. macOS uses a shell launcher. Windows compiles `win-installer/launcher.cs` locally to pass binary streams to an isolated Python process. Messages are length-prefixed JSON. The launcher gets no password on its command line.

1. The installer saves an approved adapter, its hardware address, the wired next hop and the complete portal URL. It restricts the native host registration to one extension ID.
2. A `route` message requests a display label. A `status` message checks the approved LAN without a password. The helper binds sockets to the selected interface and IPv4 source, using `IP_BOUND_IF` on macOS or `IP_UNICAST_IF` on Windows. Public endpoint name resolution can still follow system DNS.
3. If the wired connection already has internet access, no portal login is attempted. Otherwise the helper verifies the next hop and parses the static form. The helper rejects scripts, cookies set by the form page, unsupported inputs, cross-origin submissions and challenges.
4. After a qualifying status and the extension's integrity check, a separate `login` request carries the saved credentials. The helper checks the adapter, route and internet state again before the POST. It does not follow POST redirects. A fresh wired HTTPS check confirms success. Pending submissions can be verified on a later check.

**Fallback boundary.** A missing helper or missing permission before submission can switch the extension to ordinary browser mode when there is no active wired hold. That traffic can use Wi-Fi. An unapproved network, a rejection or an uncertain wired submission does not trigger an immediate second POST through the browser. The helper itself always binds its portal traffic to Ethernet.

## Timing and persistence

The fast monitor uses an offscreen document and a dedicated worker. It targets one second per cycle, starting the next cycle after the previous one finishes. A 30-second alarm provides a slower path and triggers independent wired checks. A transition from online to offline may start a wired check sooner. Browser suspension and sleep can delay all of these events.

Browser local storage holds settings, credentials, theme, timestamps and some retry state. Session storage holds the active attempt, status and wired holds. The popup reports browser reachability independently from the OS route. A verified Ethernet timestamp takes precedence over a browser-only timestamp.
