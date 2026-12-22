@echo off
setlocal
cd /d "%~dp0"
if exist "dist\DSH-Memory\DSH-Memory.exe" (
  start "" "dist\DSH-Memory\DSH-Memory.exe"
  exit /b 0
)
if not exist "dist\DSH-Memory.exe" (
  powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0build-windows.ps1"
  if errorlevel 1 (
    echo Download and extract the portable ZIP or install the .NET 10 SDK.
    pause
    exit /b 1
  )
)
start "" "dist\DSH-Memory.exe"
