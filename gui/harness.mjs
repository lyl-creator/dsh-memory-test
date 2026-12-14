import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import { harnessCatalog, pluginNotice, powershell } from './installations.mjs';

const system = resolve(dirname(powershell), '../..');

// Let Windows dispatch the HTTP link to the registered browser. Keep the
// launch token out of the PowerShell command line and the GUI response.
async function openBrowser(url) {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '$address = $env:DSH_EVAL_BROWSER_URL',
    'Remove-Item Env:DSH_EVAL_BROWSER_URL',
    'Start-Process -FilePath $address -WindowStyle Normal -ErrorAction Stop',
  ].join('; ');
  try {
    await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true, timeout: 15000, env: { ...process.env, DSH_EVAL_BROWSER_URL: url },
    });
  } catch {
    throw new Error('无法在默认浏览器中打开 DeepSeek Harness，请检查 Windows 的 HTTP 默认浏览器设置后重试。');
  }
}
export async function environment() {
  if (process.env.DSH_EVAL_PORTABLE === '1') {
    const { stdout } = await promisify(execFile)(process.env.DSH_EVAL_PYTHON, ['--version'], { windowsHide: true });
    return { portable: true, engine: process.versions.bun, python: stdout.trim() };
  }
  const tools = ['node.exe', 'npm.cmd', 'npx.cmd', 'pnpm.cmd', 'py.exe', 'python.exe'];
  const found = await Promise.all(tools.map(async file => {
    const ok = await promisify(execFile)(join(system, 'where.exe'), [file], {
      windowsHide: true, timeout: 4000,
    }).then(({ stdout }) => stdout.split(/\r?\n/).some(path => path && !/\\WindowsApps\\python.exe$/i.test(path)), () => false);
    return [file.split('.')[0], ok];
  }));
  return { version: process.versions.node, ...Object.fromEntries(found) };
}

async function localPort() {
  const server = createServer();
  return new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => accept(port));
    });
  });
}

// The guardian owns only the DSH process tree, never a manually connected session.
const guardian = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -LiteralPath $env:DSH_EVAL_JOB',
  '[DshEvaluationJob]::FenceProcess()',
  '$nodeArguments = @(ConvertFrom-Json -InputObject $env:DSH_EVAL_ARGS)',
  'if ($env:DSH_EVAL_QUERY_VERSION -eq "1") { & $env:DSH_EVAL_NODE --version }',
  '& $env:DSH_EVAL_NODE @nodeArguments',
  'exit $LASTEXITCODE',
].join('; ');

export function managedHarness(repository, outputRoot, discover) {
  const catalog = harnessCatalog(repository, outputRoot, discover);
  let state = 'stopped';
  let error = '';
  let current;
  let plugins;
  const status = () => ({ state, error, ...catalog.snapshot(), plugins,
    ...(process.env.DSH_EVAL_PORTABLE === '1' && { portable: true }) });
  async function configure(id) {
    if (current) throw new Error('请先停止本次启动的 Harness 或等待检查结束。');
    if (id === undefined) await catalog.load(true);
    else await catalog.select(id);
    plugins = undefined;
    error = '';
    state = 'stopped';
  }
  function stop(message = '') {
    error = message;
    const child = current?.child;
    clearTimeout(current?.timer);
    if (child) {
      state = 'stopping';
      child.kill();
    } else {
      current = undefined;
      state = message ? 'failed' : 'stopped';
    }
  }
  async function launch(job) {
    await catalog.load();
    const selected = catalog.selected();
    if (!selected || !await stat(selected.path).then(s => s.isFile(), () => false)) {
      if (job === current) stop('未找到所选 Harness，请重新检测并选择安装。');
      return;
    }
    const args = job.check ? ['web', '--help'] : ['web', '--patch', join(repository, 'evaluation', 'replay-web.patch.json')];
    const port = job.check ? null : await localPort();
    if (job !== current) return;
    if (!job.check) args.push('--no-open', '--port', String(port), '--host', '127.0.0.1');
    const child = job.child = spawn(powershell,
      ['-NoProfile', '-NonInteractive', '-Command', guardian], {
        cwd: repository, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, DSH_EVAL_JOB: join(repository, 'gui', 'windows-job.cs'),
          DSH_EVAL_NODE: selected.path, DSH_EVAL_ARGS: JSON.stringify(args), DSH_EVAL_QUERY_VERSION: selected.version ? '0' : '1',
          DSH_EVAL_REPLAY_ROOT: resolve(outputRoot), DSH_TELEMETRY_DISABLED: '1' },
      });
    // Also handle a normal exit of a directly launched server.
    const cleanup = () => child.kill();
    process.once('exit', cleanup);
    child.once('error', () => { error = '无法启动 DSH，请检查 Windows PowerShell 和环境配置。'; });
    child.once('close', code => {
      process.removeListener('exit', cleanup);
      if (job !== current) return;
      clearTimeout(job.timer);
      if (job.check && state === 'checking') {
        plugins.checked = code === 0 && job.webHelp;
        if (!plugins.checked) error ||= '未能完成 Web 插件检查。请核对安装，或启动 DSH 查看实际加载情况。';
      } else if (state !== 'stopping') error ||= state === 'ready' ? 'DSH 意外退出，请重新启动。'
        : 'DSH 启动失败，请检查环境和网络，或展开手动连接，在终端运行命令查看详情。';
      state = error ? 'failed' : 'stopped';
      current = undefined;
    });
    for (const stream of [child.stdout, child.stderr]) {
      let pending = '';
      function consume(chunk) {
        if (current !== job || state === 'stopping') return;
        const lines = (pending + chunk).split(/[\r\n]/);
        pending = lines.pop().slice(-16384);
        for (const line of lines) {
          if (pluginNotice(line)) plugins.warning = true;
          if (!selected.version && /^\d+\.\d+\.\d+[\w.+-]{0,54}$/.test(line.trim())) selected.version = line.trim();
          if (job.check) {
            if (/--no-open|--profile web\b/.test(line)) job.webHelp = true;
            continue;
          }
          if (state !== 'starting') continue;
          const match = line.match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/\?token=[\w.%-]+/);
          if (Number(match?.[1]) !== port) continue;
          job.url = match[0];
          pending = '';
          clearTimeout(job.timer);
          state = 'ready';
          plugins.checked = true;
          return;
        }
      }
      stream.setEncoding('utf8').on('data', consume).on('end', () => consume('\n'));
    }
  }
  return {
    status, stop, configure, load: catalog.load,
    start(check = false) {
      if (current) return;
      error = '';
      state = check ? 'checking' : 'starting';
      plugins = { checked: false, warning: false };
      const job = current = { check, webHelp: false };
      job.timer = setTimeout(() => stop(check ? '检查插件超时。' : '启动超时，请检查 Harness 安装和环境配置。'), check ? 45000 : 120000);
      launch(job).catch(() => {
        if (job === current) stop('无法启动所选 Harness，请检查本机安装和 PowerShell。');
      });
    },
    link() {
      if (state !== 'ready') throw new Error('请先启动 DSH，或展开手动连接填写本机链接。');
      return current.url;
    },
    async open() {
      await openBrowser(this.link());
    },
  };
}
