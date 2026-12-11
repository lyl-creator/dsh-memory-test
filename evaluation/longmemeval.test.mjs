import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { prepareLongMemEval, readLongMemEval } from './longmemeval.mjs';

const fixture = new URL('./fixtures/longmemeval.json', import.meta.url);

test('LongMemEval selects user evidence and removes gold markers from the model transcript', async () => {
  const raw = await readFile(fixture, 'utf8');
  const [item] = readLongMemEval(raw);
  assert.equal(item.questionId, 'synthetic-budget-update');
  assert.deepEqual(item.evidence, [{ session: 'lme-1', seq: 3, originalId: 'synthetic-session' }]);
  assert.deepEqual(item.history[0].messages[3], { role: 'assistant', content: '已记下。' });
  const { context, preload } = await prepareLongMemEval(undefined, undefined, { reference: true }, {}, item);
  assert.ok(context.fullHistory.includes('800元'));
  assert.doesNotMatch(context.fullHistory, /has_answer|answer_session_ids/u);
  assert.equal(preload.modelTokens, 0);
});

test('question IDs with abstention suffix are opt-in and carry no retrieval gold', async () => {
  const [source] = JSON.parse(await readFile(fixture, 'utf8'));
  const abstention = { ...source, question_id: 'case_abs', answer_session_ids: [], haystack_sessions: [[]] };
  const ignored = { ...source, question_id: 'other', question_type: 'single-session-assistant' };
  const raw = JSON.stringify([source, abstention, ignored]);
  assert.equal(readLongMemEval(raw).length, 1);
  const [, item] = readLongMemEval(raw, { includeAbstention: true });
  assert.equal(item.category, 'abstention');
  assert.equal(item.needsMemory, false);
  assert.deepEqual(item.evidence, []);
});
