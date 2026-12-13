# dsh-memory-test Windows 开发交接

## 在 Windows 上接手

1. 安装 Git for Windows、Node.js 24.9 或更新版本、Python 3.9 或更新版本，以及 ChatGPT 桌面应用。打开 PowerShell，用 `git --version`、`node --version` 和 `py -3 --version` 检查开发环境。[Git](https://git-scm.com/download/win) · [Node.js](https://nodejs.org/en/download/) · [Python](https://www.python.org/downloads/windows/) · [ChatGPT 桌面应用](https://learn.chatgpt.com/docs/windows/windows-app)
2. 在 PowerShell 进入你放项目的目录，克隆评测工具。

   ```powershell
   git clone https://github.com/lyl-creator/dsh-memory-test.git
   Set-Location dsh-memory-test
   ```

3. 如果要保留 Linux 上的缓存和报告，从原机器备份或迁移包复制 `data/datasets/`、`data/timlmembench-zh/` 和 `data/gui-runs/`，放到 Windows 仓库根目录下的 `data/`。只继续开发代码时，可以直接使用克隆好的仓库。
4. 双击 `launch-windows.cmd` 打开评测 GUI。需要跑 MRCR 时，选用数据集，点「启动 DSH」，自动连接后点「打开 DSH」。首次使用 Windows 上的 Harness 时，登录你的模型服务，并确认待测插件及 A/B/C 配置已经就绪。[完整 Windows 评测步骤](windows-mrcr.md)
5. 在 Windows 的 ChatGPT 桌面应用登录同一个账号，切到 **Codex**。打开刚克隆的整个 `dsh-memory-test` 文件夹，新建本地开发会话，让 Codex 读取仓库内的 `docs/windows-handoff.md`。可以直接粘贴下方的开场消息。[桌面应用快速入门](https://learn.chatgpt.com/docs/app)

## 项目约定和本机数据

- 评测工具的主分支是 `main`。当前只验收 Windows x64。[GitHub Actions](https://github.com/lyl-creator/dsh-memory-test/actions)
- 桌面版运行 `dist\DSH-Memory.exe`，构建命令见 [README](../README.md)。浏览器版入口是 `launch-windows.cmd`。MRCR 的启动脚本是 `evaluation/launch-replay.mjs`，会先查找已安装的兼容 DSH `0.2.2-rc.5`。Harness Web 中的 A/B/C 插件状态由使用者手动切换。
- 数据集缓存和评测报告保存在各机器的 `data/` 目录。复制过来的历史报告可在「评测记录」查看，其中记录的会话 ID 和文件路径仍对应原运行环境。
- Windows 端在 Harness 中登录模型服务并配置待测插件。Harness 的原聊天会话保存在原机器。
- 待测插件在另一个仓库维护。如果也要继续开发插件，请另外打开插件仓库，并迁移原机器上未提交的插件改动。[DSH-Project](https://github.com/lyl-creator/DSH-Project)

## 发给 Windows 上 Codex 的第一条消息

> 继续在这个本地 dsh-memory-test 仓库开发。请先读取 README.md、docs/windows-handoff.md 和 docs/windows-mrcr.md，并核对 Git 状态。Windows 从 launch-windows.cmd 启动。MRCR 通过 evaluation/launch-replay.mjs 复用已安装的兼容 Harness，A/B/C 插件状态由我在 Harness 中手动切换。当前只需支持 Windows。先验证启动器、现有测试和 GUI，再按我接下来的需求修改。

## 常用验证

```powershell
node --test --test-isolation=none evaluation/metrics.test.mjs evaluation/longmemeval.test.mjs evaluation/launch-replay.test.mjs evaluation/web-client.test.mjs evaluation/research.test.mjs gui/server.test.mjs
```

将 `$env:DSH_TEST_TIML='data/timlmembench-zh'` 指向已下载的缓存，可用首段真实数据验证强制 GBK 环境下的 UTF-8 会话往返。此测试仅使用本地模拟 Web 服务。

需要运行依赖真实 Harness 可执行文件的完整测试时，按仓库的 GitHub Actions 配置安装兼容版本并设置 `DSH_GUI_TEST_CLI`。[CI 配置](../.github/workflows/evaluation.yml)
