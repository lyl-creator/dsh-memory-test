import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadTimlReplay } from '../evaluation/timlmembench.mjs';

const bands = [[4, 8], [8, 16], [16, 32], [32, 64], [64, 128], [128, 256], [256, 512], [512, 1024]];
const mrcrSource = 'https://github.com/google-deepmind/eval_hub/tree/master/eval_hub/mrcr_v2';
function dialogue(id, family, source, description, scales) {
  return Object.entries(scales).map(([key, scale]) => ({
    id: id + '-' + key, family, scale, label: family + ' · ' + scale, source, description,
    exactReplay: true, switchReplay: true,
  }));
}
const catalog = [
  ...dialogue('chat', '中文陪伴记忆 2.2', 'https://github.com/Ornn8/chat-memory-benchmark/tree/main/benchmark-2.2',
    '中文 · 事实更新和隐含指代。选取不超过上限的开发题，每个人物最多 3 题，每题独立回放。', {
      '112': '112 轮 · 快速验证', '500': '≤ 500 轮 · 双人物', '2000': '≤ 2,000 轮 · 双人物',
      m01: '≤ 7,043 轮 · 宋雨橙', m02: '≤ 5,413 轮 · 孟远舟',
    }),
  ...dialogue('beam', 'BEAM', 'https://github.com/mohammadtavakoli78/BEAM',
    '英文 · 知识更新、信息抽取、跨会话推理。每档前 3 段各选 1 题，10M 取第 1 段的更新题。', {
      '128k': '128K · 上游 100K', '500k': '500K', '1m': '1M', '10m': '10M · 极长',
    }),
  ...dialogue('halu', 'HaluMem', 'https://github.com/MemTensor/HaluMem',
    '英文 · 记忆冲突与更新。前 3 位用户，取各自最后一个有题的会话，优先考查状态更新。', {
      '160k': '160K · Medium', '1m': '1M · Long',
    }),
  ...dialogue('persona', 'PersonaMem', 'https://github.com/bowen-upenn/PersonaMem',
    '英文 · 用户偏好与画像。选择前 3 段匹配历史中各自最长的题，按选项自动评分。', {
      '32k': '32K', '128k': '128K', '1m': '1M',
    }),
  { id: 'timlmembench', label: 'TimlMemBench 中文', description: '中文记忆题，助手实时回答', source: 'https://github.com/lyirs/TimlMemBench' },
  ...bands.map(([low, high]) => ({ id: 'mrcr-' + low * 1024 + '-' + high * 1024,
    label: 'MRCR v2 · ' + low + '–' + high + 'K', description: '8 针 · 英文 · 按原角色回放 · 每档取前 10 段',
    source: mrcrSource, exactReplay: true, family: 'MRCR v2', scale: low + '–' + high + 'K' })),
  { id: 'longds-netflix', label: 'LongDS v1.1 Lite · Netflix', description: '官方 task2 · 1 段 34 轮 · 助手实时分析',
    source: 'https://huggingface.co/datasets/zjunlp/LongDS' },
];
const script = fileURLToPath(new URL('../evaluation/datasets.py', import.meta.url));
const execute = promisify(execFile);

export function datasetLibrary(repository, root) {
  const jobs = new Map();
  const directory = id => id === 'timlmembench' ? join(repository, 'data', 'timlmembench-zh') : join(root, id);
  const dataset = id => catalog.find(item => item.id === id);
  const exists = path => lstat(path).then(file => file.isFile()).catch(() => false);
  const local = id => join(directory(id), 'replay.jsonl');
  const installed = async id => id === 'timlmembench'
    ? (await Promise.all(['sessions.jsonl', 'questions.jsonl', 'governance_cases_v1.jsonl', 'splits.json']
      .map(name => exists(join(directory(id), name))))).every(Boolean)
    : await exists(local(id));
  const launcher = join(repository, 'evaluation', 'launch-replay.mjs');
  const quoted = process.platform === 'win32' ? launcher.replaceAll("'", "''") : launcher.replaceAll("'", "'\\''");
  const command = process.env.DSH_EVAL_PORTABLE === '1'
    ? "dsh web --patch '" + join(repository, 'evaluation', 'replay-web.patch.json').replaceAll("'", "''") + "'"
    : "node '" + quoted + "'";

  async function download(id) {
    if (!dataset(id)) throw new Error('未知数据集');
    if (jobs.get(id)?.status === 'downloading') return;
    jobs.set(id, { status: 'downloading' });
    try {
      await mkdir(root, { recursive: true });
      if (await installed(id)) {
        jobs.delete(id);
        return;
      }
      const temp = await mkdtemp(join(root, '.download-'));
      try {
        if (id === 'timlmembench') {
          await loadTimlReplay(temp);
          await mkdir(join(directory(id), '..'), { recursive: true });
        } else {
          const custom = process.env.DSH_EVAL_PYTHON;
          const windows = !custom && process.platform === 'win32';
          const { stdout } = await execute(custom ?? (windows ? 'py' : 'python3'),
            [...(windows ? ['-3'] : []), '-X', 'utf8', script, id, temp, '10'], { timeout: 900_000, windowsHide: true });
          const lengths = dataset(id).switchReplay ? JSON.parse(await readFile(join(temp, 'lengths.json'), 'utf8')) : undefined;
          await writeFile(join(temp, 'info.json'), JSON.stringify({ cases: Number(stdout.trim()), lengths }));
        }
        // An interrupted TimlMemBench run may already have cached individual assets.
        if (id === 'timlmembench') await rm(directory(id), { recursive: true, force: true });
        await rename(temp, directory(id));
        jobs.delete(id);
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    } catch (error) {
      const detail = error.stderr?.trim().split('\n').at(-1) || error.message;
      jobs.set(id, { status: 'error', error: '下载失败。' + detail });
    }
  }

  return {
    command, dataset, installed, local, download,
    async list() {
      return Promise.all(catalog.map(async item => {
        const ready = await installed(item.id);
        const info = ready && item.id !== 'timlmembench' ? await readFile(join(directory(item.id), 'info.json'), 'utf8').then(JSON.parse).catch(() => null) : null;
        return { ...item, ready, ...info, ...jobs.get(item.id) };
      }));
    },
    busy: id => jobs.get(id)?.status === 'downloading',
    async remove(id) {
      if (!dataset(id)) throw new Error('未知数据集');
      if (jobs.get(id)?.status === 'downloading') throw new Error('请等待下载完成');
      await rm(directory(id), { recursive: true, force: true });
      jobs.delete(id);
    },
  };
}
