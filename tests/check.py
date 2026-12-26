"""Run offline checks against an extracted release with dummy credentials."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def run(*cmd, cwd=ROOT):
    subprocess.run(cmd, cwd=cwd, check=True, timeout=90)


with tempfile.TemporaryDirectory(prefix="linknix-tests-") as tmp:
    folder = Path(tmp)
    archive = folder / "test.zip"
    run(sys.executable, "build_release.py", str(archive))
    with zipfile.ZipFile(archive) as package:
        package.extractall(folder)
    app = folder / "wifi-auto-login"
    install = (app / "win-installer/install.ps1").read_bytes()
    assert b"python-probe.py" in install and b"$PythonPath" in install
    assert install == (app / "win-installer/LinkNix-Windows-Setup-Fix.ps1").read_bytes()
    assert not any(app.rglob("settings.json"))
    assert b"Object.freeze({" in (app / "integrity-data.js").read_bytes()
    shutil.copytree(ROOT / "tests", app / "tests")
    for file in sorted(app.glob("*.js")):
        run("node", "--check", str(file), cwd=app)
    for test in ("simulate", "wired_extension", "popup.smoke", "settings.smoke",
                 "internet-route.smoke", "probe-latency"):
        run("node", f"tests/{test}.mjs", cwd=app)
    run("node", "tests/simulate.mjs", "--helper-missing", cwd=app)
    for test in ("simulate", "wired_extension"):
        run("node", f"tests/{test}.mjs", "--tampered", cwd=app)
    for test in ("wired_native", "wired_route", "windows_native"):
        run(sys.executable, "-B", f"tests/{test}.py", cwd=app)
    if sys.platform != "win32":
        run("bash", "-n", "mac-helper/install.command", cwd=app)
    print("Offline release checks passed.")
