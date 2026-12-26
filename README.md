<p align="center"><img src="assets/icons/wifi-128.png" alt="" width="76"></p>
<h1 align="center">LinkNix</h1>
<p align="center"><strong>Sign back in when your Wi-Fi or Ethernet portal session expires.</strong></p>
<p align="center">
  <a href="https://github.com/Bhupesh404/LinkNix/releases/latest"><strong>Download for macOS and Windows</strong></a> ·
  <a href="docs/SETUP.md">Setup</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="docs/TROUBLESHOOTING.md">Troubleshooting</a>
</p>

Your computer can stay connected to Wi-Fi long after a campus or office portal signs you out. LinkNix checks whether the internet actually works. If your approved portal needs a login, it submits your saved details and checks that access has returned.

| Default | Fernbrook | Emberfall |
| :---: | :---: | :---: |
| ![Default popup](docs/popup-linknix.png) | ![Fernbrook popup](docs/popup-jungle.png) | ![Emberfall popup](docs/popup-lava.png) |

*Brave screenshots with sample route and sign-in data. The two animated themes respect reduced motion.*

## Choose your setup

| What you need | Use | Requirements |
| --- | --- | --- |
| Sign in on the network your browser uses | [Browser mode](docs/SETUP.md#install-the-extension) | Brave or Chrome, Chromium 123 or later |
| Sign in on Ethernet while Wi-Fi stays online | [macOS helper](docs/SETUP.md#macos-ethernet) or [Windows helper](docs/SETUP.md#windows-ethernet) | Brave Stable, Python 3.9+, supported wired portal |
| See the system route in the popup | The same optional helper | macOS or Windows 10/11 x64 |

## Quick start

1. Download **LinkNix-v1.8.2-Mac-Windows.zip** from [Releases](https://github.com/Bhupesh404/LinkNix/releases/latest) and extract the whole ZIP.
2. Open `brave://extensions` or `chrome://extensions`. Enable **Developer mode** and choose **Load unpacked → wifi-auto-login**.
3. Open LinkNix → **Settings**. Enter your trusted **Portal URL**, **User ID** and **Password**. The release has no preconfigured network or credentials.
4. Check **Enable automatic monitoring** under **Advanced setup**, save and allow portal access. Reopen **Advanced setup → Sign in now** to try the saved settings.

Keep the browser running and the computer awake. You can monitor all day or choose an IST time window. The optional [Windows installer](win-installer/README.md) includes the Python 3.14 detection fix.

> **Before saving credentials**
>
> Use only your own account on a network where automated login is permitted. Prefer HTTPS. An HTTP portal exposes credentials in transit. Anyone with access to the local browser profile may be able to read saved credentials. [Permissions and privacy](SECURITY.md)

## How sign-in works

1. **Check access.** A fast HTTPS check runs first. A second provider helps distinguish a slow endpoint from a lost connection.
2. **Confirm the portal.** If both checks fail, LinkNix checks your saved URL and looks for a matching redirect or an explicit authentication response. Networks without a redirect have a separate opt-in setting.
3. **Submit a supported form.** Browser mode opens an inactive tab and checks the form and destination. The optional helper can instead use the approved Ethernet adapter while Wi-Fi stays active.
4. **Verify recovery.** A successful internet check records the sign-in. Retry limits prevent repeated submissions during the same outage.

The fast browser monitor targets one check per second. Browser throttling and timeouts can slow it down. Independent Ethernet checks normally run about every 30 seconds. If the helper cannot start before an attempt, browser fallback may use Wi-Fi. [See how the two paths interact](docs/ARCHITECTURE.md).

## Portal compatibility

Browser mode supports a single identifiable username/password form with a same-origin POST and a native submit control. Optional CSS selectors help with unusual field names. The wired helper requires a private IPv4 portal and a static form using `auth_user` and `auth_pass`. Sign in manually for CAPTCHA, one-time codes, multi-factor prompts, unsupported SSO flows or certificate errors.

## Build and test

From the repository root, use Python 3.9+ and Node.js 22.7+ for the offline test suite. No npm or pip packages are required.

| Platform | Run offline checks | Build install ZIP |
| --- | --- | --- |
| macOS / Linux | `python3 tests/check.py` | `python3 build_release.py` |
| Windows | `py -3 tests/check.py` | `py -3 build_release.py` |

The packaged extension in `dist/` checks its runtime files before releasing credentials. The editable source intentionally skips that check. See [Contributing](CONTRIBUTING.md) for the isolated Brave integration test and [release notes](CHANGELOG.md) for test coverage and limits.

**Made by [Bhupesh404](https://github.com/Bhupesh404)** · [MIT license](LICENSE)
