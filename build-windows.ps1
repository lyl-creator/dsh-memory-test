$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$out = New-Item -ItemType Directory -Force -Path 'dist'
$cache = New-Item -ItemType Directory -Force -Path 'data\desktop-sdk'
& "$PSScriptRoot\portable\icon.ps1" $cache.FullName
dotnet publish desktop/DSH-Memory.csproj -c Release -r win-x64 --self-contained true -o $out.FullName -p:DshSingleFile=true "-p:DshIcon=$($cache.FullName)\app.ico"
if ($LASTEXITCODE) { throw 'WinUI 3 build failed' }
Write-Output "Built $out\DSH-Memory.exe"
