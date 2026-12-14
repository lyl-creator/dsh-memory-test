// Integration test only. Persist what a memory plugin actually receives, separately
// from the evaluator's turn records, so dropped or duplicated inputs are visible.
import { appendFileSync } from 'node:fs';

export function apply(ctx) {
  const file = process.env.DSH_TEST_WRITES;
  if (!file) return;
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'user/message' || event.data.source?.kind !== 'user') return;
    const text = event.data.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    appendFileSync(file, JSON.stringify({ session:session.id, seq:event.seq, text }) + '\n');
    ctx.emit('semantic-memory/write', session, { facts:1 });
  });
}
