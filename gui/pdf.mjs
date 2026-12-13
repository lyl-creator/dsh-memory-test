import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { coverage, datasetLabel, label, modeLabel, peakInput, replayLabel } from './report.mjs';

const number = n => Number.isFinite(n) ? n.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) : '—';
const pct = n => Number.isFinite(n) ? number(n * 100) + '%' : '—';
const html = value => String(value ?? '—').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function excerpt(value, size = 160) {
  const text = Array.isArray(value) ? value.join(' / ') : String(value ?? '—');
  return text.length > size ? text.slice(0, size) + '…' : text;
}
function table(headers, rows) {
  return '<table><thead><tr>' + headers.map(h => '<th>' + h + '</th>').join('') + '</tr></thead><tbody>'
    + rows.map(row => '<tr>' + row.map(c => '<td>' + html(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
}

export function reportHtml(s, { items, total }) {
  const name = id => label(s, id);
  const groups = s.groups;
  const count = key => groups.reduce((n, g) => n + (g[key] ?? 0), 0);
  const date = new Date(s.startedAt);
  const meta = [modeLabel(s), replayLabel(s), s.models?.join('、'), s.experiment,
    s.paper && '试卷 ' + s.paper.id.slice(0, 12),
    s.judgeModels?.length && '裁判 ' + s.judgeModels.join('、')].filter(Boolean).map(html).join('　/　');
  const cards = groups.map(g => '<article><b>' + html(name(g.id)) + '</b><strong>' + pct(g.memoryAccuracy)
    + '</strong>记忆题答对率 · ' + number(g.memoryQuestions) + ' 题</article>').join('');
  const quality = table(['组别','已判 / 总数','全部答对率','压缩后题数','证据全压缩题数','全压缩答对率'],
    groups.map(g => [name(g.id), (g.valid - (g.reviewQuestions ?? 0)) + ' / ' + g.runs, pct(g.accuracy),
      number(g.compressedQuestions), number(g.coveredQuestions), pct(g.coveredAccuracy)]));
  const usage = table(['组别','首字 p50 (ms)','整轮 p95 (ms)','平均 Token','单次输入峰值','过期值误用率'],
    groups.map(g => [name(g.id), number(g.ttft?.p50), number(g.turn?.p95), number(g.averageTokens),
      number(peakInput(g)), pct(g.staleRate)]));
  const categories = [...new Set(groups.flatMap(g => (g.categories ?? []).map(c => c.category)))];
  const breakdown = table(['题型', ...groups.map(g => html(name(g.id)))], categories.map(type =>
    [type, ...groups.map(g => {
      const row = g.categories?.find(c => c.category === type);
      return row ? pct(row.accuracy) + '  ·  ' + row.n + ' 题' : '—';
    })]));
  const distanceRows = (s.decay ?? []).map(row => [row.distance + ' 轮', ...groups.map(g => {
    const score = row.scores.find(item => item.id === g.id);
    return score ? pct(score.accuracy) + ' · ' + row.n + ' 题' : '—';
  })]);
  const pairs = (s.pairs ?? []).map(p => [name(p.baseline) + ' → ' + name(p.candidate), p.pairs,
    Number.isFinite(p.accuracyDelta) ? number(p.accuracyDelta * 100) + ' pp' : '—', p.coveredPairs,
    Number.isFinite(p.coveredDelta) ? number(p.coveredDelta * 100) + ' pp' : '—']);
  const details = items.map((row, i) => {
    const verdict = row.decision === 'refused' ? (row.correct ? '正确拒答' : '误拒答')
      : ({ review: '待复核', unavailable: '无效', stale: '过期值' }[row.decision] || (row.correct ? '答对' : '答错'));
    const location = [name(row.variant), row.category, row.turn && '第 ' + row.turn + ' 轮',
      row.evidence?.length && '证据轮次 ' + row.evidence.map(e => e.turn).filter(Boolean).join('、')].filter(Boolean).join(' · ');
    return '<section><b class="' + (row.correct ? 'ok' : 'other') + '">' + verdict + '</b>'
      + '<small>' + (i + 1) + '　' + html(location) + '</small><h3>' + html(excerpt(row.question)) + '</h3>'
      + '<div>参考　' + html(excerpt(row.expected)) + '</div><div>作答　' + html(excerpt(row.answer)) + '</div></section>';
  }).join('');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<title>DSH 记忆评测报告</title><style>
@page{size:A4;margin:17mm 15mm 18mm;@bottom-left{content:"DSH    /    记忆评测报告";font:10px "Microsoft YaHei";color:#65708c}
@bottom-right{content:counter(page) "  /  " counter(pages);font:11px Arial;color:#65708c}}
*{box-sizing:border-box;-webkit-print-color-adjust:exact}
body{margin:0;color:#182944;font:12px/1.65 "Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
header{border-top:5px solid #335de1;padding-top:12px;color:#3254c4;font-weight:bold}
time,section b{float:right}h1{font-size:24px;line-height:1.4;margin:10px 0 6px}
h2{font-size:16px;margin:21px 0 7px;break-after:avoid}h3{margin:1px 0;font-size:13px}
p,small,time{color:#586685;font-size:11px}p{margin:6px 0}
main{display:grid;grid-template-columns:repeat(${Math.min(3,groups.length)},1fr);gap:10px;margin:18px 0 12px}
article{background:#eff4ff;color:#2246b8;border-radius:10px;padding:13px 16px;break-inside:avoid}
article:nth-child(2){background:#e6f7f3;color:#006754}article:nth-child(3){background:#f3eeff;color:#653eb0}
strong{font-size:27px;line-height:1.4;display:block}aside{background:#f2f6fa;border-left:3px solid #6486eb;padding:10px 14px}
table{width:100%;border-collapse:collapse;font-size:11px}th,td{padding:8px 6px;text-align:right;border-bottom:1px solid #dde5f0}
th{background:#f2f5fb;color:#445774}th:first-child,td:first-child{text-align:left}tr,section{break-inside:avoid}
section{line-height:1.49;padding:5px 0;border-bottom:1px solid #dde5f0}section div{color:#415173}.ok{color:#00765d}.other{color:#aa4e15}
.questions+p{break-after:avoid}
</style><header><time>${Number.isFinite(+date) ? date.toLocaleString('zh-CN') : ''}</time>DSH　 /　记忆评测报告</header>
<h1>${html(datasetLabel(s))}</h1><p>${meta}</p>
<main>${cards}</main>
<aside>${html(coverage(s))}${s.mode === 'mock' ? '<br>模拟数据仅用于流程验证，不能证明模型或插件效果。' : s.mode === 'web' ? '<br>Web 组别由操作人标记，需核对实际模型与插件状态。' : ''}</aside>
<h2>作答表现</h2>${quality}
<p>待复核 ${number(count('reviewQuestions'))} 题次，未获得有效回答 ${number(count('runs') - count('valid'))} 题次。— 表示无样本或未采集。</p>
<h2>响应时间与用量</h2>${usage}
<p>平均用量按${s.protocol === 'longmemeval-single-turn' ? '单问答轮' : '整段会话'}统计。输入峰值为单次对话请求的输入 Token 数。${s.harness === '未使用' ? '离线演示无模型用量。' : s.mode === 'mock' ? '模拟用量为估算值。' : ''}</p>
${pairs.length ? '<h2>同题配对变化</h2>' + table(['基线 → 对照','题对','答对率变化','证据均全压缩','全压缩变化'],pairs) : ''}
${categories.length ? '<h2>分题型答对率</h2>' + breakdown : ''}
${distanceRows.length ? '<h2>记忆准确率与证据距离</h2>' + table(['距最近证据', ...groups.map(g => html(name(g.id)))], distanceRows) : ''}
${items.length ? '<h2 class="questions">逐题核对</h2><p>收录 ' + items.length + ' / ' + total + ' 题次，长文本节选。完整回答见逐题明细。</p>' + details : ''}
</html>`;
}

export async function exportPdf(summary, rows) {
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const browser = roots.flatMap(root => [
    join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ]).find(file => existsSync(file));
  if (!browser) throw new Error('导出 PDF 需要本机安装 Microsoft Edge 或 Google Chrome。');
  const directory = await mkdtemp(join(tmpdir(), 'dsh-report-'));
  try {
    const file = join(directory, 'report.html');
    const output = join(directory, 'report.pdf');
    await writeFile(file, reportHtml(summary, rows), 'utf8');
    await promisify(execFile)(browser, ['--headless=new', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--disable-background-networking', '--disable-gpu', '--no-pdf-header-footer',
      '--user-data-dir=' + join(directory, 'profile'), '--print-to-pdf=' + output, pathToFileURL(file).href],
    { timeout: 60000, windowsHide: true });
    const data = await readFile(output);
    if (data.subarray(0, 5).toString() !== '%PDF-') throw new Error();
    return data;
  } catch {
    throw new Error('生成 PDF 失败，请检查本机浏览器及临时目录空间。');
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}
