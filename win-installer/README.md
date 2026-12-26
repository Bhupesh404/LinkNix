# Windows Ethernet helper

[Full setup](../docs/SETUP.md) · [Troubleshooting](../docs/TROUBLESHOOTING.md) · [How the helper works](../docs/ARCHITECTURE.md)

Use this optional helper with **Brave Stable on Windows 10 or 11 x64** when Wi-Fi stays online and Ethernet needs a separate sign-in. Ordinary browser sign-in works without installing any helper.

## Install as your Windows user

1. Extract the entire release. Load `wifi-auto-login` in `brave://extensions` with Developer mode on. Copy the 32-letter LinkNix extension ID. Keep the sibling `mac-helper` directory. It contains the Python code for both systems.
2. Connect the approved Ethernet cable. Copy the full trusted portal URL from LinkNix Settings. The helper supports a private IPv4 address, a fixed port if needed, and the exact path and query. Prefer HTTPS.
3. Install [Python for Windows](https://www.python.org/downloads/windows/) 3.9 or newer. The installer uses the x64 .NET Framework 4.x C# compiler supplied on supported systems. No packages from pip are required.
4. Double-click **install.cmd**. Enter the extension ID, choose the numeric index of the wired adapter and paste the complete URL. Keep your portal password in the extension only.
5. After the success message, reload LinkNix. In **Settings → Advanced setup**, enable automatic monitoring and **Check wired Ethernet separately while Wi-Fi stays on**. Save, allow the requested permissions, then reopen **Connection diagnostics**.
6. A connected helper confirms that Brave can communicate with the local program. For an end-to-end test, use **Sign in now** when your approved LAN actually requires a login. A verified wired sign-in updates the popup.

## Python 3.14 and custom installs

The installer runs a temporary named script with Python's isolated mode. It checks local Python installations, then a real `python.exe` on PATH. If your interpreter lives elsewhere, open PowerShell in this directory and replace the example path with the complete path to your interpreter.

```powershell
powershell.exe -NoProfile -File .\install.ps1 -PythonPath "C:\Python314\python.exe"
```

The release also includes `LinkNix-Windows-Setup-Fix.ps1` as a copy of the same installer. Run only one. If your organization blocks scripts, contact its administrator. Leave system execution policy unchanged.

## What gets installed

The installer verifies the selected adapter and the portal's next hop, compiles a local launcher, and tests a binary round trip using dummy bytes. It registers the native host for the supplied extension ID in the current user's Brave registry settings only after that test passes. It keeps the files under `%LOCALAPPDATA%\RioWiredPortalHelper`. The test checks the pipe, not a real login. No terminal needs to stay open.

To uninstall, disable the wired option in LinkNix, save, then run **uninstall.cmd**. It removes the helper installation and its matching Brave registration. Remove the extension separately to clear its local credentials.
