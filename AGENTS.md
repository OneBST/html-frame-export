# HTML 逐帧导出

先读 [README](README.md)。本工程的默认运行时在 `cli.mjs` 旁的 `runtime/`。调用方可能是其他工程，勿按其工作目录猜测 Electron。使用当前文件和命令输出判断状态，旧会话中的失败日志仅作历史记录。

## Windows 下使用 agent 验证

1. 在本仓库根目录运行 `node cli.mjs --print-runtime --encoder qsv`，核对完整性级别、Electron、桥、FFmpeg 和 FFprobe 路径。这个命令不渲染。若继承了旧的组件环境变量，可加 `--runtime-root .\runtime`，或在同一 PowerShell 中使用下方脚本显式选中本工程的运行时。
2. 若显示 `Low (S-1-16-4096)`，或在受限工具中遇到 `install_dir_access.cc`、`Renderer launch-failed`、`0xc0000135`，先按工具的审批流程申请在工具沙箱外用普通账号运行相同验证。确认是 `Medium (S-1-16-8192)` 且未提权。工具沙箱和 Electron 浏览器沙箱是两层隔离。保留浏览器沙箱，不要通过改 ACL、复制到公共目录或运行管理员终端来代替验证。
3. 如果用户要求测试迁移或 600 帧导出，先运行 8 帧 doctor，成功后再导出 600 帧示例。若只需预检，运行第一条即可。NVIDIA 机器将 `qsv` 换为 `nvenc`，先确认已部署对应的原生模块。

```powershell
node cli.mjs --doctor --runtime-root .\runtime --backend shared-texture --encoder qsv
node cli.mjs example.html "test-600-$([guid]::NewGuid()).mp4" --end 600 --runtime-root .\runtime --backend shared-texture --encoder qsv
```

4. Windows PowerShell 可能限制 .ps1，直接运行上面的 Node 命令即可，无需更改执行策略。若允许执行本地脚本，也可用 `.\scripts\activate-runtime.ps1 -RuntimeRoot .\runtime -Gpu intel -Verify`。脚本只影响当前 PowerShell。宿主项目的取样命令应与激活放在同一次工具调用中，或在干净会话中使用宿主配置。验收以实际后端、编码器、设备、帧标记、完整解码帧数及有声样片的采样数为准。明确指定共享纹理时不能把截图回退算作成功。
5. 若普通权限仍失败，记录实际路径、完整性级别、子进程类型、退出码和 stderr。核对完整发行包、桥旁的原生模块、驱动和适配器。没有可用的获批普通权限环境时，明确报告验证范围，不能仅凭受限进程报错断言文件缺失。
