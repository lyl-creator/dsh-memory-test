import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const launcher = fileURLToPath(import.meta.url);
const repository = fileURLToPath(new URL('../', import.meta.url));
const server = join(repository, 'gui', 'server.mjs');
const windows = process.platform === 'win32';
const desktopName = 'dsh-memory-test.desktop';

function desktopArgument(path) {
  if (/[\r\n\t]/u.test(path)) throw new Error('启动器路径不能包含换行或制表符');
  const argument = path.replaceAll('%', '%%').replace(/[\\$\x60"]/gu, '\\$&');
  return '"' + argument.replaceAll('\\', '\\\\') + '"';
}

async function installDesktopEntry() {
  if (process.platform !== 'linux') throw new Error('Windows 请双击仓库里的 launch-windows.cmd');
  const filename = join(repository, desktopName);
  const entry = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=DSH Memory Evaluation',
    'Name[zh_CN]=DSH 记忆评测',
    'Comment=Open the local evaluation interface',
    'Comment[zh_CN]=打开本机评测界面',
    'Exec=' + [process.execPath, launcher].map(desktopArgument).join(' '),
    'Icon=utilities-terminal',
    'Terminal=true',
    'StartupNotify=false',
    '',
  ].join('\n');
  try {
    await writeFile(filename, entry, { flag: 'wx', mode: 0o755 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await lstat(filename)).isFile() || await readFile(filename, 'utf8') !== entry) {
      throw new Error('项目中已存在内容不同的启动器，请先将其改名：' + filename);
    }
  }
  const trust = spawnSync('gio', ['set', '-t', 'string', filename, 'metadata::trusted', 'true'], { stdio: 'ignore' });
  console.log('项目启动器：' + filename);
  if (trust.status !== 0) console.log('若文件管理器提示未受信任，请右键选择“允许启动”。');
}

function openBrowser(address) {
  const child = windows
    ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:DSH_EVAL_URL'], {
      env: { ...process.env, DSH_EVAL_URL: address }, windowsHide: true, detached: true, stdio: 'ignore',
    })
    : spawn('xdg-open', [address], { detached: true, stdio: 'ignore' });
  child.on('error', () => console.error('请在浏览器打开 ' + address));
  child.on('exit', code => {
    if (code !== 0) console.error('请在浏览器打开 ' + address);
  });
  child.unref();
}

function startServer(noBrowser) {
  const options = { cwd: repository, stdio: ['ignore', 'pipe', 'inherit'] };
  const envFile = existsSync(join(repository, '.env.eval')) ? '--env-file=.env.eval' : '';
  const args = [...(envFile ? [envFile] : []), server, '--port', '0'];
  // Keep the guardian in the Windows console. It owns the job handle and
  // closes it when the console goes away, even if Node cannot run a handler.
  const child = windows
    ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -LiteralPath $env:DSH_EVAL_JOB',
      '[DshEvaluationJob]::FenceProcess()',
      "$nodeArguments = @($env:DSH_EVAL_ENVFILE, $env:DSH_EVAL_SERVER, '--port', '0') | Where-Object { $_ }",
      '& $env:DSH_EVAL_NODE @nodeArguments',
      'exit $LASTEXITCODE',
    ].join('; ')], {
      ...options,
      windowsHide: false,
      env: { ...process.env, DSH_EVAL_JOB: join(repository, 'gui', 'windows-job.cs'),
        DSH_EVAL_NODE: process.execPath, DSH_EVAL_SERVER: server, DSH_EVAL_ENVFILE: envFile },
    })
    : spawn(process.execPath, args, { ...options, detached: true });

  let stopping = false;
  function signalGroup(signal) {
    if (!child.pid) return;
    try {
      process.kill(windows ? child.pid : -child.pid, signal);
    } catch (error) {
      if (error.code !== 'ESRCH') console.error(error.message);
    }
  }
  function stop() {
    if (stopping) return;
    stopping = true;
    signalGroup('SIGTERM');
    if (!windows && child.pid) setTimeout(() => signalGroup('SIGKILL'), 750);
  }
  for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.on(signal, stop);

  let opened = false;
  createInterface({ input: child.stdout }).on('line', line => {
    console.log(line);
    const match = /(?:^|\s)(http:\/\/127\.0\.0\.1:\d{1,5})$/u.exec(line);
    if (match && !opened && !noBrowser && !stopping) {
      opened = true;
      openBrowser(match[1]);
    }
  });
  child.once('error', error => {
    console.error(error.message);
    process.exitCode = 1;
    stop();
  });
  child.once('close', code => {
    if (!stopping) {
      process.exitCode = code ?? 1;
      stop();
    }
  });
}

try {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 24 || (major === 24 && minor < 9)) throw new Error('需要 Node.js 24.9 或更新版本');
  const { values } = parseArgs({ options: {
    install: { type: 'boolean' },
    'no-browser': { type: 'boolean' },
  } });
  if (values.install) await installDesktopEntry();
  else startServer(values['no-browser']);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
