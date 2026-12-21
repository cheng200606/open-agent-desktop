#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Archive,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedSha256,
    [string]$Distro = 'Ubuntu',
    [switch]$Install
)
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
$file = (Resolve-Path -LiteralPath $Archive).Path
if ((Get-FileHash -LiteralPath $file).Hash -ne $ExpectedSha256) { throw 'Archive SHA256 mismatch' }
$source = wsl.exe -d $Distro --exec wslpath -u $file
if ($LASTEXITCODE -ne 0 -or !$source) { throw 'WSL path conversion failed' }
$options = @('-d', $Distro)
$mode = 'verify'
if ($Install) {
    $options += @('-u', 'root')
    $mode = 'install'
}
Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'Bundle-Hermes.py') |
    wsl.exe @options --exec /usr/bin/python3 -I - $source $ExpectedSha256 $mode
if ($LASTEXITCODE -ne 0) { throw 'Runtime restore failed' }
