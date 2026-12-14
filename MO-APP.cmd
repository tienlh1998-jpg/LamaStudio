@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Can cai Node.js de chay Minh Am Studio.
  pause
  exit /b 1
)
node server.mjs --open
pause
