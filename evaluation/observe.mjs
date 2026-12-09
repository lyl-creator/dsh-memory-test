import { appendFileSync } from 'node:fs';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';

export const name = 'semantic-memory-evaluation';
export const inject = ['llm', 'compaction', 'tokenMeter'];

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
      if (section.name !== 'dsh-semantic-memory') continue;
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
      if (request.purpose === 'semantic-memory-extraction') text = '[]';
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

  let callId = 0;
  let rootSession;
  ctx.on('llm/stream', async function* (request, next) {
    const id = ++callId;
    const start = now();
    const purpose = request.purpose ?? 'conversation';
    record({
      type: 'call-start', id, purpose, provider: request.provider, model: request.model,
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
    if (event.type === 'compaction/summary') {
      record({
        type: 'compaction', session: session.id, shadowed: event.data.shadowedSeqs,
        modelCall: event.data.llmStreamCall === true,
      });
    }
    if (event.type === 'compaction/end' && event.data.error) {
      record({ type: 'compaction-error', session: session.id, reason: event.data.error });
    }
  });

  ctx.on('semantic-memory/recall', (session, decision) => {
    if (session !== rootSession) return;
    record({
      type: 'recall', searched: decision.searched, failed: decision.failed === true,
      candidates: decision.candidates.map(({ session, seq }) => ({ session, seq })),
    });
  });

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
