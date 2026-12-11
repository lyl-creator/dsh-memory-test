import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { skipAnswer } from '../evaluation/question-events.mjs';
import { buildRunArgs, createEvaluationServer } from './server.mjs';

const cli = process.env.DSH_GUI_TEST_CLI;
const settings = {
  dataset: 'longmemeval', cli: cli ?? 'Harness with spaces/bin.js', dataPath: 'evaluation/fixtures/longmemeval.json',
  preload: 'rules', groups: 'full-context', limit: 1, repeat: 1, mode: 'mock',
};

test('GUI arguments keep paths separate and validate run mode', () => {
  const args = buildRunArgs(settings, 'output');
  assert.equal(args[args.indexOf('--longmemeval') + 1], resolve(settings.dataPath));
  assert.equal(args[args.indexOf('--dsh-cli') + 1], resolve(settings.cli));
  assert.throws(() => buildRunArgs({ ...settings, groups: 'full' }, 'output'), /插件目录/u);
  assert.throws(() => buildRunArgs({ ...settings, mode: 'live' }, 'output'), /模型 ID/u);
});

test('GUI can request same-session replay with the floating-point control', () => {
  const args = buildRunArgs({
    ...settings, dataset: 'long-replay', plugin: 'project/plugin', groups: 'native,float,full', compaction: 'natural',
  }, 'output');
  assert.ok(args.includes('--long-replay'));
  assert.ok(!args.includes('--longmemeval'));
  assert.equal(args[args.indexOf('--groups') + 1], 'native,float,full');
  assert.equal(args[args.indexOf('--compaction') + 1], 'natural');
});

test('GUI selects TimlMemBench and reuses a Harness CodeBuddy login', () => {
  const args = buildRunArgs({
    ...settings, dataset: 'timlmembench', plugin: 'project/plugin', groups: 'native,float,full',
    mode: 'codebuddy', model: 'deepseek-v4.1-flash', harnessHome: 'Harness Home',
  }, 'output');
  assert.equal(args[args.indexOf('--timlmembench') + 1], resolve('data/timlmembench-zh'));
  assert.equal(args[args.indexOf('--harness-home') + 1], resolve('Harness Home'));
  assert.equal(args[args.indexOf('--model') + 1], 'deepseek-v4.1-flash');
  assert.ok(!args.includes('--provider'));
});

test('Web mode labels one manually selected group without passing the launch link as an argument', () => {
  const webUrl = 'http://127.0.0.1:3010/?token=fixture';
  const config = { dataset: 'long-replay', mode: 'web', webGroup: 'full', webUrl, limit: 1, repeat: 1 };
  const args = buildRunArgs(config, 'output');
  assert.equal(args[args.indexOf('--web-group') + 1], 'full');
  assert.ok(!args.includes('--dsh-cli') && !args.includes('--plugin-dir') && !args.includes(webUrl));
  assert.throws(() => buildRunArgs({ ...config, dataset: 'longmemeval' }, 'output'), /多轮数据集/u);
});

test('Web question skips use empty selections and apply only to the active evaluation session', () => {
  const item = { agentId: 'session-test', event: 'user-questions/request', request: {
    questions: [{ id: 'project', options: [{ label: 'Merge' }] }, { id: 'currency' }],
  } };
  assert.deepEqual(skipAnswer(item, 'session-test'), {
    answers: [{ id: 'project', selected: [] }, { id: 'currency', selected: [] }],
  });
  assert.equal(skipAnswer(item, 'other-session'), null);
  assert.equal(skipAnswer(item), null);
  assert.equal(skipAnswer({ ...item, event: 'approval/request' }, 'session-test'), null);
  assert.equal(skipAnswer({ ...item, request: {
    questions: [{ id: 'permission', intent: { kind: 'approval' } }],
  } }, 'session-test'), null);
});

test('local GUI starts and reports one-query LongMemEval runs', { skip: !cli, timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh GUI 测试-'));
  const server = createEvaluationServer({ outputRoot: root });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done, fail) => server.close(error => error ? fail(error) : done()));
    await rm(root, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const page = await fetch(origin);
  assert.match(await page.text(), /DSH 记忆评测/u);
  const send = from => fetch(origin + '/api/runs', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: from },
    body: JSON.stringify(settings),
  });
  assert.equal((await send('https://example.org')).status, 403);
  const response = await send(origin);
  assert.equal(response.status, 202);
  const { id } = await response.json();
  const url = origin + '/api/runs/' + id;
  let run;
  for (let poll = 0; poll < 100; poll++) {
    run = await fetch(url).then(result => result.json());
    if (run.status !== 'running') break;
    await setTimeout(300);
  }
  assert.equal(run.status, 'completed', run.log);
  assert.equal(run.summary.protocol, 'longmemeval-single-turn');
  assert.equal(run.summary.groups[0].accuracy, 1);
  assert.equal(run.summary.groups[0].completeUsage, 1);
  const grades = await fetch(url + '/judgements?decision=correct').then(result => result.json());
  assert.equal(grades.total, 1);
  assert.equal(grades.items[0].judgement.method, 'exact');
  assert.ok(grades.items[0].question);
  assert.ok(grades.items[0].judgement.reason);
  const absent = await fetch(url + '/judgements?decision=stale').then(result => result.json());
  assert.equal(absent.total, 0);

  const turns = await fetch(url + '/turns.jsonl').then(result => result.text());
  assert.equal(turns.trim().split('\n').length, 1);
  assert.match(turns, /"phase":"question"/u);
  const responseFile = await fetch(url + '/hypotheses/full-context-r1.jsonl');
  assert.equal(responseFile.status, 200);
  assert.deepEqual(JSON.parse(await responseFile.text()), { question_id: 'synthetic-budget-update', hypothesis: '800元' });

  // Read a result directory that was created before the current server started tracking runs.
  const saved = '81e4963e-ef1a-4d54-86cb-1e33e654a798';
  await cp(run.output, join(root, saved), { recursive: true });
  const history = await fetch(origin + '/api/runs').then(result => result.json());
  assert.ok(history.items.some(item => item.id === saved));
  const restored = await fetch(origin + '/api/runs/' + saved).then(result => result.json());
  assert.equal(restored.status, 'completed');
  assert.equal(restored.summary.groups[0].accuracy, 1);
  assert.ok(restored.summary.groups[0].averageInputTokens > 0);
  const savedReport = await fetch(origin + '/api/runs/' + saved + '/report.md');
  assert.equal(savedReport.status, 200);

});


test('dataset cache deletion and history deletion preserve Harness workspaces', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-library-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outputRoot = join(root, 'runs');
  const datasetRoot = join(root, 'datasets');
  const dataset = 'mrcr-4096-8192';
  const localDataset = join(datasetRoot, dataset);
  const id = '51dd0ef0-34b5-4768-b552-b820155104ea';
  const output = join(outputRoot, id);
  const workspace = join(output, 'workspaces', 'run-000000');
  await mkdir(localDataset, { recursive: true });
  await mkdir(workspace, { recursive: true });
  await writeFile(join(localDataset, 'replay.jsonl'), '{}');
  await writeFile(join(output, 'summary.json'), JSON.stringify({ groups: [{ id: 'native' }] }));
  await writeFile(join(workspace, 'conversation.txt'), 'keep');
  const identity = { variant: 'native', conversationId: 'historical', caseId: 'historical:turn-2', repetition: 1 };
  await writeFile(join(output, 'cases.jsonl'), JSON.stringify({ ...identity, status: 'ok', conversation: { completed: true } }));
  await writeFile(join(output, 'calls.jsonl'), JSON.stringify({ ...identity, usage: {
    inputTokens: 25, cacheReadTokens: 75, outputTokens: 2,
  } }));
  const server = createEvaluationServer({ outputRoot, datasetRoot });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => server.close(done)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = path => fetch(origin + path).then(response => response.json());
  const remove = (path, source = origin) => fetch(origin + path, { method: 'DELETE', headers: { Origin: source } });
  assert.match((await get('/api/datasets')).replayCommand, /^node '.+launch-replay\.mjs'$/u);
  assert.equal((await get('/api/datasets')).items.find(row => row.id === dataset).ready, true);
  assert.equal((await remove('/api/datasets/' + dataset, 'http://other')).status, 403);
  assert.equal((await remove('/api/datasets/' + dataset)).status, 200);
  assert.equal((await get('/api/datasets')).items.find(row => row.id === dataset).ready, false);
  assert.equal((await get('/api/runs')).items[0].id, id);
  assert.equal((await get('/api/runs/' + id)).summary.groups[0].cacheHitRate, 0.75);
  assert.equal((await remove('/api/runs/' + id)).status, 200);
  assert.deepEqual((await get('/api/runs')).items, []);
  assert.equal(await readFile(join(workspace, 'conversation.txt'), 'utf8'), 'keep');
});
