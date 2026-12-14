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
[System.IO.File]::AppendAllText($logFile, "`r`n================ [$stamp] INICIANDO SERVIDOR (MODO SERVICIO 24/7) ================`r`n", (New-Object System.Text.UTF8Encoding($false)))

# Ejecutar Node con redireccion nativa de bytes (UTF-8 limpio, sin UTF-16LE espaciado de PowerShell 5.1)
& cmd.exe /c "node.exe server.js >> `"$logFile`" 2>&1"
$exitCode = $LASTEXITCODE
$stampEnd = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
[System.IO.File]::AppendAllText($logFile, "================ [$stampEnd] SERVIDOR FINALIZADO (EXIT=$exitCode) ================`r`n", (New-Object System.Text.UTF8Encoding($false)))
exit $exitCode
