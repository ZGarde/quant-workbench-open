$ErrorActionPreference = 'Stop'
$envPort = if ($env:QUANT_OPEN_PORT) { [int]$env:QUANT_OPEN_PORT } else { 18961 }
if ($envPort -lt 1024 -or $envPort -gt 65535) { throw 'Invalid QUANT_OPEN_PORT.' }
$base = "http://127.0.0.1:$envPort"
$project = (Get-Item -LiteralPath $PSScriptRoot).FullName
function Test-Instance {
    try {
        $info = Invoke-RestMethod -Uri "$base/api/context" -TimeoutSec 2
        return ($info.product -eq 'quant-workbench-open' -and $info.projectPath -eq $project)
    } catch { return $false }
}
if (-not (Test-Instance)) {
    $runtime = Join-Path $project 'runtime/node.exe'
    if (-not (Test-Path -LiteralPath $runtime)) {
        $command = Get-Command node.exe -ErrorAction SilentlyContinue
        if (-not $command) {
            Start-Process -FilePath (Join-Path $project 'index.html')
            return
        }
        $runtime = $command.Source
    }
    $worker = Start-Process -FilePath $runtime -ArgumentList 'server.cjs' -WorkingDirectory $project -WindowStyle Hidden -PassThru
    for ($attempt=0; $attempt -lt 24; $attempt++) {
        if (Test-Instance) { break }
        if ($worker.HasExited) { throw 'Port unavailable. Set QUANT_OPEN_PORT to a free port before launching.' }
        Start-Sleep -Milliseconds 250
    }
    if (-not (Test-Instance)) { throw 'The local workbench did not start.' }
}
Start-Process $base
