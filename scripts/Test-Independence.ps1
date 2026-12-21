#requires -Version 7.0
[CmdletBinding()]
param([switch]$RequireStandalone)

$ErrorActionPreference = 'Stop'
# git grep returns 1 for an empty result.
$PSNativeCommandUseErrorActionPreference = $false
$project = Split-Path -Parent $PSScriptRoot
$workbench = 'desktop/src/main/ai/taskWorkbench'
foreach ($file in 'Start-M0.ps1', 'env-m0.ps1', 'desktop/package.json', 'desktop/pnpm-lock.yaml',
    "$workbench/taskWorkbenchRuntime.ts", "$workbench/wslHermesSandbox.ts", "$workbench/wslHermesTransport.ts") {
    if (!(Test-Path -LiteralPath (Join-Path $project $file) -PathType Leaf)) {
        throw "Missing audit input: $file"
    }
}

function Find-DependencyFiles([string]$Directory, [string]$Pattern, [string[]]$Paths) {
    $matchesFound = git -C $Directory grep --no-index --exclude-standard -I -i -l -E -e $Pattern -- @Paths
    if ($LASTEXITCODE -notin 0, 1) { throw "git grep failed ($LASTEXITCODE)" }
    $matchesFound
}

# Scan working files even when desktop is a separate checkout. Never read the reference clones.
$reference = '(^|[^[:alnum:]_])references([/\\]+|["''] *, *["''])(cherry-studio|deepseek-harness|hermes-agent)'
$dependencies = @(
    Find-DependencyFiles $project $reference @('Start-M0.ps1', 'env-m0.ps1', 'plugins')
    Find-DependencyFiles (Join-Path $project desktop) $reference @('.', ':!*.md', ':!*.mdx') |
        ForEach-Object { "desktop/$_" }
)
$runtime = @(Find-DependencyFiles $project '/opt/openagent/hermes-(src|site)|acp_adapter[.]entry' @(
    "$workbench/*.ts", ":!$workbench/__tests__"
))
[ordered]@{
    referencePathHits = $dependencies
    hermesRuntimeHits = $runtime
    scope = 'Static checks only. Build and isolated task execution require separate validation.'
} | ConvertTo-Json
if ($dependencies.Count) { exit 1 }
if ($RequireStandalone -and $runtime.Count) { exit 2 }
exit 0
