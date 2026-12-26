# Changelog

## 1.8.2 · First public release

- Fresh installs start with an empty portal URL in the main Settings form. Existing settings in the same browser profile and extension folder are reused.
- Includes the 1.8.1 Windows setup fix. The installer probes a named Python file, recognizes standard installs, and accepts an explicit `-PythonPath`. The original standalone fix filename is also included in the release.
- Includes browser login, optional Brave Ethernet helpers for macOS and Windows x64, anytime or scheduled monitoring, connection diagnostics, and three themes.
- The build packages a single installable folder, generates its runtime digest table and includes offline setup instructions.
- The test suite covers a fresh install, saved settings, redirect and no-redirect paths, Ethernet operation alongside Wi-Fi, unsupported forms, rejected credentials and changed runtime files.

### Verification scope

The isolated Brave integration test uses a loopback portal and dummy credentials on macOS. The wired tests use simulated adapters and portal responses. A workflow run or pipe check does not establish compatibility with a particular live Ethernet adapter or portal. Check your own connection using [the setup guide](docs/SETUP.md#verify-either-helper).
