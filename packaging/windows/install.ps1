# Installs Cutboard for this user, without administrator rights: Start menu, .excalidraw files, `cutboard` in new terminals, and Settings > Apps.
# Double-click install.cmd to run it.
param([string]$To = "$env:LOCALAPPDATA\Programs\Cutboard")
$ErrorActionPreference = 'Stop'
# The same folder can appear under a long name and an 8.3 alias, especially under TEMP.
$here = [IO.Path]::GetFullPath($PSScriptRoot)
$To = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($To)).TrimEnd('\')
$exe = "$To\cutboard.exe"

if ((Test-Path -LiteralPath $To) -and -not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "$To exists and is not a Cutboard installation" }
if (Get-Process cutboard,cutboard.com -ErrorAction SilentlyContinue | Where-Object { $_.Path -in $exe, "$To\cutboard.com" }) { throw 'Close Cutboard first, then run this again' }
$parts = 'cutboard.exe', 'cutboard.com', 'SDL3.dll', 'accesskit.dll', 'icon.ico', 'assets', 'licenses', 'uninstall.ps1'
foreach ($part in $parts) {
    if (-not (Test-Path -LiteralPath "$here\$part")) { throw "Missing $part. Extract the complete Cutboard archive first." }
}
if ($here -ne $To) {
    [void][IO.Directory]::CreateDirectory($To)
    foreach ($part in $parts) {
        Copy-Item -LiteralPath "$here\$part" -Destination $To -Force -Recurse
    }
}

$classes = 'HKCU:\Software\Classes'
function Set-Key($path, $value, $name = '(default)') {
    if (-not (Test-Path -LiteralPath $path)) { New-Item -Path $path -Force | Out-Null }
    Set-ItemProperty -LiteralPath $path -Name $name -Value $value
}
foreach ($type in @(@('.excalidraw', 'Cutboard.Drawing', 'Excalidraw drawing', 'application/vnd.excalidraw+json'),
        @('.excalidrawlib', 'Cutboard.Library', 'Excalidraw library', 'application/vnd.excalidrawlib+json'))) {
    $extension, $id, $title, $mime = $type
    Set-Key "$classes\$id" $title
    Set-Key "$classes\$id\DefaultIcon" "$To\icon.ico"
    Set-Key "$classes\$id\shell\open\command" "`"$exe`" `"%1`""
    # Windows merges machine and user registrations in HKEY_CLASSES_ROOT.
    $current = Get-ItemProperty -LiteralPath "Registry::HKEY_CLASSES_ROOT\$extension" -ErrorAction SilentlyContinue
    if (-not $current.'(default)') {
        Set-Key "$classes\$extension" $id
        if (-not $current.'Content Type') { Set-Key "$classes\$extension" $mime 'Content Type' }
    }
    Set-Key "$classes\$extension\OpenWithProgids" '' $id
}
# Links to elements, and those of the libraries website.
Set-Key "$classes\cutboard-native" 'URL:Cutboard'
Set-Key "$classes\cutboard-native" '' 'URL Protocol'
Set-Key "$classes\cutboard-native\shell\open\command" "`"$exe`" `"%1`""

$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut("$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Cutboard.lnk")
$shortcut.TargetPath = $exe
$shortcut.WorkingDirectory = $To
$shortcut.Description = 'Draw on a local Excalidraw whiteboard'
$shortcut.Save()

$entry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Cutboard'
$previous = (Get-ItemProperty -LiteralPath $entry -ErrorAction SilentlyContinue).InstallLocation
# Read and written unexpanded, so entries such as %USERPROFILE%\bin stay as they are.
$environment = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
$original = $environment.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
$path = $original
if ($previous -and $previous -ne $To) {
    $path = ($path -split ';' | Where-Object { $_ -ne $previous }) -join ';'
}
if (($path -split ';') -notcontains $To) {
    $path = ($path.TrimEnd(';'), $To | Where-Object { $_ }) -join ';'
}
if ($path -ne $original) { $environment.SetValue('Path', $path, 'ExpandString') }
$environment.Close()

Set-Key $entry 'Cutboard' 'DisplayName'
Set-Key $entry (Get-Item -LiteralPath $exe).VersionInfo.ProductVersion 'DisplayVersion'
Set-Key $entry $exe 'DisplayIcon'
Set-Key $entry $To 'InstallLocation'
Set-Key $entry "powershell -NoProfile -ExecutionPolicy Bypass -File `"$To\uninstall.ps1`"" 'UninstallString'
foreach ($name in 'NoModify', 'NoRepair') { New-ItemProperty -Path $entry -Name $name -Value 1 -PropertyType DWord -Force | Out-Null }

# Tells Explorer and new terminals about the file types and the path.
if (-not ('Cutboard.Shell' -as [type])) {
    Add-Type -Namespace Cutboard -Name Shell -MemberDefinition @'
[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, IntPtr a, IntPtr b);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr w, uint m, IntPtr p, string l, uint f, uint t, out IntPtr r);
'@
}
[Cutboard.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
$ignored = [IntPtr]::Zero
[void][Cutboard.Shell]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [IntPtr]::Zero, 'Environment', 2, 1000, [ref]$ignored)
Write-Host "Installed Cutboard in $To"
