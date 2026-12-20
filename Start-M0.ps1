$ErrorActionPreference='Stop'
. "$PSScriptRoot\env-m0.ps1"
if ((node -v) -ne 'v26.15.1' -or (pnpm -v) -ne '12.6.0') {throw 'Unexpected toolchain'}
$env:ELECTRON_RUN_AS_NODE='1'
try {
  & "$root\electron\electron.exe" -e "const db=new (require('better-sqlite3'))(':memory:');console.log(db.prepare('select 1 as ok').get());db.close()"
  if ($LASTEXITCODE) {throw 'SQLite check failed'}
} finally { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
foreach ($step in 'prepare:system-speech','download:binaries','build:utility-process') {
  pnpm run $step
  if ($LASTEXITCODE) {throw "Failed $step"}
}
pnpm exec dotenv electron-vite dev
