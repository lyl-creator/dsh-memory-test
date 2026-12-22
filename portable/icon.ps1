param([string] $cache)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$bitmap = [Drawing.Bitmap]::new(64, 64)
$g = [Drawing.Graphics]::FromImage($bitmap)
$g.SmoothingMode = 'AntiAlias'
$background = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(0,103,192))
$g.FillEllipse($background, 0, 0, 64, 64)
$background.Dispose()
$pen = [Drawing.Pen]::new([Drawing.Color]::White, 3)
foreach ($y in 22,32,42) {
    $g.DrawLines($pen, [Drawing.Point[]]@([Drawing.Point]::new(12,$y),[Drawing.Point]::new(32,($y+10)),[Drawing.Point]::new(52,$y)))
}
$g.DrawLines($pen, [Drawing.Point[]]@([Drawing.Point]::new(12,22),[Drawing.Point]::new(32,12),[Drawing.Point]::new(52,22)))
$icon = [Drawing.Icon]::FromHandle($bitmap.GetHicon())
$file = [IO.File]::Create((Join-Path $cache 'app.ico'))
try { $icon.Save($file) } finally { $file.Dispose(); $icon.Dispose(); $g.Dispose(); $pen.Dispose(); $bitmap.Dispose() }
