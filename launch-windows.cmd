@echo off
setlocal
where node.exe >nul 2>&1
if errorlevel 1 (
    echo Install Node.js 24.9 or newer, then try again.
    pause
    exit /b 1
)
node.exe "%~dp0gui\launch.mjs"
set "launch_exit=%ERRORLEVEL%"
if not "%launch_exit%"=="0" pause
exit /b %launch_exit%
