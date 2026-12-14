import { crossItems, isCrossMode } from './plans.mjs';
import { createHash } from 'node:crypto';

const hash = id => createHash('sha256').update(id).digest('hex');
function filler(i, recorded, english) {
  const topics = english ? ['Print the agenda', 'Sort the invoices', 'Check the timetable', 'Organize the shelves']
    : ['整理会议议程', '归档票据', '核对时刻表', '整理书架'];
  const topic = topics[i % topics.length];
  return {
    text: english ? 'Note ' + i + ': ' + topic + '. Simply acknowledge.'
      : '流程备忘 ' + i + '，' + topic + '。仅回复已收到。',
    ...(recorded ? { assistant: english ? 'Noted.' : '已收到。' } : {}),
  };
}

const owners = ['林晓', '陈远', '周琪', '吴宁', '何雨', '程航', '梁可', '邵一', '谢岚', '罗天', '林杉', '程畅'];
const cities = ['青岛', '济南', '厦门', '泉州', '苏州', '无锡', '贵阳', '昆明', '洛阳', '开封', '成都', '绵阳'];
const names = ['Alex', 'Jo', 'Sam', 'Ada', 'Robin', 'Leah', 'Casey', 'Ari', 'Kai', 'Zoe', 'Mina', 'Max'];
const sites = ['York', 'Leeds', 'Bath', 'Glasgow', 'Cardiff', 'London', 'Dover', 'Bristol', 'Oxford', 'Sheffield', 'Exeter', 'Derby'];

function scheduled(test, distances, repetition, recorded, english, semantic, cross) {
  // LongDS has a labelled task at every turn. Keep the prompts, never their answer keys.
  const background = test.id.startsWith('longds-') ? test.turns.map(t => ({ text: t.text }))
    : test.turns.filter(t => !t.check);
  const key = test.id + '/' + repetition;
  const pairs = Array.from({ length: 144 }, (_, i) => ({ i, rank: hash(key + '/pair/' + i) }))
    .sort((a, b) => a.rank.localeCompare(b.rank, 'en'));
  const facts = Array.from({ length: cross ? crossItems : distances.length }, (_, i) => {
    const digest = hash(key + '/' + i);
    const pair = pairs[i].i;
    const owner = (english ? names : owners)[pair % 12];
    const city = (english ? sites : cities)[Math.floor(pair / 12)];
    const name = 'P' + digest.slice(0, 6).toUpperCase();
    const value = english ? owner + ' will deliver in ' + city : owner + '负责在' + city + '交付';
    return { name, value, code: digest.slice(6, 14).toUpperCase() };
  });
  // Decouple position in the registry from the query order.
  const list = [...facts].sort((a, b) => a.name.localeCompare(b.name, 'en'))
    .map(f => f.name + ' = ' + (semantic ? f.value : f.code)).join('\n');
  const turns = [{
    text: (semantic ? (english ? 'Remember these delivery assignments. Simply acknowledge.\n'
      : '请记住以下项目的交付安排，只回复已收到，不要复述。\n')
      : english ? 'Remember these project reference codes. Acknowledge without repeating them.\n'
        : '请记住以下项目的登记编号，只回复已收到，不要复述编号。\n') + list,
    ...(recorded ? { assistant: english ? 'Noted.' : '已收到。' } : {}),
  }];
  function question({ name, code, value }, index, distance) {
    const compact = cross || index === 0;
    const source = cross ? 'cross/' + name : distance;
    return semantic ? {
      text: english ? 'Who is responsible for delivering project ' + name + ' and in which city?'
        : '项目 ' + name + ' 由谁负责交付？交付地点是哪个城市？',
      check: { sourceId: test.id + '/semantic/' + source, category: '定距实体与槽位', expected: [value],
        criteria: '负责人及交付城市必须都正确，不能混入其他项目。', needsMemory: true, evidenceTurns: [1], compact },
    } : {
      text: english ? 'What is the reference code of project ' + name + '? Reply with the code only.'
        : '项目 ' + name + ' 的登记编号是什么？只回答编号。',
      check: { sourceId: test.id + '/controlled/' + source, category: '定距编号召回', scoring: 'code',
        expected: [code], needsMemory: true, evidenceTurns: [1], compact },
    };
  }
  let used = 0;
  let added = 0;
  const sessions = [];
  for (const [i, d] of distances.entries()) {
    while (turns.length < d) turns.push(background[used++] ?? filler(++added, recorded, english));
    if (cross) {
      // Extend only the shared history. A probe or answer must never enter any later prefix.
      for (const [j, fact] of facts.entries()) {
        sessions.push({ ...test, id: test.id + '-cross-' + (j + 1) + '-d' + d, legacy: false,
          turns: [...turns, question(fact, j, d)], padding: added, background: d - 1 - added });
      }
    } else turns.push(question(facts[i], i, d));
  }
  return cross ? sessions : [{ ...test, legacy: false, turns, padding: added, background: Math.min(used, background.length) }];
}

export function planCases(cases, plan, repetition = 1) {
  if (!plan) return cases;
  const planned = cases.flatMap(test => {
    const recorded = test.turns.some(t => t.assistant);
    const english = /^(?:beam|halu|persona|mrcr|longds)-/u.test(test.id);
    if (plan.mode !== 'delayed') return scheduled(test, plan.distances, repetition, recorded, english,
      plan.mode.endsWith('semantic'), isCrossMode(plan.mode));
    // A fresh session per delay keeps the answer at d=0 out of every longer condition.
    const stop = test.turns.findIndex(t => t.check?.needsMemory);
    if (stop < 0) return [];
    const prior = test.turns.slice(0, stop).map(({ check, ...turn }) => turn);
    const question = test.turns[stop];
    const extra = Array.from({ length: plan.distances.at(-1) }, (_, i) => filler(i + 1, recorded, english));
    return plan.distances.map(delay => ({
      ...test, id: test.id + '-delay-' + delay, legacy: false, delay,
      turns: [...prior, ...extra.slice(0, delay), question],
    }));
  });
  if (!planned.length) throw new Error('所选会话没有可延时复测的记忆题，请选择原题或定距多点。');
  return planned;
}
