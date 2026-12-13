import { portable, externalCli } from './external.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { cp, mkdir, open, readFile, readdir, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { assembleTrace } from './metrics.mjs';

export const HARNESS_VERSION = '0.2.2-rc.5';

async function identifyPlugin(staged) {
  const contents = await readFile(join(staged, 'package.json'));
  const { name, version } = JSON.parse(contents);
  const hash = createHash('sha256').update(contents);
  const files = await readdir(join(staged, 'src'), { recursive: true, withFileTypes: true });
  for (const path of files.filter(file => file.isFile()).map(file => join(file.parentPath, file.name)).sort()) {
    hash.update(JSON.stringify([path.slice(staged.length + 1).replaceAll('\\', '/'),
      createHash('sha256').update(await readFile(path)).digest('hex')]));
  }
  return { name, version, sha256: hash.digest('hex') };
}

export async function stageHarness(root, executable, pluginDirectory, codeBuddy) {
  const external = portable ? await externalCli(executable) : null;
  const cli = await realpath(external?.cli ?? executable);
  const requireHost = createRequire(cli);
  const { version } = requireHost('@deepseek-ai/dsh/package.json');
  if (version !== HARNESS_VERSION) throw new Error(`Expected Harness ${HARNESS_VERSION}, got ${version}`);

  const staged = join(root, 'plugin');
  const dependencies = join(staged, 'node_modules', '@deepseek-ai');
  await mkdir(dependencies, { recursive: true });
  if (pluginDirectory) {
    await cp(join(pluginDirectory, 'src'), join(staged, 'src'), { recursive: true });
    await cp(join(pluginDirectory, 'package.json'), join(staged, 'package.json'));
  }
  const observer = join(staged, 'observe.mjs');
  await cp(new URL('./observe.mjs', import.meta.url), observer);
  const peers = pluginDirectory ? ['dsh-llm', 'dsh-home-paths', 'dsh-tools', 'dsh-compaction-basic', 'schemastery'] : ['dsh-llm'];
  let codeBuddyEntry;
  if (codeBuddy) {
    peers.push('dsh-attachment', 'dsh-typert-protocol');
    if (!pluginDirectory) peers.push('dsh-home-paths', 'schemastery');
    const packageRoot = dirname(dirname(codeBuddy.entry));
    codeBuddyEntry = join(staged, 'codebuddy', 'lib', 'index.js');
    await mkdir(dirname(dirname(codeBuddyEntry)), { recursive: true });
    await Promise.all([
      cp(join(packageRoot, 'lib'), dirname(codeBuddyEntry), { recursive: true }),
      cp(join(packageRoot, 'package.json'), join(dirname(dirname(codeBuddyEntry)), 'package.json')),
    ]);
    const parser = createRequire(codeBuddy.entry).resolve('eventsource-parser/package.json');
    await symlink(dirname(parser), join(staged, 'node_modules', 'eventsource-parser'), process.platform === 'win32' ? 'junction' : 'dir');
  }
  for (const dependency of peers) {
    const manifest = requireHost.resolve(`@deepseek-ai/${dependency}/package.json`);
    // Windows junctions work for local directories without Developer Mode.
    await symlink(dirname(manifest), join(dependencies, dependency), process.platform === 'win32' ? 'junction' : 'dir');
  }
  return { cli, launcher: external?.launcher, version, staged, observer, codeBuddyEntry,
    plugin: pluginDirectory ? await identifyPlugin(staged) : undefined };
}

export async function findCodeBuddy(home) {
  const auth = join(home, 'codebuddy-auth.json');
  const credential = await stat(auth).catch(() => null);
  if (!credential?.isFile()) {
    throw new Error('CodeBuddy 登录未找到。请先在 Harness 登录，或填写其实际数据目录。');
  }
  for (const profile of ['desktop', 'web', 'tui', 'headless']) {
    const resolveFrom = createRequire(join(home, 'profiles', profile, 'package.json'));
    let entry;
    try {
      entry = resolveFrom.resolve('@shatyuka/dsh-llm-codebuddy');
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
      continue;
    }
    const storage = await readFile(join(dirname(entry), 'storage.js'), 'utf8').catch(() => '');
    if (!storage.includes('DSH_CODEBUDDY_AUTH_FILE')) {
      throw new Error('请更新 Harness 的 CodeBuddy 插件，使它支持复用现有登录。');
    }
    const { version } = resolveFrom('@shatyuka/dsh-llm-codebuddy/package.json');
    return { auth, entry, version };
  }
  throw new Error('在 Harness 的 desktop、web、tui 或 headless 配置中找不到 CodeBuddy 插件。');
}

export async function configureRun(harness, root, variant, config) {
  const home = join(root, 'home');
  const cwd = join(root, 'workspace');
  const patch = join(root, 'patch.json');
  const databasePath = config.longmemeval && variant.memory ? join(home, 'semantic-memory', 'memory.sqlite3') : undefined;
  await Promise.all([mkdir(home, { recursive: true }), mkdir(cwd, { recursive: true })]);

  const entries = [{ id: 'semantic-memory-evaluation', name: harness.observer }];
  if (config.codeBuddy) entries.unshift({ id: 'llm-codebuddy', name: harness.codeBuddyEntry,
    config: { webSearch: false, webFetch: false } });
  if (variant.memory) {
    entries.push({
      id: 'dsh-semantic-memory', name: join(harness.staged, 'src/index.js'),
      config: { ...config.memory, contextBytes: variant.contextBytes, retrievalGate: variant.gate,
        ...(config.longmemeval ? {} : { evaluationMetrics: true, representation: variant.representation ?? 'dsh' }),
        ...(databasePath ? { databasePath } : {}) },
    });
  }
  if (variant.localCompaction) {
    entries.push({ id: 'dsh-semantic-memory-compaction', name: join(harness.staged, 'src/compaction.js') });
  }
  const route = { provider: config.provider, model: config.model };
  if (config.reasoningEffort) route.reasoningEffort = config.reasoningEffort;
  const patches = [
    { id: 'agent-default-model', config: route },
    { insert: entries },
  ];
  if (variant.localCompaction) patches.push({ id: 'compaction-basic', disabled: true });
  await writeFile(patch, JSON.stringify(patches));
  return { cli: harness.cli, launcher: harness.launcher, home, cwd, patch, root, databasePath, timeout: config.timeout, mock: config.mode === 'mock', codeBuddyAuth: config.codeBuddy?.auth };
}

function parseLines(content) {
  return content.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

export async function runTurn(run, { number, session, prompt, forceCompaction, threshold, probe, context, timlReplay }) {
  const trace = join(run.root, `turn-${number}.jsonl`);
  const stdinPath = join(run.root, 'stdin.txt');
  const stdoutPath = join(run.root, 'stdout.jsonl');
  const stderrPath = join(run.root, 'stderr.log');
  const args = [run.cli, '--profile', 'headless', '--patch', run.patch,
    '--json', '--permission-mode', 'read-only', '--approval-policy', 'never',
    ...(session ? ['--session-id', session] : []), '-'];
  const contextFile = context ? join(run.root, 'context.json') : undefined;
  await writeFile(stdinPath, prompt, { mode: 0o600 });
  if (contextFile) await writeFile(contextFile, JSON.stringify(context), { mode: 0o600 });
  const overrides = {
    DSH_HOME: run.home, DSH_TELEMETRY_DISABLED: '1',
    ...(run.codeBuddyAuth ? { DSH_CODEBUDDY_AUTH_FILE: run.codeBuddyAuth } : {}),
    DSH_MEMORY_EVAL_TURN: JSON.stringify({ trace, mock: run.mock, forceCompaction, threshold, contextFile, timlReplay, probe: run.mock ? probe : undefined }),
  };
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !Object.hasOwn(overrides, key.toUpperCase())));
  const start = performance.now();
  const submittedAt = performance.timeOrigin + start;
  let status;
  {
    await using input = await open(stdinPath, 'r');
    await using out = await open(stdoutPath, 'w', 0o600);
    await using err = await open(stderrPath, 'w', 0o600);
    // Files avoid Windows argument-length limits and preserve the final JSON
    // when Harness explicitly exits before a piped stdout write is flushed.
    let program = process.execPath;
    let parameters = args;
    if (run.launcher) {
      program = run.launcher;
      parameters = args.slice(1);
      if (program.toLowerCase().endsWith('.cmd')) {
        overrides.DSH_EVAL_COMMAND = program;
        overrides.DSH_EVAL_PARAMETERS = JSON.stringify(parameters);
        program = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        parameters = ['-NoProfile', '-NonInteractive', '-Command',
          '$a = @(ConvertFrom-Json -InputObject $env:DSH_EVAL_PARAMETERS); & $env:DSH_EVAL_COMMAND @a; exit $LASTEXITCODE'];
      }
    }
    const child = spawn(program, parameters, {
      cwd: run.cwd, timeout: run.timeout, windowsHide: true, stdio: [input.fd, out.fd, err.fd],
      env: { ...env, ...overrides },
    });
    status = await once(child, 'close');
  }
  const [exit, signal] = status;
  const wallMs = performance.now() - start;
  const [stdout, stderr] = await Promise.all([readFile(stdoutPath, 'utf8'), readFile(stderrPath, 'utf8')]);
  const traceText = await readFile(trace, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  const records = assembleTrace(parseLines(traceText));
  let events;
  try {
    events = parseLines(stdout);
  } catch {
    return { wallMs, submittedAt, records, error: `Harness emitted non-JSON output (exit ${exit ?? signal})` };
  }
  const final = events.findLast(event => event.type === 'final');
  if (exit !== 0 || final?.reason.kind !== 'completed') {
    let detail = (events.findLast(event => event.type === 'error')?.message
      ?? stderr.trim().split('\n').findLast(line => line.startsWith('dsh:'))
      ?? stderr.trim().slice(-1200)) || null;
    if (run.codeBuddyAuth && detail) detail = detail
      .replace(/\bBearer\s+[\w.+/=-]+/gi, 'Bearer [redacted]')
      .replace(/\b(access.?token|refresh.?token|api.?key)["']?\s*[:=]\s*["']?[^\s,;"']+/gi, '$1=[redacted]');
    if (detail && process.env.DEEPSEEK_API_KEY) detail = detail.replaceAll(process.env.DEEPSEEK_API_KEY, '[redacted]');
    return { wallMs, submittedAt, records, error: detail ?? `Harness exited ${exit ?? signal} (${final?.reason.kind ?? 'no final event'})` };
  }
  return { session: final.sessionId, answer: final.text, wallMs, submittedAt, records };
}
