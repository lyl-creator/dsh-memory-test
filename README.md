# DSH 记忆评测

Windows x64 原生 WinUI 3 桌面工具，通过本机 DeepSeek Harness 在单个会话中连续回放历史、插入记忆题，比较关闭插件、浮点检索和 DSH 检索时的表现。

## 快速开始

1. 在 [Releases](https://github.com/lyl-creator/dsh-memory-test/releases/latest) 下载 `DSH-Memory-Windows-x64.zip`，完整解压到可写目录，双击 `DSH-Memory.exe`。便携包采用单文件压缩发布，内置 .NET 10、WinUI 3 / Windows App Runtime、嵌入式 Python 与 PDF 组件。
2. 打开「数据集库」，下载默认的「中文陪伴记忆 2.2 · 112 轮」。选用后预览试卷，确认题目、答案和证据轮次。
3. 在「设置 → 环境与连接」选择本机安装的官网桌面版或 npx 版本的 DeepSeek Harness（自动读取最新版本号，支持一键复制启动命令），回到主页点击「启动 DSH」「打开 DSH」，在浏览器中核对模型、登录和插件状态。外部 Harness 自行管理运行环境。真实调用可能计费。
4. 选择「单次测试」或「新建对照实验」，核对组别后点击「开始评测」。首组有效记录保存后，工具自动锁定对照实验的公共参数。下次打开可选「继续已有实验」。请在 Harness 中手动切换插件并保持模型和版本一致，组别标签不会切换插件。三组有效记录齐全后自动生成对比报告。两组可手动合并。
5. 结果页概览提供 4 张核心指标 KPI 卡片、四维 DSH 插件能力评估与组别直方对比，可核对逐题证据、压缩覆盖、记忆距离、首字延迟、整段用量和插件上报事件（错误归因、哈希粗排与重排、记忆生命周期与增量压缩），支持一键跳转错题/待复核，支持导出 PDF 以及 UTF-8 CSV / Markdown 表格。可选择结束后仅归档本次创建的评测及裁判会话。中途终止保留会话。

左上角菜单可以展开导航。「检查更新」手动查询 GitHub Releases，下载后核对大小与 SHA-256。更新时退出程序，保留原有 data 目录。「设置」可选择跟随系统、浅色或深色主题，配置下次启动时的默认值。进入设置时，数据管理会自动统计各类文件的占用。可按档位删除下载的数据集、逐条删除评测记录或清除可重新生成的试卷缓存。

## 如何解读

- 离线历史注入逐轮经 Harness 提交，历史助手回复来自数据集，考题现场回答。在线多轮生成每轮调用模型。两种模式均保留 Harness 自身压缩机制。额外阈值（含自定义 K Token）仅增加轮前检查，不修改模型窗口。
- 一段回放使用同一会话。独立裁判、跨距离重复和原题延时复测按设计另开会话。未确认全部证据被压缩时，模型可能直接读到原文。
- 记忆题答对率以计划记忆题数为分母，同时展示已判题和待复核数量。插件须提供观测事件，才可计算相应召回与写入指标。
- 旧版的 `data/gui-runs`、`data/datasets`、`data/papers`、`data/timlmembench-zh` 和 `data/theme.txt` 可沿用。升级请在关闭工具后保留原 data 目录。分享时请发送原始 ZIP，切勿上传运行目录。

[数据集](docs/dialogue-datasets.md) · [试卷](docs/papers.md) · [距离测试](docs/distance-tests.md) · [MRCR](docs/windows-mrcr.md) · [评测口径](docs/dsh-evaluation.md) · [迁移验证](docs/native-validation.md)

## 开发

C# 负责 WinUI 3 原生界面（DirectComposition 高刷滚动与 Mica 背景）、Harness 管理、组卷、评测调度、规则与语义评分、对照统计、历史、PDF 与 CSV/Markdown 导出。Python 标准库负责数据转换和本机 Harness Web 协议。便携包唯一的 JavaScript 文件是由 Harness 加载的 `evaluation/replay-web.mjs`。评测程序无需 Bun、Node.js 或 WebView2。

使用 Windows x64、.NET 10 SDK、Python 3.11+ 和 PowerShell 7。构建与使用见 [Windows 项目交接与接手清单](docs/windows-handoff.md) 和 [便携版说明](portable/README.md)。

```powershell
.\build-windows.ps1
py -3 -B evaluation/test_dialogues.py
dotnet run --project tests -c Release -- . --check
py -3 -B portable/build.py
.\portable\smoke.ps1
```
