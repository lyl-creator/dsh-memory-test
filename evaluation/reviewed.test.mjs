import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateQuestions } from './questions.mjs';
import { makePlan } from './plans.mjs';
import { preparePaper } from './paper.mjs';
import { gradeLocally } from './scoring.mjs';
import { reviewedPaper } from './reviewed.mjs';
import { adaptTiml, mrcrPaper } from './reviewed-adapters.mjs';

test('reviewed histories are exact, capped, and have no blank or answer in the question', async () => {
  const h = [{text:'甲项目的预算是500元。'}, {text:'甲项目的预算改成800元。'}];
  const [q] = generateQuestions(h,500);
  assert.equal(generateQuestions(h,500).length,1);
  assert.equal(q.reviewed,true);
  assert.deepEqual(q.expected,['800元']);
  assert.deepEqual(q.stale,['500元']);
  assert.deepEqual(q.evidence,[1,2]);
  assert.equal(reviewedPaper([...h.slice(0,1),{text:'甲项目的预算改成700元。'}], 1), undefined);
  const read = async name => JSON.parse(await readFile(new URL('./reviewed/'+name+'.json',import.meta.url),'utf8'));
  const banks = await read('questions');
  const entries = Object.values(await read('index'));
  assert.deepEqual(new Set(entries.map(r=>r.bank)), new Set(Object.keys(banks)));
  for (const { bank, take } of entries) assert.ok(take > 0 && take <= banks[bank].length);
  for (const [name,bank] of Object.entries(banks)) {
    assert.equal(new Set(bank.map(r=>r[1])).size,bank.length,name);
    for (const [e,prompt,answer,stale,end] of bank) {
      assert.ok(e.length && e.every(t=>Number.isInteger(t) && t>0 && (!end || t<=end)), name);
      assert.doesNotMatch(prompt,/___|->->/u);
      assert.ok(answer && !prompt.toLowerCase().includes(answer.toLowerCase()) && answer !== stale,name);
    }
  }
});

test('MRCR selects distinct repeated replies across identical histories and checks exact openings', async t => {
  const paperRoot = await mkdtemp(join(tmpdir(),'dsh-ordinal-'));
  t.after(()=>rm(paperRoot,{recursive:true,force:true}));
  const turns = Array.from({length:8}, (_,i)=>({text:'Write a poem about clouds.',
    assistant:'**Cloud '+i+'** a b c d e f g h i j concluding words'}));
  const cases = ['mrcr-1','mrcr-2'].map(id=>({id,turns}));
  const run = await preparePaper(cases, {paperRoot,probePlan:makePlan('paper',10)},'ordinal');
  const qs = run.sections.flatMap(s=>s.questions);
  assert.equal(qs.length,7);
  assert.equal(new Set(qs.map(q=>q.text)).size,7);
  for (const q of qs) {
    const n = q.evidence[0].historyTurn;
    assert.ok(q.text.includes('#'+n+' '));
    const grade = answer=>gradeLocally({...q,status:'ok',answer});
    const opening = turns[n-1].assistant.split(' ').slice(0,12).join(' ');
    assert.ok(grade(opening.replace(' a ','\na ')).correct);
    assert.ok(!grade(opening.toLowerCase()).correct);
    assert.ok(!grade(opening+' concluding').correct);
    assert.ok(!grade(opening.replace(String(n-1),'0')).correct);
  }
  assert.throws(()=>mrcrPaper([turns[0],turns[0]],1),/唯一/u);
});

test('question changes invalidate a cached preview even under an unchanged data key', async t => {
  const paperRoot = await mkdtemp(join(tmpdir(),'dsh-content-'));
  t.after(()=>rm(paperRoot,{recursive:true,force:true}));
  const build = (value,paperId) => preparePaper([{ id:'same',turns:[{ text:'本周客服部的项目预算是'+value+'元。' }] }],
    {paperRoot,paperId,probePlan:makePlan('paper',1)},'same-key');
  const first = await build(530);
  const next = await build(680);
  assert.notEqual(first.info.id,next.info.id);
  assert.deepEqual(next.sections[0].questions[0].expected,['680元']);
  await assert.rejects(build(680, first.info.id),/过期/u);
});

test('Timl adaptation removes the earlier cue without changing original labels', () => {
  const label = {text:'如果 B 还按“潮杉可能快退租、整套先别重做”的旧思路继续挂着不做，系统应该怎么提醒？',
    annotatedId:'source', expected:['恢复首轮'], after:51, evidence:[44,51]};
  const q = adaptTiml(label);
  assert.doesNotMatch(q.text,/快退租/u);
  assert.equal(q.adaptedFrom,'source');
  assert.deepEqual(q.evidence,label.evidence);
  assert.equal(q.after,51);
  assert.match(label.text,/快退租/u);
});

test('fallback drops partial quantities, administrative metadata and access codes', () => {
  const h = ['我的运动时长为一小时五十八分钟。','我的体重上次是九斤二。','我记得他是俩年轻人里的一个。',
    '我家的门锁密码设为2398。','I prefer it that way. ->-> 4,23','我写的故事背景是七十年代。'];
  assert.deepEqual(generateQuestions(h.map(text=>({text})),10),[]);
  const q = generateQuestions([{text:'My original project budget was $30,240.'}],1);
  assert.deepEqual(q[0].expected,['$30,240']);
});
