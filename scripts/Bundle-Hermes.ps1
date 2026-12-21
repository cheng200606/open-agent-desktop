#requires -Version 7.0
[CmdletBinding()]
param([string]$Distro = 'Ubuntu')
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
$root = Split-Path -Parent $PSScriptRoot
$folder = Join-Path $root '.m0'
[void](New-Item -ItemType Directory -Path $folder -Force)
$file = Join-Path $folder ("hermes-local-{0}.tar.gz" -f [guid]::NewGuid().ToString('N'))
$target = wsl.exe -d $Distro --exec wslpath -u $file
if ($LASTEXITCODE -ne 0 -or !$target) { throw 'WSL path conversion failed' }
Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'Bundle-Hermes.py') |
    wsl.exe -d $Distro --exec /usr/bin/python3 -I - $target
if ($LASTEXITCODE -ne 0) { throw 'Runtime export or isolated restore failed' }
Get-FileHash -LiteralPath $file | Format-List
