import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { summary } from './metrics.mjs';
import { verifiedCopy, verifyReplayRows } from './paper.mjs';
import { renderReport } from './report.mjs';

const same = (left, right, fields) => fields.every(key => JSON.stringify(left[key]) === JSON.stringify(right[key]));
const comparisonKeys = ['datasetSha256', 'cases', 'repeat', 'compaction', 'compactionThreshold', 'extraTurns', 'models', 'questionPolicy',
  'scoringVersion', 'historicalAssistant', 'transportEncoding', 'protocol', 'experiment', 'probePlan', 'judgeModel',
  'baseCases', 'skippedForDelay', 'paperId'];
const groups = ['native', 'float', 'full'];
const eligible = run => run?.mode === 'web' && !run.webSources && run.models?.length === 1
  && run.variants?.length === 1 && groups.includes(run.variants[0].id) && run.datasetSha256
  && run.groups?.length === 1 && run.groups[0].valid > 0 && run.groups[0].valid === run.groups[0].runs
  && (run.judgeModels?.length ?? 0) <= 1;
const readSummary = directory => readFile(join(directory, 'summary.json'), 'utf8').then(JSON.parse).catch(() => null);
const readRows = async (directory, name) => (await readFile(join(directory, name), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);

export async function compareWebRuns(outputRoot, currentDirectory, output) {
  const current = await readSummary(currentDirectory);
  if (!eligible(current)) {
    throw new Error('请选择所有评分轮均有回答、且只使用一个模型的单组 Web 评测。');
  }
  const folders = await readdir(outputRoot, { withFileTypes: true });
  const runs = await Promise.all(folders.filter(item => item.isDirectory()).map(async item => {
    const directory = join(outputRoot, item.name);
    return { directory, manifest: await readSummary(directory) };
  }));
  let judge = current.judgeModels?.[0];
  const picked = new Map([[current.variants[0].id, { directory: currentDirectory, manifest: current }]]);
  for (const run of runs.filter(({ manifest }) => eligible(manifest) && same(current, manifest, comparisonKeys))
    .sort((a, b) => String(b.manifest.startedAt).localeCompare(String(a.manifest.startedAt)))) {
    const id = run.manifest.variants[0].id;
    const models = run.manifest.judgeModels ?? [];
    if (models.length > 1 || (judge && models.length && judge !== models[0])) continue;
    if (!picked.has(id)) {
      picked.set(id, run);
      judge ??= models[0];
    }
  }
  if (picked.size < 2) throw new Error('没有兼容的另一组。请核对压缩策略和阈值、批次、模型、裁判、数据、回放、距离、会话数和重复次数，并确认各组均已完成。');
  const chosen = groups.flatMap(id => picked.has(id) ? [picked.get(id)] : []);
  const variants = chosen.flatMap(source => source.manifest.variants);
  const papers = current.probePlan?.mode === 'paper'
    ? await Promise.all(chosen.map(s => verifiedCopy(s.directory, current.paperId))) : [];
  const [cases, turns] = await Promise.all(['cases.jsonl', 'turns.jsonl']
    .map(file => Promise.all(chosen.map(async (run, i) => {
      const rows = await readRows(run.directory, file);
      if (file === 'cases.jsonl' && papers.length) verifyReplayRows(papers[i], rows, variants[i].id, current.repeat);
      return rows;
    })).then(items => items.flat())));
  const manifest = { ...current, variants, startedAt: new Date().toISOString(), judgeModels: judge ? [judge] : [],
    webSessions: chosen.flatMap(run => run.manifest.webSessions ?? []), webSources: chosen.map(run => ({
    variant: run.manifest.variants[0].id, output: run.directory, startedAt: run.manifest.startedAt,
  })) };
  const result = summary(variants, cases, turns, manifest.probePlan);
  if (!result.pairs.some(pair => pair.pairs)) throw new Error('没有可比较的有效题对，请检查逐题判定和待复核题。');
  delete manifest.rescoredFrom;
  delete manifest.matchedIndex;
  const calls = await Promise.all(chosen.map(async run =>
    (await readFile(join(run.directory, 'calls.jsonl'), 'utf8')).trimEnd()));
  await mkdir(output, { mode: 0o700 });
  if (papers.length) await writeFile(join(output, 'paper.json'), papers[0], { mode: 0o600 });
  const data = { ...manifest, ...result, mergedDetails: true };
  await Promise.all([
    writeFile(join(output, 'cases.jsonl'), cases.map(row => JSON.stringify(row)).join('\n') + '\n'),
    writeFile(join(output, 'turns.jsonl'), turns.map(row => JSON.stringify(row)).join('\n') + '\n'),
    writeFile(join(output, 'calls.jsonl'), calls.join('\n') + '\n'),
    writeFile(join(output, 'report.md'), renderReport(manifest, result, cases)),
  ]);
  await writeFile(join(output, 'summary.json'), JSON.stringify(data, null, 2) + '\n');
  return data;
}
