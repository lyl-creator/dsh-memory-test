import assert from 'node:assert/strict';
import test from 'node:test';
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
    searched: true, searchFailed: false, candidateRecall: 0.5, injectionRecall: 0.5, injectedBytes: 20,
  });
  assert.deepEqual(timing(records, 87), { wallMs: 87, turnMs: 40, ttftMs: 25 });
});
