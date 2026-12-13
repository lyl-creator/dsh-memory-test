// Test-only adapter for a private Web profile. It never sends a request to a provider.
import { LlmAdapter } from '@deepseek-ai/dsh-llm';

export const inject = ['llm'];

class Fixture extends LlmAdapter {
  async resolveModel(provider, model) {
    return { provider, id: model, name: model, context: { contextWindow: 180000 } };
  }

  async *stream(request) {
    const text = request.model === 'judge-fixture'
      ? JSON.stringify({ verdict: 'correct', reason: '独立测试裁判。' }) : '已收到。';
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text };
    yield { type: 'block-end', index: 0, block: { type: 'text', text } };
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

export function apply(ctx) {
  ctx.llm.registerAdapter(['memory-eval'], new Fixture());
}
