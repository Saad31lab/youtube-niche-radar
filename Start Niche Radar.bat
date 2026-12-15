@echo off
rem Double-click to start the Niche Radar dashboard (Windows).
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and run this file again.
  pause
  exit /b 1
)
start "" http://localhost:4747
echo Niche Radar is running at http://localhost:4747 - keep this window open. Close it to stop the tool.
node research\ui\server.mjs
pause
