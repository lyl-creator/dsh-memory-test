import { openQuestionEvents } from './question-events.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export async function connectWeb(url) {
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
