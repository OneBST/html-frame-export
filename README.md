# html-frame-export

按帧导出本地 HTML，默认生成 3840×2160、60 fps、逐行 H.264 MP4。宽度、高度和帧率可通过 CLI 或 Node API 配置。适用于能按帧号绘制的 DOM、SVG、Canvas 和本地录屏合成页面。

## 先选运行方式

两条路径都要 Node.js 20+、FFmpeg 和 FFprobe。仓库只带 JS 调度代码和计数器示例。浏览器、原生桥、驱动和媒体工具均单独安装。

| 方式 | 需要的外部组件 | 适合的情况 |
| --- | --- | --- |
| `shared-texture` | Windows x64、支持共享纹理的 Electron、匹配的 D3D11 编码桥和显卡驱动 | Intel QSV 或 NVIDIA NVENC。直接在 GPU 上转换纹理，避免整帧 PNG 回读。 |
| `screenshot` | Chrome、Edge 或 Chromium，另需 `puppeteer-core` 24+ 和 FFmpeg 的 PNG 解码器、H.264 编码器 | 没有原生桥、跨平台使用或需要 CPU 编码。 |

**初次使用**可以从截图路径开始。在项目中运行 `npm install --no-save puppeteer-core` 或用 `PUPPETEER_ROOT` 指向已有依赖。选择与本机 Node 版本匹配的 puppeteer-core。若已部署原生桥，只走共享纹理时可省略这一步。

使用 [FFmpeg](https://ffmpeg.org/download.html) 的完整构建。使用 [Electron 官方发行版](https://github.com/electron/electron/releases) 时解压整个运行目录，保留 DLL 和资源文件。Intel 需可用的 oneVPL 硬件实现，NVIDIA 需可用的 NVENC 驱动。**原生桥由部署方另外提供**，需要实现下文的接口。只安装 Electron、显卡驱动或带 QSV 的 FFmpeg 都不能替代这座桥。

## 位置和检测

Windows 可把工具放在同一外部目录，以下仅为建议布局。可以换盘符和目录名。

```text
C:\OtherSoftware\
  ffmpeg\bin\
    ffmpeg.exe
    ffprobe.exe
  html-frame-export-runtime\
    electron\electron.exe
    intel\html-frame-export-qsv.cjs
    intel\intel-vpl.node
    nvidia\html-frame-export-nvenc.cjs
```

每台机器只需所选硬件的桥和它依赖的文件。将**实际包含文件的目录**加入 PATH。检测顺序是显式参数、环境变量、PATH 中的精确文件名。不会递归查目录、枚举磁盘或猜测安装路径。若手动路径无效，请修正或清除覆盖值。只使用可信的 HTML、可执行程序及原生桥。

| 组件 | PATH 中识别的名称 | 手动指定 |
| --- | --- | --- |
| FFmpeg、FFprobe | `ffmpeg`、`ffprobe` | `--ffmpeg-bin` 或 `HTML_EXPORT_FFMPEG_BIN` 指向包含两者的目录 |
| Electron | `electron` | `--electron` 或 `HTML_EXPORT_ELECTRON` 指向实际可执行文件 |
| Intel / NVIDIA / 通用桥 | `html-frame-export-qsv`、`html-frame-export-nvenc`、`html-frame-export-bridge` 加 `.cjs` 或 `.node` | `--bridge` 或 `HTML_EXPORT_SHARED_TEXTURE_BRIDGE` 指向入口文件，允许自定义文件名 |
| Chrome 系浏览器 | `chrome`、`msedge`、`chromium`、`google-chrome`、`chromium-browser` | `--chrome` 或 `CHROME_PATH` 指向实际可执行文件 |
| puppeteer-core | 通过 Node 模块解析 | `PUPPETEER_ROOT` 指向含 `node_modules` 的项目根目录 |

Windows 可执行文件按 `.exe` 查找。多个同名桥按 PATH 目录顺序选择。多显卡机器建议直接指定 `--bridge` 和 `--encoder`。若未检测到组件，按表设置路径，再运行自检。以下 PowerShell 配置只影响当前终端。

```powershell
$tools = 'C:\OtherSoftware'
$runtime = Join-Path $tools 'html-frame-export-runtime'
$env:HTML_EXPORT_FFMPEG_BIN = Join-Path $tools 'ffmpeg\bin'
$env:HTML_EXPORT_ELECTRON = Join-Path $runtime 'electron\electron.exe'
$env:HTML_EXPORT_SHARED_TEXTURE_BRIDGE = Join-Path $runtime 'intel\html-frame-export-qsv.cjs'
node cli.mjs --doctor --backend shared-texture --encoder qsv
```

截图模式另行设置浏览器路径。以下为示例，请按实际位置调整。

```powershell
$env:CHROME_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node cli.mjs --doctor --backend screenshot --encoder auto
```

## 导出与验收

在仓库根目录运行。自检显示可选组件状态，实际导出、解码并校验 8 帧计数器，成功后清理测试文件。未使用的可选组件可以缺省。

```sh
node cli.mjs --doctor
node cli.mjs - timeline.mp4 --url "http://127.0.0.1:8767/?still=1&mute=1&air=off" --end 600 --backend shared-texture
node cli.mjs example.html demo.mp4 --start 0 --end 600
node cli.mjs input.html clip.mp4 --start 120 --end 720 --audio master.wav --encoder auto
node cli.mjs input.html gpu.mp4 --end 600 --backend shared-texture --encoder nvenc
node cli.mjs input.html cpu.mp4 --end 600 --backend screenshot --encoder cpu
```

- 输出文件须为新的 MP4。`--width`、`--height` 和 `--fps` 控制输出规格，默认是 3840、2160 和 60。区间为 `[start,end)`，从 0 开始，600 帧即 10 秒。浏览器静音。音轨以整条时间线的零点对齐，按 48 kHz 与目标帧率计算采样点裁切，输出 48 kHz 双声道 AAC。音轨过短会报错，允许至多一帧的尾部补齐。
- `--backend auto` 优先选已配置的共享纹理。缺少桥或启动失败时，若具备截图组件则改用截图。开始写入原始视频后出错会保留现场。显式指定后端时不跨后端回退。
- `--encoder auto` 在截图路径依次实测 NVENC、QSV、CPU。试编码使用与正式导出一致的 PNG 输入管道。QSV 先试硬件上传，失败后再试普通上传。显式 `qsv`、`nvenc` 不自动换 CPU。`cpu` 使用截图路径的 libx264。
- 截图默认 `--workers 1 --settleFrames 1`。可尝试 1–4 个独立浏览器和 0–2 次刷新等待。每个实例都有前台页面，避免后台标签页暂停绘制。多实例会增加内存和 GPU 占用。
- 共享纹理默认 `--sharedTextureScale 2 --sharedTextureSettleFrames 0`。缩放值 1–4，对 1920×1080 页面建议用 2。使用帧号校验时，页面放在同源的独立画框中，校验条位于画框外，不计入页面高度，也不进入成片。如果页面禁止嵌入或依赖顶层窗口，请选截图模式。
- `performance.fps` 为取帧编码速度，`totalFps` 含启动、封装和验收。共享纹理的 `verifiedMarkers` 为匹配帧数，`misses` 为跳过的未匹配绘制事件。截图路径的 `repeated` 统计连续相同 PNG，静止画面可能正常重复。
- 验收检查分辨率、帧率、连续 PTS、帧数、全黑帧、完整解码和音频采样数。纯黑画面会触发失败。失败目录可能含本机信息和素材，请勿上传。

## 页面与 Node API

如果页面已经提供 `window.seekTo(seconds, resume, force, step)`，可以省略 `renderFrame`。导出器会在 `siteReady` 成功后自动建立适配器，并以 `seekTo(seconds, false, false, true)` 推进每一帧。带有 `#screen` 和 `#stage` 的时间线页面还会自动切换到静帧布局、暂停 CSS 动画和隐藏编辑控件。

使用 `--url` 时，位置参数的输入写成 `-`。Electron 支持指定端口的本机回环地址（127.0.0.1、localhost 或 [::1]），按输入地址的协议、主机和端口匹配本地服务，并允许 data: 和 blob: 资源。页面需使用可信的本地内容。导出器在每帧绘制后检查可见图片，无法解码时会中止。背景图、画布内部素材和自定义异步资源需由页面自行检查。

在页面加载时定义 `window.renderFrame(frame, seconds)`，按绝对帧号绘制，异步绘制和视频定位应在 Promise 完成前结束。可用 `window.exportReady` 提供初始化 Promise。固定随机数、暂停墙钟动画、准备本地字体和素材。见 [计数器](example.html)。

```js
import { exportHtml } from './index.mjs'
const result = await exportHtml({
  html: 'input.html', output: 'result.mp4', start: 0, end: 600,
  encoder: 'auto', backend: 'auto', workers: 1
})
console.log(result.backend, result.encoder, result.performance)
```

可选的 `avcSource(file)` 适合宿主在生成**本地临时 HTML** 时加速短录屏。它用 FFprobe 读取 MP4 视频包，返回一段可嵌入的 JS 表达式。宿主可在生成页面时写入 `const createReader = ${avcSource(file)}`，在浏览器中执行 `const reader = await createReader()`，将 `reader.canvas` 放入画布区域，每帧等待 `reader.draw(源秒数)`，退出镜头后调用 `reader.close()`。它按源时间顺序解码，跳转时从关键帧恢复，无需生成有损代理。

仅支持零起点、逐行、方形像素、无旋转的恒定帧率 H.264 素材，默认上限 64 MiB。源文件不支持时准备阶段会抛错，没有可用 WebCodecs 解码器时工厂返回空值。宿主应保留普通视频定位方案。该表达式内含压缩视频数据，禁止提交临时 HTML。普通 CLI 不会擅自替换页面中的视频元素。

## 外部原生桥接口

Electron 主进程加载本地 CommonJS 或 Node-API 模块，可直接导出桥对象，也可提供 `create(options)` 工厂。桥需匹配运行平台、Electron ABI 或 Node-API 版本和 GPU 适配器。调用保持同步。

| 方法 | 约定 |
| --- | --- |
| `acquire(handle,width,height,scale,id)` | 打开 D3D11 共享 BGRA 纹理，安全取得内容后返回 `{observed,copyMs}`。返回前应完成自身所需的复制或同步，调用方随后释放纹理。 |
| `submit()` | 仅当帧号匹配时编码，返回空值或 `{packet,packetIndex,encodeMs}`。 |
| `drain()` | 依次交付剩余数据包，最后返回 `{count}`。包是无 B 帧、按显示顺序的 Annex B H.264，每帧一包，序号从 0 连续递增。 |
| `abort()` | 失败时释放设备、编码会话与资源。 |

`options` 包括宽高、缩放、帧区间和编码器选择。桥可声明 `encoder` 和 `device` 供诊断。Intel 桥可用 D3D11 Video Processor 将 BGRA 转为 NV12，再提交给 oneVPL。NVIDIA 桥可使用 NVENC 注册 GPU 资源。帧号条在画面下方，每位占 8×8 CSS 像素，低位在左，白为 1，值为 `0xa5000000 | id`。桥只需读回这一小段，编码时裁掉校验条。仅实现 `acquireFast` 的桥由自身保证同步，此时不提供帧号条验证。

## 开发检查

`node --test test.mjs` 不需要显卡。硬件验证请分别在目标机器运行 `--doctor`，再用含转场和实际素材的短片复查。

从源码目录运行 `npm run test:integration`，或用 `node verify-export.mjs --avc` 追加 B 帧、倒序跳转和末帧检查（需要 libx264 和 WebCodecs）。测试使用临时目录和随机本机端口，对已配置的后端分别导出短片，再从解码画面中独立读回帧号和贴底色条。两种后端都可用时还会模拟桥启动异常。缺图、黑帧和中途失败的测试预期会产生错误提示，最后查看 PASS 和退出码。测试不使用外部素材。

### 多显卡适配器选择

可选的 `--adapter` 参数会原样传给外部桥的 `options.adapter`。在 Intel 核显与独立 NVIDIA GPU 同时存在的机器上，可以填写桥支持的 DXGI LUID 或设备标识，让桥固定选择目标适配器。工具不会枚举磁盘、读取注册表或把本机路径写入报告。
