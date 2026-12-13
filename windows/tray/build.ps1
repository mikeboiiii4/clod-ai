# Builds "Clod AI.exe" (the tray app) with the C# compiler that ships with Windows, plus its icon files.
# Usage: powershell -ExecutionPolicy Bypass -File windows\tray\build.ps1
$ErrorActionPreference = 'Stop'
$tray = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent (Split-Path -Parent $tray)   # windows\tray -> project root
Add-Type -AssemblyName System.Drawing

# ---- icon: drawn by icon.ps1 (clay spark swirl and "clod" wordmark), sizes 16-256, PNG entries in one .ico ----
. (Join-Path $tray 'icon.ps1')
$sizes = 16, 24, 32, 48, 64, 128, 256
$pngs = $sizes | ForEach-Object { , (New-IconPng $_) }
$ico = New-Object System.IO.MemoryStream; $w = New-Object System.IO.BinaryWriter $ico
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]; $b = if ($s -ge 256) { 0 } else { $s }
  $w.Write([byte]$b); $w.Write([byte]$b); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$pngs[$i].Length); $w.Write([uint32]$offset)
  $offset += $pngs[$i].Length
}
foreach ($p in $pngs) { $w.Write($p) }
[IO.File]::WriteAllBytes((Join-Path $tray 'clod.ico'), $ico.ToArray())
# Same icon for the GUI page itself (browser tab / taskbar / app manifest)
$web = Join-Path $root 'icons'; New-Item -ItemType Directory -Force $web | Out-Null
[IO.File]::WriteAllBytes((Join-Path $web 'favicon.ico'), $ico.ToArray())
[IO.File]::WriteAllBytes((Join-Path $web 'icon-192.png'), (New-IconPng 192))
[IO.File]::WriteAllBytes((Join-Path $web 'icon-512.png'), (New-IconPng 512))

# ---- compile ----
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$out = if ($env:TRAY_OUT) { $env:TRAY_OUT } else { Join-Path $root 'Clod AI.exe' }
& $csc /nologo /target:winexe /optimize+ "/out:$out" "/win32icon:$(Join-Path $tray 'clod.ico')" `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:Microsoft.CSharp.dll /r:System.Core.dll `
  (Join-Path $tray 'ClaudeGui.cs')
if ($LASTEXITCODE -ne 0) { throw "compile failed" }
"built: $out"
