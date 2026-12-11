import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { summary } from './metrics.mjs';
import { renderReport } from './report.mjs';

const same = (left, right, fields) => fields.every(key => JSON.stringify(left[key]) === JSON.stringify(right[key]));
const comparisonKeys = ['datasetSha256', 'cases', 'repeat', 'compaction', 'extraTurns', 'models', 'questionPolicy', 'scoringVersion', 'historicalAssistant'];
const readSummary = directory => readFile(join(directory, 'summary.json'), 'utf8').then(JSON.parse).catch(() => null);
const readRows = async (directory, name) => (await readFile(join(directory, name), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);

export async function compareWebRuns(outputRoot, currentDirectory, output) {
  const current = await readSummary(currentDirectory);
  if (current?.mode !== 'web' || current.webSources || current.models?.length !== 1 || (current.judgeModels?.length ?? 0) > 1) {
    throw new Error('请先完成一次仅使用一个模型的 Web 评测');
  }
  const folders = await readdir(outputRoot, { withFileTypes: true });
  const runs = await Promise.all(folders.filter(item => item.isDirectory()).map(async item => {
    const directory = join(outputRoot, item.name);
    return { directory, manifest: await readSummary(directory) };
  }));
  let judge = current.judgeModels?.[0];
  const picked = new Map([[current.variants[0].id, { directory: currentDirectory, manifest: current }]]);
  for (const run of runs.filter(({ manifest }) => manifest?.mode === 'web' && !manifest.webSources
    && manifest.variants.length === 1 && same(current, manifest, comparisonKeys))
    .sort((a, b) => b.manifest.startedAt.localeCompare(a.manifest.startedAt))) {
    const id = run.manifest.variants[0].id;
    const models = run.manifest.judgeModels ?? [];
    if (models.length > 1 || (judge && models.length && judge !== models[0])) continue;
    if (!picked.has(id)) {
      picked.set(id, run);
      judge ??= models[0];
    }
  }
  if (!picked.has('native') || picked.size < 2) throw new Error('需要先跑 A 组以及至少一组使用相同模型、数据、压缩方式、澄清规则和评分设置的插件结果');
  const chosen = ['native', 'float', 'full'].flatMap(id => picked.has(id) ? [picked.get(id)] : []);
  const variants = chosen.flatMap(source => source.manifest.variants);
  const [cases, turns] = await Promise.all(['cases.jsonl', 'turns.jsonl']
    .map(file => Promise.all(chosen.map(run => readRows(run.directory, file))).then(items => items.flat())));
  const manifest = { ...current, variants, webSources: chosen.map(run => ({
    variant: run.manifest.variants[0].id, output: run.directory,
  })) };
  const result = summary(variants, cases, turns);
  await mkdir(output, { mode: 0o700 });
  const data = { ...manifest, ...result };
  await Promise.all([
    writeFile(join(output, 'summary.json'), JSON.stringify(data, null, 2) + '\n'),
    writeFile(join(output, 'cases.jsonl'), cases.map(row => JSON.stringify(row)).join('\n') + '\n'),
    writeFile(join(output, 'report.md'), renderReport(manifest, result, cases)),
  ]);
  return data;
}
