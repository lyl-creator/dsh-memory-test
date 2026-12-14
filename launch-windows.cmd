@echo off
setlocal
if exist "%~dp0dist\DSH-Memory\DSH-Memory.exe" goto portable
if exist "%~dp0dist\DSH-Memory-Windows-x64.zip" goto unpack

rem Source checkout without a portable build.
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

:portable
if not exist "%~dp0dist\DSH-Memory\runtime\bun.exe" goto unpack
if not exist "%~dp0dist\DSH-Memory\runtime\python\python.exe" goto unpack
if exist "%~dp0data\eval-harness\node_modules\.bin\dsh.cmd" set "PATH=%PATH%;%~dp0data\eval-harness\node_modules\.bin"
start "" /d "%~dp0dist\DSH-Memory" "%~dp0dist\DSH-Memory\DSH-Memory.exe"
exit /b %errorlevel%

:unpack
echo Extract the complete DSH-Memory-Windows-x64.zip into the dist folder first.
pause
exit /b 1
