import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { observeProbe, summarizeCalls, summary, decaySeries } from './metrics.mjs';
import { fullHistoryDistances, makePlan, paperSize } from './plans.mjs';
import { preparePaper, verifiedCopy, verifyReplayRows } from './paper.mjs';
import { generateQuestions } from './questions.mjs';
import { planCases } from './probes.mjs';
import { independentJudge } from './judge.mjs';
import { gradeLocally, scoringVersion } from './scoring.mjs';
import { readCases, expandCases, readingForCheck } from './run.mjs';
import { compareWebRuns } from './web-compare.mjs';

test('matched projects at independent distances share the registry and never leak earlier probes', () => {
  const sample = [{ id:'chat-test', turns:[{text:'背景',assistant:'收到'}, {text:'原题',check:{needsMemory:true}}] }];
  for (const mode of ['cross-semantic','cross-scheduled']) {
    assert.throws(() => makePlan(mode,1,10), /至少/);
    const plan = makePlan(mode,null,null,'1,2,5');
    const runs = planCases(sample,plan);
    assert.equal(new Set(runs.map(r=>r.id)).size,9);
    assert.deepEqual(runs,planCases(sample,plan));
    assert.notEqual(runs[0].turns[0].text,planCases(sample,plan,2)[0].turns[0].text);
    assert.equal(new Set(runs.map(r=>r.turns.at(-1).text)).size,3);
    for (const [i,r] of runs.entries()) {
      const d = plan.distances[Math.floor(i/3)];
      assert.equal(r.turns.length,d+1);
      assert.equal(r.padding,Math.max(0,d-2));
      assert.equal(r.background,Math.min(1,d-1));
      assert.deepEqual(r.turns.slice(0,d),runs.at(-1).turns.slice(0,d));
      assert.ok(r.turns.slice(0,d).every(t=>t.assistant && !t.check && t.text !== '原题'));
      assert.deepEqual(r.turns.at(-1),runs[i%3].turns.at(-1));
      assert.deepEqual(r.turns.at(-1).check.evidenceTurns,[1]);
      assert.equal(r.turns.at(-1).check.scoring,mode === 'cross-scheduled' ? 'code' : undefined);
    }
  }
  assert.equal(fullHistoryDistances([112],4,true),'29,57,85,113');
  assert.throws(()=>fullHistoryDistances([1],3,true));
});

test('paper scale, deterministic selection, no fabricated extra questions for duplicate histories', () => {
  assert.deepEqual([112,500,2000,5000,7000].map(paperSize), [10,20,50,100,140]);
  for (const n of [0, -1, 1.2, 501]) assert.throws(() => makePlan('paper',n));
  assert.throws(() => makePlan('paper',10,2));
  assert.throws(() => makePlan('paper',10,undefined,'1,2'));
  const repeated = Array(300).fill({ text: '青禾项目的预算是720元。' });
  assert.equal(generateQuestions(repeated, 200).length, 1);
  const rows = Array.from({length:112}, (_,i) => ({
    text: '项目P' + (100+i) + '的预算' + (i%3 ? '是' : '改成') + (3210+i) + '元。' }));
  const questions = generateQuestions(rows);
  assert.equal(questions.length,10);
  assert.ok(new Set(questions.map(q=>q.category)).size >= 3);
  assert.deepEqual(questions, generateQuestions(rows));
  assert.equal(questions.at(-1).after,112);
  assert.ok(questions.some(q=>q.category === '信息更新'));
  assert.equal(generateQuestions(rows, 7).length,7);
});

test('paper is saved once across concurrent groups, reindexes evidence and rejects changes', async t => {
  const paperRoot = await mkdtemp(join(tmpdir(), 'dsh-paper-'));
  t.after(() => rm(paperRoot, {recursive:true, force:true}));
  const turns = Array.from({length:40}, (_,i)=>({text:'My research sample ID P' + i + ' had a weight of ' + (300+i) + 'kg.', assistant:'hidden assistant'}));
  turns.splice(8,0,{text:'original exam question',check:{expected:['secret reference']}});
  const input = [{id:'fixture',turns}];
  const config = {paperRoot, probePlan:makePlan('paper',8)};
  const [paper,b,c] = await Promise.all(['native','float','full'].map(webGroup =>
    preparePaper(input, {...config,webGroup},'fixed')));
  assert.equal(paper.text,b.text);
  assert.equal(b.text,c.text);
  assert.doesNotMatch(paper.text,/hidden assistant|secret reference|original exam question/u);
  assert.equal(paper.info.total,8);
  const replay=paper.cases[0].turns;
  assert.equal(replay.length,48);
  for(const q of paper.sections[0].questions) {
    assert.equal(replay[q.turn-1].text,q.text);
    assert.deepEqual(replay[q.turn-1].check.expected,q.expected);
    for (const e of q.evidence) {
      assert.ok(e.replayTurn < q.turn && e.historyTurn <= q.after);
      assert.equal(replay[e.replayTurn-1].text,turns[e.originalTurn-1].text);
    }
  }
  const rows = paper.sections[0].questions.map(q => ({
    conversationId: 'fixture', variant: 'full', repetition: 1, sourceId: q.id, turn: q.turn,
    question: q.text, expected: q.expected, evidence: q.evidence.map(e => ({turn: e.replayTurn})),
  }));
  verifyReplayRows(paper.text, rows, 'full', 1);
  for (const edit of [{question:'different'}, {expected:['different']}, {evidence:[]}, rows[1]]) {
    assert.throws(() => verifyReplayRows(paper.text, [{...rows[0], ...edit}, ...rows.slice(1)], 'full', 1), /不一致/u);
  }
  assert.throws(() => verifyReplayRows(paper.text, rows, 'full', 2), /缺失/u);
  assert.equal((await preparePaper(input,{...config,paperId:paper.info.id},'fixed')).text,paper.text);
  await assert.rejects(preparePaper(input,{...config,paperId:paper.info.id},'new-data'),/校验/u);
  await writeFile(paper.path,paper.text.replace('research','tampered'));
  await assert.rejects(preparePaper(input,config,'fixed'),/校验/u);
  await writeFile(join(paperRoot,'paper.json'),paper.text);
  await assert.rejects(verifiedCopy(paperRoot,b.info.id.slice(1)),/校验/u);
});

test('MRCR draws only from requests and LongDS reuses task prompts without answer keys', async t => {
  const paperRoot = await mkdtemp(join(tmpdir(), 'dsh-adapters-'));
  t.after(() => rm(paperRoot, {recursive:true,force:true}));
  const turns = Array.from({length:30}, (_,i) => ({text: 'Find the ratings for movies released in ' + (1980+i) + ' by director P' + i + '.'}));
  const check = {expected:['private key']};
  const input = [{ id:'mrcr-1', turns:[...turns.map(r => ({...r, assistant:'recorded answer'})), {text:'repeat this',check}] },
    { id:'longds-netflix-task2', turns:turns.map(r => ({...r,check})), assets:['netflix_titles.csv'] }];
  const result = await preparePaper(input, {paperRoot,probePlan:makePlan('paper',4)}, 'adapters');
  assert.doesNotMatch(result.text, /private key|recorded answer|repeat this/u);
  for (const testCase of result.cases) {
    assert.equal(testCase.turns.length,34);
    assert.equal(testCase.turns.filter(r=>r.check).length,4);
  }
  assert.equal(result.cases[0].turns[0].assistant,'recorded answer');
  assert.deepEqual(result.cases[1].assets, input[1].assets);
});

test('LongMemEval paper isolates each prefix and preserves original session and message indices', async t => {
  const paperRoot = await mkdtemp(join(tmpdir(), 'dsh-lme-paper-'));
  t.after(() => rm(paperRoot, {recursive:true,force:true}));
  const sessions = ['a','b'].map((id,i)=>({ id, originalId:'session-'+id, messages:[
    { role:'assistant',content:'not a source' }, { role:'user',content:'第'+i+'个项目的总预算是'+(720+i)+'元。' } ] }));
  const run = await preparePaper([{id:'lme',history:sessions}],{paperRoot, longmemeval:true,
    probePlan:makePlan('paper',2)},'lme');
  assert.equal(run.cases.length,2);
  assert.equal(run.cases[0].history.length,1);
  assert.equal(run.cases[1].evidence[0].originalId,'session-b');
  assert.equal(run.cases[1].evidence[0].seq,2);
});

const evidence = [{ session: 'first', seq: 1, turn: 1 }];
const variants = [{ id: 'float' }, { id: 'full' }];
const tokens = summarizeCalls([{ purpose: 'conversation', usage: { inputTokens: 11, outputTokens: 4 } }]);
const point = (variant, caseId, fields = {}) => ({
  variant, caseId, conversationId: 'session', repetition: 1, category: '更正', needsMemory: true,
  afterCompaction: true, compactedEvidence: 1, evidence, timing: { ttftMs: 50, turnMs: 100 },
  probe: { searched: null }, status: 'ok', correct: true, ...fields,
});

test('paper rejects false amounts, trivial calendar clues, filler and ambiguous alternatives', () => {
  const texts = ['这锅排骨我尝了两块，苦得我怀疑人生。', '我打车去上班十八，回来那趟直接给我跳三十一，四十九块钱就这么没了。',
    '对了想起来，晚晴生日3月8号，正好妇女节，好记。', '调酒师那茬千万别提，他们该担心了。',
    '价格是 18 还是 18.0？', '宽大概 82 或 83，我没有仔细量。',
    "I'm grateful for the support and insights that have guided me along the way."];
  assert.deepEqual(generateQuestions(texts.map(text=>({text})),10), []);
  const topic = generateQuestions([{ text:'Write me a poem about summer flowers.' }], 1);
  assert.deepEqual(topic[0].expected,['summer flowers']);
  assert.ok(!topic[0].text.includes('summer flowers'));
});

test('paper accepts equivalent units and dates and rejects reversed or incomplete pairs and obsolete states', () => {
  const grade = (answer, expected, fields={}) => gradeLocally({
    status:'ok', paperOrigin:'原文复核', question:'现在的目标是什么？', answer, expected:[expected], ...fields,
  });
  assert.ok(grade('四月十七','4月17日').correct);
  assert.ok(grade('4月17号','4月17日').correct);
  assert.ok(!grade('4月18号','4月17日').correct);
  assert.ok(grade('六千步','6000步').correct);
  assert.ok(grade('八千步','6000步',{testsStale:true,staleValues:['8000步']}).stale);
  assert.ok(!grade('不是六千步','6000步').correct);
  const pair = answer => grade(answer,'60元 / 40元',{category:'跨轮配对'});
  assert.ok(pair('六十元、四十元').correct);
  for (const answer of ['四十元 / 六十元','60元']) assert.equal(pair(answer).judgement.decision,'incorrect');
  assert.ok(!pair('60元 / 40元 / 80元').correct);
});

test('paper reports judged coverage separately from refusals and unreviewed extractions', () => {
  const rows = [{}, {correct:false}, {judgement:{decision:'review'}}, {needsMemory:false,abstentionExpected:true},
    {paperOrigin:'自动抽取',compactedEvidence:0}].map((fields,i)=>point('full',String(i),{paperOrigin:'原文复核',...fields}));
  const [g] = summary([{id:'full'}],rows).groups;
  assert.equal(g.paperBreakdown.length,3);
  assert.deepEqual(g.paperBreakdown[0], {origin:'原文复核',refusal:false,planned:3,judged:2,correct:1,accuracy:.5,covered:2,coveredAccuracy:.5});
  assert.equal(g.paperBreakdown[1].refusal,true);
  assert.equal(g.paperBreakdown[2].coveredAccuracy,null);
});

test('Timl anchors retain their original cutoff and stale answers when supplemented', async t => {
  const paperRoot = await mkdtemp(join(tmpdir(), 'dsh-timl-paper-'));
  t.after(()=>rm(paperRoot,{recursive:true,force:true}));
  const turns = [{text:'青禾项目的预算是600元。'}, {text:'青禾项目的预算改成700元。'},
    {text:'现在预算多少？',check:{sourceId:'label',category:'槽位更正',expected:['700元'],evidenceTurns:[2],
      needsMemory:true,currentState:true,stale:['600元'],staleMatch:'span'}}, {text:'明天去新的办公室报到。'}];
  const run = await preparePaper([{id:'test',turns}],{paperRoot,timlmembench:true,probePlan:makePlan('paper',1)},'t');
  assert.deepEqual(run.info.origins,{'数据集标注':1});
  const probe = run.cases[0].turns[2];
  assert.equal(probe.text,'现在预算多少？');
  assert.deepEqual(probe.check.evidenceTurns,[2]);
  assert.ok(probe.check.currentState);
  assert.deepEqual(probe.check.stale,['600元']);
});

test('full history distributes probes across all 1849 background turns and adapts to other scales', () => {
  const lengths = [1849, 1811];
  const plan = makePlan('semantic', 4, undefined, fullHistoryDistances(lengths, 4));
  assert.deepEqual(plan.distances, [463, 927, 1390, 1853]);
  const trials = planCases(lengths.map((n, i) => ({ id: 'chat-' + i,
    turns: Array.from({ length: n }, (_, j) => ({ text: String(j), assistant: 'reply' })) })), plan);
  for (const [i, run] of trials.entries()) {
    assert.equal(run.turns.length, 1854);
    assert.equal(run.background, lengths[i]);
    assert.equal(run.padding, 1849 - lengths[i]);
    assert.deepEqual(run.turns.flatMap((t, pos) => t.check ? [pos] : []), plan.distances);
  }
  assert.equal(fullHistoryDistances([112], 4), '29,58,87,116');
  assert.throws(() => fullHistoryDistances([], 4));
  assert.throws(() => fullHistoryDistances([1849], 51));
});

test('scheduled tests use distinct facts at exact distances and retain recorded history roles', () => {
  const source = { id: 'demo', turns: [{ text: 'hi', assistant: 'hello' },
    { text: 'Original?', check: { needsMemory: true, expected: ['secret'] } }] };
  const plan = makePlan('semantic', 4, 2);
  assert.deepEqual(plan.distances, [2, 4, 6, 8]);
  const [run] = planCases([source], plan);
  assert.deepEqual(run, planCases([source], plan)[0]);
  assert.notDeepEqual(run, planCases([source], plan, 2)[0]);
  assert.equal(run.turns.length, 9);
  assert.equal(run.background, 1);
  assert.equal(run.padding, 3);
  assert.ok(run.turns.filter(t => !t.check).every(t => t.assistant));
  assert.ok(!JSON.stringify(run).includes('secret'));
  const answers = new Set();
  for (const d of plan.distances) {
    const q = run.turns[d];
    assert.deepEqual(q.check.evidenceTurns, [1]);
    assert.ok(run.turns[0].text.includes(q.check.expected[0]));
    assert.ok(!q.text.includes(q.check.expected[0]));
    answers.add(q.check.expected[0]);
  }
  assert.equal(answers.size, 4);
  const [codes] = planCases([source], makePlan('scheduled', null, null, '1，5,10'));
  const { expected, scoring } = codes.turns[5].check;
  assert.ok(gradeLocally({ status: 'ok', scoring, expected, answer: expected[0].toLowerCase() }).correct);
  assert.ok(!gradeLocally({ status: 'ok', scoring, expected, answer: expected[0] + ' or something' }).correct);
  for (const bad of ['1,1', '0,5', '2,1', '1.5', '5,', '1,20001']) {
    assert.throws(() => makePlan('semantic', null, null, bad));
  }
});

test('delayed sessions stop at the original probe and do not include previous test replies', () => {
  const question = { text: 'Q', check: { needsMemory: true, evidenceTurns: [1], expected: ['X'] } };
  const source = { id: 'demo', turns: [{ text: 'X' }, question, { text: 'future' }] };
  const runs = planCases([source], makePlan('delayed', 3, 5));
  assert.deepEqual(runs.map(r => r.turns.length), [2, 7, 12]);
  assert.equal(new Set(runs.map(r => r.id)).size, 3);
  for (const run of runs) {
    assert.deepEqual(run.turns.at(-1), question);
    assert.ok(run.turns.slice(0, -1).every(t => !t.check && !t.assistant && t.text !== 'future'));
  }
  assert.equal(source.turns.length, 3);
  const control = { id: 'control', turns: [{ text: '2+2?', check: { needsMemory: false } }] };
  assert.deepEqual(planCases([control, source], makePlan('delayed', 3, 5)), runs);
  assert.throws(() => planCases([control], makePlan('delayed', 2, 1)), /没有可延时/u);
});

test('judges get the recorded reply only when it was part of the replay evidence', () => {
  const check = { evidenceTurns: [1], expected: ['blue'] };
  const history = [{ text: 'colour?', assistant: 'blue' }, { text: 'other', assistant: 'not evidence' }];
  const evidenceFor = () => readingForCheck(check, 'colour', 'what colour?', history).scoringEvidence;
  assert.deepEqual(evidenceFor(), [{ user: 'colour?', assistant: 'blue' }]);
  delete history[0].assistant;
  assert.deepEqual(evidenceFor(), ['colour?']);
});

test('cross-distance curves exclude an incomplete project at every distance in every group', () => {
  const ids = [{id:'native'},...variants];
  const rows = ids.flatMap(({id}) => [10,20].flatMap(d => ['p','q'].map(sourceId =>
    point(id, sourceId + d, { sourceId, recentDistance:d, correct:sourceId === 'p',
      status:id === 'float' && d === 20 && sourceId === 'q' ? 'error' : 'ok' }))));
  const curve = decaySeries(ids, rows, 'distance', [10,20]);
  assert.deepEqual(curve.map(p=>[p.n,p.planned,...p.scores.map(s=>s.accuracy)]),[[1,2,1,1,1],[1,2,1,1,1]]);
  assert.ok(decaySeries(ids, rows, 'distance', [10,20,30]).every(p=>p.n===0));
});

test('decay uses latest evidence and the same judged trials across A/B/C without imputing zero', () => {
  const ids = [{ id: 'native' }, ...variants];
  const rows = ids.flatMap(({ id }) => [
    point(id, 'a', { turn: 11, evidence: [{ turn: 1 }, { turn: 6 }], correct: id !== 'native' }),
    point(id, 'b', { turn: 6, judgement: { decision: id === 'float' ? 'review' : 'correct' } }),
    point(id, 'c', { turn: 9, status: id === 'native' ? 'error' : 'ok' }),
    point(id, 'd', { turn: 4, evidenceUnlocated: true, delay: 3 }),
    point(id, 'e', { turn: 12, needsMemory: false }),
  ]);
  const points = decaySeries(ids, rows);
  assert.deepEqual(points.map(p => [p.distance, p.n, p.planned]), [[5, 1, 2], [8, 0, 1]]);
  assert.deepEqual(points.map(p => p.scores.map(s => s.accuracy)), [[0, 1, 1], [null, null, null]]);
  assert.deepEqual(decaySeries(ids, rows, 'delay').map(p => p.distance), [3]);
  const repeated = decaySeries(ids, [...rows, ...rows.map(row => ({ ...row, repetition: 2 }))]);
  assert.equal(repeated[0].n, 2);
  assert.equal(repeated[0].sources, 1);
});

test('a designated judge never falls back to the tested model', async () => {
  let calls = 0;
  const route = selection => async () => {
    calls++;
    assert.equal(selection.model, 'other');
    return { answer: '{}', records: [{ type: 'call', purpose: 'conversation', provider: 'p', model: 'base' }] };
  };
  const self = independentJudge('p/base', ['p/base'], route);
  assert.ok((await self('hi')).judgeError);
  assert.equal(calls, 0);
  const wrong = independentJudge('other', ['p/base'], route);
  assert.ok((await wrong('hi')).judgeError);
  assert.ok((await wrong('again')).judgeError);
  assert.equal(calls, 1);
});

test('diagnostic probes have independent evidence and controlled interference shifts their markers', async () => {
  const tests = readCases(await readFile(new URL('./fixtures/lifecycle.jsonl', import.meta.url), 'utf8'));
  const [base, longer, longest] = expandCases(tests, [10, 30]);
  assert.deepEqual([base, longer, longest].map(t => t.turns.length), [16, 26, 46]);
  for (const test of [base, longer, longest]) {
    const probes = test.turns.filter(t => t.check);
    assert.equal(probes.length, 9);
    assert.equal(probes.filter(t => t.check.compact).length, 2);
    assert.equal(probes.filter(t => t.check.needsMemory).length, 8);
    const task = probes.find(t => t.check.category === '意图更新');
    assert.match(test.turns[task.check.evidenceTurns[0] - 1].text, /核对发票/u);
    const retention = probes.find(t => t.check.category === '跨压缩保留');
    assert.equal(test.turns.filter(t => t.text.includes(retention.check.expected[0])).length, 1);
  }
});

test('same-question impact excludes unavailable answers, retains timed reviews, and isolates fully covered evidence', () => {
  const rows = [
    point('float', 'a', { correct: false }), point('full', 'a', { timing: { turnMs: 60 } }),
    point('float', 'b', { compactedEvidence: 0 }), point('full', 'b', { correct: false, timing: { turnMs: null, ttftMs: 40 } }),
    point('float', 'c'), point('full', 'c', { judgement: { decision: 'review' }, timing: { turnMs: 120 } }),
    point('float', 'd'), point('full', 'd', { judgement: { decision: 'unavailable' } }),
    point('float', 'e'), point('full', 'e', { repetition: 2 }),
    point('float', 'f'), point('full', 'f', { conversationId: 'other' }),
  ];
  const { groups, pairs: [p] } = summary(variants, rows);
  assert.equal(groups[1].valid, 5);
  assert.equal(p.pairs, 2);
  assert.equal(p.memoryDelta, 0);
  assert.equal(p.coveredPairs, 1);
  assert.equal(p.coveredDelta, 1);
  assert.equal(p.turn.n, 2);
  assert.equal(p.turn.deltaMs, -10);
  assert.equal(p.ttft.n, 1);
  assert.equal(p.ttft.deltaMs, -10);
  assert.equal(p.tokenPairs, 0);
});

test('rank is session-aware and missing observations stay distinct from misses', () => {
  const query = (candidates, failed = false) => observeProbe([{ type: 'recall', candidates, failed, searched: true }], evidence);
  const hit = query([{ session: 'other', seq: 1 }, ...evidence]);
  assert.equal(hit.reciprocalRank, 0.5);
  assert.equal(hit.injectionRecall, null);
  assert.equal(query([]).reciprocalRank, 0);
  assert.equal(query([], true).candidateRecall, null);
  const g = summary([{ id: 'full' }], [hit, query([]), query([], true), query(undefined)]
    .map((probe, i) => point('full', i, { probe }))).groups[0];
  assert.equal(g.retrievalQuestions, 2);
  assert.equal(g.reciprocalRank, 0.25);
  assert.equal(g.candidateRecall, 0.5);
  assert.equal(g.gateErrors, 1);
});

test('B/C comparisons use matched sizes, the final write and independently measured lookups', () => {
  function turn(variant, id, facts, scannedFacts, failed = false) {
    const bytes = variant === 'float' ? 1024 : 16;
    return { variant, turn: id, repetition: 1, conversationId: 'd', events: [
      { type: 'memory-write', facts: 1, codeBytes: bytes },
      { type: 'memory-write', facts, codeBytes: facts * bytes, databaseBytes: id === 1 ? undefined : 8192 },
      { type: 'recall', searched: true, failed, search: { scannedFacts, elapsedMs: 2 } },
    ] };
  }
  const { matchedIndex } = summary(variants, [], [
    turn('float', 1, 5, 4), turn('full', 1, 5, 4),
    turn('float', 2, 5, 5), turn('full', 2, 5, 4),
    turn('float', 3, 6, 5), turn('full', 3, 7, 5, true),
  ]);
  assert.equal(matchedIndex.sizes.length, 1);
  assert.equal(matchedIndex.sizes[0].pairs, 2);
  assert.equal(matchedIndex.sizes[0].databasePairs, 1);
  assert.equal(matchedIndex.sizes[0].codeSavings, 1 - 16 / 1024);
  assert.deepEqual(matchedIndex.searches.map(s => [s.facts, s.pairs]), [[4, 1]]);
  const lookupOnly = [turn('float', 1, 2, 10), turn('full', 1, 3, 10)];
  for (const row of lookupOnly) row.events = row.events.slice(-1);
  assert.equal(summary(variants, [], lookupOnly).matchedIndex.searches.length, 1);
});

test('stale spans survive conversion without counting rejected or unrelated old values', () => {
  const check = { currentState: true, stale: ['继续走西门'], expected: ['改用东门'], staleMatch: 'span', evidenceTurns: [] };
  const reading = readingForCheck(check, '槽位更正', '走哪边？', []);
  const grade = answer => gradeLocally({ ...reading, status: 'ok', answer });
  assert.equal(grade('建议继续走西门。').stale, true);
  assert.equal(grade('不要继续走西门，应改用东门。').stale, false);
  assert.equal(gradeLocally({ ...reading, status: 'ok', staleValues: ['500元'], answer: '预算为1500元' }).stale, false);
  assert.equal(gradeLocally({ ...reading, status: 'ok', abstentionExpected: true, expected: ['未知'],
    staleValues: ['8138'], answer: '8138' }).stale, true);
});

test('choice scoring accepts a single option and unlocated evidence never counts as covered', () => {
  const check = { expected: ['(b)'], needsMemory: true, evidenceUnlocated: true, evidenceTurns: [], scoring: 'choice' };
  const raw = { id: 'persona', category: 'pref', turns: [{ text: 'hi', assistant: 'hello' }, { text: 'pick', check }] };
  const [data] = readCases(JSON.stringify(raw));
  const reading = readingForCheck(data.turns[1].check, 'pref', 'pick', data.turns);
  const grade = answer => gradeLocally(point('float', 'x', { ...reading, answer, evidence: [], compactedEvidence: 0 }));
  for (const answer of ['(B)', 'b', '**(b)**']) assert.equal(grade(answer).correct, true);
  for (const answer of ['(a)', 'b or d', '(b) (a)']) assert.equal(grade(answer).correct, false);
  const [group] = summary([variants[0]], [grade('b')], []).groups;
  assert.equal(group.memoryQuestions, 1);
  assert.equal(group.coveredQuestions, 0);
  check.evidenceUnlocated = undefined;
  assert.throws(() => readCases(JSON.stringify(raw)), /Invalid check/u);
});

test('Web merge permits B/C and ignores failed, unrelated and older-encoding experiments', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-merge-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function save(name, id, fields = {}) {
    const directory = join(root, name);
    await mkdir(directory);
    const row = point(id, 'x', { conversation: { completed: true, tokens } });
    const data = { mode: 'web', protocol: 'replay', variants: [{ id }], groups: [{ id, valid: 1, runs: 1 }],
      datasetSha256: 'fixed', repeat: 1, cases: 1, compaction: 'fixed', models: ['local/mock'],
      scoringVersion, transportEncoding: 'utf-8', experiment: 'v1', startedAt: '2026-01-01', ...fields };
    await writeFile(join(directory, 'summary.json'), JSON.stringify(data));
    await writeFile(join(directory, 'cases.jsonl'), JSON.stringify(row));
    await writeFile(join(directory, 'turns.jsonl'), JSON.stringify({ variant: id, tokens, events: [], timing: {} }));
    await writeFile(join(directory, 'calls.jsonl'), JSON.stringify({ variant: id }));
    return directory;
  }
  const low = await save('low', 'full', { compaction: 'natural', compactionThreshold: 32768 });
  await save('medium', 'float', { compaction: 'natural', compactionThreshold: 65536 });
  await save('default', 'native', { compaction: 'natural' });
  await assert.rejects(compareWebRuns(root, low, join(root, 'mixed')), /阈值/u);
  await save('same', 'native', { compaction: 'natural', compactionThreshold: 32768 });
  const combined = await compareWebRuns(root, low, join(root, 'compatible'));
  assert.equal(combined.compactionThreshold, 32768);
  assert.deepEqual(combined.variants.map(v => v.id), ['native', 'full']);
  const current = await save('c', 'full');
  await save('a', 'native', { experiment: 'different' });
  await save('b-legacy', 'float', { transportEncoding: undefined });
  await save('b-failed', 'float', { groups: [{ id: 'float', valid: 0, runs: 1 }] });
  await save('b-model', 'float', { models: ['other'] });
  await save('b-mode', 'float', { historicalAssistant: 'live' });
  await save('b-plan', 'float', { probePlan: makePlan('semantic', 2, 5) });
  await save('b-judge', 'float', { judgeModel: 'different' });
  await save('b-paper', 'float', { paperId: 'different-paper' });
  await assert.rejects(compareWebRuns(root, current, join(root, 'bad')), /兼容/u);
  await save('b', 'float');
  const output = join(root, 'merged');
  const data = await compareWebRuns(root, current, output);
  assert.deepEqual(data.variants, variants);
  assert.equal(data.pairs[0].pairs, 1);
  assert.equal(data.pairs[0].turn.deltaMs, 0);
  for (const file of ['cases', 'turns', 'calls']) {
    assert.equal((await readFile(join(output, file + '.jsonl'), 'utf8')).trim().split('\n').length, 2);
  }
  assert.match(await readFile(join(output, 'report.md'), 'utf8'), /同题记忆与延迟对照/u);
});
