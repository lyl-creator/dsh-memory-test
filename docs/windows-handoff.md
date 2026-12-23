# DSH 记忆评测 · Windows 项目交接

本文记录 `v2.2.1` WinUI 3 单文件桌面版架构、维护入口与验证流程。

## 1. 当前架构与交付状态

正式应用采用 **C#、WinUI 3（Windows App SDK 2.7.2）和 .NET 10**，以单文件自包含压缩方式发布（`DSH-Memory.exe`）。

```text
WinUI 3 桌面窗口（DirectComposition 高刷滚动 · Mica 背景 · NavigationView）
  └─ Engine.Call → Dispatch（进程内调用）
       ├─ 数据集转换与试卷准备 → Python → replay.jsonl / paper.json
       ├─ 回放与判分 → Python web_client.py ↔ 本机 Harness Web
       │                                      └─ replay-web.mjs / 被测插件 / 模型
       └─ 观测事件、判分和统计 → gui-runs → WinUI 3 结果页 / SkiaSharp PDF / CSV & Markdown 导出
```

- **便携包**：`dist/DSH-Memory-Windows-x64.zip` 包含单文件 `DSH-Memory.exe`（内置 .NET 10、WinUI 3 / Windows App Runtime 与 PDF 组件）、15 个 `evaluation/` 运行文件、嵌入式 Python 与许可文件。
- **用户数据**：保存在 `data/`（`datasets/`、`timlmembench-zh/`、`gui-runs/`、`papers/`、`theme.txt`、`preferences.json`）。升级时保留 `data/` 目录。不要提交或分享运行目录。

## 2. 维护入口

| 入口 | 职责 |
|---|---|
| `desktop/App.xaml(.cs)`、`GlobalUsings.cs`、`Ui.cs` | 应用入口、主题切换、DWM 标题栏同步、原生 `ScrollViewer`（Windows 11 DirectManipulation 滚轮与触控板手感、滚动条防遮挡通道）、`DshComboBox` 光标修复、自定义窗口标题栏图标、对话框与通用控件。 |
| `desktop/Workbench.cs`、`Navigation.cs`、`Settings.cs` | 主窗口布局、评测中关闭窗口二次确认、`NavigationView` 覆盖式侧边栏、Windows 11 风格全宽设置页、评测配置表单（含自定义 K 历史压缩阈值与下拉悬浮说明）、自适应轮询。 |
| `desktop/Dialogs.cs`、`Experiments.cs`、`Storage.cs`、`Updates.cs` | 数据集库、环境与连接（桌面版实时版本探测与 npx 切换、一键复制命令）、虚拟化评测记录（`ItemsRepeater`）、对照实验、占用统计与清理、GitHub Releases 更新检查。 |
| `desktop/Results.cs`、`Report.cs`、`Export.cs`、`Pdf.cs` | 结果页（KPI 卡片、四维 DSH 插件能力评估、组别直方对比、`SelectorBar` 懒加载标签、向量衰减曲线、错题与待复核一键直达、虚拟化逐题判定）、研究观测表格、UTF-8 BOM CSV/Markdown 与 SkiaSharp PDF 导出。 |
| `desktop/Engine.cs`、`WindowsJob.cs` | 根目录解析（兼容单文件自解压路径）、进程内路由、Python 调用、子进程生命周期管理。 |
| `desktop/Core/*.cs` | 本机 Harness 探测与托管、固定试卷、距离/延时方案、回放执行、规则与语义评分、遥测聚合（粗排/重排、生命周期、增量压缩、错误归因）、对照统计与缓存。 |
| `evaluation/` | 数据集目录、转换脚本、人工复核题库、本机 Harness Web 协议客户端与回放桥 `replay-web.mjs`。 |
| `tests/`、`portable/`、`.github/workflows/` | 引擎单元测试、本机 Harness 集成测试、便携包构建与冒烟验证。 |

## 3. 核心评测规则

- 支持单次测试、新建对照实验、继续已有实验。首组有效记录锁定公共参数；三组齐全自动生成对比报告，两组可手动合并。组别标签不替用户切换插件。
- 对照组共享相同数据、试卷和关键配置。离线历史注入与在线多轮生成均保留 Harness 原生压缩，额外阈值不修改模型窗口。
- 缺失的观测指标保持 `null`（显示 `—`），不计为零。
- `Report.cs` 与 `Ui.cs` 中的 WinRT 画刷/字体均采用惰性初始化，确保 `Export.Write` / `Pdf.Write` 在后台线程安全调用。

## 4. 构建与验证

环境要求：Windows x64、.NET 10 SDK、Python 3.11+、PowerShell 7。

```powershell
# 源码单文件构建
.\build-windows.ps1

# 单元与数据测试
py -3 -B evaluation/test_dialogues.py
dotnet run --project tests -c Release -- . --check

# 官方便携包构建与冒烟测试
py -3 -B portable/build.py
.\portable\smoke.ps1

# 本机 DeepSeek Harness 三组对照集成测试
py -3 -B tests/harness_smoke.py
```
