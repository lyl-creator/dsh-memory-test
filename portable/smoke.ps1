# Run from PowerShell 7 after building the ZIP. Uses only the extracted app and Windows commands.
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$zip = Join-Path $repo 'dist\DSH-Memory-Windows-x64.zip'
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
    if (!$page.Contains('data-portable="true"') -or !$page.Contains('离线演示') -or $page.Contains('node_modules')) { throw 'Invalid portable UI' }
    $tools = Invoke-RestMethod "$origin/api/environment"
    if (!$tools.portable -or !$tools.engine -or $tools.harness -or $tools.python -notlike 'Python 3.*') { throw 'Missing portable runtime' }
    Write-Output "Window OK, Bun $($tools.engine), $($tools.python)"
    if ((Invoke-RestMethod "$origin/api/runs").items.Count) { throw 'Found history on first launch' }
    $run = Invoke-EvaluationPost '/api/runs' @{
        dataset='builtin'; mode='mock'; demo=$true
        groups='native'; limit=1; repeat=1
    }
    $url = "/api/runs/$($run.id)"
    for ($i=0; $i -lt 600; $i++) {
        Start-Sleep -Milliseconds 500
        $result = Invoke-RestMethod ($origin + $url)
        if ($result.status -ne 'running') { break }
        if ($i % 30 -eq 0) { Write-Output ($result.log -split "`n" | Where-Object { $_ } | Select-Object -Last 1) }
    }
    if ($result.status -ne 'completed' -or !$result.summary.groups.Count) { throw "Mock run failed: $($result.log)" }
    $rows = (Get-Content (Join-Path $root "data\gui-runs\$($run.id)\turns.jsonl")).Count
    if ($rows -ne 13) { throw 'Incomplete demo' }
    if ($result.summary.groups[0].runs -ne 1 -or $result.summary.harness -ne '未使用') { throw 'Not a demo' }
    $pdf = Invoke-WebRequest ($origin + $url + '/pdf') -Method Post -Headers @{Origin=$origin} -TimeoutSec 75
    if ([Text.Encoding]::ASCII.GetString($pdf.Content,0,5) -ne '%PDF-') { throw 'Invalid PDF' }
    Write-Output "Offline evaluation OK, PDF $($pdf.Content.Length) bytes"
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
