@echo off
chcp 65001 >nul
title Logs en vivo - Creador de Contenido con IA (HelpMeAgro)
cd /d "%~dp0"
if not exist "backend\logs\server.log" (
    echo [INFO] Todavia no existe backend\logs\server.log. Esperando...
)
powershell -NoProfile -Command "Get-Content 'backend\logs\server.log' -Tail 80 -Wait -Encoding UTF8"
