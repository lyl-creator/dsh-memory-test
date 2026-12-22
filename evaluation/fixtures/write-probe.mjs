// Integration test only. Persist what a memory plugin actually receives, separately
// from the evaluator's turn records, so dropped or duplicated inputs are visible.
import { appendFileSync } from 'node:fs';

export function apply(ctx) {
  const file = process.env.DSH_TEST_WRITES;
  if (!file) return;
  const first = new WeakMap();
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'user/message' || event.data.source?.kind !== 'user') return;
    const text = event.data.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    appendFileSync(file, JSON.stringify({ session:session.id, seq:event.seq, text }) + '\n');
    if (!first.has(session)) first.set(session,event.seq);
    ctx.emit('semantic-memory/write', session, { facts:1, codeBytes:16, writeMs:2, private:'private-fixture-only' });
    ctx.emit('semantic-memory/recall', session, {
      searched:true, candidates:[{session:session.id,seq:first.get(session),text:'private-fixture-only'}],
      search:{scannedFacts:1, elapsedMs:3, query:'private-fixture-only'},
    });
  });
}
