# Windows 便携包

下载 [最新 Release](https://github.com/lyl-creator/dsh-memory-test/releases/latest) 的 `DSH-Memory-Windows-x64.zip` 并完整解压到可写的本地短路径。双击文件夹里的 `DSH-Memory.exe`。Windows 10 / 11 x64 需保留系统自带的 .NET Framework 和 Windows PowerShell。无需安装开发工具。没有 WebView2 时使用默认浏览器，PDF 导出使用 Edge 或 Chrome。请为 ZIP 和解压目录预留至少 500 MB，另为数据集和记录留出空间。

GUI 只连接本机 Harness，右上角可选择浅色、深色或跟随系统。评测请另备 DeepSeek Harness，可使用官网 Windows 桌面版或本机命令行版。使用自己的账号和模型授权，按需下载数据集。插件组需要自行安装或指定待测插件。请参阅[使用说明](guide.txt)。使用过的目录可能包含登录信息和会话记录，分享时请使用原始 ZIP。

## 维护者构建

使用 Windows x64、Python 3.11+ 和 PowerShell 7，在仓库根目录运行以下命令。

```powershell
py -3 portable/build.py
.\portable\smoke.ps1
Get-FileHash .\dist\DSH-Memory-Windows-x64.zip -Algorithm SHA256
```

- 构建脚本校验 Bun、WebView2 SDK 和 Python 嵌入包的 SHA-256。便携版使用 Bun 的内置兼容 API 执行评测脚本。包内不含 Node.js、Electron、npm 或 Harness。
- 项目文件逐项列入 `build.py`，不从运行过的应用目录拷贝用户文件。生成的 ZIP 与校验文件位于 `dist`。
- 测试脚本解压到新的中文路径，清空 PATH 中第三方运行环境，检查嵌入 Python 的模块、桌面窗口、首启历史、主题保存、拦截非 Harness 请求、运行时隔离和退出清理。测试文件保留在忽略的 `data` 子目录。
- 发布时仅上传经过验证的 ZIP 与同名 `.sha256` 文件，并核对 GitHub 资源摘要。
