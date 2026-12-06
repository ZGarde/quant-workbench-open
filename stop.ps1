$ErrorActionPreference = 'Stop'
$envPort = if ($env:QUANT_OPEN_PORT) { [int]$env:QUANT_OPEN_PORT } else { 18961 }
$project = (Get-Item -LiteralPath $PSScriptRoot).FullName
$info = Invoke-RestMethod -Uri "http://127.0.0.1:$envPort/api/context" -TimeoutSec 3
if ($info.product -ne 'quant-workbench-open' -or $info.projectPath -ne $project) { throw 'Different application; stop cancelled.' }
$listener=Get-NetTCPConnection -LocalAddress '127.0.0.1' -State Listen -LocalPort $envPort
if ($listener.OwningProcess -ne $info.pid) { throw 'Listener changed; stop cancelled.' }
$serverProcess=Get-Process -Id $listener.OwningProcess
if ($serverProcess.ProcessName -ne 'node') { throw 'Different process; stop cancelled.' }
$serverProcess.Kill()
