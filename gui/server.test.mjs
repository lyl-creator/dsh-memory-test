import { managedHarness } from './harness.mjs';
import { discoverHarness, harnessCatalog, pluginNotice } from './installations.mjs';
import { setupService } from './service.js';
import { reportHtml } from './pdf.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer as tcpServer } from 'node:net';
import { stageHarness } from '../evaluation/harness.mjs';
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

test('GUI schedules both equal and custom distances and keeps the judge separate', () => {
  const run = { mode: 'web', dataset: 'lifecycle', webGroup: 'native', limit: 1, repeat: 2,
    webUrl: 'http://127.0.0.1:3000/?token=fixture', probeMode: 'semantic',
    pointCount: 3, pointInterval: 25, judgeModel: 'provider/independent' };
  const args = buildRunArgs(run, 'out');
  assert.equal(args[args.indexOf('--distances') + 1], '25,50,75');
  assert.equal(args[args.indexOf('--judge-model') + 1], 'provider/independent');
  assert.ok(!args.includes('--model'));
  const delayed = buildRunArgs({ ...run, probeMode: 'delayed', distances: '0，5,100' }, 'out');
  assert.equal(delayed[delayed.indexOf('--distances') + 1], '0,5,100');
  assert.throws(() => buildRunArgs({ ...run, distances: '0,100' }, 'out'), /递增/u);
  assert.throws(() => buildRunArgs({ ...run, judgeModel: 'model with spaces' }, 'out'), /模型/u);
  assert.throws(() => buildRunArgs({ ...settings, probeMode: 'semantic', distances: '1,2' }, 'out'), /多轮/u);
});

test('diagnostic settings distinguish Web batches and isolated B/C replays', () => {
  const web = { dataset: 'lifecycle', mode: 'web', webGroup: 'float', limit: 1, repeat: 2,
    webUrl: 'http://127.0.0.1:3000/?token=fixture', experiment: '春季实验', extraTurns: '10,30' };
  const args = buildRunArgs(web, 'out');
  assert.ok(args.includes(resolve('evaluation/fixtures/lifecycle.jsonl')));
  assert.equal(args[args.indexOf('--experiment') + 1], '春季实验');
  assert.equal(args[args.indexOf('--extra-turns') + 1], '10,30');
  assert.ok(!args.includes(web.webUrl));
  const local = buildRunArgs({ ...web, mode: 'mock', cli: 'bin.js', plugin: 'src', groups: 'float,full' }, 'out');
  assert.equal(local[local.indexOf('--groups') + 1], 'float,full');
  assert.ok(!local.includes('--experiment'));
  assert.throws(() => buildRunArgs({ ...web, dataset: 'timlmembench' }, 'out'), /干扰轮次/u);
});

test('GUI previews the same paper for A/B/C, changes the count and runs the pinned copy', { timeout: 90000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-试卷-'));
  const server = createEvaluationServer({ allowFixtureRuns: true, outputRoot: join(root, 'runs'), paperRoot: join(root, 'papers') });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await rm(root, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const dataPath = join(root, 'source.jsonl');
  await writeFile(dataPath, JSON.stringify({
    id: 'gui-paper', category: '预算', history: ['青禾', '白松', '金枫', '星海', '秋月'].map((name, i) =>
      name + '项目预算是' + (2300 + i) + '元。'), question: '青禾项目预算是多少？',
    expected: ['2300元'], needsMemory: true, evidenceTurns: [1],
  }));
  const config = { mode: 'mock', dataset: 'cases', dataPath, limit: 1, repeat: 1, probeMode: 'paper',
    pointCount: 3, groups: 'native', cli };
  const post = (path, fields) => fetch(origin + path, { method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...config, ...fields }) });
  const preview = await (await post('/api/paper', { webGroup: 'native' })).json();
  assert.equal(preview.total, 3, preview.error);
  assert.equal(JSON.parse(await readFile(preview.path, 'utf8')).id, preview.id);
  for (const webGroup of ['float', 'full']) {
    assert.equal((await (await post('/api/paper', { webGroup })).json()).id, preview.id);
  }
  const changed = await (await post('/api/paper', { pointCount: 5 })).json();
  assert.equal(changed.total, 5);
  assert.notEqual(changed.id, preview.id);
  assert.equal((await post('/api/paper', { pointCount: 501 })).status, 400);
  if (!cli) return;
  const { id } = await (await post('/api/runs', { paperId: preview.id })).json();
  const url = origin + '/api/runs/' + id;
  let run;
  for (let i = 0; i < 240; i++) {
    run = await (await fetch(url)).json();
    if (run.status !== 'running') break;
    await setTimeout(300);
  }
  assert.equal(run.status, 'completed', run.log);
  assert.equal(run.summary.paper.id, preview.id);
  assert.equal(run.summary.groups[0].valid, 3);
  assert.equal(await (await fetch(url + '/paper.json')).text(), await readFile(preview.path, 'utf8'));
});

test('managed dialogue scales expose actual counts and separate history modes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-scaled-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'chat-112');
  await mkdir(path);
  await writeFile(join(path, 'replay.jsonl'), '{}');
  await writeFile(join(path, 'info.json'), '{"cases":1,"lengths":[112]}');
  const server = createEvaluationServer({ datasetRoot: root });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => server.close(done)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { items } = await (await fetch(origin + '/api/datasets')).json();
  const managed = items.filter(item => item.switchReplay);
  assert.equal(managed.length, 14);
  assert.equal(new Set(managed.map(item => item.family)).size, 4);
  const sample = managed.find(row => row.id === 'chat-112');
  assert.deepEqual(sample.lengths, [112]);
  assert.ok(sample.ready);
  const web = { dataset: sample.id, mode: 'web', webGroup: 'native', limit: 1, repeat: 1,
    webUrl: 'http://127.0.0.1:3000/?token=fixture' };
  const selected = { ...sample, path: join(path, 'replay.jsonl') };
  for (const historyMode of ['recorded', 'live']) {
    const args = buildRunArgs({ ...web, historyMode }, 'out', selected);
    assert.equal(args[args.indexOf('--history-mode') + 1], historyMode);
    assert.ok(!args.includes(web.webUrl));
  }
  for (const invalid of [{ limit: 2 }, { historyMode: 'other' }, { dataset: 'beam-1m' }]) {
    const response = await fetch(origin + '/api/runs', { method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...web, ...invalid }) });
    assert.equal(response.status, 400);
  }
});

test('Python replays both history modes against local Harness Web with a fixture model',
  { skip: !cli, timeout: 90000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'dsh 回放 '));
    const host = await stageHarness(root, cli);
    const outputRoot = join(root, 'runs');
    const datasetRoot = join(root, 'datasets');
    const path = join(datasetRoot, 'chat-112');
    await mkdir(path, { recursive: true });
    const record = { id: 'test', category: '回放', turns: [
      { text: '名字叫小星。', assistant: '好的，小星。' },
      { text: '这是第二轮。', assistant: '记住了。' },
      { text: '确认', check: { needsMemory: true, evidenceTurns: [1], expected: ['好的。'] } },
    ] };
    await writeFile(join(path, 'replay.jsonl'), JSON.stringify(record));
    await writeFile(join(path, 'info.json'), '{"cases":1,"lengths":[2]}');
    const adapter = join(host.staged, 'web-model.mjs');
    const writes = join(root, 'write-events.jsonl');
    await cp(new URL('../evaluation/fixtures/web-model.mjs', import.meta.url), adapter);
    const patch = join(root, 'web.json');
    await writeFile(patch, JSON.stringify([
      { id: 'agent-default-model', config: { provider: 'memory-eval', model: 'fixture' } },
      { insert: [{ id: 'dsh-eval-replay', name: resolve('evaluation/replay-web.mjs') },
        { id: 'memory-fixture', name: adapter },
        { id: 'write-probe', name: resolve('evaluation/fixtures/write-probe.mjs') }] },
    ]));
    const probe = tcpServer();
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise(done => probe.close(done));
    const env = { ...process.env, DSH_HOME: join(root, 'home'), DSH_EVAL_REPLAY_ROOT: outputRoot, DSH_TEST_WRITES: writes,
      DSH_TELEMETRY_DISABLED: '1' };
    delete env.DEEPSEEK_API_KEY;
    const child = spawn(process.execPath, [host.cli, 'web', '--patch', patch,
      '--host', '127.0.0.1', '--port', String(port), '--no-open'], { windowsHide: true, env });
    const exited = once(child, 'close');
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', part => { log += part; });
    const server = createEvaluationServer({ datasetRoot, outputRoot });
    t.after(async () => {
      server.close();
      child.kill();
      await exited;
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    for (let n = 0; n < 200 && !log.includes('?token=') && child.exitCode === null; n++) await setTimeout(100);
    const webUrl = log.match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+\/\?token=[\w.%-]+/u)?.[0];
    assert.ok(webUrl, 'isolated Web service did not print a launch URL');
    for (const { historyMode, pressure, compactionThreshold, repeats, triggers } of [
      { historyMode: 'recorded' }, { historyMode: 'live' },
      { historyMode: 'recorded', compactionThreshold: 32768, repeats: 12000, triggers: 1 },
      { historyMode: 'live', compactionThreshold: 65536, repeats: 12000, triggers: 0 },
      { historyMode: 'recorded', compactionThreshold: 131072, repeats: 12000, triggers: 0 },
      { historyMode: 'live', compactionThreshold: 65536, repeats: 23000, triggers: 1 },
      { historyMode: 'recorded', compactionThreshold: 131072, repeats: 44000, triggers: 1 },
      { historyMode: 'recorded', pressure: true },
    ]) {
      if (compactionThreshold) {
        record.turns[0].text = '名字叫小星。' + '这是一条需要回放的历史。'.repeat(repeats);
        await writeFile(join(path, 'replay.jsonl'), JSON.stringify(record));
      }
      if (pressure) {
        // Exceed the fixture model's default automatic threshold, keeping a
        // second long turn as the uncompressed tail. No /compact is sent.
        record.turns[0].text = '名字叫小星。' + '这是一条需要回放的历史。'.repeat(36000);
        record.turns[1].text += '这是第二段历史。'.repeat(18000);
        record.turns.splice(2, 0, { text: '这是第三轮。', assistant: '继续。' });
        await writeFile(join(path, 'replay.jsonl'), JSON.stringify(record));
        await writeFile(join(path, 'info.json'), '{"cases":1,"lengths":[3]}');
      }
      const response = await fetch(origin + '/api/runs', { method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'web', dataset: 'chat-112', webUrl,
          webGroup: 'native', limit: 1, repeat: 1, historyMode, compactionThreshold,
          archiveSessions: historyMode === 'recorded' && !pressure && !compactionThreshold, judgeModel: 'judge-fixture' }) });
      const { id } = await response.json();
      assert.ok(id);
      let run;
      for (let n = 0; n < 250; n++) {
        await setTimeout(100);
        run = await (await fetch(origin + '/api/runs/' + id)).json();
        if (run.status !== 'running') break;
      }
      assert.equal(run.status, 'completed', run.log);
      assert.equal(run.summary.historicalAssistant, historyMode);
      if (historyMode === 'recorded' && !pressure && !compactionThreshold) {
        assert.deepEqual(run.archive, { archived:2, total:2 }, run.log);
      } else assert.equal(run.archive, null);
      assert.deepEqual(run.summary.judgeModels, ['memory-eval/judge-fixture'], run.log);
      assert.deepEqual(run.summary.models, ['memory-eval/fixture']);
      assert.equal(run.summary.groups[0].accuracy, 1);
      const turns = (await readFile(join(outputRoot, id, 'turns.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
      assert.equal(turns.length, pressure ? 4 : 3);
      assert.equal(new Set(turns.map(row => row.session)).size, 1);
      assert.equal(turns[0].answer, historyMode === 'live' ? '已收到。' : '好的，小星。');
      assert.equal(turns.at(-1).recordedAssistant, false);
      assert.ok(turns.slice(0,-1).every(row => historyMode === 'recorded' ? row.notification : !row.notification));
      const observed = (await readFile(writes, 'utf8')).trim().split('\n').map(JSON.parse)
        .filter(row => row.session === turns[0].session);
      assert.deepEqual(observed.map(row => row.text), record.turns.map(t => t.text));
      assert.deepEqual(observed.map(row => row.seq), turns.map(t => t.events.find(e => e.type === 'user').seq));
      assert.equal(run.summary.groups[0].replay.contextWindow, 180000);
      assert.equal(turns.some(turn => turn.forceCompaction), false);
      const stats = run.summary.groups[0].replay;
      assert.equal(run.summary.compactionThreshold, compactionThreshold);
      if (compactionThreshold) {
        assert.equal(stats.pressure.checks, turns.length);
        assert.equal(stats.pressure.peak >= compactionThreshold, Boolean(triggers));
        assert.equal(stats.pressure.triggers, triggers);
        assert.match(await readFile(join(outputRoot, id, 'report.md'), 'utf8'), /额外自动压缩触发阈值/u);
      } else assert.equal(stats.pressure, undefined);
      if (pressure || triggers) {
        assert.ok(turns.some(turn => !turn.probing && turn.compactions > 0));
        assert.ok(run.summary.groups[0].replay.compactionCount > 0);
        assert.equal(run.summary.groups[0].coveredQuestions, 1);
      } else assert.equal(run.summary.groups[0].replay.compactionCount, 0);
    }
    const start = await fetch(origin + '/api/runs', { method:'POST',
      headers:{ Origin:origin, 'Content-Type':'application/json' },
      body:JSON.stringify({ mode:'web', dataset:'chat-112', webUrl, webGroup:'native', archiveSessions:true,
        historyMode:'recorded', limit:1, repeat:1, probeMode:'scheduled', distances:'10,100' }) });
    const stopId = (await start.json()).id;
    const task = origin + '/api/runs/' + stopId;
    let stopped;
    for (let i=0; i<150; i++) {
      await setTimeout(100);
      stopped = await (await fetch(task)).json();
      if (stopped.turn || stopped.status !== 'running') break;
    }
    assert.ok(stopped.turn,stopped.log);
    const stop = source => fetch(task + '/cancel', { method:'POST', headers:{ Origin:source } });
    assert.equal((await stop('http://other')).status,403);
    assert.equal((await stop(origin)).status,202);
    assert.ok([200,202].includes((await stop(origin)).status));
    for (let i=0; i<150; i++) {
      await setTimeout(100);
      stopped = await (await fetch(task)).json();
      if (stopped.status !== 'running') break;
    }
    assert.equal(stopped.status,'cancelled',stopped.log);
    assert.equal(stopped.summary,null);
    assert.equal(stopped.archive,null);
    const savedState = JSON.parse(await readFile(join(outputRoot,stopId,'run-state.json'),'utf8'));
    assert.equal(savedState.status,'cancelled');
    assert.ok(!JSON.stringify(savedState).includes(webUrl));
    assert.equal((await (await fetch(origin+'/api/harness')).json()).busy,false);
    const response = await fetch(origin + '/api/runs', { method:'POST',
      headers:{ Origin:origin, 'Content-Type':'application/json' },
      body:JSON.stringify({ mode:'web', dataset:'chat-112', webUrl, webGroup:'native',
        historyMode:'recorded', limit:1, repeat:1, probeMode:'cross-scheduled', distances:'1,2' }) });
    const { id } = await response.json();
    assert.ok(id);
    let matched;
    for (let n=0; n<300; n++) {
      await setTimeout(100);
      matched = await (await fetch(origin + '/api/runs/' + id)).json();
      if (matched.status !== 'running') break;
    }
    assert.equal(matched.status,'completed',matched.log);
    assert.deepEqual(matched.summary.decay.map(p=>[p.distance,p.n]), [[1,3],[2,3]]);
    const rows = (await readFile(join(outputRoot,id,'cases.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(new Set(rows.map(r=>r.conversationId)).size,6);
    assert.equal(new Set(rows.map(r=>r.sourceId)).size,3);
  });

test('extra pressure is opt-in, excludes fixed triggers and never applies to preloaded histories', () => {
  const replay = { ...settings, dataset: 'long-replay', groups: 'native' };
  const defaults = buildRunArgs(replay, 'out');
  assert.equal(defaults[defaults.indexOf('--compaction') + 1], 'natural');
  assert.ok(!defaults.includes('--compaction-threshold'));
  for (const compactionThreshold of [0, -1, 32000, '32K', 65535, null]) {
    assert.throws(() => buildRunArgs({ ...replay, compactionThreshold }, 'out'), /阈值/u);
  }
  assert.throws(() => buildRunArgs({ ...settings, compactionThreshold: 32768 }, 'out'), /单轮/u);
  assert.throws(() => buildRunArgs({ ...replay, compaction: 'fixed', compactionThreshold: 32768 }, 'out'), /固定/u);
});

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
  const server = createEvaluationServer({ allowFixtureRuns: true, outputRoot: root });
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
  assert.match((await get('/api/datasets')).replayCommand, /^dsh web --patch '.+replay-web\.patch\.json'$/u);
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

test('PDF escapes dataset text and separates missing observations from zero scores', () => {
  const report = reportHtml({
    mode: 'web', datasetName: '<img src=x>', historicalAssistant: 'recorded',
    groups: [{ id: 'native', memoryAccuracy: 0, memoryQuestions: 1, runs: 1, valid: 1, compressedQuestions: 0 }],
    decay: [{ distance: 40, n: 1, scores: [{ id: 'native', accuracy: 0 }] }],
  }, { items: [{ question: '<script>foo()</script>', variant: 'native', decision: 'review' }], total: 1 });
  assert.doesNotMatch(report, /<img|<script>|undefined|NaN/u);
  for (const text of ['没有压缩后作答', '0%', '原角色回放', '40 轮', '待复核', '&lt;script&gt;']) {
    assert.ok(report.includes(text), text);
  }
});

test('desktop detection, path deduplication, explicit overrides and persisted choices', async t => {
  const root = await mkdtemp(join(tmpdir(), 'Harness 版本 '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = join(root, 'Programs', 'DeepSeek Harness');
  const bin = join(app, 'resources', 'runtime', 'cli', 'bin');
  const local = join(root, 'data', 'eval-harness', 'node_modules');
  const pkg = join(local, '@deepseek-ai', 'dsh');
  const project = join(local, '.bin', 'dsh.cmd');
  for (const dir of [bin, pkg, join(local, '.bin')]) await mkdir(dir, { recursive: true });
  for (const path of [project, join(app, 'DeepSeek Harness.exe'), join(bin, 'dsh.cmd')]) await writeFile(path, '');
  await writeFile(join(pkg, 'package.json'), JSON.stringify({name:'@deepseek-ai/dsh',version:'0.2.2-rc.5'}));
  const env = { LOCALAPPDATA:root, PATH:'"' + bin + '"' };
  const records = [{InstallLocation:app,DisplayVersion:'0.3.0-rc.1'}];
  const discover = () => discoverHarness(root, env, records);
  assert.equal((await discoverHarness(root, {LOCALAPPDATA:root}, [])).items[0].source, '官网桌面版');
  const { items, preferred } = await discover();
  assert.deepEqual(items.map(i=>i.version), ['0.3.0-rc.1','0.2.2-rc.5']);
  assert.equal(preferred, items[0].id);
  env.DSH_EVAL_HARNESS = project;
  assert.equal((await discover()).preferred,items[1].id);
  env.DSH_EVAL_HARNESS = join(root,'unknown.cmd');
  assert.equal((await discover()).invalidOverride,true);
  delete env.DSH_EVAL_HARNESS;
  const output = join(root, 'runs');
  const first = harnessCatalog(root, output, discover);
  await assert.rejects(first.select(project));
  await first.select(items[1].id);
  assert.equal(await readFile(join(root,'harness-choice.txt'),'utf8'),items[1].id);
  const next = harnessCatalog(root, output, discover);
  await next.load();
  assert.equal(next.selected().path,project);
  await rm(project);
  await next.load(true);
  assert.equal(next.selected(),undefined);
  assert.match(next.snapshot().installations.missing,/失效/u);
  await next.select('auto');
  assert.equal(next.selected().id,preferred);
});

test('plugin checks expose a flag only, ignoring unrelated log lines', () => {
  assert.equal(pluginNotice('dsh: skipping profile bundle "fixture": reason'),true);
  assert.equal(pluginNotice('Plugin @test/example@1.0.0 is incompatible with dsh 0.3.0-rc.1'),true);
  assert.equal(pluginNotice('http://127.0.0.1:3020/?token=fixture'),false);
});

test('GUI service and PDF actions require same origin, and missing connections do not start runs', async t => {
  const server = createEvaluationServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => server.close(done)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const post = (path, source, body = {}) => fetch(origin + path, {
    method: 'POST', headers: { Origin: source, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const pdf = '/api/runs/00000000-0000-0000-0000-000000000000/pdf';
  for (const path of ['/api/harness/start', '/api/harness/stop', '/api/harness/open',
    '/api/harness/check', '/api/harness/select', '/api/harness/refresh', pdf]) {
    assert.equal((await post(path, 'http://other')).status, 403);
  }
  assert.equal((await post(pdf, origin)).status, 404);
  assert.equal((await post('/api/harness/stop', origin)).status, 200);
  assert.equal((await post('/api/harness/open', origin)).status, 400);
  const response = await post('/api/runs', origin, { dataset: 'builtin', mode: 'web', webGroup: 'native' });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /启动 DSH/u);
  assert.equal((await post('/api/harness/select',origin,{id:'C:\\example\\dsh.cmd'})).status,400);
  const { installations, ...status } = await (await fetch(origin + '/api/harness')).json();
  assert.ok(Array.isArray(installations.items));
  assert.deepEqual(status, { state: 'stopped', error: '', busy: false });
});

test('Open DSH survives a background poll and allows retry after browser launch fails', async t => {
  const controls = { mode: { value: 'web' } };
  const previous = globalThis.document;
  globalThis.document = { getElementById: id => controls[id] ??= { dataset: {} } };
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ready = { state: 'ready', busy: false, error: '' };
  const delayed = Promise.withResolvers();
  let polls = 0;
  let opens = 0;
  const service = setupService(async (path, options) => {
    if (path === '/api/harness') return ++polls === 2 ? delayed.promise : ready;
    assert.equal(path, '/api/harness/open');
    assert.equal(options.method, 'POST');
    if (++opens === 1) throw new Error('无法打开默认浏览器');
    return ready;
  }, () => {});
  await Promise.resolve();
  assert.equal(service.connected(), true);
  t.mock.timers.tick(4000);
  assert.equal(polls, 2);
  await controls['service-open'].onclick();
  assert.match(controls['service-tip'].textContent, /无法打开默认浏览器/u);
  delayed.resolve({ state: 'stopped' });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(service.connected(), true);
  assert.equal(controls['service-open'].disabled, false);
  await controls['service-open'].onclick();
  assert.equal(opens, 2);
  assert.match(controls['service-tip'].textContent, /默认浏览器打开 DeepSeek Harness/u);
  assert.equal(controls.webUrl.value, '');
});

test('Windows managed DSH authenticates locally, hides its link and closes only its own listener', {
  skip: process.platform !== 'win32' || !cli, timeout: 60000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-service-'));
  const service = managedHarness(process.cwd(), join(root,'runs'), dir => discoverHarness(dir, {PATH:''}, []));
  t.after(() => rm(root, {recursive:true,force:true}));
  t.after(() => service.stop());
  service.start();
  service.stop();
  service.start();
  service.start();
  for (let i = 0; i < 350 && service.status().state === 'starting'; i++) await setTimeout(100);
  const {installations,plugins,...status} = service.status();
  assert.deepEqual(status, { state: 'ready', error: '' });
  assert.equal(plugins.checked,true);
  assert.equal(installations.items[0].source,'项目本地版');
  assert.ok(!JSON.stringify(service.status()).includes('?token='));
  await assert.rejects(service.configure('auto'), /停止/u);
  const link = service.link();
  const response = await fetch(link, { redirect: 'manual' });
  assert.equal(response.status, 303);
  assert.ok(response.headers.has('set-cookie'));
  service.stop();
  assert.throws(() => service.link(), /启动 DSH/u);
  for (let i = 0; i < 60 && service.status().state === 'stopping'; i++) await setTimeout(100);
  assert.equal(service.status().state, 'stopped');
  await assert.rejects(fetch(new URL(link).origin, { signal: AbortSignal.timeout(3000) }));
});

test('the GUI only starts local Harness Web runs and persists validated theme choices', async t => {
  const root = await mkdtemp(join(tmpdir(), 'theme-test-'));
  const server = createEvaluationServer({ outputRoot: join(root, 'runs') });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const page = () => fetch(origin).then(r => r.text());
  const post = (url, data, source = origin) => fetch(origin + url, {
    method: 'POST', headers: { Origin: source, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const html = await page();
  assert.ok(html.indexOf('/theme.js') > 0 && html.indexOf('/theme.js') < html.indexOf('/style.css'));
  assert.match(html, /data-theme="system"/u);
  assert.doesNotMatch(html, /模型运行模式|CodeBuddy|DeepSeek API|本地试跑|离线演示/u);
  for (const mode of ['mock', 'live', 'codebuddy']) {
    assert.equal((await post('/api/runs', { mode, dataset: 'builtin', limit: 1, repeat: 1, cli: 'ignored' })).status, 400);
  }
  assert.equal((await post('/api/theme', { theme: 'dark' }, 'http://other')).status, 403);
  assert.equal((await post('/api/theme', { theme: 'invalid' })).status, 400);
  for (const theme of ['dark', 'light', 'system']) {
    assert.equal((await post('/api/theme', { theme })).status, 200);
    assert.ok((await page()).includes('data-theme="' + theme + '"'));
  }
});
