param(
  [string]$RuntimeRoot,
  [ValidateSet('auto','intel','nvidia')][string]$Gpu='auto',
  [string]$ElectronPath,
  [string]$FfmpegBin,
  [switch]$Verify,
  [string]$Config
)

$ErrorActionPreference='Stop'
$project=Split-Path -Parent $PSScriptRoot
$cli=Join-Path $project 'cli.mjs'
if($Verify){
  $principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
  $groups=& (Join-Path $env:SystemRoot 'System32\whoami.exe') /groups /fo csv /nh
  $integrity=[regex]::Match(($groups -join ' '),'\bS-1-16-\d+\b').Value
  if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
     $integrity -ne 'S-1-16-8192'){
    throw "Current integrity $integrity. Use a normal, non-elevated PowerShell (Medium integrity, S-1-16-8192). For an agent, request approval to run outside its tool sandbox. Keep the Electron sandbox enabled."
  }
  if($env:HTML_EXPORT_NO_SANDBOX -eq '1'){throw 'Verification requires the browser sandbox.'}
}

# Let the CLI resolve all paths, including a package-local runtime.local.json.
$encoder=@{auto='auto';intel='qsv';nvidia='nvenc'}[$Gpu]
$arguments=@('--print-runtime','--backend','shared-texture','--encoder',$encoder)
if($Config){$arguments+=@('--config',(Resolve-Path -LiteralPath $Config).ProviderPath)}
if($RuntimeRoot){
  $root=(Resolve-Path -LiteralPath $RuntimeRoot).ProviderPath
  $arguments+=@('--runtime-root',$root)
  # Keep compatibility with split installations activated by the old script.
  $legacy=Join-Path (Split-Path $root -Parent) 'ffmpeg\bin'
  if(!$FfmpegBin -and !(Test-Path -LiteralPath (Join-Path $root 'ffmpeg\bin')) -and (Test-Path -LiteralPath $legacy)){
    $FfmpegBin=$legacy
  }
}
if($ElectronPath){$arguments+=@('--electron',(Resolve-Path -LiteralPath $ElectronPath).ProviderPath)}
if($FfmpegBin){$arguments+=@('--ffmpeg-bin',(Resolve-Path -LiteralPath $FfmpegBin).ProviderPath)}
$previousEncoding=[Console]::OutputEncoding
try{
  [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
  $json=& node $cli @arguments
  if($LASTEXITCODE -ne 0){throw 'Cannot resolve the requested runtime.'}
  $runtime=($json -join [Environment]::NewLine) | ConvertFrom-Json
}finally{
  [Console]::OutputEncoding=$previousEncoding
}
foreach($key in @('electron','bridge','ffmpeg','ffprobe')){
  if(!$runtime.$key){throw "Missing $key. Check runtime paths with node cli.mjs --print-runtime --encoder $encoder"}
}
$ffmpeg=Split-Path -Parent $runtime.ffmpeg
if($ffmpeg -ne (Split-Path -Parent $runtime.ffprobe)){throw 'Specify a single -FfmpegBin containing both FFmpeg and FFprobe.'}

$env:HTML_FRAME_EXPORT_HOME=$project
if($Config){$env:HTML_EXPORT_CONFIG=$runtime.config}
$env:HTML_EXPORT_FFMPEG_BIN=$ffmpeg
$env:HTML_EXPORT_ELECTRON=$runtime.electron
$env:HTML_EXPORT_SHARED_TEXTURE_BRIDGE=$runtime.bridge
Write-Host "html-frame-export runtime activated for $Gpu"
Write-Host "FFmpeg: $ffmpeg"
Write-Host "Electron: $env:HTML_EXPORT_ELECTRON"
Write-Host "Bridge: $env:HTML_EXPORT_SHARED_TEXTURE_BRIDGE"

if($Verify){
  $output=Join-Path $project ("test-600-"+[guid]::NewGuid().ToString('N')+'.mp4')
  & node $cli --doctor --backend shared-texture --encoder $encoder
  if($LASTEXITCODE -ne 0){throw 'Doctor failed. No 600-frame test was started.'}
  & node $cli (Join-Path $project 'example.html') $output --end 600 --backend shared-texture --encoder $encoder
  if($LASTEXITCODE -ne 0){throw '600-frame export failed.'}
  Write-Host "Verified 600 frames in $output"
}
