# html-frame-export

通用的 HTML 固定帧离线导出器。它接收一个本地 HTML、一个半开帧区间 `[start, end)`，输出 3840×2160、60 fps、H.264 MP4，可选加入外部 48 kHz 双声道 AAC 音轨。

包本身不包含 Chromium、FFmpeg、编码器、驱动或项目素材。浏览器和 FFmpeg 由调用方提供，依赖通过 `puppeteer-core` peer dependency 查找。仓库不应提交 `node_modules`、浏览器、视频、日志、临时目录或本机路径。

## 运行条件

- Node.js 20 或更高版本
- 外部 `puppeteer-core`
- `CHROME_PATH` 指向 Chrome 或 Chromium
- `ffmpeg` 和 `ffprobe` 在 PATH 中
- `h264_qsv`、`h264_nvenc` 或 `libx264` 至少有一个可用

## 页面接口

页面在 `DOMContentLoaded` 前或 `window.exportReady` 中准备素材，并提供：

```js
window.renderFrame = async (frame, seconds) => {
  // 将所有状态推进到 frame，并完成画布、DOM、SVG 或 WebGL 绘制
}
```

如果页面已经提供 `window.seekTo(seconds, resume, force, step)`，可以省略 `renderFrame`。导出器会在 `siteReady` 成功后自动建立适配器，并以 `seekTo(seconds, false, false, true)` 推进每一帧。带有 `#screen` 和 `#stage` 的时间线页面还会自动切换到静帧布局、暂停 CSS 动画和隐藏编辑控件。

导出器会暂停页面内的音视频元素。页面应使用固定的帧号和时间推进，避免依赖墙钟、显示器刷新、不可控随机数、直播流和未缓存的网络资源。

## 命令

```sh
node cli.mjs input.html output.mp4 --start 0 --end 1800 --encoder auto
node cli.mjs input.html chapter.mp4 --start 0 --end 1800 --audio master.wav --workers 1
node cli.mjs input.html fast.mp4 --start 0 --end 1800 --backend shared-texture `
  --electron "<deployment Electron>" --bridge "<deployment native bridge>" --encoder nvenc
node cli.mjs - timeline-chapter.mp4 --url "http://127.0.0.1:8767/?still=1&mute=1&air=off" `
  --start 0 --end 1800 --backend shared-texture `
  --electron "<deployment Electron>" --bridge "<deployment native bridge>" --encoder nvenc
```

使用 `--url` 时，位置参数的输入写成 `-`。Electron worker 强制直连代理模式，并只允许时间线本地服务、`data:` 和本地文件资源，避免导出过程中被外部网络请求拖慢或改变画面。

`--settleFrames 1` 是默认值。页面绘制完成后等待一个合成帧即可提交截图。确定性页面可以用 `--settleFrames 0`，需要额外异步绘制时可以用 2。

Intel 机器建议先使用 `--workers 1`。多个页面会共享一个 Chromium 进程，但同时渲染多个页面仍可能争用核显。确认素材和页面允许并行后再增加到 2。

## 性能路线

导出器仍使用通用的 CDP 截图路径，因此不会把 GPU 共享纹理原生句柄带入 npm 包。当前优化包括：

- 去掉原来每帧的第二次 `requestAnimationFrame` 等待
- 使用 `Page.captureScreenshot` 的 `optimizeForSpeed`，仍保持 PNG 无损
- 用有限长度的 FFmpeg 输入队列承接背压
- 用一个 Chromium 进程承载多个页面，减少 GPU 进程和启动开销
- QSV 使用 `format=nv12` 后优先 `hwupload`，并设置有限的硬件帧队列
- QSV 硬件上传失败时自动回退到软件帧上传
- 使用固定的 `n/60` 时间轴和整数 PTS

当前外部 NVENC bridge 在本机通用 Canvas 示例上测得约 39 fps，在 DOM 文本示例上约 23–29 fps。此前七年时间线专用 Canvas/合成页面的 Electron 测试为约 56–110 fps。差异主要来自页面绘制复杂度和 bridge 是否实现 `acquireFast`，不能把通用 DOM 结果当作 GPU 编码器上限。

高性能共享纹理路径使用 Electron 的 `offscreen.useSharedTexture` 加上外部 D3D11、QSV 或 NVENC 桥。它避免 CPU RGBA 读回，桥内部是否需要一次 GPU 复制由适配器决定。包内现在提供了可选的 shared-texture 调度器和 Electron worker，但 Electron 可执行文件与原生桥仍由部署环境提供，不会进入 Git。原生桥需要实现 `acquire(handle,w,h,scale,id)`、`submit()`、`drain()` 和 `abort()`。NVIDIA 桥通常在同一 D3D11 设备上注册 BGRA 纹理并交给 NVENC。Intel 桥需要在 Intel 适配器上打开共享纹理，将 BGRA 转成 NV12 surface，再交给 QSV 或 oneVPL。需要最低延迟时可以额外实现 `acquireFast`，跳过 CPU 读取帧标记，并自行保证 GPU 复制在后续 `submit()` 前完成。桥也可以导出 `create(options)`，根据 `options.encoder` 选择 NVENC 或 QSV，这样两种 GPU 共用同一套页面时钟和校验流程。

## 编码器

`auto` 会依次探测 NVENC、QSV 和 CPU。QSV 探测会先测试硬件上传路径，失败后再测试软件上传路径。最终输出固定为 BT.709、逐行、yuv420p H.264。

设置 `HTML_EXPORT_ELECTRON` 和 `HTML_EXPORT_SHARED_TEXTURE_BRIDGE` 后，`backend=auto` 会优先走 shared-texture。也可以显式传 `--backend shared-texture --electron <path> --bridge <path>`。如果外部桥不可用，显式模式会失败，自动模式才会回退到 CDP 截图。

## 音频和校验

音频由 FFmpeg 按帧区间裁切或补齐到每帧 800 个采样点，统一为 48 kHz 双声道 AAC。浏览器实时音频不会被录入。发布前会校验视频帧数、PTS、黑帧、完整解码帧数、音频时长和解码采样数。失败时保留临时目录供排查，不会覆盖已有输出。

## Node API

```js
import { exportHtml } from './index.mjs'

const report = await exportHtml({
  html: 'input.html',
  output: 'result.mp4',
  start: 0,
  end: 1800,
  encoder: 'auto',
  workers: 1,
  settleFrames: 1,
  chrome: process.env.CHROME_PATH
})
console.log(report.encoder, report.performance.fps)
```

## 测试

```sh
npm test
```

测试只覆盖参数和校验逻辑，不会把浏览器、FFmpeg 或素材下载到仓库。
