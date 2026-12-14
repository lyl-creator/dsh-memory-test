const pct = value => value == null ? '—' : `${(value * 100).toFixed(1)}%`;
const pp = value => value == null ? '—' : `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)} pp`;
const number = value => value == null ? '—' : Math.round(value).toLocaleString('en-US');
const latency = value => [value.p50, value.p95].map(ms => ms == null ? '—' : ms.toFixed(2)).join(' / ');
const cell = value => String(value).replaceAll('|', '\\|').replace(/[\r\n]+/gu, ' ');

export function renderReport(manifest, result, rows) {
  const replay = manifest.protocol === 'replay';
  const web = manifest.mode === 'web';
  const lines = [
    '# DeepSeek Harness 记忆评测',
    '',
    manifest.harness === '未使用' ? '**离线演示采用原文匹配，未调用模型、压缩或 Harness，不能用于衡量记忆能力。**' : manifest.mode === 'mock' ? '**模拟模型与估算 token，仅用于验证评测流程。**' : web ? '**使用已启动的 Harness Web。组别由操作者标记，插件配置由操作者管理。**' : '**真实模型，使用 Harness 转发的提供方用量。**',
    '',
    manifest.harness === '未使用' ? '- 仅验证评测工具的离线流程' : web ? '- Web 会话实际模型 ' + (manifest.models?.map(cell).join('、') || '未观测到')
      : `- Harness ${manifest.harness}，${cell(manifest.provider)}/${cell(manifest.model)}`,
    manifest.harness === '未使用' ? '- 离线演示无压缩或 Token 用量' : manifest.protocol === 'longmemeval-single-turn'
      ? `- ${manifest.cases} 个用例，每组重复 ${manifest.repeat} 次，LongMemEval 单轮协议，预置方式 ${manifest.preload}`
      : `- ${manifest.cases} 段独立会话，每组重复 ${manifest.repeat} 次，` + (manifest.compactionThreshold
        ? '额外自动压缩触发阈值 ' + number(manifest.compactionThreshold) + ' Token。保留原生策略，模型窗口大小不变。'
        : manifest.compaction === 'fixed' ? '指定评分点前强制压缩' : '仅用原生压缩策略'),
    manifest.harness === '未使用' ? '' : web ? '- 用量来自会话日志中的主模型和已记录的压缩调用。插件内部检索、索引和辅助调用需要额外观测。' : `- 编码 ${manifest.memory.hashBits} 位，${manifest.memory.modelPath ? '学习式投影' : '随机超平面'}`
      + (manifest.protocol === 'longmemeval-single-turn' ? '' : `，抽取方式 ${manifest.memory.extraction}`),
    '',
    '## 分组结果',
    '',
    '| 组别 | 完成 / 总数 | 准确率 | 过期值误用（题数） | 用量完整 | 平均总 token | 输入缓存命中率 | 首 token p50 / p95（ms） | 问答轮 p50 / p95（ms） |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const group of result.groups) {
    lines.push(`| ${group.id} | ${group.valid}/${group.runs} | ${pct(group.accuracy)} | ${pct(group.staleRate)}（${group.staleQuestions}） | ${group.completeUsage}/${group.conversationsCompleted ?? group.valid} | ${number(group.averageTokens)} | ${pct(group.cacheHitRate)} | ${number(group.ttft.p50)} / ${number(group.ttft.p95)} | ${number(group.turn.p50)} / ${number(group.turn.p95)} |`);
  }
  if (manifest.recoveredFrom) lines.push('', '本报告使用原 Harness 会话及裁判日志复评。延迟从 Harness 轮次开始时计算，不含客户端提交开销。');
  for (const group of result.groups) {
    if (!Number.isInteger(group.replay?.compactionCount)) continue;
    const peaks = group.replay.byCompaction.map(r => r.peakConversationInputTokens).filter(Number.isFinite);
    const window = group.replay.contextWindow;
    const pressure = group.replay.pressure;
    if (pressure) lines.push('', '- ' + cell(group.id) + ' 轮前检查 ' + pressure.checks
      + ' 次，上下文估算峰值 ' + number(pressure.peak) + ' Token，达到额外阈值 ' + pressure.triggers + ' 次。');
    lines.push('', '- ' + cell(group.id) + ' 记录到 ' + group.replay.compactionCount + ' 次压缩。'
      + (peaks.length ? '单次输入峰值 ' + number(Math.max(...peaks)) + ' Token。' : '')
      + (window ? '模型上下文窗口 ' + number(window) + ' Token。' : ''));
  }
  if (replay && result.groups.every(g => g.compressedQuestions === 0) && result.groups.some(g => g.memoryQuestions)) {
    lines.push('', '**没有考题在压缩后作答。** 本次成绩无法衡量压缩后的记忆保持。');
  }
  lines.push('', '输入缓存命中率按已报告缓存用量的调用，用缓存读取 Token 总和除以输入 Token 总和。输入含未缓存、缓存读取和缓存写入。');
  for (const group of result.groups) {
    if (group.cache?.calls) {
      lines.push('- ' + group.id + ' 缓存命中 ' + number(group.cache.read) + ' / ' + number(group.cache.input)
        + ' 输入 Token，覆盖 ' + group.cache.calls + ' / ' + group.cache.totalCalls + ' 个用量完整样本中的调用。');
    } else {
      lines.push('- ' + group.id + ' 缓存数据未采集。');
    }
  }
  if (web && manifest.questionPolicy === 'skip') {
    lines.push('', '自动跳过的澄清问题数（按组） ' + result.groups
      .map(group => group.id + ' ' + group.skippedQuestions).join('，') + '。');
  }
  if (web && !manifest.webSources && manifest.webSessions?.length) {
    lines.splice(4, 0, ...manifest.webSessions.map(item => '- 会话 ' + cell(item.session) + '，工作目录 ' + cell(item.workspace)));
  }
  if (manifest.webSources) {
    lines.splice(4, 0, ...manifest.webSources.map(source => '- ' + source.variant + ' 来源 ' + cell(source.output)));
  }
  if (manifest.skippedForDelay) lines.splice(4, 0, '- 已跳过 ' + manifest.skippedForDelay + ' 段不含记忆题的会话');
  if (manifest.judgeModel) lines.splice(4, 0, '- 指定裁判 ' + cell(manifest.judgeModel));
  if (manifest.paper) lines.splice(4, 0, '- 原文试卷 SHA-256 `' + manifest.paper.id + '`',
    '- 每次 ' + manifest.paper.total + ' 题，目标 ' + manifest.paper.requested + ' 题。' +
    Object.entries(manifest.paper.counts).map(([type,n]) => type + ' ' + n).join('、') + '。题目、答案与原文位置见 paper.json。');
  else if (manifest.probePlan) lines.splice(4, 0, '- ' + (manifest.probePlan.mode.startsWith('cross-') ? '同题跨距离，每题每档独立会话，' : '')
    + (manifest.probePlan.mode.endsWith('scheduled')
    ? '定距编号召回，合成事实，距离（轮）' : manifest.probePlan.mode.endsWith('semantic')
      ? '定距实体与槽位，合成交付安排，距离（轮）' : '首道记忆原题独立复测，追加轮数 ') + manifest.probePlan.distances.join('、'));
  if (manifest.experiment) lines.splice(4, 0, '- 实验批次 ' + cell(manifest.experiment));
  if (manifest.plugin) lines.splice(4, 0, '- 插件 ' + cell(manifest.plugin.name) + ' ' + cell(manifest.plugin.version)
    + '，源码 SHA-256 `' + manifest.plugin.sha256 + '`');
  if (manifest.historicalAssistant) lines.splice(4, 0, manifest.historicalAssistant === 'recorded'
    ? '- 原角色回放历史，模型回答考题。' : '- 模型逐轮回答。历史可能偏离原始对话，参考答案仍取自原数据。');
  if (manifest.datasetName) lines.splice(4, 0, '- 数据集 ' + cell(manifest.datasetName));
  if (manifest.datasetSha256) lines.splice(4, 0, '- 数据 SHA-256 `' + manifest.datasetSha256 + '`');
  if (manifest.scoringVersion) lines.splice(4, 0, '- 评分版本 ' + cell(manifest.scoringVersion)
    + (manifest.judgeModels?.length ? '，评判模型 ' + manifest.judgeModels.map(cell).join('、') : ''));
  if (!web && manifest.pluginDirectory) lines.splice(4, 0, '- 插件目录 ' + cell(manifest.pluginDirectory)
    + '，候选数 ' + manifest.memory.topK + '，注入预算 ' +
    manifest.variants.filter(v => v.memory).map(v => v.id + ' ' + v.contextBytes + ' B').join('、'));
  if (!manifest.paper && manifest.datasetName === 'timlmembench-zh-replay') {
    lines.splice(5, 0, '- TimlMemBench 中文长轮次改编。开发集与训练集长时序诊断题，版本 ' + manifest.datasetRevision);
  }
  if (result.groups.some(g => g.paperBreakdown)) {
    lines.push('', '## 按试题来源核对', '',
      '自动抽取题主要测试原文细节。拒答题单列。此表只统计已判定的回答，跨组结论请结合双方均有判定且证据全压缩的同题对照。',
      '', '| 组别 | 来源 | 任务 | 已判 / 计划 | 已判答对率 | 证据全压缩题数 | 全压缩后答对率 |',
      '|---|---|---|---:|---:|---:|---:|');
    for (const g of result.groups) for (const r of g.paperBreakdown ?? []) {
      lines.push('| ' + [cell(g.id),cell(r.origin),r.refusal ? '拒答' : '记忆',r.judged + '/' + r.planned,
        pct(r.accuracy),r.covered,pct(r.coveredAccuracy)].join(' | ') + ' |');
    }
  }
  if (manifest.scoringVersion) {
    lines.push('', '## 评分口径', '',
      '先核对明确匹配、关键值和显式拒答，再用独立评判会话判断复杂回答。待复核题单列，尚未计入答对数。评分调用不计入被测会话的 Token 与延迟。',
      '', '| 组别 | 待复核 | 拒答题 | 正确拒答 | 可回答题误拒 |', '|---|---:|---:|---:|---:|');
    for (const group of result.groups) lines.push('| ' + [group.id, group.reviewQuestions, group.abstentionQuestions,
      group.correctRefusals, group.unexpectedRefusals].join(' | ') + ' |');
  }
  if (replay) {
    lines.push('', '## 压缩后回答', '',
      '| 组别 | 题型 | 全部评分题数 | 全部准确率 | 压缩后题数 | 压缩后准确率 |',
      '|---|---|---:|---:|---:|---:|');
    for (const group of result.groups) {
      for (const category of [{ category: '合计', n: group.runs, accuracy: group.accuracy,
        compressedN: group.compressedQuestions, compressedAccuracy: group.compressedAccuracy }, ...group.categories]) {
        lines.push('| ' + [group.id, cell(category.category), category.n, pct(category.accuracy),
          category.compressedN, pct(category.compressedAccuracy)].join(' | ') + ' |');
      }
    }
    lines.push('', '压缩后题指首次回答调用之前已观测到历史压缩的题。逐题明细另记证据有多少轮被压缩覆盖。'
      + '回答准确率以所有计划评分题为分母。过期值误用率使用标有当前状态及旧值的有效答案作分母。');
  }
  if (!replay) {
    lines.push('', '报告使用当前评分口径。可用 hypotheses/ 下的结果运行官方语义评分。模型 token 均计入问答阶段。',
      '', '## 离线准备', '', '| 组别 | 平均准备时间（ms） | 平均生成事实数 | 准备阶段模型 token |', '|---|---:|---:|---:|');
    for (const group of result.groups) {
      lines.push('| ' + group.id + ' | ' + number(group.averagePreloadMs) + ' | '
        + (group.averagePreparedFacts?.toFixed(1) ?? '—') + ' | 0 |');
    }
  }
  if (result.groups.some(group => group.memoryQuestions)) {
    lines.push('', '## 记忆保持', '',
      '| 组别 | 记忆题 | 记忆题答对率 | 证据全压缩题 | 全压缩后答对率 |',
      '|---|---:|---:|---:|---:|');
    for (const g of result.groups) lines.push('| ' + [g.id, g.memoryQuestions, pct(g.memoryAccuracy),
      g.coveredQuestions, pct(g.coveredAccuracy)].join(' | ') + ' |');
    lines.push('', '记忆题仅含标注需要记忆的评分点。全压缩要求首次回答之前每条标注证据都曾被压缩覆盖。');
    if (manifest.extraTurns?.length) {
      lines.push('', '| 组别 | 额外干扰轮次 | 有效记忆题 | 答对率 |', '|---|---:|---:|---:|');
      for (const g of result.groups) for (const r of g.controlledRetention) {
        lines.push('| ' + [g.id, r.distance, r.n, pct(r.accuracy)].join(' | ') + ' |');
      }
    }
  }
  for (const [series, title] of [[result.decay, '距最近证据的轮数'], [result.delayed, '原题追加等待轮数']]) {
    if (!series?.length) continue;
    lines.push('', '## 记忆准确率衰减 · ' + title, '',
      '仅统计各组均已判定的同题。同一题重复运行分别计数。无有效样本时留空。', '',
      '| 轮数 | 同题 / 计划 | 去重会话 | ' + series[0].scores.map(s => cell(s.id)).join(' | ') + ' |',
      '|---:|---:|---:|' + '---:|'.repeat(series[0].scores.length));
    for (const p of series) lines.push('| ' + [p.distance, p.n + ' / ' + p.planned, p.sources ?? '—',
      ...p.scores.map(s => pct(s.accuracy))].join(' | ') + ' |');
  }
  if (result.pairs.length) {
    lines.push('', '## 同题记忆与延迟对照', '',
      '| 基准 → 实验 | 记忆题对 | 答对率变化 | 双方证据全压缩题对 | 全压缩答对率变化 |',
      '|---|---:|---:|---:|---:|');
    for (const p of result.pairs) lines.push('| ' + [p.baseline + ' → ' + p.candidate, p.memoryPairs,
      pp(p.memoryDelta), p.coveredPairs, pp(p.coveredDelta)].join(' | ') + ' |');
    lines.push('', '| 基准 → 实验 | 指标 | 配对数 | 基准均值 ms | 实验均值 ms | 平均用时变化 ms | 节省率 |',
      '|---|---|---:|---:|---:|---:|---:|');
    for (const p of result.pairs) {
      for (const [name, item] of [['首 Token', p.ttft], ['整轮', p.turn]]) {
        const times = [item.baseline, item.candidate, item.deltaMs].map(v => v?.toFixed(2) ?? '—');
        lines.push('| ' + [p.baseline + ' → ' + p.candidate, name, item.n, ...times, pct(item.savings)].join(' | ') + ' |');
      }
    }
    lines.push('', '配对以相同会话、题号与重复序号为准。答对率变化排除待复核和无效回答。时延要求双方都有回答与有效计时，实验组减基准组，负值更快。');
    lines.push('', '## 配对差异', '',
      '| 基准 → 变体 | 有效题对 | 答对率变化 | 错变对 / 对变错 | token 完整题对 | 基准总 token | 变体总 token | token 节省率 |',
      '|---|---:|---:|---:|---:|---:|---:|---:|');
    for (const pair of result.pairs) {
      const savings = pair.tokenSavings === null ? '—' : `${(pair.tokenSavings * 100).toFixed(2)}%`;
      lines.push(`| ${pair.baseline} → ${pair.candidate} | ${pair.pairs} | ${pp(pair.accuracyDelta)} | ${pair.fixed} / ${pair.regressed} | ${pair.tokenPairs} | ${number(pair.baselineTokens)} | ${number(pair.candidateTokens)} | ${savings} |`);
    }
    if (replay) {
      lines.push('', '| 基准 → 变体 | 双方都已压缩的有效题对 | 错变对 | 对变错 |', '|---|---:|---:|---:|');
      for (const pair of result.pairs) {
        lines.push('| ' + [pair.baseline + ' → ' + pair.candidate, pair.compressedPairs,
          pair.compressedFixed, pair.compressedRegressed].join(' | ') + ' |');
      }
    }
  }
  if (result.groups.some(group => group.gateObserved || group.gateErrors)) {
    lines.push('', '## 检索门控与注入', '',
      '| 组别 | 有效门控题 | 检索错误 | 必要检索漏判率 | 无效检索率 | 召回样本 | 证据 Recall@K | MRR@K | 注入证据覆盖 | 平均注入字节 |',
      '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const group of result.groups) {
      lines.push('| ' + [group.id, group.gateObserved, group.gateErrors, pct(group.gateFalseNegative),
        pct(group.gateFalsePositive), group.retrievalQuestions, pct(group.candidateRecall),
        group.reciprocalRank?.toFixed(3) ?? '—', pct(group.injectionRecall), number(group.injectedBytes)].join(' | ') + ' |');
    }
    lines.push('', 'MRR@K 为首条正确证据的排名倒数均值。未命中计 0，检索异常和未观测样本不进入召回均值。');
  }
  if (replay) {
    lines.push('', web ? '## Web 逐轮时延' : '## 逐轮时延与写入', '',
      '单次输入峰值按有用量记录的对话调用统计，包含缓存。分组总用量按整段会话累计。预置回复不计入下表轮数。', '',
      '| 组别 | 压缩在本轮发生 | 轮数 | 首 token p50 / p95（ms） | 整轮 p50 / p95（ms） | 平均输入 token | 单次对话输入峰值 | 辅助模型调用数 |',
      '|---|---|---:|---:|---:|---:|---:|---:|');
    for (const group of result.groups) {
      for (const round of group.replay.byCompaction) {
        lines.push('| ' + [group.id, round.compacted ? '是' : '否', round.turns, latency(round.ttft),
          latency(round.turn), number(round.averageInputTokens), number(round.peakConversationInputTokens), round.auxiliaryCalls].join(' | ') + ' |');
      }
    }
    lines.push('', '| 组别 | 检索 | 规则抽取 | 模型抽取 | 写入和索引维护 | 压缩 |',
      '|---|---:|---:|---:|---:|---:|');
    for (const { id, replay: costs } of result.groups) {
      lines.push('| ' + [id, ...['lookup', 'ruleExtraction', 'modelExtraction', 'write', 'compaction']
        .map(key => latency(costs[key]))].join(' | ') + ' |');
    }
    lines.push('', '各阶段耗时为 p50 / p95（ms）。写入计时覆盖版本更新、编码和淘汰。'
      + '辅助调用包括压缩、模型抽取、标题生成等已观测的非对话调用。');
  }
  if (result.matchedIndex) {
    lines.push('', '## B、C 等规模索引对照', '',
      '| 记忆条数 | 配对轮数 | B 浮点向量字节 | C DSH 编码字节 | 编码节省率 | SQLite 配对 | B SQLite 页字节 | C SQLite 页字节 |',
      '|---|---:|---:|---:|---:|---:|---:|---:|');
    for (const size of result.matchedIndex.sizes) {
      lines.push('| ' + [size.facts, size.pairs, number(size.floatCodeBytes), number(size.dshCodeBytes),
        pct(size.codeSavings), size.databasePairs, number(size.floatDatabaseBytes), number(size.dshDatabaseBytes)].join(' | ') + ' |');
    }
    lines.push('', '| 扫描记忆条数 | 配对轮数 | B 检索 p50 / p95（ms） | C 检索 p50 / p95（ms） |',
      '|---|---:|---:|---:|');
    for (const search of result.matchedIndex.searches) {
      lines.push('| ' + [search.facts, search.pairs, latency(search.float), latency(search.dsh)].join(' | ') + ' |');
    }
    lines.push('', '按同一会话、同一轮次、同一记忆条数配对。SQLite 页字节包含表、索引、页及空闲空间，另列编码载荷。');
  }
  lines.push('', '## 按用途核对 token', '',
    '| 组别 | 模型调用用途 | 调用数 | 用量缺失调用 | 已知未缓存输入 | 已知缓存读取 | 已知缓存写入 | 已知输出 | 已知总计 |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const group of result.groups) {
    const purposes = new Map();
    for (const row of rows.filter(row => row.variant === group.id)) {
      const tokens = replay ? row.conversation?.tokens : row.tokens;
      if (!tokens) continue;
      for (const [purpose, record] of Object.entries(tokens.byPurpose)) {
        const totals = purposes.get(purpose) ?? [0, 0, 0, 0, 0, 0, 0];
        [record.calls, record.missing, record.known.input, record.known.cacheRead,
          record.known.cacheWrite, record.known.output, record.known.total]
          .forEach((value, index) => { totals[index] += value; });
        purposes.set(purpose, totals);
      }
    }
    for (const [purpose, totals] of purposes) {
      lines.push(`| ${group.id} | ${cell(purpose)} | ${totals.map(number).join(' | ')} |`);
    }
  }
  lines.push('', web
    ? '时延从提交消息到首段文本及轮次结束。固定模式的 /compact 在提交前执行，耗时单列。Token 对比按同一会话配对，口径为 Web 日志中可核对的用量。'
    : replay
    ? 'Token 节省率按双方用量完整的整段会话配对。逐轮明细包含用量、压缩、检索和写入观测。时延从提交到 CLI 起计时。'
    : '分组准确率以有效用例为分母。节省率仅使用两边用量完整的配对。首 token 和问答轮时延从 Harness 轮次开始计时。');
  const failures = rows.filter(row => row.status !== 'ok');
  if (failures.length) {
    lines.push('', '## 无效运行', '');
    for (const row of failures) lines.push(`- ${row.variant} / ${row.caseId} / 第 ${row.repetition} 次：${cell(row.error)}`);
  }
  return lines.join('\n') + '\n';
}
