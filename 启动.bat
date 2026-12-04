@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"

rem --- 0) Clear leftover Electron env ---
set "ELECTRON_RUN_AS_NODE="

rem --- 1) Kill leftover electron first ---
taskkill /F /IM electron.exe /T 2>nul
timeout /t 1 /nobreak >nul

rem --- 2) Use system Node + npm if both available ---
where node >nul 2>nul
if errorlevel 1 goto FIND_BUNDLED
where npm >nul 2>nul
if errorlevel 1 goto FIND_BUNDLED
goto RUN

rem --- 3) Otherwise use Trae bundled Node ---
:FIND_BUNDLED
set "NODE_DIR="
for /d %%D in ("%USERPROFILE%\.trae-cn\sdks\versions\node\*") do (
  if exist "%%~D\npm.cmd" set "NODE_DIR=%%~D"
)
if not defined NODE_DIR (
  for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
    if exist "%%~D\npm.cmd" set "NODE_DIR=%%~D"
  )
)
if not defined NODE_DIR (
  echo [ERROR] Node.js not found. Please install Node.js from nodejs.org
  pause
  exit /b 1
)
set "PATH=%NODE_DIR%;%PATH%"
echo [INFO] Using bundled Node: %NODE_DIR%

:RUN
echo [INFO] Starting ESD Screen Monitor...
call npm start

if errorlevel 1 (
  echo.
  echo [ERROR] Failed to start.
  pause
)
