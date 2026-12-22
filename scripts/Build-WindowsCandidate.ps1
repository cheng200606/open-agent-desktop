#requires -Version 7.0
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') { throw 'Windows x64 required' }
if ($env:WIN_SIGN -or $env:CSC_LINK -or $env:WIN_CSC_LINK) { throw 'Use a separate signing workflow for configured signing identities.' }
$project = Split-Path $PSScriptRoot -Parent
. "$project/env-m0.ps1"
$env:ELECTRON_OVERRIDE_DIST_PATH = "$root/electron"
$env:CHERRY_ELECTRON_NATIVE_CACHE = "$root/native-cache"
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
$target = "$root/candidate-x64"
if (Test-Path -LiteralPath $target) { $target = "$root/candidate-x64-$([guid]::NewGuid().ToString('N'))" }
pnpm run build
if ($LASTEXITCODE) { throw 'Build failed' }
# Confirm the exact Electron ABI can load SQLite and execute a real ConPTY session.
$probe = @'
const db = new (require('better-sqlite3'))(':memory:')
if (db.prepare('select 1 as ok').get().ok !== 1) process.exit(1)
db.close()
const shell = require('node-pty').spawn(process.env.ComSpec, ['/d'], {cols:90,rows:25,cwd:process.cwd()})
let output=''
shell.onData(data => {
  output += data
  if (output.includes('oad-pty-42')) { shell.kill(); process.exit(0) }
})
setTimeout(() => shell.write('echo oad-pty-^4^2\r'), 600)
setTimeout(() => { shell.kill(); process.exit(1) }, 8000)
'@
$env:ELECTRON_RUN_AS_NODE='1'
try {
    & "$root/electron/electron.exe" -e $probe | Out-Host
    if ($LASTEXITCODE) { throw 'Electron prebuilt dependency check failed' }
} finally {
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
}
# node-pty ships the tested x64 ConPTY binary. Keep the project's beforePack hook for SQLite and other native assets.
pnpm exec electron-builder --win nsis --x64 --publish never "-c.npmRebuild=false" "-c.directories.output=$target" "-c.electronDist=$root/electron"
if ($LASTEXITCODE) { throw 'Windows packaging failed' }
pwsh -NoProfile -File "$PSScriptRoot/Test-WindowsCandidate.ps1" -Candidate $target
if ($LASTEXITCODE) { throw 'Installer verification failed' }
Write-Output "Unsigned candidate verified in $target"
