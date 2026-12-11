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
  const cache = { calls: 0, read: 0, input: 0 };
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
    if (count(call.usage.cacheReadTokens)) {
      cache.calls++;
      cache.read += tokens.cacheRead;
      cache.input += tokens.input + tokens.cacheRead + tokens.cacheWrite;
    }
    for (const field of tokenFields) {
      known[field] += tokens[field];
      row.known[field] += tokens[field];
    }
  }
  return { calls: calls.length, missing, total: calls.length && !missing ? known.total : null, known, byPurpose, cache };
}

export function cacheHitMetrics(complete) {
  const cache = { calls: 0, read: 0, input: 0, totalCalls: 0 };
  for (const tokens of complete) {
    cache.totalCalls += tokens.calls ?? 0;
    cache.calls += tokens.cache?.calls ?? 0;
    cache.read += tokens.cache?.read ?? 0;
    cache.input += tokens.cache?.input ?? 0;
  }
  const cacheHitRate = cache.input ? cache.read / cache.input : null;
  return { cacheHitRate, cacheReadShare: cacheHitRate, cache };
}

function normalizedAnswer(text) {
  return (text ?? '').normalize('NFKC').trim().toLowerCase()
    .replace(/^["“「『]+|["”」』。.!！\s]+$/gu, '').replace(/\s+/gu, '');
}

export function score(answer, expected, stale = [], staleMatch) {
  const normalized = normalizedAnswer(answer);
  const correct = expected.some(value => normalizedAnswer(value) === normalized);
  const matchesSpan = value => (answer ?? '').split(/[。！？；，、;!?\n]/u).some(sentence => {
    const text = normalizedAnswer(sentence);
    const position = text.indexOf(value);
    return position >= 0 && !/(?:不要|不能|不再|不应|不该|否|别|勿|并非|不是|以前|原先|旧值)/u.test(text.slice(0, position));
  });
  return { correct, stale: !correct && stale.some(value => {
    const old = normalizedAnswer(value);
    return Boolean(old) && (staleMatch === 'span' ? matchesSpan(old) : old === normalized);
  }) };
}

const referenceKey = ({ session, seq }) => `${session}:${seq}`;

export function observeProbe(records, evidence) {
  const gate = records.filter(row => row.type === 'recall');
  const calls = records.filter(row => row.type === 'call' && row.purpose === 'conversation');
  const keys = new Set(evidence.map(referenceKey));
  const found = new Set(gate[0]?.candidates.map(referenceKey));
  const injected = new Set(calls[0]?.injection?.references.map(referenceKey));
  const coverage = set => keys.size ? [...keys].filter(key => set.has(key)).length / keys.size : null;
  return {
    searched: gate[0]?.searched ?? null,
    searchFailed: gate.some(row => row.failed),
    candidateRecall: gate.length ? coverage(found) : null,
    injectionRecall: gate.length ? coverage(injected) : null,
    injectedBytes: calls.some(row => row.injection) ? calls.reduce((total, row) => total + (row.injection?.bytes ?? 0), 0) : null,
  };
}

export function timing(records, wallMs, submittedAt) {
  const start = submittedAt ?? records.find(row => row.type === 'turn/start')?.at;
  const ended = records.findLast(row => row.type === 'turn/end')?.at;
  const lastWrite = records.findLast(row => row.type === 'memory-write')?.at;
  const end = ended === undefined ? ended : Math.max(ended, lastWrite ?? ended);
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

function replayPerformance(turns) {
  const events = turns.flatMap(row => row.events);
  const writes = events.filter(row => row.type === 'memory-write');
  const elapsed = row => row.search?.elapsedMs;
  const byCompaction = [false, true].map(compacted => {
    const selected = turns.filter(row => Boolean(row.compactions) === compacted && !row.error && !row.recordedAssistant);
    const fullUsage = selected.filter(row => row.tokens.total !== null);
    return { compacted, turns: selected.length,
      ttft: percentiles(selected.map(row => row.timing.ttftMs)),
      turn: percentiles(selected.map(row => row.timing.turnMs)),
      averageInputTokens: average(fullUsage.map(row => row.tokens.total - row.tokens.known.output)),
      auxiliaryCalls: selected.reduce((total, row) => total + row.tokens.calls - (row.tokens.byPurpose.conversation?.calls ?? 0)
        + row.events.filter(event => event.type === 'auxiliary-unmetered').length, 0),
    };
  });
  return {
    byCompaction,
    lookup: percentiles(events.filter(row => row.type === 'recall').map(elapsed)),
    ruleExtraction: percentiles(writes.map(row => row.ruleExtractionMs)),
    modelExtraction: percentiles(writes.map(row => row.modelExtractionMs).filter(value => value > 0)),
    write: percentiles(writes.map(row => row.writeMs)),
    compaction: percentiles(events.filter(row => row.type === 'compaction-duration').map(row => row.elapsedMs)),
  };
}

function compareIndex(turns) {
  const key = row => JSON.stringify([row.conversationId, row.repetition, row.turn]);
  const floats = new Map(turns.filter(row => row.variant === 'float' && !row.error).map(row => [key(row), row]));
  const sizes = new Map();
  const searches = new Map();
  for (const dsh of turns.filter(row => row.variant === 'full' && !row.error)) {
    const float = floats.get(key(dsh));
    if (!float) continue;
    const a = float.events.find(row => row.type === 'memory-write');
    const b = dsh.events.find(row => row.type === 'memory-write');
    if (a?.facts && a.facts === b?.facts) {
      const samples = sizes.get(a.facts) ?? [];
      samples.push([a, b]);
      sizes.set(a.facts, samples);
    }
    const x = float.events.find(row => row.type === 'recall')?.search;
    const y = dsh.events.find(row => row.type === 'recall')?.search;
    if (x?.scannedFacts && x.scannedFacts === y?.scannedFacts) {
      const samples = searches.get(x.scannedFacts) ?? [];
      samples.push([x.elapsedMs, y.elapsedMs]);
      searches.set(x.scannedFacts, samples);
    }
  }
  const ordered = map => [...map].sort(([a], [b]) => a - b);
  return {
    sizes: ordered(sizes).map(([facts, pairs]) => ({
      facts, pairs: pairs.length,
      floatCodeBytes: average(pairs.map(([a]) => a.codeBytes)), dshCodeBytes: average(pairs.map(([, b]) => b.codeBytes)),
      floatDatabaseBytes: average(pairs.map(([a]) => a.databaseBytes)), dshDatabaseBytes: average(pairs.map(([, b]) => b.databaseBytes)),
    })),
    searches: ordered(searches).map(([facts, pairs]) => ({
      facts, pairs: pairs.length, float: percentiles(pairs.map(([a]) => a)), dsh: percentiles(pairs.map(([, b]) => b)),
    })),
  };
}

function reportGroup(variant, rows, turns) {
  const valid = rows.filter(row => row.status === 'ok');
  const probes = valid.filter(row => row.probe.searched !== null && !row.probe.searchFailed);
  const required = probes.filter(row => row.needsMemory);
  const optional = probes.filter(row => !row.needsMemory);
  const where = (field, predicate) => average(valid.filter(predicate)
    .map(row => row.probe[field]).filter(Number.isFinite));
  const replay = rows.some(row => row.conversationId !== undefined);
  const measured = replay ? rows.filter(row => row.conversation?.completed).map(row => row.conversation.tokens)
    : valid.map(row => row.tokens);
  const complete = measured.filter(tokens => tokens.total !== null);
  const cacheMetrics = cacheHitMetrics(complete);
  const categories = [...new Set(rows.map(row => row.category))];
  const distances = [...new Set(valid.map(row => row.evidenceDistance).filter(Number.isFinite))].sort((a, b) => a - b);
  const memoryCases = valid.filter(row => row.needsMemory);
  const extraTurns = [...new Set(memoryCases.map(row => row.extraTurns).filter(Number.isFinite))].sort((a, b) => a - b);
  const accuracy = subset => subset.some(row => row.status === 'ok' && row.judgement?.decision !== 'review')
    ? average(subset.map(row => Number(row.status === 'ok' && row.correct))) : null;
  const compressed = rows.filter(row => row.afterCompaction);
  const staleQuestions = valid.filter(row => row.testsStale && row.judgement?.decision !== 'review');

  return {
    id: variant.id, contextBytes: variant.contextBytes,
    runs: rows.length, valid: valid.length, accuracy: accuracy(replay ? rows : valid),
    skippedQuestions: turns.flatMap(turn => turn.events)
      .filter(event => event.type === 'web-question-skipped').reduce((total, event) => total + event.count, 0),
    staleRate: average(staleQuestions.map(row => Number(row.stale))),
    staleQuestions: staleQuestions.length,
    reviewQuestions: valid.filter(row => row.judgement?.decision === 'review').length,
    abstentionQuestions: valid.filter(row => row.abstentionExpected).length,
    correctRefusals: valid.filter(row => row.abstentionExpected && row.refused).length,
    unexpectedRefusals: valid.filter(row => row.abstentionExpected === false && row.refused).length,
    ...(replay ? { compressedQuestions: compressed.length, compressedAccuracy: accuracy(compressed),
      conversationsCompleted: measured.length, replay: replayPerformance(turns) } : {}),
    gateObserved: probes.length, gateErrors: valid.filter(row => row.probe.searchFailed).length,
    gateFalseNegative: average(required.map(row => Number(!row.probe.searched))),
    gateFalsePositive: average(optional.map(row => Number(row.probe.searched))),
    candidateRecall: where('candidateRecall', row => row.needsMemory),
    injectionRecall: where('injectionRecall', row => row.needsMemory),
    injectedBytes: average(valid.map(row => row.probe.injectedBytes).filter(Number.isFinite)),
    completeUsage: complete.length,
    averagePreloadMs: average(valid.filter(row => row.preload).map(row => row.preload.elapsedMs)),
    averagePreparedFacts: average(valid.filter(row => row.preload).map(row => row.preload.facts)),
    averageInputTokens: average(complete.map(({ known }) => known.total - known.output)),
    averageOutputTokens: average(complete.map(({ known }) => known.output)),
    averageTokens: average(complete.map(tokens => tokens.total)),
    ...cacheMetrics,
    ttft: percentiles(valid.map(row => row.timing.ttftMs)),
    turn: percentiles(valid.map(row => row.timing.turnMs)),
    categories: categories.map(category => {
      const subset = (replay ? rows : valid).filter(row => row.category === category);
      const after = subset.filter(row => row.afterCompaction);
      return { category, n: subset.length, accuracy: accuracy(subset), compressedN: after.length, compressedAccuracy: accuracy(after) };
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
    .filter(([left, right]) => left?.status === 'ok' && right.status === 'ok'
      && left.judgement?.decision !== 'review' && right.judgement?.decision !== 'review');
  const usage = row => row?.conversationId === undefined ? (row?.status === 'ok' ? row.tokens.total : null)
    : (row.conversation?.completed ? row.conversation.tokens.total : null);
  const pairedUsage = rows.filter(row => row.variant === candidate)
    .map(row => [usage(reference.get(key(row))), usage(row)]).filter(pair => pair.every(Number.isFinite));
  const baselineTokens = pairedUsage.reduce((sum, [left]) => sum + left, 0);
  const candidateTokens = pairedUsage.reduce((sum, [, right]) => sum + right, 0);
  const after = matched.filter(([left, right]) => left.afterCompaction && right.afterCompaction);
  const changes = pairRows => ({
    fixed: pairRows.filter(([left, right]) => !left.correct && right.correct).length,
    regressed: pairRows.filter(([left, right]) => left.correct && !right.correct).length,
  });
  const { fixed: compressedFixed, regressed: compressedRegressed } = changes(after);
  return {
    baseline, candidate, pairs: matched.length, tokenPairs: pairedUsage.length,
    baselineTokens: pairedUsage.length ? baselineTokens : null,
    candidateTokens: pairedUsage.length ? candidateTokens : null,
    tokenSavings: baselineTokens ? 1 - candidateTokens / baselineTokens : null,
    accuracyDelta: average(matched.map(([left, right]) => Number(right.correct) - Number(left.correct))),
    ...changes(matched),
    compressedPairs: after.length, compressedFixed, compressedRegressed,
  };
}

export function summary(variants, rows, turns = []) {
  const groups = variants.map(variant => reportGroup(variant, rows.filter(row => row.variant === variant.id),
    turns.filter(row => row.variant === variant.id)));
  const ids = new Set(variants.map(variant => variant.id));
  const baseline = ids.has('full-context') ? 'full-context' : ids.has('native') ? 'native' : null;
  const pairs = baseline ? variants.filter(variant => variant.id !== baseline)
    .map(variant => pair(baseline, variant.id, rows)) : [];
  for (const ablation of ['float', 'bm25', 'no-gate', 'native-compaction']) {
    if (variants.some(variant => variant.id === ablation) && variants.some(variant => variant.id === 'full')) {
      pairs.push(pair(ablation, 'full', rows));
    }
  }
  return { groups, pairs, ...(ids.has('float') && ids.has('full') && turns.some(turn => turn.events.some(event => event.type === 'memory-write'))
    ? { matchedIndex: compareIndex(turns) } : {}) };
}
