const pct = value => value == null ? '—' : `${(value * 100).toFixed(1)}%`;
const pp = value => value == null ? '—' : `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)} pp`;
const number = value => value == null ? '—' : Math.round(value).toLocaleString('en-US');
const cell = value => String(value).replaceAll('|', '\\|').replace(/[\r\n]+/gu, ' ');

export function renderReport(manifest, result, rows) {
  const lines = [
    '# DeepSeek Harness 记忆评测',
    '',
    manifest.mode === 'mock' ? '**模拟模型与估算 token，仅用于验证评测流程。**' : '**真实模型，使用 Harness 转发的提供方用量。**',
    '',
    `- Harness ${manifest.harness}，${cell(manifest.provider)}/${cell(manifest.model)}`,
    `- ${manifest.cases} 个用例，每组重复 ${manifest.repeat} 次，${manifest.compaction === 'fixed' ? '固定位置压缩' : '自然触发压缩'}`,
    `- 编码 ${manifest.memory.hashBits} 位，${manifest.memory.modelPath ? '学习式投影' : '随机超平面'}，抽取方式 ${manifest.memory.extraction}`,
    '',
    '## 分组结果',
    '',
    '| 组别 | 完成 / 总数 | 准确率 | 过期值误用 | 用量完整 | 平均总 token | 缓存命中占输入 | 首 token p50 / p95（ms） | 问答轮 p50 / p95（ms） |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const group of result.groups) {
    lines.push(`| ${group.id} | ${group.valid}/${group.runs} | ${pct(group.accuracy)} | ${pct(group.staleRate)} | ${group.completeUsage}/${group.valid} | ${number(group.averageTokens)} | ${pct(group.cacheReadShare)} | ${number(group.ttft.p50)} / ${number(group.ttft.p95)} | ${number(group.turn.p50)} / ${number(group.turn.p95)} |`);
  }
  lines.push('', '## 配对差异', '',
    '| 基准 → 变体 | 有效题对 | 答对率变化 | 错变对 / 对变错 | token 完整题对 | 基准总 token | 变体总 token | token 节省率 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const pair of result.pairs) {
    const savings = pair.tokenSavings === null ? '—' : `${(pair.tokenSavings * 100).toFixed(2)}%`;
    lines.push(`| ${pair.baseline} → ${pair.candidate} | ${pair.pairs} | ${pp(pair.accuracyDelta)} | ${pair.fixed} / ${pair.regressed} | ${pair.tokenPairs} | ${number(pair.baselineTokens)} | ${number(pair.candidateTokens)} | ${savings} |`);
  }
  lines.push('', '## 检索门控与注入', '',
    '| 组别 | 有效门控题 | 检索错误 | 必要检索漏判率 | 无效检索率 | 证据 Recall@K | 注入证据覆盖 | 平均注入字节 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const group of result.groups) {
    lines.push(`| ${group.id} | ${group.gateObserved} | ${group.gateErrors} | ${pct(group.gateFalseNegative)} | ${pct(group.gateFalsePositive)} | ${pct(group.candidateRecall)} | ${pct(group.injectionRecall)} | ${number(group.injectedBytes)} |`);
  }
  lines.push('', '## 按用途核对 token', '',
    '| 组别 | 模型调用用途 | 调用数 | 用量缺失调用 | 已知未缓存输入 | 已知缓存读取 | 已知缓存写入 | 已知输出 | 已知总计 |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const group of result.groups) {
    const purposes = new Map();
    for (const row of rows.filter(row => row.variant === group.id)) {
      for (const [purpose, record] of Object.entries(row.tokens.byPurpose)) {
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
  lines.push('', '分组准确率以有效用例为分母。节省率仅使用两边用量完整的配对；用途表保留包括失败用例在内的已观测调用。问答轮时延从 Harness 轮次开始计时，逐轮原始数据另记了 CLI 启动在内的耗时。');
  const failures = rows.filter(row => row.status !== 'ok');
  if (failures.length) {
    lines.push('', '## 无效运行', '');
    for (const row of failures) lines.push(`- ${row.variant} / ${row.caseId} / 第 ${row.repetition} 次：${cell(row.error)}`);
  }
  return lines.join('\n') + '\n';
}
