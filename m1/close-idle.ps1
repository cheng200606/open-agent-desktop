$root=(Resolve-Path "$PSScriptRoot/../.m1").Path
Get-ChildItem "$root/hermes-*/config/gateway.pid" | ForEach-Object {
 $eventFile=Join-Path $_.Directory.Parent.FullName 'events.jsonl'
 if((Test-Path $eventFile) -and (Select-String -Path $eventFile -Pattern '"type":"(exit|timeout)"' -Quiet)){
  $gateway=Get-Content $_.FullName -Raw | ConvertFrom-Json
  $proc=Get-CimInstance Win32_Process -Filter "ProcessId=$($gateway.pid)"
  if($gateway.kind -eq 'hermes-gateway' -and $proc.CommandLine -like "*$root\h314\Scripts\python.exe*hermes_cli.main*gateway run*--idle-exit*"){
   Stop-Process -Id $proc.ProcessId
   Write-Output "Closed test gateway $($proc.ProcessId)"
  }
 }
}
