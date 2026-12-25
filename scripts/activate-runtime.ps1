param(
  [Parameter(Mandatory=$true)][string]$RuntimeRoot,
  [ValidateSet('intel','nvidia')][string]$Gpu='nvidia',
  [string]$ElectronPath,
  [string]$FfmpegBin
)

$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($RuntimeRoot)
$ffmpeg=$null
$ffmpegCandidates=@()
if($FfmpegBin){$ffmpegCandidates+=[IO.Path]::GetFullPath($FfmpegBin)}
$ffmpegCandidates+=(Join-Path $root 'ffmpeg\bin')
$ffmpegCandidates+=(Join-Path (Split-Path $root -Parent) 'ffmpeg\bin')
foreach($candidate in $ffmpegCandidates){
  if((Test-Path -LiteralPath (Join-Path $candidate 'ffmpeg.exe') -PathType Leaf) -and
     (Test-Path -LiteralPath (Join-Path $candidate 'ffprobe.exe') -PathType Leaf)){
    $ffmpeg=$candidate
    break
  }
}
if(!$ffmpeg){throw "FFmpeg directory not found below $root or its parent"}
$electron=if($ElectronPath){[IO.Path]::GetFullPath($ElectronPath)}else{Join-Path $root 'electron\electron.exe'}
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
