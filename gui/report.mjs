const labels = {
  demo: '演示 · 原文匹配', native: 'A · 原生 Harness', float: 'B · 浮点余弦', full: 'C · DSH 插件',
  'full-context': '全量历史', bm25: 'BM25', 'no-gate': '关闭门控', 'native-compaction': '插件 + 原生压缩',
};
const modeLabels = { mock: '模拟模式', web: 'Harness Web', live: 'API 实测', codebuddy: 'CodeBuddy 实测' };
export const modeLabel = summary => summary.harness === '未使用' ? '离线演示' : modeLabels[summary.mode] ?? summary.mode;
export const label = (summary, id) => summary.mode === 'web' && id === 'full' ? 'C · 插件已开启' : (labels[id] ?? id);

export function datasetLabel(summary) {
  if (summary.datasetName === 'timlmembench-zh-replay') return 'TimlMemBench 中文';
  if (summary.datasetName) return summary.datasetName;
  if (summary.protocol === 'longmemeval-single-turn') return 'LongMemEval';
  const name = summary.dataset?.split(/[\\/]/u).at(-1);
  if (name === 'long-replay.jsonl') return '内置长对话';
  if (name === 'lifecycle.jsonl') return '中文记忆诊断';
  if (name === 'cases.jsonl') return '内置中文用例';
  return name || '多轮评测';
}

export function peakInput(group) {
  const peaks = (group.replay?.byCompaction ?? []).map(row => row.peakConversationInputTokens).filter(Number.isFinite);
  return peaks.length ? Math.max(...peaks) : null;
}

export function compactionLabel(summary) {
  if (summary.harness === '未使用') return '未运行压缩';
  if (summary.protocol === 'longmemeval-single-turn') return '';
  if (summary.compactionThreshold) return '额外压缩阈值 ' + summary.compactionThreshold / 1024 + 'K Token';
  if (summary.compaction === 'fixed') return '指定评分点前强制压缩';
  return summary.compaction === 'natural' ? '仅用原生压缩策略' : '';
}

export function replayLabel(summary) {
  if (summary.protocol === 'longmemeval-single-turn') return '历史预载 · 单轮问答';
  const source = { recorded: '原角色回放', live: '实时对话' }[summary.historicalAssistant] || '多轮对话';
  return [source, summary.probePlan?.mode === 'delayed' ? '分会话延时复测'
    : summary.probePlan?.mode.startsWith('cross-') ? '同题跨距离 · 每题每档独立会话' : '段内连续提问',
    compactionLabel(summary)].filter(Boolean).join(' · ');
}

export function coverage(summary) {
  if (summary.protocol === 'longmemeval-single-turn') return '每题单独预载历史，无法衡量连续对话中的压缩效果。';
  if (summary.groups.some(g => !Number.isFinite(g.compressedQuestions))) return '缺少压缩记录，无法判断压缩后的记忆表现。';
  const count = key => summary.groups.reduce((n, group) => n + (group[key] ?? 0), 0);
  const compressed = count('compressedQuestions');
  const covered = count('coveredQuestions');
  const group = summary.groups.length === 1 ? summary.groups[0] : null;
  const window = group?.replay?.contextWindow;
  const peak = group && peakInput(group);
  const usage = window && Number.isFinite(peak)
    ? '单次输入峰值 ' + peak.toLocaleString('zh-CN') + ' / ' + window.toLocaleString('zh-CN')
      + ' Token（' + (peak / window * 100).toFixed(1) + '%）。' : '';
  const measured = summary.groups.map(g => g.replay?.pressure);
  const threshold = summary.compactionThreshold && measured.every(Boolean)
    ? '轮前估算峰值 ' + Math.max(...measured.map(p => p.peak)).toLocaleString('zh-CN')
      + ' Token，达到额外阈值 ' + measured.reduce((n, p) => n + p.triggers, 0) + ' 次。' : '';
  const observed = threshold + (summary.groups.every(g => Number.isInteger(g.replay?.compactionCount))
    ? '共记录到 ' + summary.groups.reduce((n, g) => n + g.replay.compactionCount, 0) + ' 次压缩。' : '');
  if (!compressed) return usage + observed + '没有压缩后作答的题目。可增加历史轮数，再检查压缩后的记忆保持。';
  return usage + observed + '压缩后作答 ' + compressed + ' 题次，全部证据已被压缩的记忆题有 ' + covered + ' 题次。'
    + (covered ? (summary.groups.length > 1 ? '优先比较各组证据均被压缩的同题。' : '可在回答质量中查看这些题的答对率。') : '尚无法验证原文证据被压缩后的召回。');
}
