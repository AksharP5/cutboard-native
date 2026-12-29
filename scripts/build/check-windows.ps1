# Run only on a disposable Windows desktop. This registers and unregisters the packaged program.
param([Parameter(Mandatory)][string]$Package)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP "cutboard-install-$([guid]::NewGuid())"
$env:CUTBOARD_HOME = "$root\home"
$to = "$root\Art [2]"
$neighbor = "$root\Art 2"
[void][IO.Directory]::CreateDirectory($neighbor)
try {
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
    & "$to\uninstall.ps1"
    if (Test-Path -LiteralPath "$to\cutboard.exe") { throw 'The installed program was not removed' }
    if ((Get-Content -LiteralPath "$to\plan.excalidraw") -ne 'plan' -or (Get-Content -LiteralPath "$neighbor\drawing.excalidraw") -ne 'neighbor') {
        throw 'Installation or removal changed a drawing'
    }
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
