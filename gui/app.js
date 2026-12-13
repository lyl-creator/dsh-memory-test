import { setupService } from './service.js';
import { setupLibrary } from './library.js';
import { updatePaper, paperParams } from './paper.js';
import { makePlan, judgeId, fullHistoryDistances, thresholds } from './plans.mjs';
import { datasetLabel, historyLabel, showDashboard } from './results.js';

const byId = id => document.getElementById(id);
const form = byId('settings');
const dataset = byId('dataset');
const groups = byId('groups');
const mode = byId('mode');
const compaction = byId('compaction');
for (const tokens of thresholds) {
  byId('pressure-options').append(new Option('额外阈值 · ' + tokens / 1024 + 'K Token', String(tokens)));
}
const start = byId('start');
const status = byId('status');
const alert = byId('form-error');
const progress = byId('progress');
const statusLabels = { idle: '就绪', running: '运行中', completed: '已完成', failed: '运行失败' };
const history = byId('run-history');
let active;
let currentRun;
let library;
let lastDataset;
const service = setupService(request, () => {
  if (!currentRun || currentRun.status === 'idle') updateGuide();
});

function previewPlan() {
  const type = byId('probeMode');
  const list = byId('distances');
  const item = library?.item(dataset.value);
  const lengths = item?.lengths?.slice(0, Number(byId('limit').value));
  const enabled = !type.disabled && type.value !== 'original';
  const paper = type.value === 'paper';
  updatePaper(paper, lengths, request);
  const timed = enabled && !paper && type.value !== 'delayed';
  const spacing = byId('spacing');
  const allowFull = timed && Boolean(item?.lengths?.length);
  spacing.querySelector('[value=full]').disabled = !allowFull;
  if (!allowFull && spacing.value === 'full') spacing.value = 'interval';
  const custom = spacing.value === 'custom';
  const full = spacing.value === 'full';
  const automatic = byId('full-distances');
  automatic.disabled = !full;
  automatic.value = '';
  byId('original-plan').hidden = enabled || !item?.lengths?.length;
  byId('full-history').textContent = '全程多点评分 · 每段 ' + (Number(byId('pointCount').value) || 4) + ' 道合成题';
  byId('probe-controls').hidden = !enabled || paper;
  list.hidden = list.disabled = !enabled || paper || !custom;
  byId('pointCount').disabled = !enabled || paper || custom;
  byId('pointInterval').disabled = !enabled || paper || custom || full;
  byId('pointInterval').parentElement.hidden = full;
  byId('pointCount').closest('.field-row').hidden = custom;
  const judge = byId('judgeModel');
  const mock = mode.value === 'mock';
  const code = enabled && type.value === 'scheduled';
  judge.disabled = mock || code;
  byId('judge-fields').hidden = mock;
  const independent = !judge.disabled && judge.value.trim() !== '';
  byId('judge-note').textContent = code ? '定距编号按唯一答案自动评分，无需调用裁判。'
    : independent ? (mode.value === 'web' ? '一键启动已包含裁判支持。' : '') + '选用不同的模型。调用失败将保留待复核，不回退到被测模型。'
      : '仅评分时另开会话，不重置被测对话。留空沿用被测模型，也可指定其他模型。';
  const recorded = item?.exactReplay && (!item.switchReplay || byId('historyMode').value === 'recorded');
  byId('replay-command').hidden = mode.value !== 'web' || !(recorded || independent);
  const controlled = ['builtin', 'lifecycle', 'long-replay'].includes(dataset.value) && !enabled;
  byId('interference-field').hidden = byId('extraTurns').disabled = !controlled;
  byId('experiment-options').hidden = mode.value !== 'web' && !controlled;
  byId('experiment-options').querySelector('summary').textContent = mode.value === 'web'
    ? controlled ? '实验批次与干扰轮次' : '实验批次' : '干扰轮次';
  const preview = byId('probe-preview');
  type.setCustomValidity('');
  list.setCustomValidity('');
  judge.setCustomValidity('');
  try { if (independent) judgeId(judge.value.trim()); } catch (error) { judge.setCustomValidity(error.message); }
  if (!enabled || paper) return;
  try {
    const count = Number(byId('pointCount').value);
    if (full) automatic.value = fullHistoryDistances(lengths, count);
    const plan = makePlan(type.value, count, Number(byId('pointInterval').value),
      custom ? list.value || ' ' : automatic.value || undefined);
    const ds = plan.distances;
    const n = Number(byId('limit').value) * Number(byId('repeat').value);
    const rounds = ds.at(-1) + 1;
    const used = rounds - 1 - ds.length;
    const pad = lengths?.reduce((sum, len) => sum + Math.max(0, used - len), 0);
    const total = timed ? n * rounds : lengths
      ? lengths.reduce((sum, len) => sum + (len + 1) * ds.length, 0) * Number(byId('repeat').value)
        + ds.reduce((a, b) => a + b, 0) * n : undefined;
    preview.classList.toggle('cost-warning', total > 1000 || (item?.switchReplay && !recorded));
    const maximum = !timed && !lengths;
    preview.textContent = (timed ? '距首轮 ' : '原题前追加 ') + ds.join('、') + ' 轮。每组' + (maximum ? '最多 ' : '共 ') + n * ds.length + ' 个评分点。'
      + (total && (!timed || n > 1) ? '每组累计 ' + total.toLocaleString() + ' 轮。' : '')
      + (timed ? '每段共 ' + rounds + ' 轮，首轮写入' + (code ? '合成登记编号' : '合成交付安排') + '，每次考查不同项目。'
        + (full ? '覆盖全部历史，不考原题。' : '背景最多取原始历史前 ' + used + ' 轮，不考原题。')
        + (pad === undefined ? '不足时补充无关备忘。' : pad ? '每组补充 ' + pad * Number(byId('repeat').value) + ' 轮无关备忘。' : '')
        : '每档独立回放到首道记忆题，重复历史会增加用量。' + (maximum ? '跳过没有记忆题的会话。' : ''))
      + (item?.switchReplay && !recorded ? '实时对话会逐轮调用模型，回复可能偏离原始历史。' : '');
  } catch (error) {
    (custom ? list : type).setCustomValidity(error.message);
    preview.classList.add('cost-warning');
    preview.textContent = error.message;
  }
}

function reflectOptions() {
  const long = dataset.value === 'longmemeval';
  const timl = dataset.value === 'timlmembench';
  const web = mode.value === 'web';
  library?.syncScale();
  const choice = library?.item(dataset.value);
  const type = byId('probeMode');
  for (const option of type.options) option.disabled = long && !['original','paper'].includes(option.value);
  if (lastDataset !== dataset.value) {
    const previous = library?.item(lastDataset);
    if (choice?.switchReplay && !previous?.switchReplay) type.value = 'paper';
    else if (previous?.switchReplay && !choice?.switchReplay && type.value === 'paper') type.value = 'original';
    if (long && type.selectedOptions[0].disabled) type.value = 'original';
    lastDataset = dataset.value;
  }
  const historyMode = byId('historyMode');
  historyMode.disabled = !web || !choice?.switchReplay;
  byId('history-fields').hidden = historyMode.disabled;
  const limit = byId('limit');
  limit.max = choice?.cases || 500;
  if (Number(limit.value) > Number(limit.max)) limit.value = limit.max;
  const singleCase = choice?.cases === 1 || ['long-replay', 'lifecycle', 'longds-netflix'].includes(dataset.value);
  byId('limit').readOnly = singleCase;
  if (singleCase) byId('limit').value = '1';
  byId('experiment-field').hidden = !web;
  byId('experiment').disabled = !web;
  byId('extraction-field').hidden = long;
  byId('extraction').disabled = long || web;
  const path = byId('dataPath');
  byId('limit-label').textContent = long ? '用例数' : choice?.cases ? '会话数 · 最多 ' + choice.cases : '会话数';
  if (long && !path.value) path.value = 'data/longmemeval_oracle.json';
  if (dataset.value === 'cases' && path.value === 'data/longmemeval_oracle.json') path.value = '';
  byId('dataset-file').hidden = dataset.value !== 'cases' && !long;
  byId('dataset-link').hidden = !long;
  path.disabled = byId('dataset-file').hidden;
  previewPlan();
  byId('preload-fields').hidden = !long;
  const managed = choice && choice.id !== 'timlmembench';
  byId('replay-fields').hidden = compaction.disabled = long;
  const fixed = compaction.querySelector('[value=fixed]');
  fixed.hidden = fixed.disabled = Boolean(managed);
  if (managed && compaction.value === 'fixed') compaction.value = 'natural';
  const entries = long ? [
    ['', '自动 · 有插件时运行全量历史 / BM25 / DSH'],
    ['full-context', '仅全量历史'],
    ['full-context,full', '全量历史 / DSH'],
    ['full-context,bm25,full', '全量历史 / BM25 / DSH'],
    ['full-context,native,bm25,full', '四组 · 加入无记忆原生组'],
  ] : [
    ['', dataset.value === 'long-replay' || timl
      ? '自动 · 有插件时运行 A / B / C' : '自动 · 有插件时运行原生 / DSH'],
    ['native,float,full', 'A 原生 / B 浮点余弦 / C DSH'],
    ['float,full', 'B 浮点余弦 / C DSH · 对比编码'],
    ['native', '仅原生 Harness'],
    ['native,full', '原生 / DSH'],
    ['native,full,no-gate,native-compaction', '四组 · 加入门控与压缩消融'],
  ];
  const previous = groups.value;
  groups.replaceChildren(...entries.map(([value, label]) => new Option(label, value)));
  if (entries.some(([value]) => value === previous)) groups.value = previous;
}

function reflectMode() {
  const web = mode.value === 'web';
  const isolated = byId('isolated-fields');
  isolated.hidden = web;
  for (const element of isolated.querySelectorAll('input, select')) element.disabled = web;
  const advanced = byId('isolated-advanced');
  advanced.hidden = web;
  for (const field of advanced.querySelectorAll('input, select')) field.disabled = web;
  byId('web-fields').hidden = !web;
  service.update(currentRun?.status === 'running');
  byId('webGroup').disabled = !web;
  for (const option of dataset.querySelectorAll('[data-managed]')) option.disabled = !web;
  if (!web && dataset.selectedOptions[0]?.dataset.managed) dataset.value = 'long-replay';
  reflectOptions();
  const single = dataset.querySelector('[value=longmemeval]');
  single.disabled = web;
  if (web && dataset.value === 'longmemeval') {
    dataset.value = 'long-replay';
    reflectOptions();
  }
  const codebuddy = mode.value === 'codebuddy';
  const model = byId('model');
  byId('live-fields').hidden = web || mode.value === 'mock';
  model.required = !web && mode.value !== 'mock';
  byId('codebuddy-fields').hidden = !codebuddy;
  byId('harnessHome').disabled = !codebuddy;
  byId('api-hint').hidden = codebuddy;
  if (!model.value || ['deepseek-flash', 'deepseek-v4.1-flash'].includes(model.value)) {
    model.value = codebuddy ? 'deepseek-v4.1-flash' : 'deepseek-flash';
  }
}

function showError(message) {
  alert.textContent = message;
  alert.hidden = !message;
}

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}

function historyActions() {
  const disabled = history.disabled || !history.value;
  byId('open-run').disabled = disabled;
  byId('remove-run').disabled = disabled;
}

async function refreshHistory(index) {
  try {
    const { items } = await request('/api/runs');
    history.replaceChildren(...items.map(item => new Option(historyLabel(item), item.id)));
    const selected = index ?? Math.max(0, items.findIndex(item => item.id === active));
    history.selectedIndex = Math.min(selected, items.length - 1);
    byId('history-list').hidden = !items.length;
    byId('history-empty').hidden = Boolean(items.length);
    historyActions();
  } catch (error) {
    byId('history-message').textContent = error.message;
  }
}

function render(run) {
  currentRun = run;
  const running = run.status === 'running';
  service.update(running);
  window.chrome?.webview?.postMessage(running);
  status.className = 'status ' + run.status;
  status.textContent = statusLabels[run.status];
  start.disabled = running;
  history.disabled = running;
  byId('remove-run').disabled = running || !history.value;
  byId('progress-block').hidden = !running && !run.total;
  byId('run-detail').textContent = running ? (run.scoring ? '正在进行独立语义评判' : '正在回放会话')
    : run.summary ? run.summary.groups.length + ' 组 · ' + (run.summary.mode === 'mock' ? '本地模拟' : '评测报告')
      : '本次运行未生成结果。';
  const log = byId('log');
  if (run.status === 'idle') byId('log-panel').open = false;
  log.textContent = run.log || (running ? '正在启动 Harness。' : '此记录没有实时日志。');
  if (run.status === 'failed') byId('log-panel').open = true;
  const turn = running && !run.scoring && run.turn;
  const [done, total] = running && run.scoring ? run.scoring : turn ? [turn.done, turn.total] : [run.done, run.total];
  document.querySelector('label[for=progress]').textContent = running && run.scoring ? '语义评判'
    : turn ? '当前会话 · ' + turn.variant : '会话进度';
  if (total > 0) {
    progress.max = total;
    progress.value = done;
    byId('progress-count').textContent = done + ' / ' + total;
  } else {
    progress.removeAttribute('value');
    byId('progress-count').textContent = running ? '正在准备' : '未完成';
  }
  byId('compare-error').hidden = true;
  showDashboard(run);
  const idle = run.status === 'idle';
  byId('new-run').hidden = idle || running;
  byId('open-history').disabled = running;
  byId('check-count').hidden = !idle;
  byId('checks').hidden = !idle;
  byId('trial').hidden = !idle;
  byId('run-notice').hidden = !idle;
  byId('guide-title').textContent = idle ? '运行前检查' : running ? '已完成 ' + run.done + ' 段会话，运行日志会自动更新。' : '未生成报告，请查看运行日志。';
  if (idle) updateGuide();
  else byId('run-title').textContent = run.summary ? datasetLabel(run.summary) : running ? '评测任务' : '评测中断';
}

async function follow(id) {
  if (active !== id) return;
  try {
    const run = await request('/api/runs/' + id);
    if (active !== id) return;
    render(run);
    if (run.status === 'running') setTimeout(() => follow(id), 800);
    else {
      if (run.summary && window.matchMedia('(max-width: 820px)').matches) byId('results-title').scrollIntoView();
      await refreshHistory();
    }
  } catch (error) {
    if (active !== id) return;
    showError(error.message);
    start.disabled = false;
    history.disabled = false;
    active = undefined;
    await refreshHistory();
    sessionStorage.removeItem('dsh-evaluation-run');
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  showError('');
  start.disabled = true;
  const params = Object.fromEntries(new FormData(form));
  if (thresholds.includes(Number(params.compaction))) {
    params.compactionThreshold = Number(params.compaction);
    params.compaction = 'natural';
  }
  params.limit = Number(params.limit);
  params.repeat = Number(params.repeat);
  if (params.probeMode === 'paper') Object.assign(params, paperParams());
  else if (params.pointCount) {
    params.pointCount = Number(params.pointCount);
    params.pointInterval = Number(params.pointInterval);
  }
  if (params.judgeModel) params.judgeModel = params.judgeModel.trim();
  if (params.mode !== 'web') {
    params.topK = Number(params.topK);
    params.contextBytes = Number(params.contextBytes);
  }
  params.abstention = byId('abstention').checked;
  try {
    if (params.mode === 'web' && !service.connected() && !params.webUrl?.trim()) {
      byId('service-start').focus();
      throw new Error('请先启动 DSH，连接后核对模型和插件组别。');
    }
    const result = await request('/api/runs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    active = result.id;
    sessionStorage.setItem('dsh-evaluation-run', active);
    await follow(active);
  } catch (error) {
    showError(error.message);
    start.disabled = false;
  }
});

history.addEventListener('change', historyActions);
history.addEventListener('dblclick', () => byId('open-run').click());
history.addEventListener('keydown', event => {
  if (event.key === 'Enter') byId('open-run').click();
});
byId('open-run').addEventListener('click', async () => {
  if (!history.value) return;
  byId('history').close();
  showError('');
  active = history.value;
  sessionStorage.setItem('dsh-evaluation-run', active);
  await follow(active);
});

byId('remove-run').addEventListener('click', async () => {
  const id = history.value;
  if (!id || !window.confirm('删除这条本机评测记录及报告？Harness 会话仍可查看。')) return;
  const index = history.selectedIndex;
  history.disabled = true;
  historyActions();
  try {
    await request('/api/runs/' + id, { method: 'DELETE' });
    if (active === id) {
      active = undefined;
      sessionStorage.removeItem('dsh-evaluation-run');
      render({ status: 'idle' });
    }
    byId('history-message').textContent = '已删除所选记录。';
    history.disabled = true;
    await refreshHistory(index);
  } catch (error) {
    byId('history-message').textContent = error.message;
  } finally {
    history.disabled = false;
    historyActions();
    if (history.value) history.focus();
  }
});

const pdf = byId('export-pdf');
pdf.onclick = async () => {
  const id = active;
  const errorBox = byId('compare-error');
  errorBox.hidden = true;
  pdf.disabled = true;
  pdf.textContent = '生成中…';
  try {
    const response = await fetch('/api/runs/' + id + '/pdf', { method: 'POST' });
    if (!response.ok) throw new Error((await response.json()).error);
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.download = 'DSH-' + id.slice(0, 8) + '.pdf';
    link.href = url;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    pdf.disabled = false;
    pdf.textContent = '导出 PDF';
  }
};

const compare = byId('compare-web');
const compareError = byId('compare-error');
compare.addEventListener('click', async () => {
  compareError.hidden = true;
  compare.disabled = true;
  try {
    const result = await request('/api/compare-web', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: active }),
    });
    active = result.id;
    sessionStorage.setItem('dsh-evaluation-run', active);
    await follow(active);
  } catch (error) {
    compareError.textContent = error.message;
    compareError.hidden = false;
  } finally {
    compare.disabled = false;
  }
});

byId('rescore').addEventListener('click', async () => {
  compareError.hidden = true;
  byId('rescore').disabled = true;
  try {
    const webUrl = service.connected() || currentRun?.summary?.mode === 'mock' ? '' : byId('webUrl').value.trim();
    if (!service.connected() && !webUrl && currentRun?.summary?.mode !== 'mock') {
      throw new Error('请先在左侧选择 Harness Web 模式并启动 DSH。');
    }
    const { id } = await request('/api/rescore', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: active, webUrl, judgeModel: (!byId('judgeModel').disabled && byId('judgeModel').value.trim()) || currentRun.summary.judgeModel }),
    });
    active = id;
    sessionStorage.setItem('dsh-evaluation-run', active);
    await follow(active);
  } catch (error) {
    compareError.textContent = error.message;
    compareError.hidden = false;
  } finally {
    byId('rescore').disabled = false;
  }
});

function validWebUrl() {
  try {
    const link = new URL(byId('webUrl').value.trim());
    return ['http:', 'https:'].includes(link.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(link.hostname)
      && !link.username && !link.password && link.pathname === '/' && Boolean(link.searchParams.get('token'));
  } catch { return false; }
}

function updateGuide() {
  previewPlan();
  const web = mode.value === 'web';
  const limit = Number(compaction.value);
  const controlled = !compaction.disabled && thresholds.includes(limit);
  byId('replay-fields').classList.toggle('controlled', controlled);
  byId('compaction-hint').textContent = controlled
    ? '每轮提交前，若当前上下文估算达到 ' + limit.toLocaleString('zh-CN') + ' Token，就请求 Harness 压缩一次。原生策略仍可提前触发，模型窗口不变。'
    : compaction.value === 'fixed' ? '按试题标注位置请求压缩，不按 Token 数触发。'
      : '由 Harness 决定何时压缩。选择额外阈值可提前触发压缩，模型窗口大小不变。';
  const valid = web && (service.connected() || validWebUrl());
  byId('webUrl').setCustomValidity(web && byId('webUrl').value && !valid ? '请使用含 token 的本机 Harness 启动链接。' : '');
  const item = library?.item(dataset.value);
  const liveHistory = item?.switchReplay && byId('historyMode').value === 'live';
  if (item?.lengths) {
    const selectedLengths = item.lengths.slice(0, Number(byId('limit').value));
    const repeats = Number(byId('repeat').value);
    const rounds = selectedLengths.reduce((a, b) => a + b, 0) * repeats;
    const probes = selectedLengths.length * repeats;
    const estimate = byId('history-estimate');
    estimate.textContent = '原题模式每段 1 题。本组共 ' + rounds.toLocaleString() + ' 轮历史、' + probes + ' 道原题。'
      + (liveHistory ? '逐轮生成会增加用量，回答可能偏离原始历史。' : '按原文回放历史，另计压缩和评分用量。');
    estimate.classList.toggle('cost-warning', liveHistory);
  }
  if (currentRun && currentRun.status !== 'idle') return;
  const custom = !byId('dataset-file').hidden;
  const selected = input => input.selectedOptions[0]?.textContent ?? '';
  const model = { web: 'Harness Web', mock: '本地模拟', live: 'DeepSeek API', codebuddy: 'CodeBuddy' }[mode.value];
  byId('run-title').textContent = item?.label ?? selected(dataset).split(' · ')[0];
  byId('run-detail').textContent = [model, byId('limit').value + (dataset.value === 'longmemeval' ? ' 个用例' : ' 段会话'),
    '重复 ' + byId('repeat').value + ' 次', web ? selected(byId('webGroup')).slice(0, 1) + ' 组' : selected(groups).split(' · ')[0],
    controlled ? '额外压缩阈值 ' + limit / 1024 + 'K' : ''].filter(Boolean).join('   /   ');
  const checks = byId('checks');
  checks.replaceChildren();
  let ready = 0;
  function row(ok, title, hint, action, target) {
    if (ok) ready++;
    const line = document.createElement('div');
    line.className = ok ? 'checked' : 'pending';
    const text = document.createElement('div');
    const label = document.createElement('strong');
    label.textContent = title;
    const detail = document.createElement('p');
    detail.textContent = hint;
    text.append(label, detail);
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = action;
    button.onclick = () => {
      const control = byId(target);
      if (target === 'webUrl') byId('manual').open = true;
      if (control.tagName === 'BUTTON') control.click();
      else control.focus();
    };
    line.append(text, button);
    checks.append(line);
  }
  const available = custom ? Boolean(byId('dataPath').value.trim()) : item ? item.ready : dataset.value !== 'timlmembench';
  row(available, custom ? '数据文件' : '评测数据', custom ? byId('dataPath').value || '请填写数据文件路径'
    : item?.ready ? item.label + ' 已下载' : dataset.value === 'timlmembench' ? '首次运行会自动下载，也可提前下载。' : selected(dataset),
    custom ? '填写路径' : '数据集库', custom ? 'dataPath' : 'open-library');
  if (web) {
    row(valid, 'Harness Web', service.connected() ? '本机 DSH 已连接，请核对模型。'
      : valid ? '手动链接将在评测时验证。' : '启动本机 DSH 即可自动连接。',
      service.connected() ? '打开 DSH' : valid ? '查看链接' : '启动 DSH',
      service.connected() ? 'service-open' : valid ? 'webUrl' : 'service-start');
    row(true, '对照组', selected(byId('webGroup')) + '，请核对 Harness 中的实际状态。', '切换组别', 'webGroup');
  } else {
    row(Boolean(byId('cli').value.trim()), model, mode.value === 'mock' ? '使用本机 Harness，Token 用量为估算值。' : '将调用真实模型，请确认模型和登录配置。', '查看设置', 'mode');
    const needsPlugin = groups.value.split(',').some(id => id && !['native', 'full-context'].includes(id));
    const missing = needsPlugin && !byId('plugin').value.trim();
    row(!missing, '对照组', missing ? '所选组别需要填写待测插件目录。' : selected(groups), missing ? '填写目录' : '切换组别', missing ? 'plugin' : 'groups');
  }
  byId('check-count').textContent = ready + ' / 3 项已配置';
  status.textContent = ready === 3 ? '就绪' : '待配置';
  const diagnostic = dataset.value === 'lifecycle' && byId('probeMode').value === 'original';
  byId('trial').hidden = diagnostic;
  const notice = byId('run-notice');
  const extra = byId('extraTurns');
  const levels = !extra.disabled && extra.value ? extra.value.split(',').length + 1 : 1;
  notice.hidden = !diagnostic && levels === 1 && !item?.switchReplay;
  const sessionNote = byId('probeMode').value === 'delayed' ? '各等待档位单独回放，'
    : '历史和考题在同一段会话中，';
  notice.textContent = [item?.switchReplay ? sessionNote + '压缩看当前上下文占用，累计用量包含重复读取的历史。' + (liveHistory
    ? '模型会回答每条历史消息，请先核对轮数和用量。' : '历史回复使用原文，模型只回答考题。') : '',
    diagnostic ? '9 个评分点覆盖指代、相似实体、意图和槽位更新、遗忘、历史版本与保留。' : '',
    diagnostic && byId('compaction').value === 'fixed' ? '第 5 和第 11 轮提问前触发压缩（原始对话）。' : '',
    levels > 1 ? '启用 ' + levels + ' 档回放，额外轮次计入用量。' : ''].join('');
}

function resetView() {
  if (currentRun?.status === 'running') return;
  active = undefined;
  history.value = '';
  sessionStorage.removeItem('dsh-evaluation-run');
  render({ status: 'idle' });
}

for (const button of document.querySelectorAll('.close')) {
  button.onclick = () => button.closest('dialog').close();
}
byId('open-history').onclick = () => {
  byId('history-message').textContent = '';
  byId('history').showModal();
  void refreshHistory();
};
byId('quick').onclick = async () => {
  if (document.documentElement.dataset.portable) {
    showError('');
    start.disabled = byId('quick').disabled = true;
    try {
      const result = await request('/api/runs', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ demo: true, dataset: 'builtin', mode: 'mock' }),
      });
      active = result.id;
      sessionStorage.setItem('dsh-evaluation-run', active);
      await follow(active);
    } catch (error) {
      showError(error.message);
      start.disabled = false;
    } finally { byId('quick').disabled = false; }
    return;
  }
  mode.value = 'mock';
  dataset.value = 'builtin';
  byId('probeMode').value = 'original';
  byId('limit').value = byId('repeat').value = '1';
  byId('cli').value = byId('cli').defaultValue;
  byId('extraTurns').value = '';
  reflectMode();
  groups.value = 'native';
  updateGuide();
  start.focus();
};
byId('diagnose').onclick = () => {
  dataset.value = 'lifecycle';
  byId('probeMode').value = 'original';
  byId('extraTurns').value = '';
  byId('compaction').value = 'fixed';
  reflectMode();
  updateGuide();
  dataset.focus();
};
byId('full-history').onclick = () => {
  const count = byId('pointCount');
  if (!count.value || !Number.isInteger(Number(count.value)) || count.value < 1 || count.value > 50) count.value = '4';
  byId('probeMode').value = 'semantic';
  byId('spacing').value = 'full';
  updateGuide();
  count.focus();
};
byId('new-run').onclick = resetView;
form.addEventListener('input', updateGuide);
form.addEventListener('change', updateGuide);

dataset.addEventListener('change', () => {
  byId('historyMode').value = 'recorded';
  reflectOptions();
});
byId('historyMode').addEventListener('change', reflectOptions);
mode.addEventListener('change', reflectMode);
library = setupLibrary({ dataset, mode, request, onSelection: () => { reflectMode(); resetView(); }, onRefresh: updateGuide });
reflectMode();
updateGuide();
active = sessionStorage.getItem('dsh-evaluation-run');
if (active) follow(active);
else refreshHistory();
