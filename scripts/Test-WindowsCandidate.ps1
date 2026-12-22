#requires -Version 7.0
[CmdletBinding()]
param(
    [string]$Candidate = (Join-Path $PSScriptRoot '../.m0/candidate-x64'),
    [string]$SevenZip = (Join-Path $env:ProgramFiles '7-Zip/7z.exe')
)
$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$Candidate = (Resolve-Path -LiteralPath $Candidate).Path
$version = (Get-Content "$project/desktop/package.json" -Raw | ConvertFrom-Json).version
$installer = Join-Path $Candidate "Open-Agent-Desktop-$version-win-x64-setup.exe"
$expected = (Get-FileHash -LiteralPath $installer).Hash
if (!(Test-Path -LiteralPath $SevenZip -PathType Leaf)) { throw '7-Zip executable not found' }
$work = Join-Path $project ('.m0/check-' + [guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $work)
try {
    # Read both container layers without invoking NSIS or writing registry entries.
    & $SevenZip e $installer '$PLUGINSDIR\app-64.7z' "-o$work" -bd -y | Out-Null
    if ($LASTEXITCODE) { throw 'Invalid NSIS payload' }
    $payload = Join-Path $work 'app-64.7z'
    & $SevenZip x $payload "-o$work/app" -bd -y | Out-Null
    if ($LASTEXITCODE) { throw 'Payload extraction failed' }
    $app = Join-Path $work 'app'
    $exe = Join-Path $app 'Open Agent Desktop.exe'
    foreach ($item in 'Open Agent Desktop.exe','resources/app.asar','resources/licenses/Open-Agent-Desktop-AGPL-3.0.txt',
        'resources/licenses/THIRD_PARTY_NOTICES.md','resources/app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64/conpty.node',
        'resources/app.asar.unpacked/node_modules/better-sqlite3/prebuilds/win32-x64.node') {
        $actual = (Get-FileHash -LiteralPath (Join-Path $app $item)).Hash
        if ($actual -ne (Get-FileHash -LiteralPath (Join-Path "$Candidate/win-unpacked" $item)).Hash) {
            throw "Unpacked file mismatch: $item"
        }
    }
    if ((Get-FileHash -LiteralPath "$app/resources/licenses/Open-Agent-Desktop-AGPL-3.0.txt").Hash -ne
        (Get-FileHash -LiteralPath "$project/desktop/LICENSE").Hash) { throw 'License mismatch' }
    $env:OPENAGENT_SMOKE_EXECUTABLE = $exe
    . "$project/env-m0.ps1"
    node "$PSScriptRoot/Check-Welcome.mjs"
    if ($LASTEXITCODE) { throw 'Packaged Electron acceptance failed' }
    if ((Get-FileHash -LiteralPath $installer).Hash -ne $expected) { throw 'Candidate changed during tests' }
    [ordered]@{
        version = $version
        installerSha256 = $expected
        signature = [string](Get-AuthenticodeSignature -LiteralPath $installer).Status
        passed = $true
        scope = 'Extracted NSIS application, isolated Electron welcome screen, provider setup and workbench navigation. No installation, update or uninstall.'
    } | ConvertTo-Json | Set-Content -LiteralPath "$Candidate/packaged-tests.json"
} finally {
    Remove-Item Env:OPENAGENT_SMOKE_EXECUTABLE -ErrorAction SilentlyContinue
    $resolved = (Resolve-Path -LiteralPath $work).Path
    if ((Split-Path $resolved -Parent) -eq (Resolve-Path "$project/.m0").Path -and
        (Split-Path $resolved -Leaf) -match '^check-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
