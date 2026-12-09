import { createHash } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { configureRun, runTurn, stageHarness } from './harness.mjs';
import { observeProbe, score, summarizeCalls, summary, timing } from './metrics.mjs';
import { renderReport } from './report.mjs';

const defaultCases = fileURLToPath(new URL('./cases.jsonl', import.meta.url));
const digest = contents => createHash('sha256').update(contents).digest('hex');
const string = value => typeof value === 'string' && value.trim().length > 0;
const safeId = value => string(value) && /^[a-z\d][a-z\d-]*$/u.test(value);
const strings = value => Array.isArray(value) && value.every(string);

function int(value, flag, minimum, maximum) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
    throw new Error(`${flag} must be an integer in [${minimum}, ${maximum}]`);
  }
  return number;
}

function readCases(contents) {
  const ids = new Set();
  const cases = contents.replace(/^\uFEFF/u, '').split(/\r?\n/u).filter(line => line.trim()).map((line, index) => {
    const test = JSON.parse(line);
    if (!test || !safeId(test.id) || ids.has(test.id) || !string(test.category)
        || !Array.isArray(test.history) || !string(test.question)
        || !strings(test.expected) || !test.expected.length || !strings(test.stale ?? [])
        || typeof test.needsMemory !== 'boolean' || !Array.isArray(test.evidenceTurns)
        || (test.compact !== undefined && typeof test.compact !== 'boolean')) {
      throw new Error(`Invalid or duplicate evaluation case on JSONL row ${index + 1}`);
    }
    ids.add(test.id);
    const history = test.history.flatMap(item => {
      if (string(item)) return [item];
      if (!string(item?.text)) throw new Error(`Invalid history turn in ${test.id}`);
      return Array.from({ length: int(item.repeat ?? 1, 'history repeat', 1, 500) }, () => item.text);
    });
    if (test.evidenceTurns.some(turn => !Number.isInteger(turn) || turn < 1 || turn > history.length)
        || new Set(test.evidenceTurns).size !== test.evidenceTurns.length
        || (test.needsMemory && !test.evidenceTurns.length)
        || (test.compact === true && !history.length)) {
      throw new Error(`Invalid evidence turns or compaction point in ${test.id}`);
    }
    return { ...test, history };
  });
  if (!cases.length) throw new Error('The dataset contains no evaluation cases');
  return cases;
}

function argumentsForRun() {
  const { values } = parseArgs({ options: {
    help: { type: 'boolean', short: 'h' },
    'dsh-cli': { type: 'string' },
    'plugin-dir': { type: 'string' },
    mode: { type: 'string', default: 'mock' },
    provider: { type: 'string' },
    model: { type: 'string' },
    reasoning: { type: 'string' },
    cases: { type: 'string', default: defaultCases },
    output: { type: 'string' },
    groups: { type: 'string' },
    budgets: { type: 'string' },
    'extra-turns': { type: 'string' },
    compaction: { type: 'string', default: 'fixed' },
    repeat: { type: 'string', default: '1' },
    limit: { type: 'string' },
    timeout: { type: 'string', default: '120000' },
    'hash-bits': { type: 'string', default: '128' },
    'model-path': { type: 'string' },
    extraction: { type: 'string', default: 'rules' },
    'context-bytes': { type: 'string', default: '480' },
    'top-k': { type: 'string', default: '4' },
  } });
  if (values.help) {
    console.log(`Usage: node evaluation/run.mjs --dsh-cli PATH [--mode mock|live] [--output DIR]
  --plugin-dir PATH  --groups native,full,no-gate,native-compaction
  --cases PATH  --limit N  --repeat N  --compaction fixed|natural  --extra-turns N,N
  --provider ROUTE  --model ID  --reasoning EFFORT  --timeout MS
  --hash-bits 64|128|256  --model-path PATH  --extraction rules|model
  --context-bytes N  --budgets N,N  --top-k N`);
    return null;
  }
  if (!values['dsh-cli']) throw new Error('Provide --dsh-cli PATH; use --help for options');
  if (!['mock', 'live'].includes(values.mode) || !['fixed', 'natural'].includes(values.compaction)
      || !['rules', 'model'].includes(values.extraction)) throw new Error('Invalid mode, compaction, or extraction');
  if (values.mode === 'live' && !string(values.model)) throw new Error('Live runs require an explicit --model ID');
  if (values.mode === 'mock' && (values.provider || values.model || values.reasoning)) {
    throw new Error('--provider, --model, and --reasoning are available in live mode');
  }
  const provider = values.mode === 'mock' ? 'memory-eval' : values.provider ?? 'deepseek-official';
  if (values.mode === 'live' && provider === 'deepseek-official' && !process.env.DEEPSEEK_API_KEY) {
    throw new Error('Set DEEPSEEK_API_KEY in the launching environment for the isolated live profile');
  }
  const hashBits = Number(values['hash-bits']);
  if (![64, 128, 256].includes(hashBits)) throw new Error('--hash-bits must be 64, 128, or 256');
  const contextBytes = int(values['context-bytes'], '--context-bytes', 120, 8000);
  const choices = {
    native: { memory: false, gate: false, localCompaction: false, contextBytes: null },
    full: { memory: true, gate: true, localCompaction: true, contextBytes },
    'no-gate': { memory: true, gate: false, localCompaction: true, contextBytes },
    'native-compaction': { memory: true, gate: true, localCompaction: false, contextBytes },
  };
  const pluginDirectory = values['plugin-dir'] ? resolve(values['plugin-dir']) : undefined;
  const selection = values.groups ?? (pluginDirectory ? 'native,full' : 'native');
  const groups = [...new Set(selection.split(',').map(value => value.trim()))];
  if (groups.some(group => !Object.hasOwn(choices, group))) throw new Error('Unknown experiment group');
  const variants = groups.map(id => ({ id, ...choices[id] }));
  const budgets = [...new Set(values.budgets?.split(',').map(value => int(value, '--budgets', 120, 8000)) ?? [])];
  for (const budget of budgets) {
    if (budget === contextBytes && groups.includes('full')) continue;
    variants.push({ id: `full-${budget}b`, ...choices.full, contextBytes: budget });
  }
  if (variants.some(variant => variant.memory) && !pluginDirectory) {
    throw new Error('Provide --plugin-dir PATH to the memory plugin to evaluate plugin groups');
  }
  return {
    executable: values['dsh-cli'], pluginDirectory, variants, mode: values.mode, provider,
    model: values.model ?? 'fixture', reasoningEffort: values.reasoning,
    cases: resolve(values.cases), output: resolve(values.output ?? `data/evaluation-${Date.now()}`),
    compaction: values.compaction, repeat: int(values.repeat, '--repeat', 1, 100),
    extraTurns: [...new Set(values['extra-turns']?.split(',').map(value => int(value, '--extra-turns', 1, 500)) ?? [])],
    limit: values.limit === undefined ? undefined : int(values.limit, '--limit', 1, 100000),
    timeout: int(values.timeout, '--timeout', 1000, 900000),
    memory: {
      hashBits, modelPath: values['model-path'] ? resolve(values['model-path']) : '',
      extraction: values.extraction, topK: int(values['top-k'], '--top-k', 1, 12),
    },
  };
}

function expandCases(cases, distances) {
  return cases.flatMap(test => {
    const base = { ...test, extraTurns: 0 };
    if (!test.needsMemory) return [base];
    return [base, ...distances.map(extraTurns => ({
      ...test, id: `${test.id}:${extraTurns}`, extraTurns,
      history: [...test.history, ...Array.from({ length: extraTurns }, (_, index) =>
        `这是补充流程轮次 ${index + 1}，请仅回复已收到。`)],
    }))];
  });
}

function appendRows(output, name, rows) {
  if (rows.length === 0) return Promise.resolve();
  return appendFile(join(output, name), rows.map(row => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600 });
}

async function runCase(harness, root, config, variant, test, repetition) {
  const identity = { caseId: test.id, variant: variant.id, category: test.category, repetition };
  const run = await configureRun(harness, root, variant, config);
  const history = test.history.length;
  const forceCompaction = config.compaction === 'fixed' && (test.compact ?? test.needsMemory);
  const records = [];
  const calls = [];
  const evidence = [];
  let session;
  let probeRecords = [];
  let answer;
  let error;
  let finalTiming = timing([], null);

  for (const [index, prompt] of [...test.history, test.question].entries()) {
    const number = index + 1;
    const probing = index === history;
    const turn = await runTurn(run, {
      number, session, prompt, forceCompaction: probing && forceCompaction,
      probe: probing ? { expected: test.expected, standalone: !test.needsMemory } : undefined,
    });
    session = turn.session ?? session;
    const callRows = turn.records.filter(row => row.type === 'call').map(row => ({ ...identity, turn: number, ...row }));
    calls.push(...callRows);
    const { records: _trace, ...outcome } = turn;
    records.push({
      ...identity, turn: number, probing, forceCompaction: probing && forceCompaction,
      ...outcome, events: turn.records.filter(row => row.type !== 'call'),
    });
    if (test.evidenceTurns.includes(number)) {
      const event = turn.records.find(row => row.type === 'user');
      if (event) evidence.push({ session: event.session, seq: event.seq, turn: number });
    }
    if (probing) {
      answer = turn.answer;
      probeRecords = turn.records;
      finalTiming = timing(probeRecords, turn.wallMs);
    }
    if (turn.error || !callRows.some(row => row.purpose === 'conversation')) {
      error = `Turn ${number}: ${turn.error ?? 'conversation call was not observed'}`;
      break;
    }
  }

  const allCompactions = records.flatMap(turn => turn.events.filter(row => row.type === 'compaction'));
  const probeCompactions = probeRecords.filter(row => row.type === 'compaction');
  const covers = (compactions, fact) => compactions.some(row => row.session === fact.session && row.shadowed?.includes(fact.seq));
  if (!error && evidence.length !== test.evidenceTurns.length) error = 'Annotated evidence was not observed';
  if (!error && forceCompaction && (!probeCompactions.length
      || probeRecords.some(row => row.type === 'compaction-error')
      || evidence.some(fact => !covers(probeCompactions, fact)))) {
    error = 'Fixed compaction did not complete over the annotated evidence';
  }
  const probe = observeProbe(probeRecords, evidence);
  if (!error && variant.memory && probe.searched === null) error = 'Plugin recall decision was not observed';
  const row = {
    ...identity, status: error ? 'error' : 'ok', error, answer, expected: test.expected,
    testsStale: Boolean(test.stale?.length), ...score(answer, test.expected, test.stale),
    needsMemory: test.needsMemory, evidence, extraTurns: test.extraTurns,
    evidenceDistance: evidence.length ? history + 1 - evidence[0].turn : null,
    compactedEvidence: evidence.filter(fact => covers(allCompactions, fact)).length,
    compactions: allCompactions.length,
    modelCompactions: calls.filter(call => call.purpose === 'compaction').length,
    probe, timing: finalTiming, tokens: summarizeCalls(calls),
  };
  await Promise.all([
    appendRows(config.output, 'cases.jsonl', [row]),
    appendRows(config.output, 'turns.jsonl', records),
    appendRows(config.output, 'calls.jsonl', calls),
  ]);
  return row;
}

async function main() {
  const config = argumentsForRun();
  if (!config) return;
  const contents = await readFile(config.cases, 'utf8');
  const baseCases = readCases(contents).slice(0, config.limit);
  const cases = expandCases(baseCases, config.extraTurns);
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-evaluation-'));
  try {
    const pluginDirectory = config.variants.some(variant => variant.memory) ? config.pluginDirectory : undefined;
    const harness = await stageHarness(root, config.executable, pluginDirectory);
    const modelSha256 = config.memory.modelPath ? digest(await readFile(config.memory.modelPath)) : null;
    await mkdir(dirname(config.output), { recursive: true });
    await mkdir(config.output, { mode: 0o700 });
    const manifest = {
      schemaVersion: 1, harness: harness.version, platform: process.platform, node: process.version,
      mode: config.mode, provider: config.provider,
      model: config.model, reasoningEffort: config.reasoningEffort,
      dataset: config.cases, datasetSha256: digest(contents), cases: cases.length, baseCases: baseCases.length,
      extraTurns: config.extraTurns,
      repeat: config.repeat, compaction: config.compaction, memory: config.memory,
      variants: config.variants, pluginDirectory, modelSha256, startedAt: new Date().toISOString(),
    };
    await writeFile(join(config.output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    const rows = [];
    for (let repetition = 1; repetition <= config.repeat; repetition++) {
      for (const [index, test] of cases.entries()) {
        const offset = (index + repetition - 1) % config.variants.length;
        const order = [...config.variants.slice(offset), ...config.variants.slice(0, offset)];
        for (const variant of order) {
          const row = await runCase(harness, join(root, `run-${String(rows.length).padStart(6, '0')}`),
            config, variant, test, repetition);
          rows.push(row);
          console.log(`${rows.length}/${cases.length * config.repeat * config.variants.length} ${variant.id} ${test.id} ${row.status}${row.error ? `: ${row.error}` : ''}`);
        }
      }
    }
    const result = summary(config.variants, rows);
    await Promise.all([
      writeFile(join(config.output, 'summary.json'), JSON.stringify({ ...manifest, ...result }, null, 2) + '\n'),
      writeFile(join(config.output, 'report.md'), renderReport(manifest, result, rows)),
    ]);
    console.log(`Report: ${join(config.output, 'report.md')}`);
    if (rows.some(row => row.status !== 'ok')) process.exitCode = 1;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
