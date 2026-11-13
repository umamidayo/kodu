# Generates the Discord Rich Presence art assets into assets/discord/ (512x512 PNGs, Discord's minimum).
# Each file name is the asset key Kodu sends, so upload them as-is at
# discord.com/developers -> your application -> Rich Presence -> Art Assets.
# The language badges come from src/presenceIcons.json; kodu.png is the app icon.
#   powershell -ExecutionPolicy Bypass -File scripts/discord-assets.ps1
Add-Type -AssemblyName System.Drawing
$root = Split-Path $PSScriptRoot -Parent
$out = Join-Path $root "assets\discord"
New-Item -ItemType Directory -Force $out | Out-Null

Copy-Item (Join-Path $root "src-tauri\icons\icon.png") (Join-Path $out "kodu.png") -Force

$size = 512
$icons = Get-Content (Join-Path $root "src\presenceIcons.json") -Raw | ConvertFrom-Json
foreach ($p in $icons.PSObject.Properties) {
    $key = $p.Name; $icon = $p.Value
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = "AntiAlias"
    $g.TextRenderingHint = "AntiAliasGridFit"
    $g.Clear([System.Drawing.Color]::Transparent)

    # Rounded tile, same corner radius as the Kodu icon.
    $r = 112; $d = $r * 2
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc(0, 0, $d, $d, 180, 90)
    $path.AddArc($size - $d, 0, $d, $d, 270, 90)
    $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90)
    $path.AddArc(0, $size - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    $bg = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($icon.bg))
    $g.FillPath($bg, $path)

    # Largest bold label that fits ~75% of the tile width.
    $fmt = New-Object System.Drawing.StringFormat
    $fmt.Alignment = "Center"; $fmt.LineAlignment = "Center"
    $em = 260
    do {
        $font = New-Object System.Drawing.Font "Segoe UI", $em, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
        $w = $g.MeasureString($icon.label, $font).Width
        if ($w -le $size * 0.78) { break }
        $font.Dispose(); $em -= 8
    } while ($em -gt 40)
    $fg = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($icon.fg))
    $g.DrawString($icon.label, $font, $fg, (New-Object System.Drawing.RectangleF 0, 12, $size, $size), $fmt)

    $bmp.Save((Join-Path $out "$key.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    $font.Dispose(); $fg.Dispose(); $bg.Dispose(); $path.Dispose(); $g.Dispose(); $bmp.Dispose()
}
Write-Output "Wrote $((Get-ChildItem $out -Filter *.png).Count) icons to $out"
