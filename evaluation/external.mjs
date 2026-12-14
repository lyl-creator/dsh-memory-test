import { stat } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';

export const portable = process.env.DSH_EVAL_PORTABLE === '1';
const file = async value => stat(value).then(item => item.isFile(), () => false);

export function pathLaunchers(env) {
  const paths = [];
  for (const entry of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(dir) || /^[/\\]{2}/.test(dir)) continue;
    for (const name of ['dsh.exe', 'dsh.cmd']) paths.push(join(dir, name));
  }
  return paths;
}

// Isolated CLI runs require a full package tree. Desktop discovery is for Web only.
export async function installedHarness(env = process.env) {
  const paths = env.DSH_EVAL_HARNESS ? [env.DSH_EVAL_HARNESS] : pathLaunchers(env);
  for (const path of paths) {
    if (isAbsolute(path) && /[\\/]dsh\.(exe|cmd)$/i.test(path) && await file(path)) return path;
  }
  return null;
}

export async function externalCli(input) {
  const auto = input === 'auto';
  const host = auto ? await installedHarness() : resolve(input);
  if (!host) throw new Error('未找到外部 Harness，请填写其 lib/bin.js 路径，或使用 Harness Web。');
  const fileName = join('@deepseek-ai', 'dsh', 'lib', 'bin.js');
  const isEntry = /[\\/]bin\.js$/i.test(host);
  const packages = isEntry ? dirname(dirname(dirname(dirname(host)))) : join(dirname(host), 'node_modules');
  const entries = isEntry ? [host] : [join(packages, fileName), join(dirname(host), '..', fileName)];
  const launchers = isEntry ? [join(packages, '.bin', 'dsh.cmd'), join(dirname(packages), 'dsh.cmd')] : [host];
  for (const cli of entries) {
    if (!await file(cli)) continue;
    for (const launcher of launchers) {
      if (/[\\/]dsh\.(exe|cmd)$/i.test(launcher) && await file(launcher)) return { cli, launcher };
    }
  }
  throw new Error('隔离模式需要完整的 Harness CLI 安装（含 dsh.cmd 和 lib/bin.js）。也可使用 Harness Web。');
}
