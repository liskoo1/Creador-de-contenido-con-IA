$ErrorActionPreference = 'Continue'
$backendDir = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $backendDir 'logs'
$logFile = Join-Path $logDir 'server.log'
$prevLog = Join-Path $logDir 'server.prev.log'

if (-not (Test-Path $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}

# Rotar log si supera 20 MB
if ((Test-Path $logFile) -and ((Get-Item $logFile).Length -gt 20MB)) {
    Move-Item -Path $logFile -Destination $prevLog -Force -ErrorAction SilentlyContinue
}

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Set-Location $backendDir

$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
Add-Content -Path $logFile -Value "`n================ [$stamp] INICIANDO SERVIDOR (MODO SERVICIO 24/7) ================" -Encoding UTF8

# Ejecutar Node redirigiendo stdout y stderr al log en tiempo real
& node.exe server.js *>> $logFile
$exitCode = $LASTEXITCODE
$stampEnd = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
Add-Content -Path $logFile -Value "================ [$stampEnd] SERVIDOR FINALIZADO (EXIT=$exitCode) ================" -Encoding UTF8
exit $exitCode
