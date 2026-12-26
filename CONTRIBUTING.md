# Contributing to LinkNix

Use synthetic data in code, fixtures, screenshots and issue reports. Do not commit a real portal address, browser profile, password, cookie, adapter identifier or helper configuration. See [Security and privacy](SECURITY.md).

## Local development

Clone the repository and run the commands below from the repository root. Python 3.9+ and Node.js 22.7+ are sufficient for the offline suite. Use `py -3` in place of `python3` on Windows.

```sh
python3 tests/check.py
python3 build_release.py
```

The first command builds a temporary package and tests its extracted files. The second writes a ZIP under `dist/` and prints its SHA-256 checksum. Load the extracted `wifi-auto-login` directory in a separate browser profile for release testing. Loading the source folder directly is useful for editing, but it deliberately has no runtime digest table.

## Browser integration

The optional test starts a temporary browser profile and local HTTP servers bound to loopback, substitutes the probe endpoints in a temporary copy, and uses dummy credentials. It does not use the installed helper or your real portal.

```sh
node tests/browser.mjs "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
```

On Windows use your Brave executable path. Append `--screenshots` to regenerate the documentation images using fixture route and timestamp data. The isolated browser test requires a browser build that supports loading an unpacked extension at startup.

## Changes and releases

1. Keep portal and credential checks in place. Add regression tests for changed behavior, including failures and duplicate submissions.
2. Run the offline check and, for UI or sign-in changes, the isolated browser test. Describe the OS, browser and any physical Ethernet testing in your pull request.
3. If adding a runtime file, include it in the explicit packaging list in `build_release.py`. Never hand-edit the release digest table.
4. For releases, update the manifest, changelog and guide links, build from a clean checkout, test the extracted ZIP and attach it to the matching GitHub tag with a checksum.

[Architecture](docs/ARCHITECTURE.md) explains the service worker, network checks and native messaging boundary.
