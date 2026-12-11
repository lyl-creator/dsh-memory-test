import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const TIML_REVISION = '447b195344a2feaf995176446379e60632831f94';
const base = 'https://raw.githubusercontent.com/lyirs/TimlMemBench/' + TIML_REVISION + '/data/timlmembench/zh/canonical/';
const checksums = {
  'sessions.jsonl': '53a6545cfcdcf6c14fc191662decb6455cbe1ea0f8f79c39801d07ffb8f6ea34',
  'questions.jsonl': 'a6835de49ee3338436a2b0fc7f5fc4c32da164d39e3157c6f5fd4f6912bfb961',
  'governance_cases_v1.jsonl': 'df1bc505a7f32d17ca75d916c965719b6fd3f6c356d69ab195129c93d0118daf',
  'splits.json': '8914253c3fe7593d170febbc20bb704b3c5e67972af61f85b84b3f5c619111c4',
};
const minimumHistory = 30;
const jsonl = contents => contents.trim().split(/\r?\n/u).map(line => JSON.parse(line));
const nonEmpty = value => typeof value === 'string' && value.trim();
const answers = values => [...new Set(values.filter(nonEmpty))];
const types = {
  knowledge_update: '槽位更正', current_state: '槽位更正', temporal_reasoning: '时间推理',
  abstention: '无证据拒答', information_extraction: '信息抽取与指代',
};

async function readAsset(directory, [name, checksum]) {
  const target = join(directory, name);
  let contents;
  try {
    contents = await readFile(target);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const downloaded = contents === undefined;
  if (downloaded) {
    let response;
    try {
      response = await fetch(base + name, { signal: AbortSignal.timeout(90000) });
    } catch {
      throw new Error('下载 TimlMemBench 失败，请检查 GitHub 网络或将官方文件保存到 ' + directory);
    }
    if (!response.ok) throw new Error('TimlMemBench 下载失败 (' + response.status + ') ' + name);
    contents = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(contents).digest('hex') !== checksum) {
    throw new Error('TimlMemBench 文件校验不匹配，请将文件移出缓存后重试。' + target);
  }
  if (downloaded) {
    const temporary = target + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, contents);
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  return contents.toString('utf8');
}

export async function loadTimlReplay(directory) {
  await mkdir(directory, { recursive: true });
  const [sessions, questions, governance, splits] = await Promise.all(Object.entries(checksums)
    .map(entry => readAsset(directory, entry)));
  return convertTimlReplay(jsonl(sessions), jsonl(questions), jsonl(governance), JSON.parse(splits))
    .map(item => JSON.stringify(item)).join('\n') + '\n';
}

export function convertTimlReplay(sessions, questions, governance, splits) {
  const dev = new Set(splits.dev);
  const train = new Set(splits.train);
  const historical = new Set(questions.filter(row => row.question_type === 'temporal_reasoning' && train.has(row.question_id))
    .map(row => row.world_id));
  const selectedQuestions = questions.filter(row => dev.has(row.question_id)
    || (historical.has(row.world_id) && train.has(row.question_id)));
  const worlds = new Map([...new Set(selectedQuestions.map(question => question.world_id))].map(id => [id, []]));
  for (const session of sessions) worlds.get(session.world_id)?.push(session);
  const cases = [];
  for (const [world, timeline] of worlds) {
    timeline.sort((left, right) => Date.parse(left.started_at) - Date.parse(right.started_at)
      || left.session_id.localeCompare(right.session_id));
    const history = timeline.flatMap(session => session.turns.map(turn => ({
      ...turn, session: session.session_id,
    }))).filter(turn => nonEmpty(turn.text));
    const positions = new Map(history.map((turn, index) => [turn.turn_id, index + 1]));
    const lastBySession = new Map(history.map((turn, index) => [turn.session, index + 1]));
    const candidates = [];
    for (const question of selectedQuestions.filter(item => item.world_id === world)) {
      if (!Object.hasOwn(types, question.question_type)) continue;
      const stop = lastBySession.get(question.source_session_window?.end_session_id);
      candidates.push({
        id: question.question_id, split: dev.has(question.question_id) ? 'dev' : 'train', stop, category: types[question.question_type], prompt: question.prompt,
        expected: answers([question.expected_answer, ...question.acceptable_answers]),
        evidence: question.evidence_turn_ids, abstain: question.unanswerable,
      });
    }
    for (const item of governance.filter(row => row.sample_id === world && row.case_type === 'supersede_correctness')) {
      const evidence = item.operation_turn_ids;
      const stop = Math.max(...[...item.setup_turn_ids, ...evidence].map(id => positions.get(id) ?? Infinity));
      const stale = answers(item.forbidden_answer_spans).filter(span => !item.expected_answer.includes(span));
      if (!stale.length) continue;
      candidates.push({
        id: item.case_id, split: historical.has(world) ? 'train' : 'dev', stop, category: '槽位更正', prompt: item.query, expected: answers([item.expected_answer]), evidence, stale,
      });
    }
    const eligible = candidates.filter(item => Number.isFinite(item.stop) && item.stop >= minimumHistory
      && item.expected.length && nonEmpty(item.prompt) && (item.abstain || item.evidence.length)
      && item.evidence.every(id => positions.get(id) <= item.stop));
    if (historical.has(world) && !eligible.some(item => item.category === '时间推理')) continue;
    // Keep one probe per category for each timeline. A labelled supersession
    // takes priority so the same sample also supplies a stale-value denominator.
    const groups = new Map();
    for (const item of eligible.sort((a, b) => Number(Boolean(b.stale)) - Number(Boolean(a.stale))
      || a.stop - b.stop || a.id.localeCompare(b.id))) {
      if (!groups.has(item.category)) groups.set(item.category, item);
    }
    if (!groups.size) continue;

    const selected = [...groups.values()].sort((a, b) => a.stop - b.stop || a.id.localeCompare(b.id));
    const actualTurns = new Map();
    const turns = [];
    for (const [index, turn] of history.entries()) {
      const position = index + 1;
      turns.push('请记住一条历史对话记录，并只回复「已收到」。\n'
        + (turn.timestamp ? turn.timestamp.slice(0, 10) + ' ' : '') + turn.speaker_id + '说：\n' + turn.text);
      actualTurns.set(turn.turn_id, turns.length);
      for (const item of selected.filter(candidate => candidate.stop === position)) {
        turns.push({
          text: item.prompt + '\n请根据先前的历史对话记录，用一句简短的话直接回答。',
          check: { sourceId: item.id, sourceSplit: item.split, category: item.category, expected: item.expected,
            evidenceTurns: [...new Set(item.evidence.map(id => actualTurns.get(id)))], needsMemory: !item.abstain, abstention: item.abstain === true,
            ...(item.stale ? { currentState: true, stale: item.stale, staleMatch: 'span' } : {}),
          },
        });
      }
      if (position === selected.at(-1).stop) break;
    }
    cases.push({ id: 'timl-zh-' + world.toLowerCase().replace(/[^a-z0-9]+/gu, '-'), category: 'TimlMemBench 中文', turns });
  }
  return cases.sort((a, b) => {
    const priority = item => item.turns.filter(turn => turn.check).length
      + Number(item.turns.some(turn => turn.check?.currentState));
    return priority(b) - priority(a) || a.id.localeCompare(b.id);
  });
}
