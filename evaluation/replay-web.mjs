import { readFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const inject = ['connection', 'sessions', 'llm', 'agents', 'tokenMeter'];
const managed = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const text = value => typeof value === 'string' && value.trim() && Buffer.byteLength(value) <= 2_000_000;

// Resolve from the running host, never from the evaluator's directory. A manual
// Web connection may not be the installation currently selected in the GUI.
function runtimeVersion() {
  if (isAbsolute(process.argv[1] ?? '')) {
    const host = createRequire(process.argv[1]);
    for (const name of ['@deepseek-ai/dsh-app-boot', '@deepseek-ai/dsh']) {
      try {
        const pkg = JSON.parse(readFileSync(host.resolve(name + '/package.json'), 'utf8'));
        if (pkg.name === name && pkg.version) return pkg.version;
      } catch { /* Some bundled desktop launches do not expose the manifest. */ }
    }
  }
  return process.env.DSH_EVAL_MANAGED_VERSION || undefined;
}

// Retain only measurements for an explicitly armed evaluation turn. Do not
// serialize plugin context, extracted facts, other session IDs or answer text.
const measurement = value => Number.isFinite(value) && value >= 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
const ref = (id, session, seq) => ({ session: session === id ? id : 'external', seq });
function observedInjection(messages, sessionId) {
  if (!Array.isArray(messages)) return;
  const references = [];
  let bytes = 0;
  for (const message of messages) {
    if (message?.source?.kind !== 'runtime-context' || !Array.isArray(message.source.sections)) continue;
    for (const section of message.source.sections) {
      if (section?.name !== 'dsh-semantic-memory' || typeof section.text !== 'string') continue;
      bytes += Buffer.byteLength(section.text);
      for (const line of section.text.split(/\r?\n/u)) {
        const match = / \[(?:([^:\]\n]+):)?(\d+)\]$/u.exec(line);
        if (match && count(Number(match[2]))) references.push(ref(sessionId, match[1] ?? sessionId, Number(match[2])));
        if (references.length > 4096) return;
      }
    }
  }
  // An unfamiliar non-empty format cannot prove that no evidence was injected.
  return { bytes, references: bytes && !references.length ? undefined : references };
}

export function apply(ctx) {
  const harnessVersion = runtimeVersion();
  const root = resolve(process.env.DSH_EVAL_REPLAY_ROOT ?? fileURLToPath(new URL('../data/gui-runs', import.meta.url)));
  const pending = new Map();
  const observations = new WeakMap();
  const verifiedSessions = new Map();
  let ownedRootPromise;
  async function verifyWorkspace(sessionId, session) {
    const cwd = session?.header?.cwd;
    if (!cwd) return null;
    const cached = verifiedSessions.get(sessionId);
    if (cached && cached.cwd === cwd) return cached.kind;
    ownedRootPromise ??= realpath(root).catch(() => null);
    const [actual, ownedRoot] = await Promise.all([realpath(cwd).catch(() => null), ownedRootPromise]);
    const rel = actual && ownedRoot && relative(ownedRoot, actual);
    const parts = rel && !isAbsolute(rel) ? rel.split(sep) : [];
    let kind = null;
    if (parts.length === 3 && managed.test(parts[0])) {
      if (parts[1] === 'judge-workspaces' && /^[0-9]{5,}$/u.test(parts[2])) kind = 'judge';
      else if (parts[1] === 'workspaces' && /^run-[0-9]+$/u.test(parts[2])) kind = 'run';
    }
    if (kind) verifiedSessions.set(sessionId, { cwd, kind });
    return kind;
  }
  ctx.on('session/disposed', session => { verifiedSessions.delete(session.id); });
  function readObservation(session, requestId) {
    const turn = observations.get(session);
    if (!turn?.matched || turn.requestId !== requestId) return;
    // Keep the same snapshot for a lost notification followed by a history read.
    turn.sealed = true;
    return { records: turn.records, injection: turn.injection?.bytes || turn.recall ? turn.injection : undefined };
  }
  ctx.on('semantic-memory/recall', (session, decision) => {
    const turn = observations.get(session);
    if (!turn?.matched || turn.sealed || !decision || turn.records.length >= 128) return;
    const { searched, failed, search, candidates, preRerankCandidates } = decision;
    if (typeof searched !== 'boolean' && failed !== true) return;
    const event = { type:'recall', searched:typeof searched === 'boolean' ? searched : null, failed:failed === true };
    const searchInfo = {};
    if (count(search?.scannedFacts)) searchInfo.scannedFacts = search.scannedFacts;
    if (count(search?.topK)) searchInfo.topK = search.topK;
    if (count(search?.hashBits)) searchInfo.hashBits = search.hashBits;
    for (const key of ['elapsedMs', 'hashMs', 'rerankMs']) {
      if (measurement(search?.[key])) searchInfo[key] = search[key];
    }
    if (Object.keys(searchInfo).length) event.search = searchInfo;
    if (Array.isArray(candidates) && candidates.length <= 4096 &&
        candidates.every(c => typeof c?.session === 'string' && count(c.seq))) {
      event.candidates = candidates.map(c => ref(session.id, c.session, c.seq));
    }
    if (Array.isArray(preRerankCandidates) && preRerankCandidates.length <= 4096 &&
        preRerankCandidates.every(c => typeof c?.session === 'string' && count(c.seq))) {
      event.preRerankCandidates = preRerankCandidates.map(c => ref(session.id, c.session, c.seq));
    }
    turn.recall = true;
    turn.records.push(event);
  }, { global:true });
  ctx.on('semantic-memory/write', (session, values) => {
    const turn = observations.get(session);
    if (!turn?.matched || turn.sealed || !values || turn.records.length >= 128) return;
    const event = { type:'memory-write', at:Date.now() };
    for (const key of ['facts','codeBytes','databaseBytes','inserted','updated','evicted','deleted','entities','intents','slots']) {
      if (count(values[key])) event[key] = values[key];
    }
    for (const key of ['ruleExtractionMs','modelExtractionMs','writeMs']) {
      if (measurement(values[key])) event[key] = values[key];
    }
    turn.records.push(event);
  }, { global:true });
  ctx.on('semantic-memory/compress', (session, values) => {
    const turn = observations.get(session);
    if (!turn?.matched || turn.sealed || !values || turn.records.length >= 128) return;
    const event = { type:'memory-compress', at:Date.now() };
    for (const key of ['beforeTokens','afterTokens','mergedFacts']) {
      if (count(values[key])) event[key] = values[key];
    }
    if (measurement(values.elapsedMs)) event.elapsedMs = values.elapsedMs;
    turn.records.push(event);
  }, { global:true });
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
    if (event.type === 'user/message' && event.data.source?.kind === 'user') {
      const turn = observations.get(session);
      if (turn) {
        if (event.data.source.rpcId !== turn.requestId || turn.matched) observations.delete(session);
        else turn.matched = true;
      }
    }
    const watch = watches.get(session.id);
    if (!watch || watch.session !== session) return;
    if (watch.events.length >= 512) return release(session.id, watch);
    watch.events.push(event);
    if (event.type === 'user/message' && event.data.source?.kind === 'user') {
      if (event.data.source.rpcId !== watch.requestId || watch.matched) return release(session.id, watch);
      watch.matched = true;
    }
    if (watch.matched && event.type === 'turn/end') watch.signal(true);
  }, { global: true, prepend: true });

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
      return Response.json({ requestId, cursor: watch.session.seq - 1, events: watch.events,
        observation: readObservation(watch.session, requestId) });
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
      if (request.method === 'GET') return Response.json({ version: 1, judge: true, pressure: true, harnessVersion, memoryEvents:true });
      const input = await request.json().catch(() => null);
      if (typeof input?.sessionId !== 'string' || (!input.selection && (typeof input.requestId !== 'string' || !managed.test(input.requestId)))) {
        return Response.json({ error: '无效的回放请求' }, { status: 400 });
      }
      const { sessionId, requestId, user, assistant } = input;
      const existing = pending.get(sessionId);
      if (input.cancel === true) {
        if (existing?.requestId === requestId) pending.delete(sessionId);
        const session = ctx.sessions.get(sessionId);
        if (observations.get(session)?.requestId === requestId) observations.delete(session);
        const watch = watches.get(sessionId);
        if (watch?.requestId === requestId) release(sessionId, watch);
        return Response.json({ cancelled: true });
      }
      if (Number.isInteger(input.waitMs) && input.waitMs > 0 && input.waitMs <= 2000) {
        return notification(sessionId, requestId, input.waitMs);
      }
      const session = ctx.sessions.get(sessionId);
      const workspaceKind = await verifyWorkspace(sessionId, session);
      if (input.selection && workspaceKind === 'judge') {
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
      if (input.selection || workspaceKind !== 'run') {
        return Response.json({ error: '该会话不属于评测工作区' }, { status: 403 });
      }
      if (!session) return Response.json({ error: '评测会话已关闭' }, { status: 404 });
      if (input.measure === true && user === undefined && assistant === undefined) {
        return Response.json({ tokens: ctx.tokenMeter.measure(session).totalTokens });
      }
      if (input.readObservation === true) {
        return Response.json({ requestId, observation:readObservation(session, requestId) });
      }
      const live = input.observe === true && user === undefined && assistant === undefined;
      if (!live && (!text(user) || !text(assistant))) return Response.json({ error: '无效的历史消息' }, { status: 400 });
      for (const [id, value] of pending) if (value.expires < Date.now()) pending.delete(id);
      if (pending.has(sessionId)) return Response.json({ error: '该会话已有回放等待处理' }, { status: 409 });
      let idle = false;
      if (!live) {
        const agent = ctx.agents.get(sessionId);
        if (!agent || agent.session !== session || agent.status === 'running' ||
            agent.inbox.nextTurn.length || agent.inbox.nextStep.length) {
          return Response.json({ busy: true });
        }
        idle = true;
      }
      if (input.observe === true) observations.set(session, { requestId, records:[], matched:false });
      if (live) return Response.json({ observing:true });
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
      const reply = { queued: true, notify, idle, cursor: session.seq - 1 };
      if (input.measure === true) reply.tokens = ctx.tokenMeter.measure(session).totalTokens;
      return Response.json(reply);
    },
  }));

  ctx.on('llm/stream', async function* (request, next) {
    if (!request.purpose && request.sessionId) {
      const turn = observations.get(ctx.sessions.get(request.sessionId));
      if (turn?.matched && !turn.sealed && !turn.injection) turn.injection = observedInjection(request.messages, request.sessionId);
    }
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
