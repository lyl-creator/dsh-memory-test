import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const inject = ['connection', 'sessions', 'llm', 'agents', 'tokenMeter'];
const managed = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const text = value => typeof value === 'string' && value.trim() && Buffer.byteLength(value) <= 2_000_000;

export function apply(ctx) {
  const root = resolve(process.env.DSH_EVAL_REPLAY_ROOT ?? fileURLToPath(new URL('../data/gui-runs', import.meta.url)));
  const pending = new Map();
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
        return Response.json({ cancelled: true });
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
      pending.set(sessionId, { requestId, user, assistant, expires: Date.now() + 120_000 });
      return Response.json({ queued: true });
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
    const { assistant: message } = entry;
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: message };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: message } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}
