param([string]$Archive='dist\DSH-Memory-Windows-x64.zip')
$ErrorActionPreference='Stop'
$zip=(Resolve-Path -LiteralPath $Archive).Path
if((Get-FileHash -LiteralPath $zip).Hash -ne (Get-Content -LiteralPath "$zip.sha256").Split(' ')[0]){throw 'ZIP digest mismatch'}
$target=Join-Path (Get-Location) ("data\便携验证-"+[guid]::NewGuid())
[IO.Compression.ZipFile]::ExtractToDirectory($zip,$target)
$root=Join-Path $target 'DSH-Memory'
$oldPath=$env:PATH
try{
    $env:PATH="$env:SystemRoot\System32;$env:SystemRoot"
    $files=Get-ChildItem -LiteralPath $root -File -Recurse
    if($files | Where-Object { $_.Name -match '^(bun|node|electron)\.exe$|webview2|\.env$|\.pdb$|\.sqlite$|\.log$' }){throw 'Unexpected asset'}
    if((Test-Path "$root\data") -or (Test-Path "$root\gui") -or @($files | Where-Object Extension -eq '.mjs').Count -ne 1){throw 'Unexpected project tree'}
    & "$root\runtime\python\python.exe" -B -X utf8 -c 'import datasets,dialogues,timl,web_client; print("Python OK")'
    if($LASTEXITCODE){throw 'Python self-test failed'}
    [void](New-Item -ItemType Directory -Path "$root\data")
    Set-Content -LiteralPath "$root\data\theme.txt" -Value dark -Encoding ascii
    & "$PSScriptRoot\benchmark.ps1" -Root $root -Count 1
    if(Test-Path "$root\data\gui-runs\*\summary.json"){throw 'Dirty first launch'}
    Write-Output "Smoke passed: $root"
}finally{$env:PATH=$oldPath}
