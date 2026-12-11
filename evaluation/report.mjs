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
    manifest.mode === 'mock' ? '**模拟模型与估算 token，仅用于验证评测流程。**' : web ? '**使用已启动的 Harness Web。组别由操作者标记，插件配置由操作者管理。**' : '**真实模型，使用 Harness 转发的提供方用量。**',
    '',
    web ? '- Web 会话实际模型 ' + (manifest.models?.map(cell).join('、') || '未观测到')
      : `- Harness ${manifest.harness}，${cell(manifest.provider)}/${cell(manifest.model)}`,
    manifest.protocol === 'longmemeval-single-turn'
      ? `- ${manifest.cases} 个用例，每组重复 ${manifest.repeat} 次，LongMemEval 单轮协议，预置方式 ${manifest.preload}`
      : `- ${manifest.cases} 段独立会话，每组重复 ${manifest.repeat} 次，${manifest.compaction === 'fixed' ? '固定位置压缩' : '自然触发压缩'}`,
    web ? '- 用量来自会话日志中的主模型和已记录的压缩调用。插件内部检索、索引和辅助调用需要额外观测。' : `- 编码 ${manifest.memory.hashBits} 位，${manifest.memory.modelPath ? '学习式投影' : '随机超平面'}`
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
  if (manifest.datasetName === 'timlmembench-zh-replay') {
    lines.splice(5, 0, '- TimlMemBench 中文长轮次改编。开发集与训练集长时序诊断题，版本 ' + manifest.datasetRevision);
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
  lines.push('', '## 检索门控与注入', '',
    '| 组别 | 有效门控题 | 检索错误 | 必要检索漏判率 | 无效检索率 | 证据 Recall@K | 注入证据覆盖 | 平均注入字节 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const group of result.groups) {
    lines.push(`| ${group.id} | ${group.gateObserved} | ${group.gateErrors} | ${pct(group.gateFalseNegative)} | ${pct(group.gateFalsePositive)} | ${pct(group.candidateRecall)} | ${pct(group.injectionRecall)} | ${number(group.injectedBytes)} |`);
  }
  if (replay) {
    lines.push('', web ? '## Web 逐轮时延' : '## 逐轮时延与写入', '',
      '| 组别 | 压缩在本轮发生 | 轮数 | 首 token p50 / p95（ms） | 整轮 p50 / p95（ms） | 平均输入 token | 辅助模型调用数 |',
      '|---|---|---:|---:|---:|---:|---:|');
    for (const group of result.groups) {
      for (const round of group.replay.byCompaction) {
        lines.push('| ' + [group.id, round.compacted ? '是' : '否', round.turns, latency(round.ttft),
          latency(round.turn), number(round.averageInputTokens), round.auxiliaryCalls].join(' | ') + ' |');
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
      '| 记忆条数 | 配对轮数 | B 浮点向量字节 | C DSH 编码字节 | B SQLite 页字节 | C SQLite 页字节 |',
      '|---|---:|---:|---:|---:|---:|');
    for (const size of result.matchedIndex.sizes) {
      lines.push('| ' + [size.facts, size.pairs, size.floatCodeBytes, size.dshCodeBytes,
        size.floatDatabaseBytes, size.dshDatabaseBytes].map(number).join(' | ') + ' |');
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
