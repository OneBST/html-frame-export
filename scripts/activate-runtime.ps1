param(
  [Parameter(Mandatory=$true)][string]$RuntimeRoot,
  [ValidateSet('intel','nvidia')][string]$Gpu='nvidia'
)

$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($RuntimeRoot)
$ffmpeg=Join-Path $root 'ffmpeg\bin'
$electron=Join-Path $root 'electron\electron.exe'
$bridgeName=if($Gpu -eq 'intel'){'qsv'}else{'nvenc'}
$bridge=Join-Path $root ($Gpu+'\html-frame-export-'+$bridgeName+'.cjs')
foreach($file in @((Join-Path $ffmpeg 'ffmpeg.exe'),(Join-Path $ffmpeg 'ffprobe.exe'),$electron,$bridge)){
  if(!(Test-Path -LiteralPath $file -PathType Leaf)){throw "Runtime component not found: $file"}
}

$env:HTML_EXPORT_FFMPEG_BIN=$ffmpeg
$env:HTML_EXPORT_ELECTRON=$electron
$env:HTML_EXPORT_SHARED_TEXTURE_BRIDGE=$bridge
Write-Host "html-frame-export runtime activated for $Gpu"
Write-Host "FFmpeg: $ffmpeg"
Write-Host "Electron: $electron"
Write-Host "Bridge: $bridge"
