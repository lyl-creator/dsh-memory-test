import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { pathLaunchers } from '../evaluation/external.mjs';

export const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32',
  'WindowsPowerShell', 'v1.0', 'powershell.exe');
const file = path => stat(path).then(s => s.isFile(), () => false);
const key = path => resolve(path).toLowerCase();
const version = value => typeof value === 'string' && /^\d+\.\d+\.\d+[\w.+-]{0,54}$/.test(value) ? value : '';

// Read installer metadata only. Discovery never executes a CLI found on PATH.
async function desktopRecords() {
  if (process.platform !== 'win32') return [];
  const script = [
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
    "$roots = 'HKCU:\\Software','HKLM:\\Software','HKLM:\\Software\\WOW6432Node'",
    "$paths = $roots | ForEach-Object { $_ + '\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' }",
    "$apps = Get-ItemProperty -Path $paths -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'DeepSeek Harness' -and $_.InstallLocation } | Select-Object InstallLocation,DisplayVersion",
    'ConvertTo-Json -Compress -InputObject @($apps)',
  ].join('; ');
  try {
    const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 5000 });
    return JSON.parse(stdout.trim().replace(/^\uFEFF/, ''));
  } catch { return []; }
}

async function packageVersion(path) {
  const dir = dirname(path);
  for (const base of [join(dir, 'node_modules'), join(dir, '..')]) {
    try {
      const pkg = JSON.parse(await readFile(join(base, '@deepseek-ai', 'dsh', 'package.json'), 'utf8'));
      if (pkg.name === '@deepseek-ai/dsh') return version(pkg.version);
    } catch { /* Standalone launchers need not have an adjacent npm manifest. */ }
  }
  return '';
}

export async function discoverHarness(repository, env = process.env, records) {
  const desktop = new Map();
  const roots = [
    ...(records ?? await desktopRecords()),
    ...[env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles, env['ProgramFiles(x86)']]
      .filter(Boolean).map(base => ({ InstallLocation: join(base, 'DeepSeek Harness') })),
  ];
  for (const { InstallLocation: dir, DisplayVersion } of roots) {
    if (!dir || !isAbsolute(dir) || /^[/\\]{2}/.test(dir)) continue;
    const path = join(dir, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd');
    if (!desktop.has(path) && await file(join(dir, 'DeepSeek Harness.exe'))) desktop.set(path, version(DisplayVersion));
  }
  const local = join(repository, 'data', 'eval-harness', 'node_modules', '.bin');
  const custom = env.DSH_EVAL_HARNESS;
  const paths = [...new Set([...desktop.keys(), ...pathLaunchers(env), ...pathLaunchers({ PATH: local }), custom].filter(Boolean))];
  const found = await Promise.all(paths.map(async path => {
    if (!isAbsolute(path) || !/[\\/]dsh\.(exe|cmd)$/i.test(path) || !await file(path)) return null;
    const canonical = await realpath(path).catch(() => path);
    const id = createHash('sha256').update(key(canonical)).digest('hex');
    const source = desktop.has(path) ? '官网桌面版' : key(dirname(path)) === key(local) ? '项目本地版'
      : path === custom ? '指定启动器' : 'PATH 命令行版';
    return { id, path, source, version: desktop.get(path) || await packageVersion(path) };
  }));
  const unique = new Map();
  for (const item of found) if (item && !unique.has(item.id)) unique.set(item.id, item);
  const items = [...unique.values()];
  const preferred = custom ? found.find(item => item?.path === custom)?.id : items[0]?.id;
  return { items, preferred: preferred || '', invalidOverride: Boolean(custom && !preferred) };
}

export function harnessCatalog(repository, outputRoot, discover = discoverHarness) {
  const preference = join(outputRoot, '..', 'harness-choice.txt');
  let scan;
  let inventory;
  let choice;
  function load(refresh = false) {
    if (!scan || refresh) {
      scan = Promise.all([discover(repository), readFile(preference, 'utf8').catch(() => '')])
        .then(([result, saved]) => {
          inventory = result;
          choice = saved.trim() || 'auto';
        });
    }
    return scan;
  }
  function selected() {
    const id = choice === 'auto' ? inventory?.preferred : choice;
    return inventory?.items.find(item => item.id === id);
  }
  function snapshot() {
    if (!inventory) return {};
    const selectedId = selected()?.id;
    const missing = selectedId ? '' : choice !== 'auto' ? '上次选定的安装已失效，请重新选择版本。'
      : inventory.invalidOverride ? 'DSH_EVAL_HARNESS 路径无效，请重新选择版本或修正环境变量。'
      : '未找到本机 Harness。安装官网桌面版后请重新检测，或手动连接已有服务。';
    return { installations: { ...inventory, choice, selectedId, missing } };
  }
  async function select(id) {
    await load();
    if (id !== 'auto' && !inventory.items.some(item => item.id === id)) throw new Error('请从检测到的 Harness 安装中选择。');
    try {
      await mkdir(dirname(preference), { recursive: true });
      await writeFile(preference, id, 'utf8');
    } catch { throw new Error('无法保存版本选择，请检查评测工具的数据目录是否可写。'); }
    choice = id;
  }
  return { load, selected, snapshot, select };
}

// Never expose plugin identities, CLI logs or launch credentials in the status API.
export function pluginNotice(text) {
  const line = text.replace(/\x1b\[[0-9;]*m/g, '');
  return /skipping profile bundle "| is incompatible with dsh \d/i.test(line);
}
