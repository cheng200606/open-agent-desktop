#requires -Version 7.0
[CmdletBinding()]
param(
    [string]$Archive = (Join-Path $PSScriptRoot '../.m0/hermes-local-3f5420ec43b24833bd5bd1a6d0b13ae1.tar.gz'),
    [ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedSha256 = '54192f29b8b4b8e5450e61d30ffc997aad41b4b2741e30314b3c50a9481c10be',
    [string]$Distro = 'Ubuntu'
)
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
function ConvertTo-RehearsalPath([string]$Path) {
    $name = (Resolve-Path -LiteralPath $Path).Path
    $result = wsl.exe -d $Distro --exec wslpath -u $name
    if ($LASTEXITCODE -ne 0 -or !$result) { throw "WSL path conversion failed for $name" }
    $result
}
if ((Get-FileHash -LiteralPath $Archive).Hash -ne $ExpectedSha256) { throw 'Archive SHA256 mismatch' }
$inputPath = ConvertTo-RehearsalPath $Archive
$script = ConvertTo-RehearsalPath (Join-Path $PSScriptRoot 'Test-HermesMigration.py')
# The restore function requires root for renameat2. The harness only targets a new private temporary directory.
$json = wsl.exe -d $Distro -u root --exec /usr/bin/python3 -I -B $script $inputPath $ExpectedSha256
if ($LASTEXITCODE -ne 0 -or !$json) { throw 'Isolated migration regression failed' }
$json -join "`n" | ConvertFrom-Json -Depth 20
