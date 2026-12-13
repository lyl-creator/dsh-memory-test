import assert from 'node:assert/strict';
import test from 'node:test';
import { applyJudgement, gradeLocally, gradeRows } from './scoring.mjs';
import { assembleTrace, observeProbe, score, summarizeCalls, summary, timing, usageTokens } from './metrics.mjs';

test('token usage counts disjoint cache fields and does not add reasoning again', () => {
  assert.deepEqual(usageTokens({
    inputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 10,
    outputTokens: 15, reasoningTokens: 12, totalTokens: 95,
  }), { input: 20, cacheRead: 50, cacheWrite: 10, output: 15, total: 95 });
  assert.equal(usageTokens({ inputTokens: 20, outputTokens: 5, totalTokens: 40 }), null);
  const tally = summarizeCalls([
    { purpose: 'conversation', usage: { inputTokens: 20, outputTokens: 5 } },
    { purpose: 'compaction', usage: { inputTokens: 12, outputTokens: 3 } },
    { purpose: 'compaction', finish: 'error' },
  ]);
  assert.equal(tally.total, null);
  assert.equal(tally.known.total, 40);
  assert.equal(tally.byPurpose.compaction.missing, 1);
});

test('single-call peak includes cache but excludes other calls, compaction and recorded replies', () => {
  const call = (inputTokens, cacheReadTokens=0, purpose='conversation') =>
    ({ purpose, usage: { inputTokens, cacheReadTokens, outputTokens: 5 } });
  const turn = calls => ({variant:'native',tokens:summarizeCalls(calls),events:[],timing:{}});
  const peak = turns => summary([{id:'native'}], [{
    variant:'native', status:'ok', conversationId:'test', timing:{}, probe:{}, evidence:[],
  }],turns).groups[0].replay.byCompaction[0].peakConversationInputTokens;
  const multi = turn([call(741,18432),call(15000),call(40000,0,'compaction')]);
  const single = turn([call(13427)]);
  assert.equal(peak([multi,single,{...turn([call(80000)]),recordedAssistant:true}]),19173);
  delete multi.tokens.byPurpose.conversation.peakInputTokens;
  delete single.tokens.byPurpose.conversation.peakInputTokens;
  assert.equal(peak([multi]),null);
  assert.equal(peak([single]),13427);
});

test('a model call that outlives headless shutdown remains a missing-usage call', () => {
  const calls = assembleTrace([
    { type: 'call-start', id: 1, purpose: 'conversation' },
    { type: 'call-start', id: 2, purpose: 'session-title' },
    { type: 'call', id: 1, finish: 'stop', usage: { inputTokens: 2, outputTokens: 2 } },
  ]);
  assert.equal(calls[0].purpose, 'conversation');
  assert.equal(calls[1].finish, 'incomplete');
  const tally = summarizeCalls(calls);
  assert.equal(tally.total, null);
  assert.equal(tally.known.total, 4);
  assert.equal(tally.byPurpose['session-title'].missing, 1);
});

test('paired token comparisons exclude incomplete and invalid runs', () => {
  function row(caseId, variant, { total, correct = true, status = 'ok' }) {
    return {
      caseId, variant, repetition: 1, category: 'updates', status, correct,
      tokens: { total, known: { cacheRead: 0, total, output: 0 } }, timing: {},
      probe: { searched: null, injectedBytes: 0 },
    };
  }
  const { pairs } = summary([{ id: 'native' }, { id: 'full' }], [
    row('a', 'native', { total: 100, correct: false }),
    row('a', 'full', { total: 80 }),
    row('b', 'native', { total: 100 }),
    row('b', 'full', { total: null }),
    row('c', 'native', { total: 10, status: 'error' }),
    row('c', 'full', { total: 80 }),
  ]);
  assert.equal(pairs[0].pairs, 2);
  assert.equal(pairs[0].tokenPairs, 1);
  assert.equal(pairs[0].baselineTokens, 100);
  assert.equal(pairs[0].candidateTokens, 80);
  assert.ok(Math.abs(pairs[0].tokenSavings - 0.2) < 1e-9);
  assert.equal(pairs[0].accuracyDelta, 0.5);
});

test('answer, probe evidence, and latency use separate observations', () => {
  assert.deepEqual(score('“８００ 元”。', ['800元'], ['500元']), { correct: true, stale: false });
  assert.deepEqual(score('500元', ['800元'], ['500元']), { correct: false, stale: true });
  const records = [
    { type: 'turn/start', at: 10 },
    { type: 'recall', searched: true, candidates: [{ session: 'one', seq: 2 }, { session: 'two', seq: 3 }] },
    { type: 'call', purpose: 'compaction', firstTextAt: 20 },
    { type: 'call', purpose: 'conversation', firstTextAt: 35, injection: { bytes: 20, references: [{ session: 'one', seq: 2 }] } },
    { type: 'turn/end', at: 50 },
  ];
  assert.deepEqual(observeProbe(records, [{ session: 'one', seq: 2 }, { session: 'one', seq: 3 }]), {
    searched: true, searchFailed: false, candidateRecall: 0.5, reciprocalRank: 1, injectionRecall: 0.5, injectedBytes: 20,
  });
  assert.deepEqual(timing(records, 87), { wallMs: 87, turnMs: 40, ttftMs: 25 });
});

test('replay counts every planned scoring point and pairs whole-conversation usage once', () => {
  const point = (variant, turn, correct, total, status = 'ok') => ({
    conversationId: 'dialogue', caseId: 'point-' + turn, variant, repetition: 1, category: '更正',
    status, correct, afterCompaction: true, timing: {}, probe: { searched: null },
    ...(turn === 2 ? { conversation: { completed: true, tokens: {
      total, known: { total, output: 2, cacheRead: 0 },
    } } } : {}),
  });
  const { groups, pairs } = summary([{ id: 'native' }, { id: 'full' }], [
    point('native', 1, false), point('native', 2, true, 100),
    point('full', 1, true), point('full', 2, false, 70, 'error'),
  ]);
  assert.equal(groups[1].accuracy, 0.5);
  assert.equal(groups[1].compressedAccuracy, 0.5);
  assert.equal(pairs[0].compressedFixed, 1);
  assert.equal(pairs[0].compressedRegressed, 0);
  assert.equal(pairs[0].tokenPairs, 1);
  assert.equal(pairs[0].candidateTokens, 70);
});

test('an annotated stale span must be asserted rather than rejected', () => {
  const expected = ['改用东门'];
  const stale = ['继续走西门'];
  assert.equal(score('建议继续走西门。', expected, stale, 'span').stale, true);
  assert.equal(score('不要继续走西门，改用东门。', expected, stale, 'span').stale, false);
});

test('local grading accepts equivalent values, separates old values and refusals, and rejects accidental matches', () => {
  const example = { status: 'ok', question: '青禾项目的预算是多少？', expected: ['800元'],
    testsStale: true, staleValues: ['500元'], abstentionExpected: false };
  const check = answer => gradeLocally({ ...example, answer });
  assert.equal(check('青禾项目的预算是800元。').judgement.method, 'value');
  assert.equal(check('青禾项目的预算是800元。').correct, true);
  assert.equal(check('青禾项目的预算是500元。').stale, true);
  assert.equal(check('800美元').correct, false);
  assert.equal(check('不是800元').correct, false);
  assert.equal(check('青河项目的预算是800元').correct, false);
  assert.equal(check('信息不足，无法判断。').refused, true);
  assert.equal(check('信息不足，无法判断。').correct, false);
  const refused = gradeLocally({ ...example, abstentionExpected: true, expected: ['未知'], answer: '证据不足，无法确定' });
  assert.equal(refused.correct, true);
  assert.equal(refused.refused, true);
  assert.equal(gradeLocally({ ...example, status: 'error', error: '会话提前结束' }).judgement.decision, 'unavailable');
});

test('semantic judging records reasoning and failed or incompatible outputs remain reviewable', async () => {
  const row = { status: 'ok', question: '应该怎样继续？', expected: ['复工后分三单'],
    answer: '恢复工作，三个单子分开走。', abstentionExpected: false };
  const [graded] = await gradeRows([row], async prompt => {
    assert.ok(prompt.includes('三个单子分开走'));
    return { answer: '{"verdict":"correct","reason":"复工和拆成三单两点一致。"}' };
  });
  assert.equal(graded.correct, true);
  assert.equal(graded.judgement.reason, '复工和拆成三单两点一致。');
  assert.equal(applyJudgement(row, { answer: '没有结构化结果' }).judgement.decision, 'review');
  assert.equal(applyJudgement({ ...row, abstentionExpected: true },
    { answer: '{"verdict":"correct","reason":"错误标签"}' }).judgement.decision, 'review');
});


test('semantic approval of an explicit, explained abstention counts as a correct refusal', async () => {
  const base = { status: 'ok', abstentionExpected: true, expected: ['未提供'], category: '无依据拒答' };
  const samples = [
    { ...base, question: '专业人员已经查实的发霉原因是什么？', answer: '未提供。房东猜是外墙渗水，但还没准，得找人查。' },
    { ...base, question: '我有没有说兽医已确诊？', answer: '未提供。你当时只是问是不是上次那耳螨又犯了，没提兽医确诊的事。' },
  ];
  const result = decision => ({ answer: JSON.stringify({ verdict: decision, reason: '仅复述猜测，没有断言。' }) });
  const graded = await gradeRows(samples, async prompt => {
    assert.match(prompt, /正确拒答必须输出 refused/u);
    return result('correct');
  });
  for (const row of graded) {
    assert.equal(row.correct, true);
    assert.equal(row.refused, true);
    assert.equal(row.judgement.decision, 'refused');
    assert.equal(row.judgement.judgeVerdict, 'correct');
    assert.equal(row.judgement.reason, '仅复述猜测，没有断言。');
  }
  const fabricated = { ...samples[0], answer: '未提供。专业人员已查实外墙渗水。' };
  assert.equal(gradeLocally(fabricated).judgement.decision, 'review');
  for (const decision of ['incorrect', 'review']) {
    assert.equal(applyJudgement(fabricated, result(decision)).judgement.decision, decision);
  }
  assert.equal(applyJudgement({ ...base, answer: '外墙渗水。' }, result('correct')).judgement.decision, 'review');
  assert.equal(applyJudgement(samples[1], null).correct, false);
  assert.equal(applyJudgement(samples[1], result('refused')).correct, true);
});

test('count summary events during recorded history even without a conversation call', () => {
  const turn = { variant: 'native', recordedAssistant: true, tokens: summarizeCalls([]), timing: {},
    events: [{ type: 'request/context', contextWindow: 1048576 }, { type: 'compaction' }, { type: 'compaction-duration', elapsedMs: 130 }] };
  const result = summary([{ id: 'native' }], [{ variant: 'native', status: 'ok', conversationId: 'test',
    timing: {}, probe: {}, evidence: [] }], [turn]).groups[0];
  assert.equal(result.replay.contextWindow, 1048576);
  assert.equal(result.replay.compactionCount, 1);
  assert.equal(result.compressedQuestions, 0);
});

test('verbatim replay probes require both the random prefix and the original text', () => {
  const row = { status: 'ok', scoring: 'verbatim', expected: ['J93n74HE1nxTOriginal text.'] };
  assert.equal(gradeLocally({ ...row, answer: 'J93n74HE1nxTOriginal text.' }).correct, true);
  const incorrect = gradeLocally({ ...row, answer: 'J93n74HE1nxTThe original text.' });
  assert.equal(incorrect.correct, false);
  assert.equal(incorrect.judgement.method, 'verbatim');
  assert.equal(gradeLocally({ ...row, answer: 'Original text.' }).judgement.decision, 'incorrect');
  assert.equal(gradeLocally({ ...row, answer: 'I do not know.' }).refused, true);
});


test('cache hit rate uses reported input tokens and excludes missing cache fields', () => {
  const tokens = summarizeCalls([
    { usage: { inputTokens: 20, cacheReadTokens: 70, cacheWriteTokens: 10, outputTokens: 5 } },
    { usage: { inputTokens: 40, cacheReadTokens: 0, outputTokens: 10 } },
    { usage: { inputTokens: 1000, outputTokens: 10 } },
  ]);
  assert.deepEqual(tokens.cache, { calls: 2, read: 70, input: 140 });
  const probe = { searched: null };
  const row = { status: 'ok', correct: true, category: 'cache', probe, timing: {}, tokens, variant: 'native' };
  const group = summary([{ id: 'native' }], [row]).groups[0];
  assert.equal(group.cacheHitRate, 0.5);
  assert.deepEqual(group.cache, { calls: 2, read: 70, input: 140, totalCalls: 3 });
  const withCache = cache => summary([{ id: 'native' }], [{ ...row,
    tokens: summarizeCalls([{ usage: { inputTokens: 12, outputTokens: 1, ...cache } }]),
  }]).groups[0].cacheHitRate;
  assert.equal(withCache({ cacheReadTokens: 0 }), 0);
  assert.equal(withCache({}), null);
});
