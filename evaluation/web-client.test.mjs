import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply as installBridge } from './replay-web.mjs';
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
  const sockets = new Set();
  let waits = 0;
  let delivered = false;
  let flavor = 'legacy';
  let state = { running: false, cursor: 0 };
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.setHeader('Set-Cookie', 'session=test; Path=/');
      return res.end();
    }
    sockets.add(req.socket);
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) body += chunk;
    if (req.url === '/api/dsh-eval-replay') {
      const message = JSON.parse(body);
      if (message.waitMs) {
        delivered = true;
        const event = { type:'turn/end', seq:4, time:1, data:{reason:{kind:'completed'}} };
        return res.end(JSON.stringify({ requestId:message.requestId, cursor:4, events:[event] }));
      }
      return res.end(JSON.stringify({ queued:true, notify:flavor === 'gap' }));
    }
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
      case 'session/wait': waits++; value = { reason: 'idle', state: { cursor: 4 } }; break;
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
  assert.equal(sockets.size, 1, 'reuse the same HTTP connection for all RPCs');
  // An older bridge, or one missing events, should read the committed history
  // once. Never resubmit the prompt to recover the notification.
  for (flavor of ['legacy','gap']) {
    const text = '回放通知 ' + flavor;
    const before = waits;
    const result = await send({kind:'turn', session, prompt:text, assistant:text, compact:false, timeout_ms:3000});
    assert.equal(result.answer,text);
    assert.equal(waits,before+1);
    assert.equal(received.filter(t=>t===text).length,1);
    assert.equal(delivered,flavor==='gap');
  }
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

test('recorded replay waits for post-turn activity even if turn/end predates the wait', async t => {
  const root = await mkdtemp(join(tmpdir(),'dsh-watch-'));
  const cwd = join(root,randomUUID(),'workspaces','run-000000');
  await mkdir(cwd,{recursive:true});
  t.after(()=>rm(root,{recursive:true,force:true}));
  const session = { id:'check', header:{cwd}, seq:1 };
  const idle = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const agent = { session, inbox:{nextTurn:[], nextStep:[]}, whenIdle() {
    entered.resolve();
    return idle.promise;
  } };
  const handlers = {};
  const previous = process.env.DSH_EVAL_REPLAY_ROOT;
  try {
    process.env.DSH_EVAL_REPLAY_ROOT = root;
    installBridge({
      sessions:new Map([[session.id,session]]), agents:new Map([[session.id,agent]]),
      on(name,callback){handlers[name]=callback;}, effect(setup){setup();},
      connection:{fetch:{register(route){handlers.send=route.fetch;}}},
    });
  } finally {
    if (previous === undefined) delete process.env.DSH_EVAL_REPLAY_ROOT;
    else process.env.DSH_EVAL_REPLAY_ROOT = previous;
  }
  const requestId=randomUUID();
  const send = async body => (await handlers.send({
    method:'POST', json:async()=>({sessionId:session.id,requestId,...body}),
  })).json();
  const user='历史输入';
  assert.equal((await send({user,assistant:'历史回复',notify:true})).notify,true);
  const source={kind:'user',rpcId:requestId};
  function emit(type,data) {
    handlers['session/event'](session,{type,data,seq:session.seq++});
  }
  emit('user/message',{source});
  const stream=handlers['llm/stream']({sessionId:session.id,
    messages:[{role:'user',source,content:[{type:'text',text:user}]}]});
  for await (const chunk of stream) assert.ok(chunk.type);
  emit('turn/end',{reason:{kind:'completed'}});
  assert.ok((await send({requestId:randomUUID(),waitMs:200})).fallback);
  const result=send({waitMs:2000});
  await entered.promise;
  // Simulate a post-turn plugin still draining before the next prompt.
  emit('session/title',{});
  idle.resolve();
  const notice=await result;
  assert.deepEqual(notice.events.map(e=>e.seq),[1,2,3]);
  assert.equal(notice.cursor,3);
  assert.ok((await send({waitMs:200})).fallback);
  const queued=await send({user,assistant:'历史回复',notify:true});
  assert.ok(queued.notify);
  await send({cancel:true});
  assert.ok((await send({waitMs:200})).fallback);
});
