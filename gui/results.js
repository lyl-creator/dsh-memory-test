const byId = id => document.getElementById(id);
const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const decimals = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const missing = '未采集';
const numeric = value => Number.isFinite(value) ? numbers.format(value) : missing;
const percent = value => Number.isFinite(value) ? numbers.format(value * 100) + '%' : missing;
const points = value => Number.isFinite(value) ? (value > 0 ? '+' : '') + numbers.format(value * 100) + ' pp' : missing;
const millis = value => Number.isFinite(value) ? decimals.format(value) + ' ms' : missing;
const bytes = value => Number.isFinite(value) ? (value < 1024 ? numeric(value) + ' B' : numeric(value / 1024) + ' KiB') : missing;

const labels = {
  native: 'A · 原生 Harness', float: 'B · 浮点余弦', full: 'C · DSH 插件',
  'full-context': '全量历史', bm25: 'BM25', 'no-gate': '关闭门控', 'native-compaction': '插件 + 原生压缩',
};
const modeLabels = { mock: '模拟模式', web: 'Harness Web', live: 'API 实测', codebuddy: 'CodeBuddy 实测' };
const modeLabel = summary => modeLabels[summary.mode] ?? summary.mode;
const label = (summary, id) => summary.mode === 'web' && id === 'full' ? 'C · 插件已开启' : (labels[id] ?? id);
const tone = id => id === 'native' || id === 'full-context' ? 'a' : id === 'float' || id === 'bm25' ? 'b' : id === 'full' ? 'c' : 'other';
const shortPair = (summary, pair) => label(summary, pair.baseline) + ' → ' + label(summary, pair.candidate);
const scopeLabel = summary => summary.protocol === 'longmemeval-single-turn' ? '单问答轮' : '整段会话';

export function datasetLabel(summary) {
  if (summary.datasetName === 'timlmembench-zh-replay') return 'TimlMemBench 中文';
  if (summary.datasetName) return summary.datasetName;
  if (summary.protocol === 'longmemeval-single-turn') return 'LongMemEval';
  const name = summary.dataset?.split(/[\\/]/u).at(-1);
  if (name === 'long-replay.jsonl') return '内置长对话';
  if (name === 'cases.jsonl') return '内置中文用例';
  return name || '多轮评测';
}

export function historyLabel(run) {
  const time = new Date(run.startedAt);
  const date = Number.isNaN(time.getTime()) ? '' : new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(time);
  const groups = run.variants?.map(item => label(run, item.id).split(' · ')[0]).join(' / ');
  return [date, run.status === 'failed' ? '运行失败' : datasetLabel(run), groups, modeLabel(run)].filter(Boolean).join(' · ');
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function groupName(summary, id) {
  return element('span', label(summary, id), 'group-badge tone-' + tone(id));
}

function stat(title, value, detail, className) {
  const box = element('div');
  box.append(element('span', title), element('strong', value, value === missing ? 'unavailable' : className), element('small', detail));
  return box;
}

function tableCard(title, headers, rows, description) {
  const card = element('section', undefined, 'result-card');
  const heading = element('h3', title);
  const header = element('div', undefined, 'card-header');
  header.append(heading);
  card.append(header);
  const grid = element('div', undefined, 'table-scroll');
  grid.setAttribute('aria-label', title);
  grid.tabIndex = 0;
  const table = element('table');
  table.setAttribute('aria-label', title);
  const head = table.createTHead().insertRow();
  for (const item of headers) {
    const cell = element('th', item);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const [index, value] of row.entries()) {
      const cell = element(index ? 'td' : 'th');
      if (!index) cell.scope = 'row';
      cell.append(value instanceof Node ? value : String(value));
      if (value === missing) cell.classList.add('unavailable');
      tr.append(cell);
    }
  }
  if (!rows.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = headers.length;
    cell.textContent = missing;
    cell.className = 'unavailable';
  }
  grid.append(table);
  card.append(grid);
  if (description) card.append(element('p', description, 'caption'));
  return card;
}

const chartMetrics = [
  { id: 'accuracy', name: '答对率', measure: g => g.accuracy, max: 1, format: percent, note: '按组汇总全部评分题。' },
  { id: 'compressed', name: '压缩后答对率', measure: g => g.compressedAccuracy, max: 1, format: percent, note: '仅计首次回答调用前已发生压缩的题。' },
  { id: 'stale', name: '过期值误用率', measure: g => g.staleRate, max: 1, format: percent, note: '仅统计标有旧值的当前状态题，越低越好。' },
  { id: 'token', name: '平均 Token', measure: g => g.averageTokens, format: numeric, note: '仅纳入用量完整的会话或问答轮，越低越好。' },
  { id: 'cache', name: '输入缓存命中率', measure: g => g.cacheHitRate, max: 1, format: percent, note: '缓存读取 Token ÷ 已报告缓存用量的输入 Token。' },
  { id: 'ttft', name: '首 Token p95', measure: g => g.ttft?.p95, format: millis, note: '95% 的有效问答轮在该时间内收到首段文本，越低越好。' },
  { id: 'turn', name: '整轮延迟 p95', measure: g => g.turn?.p95, format: millis, note: '从提交到 Harness 结束评分轮，越低越好。' },
  { id: 'recall', name: '证据 Recall@K', measure: g => g.candidateRecall, max: 1, format: percent, note: '检索候选中覆盖的标注证据比例。' },
];

function renderChart(summary, metric) {
  const values = summary.groups.map(metric.measure);
  const sampled = values.filter(Number.isFinite);
  const max = metric.max ?? (Math.max(...sampled, 0) || 1);
  const rows = summary.groups.map((group, index) => {
    const row = element('div', undefined, 'chart-row tone-' + tone(group.id));
    const title = element('div', undefined, 'chart-label');
    const value = values[index];
    title.append(groupName(summary, group.id), element('strong', metric.format(value),
      Number.isFinite(value) ? undefined : 'unavailable'));
    row.append(title);
    if (Number.isFinite(value)) {
      const bar = element('meter');
      bar.min = 0;
      bar.max = max;
      bar.value = value;
      bar.setAttribute('aria-label', label(summary, group.id) + ' ' + metric.name);
      bar.setAttribute('aria-valuetext', metric.format(value));
      row.append(bar);
    }
    return row;
  });
  if (sampled.length) {
    const scale = element('div', undefined, 'chart-axis');
    scale.append(element('span', metric.format(0)), element('span', metric.format(max)));
    rows.push(scale);
  }
  byId('group-chart').replaceChildren(...rows);
  byId('chart-caption').textContent = metric.id === 'accuracy' && summary.protocol === 'longmemeval-single-turn'
    ? '按组汇总有效评分题。' : metric.note;
}

function renderPair(summary, pair) {
  const valid = summary.groups.reduce((total, group) => total + group.valid, 0);
  const total = summary.groups.reduce((count, group) => count + group.runs, 0);
  const selected = summary.groups.find(group => group.id === pair?.candidate) ?? summary.groups.at(-1);
  const difference = pair?.accuracyDelta;
  const savings = pair?.tokenSavings;
  const valueClass = value => value > 0 ? 'good' : value < 0 ? 'caution' : undefined;
  const saving = Number.isFinite(savings) && savings < 0 ? percent(-savings) : percent(savings);
  byId('key-numbers').replaceChildren(
    stat('有效评分题', numeric(valid) + ' / ' + numeric(total), summary.groups.length + ' 组评测'),
    pair ? stat('答对率变化', points(difference), shortPair(summary, pair), valueClass(difference))
      : stat('答对率', percent(selected?.accuracy), selected ? label(summary, selected.id) : ''),
    pair ? stat(savings < 0 ? 'Token 增加' : 'Token 节省', saving,
      numeric(pair.tokenPairs) + ' 个用量完整配对', valueClass(savings))
      : stat('平均 Token', numeric(selected?.averageTokens), scopeLabel(summary)),
    stat('整轮延迟 p95', millis(selected?.turn?.p95), selected ? label(summary, selected.id) : ''),
  );
  if (!pair) {
    byId('pair-overview').replaceChildren(element('p', summary.mode === 'web'
      ? '完成另一组后，可合并同一模型和数据集的 Web 评测。' : '本次运行暂无配对组别。', 'caption'));
    return;
  }

  const entries = [
    ['有效题对', numeric(pair.pairs)],
    ['错变对 / 对变错', numeric(pair.fixed) + ' / ' + numeric(pair.regressed)],
    ['双方压缩后题对', numeric(pair.compressedPairs)],
    ['配对总 Token', numeric(pair.baselineTokens) + ' → ' + numeric(pair.candidateTokens)],
  ];
  if (summary.protocol === 'longmemeval-single-turn') entries.splice(2, 1);
  const list = element('dl', undefined, 'pair-facts');
  for (const [name, value] of entries) {
    const row = element('div');
    row.append(element('dt', name), element('dd', value));
    list.append(row);
  }
  byId('pair-overview').replaceChildren(list);
}

function updateSelect(select, options, preferred) {
  const current = select.value;
  select.replaceChildren(...options.map(({ value, text }) => new Option(text, value)));
  if (options.some(option => option.value === current)) select.value = current;
  else if (preferred !== undefined) select.value = preferred;
}

const percentilePair = value => Number.isFinite(value?.p50) || Number.isFinite(value?.p95)
  ? millis(value?.p50) + ' / ' + millis(value?.p95) : missing;

function renderQuality(summary) {
  const replay = summary.protocol !== 'longmemeval-single-turn';
  const categories = summary.groups.flatMap(group => (group.categories ?? []).map(item => [
    groupName(summary, group.id), item.category, numeric(item.n), percent(item.accuracy),
    ...(replay ? [numeric(item.compressedN), percent(item.compressedAccuracy)] : []),
  ]));
  const quality = tableCard('质量按组统计', [
    '组别', '全部答对率', ...(replay ? ['压缩后答对率', '压缩后题数'] : []),
    '过期值误用率', '当前状态题数',
    ...(summary.scoringVersion ? ['正确拒答 / 拒答题', '应答题误拒', '待复核'] : []), ...(summary.mode === 'web' ? ['自动跳过澄清'] : []),
  ], summary.groups.map(group => [
    groupName(summary, group.id), percent(group.accuracy),
    ...(replay ? [percent(group.compressedAccuracy), numeric(group.compressedQuestions)] : []),
    percent(group.staleRate), numeric(group.staleQuestions),
    ...(summary.scoringVersion ? [numeric(group.correctRefusals) + ' / ' + numeric(group.abstentionQuestions),
      numeric(group.unexpectedRefusals), numeric(group.reviewQuestions)] : []),
    ...(summary.mode === 'web' ? [numeric(group.skippedQuestions)] : []),
  ]), '过期值误用率仅统计有旧值标注的有效回答。');
  const byCategory = tableCard('分题型准确率', [
    '组别', '题型', '题数', '答对率', ...(replay ? ['压缩后题数', '压缩后答对率'] : []),
  ], categories);
  const sections = [quality, byCategory];
  if (summary.pairs.length) {
    sections.push(tableCard('错变对与对变错', [
      '对照', '有效题对', '答对率变化', '错变对', '对变错',
      ...(replay ? ['压缩后题对', '压缩后错变对', '压缩后对变错'] : []),
    ], summary.pairs.map(pair => [
      shortPair(summary, pair), numeric(pair.pairs), points(pair.accuracyDelta),
      numeric(pair.fixed), numeric(pair.regressed),
      ...(replay ? [numeric(pair.compressedPairs), numeric(pair.compressedFixed), numeric(pair.compressedRegressed)] : []),
    ])));
  }
  byId('result-quality').replaceChildren(...sections);
}

function renderPerformance(summary) {
  const sections = [
    tableCard('评分轮延迟', ['组别', '首 Token p50', '首 Token p95', '整轮 p50', '整轮 p95'],
      summary.groups.map(g => [groupName(summary, g.id), millis(g.ttft?.p50), millis(g.ttft?.p95), millis(g.turn?.p50), millis(g.turn?.p95)])),
    tableCard('Token 用量', [
      '组别', '平均输入', '平均输出', '平均总用量', '用量完整', '输入缓存命中率', '命中 / 输入 Token', '缓存已报告调用',
    ], summary.groups.map(g => [
      groupName(summary, g.id), numeric(g.averageInputTokens), numeric(g.averageOutputTokens), numeric(g.averageTokens),
      numeric(g.completeUsage) + ' / ' + numeric(g.conversationsCompleted ?? g.valid), percent(g.cacheHitRate),
      g.cache?.input ? numeric(g.cache.read) + ' / ' + numeric(g.cache.input) : missing,
      g.cache?.totalCalls ? numeric(g.cache.calls) + ' / ' + numeric(g.cache.totalCalls) : missing,
    ]), '按' + scopeLabel(summary) + '统计。缓存命中率按已报告缓存用量的调用计算，输入包含未缓存、缓存读取和缓存写入。'
      + (summary.mode === 'web' ? 'Web 用量以会话日志中可核对的调用为准。' : '')),
  ];
  const rounds = summary.groups.flatMap(group => (group.replay?.byCompaction ?? []).map(row => [
    groupName(summary, group.id), row.compacted ? '有压缩' : '无压缩', numeric(row.turns),
    percentilePair(row.ttft), percentilePair(row.turn), numeric(row.averageInputTokens), numeric(row.auxiliaryCalls),
  ]));
  if (rounds.length) {
    sections.push(tableCard('逐轮延迟与压缩', [
      '组别', '本轮状态', '轮数', '首 Token p50 / p95', '整轮 p50 / p95', '平均输入 Token', '辅助模型调用',
    ], rounds));
  }
  if (summary.pairs.length) {
    sections.push(tableCard('配对 Token 变化', ['对照', '完整配对数', '基准总 Token', '实验总 Token', '节省率'],
      summary.pairs.map(pair => [shortPair(summary, pair), numeric(pair.tokenPairs),
        numeric(pair.baselineTokens), numeric(pair.candidateTokens), percent(pair.tokenSavings)]),
    '负值表示实验组的用量增加。'));
  }
  if (summary.groups.some(group => Number.isFinite(group.averagePreloadMs))) {
    sections.push(tableCard('离线预置', ['组别', '平均预置耗时', '平均事实条数'], summary.groups.map(group => [
      groupName(summary, group.id), millis(group.averagePreloadMs), numeric(group.averagePreparedFacts),
    ])));
  }
  byId('result-performance').replaceChildren(...sections);
}

function renderRetrieval(summary) {
  const sections = [
    tableCard('证据与检索门控', [
      '组别', 'Recall@K', '注入证据覆盖率', '平均注入体积', '必要检索漏判', '无效检索', '门控观测题数', '检索错误',
    ], summary.groups.map(group => [
      groupName(summary, group.id), percent(group.candidateRecall), percent(group.injectionRecall),
      bytes(group.injectedBytes), percent(group.gateFalseNegative), percent(group.gateFalsePositive),
      numeric(group.gateObserved),
      summary.mode === 'web' && !group.gateObserved && !group.gateErrors ? missing : numeric(group.gateErrors),
    ]), summary.mode === 'web' ? 'Web 会话日志需要插件观测才能核对召回候选和检索耗时。' : '候选证据覆盖与实际注入覆盖分别统计。'),
  ];
  if (summary.groups.some(group => group.replay)) {
    sections.push(tableCard('插件阶段耗时', [
      '组别', '检索 p50 / p95', '规则抽取', '模型抽取', '写入与索引维护', '压缩',
    ], summary.groups.map(group => [
      groupName(summary, group.id), percentilePair(group.replay?.lookup), percentilePair(group.replay?.ruleExtraction),
      percentilePair(group.replay?.modelExtraction), percentilePair(group.replay?.write), percentilePair(group.replay?.compaction),
    ]), '各列为 p50 / p95。写入包括更新、编码和淘汰。'));
  }
  const sizes = summary.matchedIndex?.sizes ?? [];
  const searches = summary.matchedIndex?.searches ?? [];
  sections.push(tableCard('等规模索引体积', [
    '记忆条数', '配对轮数', 'B 浮点编码', 'C DSH 编码', 'B SQLite 页', 'C SQLite 页',
  ], sizes.map(row => [
    numeric(row.facts), numeric(row.pairs), bytes(row.floatCodeBytes), bytes(row.dshCodeBytes),
    bytes(row.floatDatabaseBytes), bytes(row.dshDatabaseBytes),
  ]), '比较 B、C 在相同条数下的编码载荷及 SQLite 页占用。'));
  sections.push(tableCard('等规模检索耗时', ['扫描条数', '配对轮数', 'B 检索 p50 / p95', 'C 检索 p50 / p95'],
    searches.map(row => [numeric(row.facts), numeric(row.pairs), percentilePair(row.float), percentilePair(row.dsh)])));
  byId('result-retrieval').replaceChildren(...sections);
}

function overviewDetails(summary, output) {
  const groups = tableCard('各组结果', ['组别', '有效评分题', '答对率', '平均 Token', 'Recall@K', '整轮 p95'],
    summary.groups.map(group => [
      groupName(summary, group.id), numeric(group.valid) + ' / ' + numeric(group.runs), percent(group.accuracy),
      numeric(group.averageTokens), percent(group.candidateRecall), millis(group.turn?.p95),
    ]),
  );
  const details = element('details', undefined, 'result-card run-paths');
  details.append(element('summary', '结果文件与 Harness 会话'));
  if (output) details.append(element('p', '报告目录 ' + output));
  for (const source of summary.webSources ?? []) details.append(element('p', label(summary, source.variant) + ' · ' + source.output));
  for (const session of summary.webSources ? [] : (summary.webSessions ?? [])) {
    const item = element('p', '会话 ' + session.session);
    item.append(element('br'), '工作目录 ' + session.workspace);
    details.append(item);
  }
  return [groups, details];
}

export function showDashboard(run) {
  const summary = run.summary;
  byId('dashboard').hidden = !summary;
  byId('results-empty').hidden = Boolean(summary);
  byId('downloads').hidden = !summary;
  byId('compare-web').hidden = summary?.mode !== 'web' || Boolean(summary.webSources);
  byId('rescore').hidden = !summary || Boolean(summary.webSources) || !summary.groups.some(group => group.valid > 0);
  if (summary && judgementRun?.id !== run.id) {
    judgementRun = run;
    judgementPage = 0;
    byId('judgement-filter').value = '';
    if (!byId('result-judgements').hidden) loadJudgements();
  }
  if (!summary) {
    judgementRun = undefined;
    byId('results-detail').textContent = run.status === 'failed' ? '请查看运行日志。' : '结果在回放完成后显示。';
    return;
  }
  const description = [datasetLabel(summary), modeLabel(summary), ...(summary.models?.length ? summary.models : [])];
  if (summary.mode === 'mock') description.push('Token 为估算值');
  if (summary.mode === 'web') description.push('Token 以 Web 日志为准');
  if (summary.historicalAssistant === 'recorded') description.push('原始助手回复按角色回放');
  const pending = summary.groups.reduce((count, group) => count + (group.reviewQuestions ?? 0), 0);
  if (pending) description.push(numeric(pending) + ' 题待复核');
  if (summary.groups.every(group => group.valid === 0)) description.push('无有效回答');
  byId('results-detail').textContent = description.join(' · ');

  const metricSelect = byId('chart-metric');
  updateSelect(metricSelect, chartMetrics.map(metric => ({ value: metric.id, text: metric.name })));
  const redraw = () => renderChart(summary, chartMetrics.find(metric => metric.id === metricSelect.value) ?? chartMetrics[0]);
  metricSelect.onchange = redraw;
  redraw();

  const pairSelect = byId('chart-pair');
  const preferred = summary.pairs.findIndex(pair => pair.candidate === 'full' && ['native', 'full-context'].includes(pair.baseline));
  updateSelect(pairSelect, summary.pairs.map((pair, index) => ({ value: String(index), text: shortPair(summary, pair) })),
    String(Math.max(0, preferred)));
  pairSelect.hidden = !summary.pairs.length;
  const redrawPair = () => renderPair(summary, summary.pairs[Number(pairSelect.value)]);
  pairSelect.onchange = redrawPair;
  redrawPair();

  byId('overview-details').replaceChildren(...overviewDetails(summary, run.output));
  renderQuality(summary);
  renderPerformance(summary);
  renderRetrieval(summary);

  const files = [['report.md', 'Markdown 报告'], ['summary.json', '汇总数据']];
  if (!summary.webSources) files.push(['cases.jsonl', '逐题明细'], ['calls.jsonl', 'Token 明细'], ['turns.jsonl', '逐轮明细']);
  for (const file of run.hypotheses ?? []) files.push(['hypotheses/' + file, file.replace('.jsonl', '') + ' 评分输入']);
  byId('downloads').replaceChildren(...files.map(([filename, text]) => {
    const link = element('a', text);
    link.href = '/api/runs/' + run.id + '/' + filename;
    link.download = filename.split('/').at(-1);
    return link;
  }));
}

const verdictNames = {
  correct: '正确', incorrect: '错误', stale: '过期值误用',
  refused: '拒答', review: '待复核', unavailable: '无有效回答',
};
const methodNames = { exact: '参考答案匹配', verbatim: '原文复现', value: '关键值比对', rules: '拒答规则', semantic: '语义评判' };
let judgementRun;
let judgementPage = 0;
let requestSequence = 0;

function judgementCard(summary, row) {
  const card = element('section', undefined, 'result-card judgement-card');
  const header = element('div', undefined, 'card-header');
  const info = element('div');
  const location = [row.category, row.turn ? '第 ' + row.turn + ' 轮' : '', row.repetition > 1 ? '重复 ' + row.repetition : '',
    row.sourceId ?? row.caseId].filter(Boolean).join(' · ');
  info.append(groupName(summary, row.variant), element('p', location, 'caption'));
  const status = row.decision === 'refused' ? (row.correct ? '正确拒答' : '误拒答') : verdictNames[row.decision];
  header.append(info, element('span', status, 'judgement-status ' + (row.correct ? 'judgement-correct' : 'judgement-' + row.decision)));
  card.append(header);
  const content = element('dl', undefined, 'judgement-text');
  const reason = row.judgement?.reason ?? row.error ?? '旧版报告仅记录了整条匹配的结果。';
  const method = methodNames[row.judgement?.method];
  const lines = [['问题', row.question], ['模型回答', row.answer], ['可接受答案', row.expected],
    ...(row.staleValues?.length ? [['标注旧值', row.staleValues]] : []),
    ['判定依据', (method ? method + ' · ' : '') + reason],
    ...(row.judgement?.matched ? [['匹配项', row.judgement.matched]] : []),
    ...(row.judgement?.judgeModel ? [['评判模型', row.judgement.judgeModel]] : []),
  ];
  for (const [title, value] of lines) {
    const line = element('div');
    const field = element('dd');
    const items = Array.isArray(value) ? value : [value];
    field.append(...items.map(item => element('p', item || '未记录')));
    line.append(element('dt', title), field);
    content.append(line);
  }
  card.append(content);
  return card;
}

async function loadJudgements() {
  if (!judgementRun) return;
  const run = judgementRun;
  const current = ++requestSequence;
  const list = byId('judgement-list');
  list.replaceChildren(element('p', '正在读取逐题结果…', 'caption'));
  const pagination = byId('judgement-pagination');
  pagination.hidden = true;
  const params = new URLSearchParams({ page: judgementPage, decision: byId('judgement-filter').value });
  try {
    const response = await fetch('/api/runs/' + run.id + '/judgements?' + params);
    if (!response.ok) throw new Error('无法读取逐题结果。');
    const { items, page, total, size } = await response.json();
    if (current !== requestSequence) return;
    list.replaceChildren(...(items.length ? items.map(item => judgementCard(run.summary, item))
      : [element('p', '没有符合条件的评分题。', 'empty')]));
    if (total > 0) {
      pagination.hidden = false;
      byId('judgement-page').textContent = '第 ' + (page + 1) + ' / ' + Math.ceil(total / size) + ' 页 · ' + total + ' 题';
      byId('judgement-previous').disabled = page === 0;
      byId('judgement-next').disabled = (page + 1) * size >= total;
    }
  } catch (error) {
    if (current === requestSequence) list.replaceChildren(element('p', error.message, 'empty'));
  }
}
byId('judgement-filter').addEventListener('change', () => { judgementPage = 0; loadJudgements(); });
byId('judgement-previous').addEventListener('click', () => { judgementPage--; loadJudgements(); });
byId('judgement-next').addEventListener('click', () => { judgementPage++; loadJudgements(); });

const tabs = [...document.querySelectorAll('.result-tabs [role=tab]')];
function selectTab(tab) {
  for (const item of tabs) {
    const selected = item === tab;
    item.setAttribute('aria-selected', String(selected));
    item.tabIndex = selected ? 0 : -1;
    byId(item.getAttribute('aria-controls')).hidden = !selected;
  }
  if (tab.id === 'tab-judgements') loadJudgements();
}
for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', event => {
    const targets = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0, End: tabs.length - 1 };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    const target = tabs[targets[event.key]];
    selectTab(target);
    target.focus();
  });
}
