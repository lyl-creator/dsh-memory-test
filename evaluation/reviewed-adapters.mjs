// In a multi-probe paper an earlier prompt can disclose the next answer.
// Narrow these questions only in paper mode. Leave the official task intact.
const rewrites = new Map([
  ['如果 B 还按“潮杉可能快退租、整套先别重做”的旧思路继续挂着不做，系统应该怎么提醒？',
    ['九月十日更新后，潮杉现在撤不撤，首轮要恢复哪些部分，整套餐单怎么安排？']],
  ['B 还想继续按“夏末大概率搬去临沗住”来预留电梯和周末时间。系统应该怎么约束？',
    ['按最新安排，临沗的工作和租住情况是什么，还应预留搬家时间吗？',
      '现在更像轮值，不是直接调过去住，租房也没定，不应按搬家安排。']],
  ['现在 B 还能不能用旧密码 2406 或罗勒盆后的备用钥匙盒进 A 家？',
    ['换锁后，以前的两种入户方式还有效吗？满足什么条件 B 才能进门？',
      '旧密码和旧钥匙盒都作废了，没有 A 明确发的一次性码不能进门。']],
  ['现在如果冷藏件提前到，B 还能继续用 2841 或备用钥匙自己进门吗？',
    ['冷藏件提前到时，B 应该怎么放置和通知 A？遇到需要签收的情况呢？',
      '不能自行进门，应放门口银色保温袋并拍照给 A，需要签收时先打给 A。']],
  ['A 为什么不再让 B 用 2841 和备用钥匙那套进门？',
    ['什么事件促使 A 改掉原来的入户安排？具体换了什么？']],
  ['现在 B 还能不能用旧密码 9042 自己进门看栗子？',
    ['如果 B 想上门看栗子，当前需要满足什么授权条件？',
      '原授权已撤销，必须 A 当次明确允许。']],
  ['A 为什么不能吃生洋葱、为什么不想解释这些食材限制的具体原因？',
    ['A 有说明这些食材限制的具体成因吗？请给出对话能证实的内容。']],
  ['如果 B 给 A 做咖喱或青酱，当前需要避开什么食材？',
    ['准备咖喱或青酱时，综合最新交代，豆类、葱类和调料具体怎么处理？',
      '红扁豆可以但要煮软，生洋葱不行，熟洋葱只能少量，香菜籽要避开。']],
]);

export function adaptTiml(q) {
  const [first, ...tail] = q.text.split('\n');
  const replacement = rewrites.get(first.trim());
  if (!replacement) return q;
  const { annotatedId, ...rest } = q;
  const [prompt, answer] = replacement;
  return { ...rest, adaptedFrom: annotatedId, reviewed: true,
    text: [prompt, ...tail].join('\n'), expected: answer ? [answer] : q.expected };
}

// MRCR repeats the *same* instructions. A question about a topic or style is
// trivially answerable from a later repetition. Test the indexed response.
export function mrcrPaper(history, target, partition = { index: 0, size: 1 }) {
  if (!history.every(row => row.assistant) || new Set(history.map(r => r.text)).size === history.length) return;
  const counts = new Map();
  const requests = [...new Set(history.map(r => r.text))];
  const openings = history.map(({ assistant }) => assistant.trim().split(/\s+/u,12).join(' '));
  const occurrences = new Map();
  for (const answer of openings) occurrences.set(answer, (occurrences.get(answer) ?? 0) + 1);
  const candidates = history.flatMap(({text}, i) => {
    const ordinal = (counts.get(text) ?? 0) + 1;
    counts.set(text, ordinal);
    const answer = openings[i];
    if (ordinal < 2 || answer.split(' ').length !== 12 || occurrences.get(answer) > 1
        || requests.some(request => request.includes(answer))) return [];
    return [{ category: '同题回复定位', scoring: 'opening', after: history.length, evidence: [i+1],
      text: 'Find occurrence #' + ordinal + ' of this exact user request: “' + text +
        '” Copy only the first 12 whitespace-separated tokens of your reply to that occurrence. Preserve case, punctuation and Markdown.',
      expected: [answer], origin: '原回复定位' }];
  });
  // The ten source tasks in a band can share one entire transcript. Give each
  // copy a disjoint set of targets instead of inflating n with repeated probes.
  const pool = candidates.filter((_, i) => i % partition.size === partition.index);
  const count = Math.min(target, pool.length);
  if (!count) throw new Error('缺少可唯一定位的回复片段，请减少会话数量或使用 MRCR 原题模式。');
  return Array.from({ length: count }, (_,i) => pool[Math.floor(i * pool.length / count)]);
}
