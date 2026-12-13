import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { installedHarness, portable } from '../evaluation/external.mjs';

const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const powershell = join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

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
    return { portable: true, engine: process.versions.bun, python: stdout.trim(), harness: Boolean(await installedHarness()) };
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

// The guardian owns only the DSH process tree, including npm on first use.
const guardian = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -LiteralPath $env:DSH_EVAL_JOB',
  '[DshEvaluationJob]::FenceProcess()',
  '$nodeArguments = @(ConvertFrom-Json -InputObject $env:DSH_EVAL_ARGS)',
  '& $env:DSH_EVAL_NODE @nodeArguments',
  'exit $LASTEXITCODE',
].join('; ');

export function managedHarness(repository, outputRoot) {
  let state = 'stopped';
  let error = '';
  let current;
  const status = () => ({ state, error, ...(process.env.DSH_EVAL_PORTABLE === '1' && { portable: true }) });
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
    const launcher = portable ? await installedHarness() : process.execPath;
    if (!launcher) throw new Error('未找到外部 Harness');
    const { args, reused } = portable
      ? { args: ['web', '--patch', join(repository, 'evaluation', 'replay-web.patch.json')], reused: true }
      : await (await import('../evaluation/launch-replay.mjs')).resolveReplayLaunch();
    if (!reused) args.splice(2, 0, '--yes');
    const port = await localPort();
    if (job !== current) return;
    args.push('--no-open', '--port', String(port), '--host', '127.0.0.1');
    const child = job.child = spawn(powershell,
      ['-NoProfile', '-NonInteractive', '-Command', guardian], {
        cwd: repository, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, DSH_EVAL_JOB: join(repository, 'gui', 'windows-job.cs'),
          DSH_EVAL_NODE: launcher, DSH_EVAL_ARGS: JSON.stringify(args),
          DSH_EVAL_REPLAY_ROOT: resolve(outputRoot), DSH_TELEMETRY_DISABLED: '1' },
      });
    // Also handle a normal exit of a directly launched server.
    const cleanup = () => child.kill();
    process.once('exit', cleanup);
    child.once('error', () => { error = '无法启动 DSH，请检查 Windows PowerShell 和环境配置。'; });
    child.once('close', () => {
      process.removeListener('exit', cleanup);
      if (job !== current) return;
      clearTimeout(job.timer);
      if (state !== 'stopping') error ||= state === 'ready' ? 'DSH 意外退出，请重新启动。'
        : 'DSH 启动失败，请检查环境和网络，或展开手动连接，在终端运行命令查看详情。';
      state = error ? 'failed' : 'stopped';
      current = undefined;
    });
    for (const stream of [child.stdout, child.stderr]) {
      let pending = '';
      stream.setEncoding('utf8').on('data', chunk => {
        if (state !== 'starting' || current !== job) return;
        const lines = (pending + chunk).split(/[\r\n]/);
        pending = lines.pop().slice(-8192);
        for (const line of lines) {
          const match = line.match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/\?token=[\w.%-]+/);
          if (Number(match?.[1]) !== port) continue;
          job.url = match[0];
          pending = '';
          clearTimeout(job.timer);
          state = 'ready';
          return;
        }
      });
    }
  }
  return {
    status, stop,
    start() {
      if (current) return;
      error = '';
      state = 'starting';
      const job = current = {};
      job.timer = setTimeout(() => stop('启动超时，请检查 Harness 安装和环境配置。'), 120000);
      launch(job).catch(() => {
        if (job === current) stop(process.env.DSH_EVAL_PORTABLE === '1'
          ? '未找到外部 dsh.exe 或 dsh.cmd。请将它的目录加入 PATH 后重新打开，或展开手动连接。' : '未能启动 DSH，请打开环境检查，确认已安装 Node.js 和 npm。');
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
