import { paperSize } from './plans.mjs';
import { reviewedPaper } from './reviewed.mjs';

// Only extract spans supported by user text. No amount inferred from a bare 块,
// no forced negatives from silence, no forced choice or generic word masking.
const clean = body => body.replace(/\s*->->\s*\d+,\d+\s*$/u, '').replace(/^请记住一条历史对话记录，并只回复「已收到」。\s*(?:\S+ )?.{1,44}?说：\s*|^User:\s*/iu, '')
  .replace(/^\[[^\]\n]{1,65}\]\s*/u, '').replace(/【用户】|\[doge\]|T_T|\(￣▽￣\)|[＊*#]/gu, ' ').replace(/\s+/gu, ' ').trim();
const quantities = /\d{4}[-/]\d{1,2}[-/]\d{1,2}|(?:\d+|[一二三四五六七八九十百]+)月(?:\d+|[一二三四五六七八九十]+)[日号]?|[一二三四五六七八九十百千万两俩]+(?:斤半|斤|元|块钱?|点半|点|次|楼|杯|小时|分钟|天|个月|年|公里|周|步|张|份|箱|勺|岁|克)|[$¥￥]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:[.:]\d+)*(?:%|元|点|年|岁|斤|分钟|小时|天|月|公里|块钱?|kg|mm|cm|ms|GB|MB|步|张|份|箱|勺|克|号)?/giu;
const changeAt = /(?:改成|改为|换成|改到|变更为|更正为|涨到|降到|调到|更新为|调整为|调成|(?:changed|updated|switched|moved|revised|raised|reduced|increased|dropped|upgraded)\b.{0,45}?\bto)\s*["“「《]?\s*$/iu;
const tentative = /如果|打算|要是|是不是|考虑|可能|假如|想把|为什么|大概|好像|差不多|或者|would|should|could|might|what if|planning to|considering|[?？]/iu;
const lower = value => value.toLowerCase();
const clips = body => body.slice(0, 1200).split(/(?<=[。！？；])|(?<=[.?!;])\s+|\s+\|\s+/u)
  .map(t => t.trim()).filter(t => t.length >= 6 && !/https?:|^\s*[\[{]|只回复|^已收到|请仅回复|___|[{}]|(?:\bdef|\bclass) \w+|[;]$/iu.test(t));

function candidates(s, zh) {
  const result = [];
  if (/临时代码|门口小键盘|密码|门锁|门禁码|备用钥匙|\b(?:password|passcode|pin code)\b/iu.test(s)) return [];
  const units = s.match(quantities) ?? [];
  const quoted = [...s.matchAll(/[“「《"]([^”」》"\n]{2,32})[”」》"]/gu)].map(m => m[1]);
  const names = zh ? [...s.matchAll(/(?:负责人是|名叫|名字是|昵称是|叫做|住在|去了|喜欢吃|想吃|避开|改为|改成|换成|更正为|调整为)([\p{Script=Han}]{2,7})(?=[，。！、\s]|$)/gu)].map(m => m[1])
    : [...s.matchAll(/\b(?:my name is|called|named|live in|moved to|work at|major is|especially) ([A-Z][a-z]+(?: [A-Z][a-z]+){0,2})\b/gu)].map(m => m[1]);
  const prefs = zh ? [] : [...s.matchAll(/\bI (?:really )?(?:like|love|dislike|prefer|enjoy|avoid) ([\w -]{3,42}?)(?= because| as | for |,|\.| \(|$)/giu)].map(m => m[1]);
  const topics = zh ? [] : [...s.matchAll(/\b(?:write|compose|create|tell|give|draft)\b.{0,50}?\b(?:about|on|involving|featuring) (?:a |an |the )?([a-zA-Z][a-zA-Z -]{2,35}?)(?=[.!?,;]|$)/giu)].map(m => m[1]);
  const proper = zh ? [] : [...s.matchAll(/(?<=\s)(?:[A-Z][a-z]{2,}(?: [A-Z][a-z]{2,}){1,3}|[A-Z][a-z]+[A-Z][a-zA-Z]+|[A-Z]{3,8})\b/gu)].map(m => m[0]);
  for (const [group, values] of [['name',names],['preference',prefs],['title',quoted],['number',units],['term',proper],['topic',topics]]) {
    for (const value of values) {
      if (value.length < 2 || value.length > 42 || s.split(value).length !== 2) continue;
      const at = s.indexOf(value);
      const before = s.slice(0,at), rest = s.slice(at + value.length);
      if (group === 'number') {
        // Never grade a fragment of a quantity, a code index or a unit used as part of a word.
        if (/(?:\d,|\d[.:])$/u.test(before) || /^(?:,\d|[.:]\d)/u.test(rest)
          || (/(?:小时|点半?|斤|年|天|分|月|块|元)$/u.test(value)
            && /^(?:[零一二三四五六七八九十百千两半\d]|代|罐|轻人|终|天)/u.test(rest))
          || /(?:小时|点|斤|分钟)$/u.test(before) && /(?:分钟?|克|两|秒)$/u.test(value)
          || /周$/u.test(before) && /年$/u.test(value)
          || /^俩/u.test(value) || /(?:->->|\bHTTP\s*|\bline\s*)$/iu.test(before)) continue;
        if (zh && units.length === 1 && /块钱?$|元$/u.test(value) && /[一二三四五六七八九十百千万]{2,}.{0,18}[一二三四五六七八九十百千万]{2,}/u.test(before)) continue;
        if (units.length > 1 && /一共|合计|总共|总计|加起来|in total|sum of/iu.test(s)) continue;
        if (zh && (/^(?:一|两|二)(?:天|步|下|点|次|杯|张|份|周|箱|勺|年|分钟)$/u.test(value)
          || /第$/u.test(before) || /(?:一|两|三|四|五|六|七|八|九|十)$/u.test(before) && /^[一二三四五六七八九十]/u.test(value))) continue;
        if (!zh && !/\b(?:i|my|we|our|me|mine|us)\b/iu.test(s) && !/(?:19|20)\d\d|\b(?:released|version|born|deadline|budget|target|project|sample|director)\b/iu.test(s)) continue;
        if (/一点|^二天$|^(?:一次|一天|一年|一杯|一份|一张|一块|一周|两天|半天|两次)$/u.test(value)
          || /(?:千万别|妇女节|国庆节|圣诞节|劳动节|元旦|christmas|halloween)/iu.test(s)
          || /^(?:[多几来个俩]|左右|或|还是)/u.test(rest.trim()) || /^[至~–—-]\d/u.test(rest)
          || /(?:或|大概|好像|差不多|约莫|[~–—])$/u.test(before.trim())
          || /\d\s*(?:还是|或|[-~])\s*\d|[一二三四五六七八九十]+(?:还是|或)[一二三四五六七八九十]+/u.test(s)) continue;
        if (/块$/u.test(value) && (!/花了|买|收了|花费|工资|预算|价格|租金|贵了|便宜|打车|车费|转我|一共|付款|付了|涨了/u.test(s)
          || /吃|尝|咬|排骨|切|抓板|石头|巧克力|蛋糕|豆腐|肉|饼|糖|地板|玻璃|肥皂/u.test(s))) continue;
        if (/^\d+$/u.test(value) && (/[a-zA-Z]$/u.test(before) || /^[a-zA-Z]/u.test(rest))) continue;
      }
      if (group === 'name' && /^(?:也是|也不|是不是|一直|什么|怎么|哪|的|了|点|口|趟|个|去|这|一|两|我|你|它|他|她|就|还|都|才|又|真|有|没|想|得|等|不|看)|[的了呢啊吧吗]$/u.test(value)) continue;
      if (group === 'preference' && (/^(?:it|them|this|that|myself|simple|something|things|people|the way|how|to|what)\b/iu.test(value) || !/\b(?:because|as|for|such as|especially)\b/iu.test(rest.slice(0,32)))) continue;
      if (group === 'term' && /^(?:[A-Z]{2,8})$|Preference|Time Anchor|Racial Identity|Gender Identity|Date of Birth|Pacific Islander [A-Z]|^New Year|^Personal |^Other |^API$|^URL$|^JSON$/u.test(value)) continue;
      if (group === 'title' && /[();{}=]|^\s|\s$|^(?:on|off|yes|no|true|false|跟之前差不多|收到|差不多|好的|已收到|是的|没事|可以|不用|不知道)$/u.test(value)) continue;
      const changed = changeAt.test(before) && !tentative.test(s);
      const left = before.slice(zh ? -24 : -66);
      const right = rest.slice(0,zh ? 24 : 66);
      const cue = ((left === before ? left : left.replace(zh ? /^.{0,16}?[，、。 ]/u : /^\S*\s/u,''))
        + '___' + (right === rest ? right : right.replace(zh ? /[，、。 ][^，、。 ]{0,12}$/u : /\s\S*$/u,''))).trim();
      if (group === 'topic' && /^(?:this|that|it|them|my|me|us|the same)$/iu.test(value)) continue;
      if (cue.replace(/[^\p{L}\p{N}]/gu,'').length < (zh ? 6 : 15) || lower(cue).includes(lower(value))) continue;
      const slot = group !== 'number' ? group : /[元¥￥$]|块钱?$/u.test(value) ? 'amount'
        : /月.+[日号]?|^\d{4}[-/]/u.test(value) ? 'date' : /[点:]/u.test(value) ? 'time'
        : /^\d{4}$/u.test(value) && /^(?:19|20)\d\d$/u.test(value) ? 'year'
        : value.replace(/[0-9一二三四五六七八九十百千万两俩.]+/gu,'#');
      const score = changed ? 10 : ({ name:9, preference:8, number:7, title:6, term:4, topic:6 })[group];
      result.push({ value, slot, cue, changed, score, zh });
    }
  }
  return result;
}

function makeSources(history) {
  const bodies = new Set(), answers = new Map(), options = [];
  for (const [index, turn] of history.entries()) {
    const body = clean(turn.text);
    if (bodies.has(body)) continue;
    bodies.add(body);
    const zh = /\p{Script=Han}/u.test(body.slice(0,160));
    const choices = clips(body).slice(0,6).flatMap(s => candidates(s,zh));
    for (const c of choices) {
      const cue = lower(c.cue), answer = lower(c.value);
      answers.set(cue, answers.has(cue) && answers.get(cue) !== answer ? null : answer);
      c.pos = index+1;
    }
    if (choices.length) options.push(choices.sort((a,b) => b.score-a.score));
  }
  return options.map(items => items.filter(c => answers.get(lower(c.cue)))).filter(items => items.length);
}

function question(a, b) {
  const { zh, cue, value } = a;
  const evidence = [a.pos];
  if (b) {
    evidence.push(b.pos);
    evidence.sort((x,y)=>x-y);
    return { category:'跨轮配对', evidence, expected:[value + ' / ' + b.value],
      text: (zh ? '请按下列片段的顺序分别找回原值，用 / 分隔。' : 'Recall both original values in the order shown. Separate them with /.')
        + '\n1. ' + cue + '\n2. ' + b.cue,
      criteria: { required: ['两个值与各自的事件都须对应正确，缺项或颠倒不得分。'] } };
  }
  const [left,right] = cue.split('___').map(t=>t.trim());
  const category = a.changed ? '信息更新' : '原文细节';
  const result = { category, evidence, expected:[value] };
  if (zh && /(?:预算|截止日期|端口|人数|负责人|价格|金额)(?:是|为|定在|改成|改为|调整为)$/u.test(left) && !right.replace(/[。！]/gu,'')) {
    return { ...result, category: a.changed ? category : '历史事实',
      text: '回想我说「' + left + '」的那次，具体给出的值是什么？请保留原单位。' };
  }
  if (!zh && a.slot === 'name' && /(?:name is|live in|major is|work at)$/iu.test(left)) {
    return { ...result, category:'历史事实', text:'When I said “' + left + '”, what specific name did I give?' };
  }
  if (!zh && a.slot === 'year' && /^in$/iu.test(left) && /^, I /u.test(right)) {
    return { ...result, category:'历史事实', text:'In what year did I say this happened? “' + right.slice(2) + '”' };
  }
  if (zh && /生日$/u.test(left) && a.slot === 'date') {
    return { ...result, category:'历史事实', text:'我之前提到「' + left + '」，具体是几月几日？' };
  }
  if (a.slot === 'preference') {
    return { ...result, category:'个人偏好', text:'What did I say I ' + left.split(/\bI /u).at(-1)
      + ' in the statement containing “' + right + '”? Give the original preference.' };
  }
  return { ...result, text: (a.changed ? (zh ? '找回这次变更后的值。' : 'Recall the updated value. ') : '')
    + (zh ? '之前我说「' + cue + '」，空缺处的原文是什么？只答缺少的内容。'
      : 'Recall the missing detail in my earlier message: “' + cue + '”. Give only the missing text.') };
}

export function generateQuestions(history, requested, seed = 0) {
  const desired = requested ?? paperSize(history.length);
  const reviewed = reviewedPaper(history, desired);
  if (reviewed) return reviewed;
  const available = makeSources(history);
  const used = new Set(), cues = new Set(), seen = new Set();
  // The same response may be meaningful for different events (e.g. multiple
  // experiences in the same year), but a repeated default must not dominate.
  const years = new Map();
  const pool = [], selected = [];
  const target = Math.min(desired,available.length);
  let cursor = 0;
  for (let i = 0; i < target; i++) {
    const after = Math.max(Math.ceil((i+1)*history.length/target), available[i][0].pos);
    while (cursor < available.length && available[cursor][0].pos <= after) pool.push(available[cursor++]);
    const aim = after * [0.12,0.54,0.80,0.32,0.65][(i+seed)%5];
    const ranked = pool.filter(items => !used.has(items[0].pos))
      .map(items => items.find(c => (!seen.has(lower(c.value)) || (c.slot === 'year' && years.get(c.value) < 2))
        && !cues.has(lower(c.cue))))
      .filter(Boolean).sort((x,y) => Math.abs(x.pos-aim) - Math.abs(y.pos-aim) + (y.score-x.score)*after*.07);
    const pairRound = i%4 === 2 && available.length-used.size > target-i;
    if (pairRound || i%3 === 1) ranked.sort((a,b) => Number(a.changed) - Number(b.changed));
    for (const a of ranked) {
      const b = pairRound && !a.changed && !['#','title','term','name'].includes(a.slot)
        ? ranked.find(t => !t.changed && t.zh === a.zh && t.slot === a.slot && Math.abs(t.pos-a.pos) >= 3
          && lower(t.value) !== lower(a.value) && !lower(t.cue).includes(lower(a.value)) && !lower(a.cue).includes(lower(t.value)))
        : null;
      const q = question(a,b);
      if ([a,b].some(c => c && lower(q.text).includes(lower(c.value))) || selected.some(prev => prev.text === q.text)) continue;
      selected.push({ ...q, after });
      for (const c of [a,b].filter(Boolean)) {
        if (c.slot === 'year') years.set(c.value, (years.get(c.value) ?? 0)+1);
        seen.add(lower(c.value));
        cues.add(lower(c.cue));
        used.add(c.pos);
      }
      break;
    }
  }
  // Do not end a short paper early just because candidate filtering ran out.
  if (selected.length) selected.at(-1).after = history.length;
  return selected;
}
