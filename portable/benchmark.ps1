param([Parameter(Mandatory)][string]$Root,[int]$Count=6)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$rootPath=(Resolve-Path -LiteralPath $Root).Path
$exe=Join-Path $rootPath 'DSH-Memory.exe'
$condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'数据集库')
for($i=0;$i -lt $Count;$i++){
  $watch=[Diagnostics.Stopwatch]::StartNew()
  $app=Start-Process -FilePath $exe -WorkingDirectory $rootPath -PassThru
  try {
    $ready=$false
    while($watch.Elapsed.TotalSeconds -lt 35){
      $app.Refresh()
      if($app.HasExited){throw 'Exited before ready'}
      if($app.MainWindowHandle -ne [IntPtr]::Zero){
        try{
          $w=[System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
          $b=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$condition)
          if($b -and $b.Current.IsEnabled -and !$b.Current.IsOffscreen){$ready=$true;break}
        }catch [System.Windows.Automation.ElementNotAvailableException]{}
      }
      Start-Sleep -Milliseconds 30
    }
    if(!$ready){throw "Toolbar unavailable $($app.MainWindowTitle)"}
    $ms=$watch.ElapsedMilliseconds
    Start-Sleep -Seconds 5
    $ps=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name
    $ids=@($app.Id)
    do{
      $more=@($ps | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | ForEach-Object ProcessId)
      $ids+=$more
    }while($more.Count)
    $tree=Get-Process -Id $ids -ErrorAction SilentlyContinue
    [pscustomobject]@{iteration=$i;ms=$ms;workingMiB=[math]::Round(($tree|Measure-Object WorkingSet64 -Sum).Sum/1MB,1);privateMiB=[math]::Round(($tree|Measure-Object PrivateMemorySize64 -Sum).Sum/1MB,1);processes=$tree.ProcessName -join ','}|ConvertTo-Json -Compress
  } finally {
    Start-Sleep -Milliseconds 1200; $app.Refresh();if(!$app.HasExited){[void]$app.CloseMainWindow();if(!$app.WaitForExit(10000)){throw 'Close failed'}}
    Start-Sleep -Milliseconds 900
  }
}
