import { setupService } from './service.js';
import { setupLibrary } from './library.js';
import { updatePaper, paperParams } from './paper.js';
import { crossItems, makePlan, judgeId, fullHistoryDistances, thresholds } from './plans.mjs';
import { datasetLabel, historyLabel, showDashboard } from './results.js';

const byId = id => document.getElementById(id);
const form = byId('settings');
const dataset = byId('dataset');
const theme = byId('theme');
theme.value = document.documentElement.dataset.theme;
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
function syncTheme() {
  window.applyEvaluationTheme();
}
systemTheme.addEventListener('change', syncTheme);
syncTheme();
theme.onchange = async () => {
  const previous = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = theme.value;
  syncTheme();
  theme.disabled = true;
  try {
    await request('/api/theme', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: theme.value }),
    });
  } catch {
    theme.value = document.documentElement.dataset.theme = previous;
    syncTheme();
    showError('主题设置无法保存，请检查程序目录是否可写。');
  } finally { theme.disabled = false; }
};
const compaction = byId('compaction');
for (const tokens of thresholds) {
  byId('pressure-options').append(new Option('额外阈值 · ' + tokens / 1024 + 'K Token', String(tokens)));
}
const start = byId('start');
const status = byId('status');
const alert = byId('form-error');
const progress = byId('progress');
const statusLabels = { idle: '就绪', running: '运行中', cancelled: '已终止', completed: '已完成', failed: '运行失败' };
const history = byId('run-history');
let active;
let currentRun;
let library;
let lastDataset;
const service = setupService(request, () => {
  if (!currentRun || currentRun.status === 'idle') updateGuide();
});

function selectedPlan() {
  const mode = byId('probeMode').value;
  return ['semantic', 'scheduled'].includes(mode) && byId('cross-distance').checked ? 'cross-' + mode : mode;
}

function previewPlan() {
  const type = byId('probeMode');
  const list = byId('distances');
  const item = library?.item(dataset.value);
  const lengths = item?.lengths?.slice(0, Number(byId('limit').value));
  const enabled = !type.disabled && type.value !== 'original';
  const paper = type.value === 'paper';
  updatePaper(paper, lengths, request);
  const timed = enabled && !paper && type.value !== 'delayed';
  const cross = selectedPlan().startsWith('cross-');
  byId('cross-field').hidden = byId('cross-distance').disabled = !timed;
  byId('pointCount').min = cross ? 2 : 1;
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
  byId('history-estimate').textContent = '';
  byId('full-history').textContent = '改用全程多点 · 负责人和城市';
  const notes = {
    original: lengths ? '每段只问 1 道数据集原题，适合复现原题表现。'
      : '沿用数据集自带的考题和评分点，题数由所选用例决定。',
    paper: dataset.value === 'timlmembench' ? '优先保留标注题，再用复核题补充。'
      : dataset.value.startsWith('mrcr-') ? '按出现次序找回指定的历史回复。重复历史分开选题。'
      : '从原始对话中选取多道有证据的题，检查事实、人物关系和信息更新。',
    semantic: '首轮登记合成项目，之后同时回忆负责人和交付城市，检验能否正确配对。',
    scheduled: '首轮登记合成项目，之后按项目找回完整编号，检验精确记忆。',
    delayed: '取每段首道记忆原题，在提问前插入不同轮数的无关备忘。每档独立回放，避免先前答案提示。',
  };
  byId('plan-note').textContent = notes[type.value] + (timed ? (cross
    ? '每档考同一批 ' + crossItems + ' 个项目，便于比较距离影响。'
    : '同一会话内每档考一个不同项目。') : '');
  byId('probe-controls').hidden = !enabled || paper;
  list.hidden = list.disabled = !enabled || paper || !custom;
  byId('pointCount').disabled = !enabled || paper || custom;
  byId('pointInterval').disabled = !enabled || paper || custom || full;
  byId('pointInterval').parentElement.hidden = full;
  byId('pointCount').closest('.field-row').hidden = custom;
  const judge = byId('judgeModel');
  const code = enabled && type.value === 'scheduled';
  byId('judge-fields').hidden = judge.disabled = code;
  byId('grading-rule').textContent = code ? '只接受完整编号，忽略字母大小写，不调用裁判模型。'
    : timed ? '负责人和城市都要答对，且不能混入其他项目。'
    : '先按题目规则核对，需判断语义时再由模型对照参考答案判分。';
  const independent = !judge.disabled && judge.value.trim() !== '';
  byId('judge-note').textContent = independent ? '请选择与被测模型不同的裁判。调用失败时标为待复核。'
    : '留空时由被测模型另开会话判分，不重置测试对话。';
  const recorded = item?.exactReplay && (!item.switchReplay || byId('historyMode').value === 'recorded');
  byId('replay-command').hidden = !(recorded || independent || thresholds.includes(Number(compaction.value)));
  const controlled = ['builtin', 'lifecycle', 'long-replay'].includes(dataset.value) && !enabled;
  byId('interference-field').hidden = byId('extraTurns').disabled = !controlled;
  byId('experiment-options').querySelector('summary').textContent = controlled ? '实验批次与干扰轮次' : '实验批次';
  const preview = byId('probe-preview');
  type.setCustomValidity('');
  list.setCustomValidity('');
  judge.setCustomValidity('');
  try { if (independent) judgeId(judge.value.trim()); } catch (error) { judge.setCustomValidity(error.message); }
  preview.textContent = '';
  if (!enabled || paper) return;
  try {
    const count = Number(byId('pointCount').value);
    if (full) automatic.value = fullHistoryDistances(lengths, count, cross);
    const plan = makePlan(selectedPlan(), count, Number(byId('pointInterval').value),
      custom ? list.value || ' ' : automatic.value || undefined);
    const ds = plan.distances;
    const n = Number(byId('limit').value) * Number(byId('repeat').value);
    if (cross) {
      const sessions = n * ds.length * crossItems;
      const total = n * crossItems * ds.reduce((sum, d) => sum + d + 1, 0);
      preview.classList.toggle('cost-warning', total > 1000 || (item?.switchReplay && !recorded));
      preview.textContent = '距首轮 ' + ds.join('、') + ' 轮。每组 ' + sessions + ' 个独立会话，共 '
        + sessions + ' 题，累计 ' + total.toLocaleString() + ' 轮。背景取原始历史前缀，不足时补无关备忘。'
        + (item?.switchReplay && !recorded ? '实时回复会变化，每次回放均逐轮调用模型。' : '重复回放会增加用量。');
      return;
    }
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
      + (timed ? '每段共 ' + rounds + ' 轮。'
        + (full ? '覆盖全部历史，不考原题。' : '背景最多取原始历史前 ' + used + ' 轮，不考原题。')
        + (pad === undefined ? '不足时补充无关备忘。' : pad ? '每组补充 ' + pad * Number(byId('repeat').value) + ' 轮无关备忘。' : '')
        : '重复回放会增加用量。' + (maximum ? '跳过没有记忆题的会话。' : ''))
      + (item?.switchReplay && !recorded ? '实时对话会逐轮调用模型，回复可能偏离原始历史。' : '');
  } catch (error) {
    (custom ? list : type).setCustomValidity(error.message);
    preview.classList.add('cost-warning');
    preview.textContent = error.message;
  }
}

function reflectOptions() {
  library?.syncScale();
  const choice = library?.item(dataset.value);
  const type = byId('probeMode');
  if (lastDataset !== dataset.value) {
    const previous = library?.item(lastDataset);
    if (choice?.switchReplay && !previous?.switchReplay) type.value = 'paper';
    else if (previous?.switchReplay && !choice?.switchReplay && type.value === 'paper') type.value = 'original';
    lastDataset = dataset.value;
  }
  const historyMode = byId('historyMode');
  historyMode.disabled = !choice?.switchReplay;
  byId('history-fields').hidden = historyMode.disabled;
  const limit = byId('limit');
  limit.max = choice?.cases || 500;
  if (Number(limit.value) > Number(limit.max)) limit.value = limit.max;
  const singleCase = choice?.cases === 1 || ['long-replay', 'lifecycle', 'longds-netflix'].includes(dataset.value);
  byId('limit').readOnly = singleCase;
  if (singleCase) byId('limit').value = '1';
  byId('limit-label').textContent = choice?.cases ? '会话数 · 最多 ' + choice.cases : '会话数';
  byId('dataPath').disabled = byId('dataset-file').hidden = dataset.value !== 'cases';
  previewPlan();
  const managed = choice && choice.id !== 'timlmembench';
  const fixed = compaction.querySelector('[value=fixed]');
  fixed.hidden = fixed.disabled = Boolean(managed);
  if (managed && compaction.value === 'fixed') compaction.value = 'natural';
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
  const cancelled = run.status === 'cancelled';
  const cancel = byId('cancel-run');
  cancel.hidden = !running || Boolean(run.archiving);
  cancel.disabled = Boolean(run.cancelling);
  status.textContent = run.cancelling ? '终止中' : run.archiving ? '归档中' : statusLabels[run.status];
  start.disabled = running;
  history.disabled = running;
  byId('remove-run').disabled = running || !history.value;
  byId('progress-block').hidden = !running && !run.total && !(cancelled && (run.turn || run.scoring));
  const archive = run.archive?.failed ? ' · 归档未完成，请在 Harness 查看' : run.archive ? ' · 已归档 ' + run.archive.archived + '/' + run.archive.total + ' 个会话'
    + (run.archive.archived < run.archive.total ? '，未归档的会话请在 Harness 查看' : '') : '';
  byId('run-detail').textContent = cancelled ? '已停止后续回放和评分，保留运行日志与 Harness 会话。'
    : run.cancelling ? '正在停止当前评测，Harness 服务保持运行。'
    : run.archiving ? '报告已保存，正在归档本次会话。' : running ? (run.scoring ? '正在进行独立语义评判' : '正在回放会话')
    : run.summary ? run.summary.groups.length + ' 组 · ' + (run.summary.mode === 'mock' ? '本地模拟' : '评测报告') + archive
      : '本次运行未生成结果。';
  const log = byId('log');
  if (run.status === 'idle') byId('log-panel').open = false;
  log.textContent = run.log || (running ? '正在启动 Harness。' : '此记录没有实时日志。');
  if (run.status === 'failed') byId('log-panel').open = true;
  const turn = (running || cancelled) && !run.scoring && run.turn;
  const [done, total] = (running || cancelled) && run.scoring ? run.scoring : turn ? [turn.done, turn.total] : [run.done, run.total];
  document.querySelector('label[for=progress]').textContent = (running || cancelled) && run.scoring ? '语义评判'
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
  byId('guide-title').textContent = cancelled ? '测试已终止，未生成完整报告。' : idle ? '运行前检查' : running ? '已完成 ' + run.done + ' 段会话，运行日志会自动更新。' : '未生成报告，请查看运行日志。';
  if (idle) updateGuide();
  else byId('run-title').textContent = run.summary ? datasetLabel(run.summary) : running ? '评测任务' : cancelled ? '测试已终止' : '评测中断';
}

byId('cancel-run').onclick = async () => {
  const id = active;
  if (!id || currentRun?.status !== 'running' || currentRun.cancelling) return;
  if (!window.confirm('终止当前测试？将停止后续回放和评分，保留日志与会话。已经发出的请求可能产生用量。')) return;
  byId('cancel-run').disabled = true;
  try {
    await request('/api/runs/' + id + '/cancel', { method: 'POST' });
  } catch (error) {
    if (active === id && currentRun?.status === 'running') {
      showError(error.message);
      byId('cancel-run').disabled = false;
    }
  }
};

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
  params.archiveSessions = byId('archive-sessions').checked;
  params.probeMode = selectedPlan();
  if (thresholds.includes(Number(params.compaction))) {
    params.compactionThreshold = Number(params.compaction);
    params.compaction = 'natural';
  }
  params.limit = Number(params.limit);
  params.repeat = Number(params.repeat);
  if (params.probeMode === 'paper') Object.assign(params, paperParams());
  else if (params.pointCount) {
    params.pointCount = Number(params.pointCount);
    if (params.pointInterval) params.pointInterval = Number(params.pointInterval);
  }
  if (params.judgeModel) params.judgeModel = params.judgeModel.trim();
  try {
    if (!service.connected() && !params.webUrl?.trim()) {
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
      body: JSON.stringify({ id: active, webUrl, archiveSessions: byId('archive-sessions').checked, judgeModel: (!byId('judgeModel').disabled && byId('judgeModel').value.trim()) || currentRun.summary.judgeModel }),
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
  const limit = Number(compaction.value);
  const controlled = !compaction.disabled && thresholds.includes(limit);
  byId('replay-fields').classList.toggle('controlled', controlled);
  byId('compaction-hint').textContent = controlled
    ? '每轮提交前，若当前上下文估算达到 ' + limit.toLocaleString('zh-CN') + ' Token，就请求 Harness 压缩一次。原生策略仍可提前触发，模型窗口不变。'
    : compaction.value === 'fixed' ? '按试题标注位置请求压缩，不按 Token 数触发。'
      : '由 Harness 决定何时压缩。选择额外阈值可提前触发压缩，模型窗口大小不变。';
  const valid = service.connected() || validWebUrl();
  byId('webUrl').setCustomValidity(byId('webUrl').value && !valid ? '请使用含 token 的本机 Harness 启动链接。' : '');
  const item = library?.item(dataset.value);
  const liveHistory = item?.switchReplay && byId('historyMode').value === 'live';
  if (item?.lengths && selectedPlan() === 'original') {
    const selectedLengths = item.lengths.slice(0, Number(byId('limit').value));
    const repeats = Number(byId('repeat').value);
    const rounds = selectedLengths.reduce((a, b) => a + b, 0) * repeats;
    const probes = selectedLengths.length * repeats;
    const estimate = byId('history-estimate');
    estimate.textContent = '每组共 ' + rounds.toLocaleString() + ' 轮历史、' + probes + ' 道原题。'
      + (liveHistory ? '逐轮生成会增加用量，回答可能偏离原始历史。' : '按原文回放历史，另计压缩和评分用量。');
    estimate.classList.toggle('cost-warning', liveHistory);
  }
  if (currentRun && currentRun.status !== 'idle') return;
  const custom = !byId('dataset-file').hidden;
  const selected = input => input.selectedOptions[0]?.textContent ?? '';
  byId('run-title').textContent = item?.label ?? selected(dataset).split(' · ')[0];
  byId('run-detail').textContent = ['本机 Harness', byId('limit').value + ' 段源对话', selected(byId('probeMode')) + (selectedPlan().startsWith('cross-') ? ' · 同题对照' : ''),
    '重复 ' + byId('repeat').value + ' 次', selected(byId('webGroup')).slice(0, 1) + ' 组',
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
  const host = service.selected();
  const hostLabel = host ? [host.source, host.version].filter(Boolean).join(' ') : '';
  const waiting = { starting: '正在启动 Harness…', stopping: '正在停止 Harness…', checking: '正在检查插件兼容性…' }[service.state()];
  row(valid, '本机 Harness', waiting || (service.connected() ? hostLabel + ' 已连接，请核对模型。'
    : valid ? '手动链接将在评测时验证。' : host ? '将启动 ' + hostLabel : '请核对本机安装或手动连接。'),
    waiting ? '查看详情' : service.connected() ? '打开 DSH' : valid ? '查看链接' : host ? '启动 DSH' : '环境检查',
    waiting ? 'harness-details' : service.connected() ? 'service-open' : valid ? 'webUrl' : host ? 'service-start' : 'open-setup');
  row(true, '对照组', selected(byId('webGroup')) + '，请核对 Harness 中的实际状态。', '切换组别', 'webGroup');
  byId('check-count').textContent = ready + ' / 3 项已配置';
  status.textContent = ready === 3 ? '就绪' : '待配置';
  const diagnostic = dataset.value === 'lifecycle' && byId('probeMode').value === 'original';
  byId('trial').hidden = diagnostic;
  const notice = byId('run-notice');
  const extra = byId('extraTurns');
  const levels = !extra.disabled && extra.value ? extra.value.split(',').length + 1 : 1;
  notice.hidden = !diagnostic && levels === 1 && !item?.switchReplay;
  const sessionNote = selectedPlan().startsWith('cross-') ? '每道题在每个距离分别回放，'
    : byId('probeMode').value === 'delayed' ? '各等待档位单独回放，'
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
byId('diagnose').onclick = () => {
  dataset.value = 'lifecycle';
  byId('probeMode').value = 'original';
  byId('extraTurns').value = '';
  byId('compaction').value = 'fixed';
  reflectOptions();
  updateGuide();
  dataset.focus();
};
byId('full-history').onclick = () => {
  const count = byId('pointCount');
  if (!count.value || !Number.isInteger(Number(count.value)) || count.value < 1 || count.value > 50) count.value = '4';
  byId('probeMode').value = 'semantic';
  byId('cross-distance').checked = false;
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
library = setupLibrary({ dataset, request, onSelection: () => { reflectOptions(); resetView(); }, onRefresh: updateGuide });
reflectOptions();
updateGuide();
active = sessionStorage.getItem('dsh-evaluation-run');
if (active) follow(active);
else refreshHistory();
