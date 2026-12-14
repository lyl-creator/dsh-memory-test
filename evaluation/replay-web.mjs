import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const inject = ['connection', 'sessions', 'llm', 'agents', 'tokenMeter'];
const managed = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const text = value => typeof value === 'string' && value.trim() && Buffer.byteLength(value) <= 2_000_000;

export function apply(ctx) {
  const root = resolve(process.env.DSH_EVAL_REPLAY_ROOT ?? fileURLToPath(new URL('../data/gui-runs', import.meta.url)));
  const pending = new Map();
  // Arm before the prompt: short turns can finish before the client starts waiting.
  // This observer never blocks the Harness event loop or replaces a session write.
  const watches = new Map();
  function release(id, watch) {
    if (!watch || watches.get(id) !== watch) return;
    watches.delete(id);
    clearTimeout(watch.expiry);
    watch.signal(false);
  }
  ctx.on('session/event', (session, event) => {
    const watch = watches.get(session.id);
    if (!watch || watch.session !== session) return;
    if (watch.events.length >= 512) return release(session.id, watch);
    watch.events.push(event);
    if (event.type === 'user/message' && event.data.source?.kind === 'user') {
      if (event.data.source.rpcId !== watch.requestId || watch.matched) return release(session.id, watch);
      watch.matched = true;
    }
    if (watch.matched && event.type === 'turn/end') watch.signal(true);
  }, { global: true });

  async function notification(sessionId, requestId, waitMs) {
    const watch = watches.get(sessionId);
    const fallback = () => Response.json({ fallback: true });
    if (!watch || watch.requestId !== requestId) return fallback();
    let timer;
    try {
      const agent = ctx.agents.get(sessionId);
      if (!agent || agent.session !== watch.session) return fallback();
      const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(false), waitMs); });
      if (!await Promise.race([watch.done, timeout])) return fallback();
      // turn/end can precede post-turn hooks. Wait for the same idle barrier as
      // session/wait, outside the event listener, before releasing the next turn.
      if (!await Promise.race([agent.whenIdle().then(() => true), timeout])) return fallback();
      if (watches.get(sessionId) !== watch || !watch.consumed || ctx.agents.get(sessionId) !== agent ||
          agent.status === 'running' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length) return fallback();
      return Response.json({ requestId, cursor: watch.session.seq - 1, events: watch.events });
    } catch {
      return fallback();
    } finally {
      clearTimeout(timer);
      release(sessionId, watch);
    }
  }
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/dsh-eval-replay', methods: ['GET', 'POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.method === 'GET') return Response.json({ version: 1, judge: true, pressure: true });
      const input = await request.json().catch(() => null);
      if (typeof input?.sessionId !== 'string' || (!input.selection && (typeof input.requestId !== 'string' || !managed.test(input.requestId)))) {
        return Response.json({ error: '无效的回放请求' }, { status: 400 });
      }
      const { sessionId, requestId, user, assistant } = input;
      const existing = pending.get(sessionId);
      if (input.cancel === true) {
        if (existing?.requestId === requestId) pending.delete(sessionId);
        const watch = watches.get(sessionId);
        if (watch?.requestId === requestId) release(sessionId, watch);
        return Response.json({ cancelled: true });
      }
      if (Number.isInteger(input.waitMs) && input.waitMs > 0 && input.waitMs <= 2000) {
        return notification(sessionId, requestId, input.waitMs);
      }
      const cwd = ctx.sessions.get(sessionId)?.header.cwd;
      const actual = cwd && await realpath(cwd).catch(() => null);
      const ownedRoot = await realpath(root).catch(() => null);
      const path = actual && ownedRoot && relative(ownedRoot, actual);
      const parts = path && !isAbsolute(path) ? path.split(sep) : [];
      if (input.selection && parts.length === 3 && managed.test(parts[0])
          && parts[1] === 'judge-workspaces' && /^[0-9]{5,}$/u.test(parts[2])) {
        // session/selectModel also persists a global default. Only change this new judge session.
        const agent = ctx.agents.get(sessionId);
        const { provider, model } = input.selection;
        if (!agent || ![provider, model].every(v => typeof v === 'string' && /^[\w.:/-]{1,180}$/u.test(v))) {
          return Response.json({ error: '无效的裁判会话或模型' }, { status: 400 });
        }
        try {
          await ctx.llm.resolveCallConfig({ provider, model });
          agent.model.select({ provider, model });
          const selected = agent.model.current();
          return Response.json({ selected: { provider: selected.provider, model: selected.model } });
        } catch {
          return Response.json({ error: '裁判模型不可用' }, { status: 400 });
        }
      }
      if (input.selection || parts.length !== 3 || !managed.test(parts[0]) || parts[1] !== 'workspaces' || !/^run-[0-9]+$/u.test(parts[2])) {
        return Response.json({ error: '该会话不属于评测工作区' }, { status: 403 });
      }
      if (input.measure === true) {
        const session = ctx.sessions.get(sessionId);
        if (!session) return Response.json({ error: '评测会话已关闭' }, { status: 404 });
        return Response.json({ tokens: ctx.tokenMeter.measure(session).totalTokens });
      }
      if (!text(user) || !text(assistant)) return Response.json({ error: '无效的历史消息' }, { status: 400 });
      for (const [id, value] of pending) if (value.expires < Date.now()) pending.delete(id);
      if (pending.has(sessionId)) return Response.json({ error: '该会话已有回放等待处理' }, { status: 409 });
      const session = ctx.sessions.get(sessionId);
      const notify = input.notify === true && Boolean(session);
      if (notify) {
        release(sessionId, watches.get(sessionId));
        const { promise: done, resolve: signal } = Promise.withResolvers();
        const watch = { session, requestId, done, signal, events: [], matched: false, consumed: false };
        watch.expiry = setTimeout(() => release(sessionId, watch), 120_000);
        watch.expiry.unref();
        watches.set(sessionId, watch);
      }
      pending.set(sessionId, { requestId, user, assistant, expires: Date.now() + 120_000 });
      return Response.json({ queued: true, notify });
    },
  }));

  ctx.on('llm/stream', async function* (request, next) {
    const entry = !request.purpose && pending.get(request.sessionId);
    if (!entry || entry.expires < Date.now()) {
      yield* next();
      return;
    }
    const last = request.messages.findLast(message => message.role === 'user' && message.source?.kind === 'user');
    if (last?.source?.rpcId !== entry.requestId) {
      yield* next();
      return;
    }
    pending.delete(request.sessionId);
    if (!last.content.some(block => block.type === 'text' && block.text === entry.user)) {
      throw new Error('评测用户消息与预置历史不一致');
    }
    const watch = watches.get(request.sessionId);
    if (watch?.requestId === entry.requestId) watch.consumed = true;
    const { assistant: message } = entry;
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: message };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: message } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}
