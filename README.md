# HTML Frame Export

Render local HTML to 4K60 MP4, frame by frame, with optional audio and NVIDIA NVENC, Intel Quick Sync or CPU encoding.

按指定帧号离线绘制本地 HTML，输出 3840×2160、60 fps、H.264、BT.709 MP4。页面负责时间线，导出器负责浏览器、编码、可选音轨和验证。

## 运行条件

- Node.js 20 或更高版本，并满足所选 puppeteer-core 的 Node.js 版本要求。
- 外部提供 puppeteer-core。使用 Node.js 正常模块解析，或设置 PUPPETEER_ROOT 指向已有的含 node_modules 的目录。
- CHROME_PATH 指向已有 Chrome 或 Edge 可执行文件。FFmpeg 和 FFprobe 应在 PATH 中，需包含相应编码器、blackframe 和 metadata 滤镜。
- 本包不含浏览器、编解码器、驱动或二进制文件。只运行可信的本地页面。

## 命令行

首次运行可在仓库根目录执行 `npm install --no-save puppeteer-core`。已有可用依赖时跳过安装。使用 `ffmpeg -version` 和 `ffprobe -version` 确认命令可用，设置 CHROME_PATH 后运行下方示例。单元测试使用 `node --test test.mjs`。

```sh
node cli.mjs example.html demo.mp4 --start 0 --end 60
node cli.mjs example.html clip.mp4 --start 60 --end 180 --audio master.wav --workers 2 --encoder auto
```

帧区间左闭右开，第二条从第 60 帧开始，共 120 帧。音频以整个时间线的零点为起点，按每帧 800 个采样点裁切，输出 48 kHz 双声道 AAC。浏览器内音频不会录入。省略音轨即导出静音视频。输出文件必须尚不存在。

自动模式先实际试编码 4 帧，按 nvenc、qsv、cpu 顺序选择可用编码器。也可指定单一编码器，失败时中止。workers 为 1 至 4，每个工作进程使用独立浏览器。先用小片段评估内存占用和速度。

## 页面接口

页面在 DOMContentLoaded 前定义 window.renderFrame(frame, seconds)，可以返回 Promise。每次调用都应根据绝对帧号绘制完整画面，支持跳帧和乱序。可通过 window.exportReady 提供启动就绪的 Promise。详见 [计数器示例](example.html)。

- 逻辑画布为 1920×1080，像素密度为 2。页面需准备本地字体和资源，外部联网处于关闭状态。
- 固定随机种子，暂停基于墙钟的动画，手动定位 CSS 动画和视频。等待目标视频帧解码完成后再返回。
- 浏览器逐帧回读 PNG，按序送入 FFmpeg，存在回读和色彩转换开销。60 fps 是输出时间基准。硬件加速用于编码。

## 性能与限制

当前实现使用 Chromium 截图、PNG 管道和 FFmpeg。每帧等待页面绘制和两次 requestAnimationFrame，随后执行截图、PNG 编码、传输、解码及色彩转换，最后送入编码器。视频元素频繁 seek 时还可能反复解码关键帧之后的画面。即使硬编启用，导出也可能明显慢于实时播放。

CLI 输出的 performance 包含启动耗时、取帧与编码耗时、实际吞吐率，以及每帧的页面绘制、等待刷新、截图和管道写入平均毫秒数。多浏览器同时工作时这些均值不可直接相加作为总耗时。封装和最终校验另计。

当前版本未实现 D3D11 共享纹理。可优先评估连续解码视频素材以及减少截图回读。Intel QSV 和 CPU 已做短片验证，NVENC 仍需实机确认。

## Node.js

```js
import { exportHtml } from './index.mjs'
const report = await exportHtml({
  html: 'example.html', output: 'result.mp4',
  start: 0, end: 60, encoder: 'auto', workers: 1
})
console.log(report.encoder, report.streams.decodedFrames)
```

校验覆盖视频格式、连续 PTS、帧数、全黑帧、完整解码及音频采样数。纯黑画面会触发失败。相邻截图完全相同会计数，静态画面也可能重复。使用者需复核素材内容和音画对应关系。失败时保留临时目录供排查，日志可能含本机信息，请勿上传。
