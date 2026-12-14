import { openQuestionEvents } from './question-events.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export function cancelled() {
  return Boolean(process.env.DSH_EVAL_CANCEL_FILE && existsSync(process.env.DSH_EVAL_CANCEL_FILE));
}

export function checkCancellation() {
  if (cancelled()) throw new Error('评测已终止');
}

export async function archiveCompleted(host, output) {
  if (!host || process.env.DSH_EVAL_ARCHIVE !== '1' || cancelled()) return;
  console.log('正在归档本次会话');
  try {
    const stats = await host.archive();
    await writeFile(join(output, 'archive.json'), JSON.stringify(stats));
    console.log('已归档 ' + stats.archived + '/' + stats.total + ' 个会话。');
  } catch {
    console.warn('报告已保存，归档未完成，请在 Harness 查看。');
    await writeFile(join(output, 'archive.json'), JSON.stringify({ failed:true })).catch(() => {});
  }
}

export async function connectWeb(url) {
  checkCancellation();
  const script = fileURLToPath(new URL('./web_client.py', import.meta.url));
  const custom = process.env.DSH_EVAL_PYTHON;
  const windowsLauncher = !custom && process.platform === 'win32';
  const env = { ...process.env };
  delete env.DSH_WEB_START_URL;
  const python = spawn(custom ?? (windowsLauncher ? 'py' : 'python3'),
    [...(windowsLauncher ? ['-3'] : []), '-u', script],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env });
  const exited = once(python, 'close').catch(() => {});
  python.stdin.on('error', () => {});
  const output = createInterface(python.stdout)[Symbol.asyncIterator]();
  let questions;
  const close = async () => {
    questions?.close();
    python.stdin.end();
    await exited;
  };
  async function call(kind, args) {
    checkCancellation();
    const line = output.next();
    python.stdin.write(JSON.stringify({ kind, ...args }) + '\n');
    const received = await line;
    if (received.done) throw new Error('无法运行 Python Web 控制脚本。请安装 Python 3.9 或更高版本。');
    const result = JSON.parse(received.value);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  }

  try {
    questions = await openQuestionEvents(await call('connect', { url }));
  } catch (error) {
    await close();
    throw error;
  }

  return {
    close,
    archive: () => call('archive', {}),
    checkReplay: () => call('replay', {}),
    async create(workspace, variant, test, selection) {
      await mkdir(workspace, { recursive: true });
      const { session } = await call('create', { cwd: workspace, selection, title: 'DSH 评测 · ' + variant + ' · ' + test + ' · ' + basename(workspace) });
      return { session, workspace };
    },
    async turn(run, { prompt, forceCompaction, timeout, assistant, threshold }) {
      let result;
      try {
        questions.begin(run.session);
        result = await call('turn', { session: run.session, prompt, compact: forceCompaction, timeout_ms: timeout, assistant, threshold });
      } catch (error) {
        result = { session: run.session, records: [], error: error.message };
      }
      result.records.push(...await questions.finish());
      return { ...result, workspace: run.workspace };
    },
  };
}
