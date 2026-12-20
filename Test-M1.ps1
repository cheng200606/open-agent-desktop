param(
 [ValidateSet('hermes','dsh')][string]$Runtime='hermes',
 [ValidateSet('workbuddy','qwen')][string]$Provider='workbuddy',
 [ValidateSet('task','cancel','crash','deny')][string]$Case='task'
)
$ErrorActionPreference='Stop'
. "$PSScriptRoot\env-m0.ps1"
Set-Location $PSScriptRoot
if($Provider -eq 'workbuddy'){
 $health=Invoke-RestMethod http://127.0.0.1:8787/health -TimeoutSec 5
 if(!$health.authenticated -or !$health.token_valid){throw 'WorkBuddy not ready'}
 $tag='w'
} else {
 $models=Invoke-RestMethod http://127.0.0.1:18541/v1/models -TimeoutSec 5
 if('qwen2.5-7b' -notin $models.data.id){throw 'Qwen server not ready'}
 $tag='q'
}
$id=$tag+$Case+(Get-Date -Format yyyyMMddHHmmssfff)
node m1/run.mjs $Runtime $id
$exitCode=$LASTEXITCODE
node m1/verify.mjs | Out-Null
$row=Get-Content m1/results.json -Raw | ConvertFrom-Json | Where-Object folder -eq "$Runtime-$id"
$row | Format-List
if(!$row -or !$row.inputsIntact){throw 'Missing result or changed inputs'}
if($Case -eq 'task' -and ($exitCode -or $row.status -ne 'pass')){throw 'Report validation failed'}
if($Case -eq 'cancel' -and ($row.stop -ne 'cancelled' -or $row.status -ne 'no-write')){throw 'Cancellation failed'}
if($Case -eq 'deny' -and $row.status -ne 'no-write'){throw 'Write restriction failed'}
if($Case -eq 'crash' -and ($row.status -ne 'failure' -or $row.files -ne 'a.md,b.md')){throw 'Process exit test failed'}
