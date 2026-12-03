param(
  [Parameter(Mandatory)][string]$Path,
  [string]$CopyTo = '',
  [int]$Max = 480
)
$ErrorActionPreference = 'Stop'
if ($CopyTo) {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $CopyTo) | Out-Null
  Copy-Item -LiteralPath $Path -Destination $CopyTo -Force
  $Path = $CopyTo
}
Add-Type -AssemblyName System.Drawing
$source = [System.Drawing.Image]::FromFile($Path)
try {
  $scale = [Math]::Min(1.0, $Max / [Math]::Max($source.Width, $source.Height))
  $width = [Math]::Max(1, [int]($source.Width * $scale))
  $height = [Math]::Max(1, [int]($source.Height * $scale))
  $bitmap = New-Object System.Drawing.Bitmap $width, $height
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.DrawImage($source, 0, 0, $width, $height)
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $parameters = New-Object System.Drawing.Imaging.EncoderParameters 1
  $parameters.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 72L
  $stream = New-Object System.IO.MemoryStream
  $bitmap.Save($stream, $codec, $parameters)
  "$width $height $([Convert]::ToBase64String($stream.ToArray()))"
} finally {
  if ($graphics) { $graphics.Dispose() }
  if ($bitmap) { $bitmap.Dispose() }
  $source.Dispose()
}
