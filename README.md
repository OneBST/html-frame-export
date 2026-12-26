# html-frame-export

按帧导出本地 HTML，生成逐行 H.264 MP4。默认输出为 3840×2160、60 fps，也可以通过 CLI 或 Node API 指定偶数宽高和 1 到 1000 的整数帧率。页面可以使用 DOM、SVG、Canvas、WebGL 或本地录屏素材。

## 运行方式

项目需要 Node.js 20 或更高版本、FFmpeg 和 FFprobe。浏览器、Electron、显卡驱动、原生桥和素材由部署环境提供。

| 后端 | 需要的组件 | 适用情况 |
| --- | --- | --- |
| `shared-texture` | Windows x64、Electron、D3D11 共享纹理桥和对应驱动 | Intel QSV 或 NVIDIA NVENC。页面纹理留在 GPU 路径，避免整帧 PNG 回读。 |
| `screenshot` | Chrome、Edge 或 Chromium、`puppeteer-core` 24+、FFmpeg | 没有原生桥、跨平台运行或需要 CPU 编码。 |

原生桥不随 npm 包发布。它需要实现下文的桥接口，并匹配 Electron ABI、Node-API 版本和目标 GPU。

本项目不依赖 HyperFrames CLI、`sharp` 或 GSAP。`puppeteer-core` 只在截图后端使用，并且是可选 peer dependency。只使用正常工作的共享纹理后端时可以不安装它。

## 免配置运行

把完整的运行时放在 `cli.mjs` 旁的 `runtime/` 目录。导出器始终从自身所在目录查找默认组件，从其他工程调用也一样。使用共享纹理时只需准备与显卡对应的那一种桥。

```text
html-frame-export/
  cli.mjs
  index.mjs
  runtime/
    electron/                     完整发行包，保留 DLL、数据文件和子目录
      electron.exe
      icudtl.dat
      ...
    ffmpeg/bin/
      ffmpeg.exe
      ffprobe.exe
    intel/
      html-frame-export-qsv.cjs
      intel-vpl.node
    nvidia/
      html-frame-export-nvenc.cjs
      nvenc-bridge.node
    chrome/                       可选，截图模式的完整浏览器目录
      chrome.exe
```

`runtime/` 与 `runtime.local.json` 不进 Git 或 npm 包。复制工程时单独带上受信任的运行时，或在新机器上配置已有组件。克隆源码不会自动取得二进制依赖。两种桥的包装脚本和构建说明分别在 [intel](intel/src/BUILD.md) 和 [nvidia](nvidia/src/BUILD.md)。请把对应的包装脚本与编译好的原生模块放在同一目录。

在工程根目录的**普通权限 PowerShell** 中执行。Intel 选择 `qsv`，NVIDIA 选择 `nvenc`。这两条命令直接运行 Node，即使 Windows PowerShell 的执行策略为 `Restricted`，也不需要加载 .ps1 或更改执行策略。已有同名 MP4 时请换输出文件名。

```powershell
node cli.mjs --doctor --runtime-root .\runtime --backend shared-texture --encoder qsv
node cli.mjs example.html test-600.mp4 --end 600 --runtime-root .\runtime --backend shared-texture --encoder qsv
```

如果当前 PowerShell 允许执行本地脚本，也可以用一条命令完成验证。脚本只为当前会话设置组件路径和 `HTML_FRAME_EXPORT_HOME`，检查 Windows 进程处于中完整性级别、未提权，并拒绝 `HTML_EXPORT_NO_SANDBOX=1`。通过 8 帧自检后，脚本在工程目录生成唯一命名的 600 帧示例。省略 `-Verify` 只激活路径。

```powershell
.\scripts\activate-runtime.ps1 -RuntimeRoot .\runtime -Gpu intel -Verify
```

## 自定义运行时

组件在同一外部目录时，把 [runtime.example.json](runtime.example.json) 复制为导出器旁的 `runtime.local.json`，只需修改 `runtimeRoot`。组件分散时可以单独指定路径。下面的配置从同级的 `video-tools` 目录加载 Electron 和桥，从 `ffmpeg/bin` 加载 FFmpeg 和 FFprobe。

```json
{
  "runtimeRoot": "../video-tools",
  "ffmpegBin": "../ffmpeg/bin"
}
```

JSON 中的相对路径以**配置文件所在目录**为准。CLI、环境变量与 Node API 中的显式相对路径以调用方工作目录为准。可用 `--config FILE`、`HTML_EXPORT_CONFIG`、API 的 `config` 或 PowerShell 脚本的 `-Config` 指定其他文件，替代默认本机配置。请只使用可信的配置和桥。导出器不会到输入 HTML 旁查找运行时配置或原生模块。

| JSON 字段 | CLI | 环境变量 | 用途 |
| --- | --- | --- | --- |
| `runtimeRoot` | `--runtime-root` | `HTML_FRAME_EXPORT_RUNTIME` | 含 electron、intel 或 nvidia、ffmpeg 等子目录的根目录 |
| `electron` | `--electron` | `HTML_EXPORT_ELECTRON` | Electron 可执行文件 |
| `bridge` | `--bridge` | `HTML_EXPORT_SHARED_TEXTURE_BRIDGE` | 桥的 .cjs 或 .node 入口，Node API 对应 `sharedTextureBridge` |
| `ffmpegBin` | `--ffmpeg-bin` | `HTML_EXPORT_FFMPEG_BIN` | 同时包含 FFmpeg 和 FFprobe 的目录 |
| `chrome` | `--chrome` | `CHROME_PATH` | Chrome、Edge 或 Chromium 可执行文件 |
| `moduleRoot` | `--module-root` | `PUPPETEER_ROOT` | 用于解析 puppeteer-core 的项目目录，通常包含 node_modules |

查找顺序为 CLI 或 API 参数、环境变量、JSON 配置、包内 `runtime/`、PATH 精确文件名。显式指定根目录会取代低优先级的组件位置，同级单项路径优先。`moduleRoot` 独立使用 Node 模块解析。指定了无效的单项路径时该组件会显示缺失。已有 `ffmpeg/bin` 时两个程序必须配齐。程序不递归搜索磁盘，不读注册表。

```powershell
node cli.mjs --print-runtime --encoder qsv
node cli.mjs --doctor --runtime-root ../video-tools --backend shared-texture --encoder nvenc
node cli.mjs --doctor --config ./runtime.local.json --backend screenshot --encoder auto
```

`--print-runtime` 会显示路径、候选后端和 Windows 进程完整性级别，不启动渲染器。`--doctor` 会实际渲染、封装并解码 8 帧。迁移时检查最终报告中的后端、编码器、设备和已验证帧数。显式指定 `--backend shared-texture` 可防止截图回退掩盖启动问题。

### 在另一台电脑上使用 NVIDIA

先在 [NVIDIA 支持表](https://developer.nvidia.com/video-encode-decode-support-matrix) 核对具体型号的 H.264 YUV 4:2:0 编码能力。两种后端都在运行命令的电脑上工作。路径配置可以复用该机现有工具，不能通过共享目录调用另一台电脑的 GPU。

| 已有环境 | 建议的验证方式 |
| --- | --- |
| Windows x64、完整 Electron 和匹配的 NVIDIA 桥 | 把 `html-frame-export-nvenc.cjs` 和 `nvenc-bridge.node` 一起放入 `runtime/nvidia/`，运行 `.\scripts\activate-runtime.ps1 -RuntimeRoot .\runtime -Gpu nvidia -Verify`。 |
| 已经有单独部署的 NVIDIA 桥 | 在本机 JSON 的 `bridge` 字段填入该桥入口。运行 `node cli.mjs --doctor --backend shared-texture --encoder nvenc`。 |
| 只有浏览器、puppeteer-core 和支持 NVENC 的 FFmpeg | 配好 `chrome`、`moduleRoot` 和 `ffmpegBin`，运行 `node cli.mjs --doctor --backend screenshot --encoder nvenc`。 |
| GPU 不可用 | 截图模式改用 `--encoder cpu`，需要 FFmpeg 包含 libx264。 |

共享纹理要求 Electron 与 NVENC 使用同一块 NVIDIA GPU。双显卡电脑要核对实际适配器和 `device.vendor`。目前原生桥面向 4K60，固定 60 fps，不支持显式选择适配器。迁移时请显式选择编码器和对应厂商的桥，尤其要检查是否沿用了另一台电脑的 `HTML_EXPORT_SHARED_TEXTURE_BRIDGE`。FFmpeg 能列出 `h264_nvenc` 仅表示该版本编入了编码器，能否建立会话还需目标机实测。

### Windows 启动失败排查

- 先核对 `doctor` 打印的 Electron、桥、FFmpeg 路径和 Windows 完整性级别。普通桌面会话通常显示 `Medium (S-1-16-8192)`。管理员窗口或受限工具进程的结果不能代替普通用户测试。
- VS Code 或其他 agent 环境若显示 `Low (S-1-16-4096)`，通过平台审批机制在工具沙箱外用普通账号复测，保留 Electron 的浏览器沙箱。脚本激活和真正导出应放在同一次 PowerShell 调用中。详细步骤见 [AGENTS.md](AGENTS.md)。
- 出现 `install_dir_access.cc` 时，Electron 会[按沙箱令牌检查 icudtl.dat 的读取权限](https://github.com/electron/electron/blob/main/shell/browser/win/install_dir_access.cc)。只看目录上的权限条目不足以确认可以启动。保留旧目录，选用完整、可信的新运行时，在同一个普通权限窗口复测两条命令。无需对整个用户目录授权或关闭浏览器沙箱。
- 出现 `Renderer launch-failed` 时，检查前面的 GPU、渲染进程退出码和 DLL 日志，核对 Electron 文件、驱动和进程限制。缺少 `intel-vpl.node` 或 `nvenc-bridge.node` 时，检查桥脚本旁的原生模块。诊断不会修改 ACL。
- 其他工程通过 Node API 调用时，宿主显式传入的工具路径优先。若独立自检通过而宿主仍指向旧目录，请检查宿主本机配置与环境变量，优先只指定导出器位置，让导出器统一选择运行时。

## 导出

输入区间使用半开区间 `[start,end)`。输出文件必须不存在，导出完成后才会复制到目标路径。验收会检查分辨率、帧率、连续 PTS、帧数、黑帧、完整解码和音频采样数。

```sh
node cli.mjs --doctor
node cli.mjs example.html demo.mp4 --start 0 --end 600
node cli.mjs example.html 720p.mp4 --end 300 --width 1280 --height 720 --fps 30
node cli.mjs input.html clip.mp4 --start 120 --end 720 --audio master.wav --encoder auto
node cli.mjs input.html gpu.mp4 --end 600 --backend shared-texture --encoder nvenc
node cli.mjs input.html intel.mp4 --end 600 --backend shared-texture --encoder qsv --adapter 0:1
node cli.mjs - timeline.mp4 --url "http://127.0.0.1:8767/?still=1&mute=1&air=off" --end 600 --backend shared-texture
```

浏览器默认静音。音频由 FFmpeg 按整条时间线的零点裁切到 48 kHz 双声道 AAC。音频最多允许一帧尾部补齐。`--backend auto` 优先共享纹理，初始化失败时才回退截图后端。显式指定后端时不会跨后端回退。

## 编码器与 Intel 路径

`--encoder auto` 在截图后端依次实测 NVENC、QSV 和 CPU。NVENC 保留高质量 VBR 配置，使用 `p5`、`cq 16` 和无 B 帧设置。QSV 保留硬件上传、`global_quality 20`、`look_ahead 0` 和有限异步深度。

Windows 上的 QSV 探测会依次尝试 D3D11 子设备初始化、普通 QSV 初始化和软件上传。这样可以覆盖 Intel 驱动使用 D3D11 子设备的环境，同时保留旧版 FFmpeg 的兼容路径。共享纹理后端会把 BGRA 纹理交给外部 Intel 桥，由桥负责转换到 NV12 并提交 oneVPL。页面适配器使用请求的帧率，Electron 绘制频率随目标帧率调整，避免低帧率任务产生多余的合成工作。

Intel 核显和 NVIDIA 独立显卡同时存在时，可以用 `--adapter` 传递桥支持的 DXGI LUID 或设备标识。报告中的 `device` 字段会记录桥返回的适配器信息。

如果桥同时提供 `acquire` 和 `acquireFast`，程序优先使用带帧号校验的 `acquire`。只提供 `acquireFast` 的桥必须自行保证 GPU 复制和编码提交之间的同步，此时报告中的 `verifiedMarkers` 为 `null`。

## 页面接口

页面应在加载时定义 `window.renderFrame(frame, seconds)`，并在 Promise 完成前结束所有异步绘制和视频定位。也可以提供 `window.exportReady` 作为初始化 Promise。

```js
import { exportHtml } from './index.mjs'

const result = await exportHtml({
  html: 'input.html',
  output: 'result.mp4',
  start: 0,
  end: 600,
  width: 3840,
  height: 2160,
  fps: 60,
  encoder: 'auto',
  backend: 'auto',
  workers: 1
})

console.log(result.backend, result.encoder, result.performance)
```

已经提供 `window.seekTo(seconds, resume, force, step)` 的时间线页面可以省略 `renderFrame`。页面应固定随机数、暂停墙钟动画、准备本地字体和素材，并避免依赖实时网络流。

`avcSource(file)` 可以把本地 H.264 素材读取器嵌入临时 HTML。它适合短片段和按帧定位场景，宿主页面仍需在每帧等待 `reader.draw(seconds)` 完成，并在结束时调用 `reader.close()`。

## 原生桥接口

Electron 主进程加载桥模块。桥可以直接导出对象，也可以导出 `create(options)` 工厂。

| 方法 | 约定 |
| --- | --- |
| `acquire(handle,width,height,scale,id)` | 打开 D3D11 共享 BGRA 纹理，完成必要的复制或同步，返回 `{observed,copyMs}`。 |
| `submit()` | 仅在帧号匹配时编码，返回空值或 `{packet,packetIndex,encodeMs}`。 |
| `drain()` | 按显示顺序返回剩余 Annex B H.264 数据包，最后返回 `{count}`。 |
| `abort()` | 释放设备、编码会话和资源。 |

桥可以声明 `encoder`、`device`，并接受 `options.adapter`。Intel 桥通常使用 D3D11 Video Processor 把 BGRA 转为 NV12，再提交 oneVPL。NVIDIA 桥可以直接注册 D3D11 纹理给 NVENC。桥由部署方负责验证 GPU 设备、驱动和 DLL。

## 开发检查

单元测试不需要显卡或外部素材。

```sh
node --test test.mjs
```

硬件验证应在目标机器运行 `node cli.mjs --doctor`，再用短片和真实页面复查。本项目已在 Intel Arc 140V、QSV 和共享纹理后端完成短片验证。若后续瓶颈只剩 HTML 页面自身的绘制时间，继续提高编码器吞吐不会缩短总耗时。

## Intel 原生桥的动态输出

GitHub 源码和 Intel 原生桥都支持独立设置输出宽度、高度和整数帧率。宽度和高度必须是正偶数，帧率范围为 1 到 1000。Intel 桥会把请求的帧率传给 D3D11 视频处理器和 oneVPL 编码器，不再固定为 3840x2160 或 60 fps。

桥的可重建源码位于 `intel/src`。生成的 `intel-vpl.node` 依赖目标机器的 Intel 驱动和 oneVPL 运行时，因此不随 Git 提交。`intel/html-frame-export-qsv.cjs` 需要与生成的 `.node` 文件放在同一目录。

## NVIDIA 原生桥

NVIDIA bridge 源码位于 `nvidia/src`，wrapper 位于
`nvidia/html-frame-export-nvenc.cjs`。源码使用 D3D11 共享纹理和 NVIDIA
Video Codec SDK 的 NVENC API，当前保留已验证的 4K60 低延迟配置、三张输入
surface、复制完成查询和帧号校验。构建产物依赖目标机器的 Electron/Node-API
环境、NVIDIA 驱动和 SDK，因此不会进入 npm 包或 Git 的二进制文件。

构建细节见 `nvidia/src/BUILD.md`。修改 NVENC 队列、fence 或 preset 后，应在
RTX 目标机上跑至少 600 帧，并比较 `performance.fps`、`copyMs`、`encodeMs`
和 `verifiedMarkers`。只有不降低现有吞吐且通过连续 PTS 验收时才应替换部署桥。
当前 NVIDIA bridge 明确支持 4K60，wrapper 会拒绝其他帧率和显式适配器参数，
避免产生错误时间戳或误选 GPU。动态帧率和多 NVIDIA 适配器选择应在独立基准
通过后再加入。
