import { createHash } from 'node:crypto';
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { configureRun, findCodeBuddy, runTurn, stageHarness } from './harness.mjs';
import { observeProbe, summarizeCalls, summary, timing } from './metrics.mjs';
import { gradeLocally, gradeRows, judgingModels, scoringVersion } from './scoring.mjs';
import { renderReport } from './report.mjs';
import { loadTimlReplay, TIML_REVISION } from './timlmembench.mjs';
import { connectWeb } from './web.mjs';
import { prepareLongMemEval, readLongMemEval, searchLexical } from './longmemeval.mjs';

const defaultCases = fileURLToPath(new URL('./cases.jsonl', import.meta.url));
const longReplayCases = fileURLToPath(new URL('./fixtures/long-replay.jsonl', import.meta.url));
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

export function readCases(contents) {
  const ids = new Set();
  const cases = contents.replace(/^\uFEFF/u, '').split(/\r?\n/u).filter(line => line.trim()).map((line, index) => {
    const test = JSON.parse(line);
    if (!test || !safeId(test.id) || ids.has(test.id) || !string(test.category)
        || (test.turns === undefined ? !Array.isArray(test.history)
          : !Array.isArray(test.turns) || test.history !== undefined || test.question !== undefined)) {
      throw new Error('Invalid or duplicate evaluation case on JSONL row ' + (index + 1));
    }
    if (test.assets !== undefined && (!strings(test.assets) || test.assets.some(name =>
      !/^[a-z0-9][a-z0-9_-]*\.csv$/u.test(name)))) throw new Error('Invalid replay assets in ' + test.id);
    ids.add(test.id);
    const inputs = test.turns ?? [...test.history, { text: test.question, check: test }];
    const turns = inputs.flatMap(item => {
      if (string(item)) return [{ text: item }];
      if (!string(item?.text) || (item.assistant !== undefined && (!string(item.assistant) || item.repeat !== undefined
          || item.check !== undefined)) || (item.check !== undefined && (!item.check || typeof item.check !== 'object'
          || Array.isArray(item.check) || item.repeat !== undefined))) {
        throw new Error('Invalid replay turn in ' + test.id);
      }
      return Array.from({ length: int(item.repeat ?? 1, 'history repeat', 1, 500) }, () => item);
    });
    for (const [position, { check }] of turns.entries()) {
      if (!check) continue;
      if (!string(check.category ?? test.category) || !strings(check.expected) || !check.expected.length
          || !strings(check.stale ?? []) || typeof check.needsMemory !== 'boolean' || !Array.isArray(check.evidenceTurns)
          || (check.scoring !== undefined && check.scoring !== 'verbatim')
          || (check.staleMatch !== undefined && check.staleMatch !== 'span')
          || (check.abstention !== undefined && typeof check.abstention !== 'boolean')
          || (check.currentState !== undefined && typeof check.currentState !== 'boolean')
          || (check.compact !== undefined && typeof check.compact !== 'boolean')
          || (check.compact === true && position === 0)
          || check.evidenceTurns.some(turn => !Number.isInteger(turn) || turn < 1 || turn > position)
          || new Set(check.evidenceTurns).size !== check.evidenceTurns.length
          || (check.needsMemory && !check.evidenceTurns.length)) {
        throw new Error('Invalid check at turn ' + (position + 1) + ' in ' + test.id);
      }
    }
    if (!turns.some(turn => turn.check)) throw new Error('No scored turns in ' + test.id);
    return { id: test.id, category: test.category, assets: test.assets ?? [], turns, legacy: test.turns === undefined };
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
    'harness-home': { type: 'string' },
    'web-group': { type: 'string' },
    model: { type: 'string' },
    reasoning: { type: 'string' },
    cases: { type: 'string' },
    'dataset-name': { type: 'string' },
    longmemeval: { type: 'string' },
    'long-replay': { type: 'boolean' },
    timlmembench: { type: 'string' },
    preload: { type: 'string' },
    'include-abstention': { type: 'boolean' },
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
    extraction: { type: 'string' },
    'context-bytes': { type: 'string', default: '480' },
    'top-k': { type: 'string', default: '4' },
  } });
  if (values.help) {
    console.log(`Usage: node evaluation/run.mjs --dsh-cli PATH [--mode mock|live|codebuddy|web] [--output DIR]
  --plugin-dir PATH  --groups native,float,full,no-gate,native-compaction
  --longmemeval PATH  --preload rules|utterances  --include-abstention
  LongMemEval additionally supports full-context,bm25 groups.
  --cases PATH | --long-replay | --timlmembench CACHE_DIR
  --limit N  --repeat N  --compaction fixed|natural  --extra-turns N,N
  --harness-home PATH  (CodeBuddy existing login)
  --mode web --web-group native|float|full  (read DSH_WEB_START_URL)
  --provider ROUTE  --model ID  --reasoning EFFORT  --timeout MS
  --hash-bits 64|128|256  --model-path PATH  --extraction rules|model
  --context-bytes N  --budgets N,N  --top-k N`);
    return null;
  }
  const extraction = values.extraction ?? (values.timlmembench ? 'model' : 'rules');
  const web = values.mode === 'web';
  if (!web && !values['dsh-cli']) throw new Error('Provide --dsh-cli PATH; use --help for options');
  if (!['mock', 'live', 'codebuddy', 'web'].includes(values.mode) || !['fixed', 'natural'].includes(values.compaction)
      || !['rules', 'model'].includes(extraction)) throw new Error('Invalid mode, compaction, or extraction');
  if (!web && values.mode !== 'mock' && !string(values.model)) throw new Error('Real Harness runs require an explicit --model ID');
  if (values.mode === 'codebuddy' && values.provider) throw new Error('CodeBuddy mode selects its own provider');
  if (values.mode === 'mock' && (values.provider || values.model || values.reasoning)) {
    throw new Error('--provider, --model, and --reasoning are available in live mode');
  }
  const provider = values.mode === 'mock' ? 'memory-eval' : values.mode === 'codebuddy' ? 'codebuddy' : values.provider ?? 'deepseek-official';
  if (values.mode === 'live' && provider === 'deepseek-official' && !process.env.DEEPSEEK_API_KEY) {
    throw new Error('Set DEEPSEEK_API_KEY in the launching environment for the isolated live profile');
  }
  const longmemeval = Boolean(values.longmemeval);
  if (web && (longmemeval || ['groups', 'plugin-dir', 'provider', 'model', 'budgets', 'reasoning', 'model-path']
      .some(key => values[key] !== undefined))) {
    throw new Error('Harness Web 模式只按客户端当前状态回放。请选择多轮数据集和一个 Web 组别。');
  }
  const webGroup = values['web-group'] ?? 'native';
  if (web && (!process.env.DSH_WEB_START_URL || !['native', 'float', 'full'].includes(webGroup))) {
    throw new Error('请提供 Harness Web 启动链接和有效组别 A、B 或 C');
  }
  const preload = values.preload ?? (longmemeval ? 'utterances' : 'rules');
  if (!['rules', 'utterances'].includes(preload)) throw new Error('Invalid preload strategy');
  if ([values['long-replay'], values.cases, values.timlmembench, longmemeval].filter(Boolean).length > 1) {
    throw new Error('Select only one dataset');
  }
  if (longmemeval && (values.cases || values['extra-turns'] || extraction === 'model')) {
    throw new Error('LongMemEval accepts offline preload only; omit --cases, --extra-turns, and --extraction model');
  }
  if (!longmemeval && (values['include-abstention'] || values.preload !== undefined)) {
    throw new Error('Preload and abstention options require --longmemeval');
  }
  const hashBits = Number(values['hash-bits']);
  if (![64, 128, 256].includes(hashBits)) throw new Error('--hash-bits must be 64, 128, or 256');
  const contextBytes = int(values['context-bytes'], '--context-bytes', 120, 8000);
  const choices = {
    native: { memory: false, gate: false, localCompaction: false, contextBytes: null },
    ...(longmemeval ? {
      'full-context': { reference: true, contextBytes: null },
      bm25: { lexical: true, contextBytes },
    } : { float: { memory: true, gate: true, localCompaction: true, contextBytes, representation: 'float' } }),
    full: { memory: true, gate: true, localCompaction: true, contextBytes },
    'no-gate': { memory: true, gate: false, localCompaction: true, contextBytes },
    'native-compaction': { memory: true, gate: true, localCompaction: false, contextBytes },
  };
  const pluginDirectory = values['plugin-dir'] ? resolve(values['plugin-dir']) : undefined;
  const defaults = longmemeval ? (pluginDirectory ? 'full-context,bm25,full' : 'full-context')
    : (pluginDirectory ? (values['long-replay'] || values.timlmembench ? 'native,float,full' : 'native,full') : 'native');
  const selection = values.groups ?? defaults;
  const groups = [...new Set(selection.split(',').map(value => value.trim()))];
  if (groups.some(group => !Object.hasOwn(choices, group))) throw new Error('Unknown experiment group');
  const variants = web ? [{ id: webGroup, contextBytes: null }] : groups.map(id => ({ id, ...choices[id] }));
  const budgets = [...new Set(values.budgets?.split(',').map(value => int(value, '--budgets', 120, 8000)) ?? [])];
  for (const budget of budgets) {
    if (budget === contextBytes && groups.includes('full')) continue;
    variants.push({ id: `full-${budget}b`, ...choices.full, contextBytes: budget });
  }
  if (variants.some(variant => variant.memory || variant.lexical) && !pluginDirectory) {
    throw new Error('Provide --plugin-dir PATH to the memory plugin to evaluate plugin groups');
  }
  return {
    web, harnessHome: resolve(values['harness-home'] ?? process.env.DSH_HOME ?? join(homedir(), '.dsh')),
    executable: values['dsh-cli'], pluginDirectory, variants, mode: values.mode, provider,
    model: values.model ?? 'fixture', reasoningEffort: values.reasoning,
    cases: resolve(values.longmemeval ?? values.timlmembench ?? values.cases ?? (values['long-replay'] ? longReplayCases : defaultCases)),
    datasetName: values['dataset-name'],
    longmemeval, timlmembench: Boolean(values.timlmembench), preload, includeAbstention: values['include-abstention'] === true,
    output: resolve(values.output ?? `data/evaluation-${Date.now()}`),
    compaction: values.compaction, repeat: int(values.repeat, '--repeat', 1, 100),
    extraTurns: [...new Set(values['extra-turns']?.split(',').map(value => int(value, '--extra-turns', 1, 500)) ?? [])],
    limit: values.limit === undefined ? undefined : int(values.limit, '--limit', 1, 100000),
    timeout: int(values.timeout, '--timeout', 1000, 900000),
    memory: {
      hashBits, modelPath: values['model-path'] ? resolve(values['model-path']) : '',
      extraction, topK: int(values['top-k'], '--top-k', 1, 12),
    },
  };
}

export function expandCases(cases, distances) {
  return cases.flatMap(test => {
    const base = { ...test, extraTurns: 0 };
    if (!test.turns.some(turn => turn.check?.needsMemory)) return [base];
    const insertion = test.turns.findIndex(turn => turn.check);
    return [base, ...distances.map(extraTurns => ({
      ...test, id: test.id + ':' + extraTurns, extraTurns,
      turns: [
        ...test.turns.slice(0, insertion),
        ...Array.from({ length: extraTurns }, (_, index) => ({
          text: '这是补充流程轮次 ' + (index + 1) + '，请仅回复已收到。',
        })),
        ...test.turns.slice(insertion).map(turn => turn.check ? { ...turn, check: {
          ...turn.check, evidenceTurns: turn.check.evidenceTurns.map(number => number > insertion ? number + extraTurns : number),
        } } : turn),
      ],
    }))];
  });
}

function appendRows(output, name, rows) {
  if (rows.length === 0) return Promise.resolve();
  return appendFile(join(output, name), rows.map(row => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600 });
}

export function readingForCheck(check, category, question, turns) {
  return {
    question, expected: check.expected, staleValues: check.stale ?? [],
    testsStale: check.currentState === true && Boolean(check.stale?.length),
    abstentionExpected: check.abstention ?? ['无证据拒答', 'abstention'].includes(category),
    scoring: check.scoring,
    scoringEvidence: check.evidenceTurns.map(number => turns[number - 1].text),
  };
}

async function runCase(harness, root, config, variant, test, repetition) {
  const identity = { conversationId: test.id, variant: variant.id, repetition };
  if (test.assets.length) {
    await mkdir(root, { recursive: true });
    await Promise.all(test.assets.map(name => copyFile(join(dirname(config.cases), name), join(root, name))));
  }
  const run = config.web ? await harness.create(root, variant.id, test.id) : await configureRun(harness, root, variant, config);
  const records = [];
  const calls = [];
  const questions = [];
  const userEvents = new Map();
  const compactions = [];
  let session;
  let scheduledCompaction = false;
  let error;

  for (const [index, { text: prompt, check, assistant }] of test.turns.entries()) {
    const number = index + 1;
    const category = check?.category ?? test.category;
    const caseId = check && !test.legacy ? test.id + ':turn-' + number : test.id;
    const turnIdentity = { ...identity, caseId, category, turn: number };
    const forceCompaction = config.compaction === 'fixed'
      && (check?.compact ?? (!scheduledCompaction && check?.needsMemory === true));
    scheduledCompaction ||= forceCompaction;
    const turn = error ? null : config.web ? await harness.turn(run, {
      prompt, forceCompaction, timeout: config.timeout, assistant,
    }) : await runTurn(run, {
      number, session, prompt, forceCompaction,
      probe: check ? { expected: check.expected, standalone: !check.needsMemory } : undefined,
      timlReplay: config.timlmembench,
    });
    const trace = turn?.records ?? [];
    const callRows = trace.filter(row => row.type === 'call' && (!assistant || row.purpose !== 'conversation')).map(row => ({ ...turnIdentity, ...row }));
    const tokens = summarizeCalls(callRows);
    const latency = timing(trace, turn?.wallMs ?? null, turn?.submittedAt);
    const elapsed = trace.filter(event => event.type === 'compaction');
    compactions.push(...elapsed);
    if (turn) {
      const { records: _trace, ...outcome } = turn;
      if (turn.session && session && turn.session !== session) error = 'Turn ' + number + ': session changed during replay';
      session ??= turn.session;
      if (!error && (turn.error || !trace.some(row => row.type === 'call' && row.purpose === 'conversation'))) {
        error = 'Turn ' + number + ': ' + (turn.error ?? 'conversation call was not observed');
      }
      const user = trace.find(row => row.type === 'user');
      if (user) userEvents.set(number, { session: user.session, seq: user.seq, turn: number });
      calls.push(...callRows);
      records.push({ ...turnIdentity, probing: Boolean(check), recordedAssistant: Boolean(assistant), forceCompaction, ...outcome, error,
        ...(config.web ? { models: callRows.filter(call => call.purpose === 'conversation' && call.provider && call.model)
          .map(({ provider, model }) => provider + '/' + model) } : {}),
        compactions: elapsed.length, timing: latency, tokens, events: trace.filter(row => row.type !== 'call') });
    }
    const skipped = trace.filter(event => event.type === 'web-question-skipped').reduce((total, event) => total + event.count, 0);
    if (skipped) console.log('第 ' + number + ' 轮自动跳过 ' + skipped + ' 个澄清问题。');
    if (turn && (config.timlmembench || config.datasetName) && number % 10 === 0) {
      console.log(variant.id + ' ' + test.id + ' · ' + number + '/' + test.turns.length + ' turns');
    }
    if (!check) continue;

    const evidence = check.evidenceTurns.map(turnNumber => userEvents.get(turnNumber)).filter(Boolean);
    const conversationStart = callRows.find(call => call.purpose === 'conversation')?.startedAt;
    const priorCompactions = compactions.filter(event => conversationStart === undefined || event.at <= conversationStart);
    const compactedEvidence = evidence.filter(fact => priorCompactions.some(row => row.session === fact.session && row.shadowed?.includes(fact.seq))).length;
    const probe = observeProbe(trace, evidence);
    const reason = error
      ?? (evidence.length !== check.evidenceTurns.length ? 'Annotated evidence was not observed' : undefined)
      ?? (forceCompaction && (!elapsed.length || trace.some(row => row.type === 'compaction-error')
        || compactedEvidence < evidence.length) ? 'Fixed compaction did not complete over the annotated evidence' : undefined)
      ?? (variant.memory && probe.searched === null ? 'Plugin recall decision was not observed' : undefined);
    questions.push(gradeLocally({
      ...turnIdentity, status: reason ? 'error' : 'ok', error: reason, answer: turn?.answer,
      ...readingForCheck(check, category, prompt, test.turns),
      sourceId: check.sourceId, sourceSplit: check.sourceSplit,
      needsMemory: check.needsMemory, evidence, extraTurns: test.extraTurns,
      evidenceDistance: check.evidenceTurns.length ? number - Math.min(...check.evidenceTurns) : null,
      compactedEvidence, afterCompaction: priorCompactions.length > 0, compactions: priorCompactions.length,
      modelCompactions: callRows.filter(call => call.purpose === 'compaction').length,
      probe, timing: latency, tokens,
    }));
  }
  questions.at(-1).conversation = { completed: !error, turns: records.length, tokens: summarizeCalls(calls) };
  await saveRun(config.output, questions, records, calls);
  return { rows: questions, turns: records };
}

async function saveRun(output, rows, turns, calls) {
  await Promise.all([
    appendRows(output, 'cases.jsonl', rows),
    appendRows(output, 'turns.jsonl', turns),
    appendRows(output, 'calls.jsonl', calls),
  ]);
}

async function runLongMemEvalCase(harness, root, config, variant, test, repetition) {
  const identity = { caseId: test.id, questionId: test.questionId, variant: variant.id, category: test.category, repetition };
  const run = await configureRun(harness, root, variant, config);
  const { context, index, preload } = await prepareLongMemEval(harness.staged, run, variant, config, test);
  let lexical;
  let lookupMs = 0;
  if (index) {
    const start = performance.now();
    lexical = searchLexical(index, index.normalizeQuery(test.question), config.memory.topK, variant.contextBytes);
    context.lexical = lexical.rendered;
    lookupMs = performance.now() - start;
  }
  const turn = await runTurn(run, {
    number: 1, prompt: test.question, context,
    probe: { expected: test.expected, standalone: !test.needsMemory },
  });
  const calls = turn.records.filter(event => event.type === 'call')
    .map(event => ({ ...identity, turn: 1, phase: 'question', ...event }));
  const events = turn.records.filter(event => event.type !== 'call');
  const probe = observeProbe(lexical ? [...turn.records, { type: 'recall', searched: true, candidates: lexical.candidates }] : turn.records, test.evidence);
  const finalTiming = timing(turn.records, turn.wallMs);
  for (const key of ['wallMs', 'turnMs', 'ttftMs']) {
    if (finalTiming[key] !== null) finalTiming[key] += lookupMs;
  }
  const error = turn.error
    ?? (events.filter(event => event.type === 'user').length !== 1 ? 'Expected exactly one new user message' : undefined)
    ?? (!calls.some(call => call.purpose === 'conversation') ? 'Conversation call was not observed' : undefined)
    ?? (variant.memory && probe.searched === null ? 'Plugin recall decision was not observed' : undefined);
  const row = gradeLocally({
    ...identity, status: error ? 'error' : 'ok', error, answer: turn.answer,
    question: test.question, expected: test.expected, abstentionExpected: test.category === 'abstention',
    needsMemory: test.needsMemory, evidence: test.evidence, preload, lookupMs,
    historySessions: test.history.length, historyMessages: test.history.reduce((total, item) => total + item.messages.length, 0),
    probe, timing: finalTiming, tokens: summarizeCalls(calls),
  });
  if (!error) {
    await appendRows(config.output, 'hypotheses/' + variant.id + '-r' + repetition + '.jsonl',
      [{ question_id: test.questionId, hypothesis: turn.answer }]);
  }
  await saveRun(config.output, [row], [{ ...identity, turn: 1, phase: 'question', session: turn.session,
    answer: turn.answer, wallMs: turn.wallMs, error, events }], calls);
  return { rows: [row], turns: [] };
}

export function webJudge(host, output, timeout) {
  let number = 0;
  return async prompt => {
    const workspace = join(output, 'judge-workspaces', String(++number).padStart(5, '0'));
    const session = await host.create(workspace, 'judge', '语义评分');
    return host.turn(session, { prompt, forceCompaction: false, timeout });
  };
}

function cliJudge(harness, root, config) {
  let number = 0;
  return async prompt => {
    const run = await configureRun(harness, join(root, 'judge-' + ++number), { id: 'judge' }, config);
    return runTurn(run, { number: 1, prompt });
  };
}

export function scoreProgress(done, total) {
  console.log('语义评判 ' + done + ' / ' + total);
}

async function main() {
  const config = argumentsForRun();
  if (!config) return;
  if (config.mode === 'codebuddy') config.codeBuddy = await findCodeBuddy(config.harnessHome);
  if (config.timlmembench) console.log('Reading TimlMemBench Chinese replay data…');
  const contents = config.timlmembench ? await loadTimlReplay(config.cases) : await readFile(config.cases, 'utf8');
  const baseCases = (config.longmemeval ? readLongMemEval(contents, config) : readCases(contents)).slice(0, config.limit);
  const cases = config.longmemeval ? baseCases : expandCases(baseCases, config.extraTurns);
  const run = config.longmemeval ? runLongMemEvalCase : runCase;
  const exactReplay = !config.longmemeval && cases.some(test => test.turns.some(turn => turn.assistant));
  if (exactReplay && !config.web) throw new Error('此数据集需要 Harness Web 原角色回放。');
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-evaluation-'));
  let webHost;
  try {
    if (config.web) webHost = await connectWeb(process.env.DSH_WEB_START_URL);
    if (exactReplay) await webHost.checkReplay();
    const pluginDirectory = config.variants.some(variant => variant.memory || variant.lexical) ? config.pluginDirectory : undefined;
    const harness = webHost ?? await stageHarness(root, config.executable, pluginDirectory, config.codeBuddy);
    const modelSha256 = config.memory.modelPath ? digest(await readFile(config.memory.modelPath)) : null;
    await mkdir(dirname(config.output), { recursive: true });
    await mkdir(config.output, { mode: 0o700 });
    if (config.longmemeval) await mkdir(join(config.output, 'hypotheses'), { mode: 0o700 });
    const manifest = {
      schemaVersion: 3, scoringVersion, harness: config.web ? 'Web' : harness.version, platform: process.platform, node: process.version,
      protocol: config.longmemeval ? 'longmemeval-single-turn' : 'replay',
      ...(config.longmemeval ? { preload: config.preload, includeAbstention: config.includeAbstention } : {}),
      ...(config.web ? { questionPolicy: 'skip' } : {}),
      mode: config.mode, provider: config.web ? 'Harness Web' : config.provider,
      ...(config.codeBuddy ? { codeBuddyVersion: config.codeBuddy.version } : {}),
      model: config.web ? '客户端默认模型' : config.model, reasoningEffort: config.reasoningEffort,
      ...(config.datasetName ? { datasetName: config.datasetName } : {}),
      ...(exactReplay ? { historicalAssistant: 'recorded' } : {}),
      ...(config.timlmembench ? { datasetName: 'timlmembench-zh-replay', datasetRevision: TIML_REVISION } : {}),
      dataset: config.cases, datasetSha256: digest(contents), cases: cases.length, baseCases: baseCases.length,
      extraTurns: config.extraTurns,
      repeat: config.repeat, compaction: config.compaction, memory: config.memory,
      variants: config.variants, pluginDirectory, modelSha256, startedAt: new Date().toISOString(),
    };
    await writeFile(join(config.output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    let rows = [];
    const replayTurns = [];
    let completedRuns = 0;
    for (let repetition = 1; repetition <= config.repeat; repetition++) {
      for (const [index, test] of cases.entries()) {
        const offset = (index + repetition - 1) % config.variants.length;
        const order = [...config.variants.slice(offset), ...config.variants.slice(0, offset)];
        for (const variant of order) {
          const workspaceRoot = config.web ? join(config.output, 'workspaces') : root;
          const outcome = await run(harness, join(workspaceRoot, 'run-' + String(completedRuns).padStart(6, '0')),
            config, variant, test, repetition);
          rows.push(...outcome.rows);
          replayTurns.push(...outcome.turns);
          completedRuns++;
          const failed = outcome.rows.find(row => row.status !== 'ok');
          console.log(completedRuns + '/' + cases.length * config.repeat * config.variants.length
            + ' ' + variant.id + ' ' + test.id + (failed ? ' error: ' + failed.error : ' ok'));
        }
      }
    }
    if (config.web) {
      manifest.webSessions = [...new Map(replayTurns.filter(turn => turn.session)
        .map(turn => [turn.session, { session: turn.session, workspace: turn.workspace }])).values()];
      manifest.models = [...new Set(replayTurns.flatMap(turn => turn.models))].sort();
    }
    const judge = config.web ? webJudge(harness, config.output, config.timeout)
      : config.mode === 'mock' ? undefined : cliJudge(harness, root, config);
    rows = await gradeRows(rows, judge, scoreProgress);
    manifest.judgeModels = judgingModels(rows);
    await writeFile(join(config.output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    await writeFile(join(config.output, 'cases.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    const result = summary(config.variants, rows, replayTurns);
    await Promise.all([
      writeFile(join(config.output, 'summary.json'), JSON.stringify({ ...manifest, ...result }, null, 2) + '\n'),
      writeFile(join(config.output, 'report.md'), renderReport(manifest, result, rows)),
    ]);
    console.log(`Report: ${join(config.output, 'report.md')}`);
    if (rows.some(row => row.status !== 'ok')) process.exitCode = 1;
  } finally {
    await webHost?.close();
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
