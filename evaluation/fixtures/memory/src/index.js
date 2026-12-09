// Exercise the evaluation mount and event contract without running the product plugin.
export function apply(ctx) {
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next();
    if (decision.kind === 'enter') {
      ctx.emit('semantic-memory/recall', agent.session, { searched: false, candidates: [] });
    }
    return decision;
  });
}
