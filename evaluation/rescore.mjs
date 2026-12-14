import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readCases, expandCases, readingForCheck, webJudge, scoreProgress } from './run.mjs';
import { loadTimlReplay, TIML_REVISION } from './timlmembench.mjs';
import { readLongMemEval } from './longmemeval.mjs';
import { gradeRows, judgingModels, scoringVersion } from './scoring.mjs';
import { summary } from './metrics.mjs';
import { renderReport } from './report.mjs';
import { connectWeb, archiveCompleted, checkCancellation } from './web.mjs';
import { judgeId } from './plans.mjs';
import { verifiedCopy } from './paper.mjs';
import { independentJudge } from './judge.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const read = (dir, name) => readFile(join(dir, name), 'utf8');
const jsonl = text => text.trim().split(/\r?\n/u).filter(Boolean).map(JSON.parse);

async function previousQuestions(manifest) {
  const timl = manifest.datasetName === 'timlmembench-zh-replay';
  const data = timl ? await loadTimlReplay(manifest.dataset) : await readFile(manifest.dataset, 'utf8');
  if (timl ? manifest.datasetRevision !== TIML_REVISION : digest(data) !== manifest.datasetSha256) return new Map();
  if (manifest.protocol === 'longmemeval-single-turn') {
    return new Map(readLongMemEval(data, { includeAbstention: manifest.includeAbstention }).map(question => [
      question.id, { question: question.question, expected: question.expected, abstentionExpected: question.category === 'abstention' },
    ]));
  }

  const cases = expandCases(readCases(data).slice(0, manifest.baseCases), manifest.extraTurns ?? []);
  return new Map(cases.flatMap(test => test.turns.flatMap(({ text, check }, index) => !check ? [] : [[
    test.legacy ? test.id : test.id + ':turn-' + (index + 1),
    { ...readingForCheck(check, check.category ?? test.category, text, test.turns), sourceId: check.sourceId },
  ]])));
}

async function main(source, output, requestedJudge) {
  const prior = JSON.parse(await read(source, 'summary.json'));
  if (prior.webSources) throw new Error('请逐组重新评分，再合并对照组。');
  const paper = prior.paperId ? await verifiedCopy(source, prior.paperId) : null;
  const [rows, turns] = await Promise.all(['cases.jsonl', 'turns.jsonl'].map(file => read(source, file).then(jsonl)));
  const needsQuestion = rows.some(row => row.status === 'ok' && !row.question);
  const originals = needsQuestion ? await previousQuestions(prior).catch(() => new Map()) : new Map();
  const prepared = rows.map(row => {
    if (row.question) return row;
    const match = originals.get(row.caseId);
    return match && (!row.sourceId || match.sourceId === row.sourceId)
      && JSON.stringify(match.expected) === JSON.stringify(row.expected) ? { ...row, ...match } : row;
  });
  const recovered = prepared.filter(row => row.status === 'ok' && row.question).length;
  if (needsQuestion && !recovered) throw new Error('无法核对旧报告对应的题目。请恢复原数据集，或重新运行这组评测。');
  if (!prepared.some(row => row.status === 'ok' && row.answer?.trim())) {
    throw new Error('这份报告没有完成的回答，需要重新运行评测。');
  }

  let host;
  try {
    const url = prior.mode === 'mock' ? undefined : process.env.DSH_WEB_START_URL;
    if (url) host = await connectWeb(url);
    await mkdir(output, { recursive: true, mode: 0o700 });
    if (paper) await writeFile(join(output, 'paper.json'), paper, { mode: 0o600 });
    const judgeModel = judgeId(requestedJudge ?? prior.judgeModel);
    const judge = host ? independentJudge(judgeModel, prior.models ?? [prior.provider + '/' + prior.model],
      selection => webJudge(host, output, 120000, selection)) : undefined;
    const graded = await gradeRows(prepared, judge, scoreProgress);
    checkCancellation();
    const manifest = { ...prior, schemaVersion: 3, scoringVersion, judgeModel, judgeModels: judgingModels(graded),
      rescoredFrom: source, startedAt: new Date().toISOString() };
    const values = summary(manifest.variants, graded, turns, manifest.probePlan);
    await Promise.all([
      writeFile(join(output, 'cases.jsonl'), graded.map(row => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600 }),
      writeFile(join(output, 'summary.json'), JSON.stringify({ ...manifest, ...values }, null, 2) + '\n'),
      writeFile(join(output, 'report.md'), renderReport(manifest, values, graded)),
      cp(join(source, 'turns.jsonl'), join(output, 'turns.jsonl')),
      cp(join(source, 'calls.jsonl'), join(output, 'calls.jsonl')),
      cp(join(source, 'hypotheses'), join(output, 'hypotheses'), { recursive: true }).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      }),
    ]);
    console.log('Report: ' + join(output, 'report.md'));
    if (values.groups.some(group => group.valid < group.runs)) process.exitCode = 1;
    else await archiveCompleted(host, output);
  } finally {
    await host?.close();
  }
}

main(...process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
