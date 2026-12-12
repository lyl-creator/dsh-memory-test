# DeepSeek Harness 自动化评测

评测工具在独立的 Harness profile 和工作区回放中文对话。它记录实际模型请求、压缩事件和问答结果，计算原生组、插件组与消融组的配对差异。使用 `--plugin-dir` 指向待测插件的包目录（包含 `package.json` 和 `src/`）。插件源码在 [DSH-Project](https://github.com/lyl-creator/DSH-Project) 项目中维护。运行器需要 Node.js 24.9 或更高版本，以及固定的 Harness CLI `0.2.2-rc.5`。核心评测在 Windows、Linux 使用相同命令。

**Windows 组员入口** [Windows 操作说明 · MRCR A/B/C 对照](docs/windows-mrcr.md)

**Windows 开发入口** [迁移与 Codex 开发交接](docs/windows-handoff.md)

## 本地 GUI

安装下节所列的固定版本 Harness 后，Windows PowerShell 与 Linux 使用同一命令启动。

~~~sh
node gui/server.mjs
~~~

在浏览器打开 http://127.0.0.1:3088 。端口被占用时可用 `node gui/server.mjs --port 0` 动态选择端口，以终端打印的地址为准。页面可以选择数据集、模型和对照组，查看回放进度及关键指标，下载报告和逐调用明细。GUI 与命令行使用同一个评测入口。只使用自己信任的本地 Harness CLI 和插件目录。

评测完成后，在「概览」切换图表指标和配对组别。在「回答质量」「延迟与用量」「召回与索引」查看完整指标。未记录的值显示为「未采集」，模拟用量会标明为估算值。可在概览选「输入缓存命中率」，或在「延迟与用量」查看各组的命中 Token、输入 Token 和缓存数据覆盖的调用数。缓存命中率只使用明确报告缓存读取用量的调用，分母包含未缓存输入、缓存读取和缓存写入。可从「评测记录」重开本机保存的结果，或下载报告和明细供组员复核。

「逐题判定」显示问题、实际回答、参考答案和判定依据。简单答案先匹配明确事实、数值单位和拒答表达，复杂回答在回放结束后通过独立 Harness 会话做语义评判。判定过期值时只检查当前状态题，拒答题按数据标注单列。评分调用使用现有模型连接，额外用量不计入被测会话的性能指标。待复核的题目保留在报告里，尚未计作答对。旧报告可填入 Harness Web 启动链接后点「重新评分」，结果保存在新记录中。

模拟模式无需密钥。切换至 DeepSeek API 前，在有 `.env.eval` 的环境中用 `node --env-file=.env.eval gui/server.mjs` 启动服务。模型密钥由本机进程加载，真实模型模式会发起 API 请求。GUI 的报告保存在 `data/gui-runs/`。

### 双击启动

- **Linux** 在仓库根目录运行 `./launch-linux.sh`。也可运行一次 `./launch-linux.sh --install`，在项目根目录生成 `dsh-memory-test.desktop`。支持 Desktop Entry 的文件管理器可双击该入口。在 GNOME 文件管理器中，可右键 `launch-linux.sh` 并选择「作为程序运行」。
- **Windows** 双击仓库根目录的 `launch-windows.cmd`。需要 Windows PowerShell 和能从终端运行的 Node.js。

两种入口都会启动本机服务并打开默认浏览器。关闭启动时打开的终端窗口会停止服务及正在运行的评测。浏览器标签页可以单独关闭。若仓库根目录有 `.env.eval`，启动器会自动加载。

## 数据集库与历史记录

打开 GUI 左侧的「数据集库」，选档位后点「下载」。下载完成后点「选用」，或直接从运行设置的「数据集」下拉菜单选取。每个档位可单独删除和重新下载。常用的 TimlMemBench 保存在 `data/timlmembench-zh/`，其他下载保存在 `data/datasets/`。

| 数据集 | 下载范围 | 会话内怎么跑 |
| --- | --- | --- |
| [MRCR v2 · 8 针](https://github.com/google-deepmind/eval_hub/tree/master/eval_hub/mrcr_v2) | 4–8K、8–16K、16–32K、32–64K、64–128K、128–256K、256–512K、512–1024K。每档按源文件顺序取前 10 段 | 逐轮提交原始用户消息，保存原始助手回复。只让模型回答末尾考题，按随机前缀与原文比对。 |
| [LongDS-Bench v1.1 Lite](https://huggingface.co/datasets/zjunlp/LongDS) | Netflix task2，完整单会话 34 轮，附官方输入 CSV | 模型在同一个评测工作区逐轮分析和回答。每轮有评分参考。 |
| [TimlMemBench 中文](https://github.com/lyirs/TimlMemBench) | 固定版本的公开文件 | 按标注时间插入提问，助手实时回答。 |

MRCR 档位沿用上游上下文分桶。Harness 实际用量取决于所选模型、系统提示、插件注入与压缩。数据转换去掉上游开头的少样本演示，保留目标会话和考题。工具报告的是逐字复现正确率（忽略首尾空白）。LongDS 套用本工具的逐题评分，评分器读取参考答案，Harness 会话工作区只预置官方输入 CSV。两个新数据源都沿用 Harness 的自然压缩。

MRCR 及含原始回复的自备 JSONL 需要原角色回放桥。从 GUI 选中 MRCR 后复制启动命令，在终端用它启动 Harness Web。若原服务仍开着，先关闭原服务，再复制新启动链接。启动脚本会优先复用本机已有的兼容版本，包括 npm 全局安装、项目内已安装的副本和 npx 缓存。找不到兼容版本时，npm 会获取 DSH `0.2.2-rc.5`。Windows 在 PowerShell 中粘贴 GUI 给出的命令即可。

~~~sh
node '/评测工具路径/evaluation/launch-replay.mjs'
~~~

回放桥仅处理评测工具专用工作区中与本轮请求 ID 匹配的历史回复。每段对话在 Harness Web 里是一个新会话，原始助手文本按助手角色保存。回放原始回复本身无需调用主模型，其合成用时不进入实测延迟。评分轮和记录到的辅助调用按实际用量统计。待测插件仍由操作者在 Harness 中手动切换。自备 JSONL 的历史轮可写成 `{"text":"原始用户消息","assistant":"原始助手回复"}`，评分轮继续写 `check`。

「评测记录」可以打开已有运行结果，也能删除所选本机记录及报告。删除数据集后仍可打开已有报告。删除评测记录后，Harness Web 的实际对话和评测工作区仍可查看。

## 连接已启动的 Harness Web

1. 在终端运行 `npx @deepseek-ai/dsh web`，在打开的 Web 客户端配置模型并手动切换插件。把终端打印的完整启动链接粘贴到评测 GUI 的 **连接已启动的 Harness Web**。链接带临时登录信息，只在本机评测界面填写。
2. 选多轮数据集和当前组别。**A** 是插件关闭，**C** 是待测插件开启，**B** 用于已安装并切换到浮点基线的情况。建议首次选 40 轮内置样例和 1 段会话，后续可选择 TimlMemBench 中文。每次只跑当前组，评测器沿用当前 Web 服务及其默认模型。需要比较组别时，由操作者切换后再跑一次。服务重启时使用新启动链接。
3. 每段对话通过 Python 调用当前 Web 服务的新会话、输入和历史接口。固定压缩通过 Web 的 `/compact` 执行，自然压缩沿用客户端行为。遇到普通澄清提问，评测器按「跳过」提交空选项并继续同一轮，报告记录跳过次数。权限审批仍由 Harness 管理。报告保留会话 ID 和评测工作目录。需要在客户端找回完整聊天时，在对应 Web 客户端打开报告中的工作目录。
4. 运行 A 组和至少一组插件状态后，在结果页点 **比较最近兼容的 Web 组别**。对照要求同一实际模型、同一数据文件和配置、同样的会话数、重复次数及压缩方式。比较报告保留各组的来源路径。

Web 模式使用已登录的模型和插件，无需另外安装评测用 Harness 或填写模型 API Key。Python 3.9 或更新版本即可运行，依赖 Python 标准库。会话日志支持回答评分、旧值误用、压缩事件和耗时、首段文本与整轮延迟，以及主模型和已记录压缩调用的 token。Recall@K、检索与写入耗时、索引体积和插件辅助调用的完整用量，需要插件提供可读的观测数据，Web 模式将缺失的观测留空。

## TimlMemBench 中文长轮次与 CodeBuddy

1. 用系统对应的启动器打开 GUI，选择 **TimlMemBench 中文 · 长对话回放**。首次会下载固定版本的四个公开数据文件到 `data/timlmembench-zh`。组员也可把对应版本的原始文件手动放到该目录。
2. 填写 Harness CLI 的 `lib/bin.js` 路径和待测插件目录，选择 **A 原生 / B 浮点余弦 / C DSH**。三组由同一份 Harness CLI 启动，每组对每段数据分别创建临时配置、工作区、会话和记忆库。同一组内每轮复用会话 ID。B、C 共用抽取、门控、压缩与注入设置。
3. 模型模式选择 **已登录的 Harness · CodeBuddy**，模型 ID 填 Harness 当前可用的模型。评测器从 Harness 的 desktop、web、tui 或 headless 配置加载已安装的 CodeBuddy 插件，并沿用现有 OAuth 登录。留空时读取 `DSH_HOME` 或用户目录下的 `.dsh`。在此模式下无需提供 API Key。先把会话数设为 1 并选固定压缩，正式测量时保持三组使用同一模型和压缩设置。
4. 在 GUI 下载 Markdown 报告、逐评分点、逐轮和逐次调用明细。模型抽取由插件经同一 Harness 路由发起，报告把它计入辅助调用和总 token。若只测本地规则抽取，可在高级设置明确选择，B、C 仍使用相同设置。

[TimlMemBench 官方仓库](https://github.com/lyirs/TimlMemBench)和[本工具所用的数据版本](https://github.com/lyirs/TimlMemBench/tree/447b195344a2feaf995176446379e60632831f94/data/timlmembench/zh/canonical)由原作者以 CC BY 4.0 发布。工具将同一原始故事的多段历史按时间放进一个 Harness 会话，每条带日期、说话人的原文作为一条用户消息提交，然后在标注的时间窗口插入评分题。保留公开开发问答，另加入有至少 30 条历史的训练分组时序题及同组问答。每个题型最多一题，含有标注旧值的更正题优先。报告注明这是长对话改编评测，保留上游题号和分组。用官方可接受答案作为事实参照，旧值误用参考公开更正案例的旧答案标注。数据保存在已忽略的本地目录。

### 使用 Python 驱动 Harness

Python 可用 `subprocess.run` 启动 `dsh --profile headless --json -`，通过 stdin 传入消息，并从 `final` 事件取出 `sessionId`。该组的下一轮带 `--session-id`。每组应有独立的 `DSH_HOME`、工作区和 `--patch`，观察插件才能同时收集五项指标。批量实验可以直接用 Python 调用现有运行器，复用三组配置、CodeBuddy 登录和报告逻辑。

~~~python
import subprocess

subprocess.run(
    [
        "node", "evaluation/run.mjs",
        "--dsh-cli", "data/eval-harness/node_modules/@deepseek-ai/dsh/lib/bin.js",
        "--plugin-dir", "../DSH-Project/plugin",
        "--mode", "codebuddy", "--model", "deepseek-v4.1-flash",
        "--timlmembench", "data/timlmembench-zh",
        "--groups", "native,float,full", "--limit", "1",
    ],
    check=True,
)
~~~

## 同会话长对话评测

GUI 选「内置长对话 · 40 轮，4 个评分点」，待测插件目录填相邻仓库的 `../DSH-Project/plugin`，对照组选择 **A 原生 / B 浮点余弦 / C DSH**。固定触发用于比较同一压缩位置上的差异，自然触发用于观察各组实际何时压缩。先用模拟模型验收，再切换 DeepSeek API 测实际答复与 token。也可以用命令行运行。

~~~sh
node evaluation/run.mjs --dsh-cli "data/eval-harness/node_modules/@deepseek-ai/dsh/lib/bin.js" --plugin-dir "../DSH-Project/plugin" --long-replay
~~~

- A 使用原生 Harness 和原生压缩。B 和 C 共用插件的抽取、版本管理、压缩、检索门控、重排序与注入预算。B 使用 256 维浮点余弦，C 使用二值汉明距离。C 缺省为 128 位随机超平面，正式评估学习式编码时，在 GUI 或 `--model-path` 中指定投影文件。
- [长对话样例](evaluation/fixtures/long-replay.jsonl)演示自备数据格式。每行 JSON 是一段对话，`turns` 按提交顺序填写，普通轮次用字符串，评分轮次用 `{ "text": "问题", "check": { ... } }`。`check` 包含 `category`、`expected`、`needsMemory`、`evidenceTurns`，证据轮次从 1 起算，重复轮次按展开后编号。每个用户消息都提交给 Harness，前面生成的回答属于同一会话历史。
- 固定模式默认在第一个依赖历史的评分点触发，也可以用 `check.compact` 显式指定。当前状态题用 `currentState: true` 标记，并在 `stale` 中列出旧值的可接受表达。简短事实优先比对关键值，复杂表述交给语义评判。
- 准确率覆盖计划评分点，未完成的题记在分母中。错变对和对变错按同一题、同一次重复配对。报告另列双方都已压缩的题对。Recall@K 使用首次检索的前 K 个候选，注入覆盖另计。
- 报告按是否在本轮压缩，分别列首 token 和整轮 p50/p95、平均输入 token 与辅助调用。整段会话的 token 包含历史轮次和辅助模型调用，完整用量用于配对节省率。
- B、C 按相同会话、轮次和记忆条数比较编码载荷和 SQLite 页占用，按扫描条数比较检索耗时。逐轮明细记录抽取、更新及压缩耗时，SQLite 页占用包含页内空闲空间。

## LongMemEval 单轮协议

从 [官方清洗数据](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned) 下载 `longmemeval_oracle.json` 到 `data/`。GUI 中选择 LongMemEval，填写 JSON 路径和待测插件目录即可运行。Windows 示例与 Linux 使用相同参数。

~~~sh
node evaluation/run.mjs --dsh-cli "data/eval-harness/node_modules/@deepseek-ai/dsh/lib/bin.js" --plugin-dir "../DSH-Project/plugin" --longmemeval "data/longmemeval_oracle.json" --limit 3 --output "data/longmemeval-smoke"
~~~

- 从官方 JSON 选择 `single-session-user` 中证据位于一个历史会话、且有标注用户证据的题目。传入 `--include-abstention` 可额外纳入该题型下存在的拒答题。原始题号和证据消息位置写入结果，证据标签与标准答案只用于评测。
- 每个对照组用独立的工作区，在新 Harness 会话提交一次最终问题。默认比较全量历史、BM25 和 DSH 插件。全量历史参考保留原角色与日期，BM25 和 DSH 共用同一套从用户消息准备事实的方法、`--top-k` 和 `--context-bytes`。省略插件目录可单跑全量历史参考组。
- 默认 `--preload utterances` 对历史用户原话切片，适合测试英语语料上的检索。`--preload rules` 用实际插件的规则抽取和存储逻辑，可观察规则覆盖率。两种准备方式都在本机运行，报告单列准备时间和生成事实数。
- `hypotheses/<组>-r<重复序号>.jsonl` 保留官方所需的 `question_id` 与 `hypothesis`，可交给 [官方评分脚本](https://github.com/xiaowu0162/LongMemEval#-testing-your-system)。本地报告使用归一化后的严格匹配。单轮 token 包含该轮观测到的所有模型调用。
- `longmemeval_s_cleaned.json` 可用于增加干扰历史，也需要为全量历史组预留足够的模型上下文。`--mode live --model deepseek-flash` 可接真实模型。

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
- `--cases PATH` 可加载自建 JSONL 文件。每条用例定义 `id`、`category`、`history`、`question`、`expected`、`evidenceTurns` 和 `needsMemory`。证据轮次从 1 起算，重复历史按展开后的轮次编号。`expected` 和可选的 `stale` 都允许列出多个表达，使用归一化后的整条回答匹配。在当前状态题上用 `currentState: true` 启用过期值统计。门控标签按题目是否依赖较早证据预标，原生摘要或本地检查点也可能保留这些证据。

## 输出与画图

| 文件 | 内容 |
|---|---|
| `report.md` | 质量、token、时延、门控、各调用用途和失败原因 |
| `summary.json` | 汇总结果、配对差异、分题型准确率、按证据距离统计 |
| `cases.jsonl` | 每组每题的答案、原始证据编号、压缩状态、用量和评分 |
| `turns.jsonl` / `calls.jsonl` | 逐轮和逐调用记录，按用例、组别、重复序号和轮次关联 |
| `manifest.json` | Harness、运行平台、模型、数据集哈希、编码和分组配置 |

用现有 Python 环境里的 Matplotlib 生成 `charts.png`。Windows 可用 `py -3 evaluation/plot.py "data/eval smoke/summary.json"`，Linux 可用 `python3 evaluation/plot.py "data/eval smoke/summary.json"`。指定 `--extra-turns` 后，保持曲线按增加的干扰轮数绘制。

多轮准确率覆盖计划评分点，时延只统计有效记录，同时报告完成数。配对 token 节省率以两边均有完整用量的同一批用例计算；失败与缺失用量保留明细。评测报告也会标注原生组与插件组各自的缓存占比、TTFT、整轮时延和命令行耗时。CI 在 Windows 与 Linux 使用仓库内的测试插件跑同一套模拟验收。
