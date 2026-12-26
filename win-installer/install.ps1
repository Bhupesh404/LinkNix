[CmdletBinding()]
param([string]$PythonPath = "")
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or -not [Environment]::Is64BitOperatingSystem) {
    throw 'This installer requires Windows 10 or 11 (64-bit).'
}
if ([Environment]::OSVersion.Version.Major -lt 10) { throw 'Windows 10 or 11 is required.' }

$hostName = 'com.rio.wired_portal'
$regPath = "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$hostName"
$views = @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)
$root = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)) 'RioWiredPortalHelper'
$marker = Join-Path $root '.rio-wired-portal'
$sharedHelper = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\mac-helper\lan_host.py'))
$compiler = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)) 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$encoding = [System.Text.UTF8Encoding]::new($false)

function Find-Python {
    # Run a named probe script, never stdin or an interactive Python console.
    $probeDir = Join-Path ([IO.Path]::GetTempPath()) ('linknix-probe-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $probeDir | Out-Null
    $probe = Join-Path $probeDir 'python-probe.py'
    $probeCode = @'
import sys
if sys.version_info < (3, 9):
    raise SystemExit(1)
print(sys.executable)
'@
    [IO.File]::WriteAllText($probe, $probeCode, $encoding)
    try {
        $candidates = @()
        if ($PythonPath) {
            if (-not (Test-Path -LiteralPath $PythonPath -PathType Leaf)) { throw "The specified Python executable was not found." }
            $candidates += $PythonPath
        } else {
            $standard = Join-Path $env:LOCALAPPDATA 'Programs\Python'
            if (Test-Path -LiteralPath $standard) {
                $candidates += @(Get-ChildItem -LiteralPath $standard -Directory | Sort-Object Name -Descending |
                    ForEach-Object { Join-Path $_.FullName 'python.exe' } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
            }
            $candidate = Get-Command 'python.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($candidate -and $candidate.Source -notlike '*\Microsoft\WindowsApps\python.exe') {
                $candidates += $candidate.Source
            }
        }
        foreach ($exe in $candidates) {
            if ([IO.Path]::GetFileName($exe) -ine 'python.exe') { continue }
            $line = (& $exe -I $probe) | Select-Object -First 1
            if ($LASTEXITCODE -eq 0 -and $line -and [IO.Path]::GetFileName($line.Trim()) -ieq 'python.exe' -and
                (Test-Path -LiteralPath $line.Trim() -PathType Leaf)) { return $line.Trim() }
        }
        throw 'Python 3.9+ not found. Run the installer with -PythonPath set to the full python.exe path.'
    } finally {
        Remove-Item -LiteralPath $probeDir -Recurse -Force
    }
}

if (-not (Test-Path -LiteralPath $sharedHelper -PathType Leaf)) {
    throw 'The extension bundle is incomplete: mac-helper\lan_host.py was not found.'
}
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The built-in .NET Framework x64 compiler is not available.'
}
$python = Find-Python
$extensionId = (Read-Host 'Paste the 32-letter LinkNix extension ID from brave://extensions').Trim()
if ($extensionId -cnotmatch '^[a-p]{32}$') { throw 'Expected a 32-letter Brave extension ID (a through p).' }

if (Test-Path -LiteralPath $root) {
    if (((Get-Item -LiteralPath $root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        -not (Test-Path -LiteralPath $marker -PathType Leaf)) { throw 'The helper folder already exists but is not a recognized install folder.' }
} else {
    New-Item -ItemType Directory -Path $root | Out-Null
    [IO.File]::WriteAllText($marker, 'Rio WiFi Auto Login native host installer', $encoding)
}
$stage = Join-Path $root ('install-' + [Guid]::NewGuid().ToString('N'))
$registered = $false
New-Item -ItemType Directory -Path $stage | Out-Null

try {
    $stagedHelper = Join-Path $stage 'lan_host.py'
    Copy-Item -LiteralPath $sharedHelper -Destination $stagedHelper
    Write-Host 'Connect a cable to the trusted Ethernet network. Do not enter your network login or password here.'
    $adapters = @(& $python -I $stagedHelper --list-adapters)
    if ($LASTEXITCODE -ne 0 -or -not $adapters.Count) {
        throw 'No eligible wired Ethernet adapter was found. Check the cable and leave Wi-Fi connected if you want.'
    }
    foreach ($adapter in $adapters) { Write-Host ('  ' + $adapter) }
    & $python -I $stagedHelper --approve
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $stage 'settings.json') -PathType Leaf)) {
        throw 'Ethernet/portal approval did not complete. The previous registered helper was not changed.'
    }

    $launcher = Join-Path $stage 'rio-wired-portal.exe'
    & $compiler '/nologo' '/target:exe' '/platform:x64' '/optimize+' ("/out:{0}" -f $launcher) (Join-Path $PSScriptRoot 'launcher.cs')
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
        throw 'The local native launcher could not be compiled.'
    }
    [IO.File]::WriteAllText((Join-Path $stage 'python-path.txt'), $python, $encoding)

    # Verify the exact launcher preserves binary pipe contents before Brave can load it.
    # The throwaway Python child only echoes framed bytes; no settings or network used.
    $fixture = Join-Path $stage 'pipe-fixture'
    New-Item -ItemType Directory -Path $fixture | Out-Null
    try {
        $testLauncher = Join-Path $fixture 'rio-wired-portal.exe'
        Copy-Item -LiteralPath $launcher -Destination $testLauncher
        Copy-Item -LiteralPath (Join-Path $stage 'python-path.txt') -Destination $fixture
        $echoChild = @'
import msvcrt, os, struct, sys
msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
_in = sys.stdin.buffer
_out = sys.stdout.buffer
n = _in.read(4)
size, = struct.unpack("=I", n)
body = _in.read(size)
assert len(body) == size
_out.write(n + body)
_out.flush()
'@
        [IO.File]::WriteAllText((Join-Path $fixture 'lan_host.py'), $echoChild, $encoding)
        $fixtureRunner = @'
import struct, subprocess, sys
body = bytes(range(256)) + b"\r\n\x1a"
frame = struct.pack("=I", len(body)) + body
result = subprocess.run([sys.argv[1]], input=frame, capture_output=True,
                        creationflags=subprocess.CREATE_NO_WINDOW, timeout=10)
if result.returncode or result.stdout != frame:
    raise SystemExit("Native launcher binary pipe test failed (code %s)." % result.returncode)
'@
        [IO.File]::WriteAllText((Join-Path $fixture 'verify.py'), $fixtureRunner, $encoding)
        & $python -I (Join-Path $fixture 'verify.py') $testLauncher
        if ($LASTEXITCODE -ne 0) { throw 'The launcher could not pass its local binary pipe test. Nothing was registered.' }
    } finally {
        Remove-Item -LiteralPath $fixture -Recurse -Force
    }

    $manifestPath = Join-Path $stage "$hostName.json"
    $manifest = [ordered]@{
        name = $hostName
        description = 'Approved Ethernet portal only'
        path = $launcher
        type = 'stdio'
        allowed_origins = @("chrome-extension://$extensionId/")
    }
    [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 3), $encoding)

    # Chromium checks the 32-bit view before the 64-bit view. Capture both old
    # values before changing either; if registration fails, restore what we touched.
    $prior = @()
    foreach ($view in $views) {
        $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
        $existing = $null
        try {
            $existing = $base.OpenSubKey($regPath, $false)
            $exists = ($null -ne $existing) -and (@($existing.GetValueNames()) -contains '')
            $old = if ($exists) { $existing.GetValue('', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } else { $null }
            $kind = if ($exists) { $existing.GetValueKind('') } else { [Microsoft.Win32.RegistryValueKind]::String }
            $prior += [pscustomobject]@{ View=$view; HasValue=[bool]$exists; Value=$old; Kind=$kind }
        } finally {
            if ($existing) { $existing.Dispose() }
            $base.Dispose()
        }
    }

    try {
        foreach ($item in $prior) {
            $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $item.View)
            $key = $null
            try {
                $key = $base.CreateSubKey($regPath)
                $key.SetValue('', $manifestPath, [Microsoft.Win32.RegistryValueKind]::String)
                if ($key.GetValue('') -ne $manifestPath) { throw 'Brave native-host registration failed verification.' }
            } finally {
                if ($key) { $key.Dispose() }
                $base.Dispose()
            }
        }
        $registered = $true
    } catch {
        $registrationError = $_
        foreach ($item in $prior) {
            $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $item.View)
            $key = $null
            try {
                $key = $base.OpenSubKey($regPath, $true)
                # Do not overwrite a concurrent change.
                if ($key -and $key.GetValue('') -eq $manifestPath) {
                    if ($item.HasValue) { $key.SetValue('', $item.Value, $item.Kind) }
                    else { $key.DeleteValue('', $false) }
                }
            } catch { Write-Warning 'A registry value could not be restored. See the uninstall instructions.' }
            finally {
                if ($key) { $key.Dispose() }
                $base.Dispose()
            }
        }
        throw $registrationError
    }

    Write-Host ''
    Write-Host 'The local launcher passed its binary pipe test and is registered for this Brave extension ID.'
    Write-Host 'Reload the extension, enable wired monitoring in Settings, and open Connection diagnostics to check the helper.'
} finally {
    if (-not $registered -and (Test-Path -LiteralPath $stage -PathType Container)) {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
