# Troubleshooting

[Setup](SETUP.md) · [Windows installer](../win-installer/README.md) · [Security and privacy](../SECURITY.md)

Open **Settings → Advanced setup → Connection diagnostics**. Before retrying, check that the saved portal URL matches the network you are on. **Sign in now** uses the last saved settings and can perform a real login.

| Symptom | What to check |
| --- | --- |
| Load unpacked cannot find the manifest | Extract the whole release. Select the inner `wifi-auto-login` folder with `manifest.json`. |
| Save is unavailable or the portal permission was denied | Confirm a full HTTP or HTTPS URL, credentials and any required HTTP acknowledgement. Save again and grant access for that host. |
| Internet via says Not detected | Hover or focus the label. Browser sign-in can work without a route label. To get a route, install the Brave helper and grant native messaging permission. |
| Helper not connected | Check the current Brave extension ID, reinstall for that ID under the same OS user, reload the extension and reopen diagnostics. The supplied installers target Brave Stable. |
| No automatic login | Check the enabled switch and IST schedule. Keep the browser open and the computer awake. Confirm that the saved portal is reachable and shows a login form on this network. |
| The portal never redirects | Consider the optional direct mode only on your trusted network. See [the direct-mode tradeoff](SETUP.md#when-the-page-opens-only-by-hand). |
| Already online but Last LAN sign-in is empty | An existing working session needs no submission. A timestamp appears after a verified new login. Browser-only sign-ins have a separate label. |
| Ethernet needs a login while Wi-Fi works | Enable the wired option after helper setup. Wait for an IPv4 address and one or two checks. Browser mode alone sees the working Wi-Fi connection. |
| Action needed or wrong network | Check the adapter and approved gateway. Only reinstall after verifying a legitimate change. Correct rejected credentials before trying again. |
| Form unsupported | For browser mode, try CSS selectors for a single username field, password field and submit control. For challenges, external identity providers or scripts required by the wired form, sign in manually. |
| Files changed, sign-in paused | Download a fresh release, replace its files together and reload. Local edits require rebuilding the package. |
| Windows cannot find Python | Use the full path to a real python.exe with [the named script installer](../win-installer/README.md#python-314-and-custom-installs). Keep both helper directories. |
| No Windows adapter listed | Check the cable, physical Ethernet device, active IPv4 address and adapter index. Virtual adapters and ambiguous source addresses are unsupported. |
| macOS helper does not start | Run the installer using bash from a normal account. Check the Python path and the Ethernet device printed by the installer. Reinstall after moving Python. |

If the problem persists, [open an issue](https://github.com/Bhupesh404/LinkNix/issues/new/choose) with OS, browser and LinkNix versions, the mode and a redacted status message. Omit login details, portal addresses, tokens, adapter identifiers and profile files.
