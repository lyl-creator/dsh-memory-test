# DeepSeek Harness 自动化评测

评测工具在独立的 Harness profile 和工作区回放中文对话。它记录实际模型请求、压缩事件和问答结果，计算原生组、插件组与消融组的配对差异。使用 `--plugin-dir` 指向待测插件的包目录（包含 `package.json` 和 `src/`）。插件源码在 [DSH-Project](https://github.com/lyl-creator/DSH-Project) 项目中维护。运行器需要 Node.js 24.9 或更高版本，以及固定的 Harness CLI `0.2.2-rc.5`。核心评测在 Windows、Linux 使用相同命令。

## 快速验收

在仓库根目录安装固定版本的 Harness。Windows PowerShell 可用 `npm.cmd`，Linux 用 `npm`。

```sh
npm.cmd install --prefix data/eval-harness --no-audit --no-fund --no-package-lock "@deepseek-ai/dsh@0.2.2-rc.5"
node evaluation/run.mjs --dsh-cli "data/eval-harness/node_modules/@deepseek-ai/dsh/lib/bin.js" --limit 2 --output "data/eval smoke"
```

要验证跨平台挂载及双组对照，可运行仓库内的测试插件。

```sh
node evaluation/run.mjs --dsh-cli "data/eval-harness/node_modules/@deepseek-ai/dsh/lib/bin.js" --plugin-dir evaluation/fixtures/memory --groups "native,full" --limit 2 --output "data/eval fixture"
```

默认用本地模拟模型。模拟答案和估算 token 用于验收流程、证据追踪、压缩和统计，可与正式运行的结果通过报告标题和 `manifest.json` 的 `mode` 区分。已安装同版 Harness CLI 时可直接传入其 `lib/bin.js` 路径。输出目录以每次运行独占创建为准，重跑时用新目录或省略 `--output`。

## 真实模型实验

把 `DEEPSEEK_API_KEY` 装入当前进程环境。也可以让 Node 读取本地、被 Git 忽略的 `.env.eval`，文件里按 `DEEPSEEK_API_KEY=你的密钥` 填写。默认路由是 `deepseek-official`。下面假定原项目检出在相邻目录，指定待测插件、四组对照和两档额外的证据注入字节预算。

```sh
node --env-file=.env.eval evaluation/run.mjs --dsh-cli "data/eval-harness/node_modules/@deepseek-ai/dsh/lib/bin.js" --plugin-dir "../DSH-Project/plugin" --mode live --model deepseek-flash --groups "native,full,no-gate,native-compaction" --repeat 3 --budgets "240,960" --output data/eval-live
```

- `--model-path models/dsh-128.json --hash-bits 128` 加载学习式 DSH 投影。默认是随机超平面编码。浮点与二值的离线检索对照可在 DSH-Project 目录运行 `node experiments/retrieval.mjs`，再传入 `128=models/dsh-128.json` 可纳入训练产物。
- `--compaction fixed` 按用例在提问前压缩已有历史，核对目标证据序号是否在官方压缩事件的遮蔽范围内。`--compaction natural` 交给 Harness 按压力触发，并照常记录实际发生的压缩。
- `--extra-turns "10,30"` 给同一批依赖历史的用例分别增加两档干扰轮次，用于画受控的记忆保持曲线。这个选项和 `--budgets` 都会增加运行次数。
- `--extraction model` 纳入插件的辅助抽取调用。默认用本地规则。每条模型调用会标记用途与用量是否完整。提供方适配器内部未公开的传输重试无法直接由流监听器计量。
- `no-gate` 关闭当前原型针对写入轮次的主动检索跳过条件，保留其他规则。`native-compaction` 保留记忆插件，使用 Harness 原生压缩引擎。两组都可与 `full` 直接配对。
- `--cases PATH` 可加载自建 JSONL 文件。每条用例定义 `id`、`category`、`history`、`question`、`expected`、`evidenceTurns` 和 `needsMemory`。证据轮次从 1 起算，重复历史按展开后的轮次编号。`expected` 和可选的 `stale` 都允许列出多个表达，使用归一化后的整条回答匹配。门控标签按题目是否依赖较早证据预标，原生摘要或本地检查点也可能保留这些证据。

## 输出与画图

| 文件 | 内容 |
|---|---|
| `report.md` | 质量、token、时延、门控、各调用用途和失败原因 |
| `summary.json` | 汇总结果、配对差异、分题型准确率、按证据距离统计 |
| `cases.jsonl` | 每组每题的答案、原始证据编号、压缩状态、用量和评分 |
| `turns.jsonl` / `calls.jsonl` | 逐轮和逐调用记录，按用例、组别、重复序号和轮次关联 |
| `manifest.json` | Harness、运行平台、模型、数据集哈希、编码和分组配置 |

用现有 Python 环境里的 Matplotlib 生成 `charts.png`。Windows 可用 `py -3 evaluation/plot.py "data/eval smoke/summary.json"`，Linux 可用 `python3 evaluation/plot.py "data/eval smoke/summary.json"`。指定 `--extra-turns` 后，保持曲线按增加的干扰轮数绘制。

分组准确率与时延只统计有效用例，并同时报告完成数。配对 token 节省率以两边均有完整用量的同一批用例计算；失败与缺失用量保留明细。评测报告也会标注原生组与插件组各自的缓存占比、TTFT、整轮时延和命令行耗时。CI 在 Windows 与 Linux 使用仓库内的测试插件跑同一套模拟验收。
