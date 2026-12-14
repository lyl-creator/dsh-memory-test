import { paperSize } from './plans.mjs';

const el = id => document.getElementById(id);
const count = el('paper-count');
const prepare = el('paper-prepare');
const status = el('paper-status');
const dialog = el('paper-dialog');
const pick = el('paper-section');
const pageSize = 5;
let page = 0;
let saved;
let key;
let busy = false;

function renderQuestions() {
  const section = saved.sections[pick.selectedIndex];
  const list = el('paper-questions');
  const start = page * pageSize;
  list.replaceChildren();
  const single = el('dataset').value === 'longmemeval';
  section.questions.slice(start, start + pageSize).forEach((q, i) => {
    const card = document.createElement('article');
    const title = document.createElement('strong');
    title.textContent = '第 ' + (start + i + 1) + ' 题 · ' + q.origin + ' · ' + q.category + (single
      ? ' · 预置前 ' + q.after + ' 条用户消息' : ' · 第 ' + q.turn + ' 轮提问');
    const text = document.createElement('p');
    text.textContent = q.text;
    const answer = document.createElement('p');
    answer.textContent = '参考答案　' + q.expected.join(' / ');
    const source = document.createElement('p');
    source.className = 'hint';
    source.textContent = '证据　' + q.evidence.map(e => single ? e.originalId + ' · 消息 ' + e.seq
      : '原文第 ' + e.originalTurn + ' 轮 → 回放第 ' + e.replayTurn + ' 轮').join('、');
    if (!single) {
      const distance = q.turn - Math.max(...q.evidence.map(e => e.replayTurn));
      source.textContent += ' · 距最近标注证据 ' + distance + ' 轮';
    }
    card.append(title, text, answer, source);
    list.append(card);
  });
  el('paper-page').textContent = (page + 1) + ' / ' + Math.ceil(section.questions.length / pageSize);
  el('paper-prev').disabled = page === 0;
  el('paper-next').disabled = start + pageSize >= section.questions.length;
  dialog.scrollTop = 0;
}
function open() {
  const totals = '每组每次 ' + saved.total + ' 题 · 试卷 ' + saved.id.slice(0,12) + ' · '
    + Object.entries(saved.origins).map(([name,n]) => name + ' ' + n + ' 题').join(' · ');
  el('paper-overview').textContent = totals;
  const unique = new Set(saved.sections.flatMap(s => s.questions.map(q => q.text))).size;
  el('paper-mix').textContent = (saved.total < saved.requested ? '目标 ' + saved.requested + ' 题，按可用题目上限出卷。' : '')
    + (unique < saved.total ? '共 ' + unique + ' 种题干，重叠历史会复用考题。' : '')
    + Object.entries(saved.counts).map(([type,n]) => type + ' ' + n + ' 题').join(' · ');
  el('paper-file').textContent = 'SHA-256  ' + saved.id + '\n' + saved.path;
  pick.replaceChildren(...saved.sections.map((s,i) => new Option((i+1) + ' · ' + s.id + ' · '
    + s.history + ' 条历史 · ' + s.questions.length + ' 题', i)));
  page = 0;
  renderQuestions();
  dialog.showModal();
}
pick.onchange = () => { page = 0; renderQuestions(); };
el('paper-prev').onclick = () => { page--; renderQuestions(); };
el('paper-next').onclick = () => { page++; renderQuestions(); };
el('paper-auto').onclick = () => {
  count.value = '';
  count.dispatchEvent(new Event('input', { bubbles: true }));
};

function settings() {
  return {
    dataset: el('dataset').value, mode: 'web',
    limit: Number(el('limit').value), pointCount: count.value ? Number(count.value) : null,
    dataPath: el('dataPath').disabled ? undefined : el('dataPath').value,
    historyMode: el('historyMode').disabled ? undefined : el('historyMode').value,
  };
}

export function paperParams() {
  return { pointCount: settings().pointCount, paperId: saved?.id };
}

export function updatePaper(active, lengths, request) {
  el('paper-settings').hidden = count.disabled = !active;
  if (!active) {
    el('paper-estimate').textContent = '';
    return;
  }
  const config = settings();
  const current = JSON.stringify(config);
  if (key !== current) {
    key = current;
    saved = undefined;
    status.classList.remove('cost-warning');
  }
  const repeats = Number(el('repeat').value);
  const single = config.dataset === 'longmemeval';
  const targets = lengths?.map(len => config.pointCount ?? paperSize(len));
  const total = targets?.reduce((n,x) => n+x,0) ?? (config.pointCount && config.limit * config.pointCount);
  const history = saved ? saved.sections.reduce((n,s) => n+s.history,0) : lengths?.reduce((n,x) => n+x,0);
  const turns = saved?.turns ?? (history ? history + total : null);
  count.placeholder = targets?.length ? '自动 · 每段 ' + [...new Set(targets)].join(' / ') + ' 题' : '按实际历史长度自动分配';
  const stats = [
    history && (history * repeats).toLocaleString() + ' 轮历史',
    saved ? saved.total * repeats + ' 题' : total && '目标 ' + total * repeats + ' 题',
    turns && !single && (saved ? '共 ' : '预计 ') + (turns * repeats).toLocaleString() + ' 轮',
  ].filter(Boolean);
  el('paper-estimate').textContent = (stats.length ? '每组 ' + stats.join(' · ') + '。' : '根据历史长度自动选题。')
    + (single ? '每题独立预置历史，单轮提问。' : config.historyMode === 'live' ? '实时对话逐轮调用模型。'
      : config.historyMode === 'recorded' ? '原文回放，仅考题现场作答。' : '')
    + (saved ? (saved.total < saved.requested ? '已按可用题量出卷。' : '') : '实际题数见预览。');
  prepare.disabled = busy;
  prepare.textContent = busy ? '正在制卷…' : saved ? '查看已保存的试卷' : '生成并预览试卷';
  status.textContent = saved ? '已锁定 ' + saved.id.slice(0,12) + ' · A/B/C 共用'
    : '开始时自动保存，A/B/C 同配置共用一份试卷。';
  prepare.onclick = async () => {
    if (saved) return open();
    if (!count.reportValidity() || !el('limit').reportValidity()) return;
    busy = true;
    prepare.disabled = true;
    prepare.textContent = '正在制卷…';
    try {
      const paper = await request('/api/paper', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config) });
      if (current !== key || count.disabled) return;
      saved = paper;
      status.classList.remove('cost-warning');
      busy = false;
      updatePaper(true, lengths, request);
      open();
    } catch (error) {
      if (key === current) {
        status.classList.add('cost-warning');
        status.textContent = error.message;
      }
    } finally {
      busy = false;
      prepare.disabled = false;
      prepare.textContent = saved ? '查看已保存的试卷' : '生成并预览试卷';
    }
  };
}
