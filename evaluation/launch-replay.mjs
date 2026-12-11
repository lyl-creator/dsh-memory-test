import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { HARNESS_VERSION } from './harness.mjs';

const packageName = '@deepseek-ai/dsh';
const repository = fileURLToPath(new URL('../', import.meta.url));
const execute = promisify(execFile);
const isFile = path => stat(path).then(entry => entry.isFile()).catch(() => false);

async function findNpm(directories) {
  for (const directory of new Set([dirname(process.execPath), ...directories])) {
    const npm = await realpath(join(directory, 'npm')).catch(() => '');
    const candidates = [
      join(directory, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      join(directory, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      ...(basename(npm) === 'npm-cli.js' ? [npm] : []),
    ];
    for (const candidate of candidates) {
      if (await isFile(candidate)) return candidate;
    }
  }
  return null;
}

async function compatibleEntry(packages) {
  for (const directory of new Set(packages)) {
    const manifest = await readFile(join(directory, 'package.json'), 'utf8').then(JSON.parse).catch(() => null);
    if (manifest?.name !== packageName || manifest.version !== HARNESS_VERSION) continue;
    const bin = manifest.bin?.dsh;
    if (typeof bin === 'string' && await isFile(resolve(directory, bin))) return resolve(directory, bin);
  }
  return null;
}

async function npmPath(npm, args, env) {
  if (!npm) return '';
  const result = await execute(process.execPath, [npm, ...args], {
    env, timeout: 5000, windowsHide: true,
  }).catch(() => null);
  const path = result?.stdout.trim();
  return path && isAbsolute(path) && !/[\r\n]/u.test(path) ? path : '';
}

export async function resolveReplayLaunch({ root = repository, env = process.env } = {}) {
  const directories = (env.PATH ?? env.Path ?? '').split(delimiter)
    .map(path => path.replace(/^"(.*)"$/u, '$1')).filter(isAbsolute);
  const dsh = await Promise.all(directories.map(directory => realpath(join(directory, 'dsh')).catch(() => null)));
  const installed = [
    ...dsh.filter(Boolean).map(path => dirname(dirname(path))),
    ...directories.flatMap(directory => [
      join(directory, 'node_modules', packageName),
      join(directory, '..', 'lib', 'node_modules', packageName),
    ]),
    join(root, 'node_modules', packageName),
    join(root, 'data', 'eval-harness', 'node_modules', packageName),
  ];
  const web = ['web', '--patch', join(root, 'evaluation', 'replay-web.patch.json')];
  const found = await compatibleEntry(installed);
  if (found) return { args: [found, ...web], reused: true };

  const npm = await findNpm(directories);
  const [global, configuredCache] = await Promise.all([
    npmPath(npm, ['root', '--global'], env),
    npmPath(npm, ['config', 'get', 'cache'], env),
  ]);
  const standardCache = process.platform === 'win32'
    ? join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'npm-cache')
    : join(homedir(), '.npm');
  const npx = join(configuredCache || env.npm_config_cache || env.NPM_CONFIG_CACHE || standardCache, '_npx');
  const entries = await readdir(npx, { withFileTypes: true }).catch(() => []);
  const cached = await compatibleEntry([
    ...(global ? [join(global, packageName)] : []),
    ...entries.filter(entry => entry.isDirectory()).map(entry => join(npx, entry.name, 'node_modules', packageName)),
  ]);
  if (cached) return { args: [cached, ...web], reused: true };

  if (!npm) throw new Error('找不到兼容的 DSH 或 npm。请安装包含 npm 的 Node.js 后重试。');
  return { args: [npm, 'exec', '--', packageName + '@' + HARNESS_VERSION, ...web], reused: false };
}

async function main() {
  const { args, reused } = await resolveReplayLaunch();
  console.log(reused ? '正在复用本机 DSH ' + HARNESS_VERSION + ' 启动原角色回放。'
    : '本机未找到 DSH ' + HARNESS_VERSION + '，将由 npm 获取这个版本。');
  const child = spawn(process.execPath, args, { stdio: 'inherit' });
  const [code] = await once(child, 'exit');
  process.exitCode = code ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
