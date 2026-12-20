<#
.SYNOPSIS
  Rerun the M0 smoke verification (A00) against a fresh isolated profile (T00).

.DESCRIPTION
  Reproduces the M0 procedure recorded in README.md:
    1. Start the renderer-only Vite dev server on 127.0.0.1:5173 (electron-vite --rendererOnly).
    2. Temporarily place the M0 smoke test + fixture copies (.m0/m0.test.ts, .m0/m0.fixture.ts)
       under desktop/tests/e2e/smoke, run Playwright against them with a fresh
       CS_DEV_PROFILE_ROOT, then remove the temporary copies.
    3. Stop the dev server and report pass/fail + log paths.

  The original M0 copies live in .m0/ and are never modified. Desktop working tree is
  restored afterwards. Requires the pinned toolchain from env-m0.ps1.

  Usage (from the project root):
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\rerun-m0.ps1
#>
param(
  [string]$ProfileRoot,
  [int]$ServerTimeoutSeconds = 90,
  [switch]$KeepServer
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $ProjectRoot 'desktop'
$m0 = Join-Path $ProjectRoot '.m0'

if (-not (Test-Path (Join-Path $m0 'm0.test.ts')) -or -not (Test-Path (Join-Path $m0 'm0.fixture.ts'))) {
  throw 'M0 test copies missing from .m0 (expected .m0/m0.test.ts and .m0/m0.fixture.ts)'
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
if (-not $ProfileRoot) { $ProfileRoot = Join-Path $m0 "smoke-profile-$stamp" }
$logDir = Join-Path $m0 'evidence'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$serverLog = Join-Path $logDir "rerun-server-$stamp.log"
$testLog = Join-Path $logDir "rerun-smoke-$stamp.log"

$tempTest = Join-Path $desktop 'tests/e2e/smoke/m0.test.ts'
$tempFixture = Join-Path $desktop 'tests/e2e/smoke/fixtures/m0.fixture.ts'

function Stop-Tree([int]$ProcessId) {
  try {
    & taskkill.exe /PID $ProcessId /T /F 2>$null | Out-Null
  } catch { }
}

$serverProc = $null
$exitCode = 1
Push-Location $ProjectRoot
try {
  # Load pinned Node 26.15.1 / pnpm 12.6.0 and keep the caller's location.
  . (Join-Path $ProjectRoot 'env-m0.ps1') | Out-Null
  Set-Location $ProjectRoot

  # --- 1. Renderer-only dev server ----------------------------------------
  Write-Host "[m0] starting renderer-only dev server..."
  $serverProc = Start-Process -FilePath 'pnpm.cmd' -ArgumentList @('exec', 'electron-vite', 'dev', '--rendererOnly') `
    -WorkingDirectory $desktop -PassThru -WindowStyle Hidden `
    -RedirectStandardOutput $serverLog -RedirectStandardError ($serverLog + '.err')
  $deadline = (Get-Date).AddSeconds($ServerTimeoutSeconds)
  $up = $false
  while ((Get-Date) -lt $deadline) {
    try {
      $resp = Invoke-WebRequest -Uri 'http://127.0.0.1:5173/' -TimeoutSec 2 -UseBasicParsing
      if ($resp.StatusCode -eq 200) { $up = $true; break }
    } catch { Start-Sleep -Milliseconds 500 }
    if ($serverProc.HasExited) { break }
  }
  if (-not $up) {
    Write-Host "[m0] renderer dev server failed to start; see $serverLog" -ForegroundColor Red
    exit 1
  }
  Write-Host '[m0] renderer dev server is up on 127.0.0.1:5173'

  # --- 2. Stage temporary M0 test copies and run Playwright ----------------
  Copy-Item (Join-Path $m0 'm0.test.ts') $tempTest -Force
  Copy-Item (Join-Path $m0 'm0.fixture.ts') $tempFixture -Force
  $env:CS_DEV_PROFILE_ROOT = $ProfileRoot
  $env:NODE_ENV = 'development'
  Set-Location $desktop
  & (Join-Path $ProjectRoot '.m0/node-v26.15.1-win-x64/node.exe') (Join-Path $desktop 'node_modules/playwright/cli.js') `
    test tests/e2e/smoke/m0.test.ts --reporter=list 2>&1 | Tee-Object -FilePath $testLog | Out-Null
  $exitCode = $LASTEXITCODE
  Set-Location $ProjectRoot
}
finally {
  Remove-Item Env:CS_DEV_PROFILE_ROOT -ErrorAction SilentlyContinue
  Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
  Remove-Item $tempTest -ErrorAction SilentlyContinue
  Remove-Item $tempFixture -ErrorAction SilentlyContinue
  if ($serverProc -and -not $KeepServer) {
    Stop-Tree $serverProc.Id
    # Linger check: make sure port 5173 is released
    for ($i = 0; $i -lt 10; $i++) {
      $l = Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue
      if (-not $l) { break }
      Start-Sleep -Milliseconds 300
    }
  }
  Pop-Location
}

Write-Host ''
if ($exitCode -eq 0) {
  Write-Host "[m0] PASS (exit 0)" -ForegroundColor Green
  Write-Host "[m0] test log:   $testLog"
  Write-Host "[m0] server log: $serverLog"
  Write-Host "[m0] profile:    $ProfileRoot"
} else {
  Write-Host "[m0] FAIL (exit $exitCode)" -ForegroundColor Red
  Write-Host "[m0] test log:   $testLog"
  Write-Host "[m0] server log: $serverLog"
  if (Test-Path $testLog) { Get-Content $testLog -Tail 25 | Write-Host }
}
exit $exitCode
