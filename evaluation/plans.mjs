export const crossItems = 3;
export const isCrossMode = mode => mode === 'cross-semantic' || mode === 'cross-scheduled';
export const thresholds = [32768, 65536, 131072];

export function compactionThreshold(value) {
  if (value === undefined) return undefined;
  const tokens = thresholds.find(n => value === n || value === String(n));
  if (!tokens) throw new Error('自动压缩触发阈值仅支持 32K、64K 或 128K Token。');
  return tokens;
}

// Shared by the form, API and CLI. Every distance counts user/assistant exchanges.
export function makePlan(mode, count, interval, custom) {
  if (!mode || mode === 'original') return undefined;
  if (mode === 'paper') {
    if (count != null && (!Number.isInteger(count) || count < 1 || count > 500)) throw new Error('每段试卷须为 1–500 题');
    if (custom || interval != null) throw new Error('原文试卷不能同时指定固定距离');
    return { mode, count: count ?? null, version: 6 };
  }
  if (!isCrossMode(mode) && !['scheduled', 'semantic', 'delayed'].includes(mode)) throw new Error('未知记忆测试方案');
  const start = mode === 'delayed' ? 0 : 1;
  let distances;
  if (custom) {
    if (typeof custom !== 'string' || !/^\s*\d+(?:\s*[,，]\s*\d+)*\s*$/u.test(custom)) {
      throw new Error('请用逗号分隔整数轮数。');
    }
    distances = custom.split(/[,，]/u).map(Number);
  } else {
    if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error('评分点数量须为 1–50 的整数');
    if (!Number.isInteger(interval) || interval < 1) throw new Error('间隔须为正整数');
    distances = Array.from({ length: count }, (_, i) => (i + start) * interval);
  }
  if (distances.length > 50 || distances.some((d, i) => !Number.isSafeInteger(d) || d < start
    || d > 20000 || (i && distances[i - 1] >= d))) {
    throw new Error('最多 50 个评分点，轮数须递增且在 ' + start + '–20000 之间。');
  }
  if (isCrossMode(mode) && distances.length < 2) throw new Error('同题对照至少需要两个距离档位。');
  return { mode, distances, version: 1 };
}

// The first turn registers the facts. Each question also takes up one turn.
export function fullHistoryDistances(lengths, count, cross = false) {
  if (!lengths?.length || !lengths.every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('请先选择有历史轮数的会话。');
  }
  if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error('评分点数量须为 1–50 的整数');
  const longest = Math.max(...lengths);
  if (cross) {
    if (count > longest + 1) throw new Error('历史太短，请减少距离档数。');
    return Array.from({ length: count }, (_, i) => Math.ceil((longest + 1) * (i + 1) / count)).join(',');
  }
  return Array.from({ length: count }, (_, i) => Math.round(longest * (i + 1) / count) + i + 1).join(',');
}

// Very short histories cannot yield ten independent source locations.
export function paperSize(rounds) {
  if (rounds < 60) return Math.max(1, Math.floor(rounds / 5));
  if (rounds <= 120) return 10;
  if (rounds <= 500) return 20;
  if (rounds <= 2000) return 50;
  if (rounds <= 5000) return 100;
  if (rounds <= 7100) return 140;
  return Math.min(500, Math.ceil(rounds / 50));
}

export function judgeId(input) {
  if (!input) return undefined;
  if (typeof input !== 'string' || !/^[\w.-]+(?:\/[\w.:-]+)*$/u.test(input) || input.length > 180) {
    throw new Error('裁判模型请填写模型 ID 或 服务商/模型 ID');
  }
  return input;
}
