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

## 外部文件布局

Windows 可以采用下面的目录布局，盘符和目录名可以自行调整。

Electron 的安装目录及其所有父目录需要允许 `ALL APPLICATION PACKAGES` 读取和执行。Windows 上建议把 Electron 放在 `C:\Program Files\html-frame-export-runtime\electron` 这类系统安装目录。自定义目录需要单独检查 ACL，避免给包含其他软件的宽目录放开权限。

```text
C:\OtherSoftware\
  ffmpeg\bin\
    ffmpeg.exe
    ffprobe.exe
  html-frame-export-runtime\
    electron\electron.exe
    intel\html-frame-export-qsv.cjs
    nvidia\html-frame-export-nvenc.cjs
    nvidia\nvenc-bridge.node
```

检测顺序是显式参数、环境变量、PATH 中的精确文件名。程序不会递归搜索磁盘、读取注册表或猜测安装路径。

| 组件 | PATH 名称 | 手动指定 |
| --- | --- | --- |
| FFmpeg 和 FFprobe | `ffmpeg`、`ffprobe` | `--ffmpeg-bin` 或 `HTML_EXPORT_FFMPEG_BIN`，指向包含两者的目录 |
| Electron | `electron` | `--electron` 或 `HTML_EXPORT_ELECTRON` |
| 原生桥 | `html-frame-export-qsv`、`html-frame-export-nvenc`、`html-frame-export-bridge` 加 `.cjs` 或 `.node` | `--bridge` 或 `HTML_EXPORT_SHARED_TEXTURE_BRIDGE` |
| Chrome 系浏览器 | `chrome`、`msedge`、`chromium` 等 | `--chrome` 或 `CHROME_PATH` |
| puppeteer-core | Node 模块解析 | `PUPPETEER_ROOT` 指向含 `node_modules` 的目录 |

先运行自检可以确认外部组件是否可见。

```powershell
$tools = 'C:\OtherSoftware'
$runtime = Join-Path $tools 'html-frame-export-runtime'
$env:HTML_EXPORT_FFMPEG_BIN = Join-Path $tools 'ffmpeg\bin'
$env:HTML_EXPORT_ELECTRON = Join-Path $runtime 'electron\electron.exe'
$env:HTML_EXPORT_SHARED_TEXTURE_BRIDGE = Join-Path $runtime 'intel\html-frame-export-qsv.cjs'
node cli.mjs --doctor --backend shared-texture --encoder qsv
```

仓库提供了 NVIDIA bridge 的可重建源码。NVIDIA 机器可以把生成的
`nvenc-bridge.node` 放在 `nvidia` 目录，再运行：

```powershell
.\scripts\activate-runtime.ps1 -RuntimeRoot 'C:\OtherSoftware\html-frame-export-runtime' -Gpu nvidia
node cli.mjs --doctor --backend shared-texture --encoder nvenc
```

如果 Electron 按 Windows ACL 要求安装在 `Program Files`，可以额外指定路径：

```powershell
.\scripts\activate-runtime.ps1 -RuntimeRoot 'C:\OtherSoftware\html-frame-export-runtime' -ElectronPath 'C:\Program Files\html-frame-export-runtime\electron\electron.exe' -Gpu intel
node cli.mjs --doctor --backend shared-texture --encoder qsv
```

Intel 和 NVIDIA 目录并列存在。激活脚本按 `-Gpu` 选择 bridge，不会把 Intel
bridge 默认带到 NVIDIA 机器。没有 NVIDIA 原生 bridge 时仍可用 screenshot
后端和 `--encoder nvenc`。

截图后端需要另行设置浏览器和 puppeteer-core。

```powershell
$env:CHROME_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node cli.mjs --doctor --backend screenshot --encoder auto
```

如果 Windows 沙箱策略阻止 Chrome 读取安装目录，可以临时设置 `HTML_EXPORT_NO_SANDBOX=1` 再运行自检。这个开关会降低浏览器隔离强度，只适合可信的本地 HTML 和受控机器。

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
