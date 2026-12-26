"""Exercise the Windows installer's real probe and pipe fixtures without registration."""
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

if sys.platform != "win32":
    raise SystemExit("Run the launcher check on Windows.")

root = Path(__file__).resolve().parents[1] / "win-installer"
installer = (root / "install.ps1").read_text(encoding="utf-8")
compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"


def fixture(key):
    match = re.search(r"\$" + key + r" = @'\n(.*?)\n'@", installer, re.S)
    if not match:
        raise ValueError(f"Missing fixture: {key}")
    return match[1] + "\n"


with tempfile.TemporaryDirectory(prefix="LinkNix pipe test ") as tmp:
    directory = Path(tmp)
    probe = directory / "python-probe.py"
    probe.write_text(fixture("probeCode"), encoding="utf-8")
    actual = subprocess.check_output([sys.executable, "-I", str(probe)], text=True, timeout=10).strip()
    if not Path(actual).samefile(sys.executable):
        raise ValueError("Unexpected interpreter")
    (directory / "python-path.txt").write_text(actual, encoding="utf-8")
    (directory / "lan_host.py").write_text(fixture("echoChild"), encoding="utf-8")
    runner = directory / "verify.py"
    runner.write_text(fixture("fixtureRunner"), encoding="utf-8")
    exe = directory / "rio-wired-portal.exe"
    subprocess.run([str(compiler), "/nologo", "/platform:x64", "/target:exe",
                    f"/out:{exe}", str(root / "launcher.cs")], check=True, timeout=60)
    subprocess.run([actual, "-I", str(runner), str(exe)], check=True, timeout=15)
    print("Named Python probe, x64 compilation and binary pipe round trip passed.")
