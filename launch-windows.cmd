@echo off
setlocal
node.exe -e "const [major,minor]=process.versions.node.split('.').map(Number);process.exit(major>24 || major===24 && minor>=9 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
    echo Install Node.js 24.9 or newer, then try again.
    echo winget install --id OpenJS.NodeJS.LTS -e --source winget
    start "" "%~dp0gui\setup.html"
    pause
    exit /b 1
)
node.exe "%~dp0gui\launch.mjs"
set "launch_exit=%ERRORLEVEL%"
if not "%launch_exit%"=="0" pause
exit /b %launch_exit%
