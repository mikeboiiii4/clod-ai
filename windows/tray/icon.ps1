# Clod AI icon: a bold clay "spark swirl" with a "clod" wordmark (48 px and up) on a dark espresso square.
# A nod to the "spark/burst" style of AI app marks, in its own colors and shape: curved pinwheel rays, not a copy of any real logo.
# Small sizes use fewer, thicker rays so they stay crisp.
# Dot-source this file, then call New-IconPng <size> to get PNG bytes.
Add-Type -AssemblyName System.Drawing

function New-IconPng([int]$s) {
  $bmp = New-Object System.Drawing.Bitmap $s, $s
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.PixelOffsetMode = 'HighQuality'
  $small = $s -le 32
  $C = { param($a, $r, $gg, $b) [System.Drawing.Color]::FromArgb($a, $r, $gg, $b) }

  # background: rounded square, dark espresso
  $r = [Math]::Max(2.0, $s * 0.22); $d = $r * 2; $e = $s - 0.5
  $bg = New-Object System.Drawing.Drawing2D.GraphicsPath
  $bg.AddArc(0, 0, $d, $d, 180, 90); $bg.AddArc($e - $d, 0, $d, $d, 270, 90)
  $bg.AddArc($e - $d, $e - $d, $d, $d, 0, 90); $bg.AddArc(0, $e - $d, $d, $d, 90, 90); $bg.CloseFigure()
  $back = [System.Drawing.Drawing2D.LinearGradientBrush]::new([System.Drawing.PointF]::new(0, 0), [System.Drawing.PointF]::new(0, $s), (& $C 255 52 40 32), (& $C 255 30 23 18))
  $g.FillPath($back, $bg)

  # the swirl: bold curved rays around a small core, clay -> sand. With a "clod" wordmark under it from 48 px up.
  $text = $s -ge 48
  $cx = $s / 2; $cy = if ($text) { $s * 0.4 } else { $s / 2 }
  $k = if ($text) { 0.72 } else { 1.0 }        # swirl scale (smaller when the word sits under it)
  $rays = 6; $bend = 45
  $clay = [System.Drawing.Drawing2D.LinearGradientBrush]::new([System.Drawing.PointF]::new(0, $s * 0.12), [System.Drawing.PointF]::new($s, $s * 0.88), (& $C 255 230 176 120), (& $C 255 184 112 66))
  $w = $s * $(if ($small) { 0.13 } else { 0.105 }) * $k
  $pen = New-Object System.Drawing.Pen $clay, $w
  $pen.StartCap = 'Round'; $pen.EndCap = 'Round'
  $rin = $s * 0.16 * $k; $rout = $s * 0.37 * $k
  $P = { param($rr, $deg) $a = $deg * [Math]::PI / 180; [System.Drawing.PointF]::new($cx + $rr * [Math]::Cos($a), $cy + $rr * [Math]::Sin($a)) }
  for ($i = 0; $i -lt $rays; $i++) {
    $deg = ($i / $rays) * 360 - 90
    $g.DrawBezier($pen, (& $P $rin $deg), (& $P ($rin + ($rout - $rin) * 0.4) ($deg + $bend * 0.15)), (& $P ($rin + ($rout - $rin) * 0.75) ($deg + $bend * 0.55)), (& $P $rout ($deg + $bend)))
  }
  $core = $s * $(if ($small) { 0.1 } else { 0.085 }) * $k
  $g.FillEllipse($clay, [single]($cx - $core), [single]($cy - $core), [single]($core * 2), [single]($core * 2))

  if ($text) {
    $g.TextRenderingHint = 'AntiAliasGridFit'
    $family = if ((New-Object System.Drawing.Text.InstalledFontCollection).Families.Name -contains 'Segoe UI Variable Display') { 'Segoe UI Variable Display' } else { 'Segoe UI' }
    $font = New-Object System.Drawing.Font $family, ([single]($s * 0.2)), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
    $fmt = New-Object System.Drawing.StringFormat; $fmt.Alignment = 'Center'; $fmt.LineAlignment = 'Center'
    $ink = New-Object System.Drawing.SolidBrush (& $C 255 240 214 182)
    $g.DrawString('clod', $font, $ink, [System.Drawing.RectangleF]::new(0, $s * 0.68, $s, $s * 0.24), $fmt)
  }
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  , $ms.ToArray()
}
