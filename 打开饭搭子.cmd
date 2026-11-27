@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "NODE=C:\Users\Lenovo\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if not exist "%NODE%" set "NODE=node"

"%NODE%" --version >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js was not found.
  echo Please install Node.js 20+ or run this project on the original computer.
  echo.
  pause
  exit /b 1
)

echo.
echo Starting fandazi local server...
echo Keep this window open while using the site.
echo Address: http://127.0.0.1:4173
echo.

start "" /min powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:4173'"

"%NODE%" "%~dp0scripts\serve.mjs" 4173

echo.
echo Server stopped. Press any key to close.
pause >nul
