import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, unlink, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { paperSize } from './plans.mjs';
import { generateQuestions } from './questions.mjs';
import { reviewedPaper } from './reviewed.mjs';
import { adaptTiml, mrcrPaper } from './reviewed-adapters.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const serialize = data => JSON.stringify(data, null, 2) + '\n';
const hashOf = data => digest(serialize(data));

function source(test, single) {
  if (single) return test.history.flatMap(({ id, originalId, messages }) =>
    messages.flatMap((m, i) => m.role === 'user' ? [{ text: m.content,
      location: { session: id, originalId, seq: i + 1 } }] : []));
  // In LongDS all messages are tasks. Keep the user requests and drop their answer keys.
  return test.turns.flatMap(({ check, ...turn }, index) =>
    check && !test.id.startsWith('longds-') ? [] : [{ ...turn, original: index + 1 }]);
}

// Timl has grounded probes at specific cutoffs, including omissions that cannot
// be inferred reliably by looking for numbers in just one message.
function timlQuestions(test, history, limit) {
  const index = new Map(history.map((row,i) => [row.original, i+1]));
  const questions = [];
  let after = 0;
  for (const { text, check } of test.turns) {
    if (!check) { after++; continue; }
    const evidence = check.evidenceTurns.map(t => index.get(t));
    if (!evidence.length || evidence.some(t => !t || t > after)) continue;
    const { expected, category, abstention, stale, staleMatch, sourceId, sourceSplit } = check;
    questions.push({ text, expected, category, after, evidence, abstention, stale, staleMatch,
      annotatedId: sourceId, sourceSplit });
  }
  return questions.slice(0, limit).map(adaptTiml);
}

function mrcrPartitions(cases, histories) {
  const groups = new Map();
  const partitions = [];
  cases.forEach((test,i) => {
    if (!test.id.startsWith('mrcr-')) return;
    const hash = hashOf(histories[i].map(({ text, assistant }) => [text, assistant]));
    if (!groups.has(hash)) groups.set(hash, []);
    groups.get(hash).push(i);
  });
  for (const group of groups.values()) {
    group.forEach((i,index) => { partitions[i] = { index, size: group.length }; });
  }
  return partitions;
}

function section(test, history, single, count, timl, partition) {
  const seed = Number.parseInt(digest(test.id).slice(0,8),16);
  const target = count ?? paperSize(history.length);
  const labelled = timl ? timlQuestions(test, history, target) : [];
  const remaining = target - labelled.length;
  let supplemental = [];
  if (remaining > 0) {
    if (timl) supplemental = reviewedPaper(history, remaining) ?? [];
    else if (partition) supplemental = mrcrPaper(history, remaining, partition) ?? generateQuestions(history,remaining,seed);
    else supplemental = generateQuestions(history, remaining, seed);
  }
  const selected = [...labelled, ...supplemental].sort((a,b) => a.after - b.after);
  if (!selected.length) throw new Error(test.id + ' 没有足够的非重复用户原文，请选择原题模式或其他会话。');
  const questions = selected.map(({ after, evidence, ...q }, i) => {
    const id = test.id + '-q' + (i + 1);
    const origin = q.origin ?? (q.reviewed ? '原文复核' : q.annotatedId ? '数据集标注' : '自动抽取');
    return { id, ...q, origin, after, turn: single ? 1 : after + i + 1,
      evidence: evidence.map(pos => {
        const row = history[pos - 1];
        return single ? { ...row.location, historyTurn: pos } : {
          originalTurn: row.original, historyTurn: pos,
          replayTurn: pos + selected.slice(0,i).filter(prior => prior.after < pos).length,
        };
      }) };
  });
  return { id: test.id, history: history.length, requested: count ?? paperSize(history.length), questions };
}

function applySection(test, history, section, single) {
  if (!history.length || test.id !== section.id || section.history !== history.length) throw new Error('试卷对应的会话已更改。');
  if (single) return section.questions.map(q => {
    const end = history[q.after - 1].location;
    const at = test.history.findIndex(s => s.id === end.session);
    // No later sessions or messages are visible to a single-turn question.
    const prefix = test.history.slice(0, at + 1);
    prefix[at] = { ...prefix[at], messages: prefix[at].messages.slice(0, end.seq) };
    return { ...test, id: q.id, questionId: q.id, questionDate: undefined, question: q.text,
      expected: q.expected, category: q.category, history: prefix, abstention: !!q.abstention,
      scoring: q.scoring, needsMemory: !q.abstention, paperOrigin: q.origin, criteria: q.criteria,
      scoringEvidence: q.evidence.map(e => history[e.historyTurn - 1].text),
      evidence: q.evidence.map(({ historyTurn, ...location }) => location) };
  });
  const turns = [];
  let next = 0;
  for (const [index, { original, ...turn }] of history.entries()) {
    turns.push(turn);
    while (section.questions[next]?.after === index + 1) {
      const q = section.questions[next++];
      const evidenceTurns = q.evidence.map(e => e.replayTurn);
      if (q.turn !== turns.length + 1 || evidenceTurns.some(t => t >= q.turn || !turns[t-1] || turns[t-1].check)) {
        throw new Error('试卷证据位置错误 ' + q.id);
      }
      turns.push({ text: q.text, check: { sourceId: q.id, category: q.category,
        scoring: q.scoring, expected: q.expected, abstention: !!q.abstention, needsMemory: !q.abstention,
        paperOrigin: q.origin, sourceSplit: q.sourceSplit, stale: q.stale, staleMatch: q.staleMatch,
        currentState: !!q.stale?.length, evidenceTurns, criteria: q.criteria, compact: q.abstention ? false : undefined } });
    }
  }
  if (next !== section.questions.length) throw new Error('试卷中存在超出历史范围的问题。');
  return [{ ...test, turns, legacy: false, background: history.length }];
}

// Publish one immutable, content-checked paper even when two Windows clients prepare it at once.
async function cacheFile(path, generate) {
  try { return await readFile(path, 'utf8'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const text = generate();
  const dir = dirname(path);
  const temp = dir + '.' + randomUUID() + '.tmp';
  const file = join(temp, 'paper.json');
  await mkdir(temp, { mode: 0o700 });
  let moved = false;
  try {
    await writeFile(file, text, { flag: 'wx', mode: 0o600 });
    if (await readFile(file, 'utf8') !== text) throw new Error('临时试卷写入校验失败');
    try {
      // Renaming a directory cannot replace another client's nonempty paper directory.
      await rename(temp, dir);
      moved = true;
      return text;
    } catch (error) {
      return await readFile(path, 'utf8').catch(() => { throw error; });
    }
  } finally {
    if (!moved) {
      await unlink(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
      await rmdir(temp);
    }
  }
}

export async function preparePaper(baseCases, { probePlan, longmemeval, timlmembench, historyMode, paperRoot, paperId }, datasetSha256) {
  const single = !!longmemeval;
  const histories = baseCases.map(t => source(t, single));
  const partitions = mrcrPartitions(baseCases, histories);
  const planned = baseCases.map((test,i) =>
    section(test, histories[i], single, probePlan.count, timlmembench, partitions[i]));
  // Content changes must invalidate previews even within one generator release.
  const spec = { version: probePlan.version, questionsSha256: hashOf(planned), datasetSha256, ids: baseCases.map(t => t.id),
    format: single ? 'preloaded' : timlmembench ? 'timl' : 'replay', historyMode: historyMode ?? null, count: probePlan.count };
  const key = hashOf(spec);
  await mkdir(paperRoot, { recursive: true, mode: 0o700 });
  const path = join(paperRoot, key, 'paper.json');
  const text = await cacheFile(path, () => {
    const paper = { spec, sections: planned };
    return serialize({ id: hashOf(paper), ...paper });
  });
  const { id, ...paper } = JSON.parse(text);
  if (hashOf(paper.spec) !== key || hashOf(paper) !== id || (paperId && paperId !== id)
    || hashOf(paper.sections) !== spec.questionsSha256) throw new Error('试卷校验失败或预览已过期。请检查原文和试卷文件。');
  const cases = baseCases.flatMap((test,i) => applySection(test, histories[i], paper.sections[i], single));
  const questions = paper.sections.flatMap(s => s.questions);
  const counts = {}, origins = {};
  for (const q of questions) {
    counts[q.category] = (counts[q.category] ?? 0) + 1;
    origins[q.origin] = (origins[q.origin] ?? 0) + 1;
  }
  const info = { id, total: questions.length, requested: paper.sections.reduce((n,s) => n+s.requested,0),
    counts, origins, turns: single ? cases.length : cases.reduce((n,t) => n+t.turns.length,0) };
  return { text, info, path, cases, sections: paper.sections };
}

// A valid paper file alone does not prove the recorded trials actually used it.
export function verifyReplayRows(text, rows, variant, repeat) {
  const { sections } = JSON.parse(text);
  const planned = new Map(sections.flatMap(s => s.questions.map(q => [q.id, { conversationId: s.id, q }])));
  const seen = new Set();
  for (const row of rows) {
    const item = planned.get(row.sourceId);
    const key = row.repetition + '/' + row.sourceId;
    if (!item || row.variant !== variant || row.conversationId !== item.conversationId
      || !Number.isInteger(row.repetition) || row.repetition < 1 || row.repetition > repeat || seen.has(key)
      || row.turn !== item.q.turn || row.question !== item.q.text
      || JSON.stringify(row.expected) !== JSON.stringify(item.q.expected)
      || JSON.stringify(row.evidence?.map(e => e.turn)) !== JSON.stringify(item.q.evidence.map(e => e.replayTurn))) {
      throw new Error('逐题记录与已锁定试卷不一致，不能合并。');
    }
    seen.add(key);
  }
  if (seen.size !== planned.size * repeat) throw new Error('逐题记录缺失，不能合并。');
}

export async function verifiedCopy(directory, id) {
  const text = await readFile(join(directory, 'paper.json'), 'utf8');
  const { id: saved, ...paper } = JSON.parse(text);
  if (saved !== id || hashOf(paper) !== id) throw new Error('报告试卷校验失败，不能合并或重评。');
  return text;
}
