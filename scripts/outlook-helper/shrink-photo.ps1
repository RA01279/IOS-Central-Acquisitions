# scripts/outlook-helper/shrink-photo.ps1
#
# Copies a photo for the exec summary at no more than -MaxSide pixels on its
# long side: JPEG (quality 85), or PNG for logos so transparency survives.
# Decodes with Windows Imaging Component, so pictures saved from a browser as
# WebP/AVIF/HEIC under a .jpg name still work when Windows has the codec.
param([Parameter(Mandatory)][string]$InPath, [Parameter(Mandatory)][string]$OutPath, [int]$MaxSide = 1920, [switch]$Png)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName PresentationCore, WindowsBase
$in = [System.IO.File]::OpenRead($InPath)
try {
  $decoder = [System.Windows.Media.Imaging.BitmapDecoder]::Create($in, [System.Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat, [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
  $frame = $decoder.Frames[0]
} finally { $in.Dispose() }
$source = [System.Windows.Media.Imaging.BitmapSource]$frame
# Camera EXIF orientation (tag 274): 3 = 180, 6 = 90 clockwise, 8 = 270.
$angle = 0
try { switch ([int]$frame.Metadata.GetQuery("/app1/ifd/{ushort=274}")) { 3 { $angle = 180 } 6 { $angle = 90 } 8 { $angle = 270 } } } catch {}
$scale = [Math]::Min(1.0, $MaxSide / [Math]::Max($source.PixelWidth, $source.PixelHeight))
$group = New-Object System.Windows.Media.TransformGroup
$group.Children.Add((New-Object System.Windows.Media.ScaleTransform $scale, $scale))
if ($angle) { $group.Children.Add((New-Object System.Windows.Media.RotateTransform $angle)) }
$resized = New-Object System.Windows.Media.Imaging.TransformedBitmap $source, $group
if ($Png) { $encoder = New-Object System.Windows.Media.Imaging.PngBitmapEncoder }
else {
  # JPEG has no transparency: flatten onto white first.
  $resized = New-Object System.Windows.Media.Imaging.FormatConvertedBitmap $resized, ([System.Windows.Media.PixelFormats]::Bgr24), $null, 0
  $encoder = New-Object System.Windows.Media.Imaging.JpegBitmapEncoder
  $encoder.QualityLevel = 85
}
$encoder.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($resized))
$out = [System.IO.File]::Create($OutPath)
try { $encoder.Save($out) } finally { $out.Dispose() }
Write-Output "OK"
