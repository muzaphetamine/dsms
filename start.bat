@echo off
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo Node.js is not installed.
    echo Please install it from https://nodejs.org and run this file again.
    pause
    exit /b
)

start "" cmd /c "ping -n 3 127.0.0.1 >nul & start http://localhost:3000"
node backend\server.js
pause