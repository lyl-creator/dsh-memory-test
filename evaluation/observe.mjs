import { appendFileSync, readFileSync } from 'node:fs';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';

export const name = 'semantic-memory-evaluation';
export const inject = ['llm', 'compaction', 'tokenMeter', 'systemPrompt'];

const options = JSON.parse(process.env.DSH_MEMORY_EVAL_TURN ?? '{}');
const now = () => performance.timeOrigin + performance.now();
const textOf = message => message.content.filter(block => block.type === 'text')
  .map(block => block.text).join('\n');

function record(row) {
  appendFileSync(options.trace, JSON.stringify(row) + '\n', { mode: 0o600 });
}

function injectedMemory(messages, sessionId) {
  const references = [];
  let bytes = 0;
  for (const message of messages) {
    if (message.source?.kind !== 'runtime-context') continue;
    for (const section of message.source.sections ?? []) {
      if (!['dsh-semantic-memory', 'evaluation:bm25'].includes(section.name)) continue;
      bytes += Buffer.byteLength(section.text);
      for (const line of section.text.split('\n')) {
        const match = / \[(?:(?<session>[^:\]\n]+):)?(?<seq>\d+)\]$/u.exec(line);
        if (match) references.push({ session: match.groups.session ?? sessionId, seq: Number(match.groups.seq) });
      }
    }
  }
  return { bytes, references };
}

function installMock(ctx) {
  class Mock extends LlmAdapter {
    async resolveModel(provider, model) {
      return { provider, id: model, name: model, contextWindow: 16000 };
    }

    async *stream(request) {
      let text = request.purpose === 'compaction' ? '历史对话已压缩。' : '已收到。';
      if (request.purpose === 'semantic-memory-extraction') {
        const facts = options.timlReplay ? JSON.parse(textOf(request.messages.at(-1))).sources.map(source => {
          const quote = source.text.split('\\n').at(-1).slice(0, 150);
          return { seq: source.seq, entity: '历史对话', slot: '消息' + source.seq, intent: '陈述', quote, value: quote };
        }) : [];
        text = JSON.stringify(facts);
      }
      if (!request.purpose && options.probe) {
        const visible = request.messages.filter(message => message.role === 'user').map(textOf).join('\n');
        const { expected, standalone } = options.probe;
        text = standalone ? expected[0] : expected.find(value => visible.includes(value)) ?? '未知';
      }
      const inputTokens = request.messages.reduce((sum, message) => sum + ctx.tokenMeter.estimateMessage(message), 0)
        + (request.tools?.length ? Math.ceil(JSON.stringify(request.tools).length / 4) + 4 : 0);
      const outputTokens = Math.max(1, Math.ceil(text.length / 4));
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'usage', usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['memory-eval'], new Mock());
}

export function apply(ctx) {
  if (options.mock) installMock(ctx);
  if (options.contextFile) {
    const context = JSON.parse(readFileSync(options.contextFile, 'utf8'));
    for (const [key, name] of [['questionDate', 'evaluation:date'], ['fullHistory', 'evaluation:history'], ['lexical', 'evaluation:bm25']]) {
      if (context[key]) ctx.systemPrompt.context({ name, order: 549, interpolate: false, text: context[key] });
    }
  }

  let callId = 0;
  let rootSession;
  const compactionStarts = new Map();
  ctx.on('llm/stream', async function* (request, next) {
    const id = ++callId;
    const start = now();
    const purpose = request.purpose ?? 'conversation';
    record({
      type: 'call-start', id, purpose, provider: request.provider, model: request.model, startedAt: start,
      session: request.sessionId,
      ...(purpose === 'conversation' ? { injection: injectedMemory(request.messages, request.sessionId) } : {}),
    });
    let usage;
    let firstTextAt;
    let finish = 'incomplete';
    try {
      for await (const chunk of next()) {
        if (chunk.type === 'usage') usage = chunk.usage;
        if (chunk.type === 'finish') finish = chunk.reason.kind;
        if ((chunk.type === 'text-delta' && chunk.text.trim())
            || (chunk.type === 'block-end' && chunk.block.type === 'text' && chunk.block.text.trim())) {
          firstTextAt ??= now();
        }
        yield chunk;
      }
    } catch (error) {
      finish = 'error';
      throw error;
    } finally {
      record({
        type: 'call', id, elapsedMs: now() - start, firstTextAt, finish, usage,
      });
    }
  });

  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start' && !rootSession && session.header.origin !== 'subagent') rootSession = session;
    if (session !== rootSession) return;
    if (event.type === 'turn/start' || event.type === 'turn/end') {
      record({ type: event.type, at: now(), session: session.id });
    }
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      record({ type: 'user', seq: event.seq, session: session.id });
    }
    if (event.type === 'request/context' && event.data.contextWindow) {
      record({ type: event.type, contextWindow: event.data.contextWindow, session: session.id, at: now() });
    }
    if (event.type === 'compaction/start') compactionStarts.set(event.data.compactionId, now());
    if (event.type === 'compaction/summary') {
      record({
        type: 'compaction', session: session.id, shadowed: event.data.shadowedSeqs, at: now(),
        modelCall: event.data.llmStreamCall === true,
      });
    }
    if (event.type === 'compaction/end') {
      const start = compactionStarts.get(event.data.compactionId);
      compactionStarts.delete(event.data.compactionId);
      record({ type: event.data.error ? 'compaction-error' : 'compaction-duration', session: session.id,
        elapsedMs: start === undefined ? undefined : now() - start, reason: event.data.error });
    }
  });

  ctx.on('semantic-memory/recall', (session, decision) => {
    if (session !== rootSession) return;
    record({
      type: 'recall', searched: decision.searched, failed: decision.failed === true,
      search: decision.search,
      candidates: decision.candidates?.map(({ session, seq }) => ({ session, seq })),
    });
  });
  ctx.on('semantic-memory/write', (session, measurements) => {
    if (session === rootSession) record({ type: 'memory-write', at: now(), ...measurements });
  });

  if (options.threshold) {
    ctx.on('agent/pre-step', async ({ agent, signal, step }, next) => {
      const session = agent.session;
      if (session === rootSession && step === 1) {
        const tokens = ctx.tokenMeter.measure(session).totalTokens;
        record({ type: 'pressure-check', session: session.id, tokens, threshold: options.threshold });
        if (tokens >= options.threshold) {
          const nodes = session.surface.nodes;
          const start = session.eventAt(nodes[0]).type === 'system/message' ? 1 : 0;
          if (start >= nodes.length - 1) throw new Error('达到压缩阈值，但没有可压缩的历史。');
          await ctx.compaction.compactRegion(nodes[start], nodes.at(-2), agent, signal);
        }
      }
      return next();
    }, { prepend: true });
  }
  if (options.forceCompaction) {
    ctx.on('agent/pre-step', async ({ agent, signal, step }, next) => {
      const [, ...history] = agent.session.surface.nodes;
      if (agent.session === rootSession && step === 1 && history.length) {
        await ctx.compaction.compactRegion(history[0], history.at(-1), agent, signal);
      }
      return next();
    });
  }
}
