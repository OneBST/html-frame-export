# NVIDIA D3D11 / NVENC bridge

This directory contains the source for the optional NVIDIA shared-texture
bridge. It is separate from the JavaScript renderer and is not included in the
npm package. The bridge uses the NVIDIA Video Codec SDK API, D3D11 shared
textures and Node-API. The generated `nvenc-bridge.node`, SDK headers, DLLs,
Electron files and GPU drivers remain deployment-time files.

## Requirements

- Windows x64
- NVIDIA GPU with NVENC support and a current driver
- Electron matching the deployment process
- MinGW-w64 or MSVC with C++17 support
- NVIDIA Video Codec SDK headers, including `nvEncodeAPI.h`
- Node-API headers matching the host runtime

The checked-in source is the same 4K60 low-latency bridge used for the verified
RTX path. It keeps three D3D11 input surfaces, uses a GPU copy fence, reads the
small verification strip, and submits H.264 with no B frames. Do not change the
queue depth, fence, or NVENC preset before running a 600-frame comparison.
The current bridge deliberately accepts 60 fps only and chooses the first
NVIDIA adapter that can open Electron's shared texture. The wrapper rejects
other frame rates and explicit adapter IDs instead of silently producing a
wrong-timestamp or wrong-device export.

## Build with MinGW-w64

The exact paths are deployment inputs. Run from this `src` directory after
placing the SDK header and Node headers in accessible directories.

```powershell
.\build.ps1 `
  -NodeHeaders $env:NODE_API_HEADERS `
  -SdkInclude $env:NVENC_SDK_INCLUDE
```

Set `NODE_API_HEADERS` to the directory containing `node_api.h` and
`NVENC_SDK_INCLUDE` to the one containing `nvEncodeAPI.h`.
The script writes `../nvenc-bridge.node` and `../electron.lib`. Both are
deployment outputs and are ignored by Git.

The checked-in import definition lists the Node-API exports used by this
bridge. If the deployment Electron changes those exports, regenerate the
definition from that Electron before compiling. The `.node` file is ABI and
platform specific. Keep it beside
`html-frame-export-nvenc.cjs` and point `HTML_EXPORT_SHARED_TEXTURE_BRIDGE` at
that wrapper.

## Verification

From the repository root, place both files from `nvidia/` in `runtime/nvidia/`
alongside the portable runtime described in the [README](../../README.md).
Verify in a normal PowerShell session on the target GPU.

```powershell
.\scripts\activate-runtime.ps1 -RuntimeRoot .\runtime -Gpu nvidia -Verify
```

To use the build output directly without copying it, pass
`--bridge ./nvidia/html-frame-export-nvenc.cjs` to both commands.

```powershell
node cli.mjs --doctor --backend shared-texture --encoder nvenc --bridge ./nvidia/html-frame-export-nvenc.cjs
node cli.mjs example.html test-nvenc.mp4 --end 600 --backend shared-texture --encoder nvenc --bridge ./nvidia/html-frame-export-nvenc.cjs
```

Check the report for `device.vendor` equal to `10de`, continuous PTS, 600
decoded frames and a stable `performance.fps`. A bridge built for another
Electron or Node runtime must be rebuilt before use.
