const tokenFields = ['input', 'cacheRead', 'cacheWrite', 'output', 'total'];
const emptyTokens = () => Object.fromEntries(tokenFields.map(field => [field, 0]));
const count = value => Number.isSafeInteger(value) && value >= 0;

export function assembleTrace(rows) {
  const events = [];
  const calls = new Map();
  for (const row of rows) {
    if (row.type === 'call-start') {
      calls.set(row.id, { ...row, type: 'call', finish: 'incomplete' });
    } else if (row.type === 'call') {
      calls.set(row.id, { ...calls.get(row.id), ...row });
    } else {
      events.push(row);
    }
  }
  return [...events, ...calls.values()];
}

export function usageTokens(usage) {
  if (!usage) return null;
  const { inputTokens: input, cacheReadTokens: cacheRead = 0,
    cacheWriteTokens: cacheWrite = 0, outputTokens: output } = usage;
  if (![input, cacheRead, cacheWrite, output].every(count)) return null;
  const total = input + cacheRead + cacheWrite + output;
  if (!count(total) || (usage.totalTokens !== undefined && usage.totalTokens !== total)) return null;
  return { input, cacheRead, cacheWrite, output, total };
}

export function summarizeCalls(calls) {
  const known = emptyTokens();
  const byPurpose = Object.create(null);
  let missing = 0;
  for (const call of calls) {
    const purpose = call.purpose ?? 'unknown';
    const row = byPurpose[purpose] ??= { calls: 0, missing: 0, known: emptyTokens() };
    row.calls++;
    const tokens = usageTokens(call.usage);
    if (!tokens) {
      row.missing++;
      missing++;
      continue;
    }
    for (const field of tokenFields) {
      known[field] += tokens[field];
      row.known[field] += tokens[field];
    }
  }
  return { calls: calls.length, missing, total: calls.length && !missing ? known.total : null, known, byPurpose };
}

function normalizedAnswer(text) {
  return (text ?? '').normalize('NFKC').trim().toLowerCase()
    .replace(/^["“「『]+|["”」』。.!！\s]+$/gu, '').replace(/\s+/gu, '');
}

export function score(answer, expected, stale = []) {
  const normalized = normalizedAnswer(answer);
  return {
    correct: expected.some(value => normalizedAnswer(value) === normalized),
    stale: stale.some(value => normalizedAnswer(value) === normalized),
  };
}

const referenceKey = ({ session, seq }) => `${session}:${seq}`;

export function observeProbe(records, evidence) {
  const gate = records.filter(row => row.type === 'recall');
  const calls = records.filter(row => row.type === 'call' && row.purpose === 'conversation');
  const keys = new Set(evidence.map(referenceKey));
  const found = new Set(gate.flatMap(row => row.candidates.map(referenceKey)));
  const injected = new Set(calls.flatMap(row => row.injection?.references.map(referenceKey) ?? []));
  const coverage = set => keys.size ? [...keys].filter(key => set.has(key)).length / keys.size : null;
  return {
    searched: gate.length ? gate.some(row => row.searched) : null,
    searchFailed: gate.some(row => row.failed),
    candidateRecall: gate.length ? coverage(found) : null,
    injectionRecall: gate.length ? coverage(injected) : null,
    injectedBytes: calls.reduce((total, row) => total + (row.injection?.bytes ?? 0), 0),
  };
}

export function timing(records, wallMs) {
  const start = records.find(row => row.type === 'turn/start')?.at;
  const end = records.findLast(row => row.type === 'turn/end')?.at;
  const first = records.filter(row => row.type === 'call' && row.purpose === 'conversation'
    && Number.isFinite(row.firstTextAt)).reduce((earliest, row) => Math.min(earliest, row.firstTextAt), Infinity);
  return {
    wallMs,
    turnMs: start !== undefined && end >= start ? end - start : null,
    ttftMs: start !== undefined && first >= start && Number.isFinite(first) ? first - start : null,
  };
}

function average(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function percentiles(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const at = p => sorted.length ? sorted[Math.ceil(sorted.length * p) - 1] : null;
  return { p50: at(0.5), p95: at(0.95) };
}

function reportGroup(variant, rows) {
  const valid = rows.filter(row => row.status === 'ok');
  const probes = valid.filter(row => row.probe.searched !== null && !row.probe.searchFailed);
  const required = probes.filter(row => row.needsMemory);
  const optional = probes.filter(row => !row.needsMemory);
  const where = (field, predicate) => average(probes.filter(predicate)
    .map(row => row.probe[field]).filter(Number.isFinite));
  const complete = valid.filter(row => row.tokens.total !== null);
  const cacheRead = complete.reduce((sum, row) => sum + row.tokens.known.cacheRead, 0);
  const input = complete.reduce((sum, row) => sum + row.tokens.known.total - row.tokens.known.output, 0);
  const categories = [...new Set(valid.map(row => row.category))];
  const distances = [...new Set(valid.map(row => row.evidenceDistance).filter(Number.isFinite))].sort((a, b) => a - b);
  const memoryCases = valid.filter(row => row.needsMemory);
  const extraTurns = [...new Set(memoryCases.map(row => row.extraTurns).filter(Number.isFinite))].sort((a, b) => a - b);
  const accuracy = subset => average(subset.map(row => Number(row.correct)));

  return {
    id: variant.id, contextBytes: variant.contextBytes,
    runs: rows.length, valid: valid.length, accuracy: accuracy(valid),
    staleRate: average(valid.filter(row => row.testsStale).map(row => Number(row.stale))),
    gateObserved: probes.length, gateErrors: valid.filter(row => row.probe.searchFailed).length,
    gateFalseNegative: average(required.map(row => Number(!row.probe.searched))),
    gateFalsePositive: average(optional.map(row => Number(row.probe.searched))),
    candidateRecall: where('candidateRecall', row => row.needsMemory),
    injectionRecall: where('injectionRecall', row => row.needsMemory),
    injectedBytes: average(valid.map(row => row.probe.injectedBytes)),
    completeUsage: complete.length,
    averageTokens: average(complete.map(row => row.tokens.total)),
    cacheReadShare: input ? cacheRead / input : null,
    ttft: percentiles(valid.map(row => row.timing.ttftMs)),
    turn: percentiles(valid.map(row => row.timing.turnMs)),
    categories: categories.map(category => {
      const subset = valid.filter(row => row.category === category);
      return { category, n: subset.length, accuracy: accuracy(subset) };
    }),
    retention: distances.map(distance => {
      const subset = valid.filter(row => row.evidenceDistance === distance);
      return { distance, n: subset.length, accuracy: accuracy(subset) };
    }),
    controlledRetention: extraTurns.map(distance => {
      const subset = memoryCases.filter(row => row.extraTurns === distance);
      return { distance, n: subset.length, accuracy: accuracy(subset) };
    }),
  };
}

function pair(baseline, candidate, rows) {
  const key = row => JSON.stringify([row.caseId, row.repetition]);
  const reference = new Map(rows.filter(row => row.variant === baseline).map(row => [key(row), row]));
  const matched = rows.filter(row => row.variant === candidate)
    .map(row => [reference.get(key(row)), row])
    .filter(([left, right]) => left?.status === 'ok' && right.status === 'ok');
  const pairedUsage = matched.filter(([left, right]) => left.tokens.total !== null && right.tokens.total !== null);
  const baselineTokens = pairedUsage.reduce((sum, [left]) => sum + left.tokens.total, 0);
  const candidateTokens = pairedUsage.reduce((sum, [, right]) => sum + right.tokens.total, 0);
  return {
    baseline, candidate, pairs: matched.length, tokenPairs: pairedUsage.length,
    baselineTokens: pairedUsage.length ? baselineTokens : null,
    candidateTokens: pairedUsage.length ? candidateTokens : null,
    tokenSavings: baselineTokens ? 1 - candidateTokens / baselineTokens : null,
    accuracyDelta: average(matched.map(([left, right]) => Number(right.correct) - Number(left.correct))),
    fixed: matched.filter(([left, right]) => !left.correct && right.correct).length,
    regressed: matched.filter(([left, right]) => left.correct && !right.correct).length,
  };
}

export function summary(variants, rows) {
  const groups = variants.map(variant => reportGroup(variant, rows.filter(row => row.variant === variant.id)));
  const baseline = variants.some(variant => variant.id === 'native') ? 'native' : null;
  const pairs = baseline ? variants.filter(variant => variant.id !== baseline)
    .map(variant => pair(baseline, variant.id, rows)) : [];
  for (const ablation of ['no-gate', 'native-compaction']) {
    if (variants.some(variant => variant.id === ablation) && variants.some(variant => variant.id === 'full')) {
      pairs.push(pair(ablation, 'full', rows));
    }
  }
  return { groups, pairs };
}
