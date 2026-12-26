"""Package the installable extension, native installers and offline guides."""
import hashlib
import json
from pathlib import Path
import sys
import zipfile

ROOT = Path(__file__).resolve().parent
VERSION = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]
PREFIX = "wifi-auto-login/"
RUNTIME = """
manifest.json background.js core.js integrity.js lan.js launch.html launch.js
monitor-worker.js offscreen.html offscreen.js options.html options.js popup.css
popup.html popup.js portal.js theme.css theme.js ui.css ui.js
assets/clock.svg assets/eye-off.svg assets/eye.svg assets/fox-jungle-still.svg
assets/fox-jungle.svg assets/gear.svg assets/mark.svg assets/netherworld-still.svg
assets/netherworld.svg assets/route.svg assets/icons/wifi-16.png
assets/icons/wifi-32.png assets/icons/wifi-48.png assets/icons/wifi-128.png
""".split()
EXTRAS = """
mac-helper/install.command mac-helper/lan_host.py win-installer/install.cmd
win-installer/install.ps1 win-installer/launcher.cs win-installer/uninstall.cmd
win-installer/uninstall.ps1 win-installer/README.md LICENSE README.md SECURITY.md
docs/SETUP.md docs/ARCHITECTURE.md docs/TROUBLESHOOTING.md CHANGELOG.md
CONTRIBUTING.md docs/settings.png docs/popup-linknix.png docs/popup-lava.png docs/popup-jungle.png
""".split()


def read(name):
    file = ROOT / name
    if file.resolve() != file or not file.is_file():
        raise ValueError(f"Expected a regular project file: {name}")
    data = file.read_bytes()
    if file.suffix == ".png":
        return data
    data = data.replace(b"\r\n", b"\n")
    return data.replace(b"\n", b"\r\n") if file.suffix in (".ps1", ".cmd") else data


def build(target):
    contents = {name: read(name) for name in RUNTIME + EXTRAS}
    digests = {name: hashlib.sha256(contents[name]).hexdigest() for name in RUNTIME}
    contents["integrity-data.js"] = (
        "export const expectedFiles = Object.freeze(" + json.dumps(digests, sort_keys=True) + ");\n"
    ).encode()
    # Preserve the filename used by the standalone v1.8.1 Windows setup fix.
    contents["win-installer/LinkNix-Windows-Setup-Fix.ps1"] = contents["win-installer/install.ps1"]
    entries = {PREFIX + name: data for name, data in contents.items()}
    entries["START-HERE.txt"] = read("START-HERE.txt")
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.suffix.lower() != ".zip" or target.is_symlink():
        raise ValueError("Specify a ZIP output path")
    with zipfile.ZipFile(target, "w") as archive:
        for name, data in sorted(entries.items()):
            entry = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (0o100755 if name.endswith(".command") else 0o100644) << 16
            archive.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    with zipfile.ZipFile(target) as archive:
        if archive.testzip() or sorted(entries) != archive.namelist():
            raise ValueError("Archive verification failed")
        for name, data in entries.items():
            if archive.read(name) != data:
                raise ValueError(f"Incorrect file: {name}")
    print(f"{hashlib.sha256(target.read_bytes()).hexdigest()}  {target.name}")


if __name__ == "__main__":
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "dist" / f"LinkNix-v{VERSION}-Mac-Windows.zip"
    build(out)
