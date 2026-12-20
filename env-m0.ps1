$root="$PSScriptRoot\.m0"
$env:Path="$root\node-v26.15.1-win-x64;$root;$env:Path"
$env:PNPM_HOME="$root\pnpm-home"
$env:PNPM_CONFIG_STORE_DIR="$root\store"
$env:npm_config_cache="$root\npm-cache"
$env:ELECTRON_CACHE="$root\electron-cache"
$env:CS_DEV_PROFILE_ROOT="$root\profile"
$env:NODE_USE_ENV_PROXY='1'
Set-Location "$PSScriptRoot\desktop"
