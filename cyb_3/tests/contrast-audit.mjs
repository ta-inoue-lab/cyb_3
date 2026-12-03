// 管理画面の文字色と背景色のコントラスト比を全画面・全タブで計測する: node tests/contrast-audit.mjs
// 通常文字は4.5以上、大きい文字（18px以上、または14px以上の太字）は3以上を基準とする。基準未満があれば終了コード1。
import http from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../extension/', import.meta.url);
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer(async (req, res) => {
  const f = new URL(req.url, 'http://x').pathname.slice(1) || 'editor.html';
  try { res.setHeader('content-type', (types[path.extname(f)] || 'text/plain') + '; charset=utf-8'); res.end(await readFile(new URL(f, root))); } catch { res.statusCode = 404; res.end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const PORT = 9342;
const profile = await mkdtemp(path.join(tmpdir(), 'cb-contrast-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1500,950', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${PORT}/json`); break; } catch { await sleep(200); } }
const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${base}/editor.html`, { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pending = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); });
const send = (method, params = {}) => new Promise(r => { id += 1; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
const ev = async expr => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.result?.value;
const click = text => ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`);

// ページ内で実行する計測関数（文字を持つ要素ごとに、実効背景色を親方向に合成して求める）
const MEASURE = `(() => {
  const parse = s => { const m = s.match(/rgba?\\(([^)]+)\\)/); if (!m) return [0, 0, 0, 0]; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  const over = (top, bottom) => { const a = top[3] + bottom[3] * (1 - top[3]); if (a === 0) return [0, 0, 0, 0]; return [0, 1, 2].map(i => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a).concat(a); };
  const lum = ([r, g, b]) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const effectiveBg = el => { let bg = [0, 0, 0, 0]; for (let n = el; n; n = n.parentElement) { bg = over(bg, parse(getComputedStyle(n).backgroundColor)); if (bg[3] >= 0.999) return bg; } return over(bg, [255, 255, 255, 1]); };
  const out = [];
  const seen = new Set();
  const walk = document.createTreeWalker(document.getElementById('app'), NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    if (!node.nodeValue.trim()) continue;
    const el = node.parentElement;
    if (!el || seen.has(el)) continue;
    if (!el.checkVisibility({ opacityProperty: false })) continue;
    seen.add(el);
    const cs = getComputedStyle(el);
    const fg = parse(cs.color);
    let opacity = 1;
    for (let n = el; n; n = n.parentElement) opacity *= parseFloat(getComputedStyle(n).opacity);
    const bg = effectiveBg(el);
    const fgOver = over([fg[0], fg[1], fg[2], fg[3] * opacity], bg);
    const size = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight, 10) >= 700;
    const large = size >= 24 || (size >= 18.66 && bold);
    const r = ratio(fgOver, bg);
    out.push({ text: node.nodeValue.trim().slice(0, 28), sel: el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : ''), ratio: Math.round(r * 100) / 100, need: large ? 3 : 4.5, fg: cs.color, bg: 'rgb(' + bg.slice(0, 3).map(Math.round).join(',') + ')', disabled: !!el.closest(':disabled') });
  }
  // 入力欄・選択欄の文字（値とプレースホルダ）。テキストノードを持たないため別に計測する
  for (const el of document.querySelectorAll('#app input:not([type=checkbox]):not([type=color]):not([type=file]), #app select, #app textarea')) {
    if (!el.checkVisibility()) continue;
    const cs = getComputedStyle(el);
    const bg = effectiveBg(el);
    const label = el.getAttribute('aria-label') || el.dataset.field || el.tagName.toLowerCase();
    const pieces = [['値', cs.color, true]];
    if (el.placeholder && !el.value) pieces.push(['placeholder', getComputedStyle(el, '::placeholder').color, true]);
    for (const [kind, color] of pieces) {
      const fg = parse(color);
      const r = ratio(over(fg, bg), bg);
      out.push({ text: kind + ':' + label.slice(0, 20), sel: el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).trim().split(/\\s+/).join('.') : ''), ratio: Math.round(r * 100) / 100, need: 4.5, fg: color, bg: 'rgb(' + bg.slice(0, 3).map(Math.round).join(',') + ')', disabled: !!el.disabled });
    }
  }
  return JSON.stringify(out);
})()`;

const results = [];
const measure = async label => {
  await sleep(500);
  const rows = JSON.parse(await ev(MEASURE));
  for (const r of rows) results.push({ view: label, ...r });
};
const bgPage = await ev(`getComputedStyle(document.body).backgroundColor`);

await sleep(800);
await measure('一覧(空)');
await click('サンプルから作成');
await sleep(1200);
await measure('フロー');
// 状態バリエーション（保存失敗・保存中・未保存・警告バナー・要修正タグ）を強制表示して計測
await ev(`(() => { const s = document.querySelector('.status'); const keep = [s.className, s.textContent]; window.__keep = keep; })()`);
for (const [cls, text] of [['status unsaved', '未保存'], ['status saving', '保存中…'], ['status failed', '保存失敗'], ['status saved', '保存済み']]) {
  await ev(`(() => { const s = document.querySelector('.status'); s.className = ${JSON.stringify(cls)}; s.textContent = ${JSON.stringify(text)}; })()`);
  await measure('状態:' + text);
}
for (const tab of ['デザイン', '応答設定', '出現設定']) { await click(tab); await measure(tab); }
await click('フロー');
await sleep(300);
await click('ソース出力');
await sleep(800);
await measure('出力');
// 一覧（プロジェクトあり）
await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '← 編集に戻る').click()`);
await sleep(500);
await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '← 一覧').click()`);
await sleep(800);
await measure('一覧');

const bad = results.filter(r => r.ratio < r.need && !r.disabled);
const dedup = new Map();
for (const r of bad) dedup.set(`${r.sel}|${r.fg}|${r.bg}`, { ...r, views: new Set([...(dedup.get(`${r.sel}|${r.fg}|${r.bg}`)?.views || []), r.view]) });
console.log(`body背景: ${bgPage} / 計測した文字要素: ${results.length} / 基準未満: ${bad.length}（重複除去後 ${dedup.size}）`);
for (const r of dedup.values()) console.log(`NG ${String(r.ratio).padStart(5)} (要${r.need}) ${r.sel}  "${r.text}"  文字${r.fg} 背景${r.bg}  [${[...r.views].join(',')}]`);
const min = results.filter(r => !r.disabled).reduce((a, r) => (r.ratio / r.need < a.ratio / a.need ? r : a), results[0]);
console.log(`最小（基準比）: ${min.ratio} ${min.sel} "${min.text}"`);
ws.close(); chrome.kill(); server.close();
process.exit(bad.length ? 1 : 0);
