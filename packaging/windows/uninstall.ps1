# Removes what install.ps1 installed. Drawings and settings stay.
$ErrorActionPreference = 'Stop'
$at = [IO.Path]::GetFullPath($PSScriptRoot)
if ([IO.Path]::GetFileName($at) -ne 'Cutboard' -and -not (Test-Path -LiteralPath "$at\cutboard.exe" -PathType Leaf)) { throw "$at is not a Cutboard installation" }
Get-Process cutboard,cutboard.com -ErrorAction SilentlyContinue | Where-Object { $_.Path -in "$at\cutboard.exe", "$at\cutboard.com" } | ForEach-Object { throw 'Close Cutboard first' }

$entry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Cutboard'
# An older installation may still be on disk after the user chose another folder.
if ((Get-ItemProperty -LiteralPath $entry -ErrorAction SilentlyContinue).InstallLocation -eq $at) {
    $classes = 'HKCU:\Software\Classes'
    foreach ($type in @('.excalidraw', 'Cutboard.Drawing'), @('.excalidrawlib', 'Cutboard.Library')) {
        $extension, $id = $type
        Remove-Item -Recurse -Force "$classes\$id" -ErrorAction SilentlyContinue
        if (Test-Path "$classes\$extension\OpenWithProgids") { Remove-ItemProperty "$classes\$extension\OpenWithProgids" $id -ErrorAction SilentlyContinue }
        $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\Classes\$extension", $true)
        if ($key) {
            if ($key.GetValue('') -eq $id) { $key.DeleteValue('') }
            $key.Close()
        }
    }
    if ((Get-ItemProperty "$classes\cutboard-native\shell\open\command" -ErrorAction SilentlyContinue).'(default)' -eq "`"$at\cutboard.exe`" `"%1`"") { Remove-Item -Recurse -Force "$classes\cutboard-native" }
    Remove-Item -LiteralPath "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Cutboard.lnk" -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $entry -Recurse -Force
}
$environment = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
$path = $environment.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
if (($path -split ';') -contains $at) {
    $environment.SetValue('Path', (($path -split ';' | Where-Object { $_ -ne $at }) -join ';'), 'ExpandString')
}
$environment.Close()
foreach ($part in 'cutboard.exe', 'cutboard.com', 'SDL3.dll', 'accesskit.dll', 'icon.ico', 'assets', 'licenses') {
    if (Test-Path -LiteralPath "$at\$part") { Remove-Item -LiteralPath "$at\$part" -Recurse -Force }
}
Remove-Item -LiteralPath "$at\uninstall.ps1" -Force
if (-not (Get-ChildItem -LiteralPath $at -Force)) { Set-Location $env:TEMP; Remove-Item -LiteralPath $at }
Write-Host 'Removed Cutboard. Your drawings were not touched.'
