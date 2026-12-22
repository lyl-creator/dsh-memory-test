# Windows 便携包

下载 [最新 Release](https://github.com/lyl-creator/dsh-memory-test/releases/latest) 的 `DSH-Memory-Windows-x64.zip` 并完整解压到可写的本地短路径。双击文件夹里的 `DSH-Memory.exe`。Windows 10 / 11 x64。无需安装开发工具。WinUI 3 桌面程序采用单文件自包含压缩发布，随包提供 .NET 10、Windows App Runtime 和嵌入式 Python，SkiaSharp 直接导出 PDF。桌面程序不启动网页服务器。请为 ZIP 和解压目录预留至少 500 MB，另为数据集和记录留出空间。

GUI 只连接本机 Harness，在左侧「设置」可选择跟随系统、浅色或深色主题。评测请另备 DeepSeek Harness，可使用官网 Windows 桌面版或本机命令行版。使用自己的账号和模型授权，按需下载数据集。插件组需要自行安装或指定待测插件。请参阅[使用说明](guide.txt)。使用过的目录可能包含登录信息和会话记录，分享时请使用原始 ZIP。

## 维护者构建

使用 Windows x64、.NET 10 SDK、Python 3.11+ 和 PowerShell 7，在仓库根目录运行以下命令。

```powershell
py -3 portable/build.py
.\portable\smoke.ps1
Get-FileHash .\dist\DSH-Memory-Windows-x64.zip -Algorithm SHA256
```

- 构建脚本校验 Python 嵌入包的 SHA-256。便携版直接运行 C# 引擎。包内不含 Node.js、Electron、npm 或 Harness。
- 项目文件逐项列入 `build.py`，不从运行过的应用目录拷贝用户文件。生成的 ZIP 与校验文件位于 `dist`。
- 测试脚本解压到新的中文路径，清空 PATH 中第三方运行环境，检查嵌入 Python 的模块、桌面窗口、首启历史、深色启动、运行时隔离和退出清理。测试文件保留在忽略的 `data` 子目录。
- 发布时仅上传经过验证的 ZIP 与同名 `.sha256` 文件，并核对 GitHub 资源摘要。

## 桌面性能复测

在 PowerShell 7 运行 ./portable/benchmark.ps1 -Root <新解压的 DSH-Memory 目录>。请关闭同目录其他实例，使用空白数据目录。第 0 次预热，后续 5 次取中位数。计时从启动进程到 Windows UI Automation 找到可用的「数据集库」按钮。5 秒后汇总桌面程序与所有子进程的工作集和专用提交量，未运行模型。工作集相加可能重复统计共享内存。
