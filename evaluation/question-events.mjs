import { randomUUID } from 'node:crypto';

export function skipAnswer(item, session) {
  if (!session || item.agentId !== session || item.event !== 'user-questions/request') return null;
  const questions = item.request?.questions;
  if (!Array.isArray(questions) || questions.length === 0
    || !questions.every(question => typeof question?.id === 'string' && question.intent === undefined)) return null;
  return { answers: questions.map(({ id }) => ({ id, selected: [] })) };
}

export async function openQuestionEvents({ origin, cookie }) {
  const endpoint = new URL('/api/remote.mux', origin);
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
  const headers = { Cookie: cookie, Origin: origin };
  const socket = new WebSocket(endpoint, { headers });
  const streamId = randomUUID();
  let active;
  let clientId;
  let connected = false;

  async function answerEvent(eventId, outcome) {
    const method = '$events/result';
    try {
      const response = await fetch(origin + '/api/' + method, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'client-request', method, rpcId: randomUUID(), payload: { args: { clientId, eventId, outcome } },
        }),
        redirect: 'error', signal: AbortSignal.timeout(10000),
      });
      return response.ok && (await response.json()).result?.ok === true;
    } catch {
      return false;
    }
  }

  function handleEvent(item) {
    const owner = active;
    const answer = skipAnswer(item, owner?.session);
    const reply = answerEvent(item.eventId, answer ? { kind: 'result', value: answer } : { kind: 'next' });
    if (answer) {
      owner.pending.push(reply.then(accepted => {
        if (accepted) owner.events.push({
          type: 'web-question-skipped', session: owner.session, at: Date.now(), count: answer.answers.length,
        });
      }));
    }
  }

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(), 10000);
      function fail() {
        connected = false;
        clearTimeout(timer);
        reject(new Error('Harness Web 的澄清问题连接不可用'));
      }
      socket.addEventListener('open', () => {
        socket.send(JSON.stringify({ type: 'open', streamId, endpoint: '$events', payload: { args: {} } }));
      }, { once: true });
      socket.addEventListener('close', fail, { once: true });
      socket.addEventListener('error', fail, { once: true });
      socket.addEventListener('message', event => {
        let frame;
        try {
          frame = JSON.parse(event.data);
        } catch {
          fail();
          return;
        }
        if (frame?.streamId !== streamId) return;
        if (frame.type !== 'item') {
          fail();
          return;
        }
        const item = frame.value;
        if (item?.type === 'ready') {
          clientId = item.clientId;
          connected = true;
          clearTimeout(timer);
          resolve();
        } else if (item?.type === 'waterfall') {
          handleEvent(item);
        }
      });
    });
  } catch (error) {
    socket.close();
    throw error;
  }

  return {
    begin(session) {
      if (!connected) throw new Error('Harness Web 的澄清问题连接已断开，请重新开始评测');
      active = { session, events: [], pending: [] };
    },
    async finish() {
      const owner = active;
      active = undefined;
      if (!owner) return [];
      await Promise.all(owner.pending);
      return owner.events;
    },
    close: () => socket.close(),
  };
}
