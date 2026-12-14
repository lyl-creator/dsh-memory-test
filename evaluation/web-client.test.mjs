import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { loadTimlReplay } from './timlmembench.mjs';

test('Web bridge preserves UTF-8 workspaces and TimlMemBench turns under GBK', { timeout: 30000 }, async t => {
  const cwd = 'C:\\评测\\记忆 工作区';
  const title = 'DSH 评测 · 中文 🧪';
  const messages = ['请记住一条历史对话记录，并只回复「已收到」。\n小林说：汉字测试 🐋 “你好”'];
  // Optionally check a real cached conversation without bundling the dataset.
  if (process.env.DSH_TEST_TIML) {
    const first = JSON.parse((await loadTimlReplay(process.env.DSH_TEST_TIML)).split('\n')[0]);
    messages.push(...first.turns.map(turn => turn.text ?? turn));
  }
  let workspace, name, prompt;
  const received = [];
  const archived = [];
  let state = { running: false, cursor: 0 };
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.setHeader('Set-Cookie', 'session=test; Path=/');
      return res.end();
    }
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) body += chunk;
    const { rpcId, method, payload } = JSON.parse(body);
    const request = payload.args.request;
    let value = {};
    switch (method) {
      case 'session/create': workspace = request.cwd; value.sessionId = 'test'; break;
      case 'session/rename': name = request.title; break;
      case 'session/state': value = state; break;
      case 'workspace/archiveSession':
        archived.push(request.sessionId);
        value = { archivedSessionIds: [...archived] };
        break;
      case 'session/prompt': prompt = request; received.push(prompt.content[0].text); break;
      case 'session/wait': value = { reason: 'idle', state: { cursor: 4 } }; break;
      case 'session/events':
        value.records = [
          ['user/message', { source: { kind: 'user', rpcId: prompt.requestId } }],
          ['request/context', { contextWindow: 1048576 }],
          ['assistant/message', { message: { content: prompt.content } }],
          ['turn/end', { reason: { kind: 'completed' } }],
        ].map(([type, data], i) => ({ type: 'event', event: { type, data, seq: i + 1, time: i } }));
        break;
      default: return res.writeHead(404).end();
    }
    res.end(JSON.stringify({ type: 'server-response', rpcId, result: { ok: true, value } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const win = process.platform === 'win32' && !process.env.DSH_EVAL_PYTHON;
  const child = spawn(process.env.DSH_EVAL_PYTHON ?? (win ? 'py' : 'python3'),
    [...(win ? ['-3'] : []), '-u', 'evaluation/web_client.py'],
    { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'gbk:replace' } });
  const exit = once(child, 'close');
  t.after(() => child.kill());
  const lines = createInterface(child.stdout)[Symbol.asyncIterator]();
  async function send(command) {
    child.stdin.write(JSON.stringify(command) + '\n');
    const result = JSON.parse((await lines.next()).value);
    assert.equal(result.ok, true, result.error);
    return result.value;
  }
  await send({ kind: 'connect', url: 'http://127.0.0.1:' + server.address().port + '/?token=local' });
  const { session } = await send({ kind: 'create', cwd, title });
  assert.equal(workspace, cwd);
  assert.equal(name, title);
  for (const text of messages) {
    const result = await send({ kind: 'turn', session, prompt: text, compact: false, timeout_ms: 3000 });
    assert.equal(result.answer, text);
    assert.equal(result.records.find(r => r.type === 'request/context')?.contextWindow, 1048576);
  }
  assert.deepEqual(received, messages);
  // The bridge never accepts an archive target from its caller.
  for (state of [{ running:true, cursor:4 }, { running:false, cursor:5 }, { running:false, cursor:4, queue:['input'] }]) {
    assert.deepEqual(await send({kind:'archive', session:'unrelated'}), { archived:0,total:1 });
  }
  assert.deepEqual(archived,[]);
  state = { running:false, cursor:4 };
  assert.deepEqual(await send({kind:'archive', session:'unrelated'}), { archived:1,total:1 });
  assert.deepEqual(archived,['test']);
  t.diagnostic(messages.length + ' messages verified');
  child.stdin.end();
  assert.equal((await exit)[0], 0);
});
