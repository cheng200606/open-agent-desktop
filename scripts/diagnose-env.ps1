<#
.SYNOPSIS
  Open Agent Desktop environment diagnostics (T00 / A00).

.DESCRIPTION
  Read-only check of the pinned toolchain, nested desktop repository, reference
  submodules, local model service endpoints, M1 runtime artifacts and M0
  smoke-test provenance. Writes a JSON report and prints a PASS/WARN/FAIL table.

  Usage (from the project root):
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\diagnose-env.ps1
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\diagnose-env.ps1 -RunM0
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\diagnose-env.ps1 -SkipPorts

  Exit code 0 when every required check is ok, 1 when any required check fails.
  Port and upstream model checks are informational (WARN when unreachable) because
  they depend on services the user manages.
#>
param(
  [switch]$RunM0,
  [switch]$SkipPorts,
  [string]$OutFile
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $ProjectRoot 'env-m0.ps1'))) { throw "Run this script from the project workspace (env-m0.ps1 not found above $PSScriptRoot)" }

$results = New-Object System.Collections.Generic.List[object]

function Add-Check {
  param([string]$Category, [string]$Name, [string]$Status, [string]$Detail)
  $results.Add([pscustomobject]@{ category = $Category; name = $Name; status = $Status; detail = $Detail })
}

function Test-CommandVersion {
  param([string]$Exe, [string[]]$VersionArgs)
  try {
    $out = & $Exe @VersionArgs 2>&1 | Out-String
    return $out.Trim()
  } catch {
    return $null
  }
}

# ---- 1. Pinned toolchain (from .m0) --------------------------------------
$envScript = Join-Path $ProjectRoot 'env-m0.ps1'
. $envScript | Out-Null

$expectedNode = 'v26.15.1'
$expectedPnpm = '12.6.0'
$nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
$nodeVer = Test-CommandVersion 'node' @('-v')
$pnpmExe = (Get-Command pnpm -ErrorAction SilentlyContinue).Source
$pnpmVer = Test-CommandVersion 'pnpm' @('-v')

if ($nodeVer -eq $expectedNode) { Add-Check 'toolchain' 'node' 'ok' "$nodeVer at $nodeExe" }
else { Add-Check 'toolchain' 'node' 'fail' "expected $expectedNode, found $nodeVer ($nodeExe). Run scripts/diagnose-env.ps1 after loading env-m0.ps1." }

if ($pnpmVer -eq $expectedPnpm) { Add-Check 'toolchain' 'pnpm' 'ok' "$pnpmVer at $pnpmExe" }
else { Add-Check 'toolchain' 'pnpm' 'fail' "expected $expectedPnpm, found $pnpmVer ($pnpmExe)" }

$pwsh = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
if ($pwsh) { Add-Check 'toolchain' 'pwsh' 'ok' $pwsh }
else { Add-Check 'toolchain' 'pwsh' 'warn' 'PowerShell 7 (pwsh) not on PATH; Start-M0.ps1 and M1 docs assume pwsh 7.' }

# ---- 2. Nested desktop repository ----------------------------------------
$desktop = Join-Path $ProjectRoot 'desktop'
if (Test-Path (Join-Path $desktop '.git')) {
  $top = (git -C $desktop rev-parse --show-toplevel 2>$null | Out-String).Trim()
  $branch = (git -C $desktop branch --show-current 2>$null | Out-String).Trim()
  $head = (git -C $desktop rev-parse --short HEAD 2>$null | Out-String).Trim()
  $status = (git -C $desktop status --porcelain 2>$null | Out-String).Trim()
  Add-Check 'repo' 'desktop nested repo' 'ok' "branch=$branch head=$head top=$top"
  if ($branch -eq 'feature/task-workbench') { Add-Check 'repo' 'desktop branch' 'ok' 'feature/task-workbench' }
  else { Add-Check 'repo' 'desktop branch' 'fail' "expected feature/task-workbench, found '$branch'" }
  if (-not $status) { Add-Check 'repo' 'desktop working tree' 'ok' 'clean' }
  else { Add-Check 'repo' 'desktop working tree' 'warn' ("dirty: " + ($status -replace "`r?`n", ' | ')) }
  $remotes = (git -C $desktop remote 2>$null | Out-String).Trim() -replace "`r?`n", ','
  Add-Check 'repo' 'desktop remotes' 'ok' ($remotes -replace ',', ', ')
} else {
  Add-Check 'repo' 'desktop nested repo' 'fail' "missing $desktop/.git"
}

# Root repository (may be git-tracked desktop tree)
$rootGit = (git -C $ProjectRoot rev-parse --is-inside-work-tree 2>$null | Out-String).Trim()
if ($rootGit -eq 'true') {
  $rootStatus = (git -C $ProjectRoot status --porcelain 2>$null | Out-String).Trim()
  Add-Check 'repo' 'root repo' 'ok' ("branch=" + (git -C $ProjectRoot branch --show-current) + " dirty=" + [bool]$rootStatus)
} else {
  Add-Check 'repo' 'root repo' 'warn' 'root is not a git work tree'
}

# ---- 3. Reference submodules (read-only; never update) -------------------
$refs = @(
  @{ path = 'references/cherry-studio'; expect = 'cf5e95e778ad85e64a24fc514be0e234f12cf267' },
  @{ path = 'references/hermes-agent'; expect = '89d051cef4283d8006fb52186e751282c05f9d42' },
  @{ path = 'references/deepseek-harness'; expect = '9e7a0955611d0ce6ad198b8b750cbb90ee1d120b' }
)
foreach ($r in $refs) {
  $full = Join-Path $ProjectRoot $r.path
  if (Test-Path $full) {
    $head = (git -C $full rev-parse HEAD 2>$null | Out-String).Trim()
    if ($head -eq $r.expect) { Add-Check 'references' $r.path 'ok' "HEAD=$head" }
    else { Add-Check 'references' $r.path 'warn' "HEAD=$head expected $($r.expect)" }
  } else {
    Add-Check 'references' $r.path 'warn' 'missing (submodule not initialized)'
  }
}

# ---- 4. Local services ----------------------------------------------------
if (-not $SkipPorts) {
  foreach ($svc in @(
      @{ name = 'workbuddy gateway (8787)'; url = 'http://127.0.0.1:8787/health' },
      @{ name = 'qwen server (18541)'; url = 'http://127.0.0.1:18541/v1/models' })) {
    $listening = Get-NetTCPConnection -LocalPort ([uri]$svc.url).Port -State Listen -ErrorAction SilentlyContinue
    if ($listening) {
      Add-Check 'services' $svc.name 'ok' ("listening pid=" + (($listening | Select-Object -ExpandProperty OwningProcess -Unique) -join ','))
    } else {
      Add-Check 'services' $svc.name 'info' 'not running (user-managed; start only when a task needs it)'
    }
  }
}

# ---- 5. Runtime dependencies for M1/M2 executors -------------------------
foreach ($dep in @(
    @{ name = 'node runtime'; path = '.m0/node-v26.15.1-win-x64/node.exe' },
    @{ name = 'hermes venv'; path = '.m1/h314/Scripts/hermes.exe' },
    @{ name = 'dsh package'; path = '.m1/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js' },
    @{ name = 'electron binary'; path = '.m0/electron/electron.exe' },
    @{ name = 'profile root'; path = '.m0/profile' })) {
  $full = Join-Path $ProjectRoot $dep.path
  if (Test-Path $full) { Add-Check 'runtime' $dep.name 'ok' $dep.path }
  else { Add-Check 'runtime' $dep.name 'fail' "missing $($dep.path) (rebuild per README M0/M1 instructions)" }
}

# ---- 6. M0 smoke provenance ----------------------------------------------
foreach ($f in @('.m0/smoke.log', '.m0/start.log', '.m0/evidence/output-limit-chat.png', '.m0/evidence/output-limit-stop-control.png')) {
  $full = Join-Path $ProjectRoot $f
  if (Test-Path $full) { Add-Check 'm0' $f 'ok' ("{0:yyyy-MM-dd HH:mm} {1} bytes" -f (Get-Item $full).LastWriteTime, (Get-Item $full).Length) }
  else { Add-Check 'm0' $f 'warn' 'missing' }
}
if (Test-Path (Join-Path $ProjectRoot '.m0/smoke.log')) {
  $smoke = Get-Content (Join-Path $ProjectRoot '.m0/smoke.log') -Raw
  $m = [regex]::Match($smoke, '(\d+) passed')
  if ($m.Success) { Add-Check 'm0' 'smoke result' 'ok' ($m.Value) } else { Add-Check 'm0' 'smoke result' 'warn' 'no "passed" line in .m0/smoke.log' }
}

# ---- 7. Optional: run the M0 smoke test ----------------------------------
if ($RunM0) {
  $smokeTest = Join-Path $desktop 'tests/e2e/smoke/chatOutputLimitFinishReason.test.ts'
  if (-not (Test-Path $smokeTest)) {
    Add-Check 'm0' 'rerun smoke test' 'fail' "missing upstream test $smokeTest"
  } elseif (-not (Test-Path (Join-Path $ProjectRoot '.m0/electron/electron.exe'))) {
    Add-Check 'm0' 'rerun smoke test' 'fail' 'missing .m0/electron/electron.exe'
  } else {
    $profile = Join-Path $ProjectRoot ('.m0/smoke-profile-' + (Get-Date -Format 'HHmmss'))
    Push-Location $desktop
    try {
      $env:CS_DEV_PROFILE_ROOT = $profile
      $log = Join-Path $ProjectRoot '.m0/smoke-rerun.log'
      & pnpm exec playwright test tests/e2e/smoke/chatOutputLimitFinishReason.test.ts 2>&1 | Tee-Object -FilePath $log | Out-Null
      $code = $LASTEXITCODE
      if ($code -eq 0) { Add-Check 'm0' 'rerun smoke test' 'ok' "exit 0; log=$log" }
      else { Add-Check 'm0' 'rerun smoke test' 'fail' "exit $code; see $log" }
    } finally {
      Remove-Item Env:CS_DEV_PROFILE_ROOT -ErrorAction SilentlyContinue
      Pop-Location
    }
  }
}

# ---- Output ---------------------------------------------------------------
$fail = @($results | Where-Object status -eq 'fail')
$warn = @($results | Where-Object status -eq 'warn')
$info = @($results | Where-Object status -eq 'info')
$report = [pscustomobject]@{
  generatedAt = (Get-Date).ToString('o')
  projectRoot = $ProjectRoot
  summary     = [pscustomobject]@{ total = $results.Count; ok = $results.Count - $fail.Count - $warn.Count - $info.Count; warn = $warn.Count; info = $info.Count; fail = $fail.Count }
  checks      = $results
}

$outPath = if ($OutFile) { $OutFile } else { Join-Path $ProjectRoot 'handoff/status/T00-evidence.json' }
$report | ConvertTo-Json -Depth 5 | Set-Content -Path $outPath -Encoding UTF8

Write-Host ''
Write-Host '=== Open Agent Desktop diagnostics ===' -ForegroundColor Cyan
foreach ($r in $results) {
  $color = switch ($r.status) { 'ok' { 'Green' } 'fail' { 'Red' } 'warn' { 'Yellow' } default { 'DarkGray' } }
  Write-Host ("[{0,-4}] {1,-11} {2,-32} {3}" -f $r.status.ToUpper(), $r.category, $r.name, $r.detail) -ForegroundColor $color
}
Write-Host ''
Write-Host ("Summary: total={0} ok={1} warn={2} info={3} fail={4}" -f $report.summary.total, $report.summary.ok, $report.summary.warn, $report.summary.info, $report.summary.fail)
Write-Host "Report: $outPath"

if ($fail.Count -gt 0) { exit 1 } else { exit 0 }

