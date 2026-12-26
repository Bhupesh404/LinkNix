[CmdletBinding(SupportsShouldProcess)]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'Windows is required.' }
$hostName = 'com.rio.wired_portal'
$regPath = "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$hostName"
$root = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)) 'RioWiredPortalHelper'
$marker = Join-Path $root '.rio-wired-portal'
if (-not (Test-Path -LiteralPath $marker -PathType Leaf)) {
    Write-Host 'No recognized per-user helper install folder was found. Nothing was removed.'
    return
}
if (((Get-Item -LiteralPath $root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Refusing to remove a redirected install folder.'
}
$views = @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)
$rootPrefix = $root + [IO.Path]::DirectorySeparatorChar
if (-not $PSCmdlet.ShouldProcess($root, 'Remove only the installed helper and its own Brave registration')) { return }
foreach ($view in $views) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
    $key = $null
    try {
        $key = $base.OpenSubKey($regPath, $true)
        if ($key) {
            $value = $key.GetValue('')
            if ($value -is [string] -and $value.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase) -and
                [IO.Path]::GetFileName($value) -eq "$hostName.json") {
                $key.DeleteValue('', $false)
            }
        }
    } finally {
        if ($key) { $key.Dispose() }
        $base.Dispose()
    }
}
Remove-Item -LiteralPath $root -Recurse -Force
Write-Host 'Removed the Windows helper. Brave extension settings and saved credentials were not changed.'
