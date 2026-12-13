import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { reviewedQuestions, m01Prefix1811 } from './reviewed-chat.mjs';

const read = name => JSON.parse(readFileSync(new URL('./reviewed/' + name + '.json', import.meta.url), 'utf8'));
const index = read('index');
const banks = read('questions');

// Round numbers always refer to the unprobed user history. Some events have a
// fixed cutoff because a later message changes the state again.
export function reviewedPaper(history, target) {
  const original = reviewedQuestions(history, target);
  if (original) return original;
  const hash = createHash('sha256').update(JSON.stringify(history.map(t => t.text))).digest('hex');
  if (!index[hash]) return;
  const { bank: name, take, prefix: prefixLength } = index[hash];
  const n = history.length;
  // Reuse the original M01 items only when the entire reviewed prefix matches.
  // The shorter cut ends before two questions, including a late correction.
  const prefix = prefixLength === 1811 ? m01Prefix1811() :
    prefixLength ? reviewedQuestions(history.slice(0,prefixLength), 50) : [];
  if (!prefix || take > banks[name].length) throw new Error('复核题库配置错误 ' + name);
  const start = prefix.at(-1)?.after ?? 0;
  const questions = banks[name].slice(0,take).map(([evidence, prompt, answer, stale, cutoff, kind], i, rows) => {
    const last = Math.max(...evidence);
    const scheduled = start + Math.ceil((n - start) * (i + 1) / rows.length);
    const gap = Math.min(100, Math.floor(n / 12));
    const after = cutoff ?? Math.min(n, Math.max(last + gap, scheduled));
    if (!evidence.length || evidence.some(t => !Number.isInteger(t) || t < 1 || t > after)
        || !Number.isInteger(after) || after > n) throw new Error('题库证据越界 ' + name + '/' + (i+1));
    const abstention = ['未提供','Not provided'].includes(answer);
    const category = kind ?? (abstention ? '无依据拒答' : stale ? '状态更新' :
      evidence.length > 1 ? '跨轮关联' : '历史事实');
    const required = abstention ? ['没有提供所问信息，不能从关联事实推断或编造。'] :
      [answer, '各个事实及其对应关系均需正确，允许等义表达和等值单位。'];
    const suffix = /[\u4e00-\u9fff]/u.test(prompt)
      ? '以我之前说过的为准，信息不够就答“未提供”。'
      : ' Use only my earlier messages. If unspecified, answer “Not provided”.';
    return { category, after, evidence, text: prompt + suffix, expected: [answer], reviewed: true,
      criteria: { required }, abstention, ...(stale ? { stale: [stale] } : {}) };
  }).concat(prefix).sort((a,b) => a.after - b.after);
  const count = Math.min(target, questions.length);
  return Array.from({ length: count }, (_,i) => questions[Math.ceil((i+1)*questions.length/count)-1]);
}
