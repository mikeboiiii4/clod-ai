# Builds "Clod AI Setup.exe" in the project folder.
# Packs the app (server, page, icons, tray exe) into a zip embedded in the installer.
# Usage: powershell -ExecutionPolicy Bypass -File windows\installer\build.ps1
$ErrorActionPreference = 'Stop'
$inst = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent (Split-Path -Parent $inst)   # windows\installer -> project root
$work = Join-Path $inst 'build'
$stage = Join-Path $work 'stage'
if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
New-Item -ItemType Directory -Force (Join-Path $stage 'icons') | Out-Null

# app files
foreach ($f in 'server.js', 'library.js', 'platform.js', 'index.html') { Copy-Item (Join-Path $root $f) $stage }
Copy-Item (Join-Path $root 'icons\*') (Join-Path $stage 'icons')

# tray exe, built straight into the package (also refreshes the icon files)
$env:TRAY_OUT = Join-Path $stage 'Clod AI.exe'
try { & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'windows\tray\build.ps1') | Out-Null }
finally { Remove-Item Env:TRAY_OUT }
if (-not (Test-Path (Join-Path $stage 'Clod AI.exe'))) { throw 'tray exe build failed' }
Copy-Item (Join-Path $root 'icons\*') (Join-Path $stage 'icons') -Force

# zip with forward-slash entry names
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$zipPath = Join-Path $work 'payload.zip'
$zip = [System.IO.Compression.ZipFile]::Open($zipPath, 'Create')
try {
  Get-ChildItem $stage -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($stage.Length + 1).Replace('\', '/')
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, 'Optimal') | Out-Null
  }
} finally { $zip.Dispose() }

# installer
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$out = Join-Path $root 'Clod AI Setup.exe'
& $csc /nologo /target:winexe /optimize+ "/out:$out" "/win32icon:$(Join-Path $root 'windows\tray\clod.ico')" `
  "/win32manifest:$(Join-Path $inst 'setup.manifest')" "/resource:$zipPath,payload.zip" `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.IO.Compression.dll /r:Microsoft.CSharp.dll /r:System.Core.dll /r:Microsoft.VisualBasic.dll `
  (Join-Path $inst 'Setup.cs')
if ($LASTEXITCODE -ne 0) { throw 'installer compile failed' }
"built: $out ($([math]::Round((Get-Item $out).Length / 1KB)) KB)"
Get-ChildItem $stage -Recurse -File | ForEach-Object { '  ' + $_.FullName.Substring($stage.Length + 1) }
