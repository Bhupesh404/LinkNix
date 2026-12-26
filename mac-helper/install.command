#!/bin/bash
set -euo pipefail
umask 077
if [[ $(/usr/bin/uname -s) != Darwin ]]; then
  echo 'This helper only installs on macOS.' >&2
  exit 1
fi
src="$(cd "$(dirname "$0")" && pwd)"
if [[ -x /opt/homebrew/bin/python3 ]]; then
  py=/opt/homebrew/bin/python3
elif [[ -x /usr/local/bin/python3 ]]; then
  py=/usr/local/bin/python3
elif /usr/bin/xcode-select -p >/dev/null 2>&1 && [[ -x /usr/bin/python3 ]]; then
  py=/usr/bin/python3
else
  echo 'Python 3 is required. Install it from python.org or install Apple Command Line Tools, then rerun.'
  exit 1
fi
"$py" -c 'import sys; assert sys.version_info >= (3, 9), "Python 3.9+ required"'
read -r -p 'Paste the LinkNix extension ID from brave://extensions: ' extid
if ! [[ "$extid" =~ ^[a-p]{32}$ ]]; then
  echo 'Expected the 32-letter Brave extension ID.' >&2
  exit 1
fi
if [[ "$(id -u)" = 0 ]]; then
  echo 'Run this installer as your normal user, without sudo.' >&2
  exit 1
fi
target="$HOME/Library/Application Support/BraveSoftware/Brave-Browser/WiredPortalHelper"
manifests="$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
/bin/mkdir -p "$target" "$manifests"
/bin/chmod 700 "$target"
stage="$(/usr/bin/mktemp -d "$target/stage.XXXXXXXX")"
trap '/bin/rm -rf "$stage"' EXIT
/bin/cp "$src/lan_host.py" "$stage/lan_host.py"
echo
echo 'Plug in Ethernet on the trusted network. Choose the Ethernet/USB LAN device below, NOT Wi-Fi.'
/usr/sbin/networksetup -listallhardwareports
echo
"$py" -I "$stage/lan_host.py" --approve
"$py" -I - "$py" "$target" "$manifests" "$extid" "$stage" <<'PY'
import json, os, shlex, sys
from pathlib import Path
py, install, manifests, extid, stage = sys.argv[1:]
base = Path(install)
stage = Path(stage)
launcher = stage / 'run'
launcher.write_text('#!/bin/sh\nexec ' + shlex.quote(py) + ' -I ' + shlex.quote(str(base/'lan_host.py')) + ' "$@"\n')
launcher.chmod(0o700)
for name in ('lan_host.py','settings.json','run'):
    src = stage / name
    src.chmod(0o700 if name == 'run' else 0o600)
    os.replace(src, base / name)
manifest = {"name":"com.rio.wired_portal","description":"Approved Ethernet portal only","path":str(base/"run"),
            "type":"stdio","allowed_origins":[f"chrome-extension://{extid}/"]}
manifest_file = Path(manifests) / "com.rio.wired_portal.json"
manifest_tmp = manifest_file.with_suffix('.tmp')
manifest_tmp.write_text(json.dumps(manifest, indent=2) + '\n')
manifest_tmp.chmod(0o600)
os.replace(manifest_tmp, manifest_file)
PY
printf '\nInstalled for Brave Stable and the one specified extension ID. Reload the extension.\n'
