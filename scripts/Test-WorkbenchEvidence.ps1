#requires -Version 7.0
[CmdletBinding()]
param([string]$Evidence = (Join-Path $PSScriptRoot '../handoff/evidence'))
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Read-WorkbenchEvidence([string]$Name) {
    Get-Content -LiteralPath (Join-Path $Evidence $Name) -Raw | ConvertFrom-Json -AsHashtable
}

function Assert-WorkbenchEvidence([bool]$Condition, [string]$Case) {
    if (!$Condition) { throw "Invalid workbench evidence: $Case" }
}

$processCases = (Read-WorkbenchEvidence 'T15-A06-process.json').cases
foreach ($case in 'stop_during_session_creation','stop_during_tool_execution','stop_while_awaiting_approval','real_process_kill') {
    $rows = @($processCases | Where-Object { $_.case -eq $case })
    Assert-WorkbenchEvidence ($rows.Count -eq 1) $case
    $row = $rows[0]
    Assert-WorkbenchEvidence ($row.reportWritten -eq $false -and $row.remainingProcesses -eq 0) $case
    if ($case -eq 'real_process_kill') {
        Assert-WorkbenchEvidence ($row.outcome -eq 'failed' -and $row.errorCode -eq 'process_exited' -and $row.killedProcesses -gt 0) $case
    } else {
        Assert-WorkbenchEvidence ($row.outcome -eq 'cancelled') $case
    }
}

$golden = "a.md: Check invoice 842`na.md: Review quote 317`nb.md: Schedule demo 625`n"
foreach ($phase in 'after_intent','temp_written','before_rename','after_rename') {
    $row = Read-WorkbenchEvidence "T15-A07-$phase-post-crash.json"
    Assert-WorkbenchEvidence ($row.phase -eq $phase -and $row.termination -eq 'process.abort' -and $row.crashedPidAlive -eq $false) $phase
    $landed = $phase -eq 'after_rename'
    Assert-WorkbenchEvidence ($row.reportExists -eq $landed -and $row.reportExistsAfterExit -eq $landed) $phase
    if ($landed) {
        Assert-WorkbenchEvidence ($row.reportContent -ceq $golden -and $row.reportContentAfterExit -ceq $golden) $phase
    }
    $temps = @($row.filesAfterExit | Where-Object { $_ -match '^\.report\.md\.\d+\.[0-9a-f]{12}\.tmp$' })
    Assert-WorkbenchEvidence ($temps.Count -eq [int]($phase -in 'temp_written','before_rename')) "$phase temp count"
    Assert-WorkbenchEvidence ($row.filesAfterExit -contains 'a.md' -and $row.filesAfterExit -contains 'b.md') "$phase inputs"
}

$visual = Read-WorkbenchEvidence 'T15-T21-performance.json'
$themes = 'aurora-theme','liquid-glass-theme','soft-particles-theme','retro-grain-theme','scifi-cursor-theme'
foreach ($id in $themes) {
    $theme = $visual.themes[$id]
    Assert-WorkbenchEvidence ($theme.frames.frames -ge 60 -and $theme.frames.fps -ge 30 -and $theme.frames.p95Ms -gt 0 -and $theme.frames.p95Ms -lt 100) $id
    Assert-WorkbenchEvidence ($theme.reviewToggleClickThrough -eq $true -and $visual.multiTheme.enabled -contains $id) "$id click-through"
}
Assert-WorkbenchEvidence ($visual.multiTheme.renderedOverlays -eq 1 -and $themes -contains $visual.multiTheme.activePlugin) 'overlay'
foreach ($action in 'saved','reopened','deleted','disabled') {
    Assert-WorkbenchEvidence ($visual.memory[$action] -eq $true) "memory $action"
}
[ordered]@{
    scope = 'Recorded snapshots only. Rerun Electron tests for live recovery and disk assertions.'
    processCases = 4
    commitCrashPoints = 4
    themeCount = $themes.Count
    memoryActions = 4
    heapDeltaBytes = $visual.renderer.afterDisable.JSHeapUsedSize - $visual.renderer.baselineLight.JSHeapUsedSize
} | ConvertTo-Json
