#requires -Version 7.0
[CmdletBinding()]
param(
    [string]$Candidate = (Join-Path $PSScriptRoot '../desktop/dist')
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = Split-Path $PSScriptRoot -Parent
$desktop = Join-Path $root 'desktop'
if ($Candidate -match '^[\\/]{2}' -or $Candidate -match '::') { throw 'Use a local candidate directory' }
$Candidate = [IO.Path]::GetFullPath($Candidate)
for ($dir = [IO.DirectoryInfo]::new($Candidate); $null -ne $dir; $dir = $dir.Parent) {
    if ($dir.Exists -and ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Candidate directories must not be links'
    }
}
$checks = [ordered]@{}
function Add-Check([string]$Name, [bool]$Pass, [string]$Detail) {
    $checks[$Name] = [ordered]@{ passed = $Pass; detail = $Detail }
}
function Test-LocalFile([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    return ($item -is [System.IO.FileInfo] -and $item.Length -gt 0 -and
        !($item.Attributes -band [IO.FileAttributes]::ReparsePoint))
}
function Read-BuilderValue([string]$Key, [string]$Indent = '') {
    $found = [regex]::Matches($builder, "(?m)^$Indent${Key}:[ \t]*([^#\r\n]+)")
    if ($found.Count -ne 1) { return '' }
    return $found[0].Groups[1].Value.Trim().Trim('"',"'")
}
# Only local regular files with simple names may be referenced by a candidate manifest.
function Test-Attachment($Entry, [string]$Pattern) {
    if ($Entry -isnot [hashtable] -or $Entry['file'] -isnot [string] -or
        $Entry['file'] -notmatch '^[a-z0-9][a-z0-9. _-]*[a-z0-9]$' -or
        $Entry['file'] -notmatch $Pattern -or $Entry['sha256'] -isnot [string] -or
        $Entry['sha256'] -notmatch '^[a-f0-9]{64}$') { return $false }
    $path = Join-Path $Candidate $Entry['file']
    return ((Test-LocalFile $path) -and (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -eq $Entry['sha256'])
}

$pkg = Get-Content "$desktop/package.json" -Raw | ConvertFrom-Json -AsHashtable
$builder = Get-Content "$desktop/electron-builder.yml" -Raw
$version = $pkg['version']
$name = Read-BuilderValue 'productName'
$id = Read-BuilderValue 'appId'
$guid = Read-BuilderValue 'guid' '  '
$parsedGuid = [guid]::Empty
$exe = [regex]::Match($builder, '(?ms)^win:\s*\n(?<block>.*?)(?=^\S|\z)').Groups['block'].Value
Add-Check 'version' ($version -is [string] -and $version -match '^\d+\.\d+\.\d+([+-][0-9a-z.-]+)?$') "$version"
Add-Check 'brand' ($name -match '^Open\s?Agent( Desktop)?$' -and $pkg['name'] -match '^open-?agent(-?desktop)?$' -and
    $exe -match '(?m)^  executableName: *Open ?Agent( Desktop)?\s*$' -and
    $pkg['homepage'] -notmatch 'CherryHQ' -and $pkg['author'] -notmatch 'cherry-ai') "$name / $($pkg['name'])"
Add-Check 'windowsIdentity' ($id -match '^[a-z0-9.-]+\.openagent[a-z0-9.-]*$' -and
    [guid]::TryParse($guid, [ref]$parsedGuid) -and $parsedGuid -ne [guid]::Empty -and
    $parsedGuid -ne [guid]'41a4ccd8-bcc0-5710-9eee-0e164da68057' -and
    $builder -notmatch '(?m)^\s*-\s*["'']?cherrystudio["'']?\s*$') "$id / $guid"
Add-Check 'updates' ($builder -notmatch 'releases\.cherry-ai\.com' -and
    $exe -match '(?m)^  verifyUpdateCodeSignature:\s*true\s*$') 'Require product-owned update policy and Windows signature verification'
$missing = @('out/main/main.js','out/preload/preload.js','out/renderer/windows/main/index.html','out/utility-process/terminal-host.js','build/icon.ico' |
    Where-Object { !(Test-LocalFile (Join-Path $desktop $_)) })
Add-Check 'buildFiles' (!$missing.Count) "Presence only. Missing: $($missing -join ', ')"
Add-Check 'license' ((Test-LocalFile "$desktop/LICENSE") -and
    (Get-Content "$desktop/LICENSE" -Raw) -match 'GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3') 'Desktop license text only'

try {
    $snapshot = & "$PSScriptRoot/Test-WorkbenchEvidence.ps1" | ConvertFrom-Json
    Add-Check 'workbenchSnapshots' ($snapshot.processCases -eq 4 -and $snapshot.commitCrashPoints -eq 4 -and
        $snapshot.themeCount -eq 5 -and $snapshot.memoryActions -eq 4) 'Recorded cases only'
} catch { Add-Check 'workbenchSnapshots' $false 'Missing or invalid recorded workbench cases' }
try {
    $audit = & pwsh -NoProfile -File "$PSScriptRoot/Test-Independence.ps1" -RequireStandalone
    $code = $LASTEXITCODE
    $paths = $audit | ConvertFrom-Json
    Add-Check 'standalone' ($code -eq 0 -and !$paths.referencePathHits.Count -and !$paths.hermesRuntimeHits.Count) "Exit $code. External runtime paths: $($paths.hermesRuntimeHits -join ', ')"
} catch { Add-Check 'standalone' $false 'Unable to validate independence' }

$revision = git -C $root rev-parse HEAD
if ($LASTEXITCODE) { throw 'Cannot resolve source revision' }
$diff = git -C $root status --porcelain --untracked-files=normal -- desktop scripts
Add-Check 'sourceClean' ($LASTEXITCODE -eq 0 -and !$diff) 'Desktop and release scripts at the reported root commit'
$manifest = @{}
$path = Join-Path $Candidate 'release.json'
if (Test-LocalFile $path) {
    try {
        $data = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json -AsHashtable
        if ($data -is [hashtable]) { $manifest = $data }
    } catch { Write-Verbose 'Malformed release.json' }
}
Add-Check 'candidate' ($manifest['version'] -is [string] -and $manifest['version'] -ceq $version -and
    $manifest['commit'] -is [string] -and $manifest['commit'] -ceq $revision) 'release.json must match version and HEAD'
$installer = $manifest['installer']
$valid = Test-Attachment $installer ('^' + [regex]::Escape($name.Replace(' ', '-') + '-' + $version) + '-win-(x64|arm64)-setup\.exe$')
Add-Check 'installer' $valid 'Windows setup file and digest'
foreach ($key in 'source','notices','signature','licenseReview','cleanInstall','realTask','upgrade','rollback','uninstall','tests','acceptance') {
    $entry = $manifest[$key]
    $pattern = if ($key -eq 'source') { '\.(zip|tar\.gz)$' } else { '\.(txt|md|json|log|pdf)$' }
    $ok = $valid -and (Test-Attachment $entry $pattern) -and
        $entry['installerSha256'] -is [string] -and $entry['installerSha256'] -eq $installer['sha256']
    if ($ok -and $key -notin 'source','notices') { $ok = $entry['passed'] -is [bool] -and $entry['passed'] }
    if ($ok -and $key -eq 'acceptance') {
        $ok = $entry['checks'] -is [array] -and $entry['checks'].Count -eq 18 -and
            !@($entry['checks'] | Where-Object { $_ -isnot [bool] -or !$_ }).Count
    }
    Add-Check $key $ok 'Requires matching installer, evidence digest and applicable review results'
}
$blocked = @($checks.Keys | Where-Object { !$checks[$_].passed })
[ordered]@{
    scope = 'Local preflight only. No signature trust, license or publication decision.'
    commit = $revision
    eligibleForReview = !$blocked.Count
    blockers = $blocked
    checks = $checks
} | ConvertTo-Json -Depth 5
if ($blocked.Count) { exit 1 }
exit 0
