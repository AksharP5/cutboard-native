# link.ps1: turns the kit from windows.sh into cutboard-VERSION-windows-x86_64.zip.
# Needs Visual Studio 2022 or newer, or its Build Tools, with "Desktop development with C++".
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path $vswhere)) { throw 'Visual C++ build tools not found: install them from https://visualstudio.microsoft.com/visual-cpp-build-tools/' }
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw 'Visual Studio is installed without the "Desktop development with C++" workload' }

$app = (Get-ChildItem -Directory -Filter 'cutboard-*-windows-x86_64' | Select-Object -First 1).Name
Get-ChildItem objects -Filter *.obj | ForEach-Object { "`"objects\$($_.Name)`"" } | Set-Content -Encoding ascii objects.rsp

# The C runtime is linked in and only the Universal CRT, which is part of Windows, stays outside. So no redistributable is needed.
$flags = '/NOLOGO /MACHINE:X64 /STACK:8388608 /OPT:REF /OPT:ICF /DEBUG:NONE /Brepro /MANIFEST:NO /ENTRY:mainCRTStartup ' +
    '/NODEFAULTLIB:msvcrt /NODEFAULTLIB:vcruntime /NODEFAULTLIB:libucrt /DEFAULTLIB:libcmt /DEFAULTLIB:libvcruntime /DEFAULTLIB:ucrt'
$libs = 'SDL3.lib kernel32.lib user32.lib synchronization.lib bcrypt.lib ws2_32.lib legacy_stdio_definitions.lib'

# One program, twice: cutboard.exe never opens a console, and typing `cutboard` in a terminal finds cutboard.com first, which prints there.
$link = @(
    "call `"$vs\VC\Auxiliary\Build\vcvars64.bat`" >nul",
    "link $flags /SUBSYSTEM:WINDOWS /OUT:`"$app\cutboard.exe`" @objects.rsp cutboard.res $libs",
    "link $flags /SUBSYSTEM:CONSOLE /OUT:`"$app\cutboard.com`" @objects.rsp cutboard.res $libs"
) -join ' && '
Set-Content -Encoding ascii link.cmd "@$link"
& $env:ComSpec /c link.cmd
if ($LASTEXITCODE -ne 0) { throw "link failed ($LASTEXITCODE)" }

if (Test-Path "$app.zip") { Remove-Item "$app.zip" }
Compress-Archive -Path $app -DestinationPath "$app.zip"
Get-Item "$app.zip", "$app\cutboard.exe" | Format-Table Name, Length
