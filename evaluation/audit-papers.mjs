// Run in the project root with locally downloaded data. No provider calls.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { previewPaper, readCases } from './run.mjs';
import { gradeLocally } from './scoring.mjs';
import { loadTimlReplay } from './timlmembench.mjs';

function checkSection(section, test) {
  const { questions } = section;
  assert.equal(new Set(questions.map(q => q.text)).size, questions.length, section.id);
  assert.ok(questions.length > 0 && questions.length <= section.requested);
  for (const [i, q] of questions.entries()) {
    assert.equal(q.turn, q.after + i + 1);
    assert.ok(q.evidence.length && q.after <= section.history, q.id);
    const messages = q.evidence.map(e => {
      assert.ok(e.historyTurn <= q.after && e.replayTurn < q.turn, q.id);
      assert.equal(e.replayTurn, e.historyTurn + questions.filter(prev => prev.after < e.historyTurn).length);
      const source = test.turns[e.originalTurn-1];
      assert.ok(source && (!source.check || test.id.startsWith('longds-')), q.id);
      return source.text.replace(/\s+/gu, ' ');
    });
    if (q.reviewed) {
      assert.doesNotMatch(q.text, /___|->->/u);
      if (!q.abstention) assert.ok(!q.text.toLowerCase().includes(q.expected[0].toLowerCase()), q.id);
    }
    if (q.scoring === 'opening') {
      const pos = q.evidence[0].originalTurn;
      const { text, assistant } = test.turns[pos-1];
      const ordinal = test.turns.slice(0,pos).filter(r=>r.text===text).length;
      assert.ok(ordinal >= 2 && q.text.includes('#'+ordinal+' ') && q.text.includes(text), q.id);
      assert.equal(q.expected[0],assistant.trim().split(/\s+/u,12).join(' '),q.id);
    }
    if (q.annotatedId || q.adaptedFrom) {
      const source = test.turns.find(turn => turn.check?.sourceId === (q.annotatedId ?? q.adaptedFrom));
      if (q.annotatedId) {
        assert.equal(q.text, source.text);
        assert.deepEqual(q.expected, source.check.expected);
      }
      assert.deepEqual(q.evidence.map(e => e.originalTurn), source.check.evidenceTurns);
    }
    if (q.origin === '自动抽取') {
      for (const value of q.expected[0].split(' / ')) {
        assert.ok(!q.text.toLowerCase().includes(value.toLowerCase()), q.id + ' 题面含答案');
        assert.ok(messages.some(text => text.includes(value)), q.id + ' 原文找不到答案');
      }
    }
    const grade = answer => gradeLocally({ question:q.text, answer, category:q.category, scoring:q.scoring,
      expected:q.expected, status:'ok', paperOrigin:q.origin, abstentionExpected:q.abstention ?? false,
      testsStale:Boolean(q.stale?.length), staleValues:q.stale, staleMatch:q.staleMatch });
    assert.ok(grade(q.expected[0]).correct, q.id);
    assert.ok(!grade('(a)').correct, q.id);
    assert.equal(grade('未提供').correct, Boolean(q.abstention), q.id);
    if (q.stale?.length) assert.ok(grade(q.stale[0]).stale, q.id);
  }
  if (section.id.startsWith('chat-m01-m01-') && [6945,6930,6846].includes(section.history)) {
    assert.equal(questions.length,140);
    assert.ok(questions.every(q => q.reviewed));
    assert.equal(questions.filter(q => q.evidence.some(e => e.historyTurn > 1849)).length,90);
  }
  if (section.id === 'chat-2000-m01-1' && section.history === 1849) {
    assert.equal(questions.length, 50);
    assert.ok(questions.every(q => q.reviewed && !q.scoring && !q.text.includes('___')));
    assert.equal(questions.filter(q => q.abstention).length, 4);
    assert.ok(questions.filter(q => q.evidence.length > 1).length >= 20);
    assert.ok(questions.filter(q => !q.abstention && q.turn-q.evidence.at(-1).replayTurn >= 100).length >= 25);
  }
}

const datasets = new Map();
for (const root of ['data/datasets', ...process.argv.slice(2)]) {
  if (!existsSync(root)) continue;
  for (const name of await readdir(root)) {
    const file = join(root,name,'replay.jsonl');
    if (/^(?:chat|beam|halu|persona|mrcr|longds)-/u.test(name) && existsSync(file)) datasets.set(name,file);
  }
}
const timl = 'data/timlmembench-zh';
if (existsSync(timl)) datasets.set('timlmembench',timl);
assert.ok(datasets.size, '请先通过 GUI 下载至少一个对话档位。');
const temp = await mkdtemp(join(tmpdir(), 'dsh-paper-audit-'));
try {
  const base = ['--probe-mode','paper','--paper-root',temp];
  let total = 0, count = 0;
  for (const [name,file] of datasets) {
    const isTiml = name === 'timlmembench';
    const raw = readCases(isTiml ? await loadTimlReplay(timl) : await readFile(file,'utf8'));
    const paired = /^(?:chat|beam|halu|persona)-/u.test(name);
    const replay = mode => previewPaper([...base,'--mode','web','--cases',file,...(paired ? ['--history-mode',mode] : [])]);
    const p = isTiml ? await previewPaper([...base,'--dsh-cli','unused','--timlmembench',timl]) : await replay('recorded');
    if (paired) assert.deepEqual(p.sections, (await replay('live')).sections);
    assert.ok(!p.origins['自动抽取'], name + ' 存在未复核的自动题');
    if (name.startsWith('mrcr-')) {
      const qs = p.sections.flatMap(s => s.questions);
      assert.equal(new Set(qs.map(q => q.text)).size, qs.length);
      assert.ok(qs.every(q=>q.scoring==='opening'));
    }
    assert.equal(p.sections.length,raw.length);
    p.sections.forEach((section,i) => checkSection(section, raw[i]));
    console.log(name, p.sections.length + ' 段', p.total + '/' + p.requested + ' 题');
    total += p.total;
    count += p.sections.length;
  }
  console.log('已校验 ' + count + ' 段、' + total + ' 题。');
} finally {
  await rm(temp, {recursive:true,force:true});
}
