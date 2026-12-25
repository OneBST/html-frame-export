param(
  [Parameter(Mandatory=$true)][string]$NodeHeaders,
  [Parameter(Mandatory=$true)][string]$SdkInclude
)

$ErrorActionPreference='Stop'
$src=$PSScriptRoot
$out=[IO.Path]::GetFullPath((Join-Path $src '..\nvenc-bridge.node'))
$lib=[IO.Path]::GetFullPath((Join-Path $src '..\electron.lib'))
$node=[IO.Path]::GetFullPath($NodeHeaders)
$sdk=[IO.Path]::GetFullPath($SdkInclude)
foreach($dir in @($node,$sdk)){if(!(Test-Path -LiteralPath $dir -PathType Container)){throw "Include directory not found: $dir"}}

dlltool.exe --dllname electron.exe --def (Join-Path $src 'electron_exports.def') --output-lib $lib
if($LASTEXITCODE){throw 'dlltool failed'}
g++.exe (Join-Path $src 'encoder.cc') -std=c++17 -O2 -Wall -shared `
  "-I$node" "-I$sdk" -o $out $lib -ld3d11 -ldxgi -lole32 `
  -static-libgcc -static-libstdc++
if($LASTEXITCODE){throw 'g++ failed'}
Write-Host "Built $out"
