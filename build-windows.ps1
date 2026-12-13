$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$version = '1.0.2903.40'
$hash = 'EF128016DD1E51C59178C827ED5B8AA3322C57AFA8675D930F8109505542AD74'
$cache = New-Item -ItemType Directory -Force -Path 'data\desktop-sdk'
$zip = Join-Path $cache 'webview.zip'
if (!(Test-Path $zip)) {
    Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -UseBasicParsing -OutFile $zip
}
if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $hash) { throw 'WebView2 SDK checksum mismatch' }
$sdk = Join-Path $cache 'package'
Expand-Archive -LiteralPath $zip -DestinationPath $sdk -Force
$out = New-Item -ItemType Directory -Force -Path 'dist'
Copy-Item "$sdk\lib\net462\Microsoft.Web.WebView2.Core.dll", "$sdk\lib\net462\Microsoft.Web.WebView2.WinForms.dll", "$sdk\runtimes\win-x64\native\WebView2Loader.dll", "$sdk\LICENSE.txt", "$sdk\NOTICE.txt" $out
& "$PSScriptRoot\portable\icon.ps1" $cache

& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /codepage:65001 /optimize+ /win32manifest:gui\desktop.manifest /win32icon:data\desktop-sdk\app.ico /out:dist\DSH-Memory.exe /r:dist\Microsoft.Web.WebView2.Core.dll /r:dist\Microsoft.Web.WebView2.WinForms.dll gui\desktop.cs gui\windows-job.cs
if ($LASTEXITCODE -ne 0) { throw 'Windows build failed' }
Write-Output "Built $out\DSH-Memory.exe"
