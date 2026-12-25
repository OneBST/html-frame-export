# Intel D3D11 / oneVPL bridge

This host-local bridge is separate from the JavaScript repository. The entry point is `intel/html-frame-export-qsv.cjs`. Keep `intel-vpl.node` beside it. Requires x64 Windows, an Intel GPU with hardware AVC encoding, and the oneVPL dispatcher in System32. The active Intel driver supplies the media runtime. The adapter name and LUID are reported after opening a hardware session. If the GPU selected by Electron cannot share textures with the first Intel adapter, use the screenshot backend.

This build uses Electron 45.8.2, Zig 0.14.1 and Intel libvpl 2.17.0 headers. Run the following commands from this source directory in PowerShell to rebuild the binary after closing all exports.

```powershell
$build = Join-Path $env:LOCALAPPDATA 'html-frame-export-runtime'
$zig = Join-Path $build 'tools\zig-x86_64-windows-0.14.1\zig.exe'
$headers = Join-Path $build 'libvpl-2.17.0\api'
& $zig cc -target x86_64-windows-gnu -O2 -std=gnu11 "-I$headers" -shared addon.c -o ..\intel-vpl.node -ld3d11 -ldxgi
```

Run `node cli.mjs --doctor --encoder qsv --backend shared-texture` from the JS project after activating the environment. Default ICQ quality is 18. Override via `HTML_EXPORT_QSV_QUALITY` in the range 1 to 51. Lower numbers request higher quality. The bridge accepts any positive even width and height supported by the GPU, and an integer frame rate from 1 to 1000. The requested frame rate is passed to the D3D11 processor and oneVPL encoder. It submits video-memory surfaces without B-frames. The surface queue depth is 4. Only a single row of the verification strip is mapped back to the CPU. The bridge is scoped to the lifetime of one isolated Electron worker.
