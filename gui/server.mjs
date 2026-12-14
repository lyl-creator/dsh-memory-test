import { exportPdf } from './pdf.mjs';
import { environment, managedHarness } from './harness.mjs';
import { createReadStream, writeFileSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cacheHitMetrics, summarizeCalls } from '../evaluation/metrics.mjs';
import { datasetLibrary } from './datasets.mjs';
import { compareWebRuns } from '../evaluation/web-compare.mjs';
import { compactionThreshold, judgeId, makePlan } from '../evaluation/plans.mjs';
import { previewPaper } from '../evaluation/run.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));
const entry = join(repository, 'evaluation', 'run.mjs');
const rescore = join(repository, 'evaluation', 'rescore.mjs');
const asset = name => new URL(name, import.meta.url);
const assets = new Map([
  ['/report.mjs', [asset('report.mjs'), 'text/javascript; charset=utf-8']],
  ['/service.js', [asset('service.js'), 'text/javascript; charset=utf-8']],
  ['/setup.html', [asset('setup.html'), 'text/html; charset=utf-8']],
  ['/', [asset('index.html'), 'text/html; charset=utf-8']],
  ['/library.js', [asset('library.js'), 'text/javascript; charset=utf-8']],
  ['/plans.mjs', [asset('../evaluation/plans.mjs'), 'text/javascript; charset=utf-8']],
  ['/theme.js', [asset('theme.js'), 'text/javascript; charset=utf-8']],
  ['/app.js', [asset('app.js'), 'text/javascript; charset=utf-8']],
  ['/paper.js', [asset('paper.js'), 'text/javascript; charset=utf-8']],
  ['/results.js', [asset('results.js'), 'text/javascript; charset=utf-8']],
  ['/memory.svg', [asset('memory.svg'), 'image/svg+xml']],
  ['/style.css', [asset('style.css'), 'text/css; charset=utf-8']],
]);
const reports = new Set(['report.md', 'summary.json', 'cases.jsonl', 'calls.jsonl', 'turns.jsonl', 'paper.json']);
const filenames = /^(?:native|full(?:-\d+b)?|bm25|full-context|no-gate|native-compaction)-r\d+\.jsonl$/u;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

function field(value, name, required = false) {
  if (value === undefined || value === '') {
    if (!required) return '';
  } else if (typeof value === 'string' && value.length <= 4096 && !/[\r\n\0]/u.test(value) && value.trim()) {
    return value.trim();
  }
  throw new Error('请填写有效的' + name);
}

function integer(value, name, maximum, minimum = 1) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error(name + '须为 ' + minimum + '–' + maximum + ' 的整数');
  return String(value);
}

export function buildRunArgs(config, output, managed) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('无效的评测参数');
  const { dataset, mode } = config;
  if ((!managed && !['lifecycle', 'long-replay', 'timlmembench', 'builtin', 'cases', 'longmemeval'].includes(dataset)) || !['mock', 'live', 'codebuddy', 'web'].includes(mode)) throw new Error('无效的数据集或运行模式');
  const flags = [entry, '--mode', mode, '--output', output,
    '--limit', integer(config.limit, '用例数', 500), '--repeat', integer(config.repeat, '重复次数', 10)];
  if (mode === 'web') {
    if (dataset === 'longmemeval') throw new Error('Harness Web 模式请选择多轮数据集');
    field(config.webUrl, 'Harness 启动链接', true);
    if (!['native', 'float', 'full'].includes(config.webGroup)) throw new Error('请选择当前的 Web 组别 A、B 或 C');
    flags.push('--web-group', config.webGroup);
    const experiment = field(config.experiment, '实验批次');
    if (experiment) flags.push('--experiment', experiment);
  } else {
    const cli = field(config.cli, 'Harness CLI 路径', true);
    const plugin = field(config.plugin, '插件目录');
    flags.push('--dsh-cli', process.env.DSH_EVAL_PORTABLE === '1' && cli === 'auto' ? cli : resolve(repository, cli));
    if (plugin) flags.push('--plugin-dir', resolve(repository, plugin));
    const modelPath = field(config.modelPath, '学习式 DSH 投影文件');
    if (modelPath) flags.push('--model-path', resolve(repository, modelPath));
    if (config.hashBits !== undefined) {
      if (!['64', '128', '256'].includes(config.hashBits)) throw new Error('无效的 DSH 位数');
      flags.push('--hash-bits', config.hashBits);
    }
    if (config.topK !== undefined) flags.push('--top-k', integer(config.topK, '候选数', 12));
    if (config.contextBytes !== undefined) flags.push('--context-bytes', integer(config.contextBytes, '注入字节', 8000, 120));
    const groups = field(config.groups, '对照组');
    if (groups) {
      const allowed = dataset === 'longmemeval'
        ? ['native', 'full-context', 'bm25', 'full', 'native-compaction', 'no-gate']
        : ['native', 'float', 'full', 'native-compaction', 'no-gate'];
      const names = groups.split(',').map(value => value.trim());
      if (names.some(name => !allowed.includes(name))) throw new Error('存在无效的对照组');
      if (!plugin && names.some(name => !['native', 'full-context'].includes(name))) throw new Error('所选对照组需要填写插件目录');
      flags.push('--groups', names.join(','));
    }
  }
  const plan = makePlan(config.probeMode, config.pointCount, config.pointInterval, config.distances);
  if (plan) {
    if ((dataset === 'longmemeval' && plan.mode !== 'paper') || config.extraTurns) throw new Error('距离测试需要多轮数据集，不能叠加干扰档位。');
    flags.push('--probe-mode', plan.mode);
    if (plan.mode === 'paper') {
      if (plan.count) flags.push('--paper-count', String(plan.count));
      if (config.paperId) {
        if (!/^[0-9a-f]{64}$/u.test(config.paperId)) throw new Error('无效的试卷校验码');
        flags.push('--paper-id', config.paperId);
      }
    } else flags.push('--distances', plan.distances.join(','));
  }
  const judge = judgeId(config.judgeModel);
  if (judge) {
    if (mode === 'mock') throw new Error('本地模拟不调用独立裁判。');
    flags.push('--judge-model', judge);
  }
  if (managed) flags.push('--cases', managed.path, '--dataset-name', managed.label);
  if (managed?.switchReplay) {
    const historyMode = config.historyMode ?? 'recorded';
    if (mode !== 'web' || !['recorded', 'live'].includes(historyMode)) throw new Error('无效的历史回放方式');
    if (config.limit > managed.cases) throw new Error('会话数超过此档位可用数量');
    flags.push('--history-mode', historyMode);
  } else if (config.historyMode !== undefined) throw new Error('该数据集不支持更改回放方式');
  if (dataset === 'timlmembench') flags.push('--timlmembench', join(repository, 'data', 'timlmembench-zh'));
  if (dataset === 'long-replay') flags.push('--long-replay');
  if (dataset === 'lifecycle') {
    flags.push('--cases', join(repository, 'evaluation', 'fixtures', 'lifecycle.jsonl'), '--dataset-name', '记忆诊断');
  }
  if (config.extraTurns) {
    if (!['builtin', 'lifecycle', 'long-replay'].includes(dataset) || !['10', '10,30'].includes(config.extraTurns)) {
      throw new Error('无效的干扰轮次设置');
    }
    flags.push('--extra-turns', config.extraTurns);
  }
  if (dataset === 'cases' || dataset === 'longmemeval') {
    const path = resolve(repository, field(config.dataPath, '数据文件路径', true));
    flags.push(dataset === 'longmemeval' ? '--longmemeval' : '--cases', path);
  }
  if (dataset === 'longmemeval') {
    if (!['rules', 'utterances'].includes(config.preload)) throw new Error('无效的预置方式');
    flags.push('--preload', config.preload);
    if (config.abstention === true) flags.push('--include-abstention');
    if (config.compactionThreshold !== undefined) throw new Error('单轮预置历史不支持多轮压缩阈值。');
  } else {
    const threshold = compactionThreshold(config.compactionThreshold);
    const policy = config.compaction ?? 'natural';
    if (!['fixed', 'natural'].includes(policy) || (policy === 'fixed' && (managed || threshold))) {
      throw new Error('请单独选择原生策略、额外压缩阈值或固定评分点压缩。');
    }
    flags.push('--compaction', policy);
    if (threshold) flags.push('--compaction-threshold', String(threshold));
  }
  if (mode !== 'web' && dataset !== 'longmemeval' && config.extraction) {
    if (!['rules', 'model'].includes(config.extraction)) throw new Error('无效的记忆抽取方式');
    flags.push('--extraction', config.extraction);
  }
  if (mode === 'live' || mode === 'codebuddy') flags.push('--model', field(config.model, '模型 ID', true));
  if (mode === 'codebuddy') {
    const home = field(config.harnessHome, 'Harness 数据目录');
    if (home) flags.push('--harness-home', resolve(repository, home));
  }
  return flags;
}

function json(response, code, data) {
  response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function readParameters(request) {
  if (!/^application\/json(?:;|$)/iu.test(request.headers['content-type'] ?? '')) throw new Error('请使用 JSON 参数');
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 32768) throw new Error('评测参数过大');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function startRun(runs, id, output, args, webUrl, archive) {
  const run = { id, output, status: 'running', log: '', done: 0, total: 0 };
  const marker = output + '.cancel';
  const env = { ...process.env, DSH_EVAL_CANCEL_FILE: marker, DSH_EVAL_ARCHIVE: archive === true ? '1' : '0' };
  if (webUrl) env.DSH_WEB_START_URL = webUrl;
  const child = spawn(process.execPath, process.versions.bun ? ['--no-env-file', '--no-install', ...args] : args, { cwd: repository, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env });
  runs.set(id, run);
  let fallback;
  // Keep the process handle and credentials private. The runner and Python bridge
  // share a one-shot marker outside the report directory (created by the runner).
  Object.defineProperty(run, 'cancel', { configurable: true, value() {
    if (run.archiving || child.exitCode != null || child.signalCode != null) return false;
    mkdirSync(join(output, '..'), { recursive: true });
    writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
    run.cancelling = true;
    fallback = setTimeout(() => {
      if (child.exitCode == null && child.signalCode == null) child.kill();
    }, 15000);
    return true;
  } });
  const receive = chunk => {
    const key = process.env.DEEPSEEK_API_KEY;
    run.log = (run.log + (key ? chunk.replaceAll(key, '[redacted]') : chunk)).slice(-12000);
    if (run.log.includes('正在归档本次会话')) run.archiving = true;
    const scoring = [...run.log.matchAll(/^语义评判 (\d+) \/ (\d+)/gmu)].at(-1);
    if (scoring) run.scoring = scoring.slice(1).map(Number);
    const progress = [...run.log.matchAll(/^(\d+)\/(\d+)\s.+$/gmu)].at(-1);
    if (progress) [run.done, run.total] = progress.slice(1).map(Number);
    const turn = [...run.log.matchAll(/^([\w-]+) \S+ · (\d+)\/(\d+) turns$/gmu)].at(-1);
    run.turn = turn && (!progress || turn.index > progress.index)
      ? { variant: turn[1], done: Number(turn[2]), total: Number(turn[3]) } : null;
  };
  child.stdout.setEncoding('utf8').on('data', receive);
  child.stderr.setEncoding('utf8').on('data', receive);
  child.once('error', error => { receive(error.message); });
  child.once('close', async code => {
    clearTimeout(fallback);
    delete run.cancel;
    const report = await readSummary(output);
    const status = run.cancelling && !report ? 'cancelled' : code === 0 ? 'completed' : 'failed';
    if (run.cancelling) await rm(marker, { force:true }).catch(() => {});
    if (status === 'cancelled') receive('\n已终止评测，未生成完整报告。\n');
    if (status !== 'completed' && !report) {
      try {
        await mkdir(output, { recursive: true, mode: 0o700 });
        const saved = { status, log: run.log, done: run.done, total: run.total, turn: run.turn, scoring: run.scoring, startedAt: new Date().toISOString() };
        await writeFile(join(output, 'run-state.json'), JSON.stringify(saved), { mode: 0o600 });
      } catch (error) {
        receive(error.message);
      }
    }
    run.cancelling = run.archiving = false;
    run.status = status;
  });
  return run;
}

const readSummary = output => readFile(join(output, 'summary.json'), 'utf8').then(JSON.parse).catch(() => null);

const readRunState = output => readFile(join(output, 'run-state.json'), 'utf8').then(JSON.parse).catch(() => null);

async function listReports(root) {
  const items = await readdir(root, { withFileTypes: true }).catch(() => []);
  const entries = await Promise.all(items.filter(item => item.isDirectory() && uuid.test(item.name)).map(async item => {
    const output = join(root, item.name);
    const summary = await readSummary(output);
    if (!summary?.groups?.length) {
      const state = await readRunState(output);
      return state && { id: item.name, startedAt: state.startedAt, status: state.status };
    }
    const { startedAt, dataset, datasetName, protocol, mode, variants, experiment, historicalAssistant } = summary;
    return { id: item.name, startedAt, dataset, datasetName, protocol, mode, experiment, historicalAssistant,
      compaction: summary.compaction, compactionThreshold: summary.compactionThreshold,
      probePlan: summary.probePlan, judgeModel: summary.judgeModel, paper: summary.paper,
      status: summary.groups.some(group => group.valid < group.runs) ? 'failed' : 'completed',
      variants: variants?.map(({ id }) => ({ id })) };
  }));
  return entries.filter(Boolean).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
}

async function restoreCacheMetrics(root, output, summary) {
  if (!summary?.groups?.some(group => group.cacheHitRate === undefined)) return summary;
  const sources = summary.webSources
    ? summary.webSources.map(({ output: source }) => resolve(source)).filter(source =>
      resolve(source, '..') === resolve(root) && uuid.test(basename(source)))
    : [output];
  const key = row => JSON.stringify([row.variant, row.conversationId ?? row.caseId, row.repetition]);
  const byGroup = new Map();
  for (const directory of sources) {
    const [answers, observations] = await Promise.all(['cases.jsonl', 'calls.jsonl']
      .map(name => readFile(join(directory, name), 'utf8').then(contents =>
        contents.split(/\r?\n/u).filter(line => line.trim()).map(JSON.parse)).catch(() => [])));
    const completed = new Set(answers.filter(row => row.conversationId === undefined
      ? row.status === 'ok' : row.conversation?.completed).map(key));
    const bySample = new Map();
    for (const row of observations) {
      const sample = key(row);
      if (!completed.has(sample)) continue;
      if (!bySample.has(sample)) bySample.set(sample, []);
      bySample.get(sample).push(row);
    }
    for (const calls of bySample.values()) {
      const tokens = summarizeCalls(calls);
      if (tokens.total === null) continue;
      const { variant } = calls[0];
      if (!byGroup.has(variant)) byGroup.set(variant, []);
      byGroup.get(variant).push(tokens);
    }
  }
  return { ...summary, groups: summary.groups.map(group => group.cacheHitRate === undefined
    ? { ...group, ...cacheHitMetrics(byGroup.get(group.id) ?? []) } : group) };
}

async function judgementPage(root, output, summary, url, size = 16) {
  const ownCases = await lstat(join(output, 'cases.jsonl')).then(file => file.isFile()).catch(() => false);
  const dirs = summary.webSources && !ownCases
    ? summary.webSources.map(({ output: source }) => resolve(source))
      .filter(source => source.startsWith(resolve(root) + sep) && uuid.test(basename(source)))
    : [output];
  const page = Math.max(0, Math.floor(Number(url.searchParams.get('page')) || 0));
  const filter = url.searchParams.get('decision');
  const items = [];
  let total = 0;
  for (const directory of dirs) {
    const lines = createInterface({ input: createReadStream(join(directory, 'cases.jsonl')) });
    try {
      for await (const line of lines) {
        if (!line.trim()) continue;
        const row = JSON.parse(line);
        const decision = row.judgement?.decision ?? (row.status === 'error' ? 'unavailable'
          : row.stale ? 'stale' : row.correct ? 'correct' : 'incorrect');
        const bucket = row.abstentionExpected && row.correct && row.refused ? 'correct' : decision;
        if (filter && filter !== (filter === 'refused' ? decision : bucket)) continue;
        if (total >= page * size && items.length < size) {
          const { caseId, sourceId, category, variant, repetition, turn, question, answer, expected,
            staleValues, testsStale, abstentionExpected, error, correct, judgement,
            conversationId, evidence, evidenceUnlocated, recentDistance, delay, compactedEvidence, probe, timing } = row;
          items.push({ caseId, sourceId, category, variant, repetition, turn, question, answer, expected,
            staleValues, testsStale, abstentionExpected, error, correct, judgement, decision,
            conversationId, evidence, evidenceUnlocated, recentDistance, delay, compactedEvidence, probe, timing });
        }
        total++;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return { items, total, page, size };
}

export function createEvaluationServer({ allowFixtureRuns = false, outputRoot = join(repository, 'data', 'gui-runs'),
  datasetRoot = join(repository, 'data', 'datasets'), paperRoot = join(outputRoot, '..', 'papers') } = {}) {
  const harness = managedHarness(repository, outputRoot);
  const preferences = join(outputRoot, '..', 'theme.txt');
  const themes = new Set(['system', 'light', 'dark']);
  const runs = new Map();
  const library = datasetLibrary(repository, datasetRoot);
  let maintenanceBusy = false;
  let exporting = false;
  const running = () => [...runs.values()].some(run => run.status === 'running');
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    const address = server.address();
    if (!address || request.headers.host !== '127.0.0.1:' + address.port) return json(response, 403, { error: '请通过本机地址打开评测界面' });
    const origin = 'http://' + request.headers.host;
    let url;
    try {
      url = new URL(request.url, origin);
    } catch {
      return json(response, 400, { error: '无效的地址' });
    }
    if (url.origin !== origin) return json(response, 403, { error: '无效的访问来源' });
    try {
      if (request.method === 'GET' && assets.has(url.pathname)
        && !(process.env.DSH_EVAL_PORTABLE === '1' && url.pathname === '/setup.html')) {
        const [file, contentType] = assets.get(url.pathname);
        let content = await readFile(file);
        if (url.pathname === '/') {
          const value = await readFile(preferences, 'utf8').then(text => text.trim()).catch(() => 'system');
          if (themes.has(value)) content = content.toString().replace('data-theme="system"', 'data-theme="' + value + '"');
        }
        response.writeHead(200, { 'Content-Type': contentType });
        return response.end(content);
      }
      if (request.method === 'POST' && url.pathname === '/api/theme') {
        if (request.headers.origin !== origin) return json(response, 403, { error: '请从本机页面更改主题' });
        const { theme } = await readParameters(request);
        if (!themes.has(theme)) return json(response, 400, { error: '未知界面主题' });
        await mkdir(join(outputRoot, '..'), { recursive: true });
        await writeFile(preferences, theme, 'utf8');
        return json(response, 200, { theme });
      }
      if (request.method === 'GET' && url.pathname === '/api/environment') {
        const [tools] = await Promise.all([environment(), harness.load()]);
        return json(response, 200, { ...tools, harness: Boolean(harness.status().installations.selectedId) });
      }
      const service = () => ({ ...harness.status(), busy: running() || maintenanceBusy });
      if (request.method === 'GET' && url.pathname === '/api/harness') {
        await harness.load();
        return json(response, 200, service());
      }
      if (request.method === 'POST' && /^\/api\/harness\/(start|stop|open|check|select|refresh)$/u.test(url.pathname)) {
        if (request.headers.origin !== origin) return json(response, 403, { error: '请从本机页面管理 DSH' });
        const choosing = url.pathname.endsWith('/select');
        const id = choosing ? (await readParameters(request)).id : undefined;
        if (choosing && typeof id !== 'string') return json(response, 400, { error: '请选择 Harness 安装。' });
        if (url.pathname.endsWith('/open')) await harness.open();
        else if (running() || maintenanceBusy) return json(response, 409, { error: '请等待当前任务结束' });
        else if (choosing || url.pathname.endsWith('/refresh')) {
          maintenanceBusy = true;
          try { await harness.configure(id); }
          finally { maintenanceBusy = false; }
        } else if (url.pathname.endsWith('/stop')) harness.stop();
        else harness.start(url.pathname.endsWith('/check'));
        return json(response, 200, service());
      }
      if (request.method === 'GET' && url.pathname === '/api/datasets') {
        return json(response, 200, { items: await library.list(), replayCommand: library.command });
      }
      const datasetMatch = /^\/api\/datasets\/([a-z0-9-]+)$/u.exec(url.pathname);
      if (datasetMatch && ['POST', 'DELETE'].includes(request.method)) {
        if (request.headers.origin !== origin) return json(response, 403, { error: '请从本机评测页面管理数据集' });
        const [, dataset] = datasetMatch;
        if (!library.dataset(dataset)) return json(response, 404, { error: '未知数据集' });
        if (request.method === 'POST') {
          if (dataset === 'timlmembench' && running()) return json(response, 409, { error: '请等待评测结束' });
          void library.download(dataset);
          return json(response, 202, { accepted: true });
        }
        if (running() || maintenanceBusy || library.busy(dataset)) return json(response, 409, { error: '请等待下载或评测结束' });
        maintenanceBusy = true;
        try {
          await library.remove(dataset);
          return json(response, 200, { deleted: true });
        } finally {
          maintenanceBusy = false;
        }
      }
      const pdf = /^\/api\/runs\/([^/]+)\/pdf$/u.exec(url.pathname);
      if (request.method === 'POST' && pdf && uuid.test(pdf[1])) {
        if (request.headers.origin !== origin) return json(response, 403, { error: '请从本机页面导出 PDF' });
        if (exporting || maintenanceBusy || runs.get(pdf[1])?.status === 'running') {
          return json(response, 409, { error: '请等待当前任务结束再导出。' });
        }
        exporting = true;
        try {
          const output = join(outputRoot, pdf[1]);
          const summary = await readSummary(output);
          if (!summary?.groups?.length) return json(response, 404, { error: '未找到可导出的评测结果。' });
          const rows = await judgementPage(outputRoot, output, summary, new URL(origin), 150);
          const data = await exportPdf(summary, rows);
          response.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="DSH-report.pdf"' });
          return response.end(data);
        } finally {
          exporting = false;
        }
      }
      const stop = /^\/api\/runs\/([^/]+)\/cancel$/u.exec(url.pathname);
      if (request.method === 'POST' && stop && uuid.test(stop[1])) {
        if (request.headers.origin !== origin) return json(response, 403, { error: '请从本机评测页面终止任务' });
        const run = runs.get(stop[1]);
        if (!run) return json(response, 404, { error: '未找到运行中的任务' });
        if (run.status === 'cancelled') return json(response, 200, { status: 'cancelled' });
        if (run.cancelling) return json(response, 202, { status: 'cancelling' });
        if (run.status !== 'running' || !run.cancel?.()) return json(response, 409, { error: '评测已结束' });
        return json(response, 202, { status: 'cancelling' });
      }
      const recordMatch = /^\/api\/runs\/([^/]+)$/u.exec(url.pathname);
      if (request.method === 'DELETE' && recordMatch && uuid.test(recordMatch[1])) {
        if (request.headers.origin !== origin) return json(response, 403, { error: '请从本机评测页面删除记录' });
        if (running() || maintenanceBusy) return json(response, 409, { error: '请等待评测结束' });
        if (exporting) return json(response, 409, { error: '请等待报告导出完成。' });
        const id = recordMatch[1];
        const output = join(outputRoot, id);
        maintenanceBusy = true;
        try {
          const owned = await lstat(output).then(file => file.isDirectory()).catch(() => false);
          if (!owned || (!runs.has(id) && !await readSummary(output) && !await readRunState(output))) {
            return json(response, 404, { error: '未找到评测记录' });
          }
          await Promise.all([...reports, 'archive.json', 'manifest.json', 'run-state.json', 'hypotheses']
            .map(name => rm(join(output, name), { force: true, recursive: name === 'hypotheses' })));
          runs.delete(id);
          return json(response, 200, { deleted: true });
        } finally {
          maintenanceBusy = false;
        }
      }
      if (request.method === 'GET' && url.pathname === '/api/runs') {
        return json(response, 200, { items: await listReports(outputRoot) });
      }
      if (request.method === 'POST' && ['/api/runs', '/api/paper'].includes(url.pathname)) {
        if (request.headers.origin !== origin) return json(response, 403, { error: '请从本机评测页面发起运行' });
        const config = await readParameters(request);
        if (running() || maintenanceBusy) return json(response, 409, { error: '已有评测在运行' });
        const id = randomUUID();
        const output = join(outputRoot, id);
        if (config.mode !== 'web' && !(allowFixtureRuns && config.mode === 'mock')) {
          return json(response, 400, { error: '请连接本机 DeepSeek Harness 进行评测。' });
        }
        const item = library.dataset(config.dataset);
        let managed;
        if (item && item.id !== 'timlmembench') {
          if (config.mode !== 'web') throw new Error('此数据集通过 Harness Web 回放');
          if (!await library.installed(item.id)) throw new Error('请先在数据集库下载此数据集');
          managed = { ...item, path: library.local(item.id) };
          if (item.switchReplay) {
            const info = JSON.parse(await readFile(join(managed.path, '..', 'info.json'), 'utf8'));
            managed.cases = info.cases;
          }
        }
        if (running() || maintenanceBusy || (item && library.busy(item.id))) {
          return json(response, 409, { error: '请等待下载、删除或评测结束' });
        }
        const preview = url.pathname === '/api/paper';
        if (!preview && config.mode === 'web' && !config.webUrl?.trim()) config.webUrl = harness.link();
        const settings = preview ? {
          dataset: config.dataset, dataPath: config.dataPath, limit: config.limit, repeat: 1,
          mode: managed ? 'web' : 'mock', cli: 'unused', webUrl: 'preview', webGroup: 'native',
          historyMode: config.historyMode, probeMode: 'paper', pointCount: config.pointCount,
          preload: 'utterances', abstention: config.abstention,
        } : config;
        const args = buildRunArgs(settings, output, managed);
        if (settings.probeMode === 'paper') args.push('--paper-root', paperRoot);
        if (preview) {
          maintenanceBusy = true;
          try { return json(response, 200, await previewPaper(args.slice(1))); }
          finally { maintenanceBusy = false; }
        }
        startRun(runs, id, output, args, config.mode === 'web' ? config.webUrl.trim() : undefined, config.archiveSessions);
        return json(response, 202, { id });
      }
      if (request.method === 'POST' && url.pathname === '/api/rescore') {
        if (request.headers.origin !== origin) return json(response, 403, { error: '请从本机评测页面发起重新评分' });
        if (running() || maintenanceBusy) return json(response, 409, { error: '已有评测在运行' });
        const config = await readParameters(request);
        if (!uuid.test(config?.id ?? '')) throw new Error('请选择已完成的评测');
        const source = join(outputRoot, config.id);
        const saved = await readSummary(source);
        if (!saved || saved.webSources) throw new Error('请选择可重新评分的单次运行。');
        const webUrl = saved.mode === 'mock' ? '' : field(config.webUrl?.trim() || harness.link(), 'Harness 启动链接', true);
        if (running() || maintenanceBusy) return json(response, 409, { error: '已有评测在运行' });
        const id = randomUUID();
        const output = join(outputRoot, id);
        const judge = saved.mode === 'mock' ? '' : judgeId(config.judgeModel ?? saved.judgeModel);
        startRun(runs, id, output, [rescore, source, output, judge ?? ''], webUrl, config.archiveSessions);
        return json(response, 202, { id });
      }
      if (request.method === 'POST' && url.pathname === '/api/compare-web') {
        if (request.headers.origin !== origin) return json(response, 403, { error: '请从本机评测页面发起对照' });
        const { id: selected } = await readParameters(request);
        if (typeof selected !== 'string' || !uuid.test(selected)) throw new Error('请选择已完成的 Web 评测');
        const id = randomUUID();
        const output = join(outputRoot, id);
        if (running() || maintenanceBusy) return json(response, 409, { error: '请等待当前任务结束' });
        maintenanceBusy = true;
        try {
          await compareWebRuns(outputRoot, join(outputRoot, selected), output);
        } finally {
          maintenanceBusy = false;
        }
        runs.set(id, { id, output, status: 'completed', log: '', done: 0, total: 0 });
        return json(response, 201, { id });
      }
      if (request.method === 'GET') {
        const [, api, type, id, file, hypothesis, extra] = url.pathname.split('/');
        if (api !== 'api' || type !== 'runs' || !uuid.test(id ?? '') || extra) return json(response, 404, { error: '未找到评测记录' });
        const current = runs.get(id);
        const output = join(outputRoot, id);
        const summary = current?.status === 'running' ? null : await readSummary(output);
        const saved = !current && !summary && await readRunState(output);
        const run = current ?? (saved ? { id, output, ...saved } : summary?.groups?.length ? {
          id, output, status: summary.groups.some(group => group.valid < group.runs) ? 'failed' : 'completed',
          log: '', done: 0, total: 0,
        } : null);
        if (!run) return json(response, 404, { error: '未找到评测记录' });
        if (!file) {
          const hypotheses = summary?.protocol === 'longmemeval-single-turn'
            ? (await readdir(join(run.output, 'hypotheses')).catch(() => [])).filter(name => filenames.test(name))
            : [];
          const archive = summary && await readFile(join(output, 'archive.json'), 'utf8').then(JSON.parse).catch(() => null);
          return json(response, 200, { ...run, archive, summary: await restoreCacheMetrics(outputRoot, output, summary), hypotheses });
        }
        if (file === 'judgements' && !hypothesis && summary) {
          return json(response, 200, await judgementPage(outputRoot, output, summary, url));
        }
        const path = file === 'hypotheses' && filenames.test(hypothesis ?? '')
          ? join(run.output, file, hypothesis) : reports.has(file) && hypothesis === undefined ? join(run.output, file) : null;
        if (!path || run.status === 'running') return json(response, 404, { error: '未找到报告' });
        const body = await readFile(path).catch(() => null);
        if (body === null) return json(response, 404, { error: '未找到报告' });
        response.writeHead(200, { 'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="' + (hypothesis ?? file) + '"' });
        return response.end(body);
      }
      return json(response, 404, { error: '未找到页面' });
    } catch (error) {
      if (!response.headersSent) return json(response, 400, { error: error.message });
      response.end();
    }
  });
  server.once('close', () => harness.stop());
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { port: { type: 'string', default: '3088' } } });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be in [0, 65535]');
  const server = createEvaluationServer();
  server.listen(port, '127.0.0.1', () => console.log('评测界面 http://127.0.0.1:' + server.address().port));
}
