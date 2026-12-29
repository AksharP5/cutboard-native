# Run only on a disposable Windows desktop. This registers and unregisters the packaged program.
param([Parameter(Mandatory)][string]$Package)
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetFullPath($env:TEMP)) "cutboard-install-$([guid]::NewGuid())"
$env:CUTBOARD_HOME = "$root\home"
$to = "$root\Art [2]"
$neighbor = "$root\Art 2"
[void][IO.Directory]::CreateDirectory($neighbor)
$other = "$root\Cutboard"
$library = 'HKCU:\Software\Classes\.excalidrawlib'
$entry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Cutboard'
$seed = -not (Test-Path -LiteralPath $library)
try {
    if ($seed) {
        New-Item -Path $library | Out-Null
        Set-ItemProperty $library '(default)' 'Example.Library'
        Set-ItemProperty $library 'Content Type' 'application/example-library'
    }
    # A PowerShell wildcard would resolve the destination to the neighboring folder.
    Set-Content -LiteralPath "$neighbor\drawing.excalidraw" -Value 'neighbor'
    & "$Package\install.ps1" -To $to
    Set-Content -LiteralPath "$to\plan.excalidraw" -Value 'plan'
    & "$Package\install.ps1" -To $to
    Copy-Item -LiteralPath "$Package\install.ps1" -Destination $to
    $alias = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($to).ShortPath
    & "$to\install.ps1" -To "$alias\"
    $version = & "$to\cutboard.com" --version
    if ($LASTEXITCODE -ne 0 -or $version -notlike 'cutboard *') { throw 'Could not run the installed program' }
    & "$Package\install.ps1" -To $other
    $dirs = (Get-ItemProperty HKCU:\Environment).Path -split ';'
    if ($dirs -contains $to -or $dirs -notcontains $other) { throw 'New terminals would run the wrong copy' }
    & "$to\uninstall.ps1"
    if ((Get-ItemProperty $entry).InstallLocation -ne $other -or
        (Get-ItemProperty "$library\OpenWithProgids").PSObject.Properties.Name -notcontains 'Cutboard.Library' -or
        (Get-ItemProperty 'HKCU:\Software\Classes\Cutboard.Drawing\shell\open\command').'(default)' -ne "`"$other\cutboard.exe`" `"%1`"") {
        throw 'Uninstalling the old copy broke the new one'
    }
    & "$other\uninstall.ps1"
    if ($seed -and ((Get-ItemProperty $library).'(default)' -ne 'Example.Library' -or (Get-ItemProperty $library).'Content Type' -ne 'application/example-library')) {
        throw 'Installation or removal replaced another library app'
    }
    if (Test-Path -LiteralPath "$to\cutboard.exe") { throw 'The installed program was not removed' }
    if ((Get-Content -LiteralPath "$to\plan.excalidraw") -ne 'plan' -or (Get-Content -LiteralPath "$neighbor\drawing.excalidraw") -ne 'neighbor') {
        throw 'Installation or removal changed a drawing'
    }
} finally {
    if ($seed) { Remove-Item -LiteralPath $library -Recurse -Force }
    Remove-Item -LiteralPath $root -Recurse -Force
}
