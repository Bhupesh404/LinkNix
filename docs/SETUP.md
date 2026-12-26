# Set up LinkNix

[Overview](../README.md) · [Windows](#windows-ethernet) · [macOS](#macos-ethernet) · [Troubleshooting](TROUBLESHOOTING.md)

Start with browser mode. Add the optional helper if you need to sign in on Ethernet while Wi-Fi already has internet access, or if you want the system route in the popup.

## What you need

| Mode | Browser and OS | Extra requirements |
| --- | --- | --- |
| Browser only | Brave or Chrome, Chromium 123+ on macOS or Windows | One trusted portal with a supported HTML form |
| macOS Ethernet | Brave Stable on macOS | Python 3.9+, physical Ethernet or USB LAN, private IPv4 portal |
| Windows Ethernet | Brave Stable on Windows 10/11 x64 | Python 3.9+, .NET Framework 4.x x64 compiler, physical Ethernet, private IPv4 portal |

Use current browser and Python releases where possible. The bundled installers register the helper with Brave Stable. Chrome users can use browser mode. LinkNix has no always-on system service. Keep the browser running and the computer awake.

## Install the extension

1. Get **LinkNix-v1.8.2-Mac-Windows.zip** from [GitHub Releases](https://github.com/Bhupesh404/LinkNix/releases/latest). The automatic GitHub source archives are intended for development.
2. Extract the entire ZIP. Keep the folder in a permanent location such as Documents. On Windows, use **Extract All** before running any installer.
3. Open `brave://extensions` or `chrome://extensions`. Enable **Developer mode**, choose **Load unpacked** and select **wifi-auto-login**, the folder that directly contains `manifest.json`.
4. Pin LinkNix in the Extensions menu. Click its toolbar icon, then the gear.

## Save your first login

<img src="settings.png" width="345" alt="Fresh LinkNix Settings with the portal URL, user ID, password, theme and Advanced setup controls">

1. Enter the **Portal URL** supplied by your network operator. Use the complete, stable sign-in address including the port, path and required query parameters. Do not paste a password, session token or temporary login link. The example in the empty field is a placeholder.
2. Enter your own **User ID** and **Password**. On a new install, both are empty. LinkNix stores them in this browser profile. If the address uses HTTP, the password crosses the network in plaintext. Use HTTPS wherever available. Approve HTTP only on a trusted network where you accept that risk.
3. Expand **Advanced setup**. Leave **Enable automatic monitoring** and **Monitor at any time** checked for everyday use. If you prefer a schedule, clear the latter and choose times in **Asia/Kolkata**. The initial window is 00:30–01:00 IST.
4. Keep the default redirect check on your first try. If your known portal never redirects, see [When the page opens only by hand](#when-the-page-opens-only-by-hand). Leave the optional selectors empty for a standard form.
5. Click **Save** and approve access to your portal. Settings closes. Reopen it to see your saved user ID and a blank password field with a saved-password hint. Leaving the password blank retains it for the same full URL. Re-enter your details when changing portals.
6. Reopen **Advanced setup → Sign in now** to test the saved configuration. It can send a real login when offline. If already online it skips the browser login. A popup reading **Online** alone does not establish that a login occurred.

The **UI** menu switches between Default, Fernbrook and Emberfall. Theme changes save immediately. **Cancel** discards other unsaved edits.

## When the page opens only by hand

On your own trusted network you can enable **Allow the approved portal’s login form to trigger sign-in without a redirect**. Both internet checks must fail and LinkNix still needs a supported form. A portal that always shows a form can trigger an unnecessary attempt during an ordinary outage. Disable this option when you no longer need it.

## Prepare for separate Ethernet monitoring

Connect to the trusted wired network. Wi-Fi can stay on. Copy the 32-letter ID for LinkNix from `brave://extensions` and the exact **Portal URL** saved in Settings. The helper requires a private IPv4 host, such as the example format `https://192.168.50.1/login`, and a supported static form. Use your actual address and certificate-valid HTTPS when possible. Never enter the portal password in the installer.

### Windows Ethernet

1. Install [Python for Windows](https://www.python.org/downloads/windows/) if needed. In the extracted extension folder, double-click **win-installer → install.cmd** as your normal user.
2. Paste the ID, enter the number next to the correct Ethernet adapter and paste the full URL. Wait for the launcher test and registration.
3. If Python cannot be located, the [Windows guide](../win-installer/README.md) shows the explicit `-PythonPath` option and Python 3.14 setup fix.

### macOS Ethernet

1. Install Python 3.9+ if needed. The installer checks Homebrew, the usual python.org path and Apple Command Line Tools. Use your normal user account.
2. In Terminal, type `bash ` with a trailing space, drag **mac-helper/install.command** from Finder into that window and press Return. Alternatively, from inside `wifi-auto-login`, run

   ```sh
   bash mac-helper/install.command
   ```

3. Paste the extension ID. Match the printed Ethernet or USB LAN hardware port to its **Device** value, such as `en5`. Enter that device and paste the approved URL. Leave Wi-Fi devices unselected. Wait for the registration message.

### Verify either helper

Reload the extension. Under **Advanced setup**, enable **Check wired Ethernet separately while Wi-Fi stays on**, save and grant native messaging access. Reopen **Connection diagnostics**. Check that helper permission is granted and the helper shows **Connected**.

Leave Wi-Fi online and test when Ethernet genuinely needs a login. Allow about 30–60 seconds after the adapter acquires an address, or use **Sign in now**. The popup records **Last LAN sign-in** only after a new, verified sign-in. Replugging a cable may leave an existing authenticated session intact.

> If the helper cannot start before a login and no previous attempt is on hold, LinkNix can use browser mode. Browser requests follow the browser route and may use Wi-Fi. If you require Ethernet only, pause monitoring until the helper is connected.

## Update or remove

- **Update** — Replace the extension files inside the same folder and use **Reload**. Keeping the folder path and browser profile preserves the unpacked ID and saved settings. Reinstall the helper after helper changes, a new ID or a legitimate network change. Do not approve an unexpected adapter or gateway.
- **Pause** — Clear **Enable automatic monitoring** and save. This retains your credentials. Opening the popup still runs a connectivity check.
- **Windows** — Disable wired mode, save and run `win-installer\uninstall.cmd`.
- **macOS** — Disable wired mode and quit Brave. In Finder, choose **Go → Go to Folder** and enter `~/Library/Application Support/BraveSoftware/Brave-Browser/`. Remove only the `WiredPortalHelper` directory and `NativeMessagingHosts/com.rio.wired_portal.json`. Keep other native hosts.
- **Remove local login details** — Remove LinkNix from the browser's extensions page. Removing the helper alone leaves the browser settings intact.
