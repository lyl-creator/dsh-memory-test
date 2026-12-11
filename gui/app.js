import { setupLibrary } from './library.js';
import { datasetLabel, historyLabel, showDashboard } from './results.js';

const byId = id => document.getElementById(id);
const form = byId('settings');
const dataset = byId('dataset');
const groups = byId('groups');
const mode = byId('mode');
const start = byId('start');
const status = byId('status');
const alert = byId('form-error');
const progress = byId('progress');
const statusLabels = { idle: '就绪', running: '运行中', completed: '已完成', failed: '运行失败' };
const history = byId('run-history');
let active;
let currentRun;
let library;

function reflectOptions() {
  const long = dataset.value === 'longmemeval';
  const timl = dataset.value === 'timlmembench';
  const choice = library?.item(dataset.value);
  byId('replay-command').hidden = !(mode.value === 'web' && choice?.exactReplay);
  byId('timl-hint').hidden = !timl;
  byId('extraction-field').hidden = long;
  byId('extraction').disabled = long;
  if (timl && !byId('plugin').value) byId('plugin').value = '../DSH-Project/plugin';
  const path = byId('dataPath');
  byId('limit-label').textContent = long ? '用例数' : '会话数';
  if (long && !path.value) path.value = 'data/longmemeval_oracle.json';
  if (dataset.value === 'cases' && path.value === 'data/longmemeval_oracle.json') path.value = '';
  byId('dataset-file').hidden = dataset.value !== 'cases' && !long;
  byId('dataset-link').hidden = !long;
  path.disabled = byId('dataset-file').hidden;
  byId('preload-fields').hidden = !long;
  const managed = choice && choice.id !== 'timlmembench';
  byId('replay-fields').hidden = long || Boolean(managed);
  byId('natural-compaction').hidden = !managed;
  byId('compaction').disabled = long || Boolean(managed);
  const entries = long ? [
    ['', '自动 · 有插件时运行全量历史 / BM25 / DSH'],
    ['full-context', '仅全量历史'],
    ['full-context,full', '全量历史 / DSH'],
    ['full-context,bm25,full', '全量历史 / BM25 / DSH'],
    ['full-context,native,bm25,full', '四组 · 加入无记忆原生组'],
  ] : [
    ...(!timl ? [['', dataset.value === 'long-replay'
      ? '自动 · 有插件时运行 A / B / C' : '自动 · 有插件时运行原生 / DSH']] : []),
    ['native,float,full', 'A 原生 / B 浮点余弦 / C DSH'],
    ['native', '仅原生 Harness'],
    ['native,full', '原生 / DSH'],
    ['native,full,no-gate,native-compaction', '四组 · 加入门控与压缩消融'],
  ];
  groups.replaceChildren(...entries.map(([value, label]) => new Option(label, value)));
}

function reflectMode() {
  const web = mode.value === 'web';
  const isolated = byId('isolated-fields');
  isolated.hidden = web;
  for (const element of isolated.querySelectorAll('input, select')) element.disabled = web;
  const advanced = byId('isolated-advanced');
  advanced.hidden = web;
  byId('web-fields').hidden = !web;
  byId('webUrl').required = web;
  byId('webUrl').disabled = !web;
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

async function refreshHistory() {
  try {
    const { items } = await request('/api/runs');
    history.replaceChildren(new Option('选择记录', ''), ...items.map(item => new Option(historyLabel(item), item.id)));
    history.value = items.some(item => item.id === active) ? active : '';
    byId('history').hidden = !items.length;
    byId('remove-run').disabled = !history.value || currentRun?.status === 'running';
  } catch {
    // Result polling continues when the history list cannot be read.
  }
}

function render(run) {
  currentRun = run;
  const running = run.status === 'running';
  status.className = 'status ' + run.status;
  status.textContent = statusLabels[run.status];
  start.disabled = running;
  history.disabled = running;
  byId('remove-run').disabled = running || !history.value;
  byId('progress-block').hidden = !running && !run.total;
  byId('run-detail').textContent = running ? (run.scoring ? '正在进行独立语义评判。' : '评测正在本机运行。')
    : run.summary ? datasetLabel(run.summary) + ' · ' + run.summary.groups.length + ' 组'
      : run.status === 'idle' ? '从左侧运行评测，或打开已有记录。' : '本次运行未生成结果。';
  const log = byId('log');
  if (run.status === 'idle') byId('log-panel').open = false;
  log.textContent = run.log || (running ? '正在启动 Harness。' : '此记录没有实时日志。');
  if (run.status === 'failed') byId('log-panel').open = true;
  const [done, total] = running && run.scoring ? run.scoring : [run.done, run.total];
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
  params.limit = Number(params.limit);
  params.repeat = Number(params.repeat);
  if (params.mode !== 'web') {
    params.topK = Number(params.topK);
    params.contextBytes = Number(params.contextBytes);
  }
  params.abstention = byId('abstention').checked;
  try {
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

history.addEventListener('change', async () => {
  byId('remove-run').disabled = !history.value;
  if (!history.value) {
    active = undefined;
    sessionStorage.removeItem('dsh-evaluation-run');
    render({ status: 'idle' });
    return;
  }
  showError('');
  active = history.value;
  sessionStorage.setItem('dsh-evaluation-run', active);
  await follow(active);
});

byId('remove-run').addEventListener('click', async () => {
  const id = history.value;
  if (!id || !window.confirm('删除这条本机评测记录及报告？Harness 会话仍可查看。')) return;
  byId('remove-run').disabled = true;
  try {
    await request('/api/runs/' + id, { method: 'DELETE' });
    if (active === id) {
      active = undefined;
      sessionStorage.removeItem('dsh-evaluation-run');
      render({ status: 'idle' });
    }
    await refreshHistory();
  } catch (error) {
    showError(error.message);
    byId('remove-run').disabled = false;
  }
});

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
    const webUrl = byId('webUrl').value.trim();
    if (!webUrl && currentRun?.summary?.mode !== 'mock') {
      throw new Error('请先在左侧选 Harness Web 模式并填写启动链接。');
    }
    const { id } = await request('/api/rescore', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: active, webUrl }),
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

dataset.addEventListener('change', reflectOptions);
mode.addEventListener('change', reflectMode);
library = setupLibrary({ dataset, mode, request, onSelection: reflectMode });
reflectMode();
active = sessionStorage.getItem('dsh-evaluation-run');
if (active) follow(active);
else refreshHistory();
