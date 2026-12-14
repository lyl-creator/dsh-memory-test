import { datasetLabel, label, modeLabel, replayLabel, coverage, peakInput, compactionLabel } from './report.mjs';
export { datasetLabel };
const byId = id => document.getElementById(id);
const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const decimals = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const missing = '未采集';
const numeric = value => Number.isFinite(value) ? numbers.format(value) : missing;
const decimalsOrMissing = value => Number.isFinite(value) ? decimals.format(value) : missing;
const percent = value => Number.isFinite(value) ? numbers.format(value * 100) + '%' : missing;
const points = value => Number.isFinite(value) ? (value > 0 ? '+' : '') + numbers.format(value * 100) + ' pp' : missing;
const millis = value => Number.isFinite(value) ? decimals.format(value) + ' ms' : missing;
const bytes = value => Number.isFinite(value) ? (value < 1024 ? numeric(value) + ' B' : numeric(value / 1024) + ' KiB') : missing;

const tone = id => id === 'native' || id === 'full-context' ? 'a' : id === 'float' || id === 'bm25' ? 'b' : id === 'full' ? 'c' : 'other';
const shortPair = (summary, pair) => label(summary, pair.baseline) + ' → ' + label(summary, pair.candidate);
const scopeLabel = summary => summary.protocol === 'longmemeval-single-turn' ? '单问答轮' : '整段会话';

export function historyLabel(run) {
  const time = new Date(run.startedAt);
  const date = Number.isNaN(time.getTime()) ? '' : new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(time);
  if (run.status === 'cancelled') return date + ' · 已终止 · 已完成 ' + (run.done ?? 0) + ' 段会话';
  const groups = run.variants?.map(item => label(run, item.id).split(' · ')[0]).join(' / ');
  const history = { recorded: '原角色回放', live: '实时对话' }[run.historicalAssistant];
  const plan = run.probePlan;
  const test = run.paper ? '原文 ' + run.paper.total + ' 题 · ' + run.paper.id.slice(0, 8)
    : plan && ({ semantic: '交付安排', scheduled: '编号召回', 'cross-semantic': '同题对照 · 交付安排', 'cross-scheduled': '同题对照 · 编号', delayed: '原题延时' }[plan.mode]
    + ' ' + plan.distances.length + ' 点 / ' + plan.distances.at(-1) + ' 轮');
  return [date, run.status === 'failed' ? '运行失败' : datasetLabel(run), groups, modeLabel(run), history, compactionLabel(run), test,
    run.judgeModel, run.experiment].filter(Boolean).join(' · ');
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
  { id: 'memory', name: '记忆题答对率', measure: g => g.memoryAccuracy, max: 1, format: percent, note: '仅统计标注明确需要记忆的题，不含无需检索的对照题。' },
  { id: 'covered', name: '证据全压缩后答对率', measure: g => g.coveredAccuracy, max: 1, format: percent, note: '仅统计回答前全部标注证据均被压缩覆盖的记忆题。' },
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

function renderCategories(group) {
  const rows = (group.categories ?? []).map(({ category, n, accuracy }) => {
    const row = element('div', undefined, 'chart-row tone-a');
    const head = element('div', undefined, 'chart-label');
    head.append(element('span', category + ' · ' + n + ' 题'), element('strong', percent(accuracy)));
    row.append(head);
    if (Number.isFinite(accuracy)) {
      const bar = element('meter');
      bar.value = accuracy;
      bar.setAttribute('aria-label', category + '答对率');
      row.append(bar);
    }
    return row;
  });
  byId('group-chart').replaceChildren(...rows);
  byId('chart-caption').textContent = '按题型查看记忆短板，点击“逐题判定”核对原文与回答。';
}

function renderPair(summary, pair) {
  const valid = summary.groups.reduce((total, group) => total + group.valid - (group.reviewQuestions ?? 0), 0);
  const total = summary.groups.reduce((count, group) => count + group.runs, 0);
  const selected = summary.groups.find(group => group.id === pair?.candidate) ?? summary.groups.at(-1);
  const difference = pair?.accuracyDelta;
  const savings = pair?.tokenSavings;
  const valueClass = value => value > 0 ? 'good' : value < 0 ? 'caution' : undefined;
  const saving = Number.isFinite(savings) && savings < 0 ? percent(-savings) : percent(savings);
  const single = summary.groups.length === 1;
  byId('pair-title').textContent = single ? '作答与用量' : '配对变化';
  if (single) {
    const g = selected;
    const peak = peakInput(g);
    byId('key-numbers').replaceChildren(
      stat('全部答对率', percent(g.accuracy), label(summary, g.id)),
      stat('记忆题答对率', percent(g.memoryAccuracy), numeric(g.memoryQuestions) + ' 道记忆题'),
      stat('已判定 / 总题数', numeric(valid) + ' / ' + numeric(total), numeric(g.reviewQuestions ?? 0) + ' 待复核 · ' + numeric(g.runs - g.valid) + ' 无效'),
      stat('整轮延迟 p95', millis(g.turn?.p95), '评分轮耗时'),
    );
    const list = element('dl', undefined, 'pair-facts');
    for (const [name, value] of [
      ['首字延迟中位数', millis(g.ttft?.p50)],
      [scopeLabel(summary) + '平均 Token', numeric(g.averageTokens)],
      ...(Number.isFinite(peak) ? [['单次输入峰值', numeric(peak) + ' Token']] : []),
      ...(Number.isFinite(g.compressedQuestions) ? [['压缩后答对率', g.compressedQuestions ? percent(g.compressedAccuracy) : '无样本']] : []),
      ['过期值误用率', g.staleQuestions ? percent(g.staleRate) : '无样本'],
    ]) {
      const row = element('div');
      row.append(element('dt', name), element('dd', value));
      list.append(row);
    }
    byId('pair-overview').replaceChildren(list);
    return;
  }
  byId('key-numbers').replaceChildren(
    stat('已判定题数', numeric(valid) + ' / ' + numeric(total), summary.groups.length + ' 组评测'),
    pair ? stat('全部题对答对率变化', points(difference), shortPair(summary, pair), valueClass(difference))
      : stat('答对率', percent(selected?.accuracy), selected ? label(summary, selected.id) : ''),
    pair ? stat(savings < 0 ? 'Token 增加' : 'Token 节省', saving,
      numeric(pair.tokenPairs) + ' 个用量完整配对', valueClass(savings))
      : stat('平均 Token', numeric(selected?.averageTokens), scopeLabel(summary)),
    pair?.turn?.n ? stat('整轮平均用时变化', millis(pair.turn.deltaMs), pair.turn.n + ' 个同题配对 · 负值更快', valueClass(-pair.turn.deltaMs))
      : stat('整轮延迟 p95', millis(selected?.turn?.p95), selected ? label(summary, selected.id) : ''),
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
  if (pair.memoryPairs) entries.push(['记忆题 · ' + pair.memoryPairs + ' 对', points(pair.memoryDelta)]);
  if (pair.coveredPairs) entries.push(['证据全压缩 · ' + pair.coveredPairs + ' 对', points(pair.coveredDelta)]);
  if (pair.ttft?.n) entries.push(['首 Token 用时变化', millis(pair.ttft.deltaMs)]);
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

function renderDecay(summary) {
  const card = byId('decay-chart');
  const measured = summary.decay ?? [];
  const delays = summary.delayed ?? [];
  card.replaceChildren();
  card.hidden = !measured.length && !delays.length;
  if (card.hidden) return;
  const header = element('div', undefined, 'card-header');
  const axis = element('select');
  axis.setAttribute('aria-label', '衰减曲线横轴');
  if (measured.length) axis.add(new Option('距最近证据（轮）', 'distance'));
  if (delays.length) axis.add(new Option('追加等待（轮）', 'delay'));
  const title = element('h3', '记忆准确率衰减');
  header.append(title, axis);
  const plot = element('div');
  card.append(header, plot);
  const svgNode = (tag, attrs, text) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (text !== undefined) el.textContent = text;
    return el;
  };
  function draw() {
    const data = axis.value === 'delay' ? delays : measured;
    title.textContent = data.length > 1 ? '记忆准确率衰减' : '单一距离 · 无法判断衰减趋势';
    const ids = data[0].scores.map(s => s.id);
    if (data.length === 1) {
      const point = data[0];
      plot.replaceChildren(element('p', point.distance + ' 轮 · ' + point.n + ' 道已判同题　' + point.scores.map(score =>
        label(summary, score.id) + ' ' + percent(score.accuracy)).join('　'), 'caption'));
      return;
    }
    const legend = element('div', undefined, 'decay-legend');
    const svg = svgNode('svg', { viewBox: '0 0 660 247', role: 'img',
      'aria-label': '记忆准确率随轮数的变化，精确值在下方表格' });
    const end = data.at(-1).distance;
    const start = data[0].distance;
    const x = d => start === end ? 342 : 54 + 574 * (d - start) / (end - start);
    const y = rate => 207 - 186 * rate;
    for (const p of [0, 0.25, 0.5, 0.75, 1]) {
      svg.append(svgNode('line', { x1: 54, x2: 628, y1: y(p), y2: y(p), stroke: '#dfe5ef' }),
        svgNode('text', { x: 44, y: y(p) + 4, 'text-anchor': 'end' }, percent(p)));
    }
    let last = -100;
    for (const p of data) {
      const pos = x(p.distance);
      if (p.distance !== end && (pos - last < 62 || 628 - pos < 62)) continue;
      svg.append(svgNode('text', { x: pos, y: 231, 'text-anchor': 'middle' }, numeric(p.distance)));
      last = pos;
    }
    ids.forEach((id, i) => {
      const layer = svgNode('g', { class: 'decay-line tone-' + tone(id) });
      const button = element('button', label(summary, id), 'group-badge tone-' + tone(id));
      button.type = 'button';
      button.setAttribute('aria-pressed', 'true');
      button.onclick = () => {
        const hide = button.getAttribute('aria-pressed') === 'true';
        layer.setAttribute('visibility', hide ? 'hidden' : 'visible');
        button.setAttribute('aria-pressed', String(!hide));
      };
      legend.append(button);
      let lastPoint;
      for (const p of data) {
        const score = p.scores[i];
        if (!Number.isFinite(score.accuracy)) { lastPoint = undefined; continue; }
        const pos = { x: x(p.distance), y: y(score.accuracy) };
        if (lastPoint) layer.append(svgNode('line', { x1: lastPoint.x, y1: lastPoint.y,
          x2: pos.x, y2: pos.y, 'stroke-width': 2.8, 'stroke-dasharray': ['none','10 6','3 5'][i] ?? 'none' }));
        const point = svgNode('circle', { cx: pos.x, cy: pos.y, r: Math.max(3, 7 - 2*i), 'stroke-width': 2 });
        point.append(svgNode('title', {}, label(summary, id) + ' · ' + p.distance + ' 轮 · ' +
          percent(score.accuracy) + '（' + score.correct + '/' + p.n + '）'));
        layer.append(point);
        lastPoint = pos;
      }
      svg.append(layer);
    });
    const detail = element('details');
    detail.append(element('summary', '查看 ' + data.length + ' 个距离的答对数与样本量'),
      tableCard(axis.selectedOptions[0].text, ['轮数', '同题 / 计划', '会话去重', ...ids.map(id => label(summary, id))],
        data.map(p => [numeric(p.distance), p.n + ' / ' + p.planned, numeric(p.sources),
          ...p.scores.map(s => !p.n ? '—' : percent(s.accuracy) + ' (' + s.correct + '/' + p.n + ')')])));
    const note = [axis.value === 'delay' ? '横轴仅为追加轮数，不代表原证据的位置。' : '横轴为提问轮减最近标注证据轮。',
      summary.probePlan?.mode.startsWith('cross-') ? '曲线只统计各组、各距离都已判分的同一批项目。'
        : '只比较各组共同完成判定的记忆题。',
      '无样本处断开，点击图例可隐藏重合线。',
      data.filter(p => p.n).length <= 1 ? '至少两个有判定的距离才能观察趋势。'
        : data.some(p => p.n === 1) ? '部分距离仅有一道有效题，单题对错就会使准确率从 0% 变成 100%。' : '',
      data.some(p => p.sources < p.n) ? '同一会话的多道题或多次运行会分别计分，不能当作独立会话。' : '',
      ids.length < 3 && summary.mode === 'web' ? '运行相同配置的 A、B、C 组后合并可看三组对照。' : ''].join('');
    plot.replaceChildren(legend, svg, element('p', note, 'caption'), detail);
  }
  axis.onchange = draw;
  draw();
}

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
  if (summary.groups.some(group => group.memoryQuestions)) {
    sections.unshift(tableCard('记忆保持', ['组别', '记忆题数', '记忆题答对率', ...(replay ? ['证据全压缩题数', '全压缩后答对率'] : [])],
      summary.groups.map(g => [groupName(summary, g.id), numeric(g.memoryQuestions), percent(g.memoryAccuracy),
        ...(replay ? [numeric(g.coveredQuestions), percent(g.coveredAccuracy)] : [])]),
      replay && summary.groups.every(g => g.compressedQuestions === 0)
        ? '没有考题在压缩后作答，当前成绩无法衡量压缩后的记忆保持。建议延长历史并检查证据覆盖。'
        : '全压缩要求回答前每条标注证据都曾被压缩覆盖。仅压缩无关消息的题不计入。'));
  }
  const origins = summary.groups.flatMap(g => (g.paperBreakdown ?? []).map(r => [
    groupName(summary,g.id), r.origin, r.refusal ? '拒答' : '记忆',
    r.judged + ' / ' + r.planned, percent(r.accuracy), numeric(r.covered), percent(r.coveredAccuracy),
  ]));
  if (origins.length) sections.unshift(tableCard('按试题来源核对', [
    '组别', '来源', '任务', '已判 / 计划', '已判答对率', '证据全压缩题数', '全压缩后答对率',
  ], origins, '此表仅统计已判定的回答。自动抽取题主要检查原文细节，拒答题单列。评估插件时优先比较各组都答过、且证据均已压缩的同题。'));
  if (summary.extraTurns?.length) {
    sections.push(tableCard('干扰轮次与记忆保持', ['组别', '额外轮次', '有效记忆题', '答对率'],
      summary.groups.flatMap(g => (g.controlledRetention ?? []).map(r =>
        [groupName(summary, g.id), numeric(r.distance), numeric(r.n), percent(r.accuracy)]))));
  }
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
  if (summary.compactionThreshold) {
    sections.push(tableCard('自动压缩触发情况', [
      '组别', '额外阈值（Token）', '检查轮数', '轮前估算峰值', '达到额外阈值', '实际压缩总次数', '压缩后题数',
    ], summary.groups.map(g => [groupName(summary, g.id), numeric(summary.compactionThreshold),
      numeric(g.replay?.pressure?.checks), numeric(g.replay?.pressure?.peak), numeric(g.replay?.pressure?.triggers),
      numeric(g.replay?.compactionCount), numeric(g.compressedQuestions)]),
    '检查当前会话在提交下一轮前的 Token 估算值。实际压缩总次数包含 Harness 原生策略触发的压缩。'));
  }
  const rounds = summary.groups.flatMap(group => (group.replay?.byCompaction ?? []).map(row => [
    groupName(summary, group.id), row.compacted ? '有压缩' : '无压缩', numeric(row.turns),
    percentilePair(row.ttft), percentilePair(row.turn), numeric(row.averageInputTokens), numeric(row.peakConversationInputTokens), numeric(row.auxiliaryCalls),
  ]));
  if (rounds.length) {
    sections.push(tableCard('逐轮延迟与压缩', [
      '组别', '本轮状态', '轮数', '首 Token p50 / p95', '整轮 p50 / p95', '每轮平均输入', '单次对话输入峰值', '辅助模型调用',
    ], rounds, '峰值取已记录的单次对话调用最大输入 Token 数，含缓存。每轮平均输入还包括已记录的辅助调用。原角色回放的预置回复不计入轮数。'));
  }
  if (summary.pairs.length) {
    const times = summary.pairs.flatMap(p => [['首 Token', p.ttft], ['整轮', p.turn]]
      .filter(([, item]) => item?.n).map(([name, item]) => [shortPair(summary, p), name, numeric(item.n),
        millis(item.baseline), millis(item.candidate), millis(item.deltaMs), percent(item.savings)]));
    if (times.length) sections.unshift(tableCard('同题延迟对照', ['组别', '指标', '题对', '基准均值', '实验均值', '用时变化', '节省率'],
      times, '仅比较双方计时齐全的同题同次回答。用时变化为实验组减基准组，负值更快。'));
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
  if (summary.mode === 'web' && !summary.groups.some(g => g.gateObserved || g.gateErrors)) {
    byId('result-retrieval').replaceChildren(element('p',
      'Harness Web 未提供插件内部观测。要比较候选排名、注入覆盖和索引体积，请用本机 CLI 加载开启观测的插件，选择 B 浮点余弦 / C DSH。对话效果仍可在「回答质量」查看。', 'empty'));
    return;
  }
  const sections = [
    tableCard('证据与检索门控', [
      '组别', 'Recall@K', 'MRR@K', '召回样本', '注入证据覆盖率', '平均注入体积', '必要检索漏判', '无效检索', '门控观测题数', '检索错误',
    ], summary.groups.map(group => [
      groupName(summary, group.id), percent(group.candidateRecall), decimalsOrMissing(group.reciprocalRank), numeric(group.retrievalQuestions), percent(group.injectionRecall),
      bytes(group.injectedBytes), percent(group.gateFalseNegative), percent(group.gateFalsePositive),
      numeric(group.gateObserved),
      summary.mode === 'web' && !group.gateObserved && !group.gateErrors ? missing : numeric(group.gateErrors),
    ]), 'MRR@K 为首条正确证据的排名倒数均值，未命中计 0。检索异常单列，未观测不计入。'),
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
  if (sizes.length) sections.push(tableCard('等规模索引体积', [
    '记忆条数', '配对轮数', 'B 浮点编码', 'C DSH 编码', '编码节省率', 'SQLite 配对', 'B SQLite 页', 'C SQLite 页',
  ], sizes.map(row => [
    numeric(row.facts), numeric(row.pairs), bytes(row.floatCodeBytes), bytes(row.dshCodeBytes),
    percent(row.codeSavings), numeric(row.databasePairs), bytes(row.floatDatabaseBytes), bytes(row.dshDatabaseBytes),
  ]), '比较 B、C 在相同条数下的编码载荷及 SQLite 页占用。'));
  if (searches.length) sections.push(tableCard('等规模检索耗时', ['扫描条数', '配对轮数', 'B 检索 p50 / p95', 'C 检索 p50 / p95'],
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
  if (summary.plugin) details.append(element('p', '插件 ' + summary.plugin.name + ' ' + summary.plugin.version +
    ' · SHA-256 ' + summary.plugin.sha256));
  for (const source of summary.webSources ?? []) details.append(element('p', label(summary, source.variant) + ' · ' + source.output));
  for (const session of summary.webSessions ?? []) {
    const item = element('p', '会话 ' + session.session);
    item.append(element('br'), '工作目录 ' + session.workspace);
    details.append(item);
  }
  return [groups, details];
}

export function showDashboard(run) {
  const summary = run.summary;
  document.querySelector('.results-heading').hidden = !summary;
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
  if (summary.experiment) description.push(summary.experiment);
  if (summary.skippedForDelay) description.push('已跳过 ' + summary.skippedForDelay + ' 段不含记忆题的会话');
  if (summary.paper) description.push('原文试卷 ' + summary.paper.id.slice(0,12) + ' · 每次 ' + summary.paper.total
    + ' 题（目标 ' + summary.paper.requested + '）', Object.entries(summary.paper.counts).map(([k,v]) => k + ' ' + v).join('、'));
  else if (summary.probePlan) description.push({ scheduled: '定距多点 · 合成编号', semantic: '定距多点 · 合成交付安排',
    'cross-semantic': '同题跨距离 · 交付安排', 'cross-scheduled': '同题跨距离 · 编号', delayed: '原题延时复测' }[summary.probePlan.mode]);
  if (summary.judgeModels?.length) description.push('实际裁判 ' + summary.judgeModels.join('、'));
  else if (summary.judgeModel) description.push('指定裁判 ' + summary.judgeModel + '（无有效语义判定）');
  const notice = byId('scope-notice');
  notice.textContent = summary.mode === 'mock' ? '模拟模型使用参考答案检查回放流程，Token 为估算值。请勿用本报告证明插件效果。'
    : summary.mode === 'web' ? 'Web 组别为手动标记。请确认模型、插件版本与组别一致，插件内部用量可能不完整。' : '';
  notice.hidden = !notice.textContent;
  if (summary.mode === 'web') description.push('Token 以 Web 日志为准');
  if (summary.historicalAssistant === 'recorded') description.push('原始助手回复按角色回放');
  if (summary.historicalAssistant === 'live') description.push('历史由模型逐轮生成，可能偏离原始对话');
  const pending = summary.groups.reduce((count, group) => count + (group.reviewQuestions ?? 0), 0);
  if (pending) description.push(numeric(pending) + ' 题待复核');
  if (summary.groups.every(group => group.valid === 0)) description.push('无有效回答');
  byId('report-meta').textContent = description.join(' · ');
  byId('results-detail').textContent = [datasetLabel(summary), replayLabel(summary)].join(' · ');
  byId('context-insight').textContent = coverage(summary);

  const metricSelect = byId('chart-metric');
  updateSelect(metricSelect, chartMetrics.filter(metric => metric.id === 'accuracy' || summary.groups.some(g => Number.isFinite(metric.measure(g))))
    .map(metric => ({ value: metric.id, text: metric.name })));
  const categories = summary.groups.length === 1 && summary.groups[0].categories?.length;
  byId('chart-title').textContent = categories ? '分题型答对率' : '组间指标';
  metricSelect.hidden = Boolean(categories);
  const redraw = () => categories ? renderCategories(summary.groups[0]) : renderChart(summary, chartMetrics.find(metric => metric.id === metricSelect.value) ?? chartMetrics[0]);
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
  renderDecay(summary);
  renderQuality(summary);
  renderPerformance(summary);
  renderRetrieval(summary);

  const files = [['report.md', 'Markdown 报告'], ['summary.json', '汇总数据']];
  if (summary.paper) files.push(['paper.json', '试卷与答案']);
  if (!summary.webSources || summary.mergedDetails) files.push(['cases.jsonl', '逐题明细'], ['calls.jsonl', 'Token 明细'], ['turns.jsonl', '逐轮明细']);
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
const methodNames = { code: '登记编号比对', exact: '参考答案匹配', verbatim: '原文复现', choice: '选项比对', value: '关键值比对', rules: '拒答规则', semantic: '语义评判' };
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
    ...(row.testsStale && row.staleValues?.length ? [['标注旧值', row.staleValues]] : []),
    ...(row.recentDistance ? [['记忆距离', row.recentDistance + ' 轮（距最近证据）']] : []),
    ...(Number.isInteger(row.delay) ? [['追加等待', row.delay + ' 轮']] : []),
    ...(row.evidenceUnlocated ? [['证据轮次', '无法唯一定位，跳过证据覆盖统计。']] : []),
    ...(row.evidence?.length && row.conversationId ? [['证据轮次', row.evidence.map(e => e.turn).join('、') +
      '（已压缩 ' + numeric(row.compactedEvidence) + ' / ' + row.evidence.length + '）']] : []),
    ...(Number.isFinite(row.probe?.candidateRecall) ? [['证据覆盖', '候选 ' + percent(row.probe.candidateRecall)
      + ' · 注入 ' + percent(row.probe.injectionRecall)]] : []),
    ...(row.timing ? [['回答延迟', '首 Token ' + millis(row.timing.ttftMs) + ' · 整轮 ' + millis(row.timing.turnMs)]] : []),
    ['判定依据', (method ? method + ' · ' : '') + reason],
    ...(row.judgement?.judgeVerdict === 'correct' && row.decision === 'refused'
      ? [['拒答判定', '裁判认可完整回答，且回答明确说明信息不足，计为正确拒答。']] : []),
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
