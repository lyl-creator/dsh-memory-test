# Run from PowerShell 7 after building the ZIP. Uses only the extracted app and Windows commands.
param([string]$Archive)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$zip = if ($Archive) { (Resolve-Path -LiteralPath $Archive).Path } else { Join-Path $repo 'dist\DSH-Memory-Windows-x64.zip' }
if ((Get-FileHash $zip).Hash -ne ((Get-Content "$zip.sha256") -split ' ')[0]) { throw 'ZIP checksum mismatch' }
$target = New-Item -ItemType Directory -Path (Join-Path $repo ("data\试用 " + [guid]::NewGuid().ToString('N').Substring(0,6)))
$root = Join-Path $target 'DSH-Memory'
$originalPath = $env:PATH
Write-Output "Extracting into $target"
[System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $target.FullName)
if ((Test-Path "$root\data") -or (Get-ChildItem $root -Recurse -Force | Where-Object {
    $_.Name -in 'node.exe','node_modules','npm.cmd','npx.cmd','electron.exe','.npmrc','.env','.git'
})) { throw 'Unexpected data in release' }
try {
    $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
    if (Get-Command node.exe,python.exe,py.exe,npm.cmd,npx.cmd,pnpm.cmd -CommandType Application -ErrorAction SilentlyContinue) { throw 'System tools still visible' }
    & "$root\runtime\python\python.exe" -c "import dialogues, datasets, web_client, ssl; print('Python imports OK')"
    if ($LASTEXITCODE) { throw 'Embedded Python failed' }
    $env:DSH_EVAL_HARNESS = ''
    $launcher = Start-Process "$root\DSH-Memory.exe" -WorkingDirectory $target -PassThru
    for ($i=0; $i -lt 80; $i++) {
        Start-Sleep -Milliseconds 500
        if ($launcher.HasExited) { throw "Launcher exited with code $($launcher.ExitCode)" }
        $launcher.Refresh()
        if ($launcher.MainWindowTitle -eq 'DSH 记忆评测') { $ui = $launcher }
        $server = Get-Process -Name bun -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq "$root\runtime\bun.exe" } | Select-Object -First 1
        if ($ui -and $server) {
            $port = (Get-NetTCPConnection -OwningProcess $server.Id -LocalAddress 127.0.0.1 -State Listen -ErrorAction SilentlyContinue).LocalPort
            if ($port) { break }
        }
    }
    if (!$ui -or !$port) { throw 'The desktop window did not load' }
    $origin = "http://127.0.0.1:$port"
    function Invoke-EvaluationPost($path, $body = @{}) {
        Invoke-RestMethod -Uri ($origin + $path) -Method Post -Headers @{Origin=$origin} -ContentType 'application/json' -Body ($body|ConvertTo-Json) -TimeoutSec 80
    }
    $page = (Invoke-WebRequest $origin).Content
    if (!$page.Contains('id="theme"') -or $page.Contains('模型运行模式') -or $page.Contains('node_modules')) { throw 'Invalid portable UI' }
    $tools = Invoke-RestMethod "$origin/api/environment"
    if (!$tools.portable -or !$tools.engine -or $tools.python -notlike 'Python 3.*') { throw 'Missing portable runtime' }
    $catalog = (Invoke-RestMethod "$origin/api/harness").installations
    if (!$page.Contains('id="harness-choice"') -or !$catalog -or $tools.harness -ne [bool]$catalog.selectedId) { throw 'Invalid Harness discovery' }
    if ($catalog.items | Where-Object { $_.source -eq '项目本地版' }) { throw 'Unexpected bundled Harness' }
    Write-Output "External installations found: $($catalog.items.Count)"
    Write-Output "Window OK, Bun $($tools.engine), $($tools.python)"
    if ((Invoke-RestMethod "$origin/api/runs").items.Count) { throw 'Found history on first launch' }
    foreach ($theme in 'dark','light','system') {
        Invoke-EvaluationPost '/api/theme' @{theme=$theme} | Out-Null
        $page = (Invoke-WebRequest $origin).Content
        if (!$page.Contains('data-theme="' + $theme + '"')) { throw 'Theme not persisted' }
    }
    foreach ($mode in 'live','mock','codebuddy') {
        $r = Invoke-WebRequest "$origin/api/runs" -Method Post -Headers @{Origin=$origin} -ContentType 'application/json' -Body (@{mode=$mode}|ConvertTo-Json) -SkipHttpErrorCheck
        if ($r.StatusCode -ne 400 -or $r.Content -notmatch 'DeepSeek Harness') { throw 'Invalid run mode allowed' }
    }
    Write-Output 'Theme and local Harness checks passed'
    if ((Invoke-RestMethod "$origin/api/harness").state -ne 'stopped') { throw 'Unexpected Harness launch' }
    Start-Sleep -Seconds 2
    if (!$ui.CloseMainWindow() -or !$launcher.WaitForExit(15000) -or $launcher.ExitCode) { throw 'Window did not exit normally' }
    Start-Sleep -Milliseconds 1500
    if ((Get-Process -Name node,bun,python -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$root\*" })) { throw 'Orphan process' }
    Write-Output 'Portable smoke test passed'
} finally {
    $env:PATH = $originalPath
    if ($launcher -and !$launcher.HasExited) { $launcher.Kill() }
}
