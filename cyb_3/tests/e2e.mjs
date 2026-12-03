// 実ブラウザ（Chrome）による簡易E2E。npm test には含めない: node tests/e2e.mjs
// 拡張機能外（http://localhost）で editor.html を開き、保存領域は localStorage 代替で確認する。
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { EXAMPLE_JSON } from '../extension/shared/prompts.js';

const root = new URL('../extension/', import.meta.url);
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
let embedHtml = '';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__embed_link__') { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(embedHtml.replace("const POWERED_BY_URL = '';", "const POWERED_BY_URL = 'https://example.com/powered-test';")); return; } // リンク付き表示の検証用（テスト専用のURL）
  if (url.pathname === '/__embed__') { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(embedHtml); return; }
  try {
    const file = url.pathname === '/' ? 'editor.html' : url.pathname.slice(1);
    const body = await readFile(new URL(file, root));
    res.setHeader('content-type', (types[path.extname(file)] || 'text/plain') + '; charset=utf-8');
    res.end(body);
  } catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const profile = await mkdtemp(path.join(tmpdir(), 'cb-e2e-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=9333', `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) { try { targets = await (await fetch('http://127.0.0.1:9333/json')).json(); break; } catch { await sleep(200); } }

async function openPage(url) {
  const t = await (await fetch(`http://127.0.0.1:9333/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));
  let id = 0; const pending = new Map(); const logs = [];
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.args.map(a => a.value ?? a.description).join(' '));
    if (m.method === 'Runtime.exceptionThrown') logs.push('EXCEPTION ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  });
  const send = (method, params = {}) => new Promise(r => { id += 1; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  await send('Runtime.enable');
  const page = {
    logs, send,
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'eval failed');
      return r.result.result.value;
    },
    async waitFor(expr, label, timeout = 8000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) { try { if (await page.eval(expr)) return; } catch { /* retry */ } await sleep(100); }
      throw new Error(`timeout: ${label || expr}\nlogs: ${logs.join('\n')}`);
    },
    close() { ws.close(); }
  };
  return page;
}

let failed = 0;
const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { failed += 1; console.log('FAIL', name, '\n    ', e.message); } };

const editor = await openPage(`${base}/editor.html`);
const click = text => editor.eval(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`);

await step('一覧が表示される', () => editor.waitFor(`document.body.textContent.includes('プロジェクトがありません')`));
await step('サンプルから作成して編集画面へ', async () => {
  await click('サンプルから作成');
  await editor.waitFor(`document.querySelectorAll('.flow-card').length === 10`, 'cards');
});
await step('検証バッジ: エラー0', () => editor.waitFor(`document.querySelector('.issue-badge .e')?.textContent === 'エラー 0'`));
await step('プレビューが共通ランタイムで描画される', () => editor.waitFor(`!!document.querySelector('iframe')?.contentDocument?.getElementById('kurumi-chatbot-widget-v1')`, 'preview host'));
await step('リンク（SVGパス）が描画される', () => editor.waitFor(`document.querySelectorAll('.link-path').length === 12`));
await step('ノード名の編集が反映され、自動保存で「保存済み」になる', async () => {
  await editor.eval(`(() => { const i = document.querySelector('.panel input[type=text]'); i.value = '改名テスト'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await editor.waitFor(`document.querySelector('.status').textContent === '未保存'`);
  await editor.waitFor(`document.querySelector('.status').textContent === '保存済み'`, 'saved', 4000);
  await editor.waitFor(`[...document.querySelectorAll('.flow-card .t')].some(e => e.textContent === '改名テスト')`);
});
await step('選択肢の遷移先を未設定にするとエラー表示・プレビュー未反映バナー', async () => {
  await editor.eval(`(() => { const s = document.querySelector('.choice-item select'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await editor.waitFor(`document.querySelector('.issue-badge .e').textContent !== 'エラー 0'`);
  await editor.waitFor(`!document.querySelector('.preview .banner').hidden`, 'preview banner');
});
await step('「新しいノードを作成して接続」で参照切れが解消', async () => {
  await editor.eval(`(() => { const s = document.querySelector('.choice-item select'); s.value = '__new__'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await editor.waitFor(`document.querySelectorAll('.flow-card').length === 11`);
});
await step('新ノードの回答が空のためエラー → 入力で解消', async () => {
  await editor.waitFor(`document.querySelector('.issue-badge .e').textContent === 'エラー 1'`);
  await editor.eval(`(() => { const card = [...document.querySelectorAll('.flow-card')].find(c => c.textContent.includes('新しいノード')); card.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, pointerId: 1 })); card.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 })); })()`);
  await editor.waitFor(`document.querySelector('.panel .bubble .rich')?.textContent === ''`, 'select new node');
  await editor.eval(`(() => { const t = document.querySelector('.panel .bubble .rich'); t.textContent = '追加ノードの回答'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await editor.waitFor(`document.querySelector('.issue-badge .e').textContent === 'エラー 0'`);
});
await step('選択肢の行をドラッグして別ノードへ接続できる', async () => {
  // 新ノード（選択肢なし・回答済み）を2つ目の選択肢の接続先に付け替える: 行→カードへ実マウス操作
  await click('全体表示');
  await sleep(200);
  const pt = await editor.eval(`(() => {
    const rows = [...document.querySelectorAll('.flow-card[data-id]')].flatMap(c => [...c.querySelectorAll('.choice-row')]);
    const row = rows[0]; const rr = row.getBoundingClientRect();
    const fromCard = row.closest('.flow-card');
    const target = [...document.querySelectorAll('.flow-card')].find(c => c !== fromCard && c.querySelectorAll('.choice-row').length === 0 && c.getBoundingClientRect().width > 0);
    const tr = target.querySelector('.t').getBoundingClientRect();
    window.__drag = { choice: row.dataset.choice, target: target.dataset.id };
    return { x1: rr.left + rr.width / 2, y1: rr.top + rr.height / 2, x2: tr.left + tr.width / 2, y2: tr.top + tr.height / 2 };
  })()`);
  const m = (type, x, y) => editor.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await m('mouseMoved', pt.x1, pt.y1); await m('mousePressed', pt.x1, pt.y1);
  await m('mouseMoved', (pt.x1 + pt.x2) / 2, (pt.y1 + pt.y2) / 2); await m('mouseMoved', pt.x2, pt.y2); await m('mouseReleased', pt.x2, pt.y2);
  await editor.waitFor(`(() => { const d = window.__drag; const row = document.querySelector('[data-choice="' + d.choice + '"]'); return !!row; })()`);
  await editor.waitFor(`document.querySelector('.status').textContent === '保存済み'`, 'saved after connect', 4000);
  const linked = await editor.eval(`(() => { const d = window.__drag; const all = JSON.parse(localStorage.getItem('kurumi-chatbot-dev')); return Object.values(all).some(p => p.bot.nodes.some(n => n.choices.some(c => c.id === d.choice && c.next === d.target))); })()`);
  assert.ok(linked, 'ドラッグした選択肢の遷移先が、離したノードに更新・保存されている');
});
await step('リッチテキスト: 太字とリンクを設定でき、保存・プレビューに反映される（外部リンクUIは無い）', async () => {
  await editor.eval(`(() => { const card = document.querySelector('.flow-card.start'); card.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, pointerId: 1 })); card.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 })); })()`);
  await editor.waitFor(`!!document.querySelector('.panel .bubble .rich')`, 'rich editor');
  assert.ok(!(await editor.eval(`document.querySelector('.panel').textContent.includes('外部リンク') || document.querySelector('.panel').textContent.includes('リンクを設定')`)), '旧「外部リンク」UIが残っていない');
  await editor.eval(`(() => {
    window.prompt = () => 'https://example.com/x';
    const rich = document.querySelector('.panel .bubble .rich');
    rich.focus();
    rich.textContent = '太字とリンク';
    rich.dispatchEvent(new Event('input', { bubbles: true }));
    const selectAll = () => { const sel = getSelection(); const r = document.createRange(); r.selectNodeContents(rich); sel.removeAllRanges(); sel.addRange(r); };
    const btn = title => document.querySelector('.panel .rich-tools').querySelector('button[title="' + title + '"]');
    selectAll(); btn('太字').click();
    selectAll(); btn('選択した文字にリンクを設定').click();
  })()`);
  await editor.waitFor(`document.querySelector('.status').textContent === '保存済み'`, 'saved rich', 4000);
  const run = await editor.eval(`(() => { const all = JSON.parse(localStorage.getItem('kurumi-chatbot-dev')); const p = Object.values(all)[0]; return JSON.stringify(p.bot.nodes.find(n => n.id === p.bot.start).message[0]); })()`);
  assert.deepEqual(JSON.parse(run), [{ text: '太字とリンク', bold: true, href: 'https://example.com/x' }]);
  await editor.waitFor(`(() => { const r = document.querySelector('iframe').contentDocument.getElementById('kurumi-chatbot-widget-v1').shadowRoot; const a = r.querySelector('.km_teaser a.km_rich-link'); return !!a && a.getAttribute('href') === 'https://example.com/x' && a.classList.contains('km_rb'); })()`, 'rich in preview teaser', 8000);
});
await step('リッチテキスト: 文字サイズ（大・小・標準）と、保存データ→編集欄の再描画で書式が保たれる', async () => {
  const stored = () => editor.eval(`(() => { const all = JSON.parse(localStorage.getItem('kurumi-chatbot-dev')); const p = Object.values(all)[0]; return JSON.stringify(p.bot.nodes.find(n => n.id === p.bot.start).message[1]); })()`);
  const act = title => editor.eval(`(() => { const rich = document.querySelectorAll('.panel .bubble .rich')[1]; rich.focus(); const sel = getSelection(); const r = document.createRange(); r.selectNodeContents(rich); sel.removeAllRanges(); sel.addRange(r); document.querySelectorAll('.panel .bubble')[1].querySelector('button[title="${title}"]').click(); })()`);
  const settle = async () => { await editor.waitFor(`document.querySelector('.status').textContent === '保存済み'`, 'saved', 4000); return JSON.parse(await stored()); };
  await act('文字を大きく');
  assert.equal((await settle())[0].size, 'large');
  await act('文字を小さく');
  assert.equal((await settle())[0].size, 'small');
  await act('標準の大きさ');
  const normal = await settle();
  assert.equal(normal[0].size, undefined);
  assert.equal(normal.length, 1);
  // 再描画（別ノード→戻る）でも1つ目の吹き出しの太字・リンクが編集欄に再現される
  await act('文字を大きく');
  await settle();
  await editor.eval(`(() => { const card = [...document.querySelectorAll('.flow-card')].find(c => !c.classList.contains('start')); card.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, pointerId: 1 })); card.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 })); })()`);
  await editor.eval(`(() => { const card = document.querySelector('.flow-card.start'); card.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, pointerId: 1 })); card.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 })); })()`);
  await editor.waitFor(`(() => { const r = document.querySelectorAll('.panel .bubble .rich'); return r.length === 2 && !!r[0].querySelector('a[href="https://example.com/x"]') && r[0].querySelector('b, strong, [style*="bold"]') !== null && getComputedStyle(r[1]).fontSize && parseFloat(getComputedStyle(r[1].firstElementChild || r[1]).fontSize) > 16; })()`, 'rich re-render');
  await act('標準の大きさ');
  await settle();
});
await step('操作UIは文字選択不可・入力欄は選択可、遷移先は折りたたみ（未設定時のみ自動展開）', async () => {
  const us = sel => editor.eval(`getComputedStyle(document.querySelector('${sel}')).userSelect`);
  for (const sel of ['.canvas-tools button', '.canvas-wrap', '.flow-card', '.choice-row', '.tabs button', '.canvas-tools button']) assert.equal(await us(sel), 'none', sel);
  assert.notEqual(await us('.panel input[type=text]'), 'none');
  assert.equal(await editor.eval(`document.querySelector('.panel details.dest').open`), false, '設定済みの遷移先は隠れている');
  assert.equal(await editor.eval(`document.querySelector('.panel details.dest select').checkVisibility({ contentVisibilityAuto: true })`), false, '遷移先名が見えない');
});
await step('デザイン: チャットアイコンの形（丸）と角丸（選択肢4px・吹き出し6px）がプレビューに反映される', async () => {
  await click('デザイン');
  await editor.eval(`(() => { const s = document.querySelector('select[data-field="setting:launcherShape"]'); s.value = 'round'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const root = `document.querySelector('iframe').contentDocument.getElementById('kurumi-chatbot-widget-v1').shadowRoot`;
  await editor.waitFor(`getComputedStyle(${root}.querySelector('.km_launcher')).borderRadius === '50%' || parseFloat(getComputedStyle(${root}.querySelector('.km_launcher')).borderRadius) >= 28`, 'round launcher');
  await editor.waitFor(`!!${root}.querySelector('.km_teaser .km_choice') && !${root}.querySelector('.km_teaser').hidden`, 'teaser', 8000);
  assert.equal(await editor.eval(`getComputedStyle(${root}.querySelector('.km_teaser .km_choice')).borderTopLeftRadius`), '4px');
  assert.equal(await editor.eval(`getComputedStyle(${root}.querySelector('.km_message')).borderTopLeftRadius`), '6px');
  await editor.eval(`(() => { const s = document.querySelector('select[data-field="setting:launcherShape"]'); s.value = 'square'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await editor.waitFor(`parseFloat(getComputedStyle(${root}.querySelector('.km_launcher')).borderRadius) === 8`, 'back to square');
  await click('フロー');
  await editor.waitFor(`document.querySelectorAll('.flow-card').length > 0`);
});
await step('設定画面に「false」等の余計な文字が出ず、左サイドバー（ノード一覧）が無く、「ノードを追加」はフローのツールバーにある', async () => {
  assert.ok(!(await editor.eval(`(() => { const w = document.createTreeWalker(document.getElementById('app'), NodeFilter.SHOW_TEXT); while (w.nextNode()) { if (/^\\s*(false|true|null|undefined)\\s*$/.test(w.currentNode.nodeValue)) return true; } return false; })()`)), '余計な値の文字が表示されている');
  assert.equal(await editor.eval(`!!document.querySelector('.col.nodes, .node-list')`), false);
  assert.equal(await editor.eval(`!!document.querySelector('input[aria-label="ノードを検索"]')`), false);
  const labels = await editor.eval(`JSON.stringify([...document.querySelectorAll('.canvas-tools button')].map(b => b.textContent.trim()))`);
  assert.ok(JSON.parse(labels).includes('ノードを追加') && JSON.parse(labels).includes('全体表示') && JSON.parse(labels).includes('自動整列'));
  const before = await editor.eval(`document.querySelectorAll('.flow-card').length`);
  await editor.eval(`[...document.querySelectorAll('.canvas-tools button')].find(b => b.textContent.trim() === 'ノードを追加').click()`);
  await editor.waitFor(`document.querySelectorAll('.flow-card').length === ${before + 1}`, 'node added');
  // 追加した（回答が空の）ノードを削除して元に戻す
  await editor.eval(`window.confirm = () => true; [...document.querySelectorAll('.panel button')].filter(b => b.textContent.trim() === '削除').pop().click()`);
  await editor.waitFor(`document.querySelectorAll('.flow-card').length === ${before}`, 'node removed');
});
await step('見やすさ: 設定画面の見出しの上に薄い区切り線（hr）がある', async () => {
  await click('デザイン');
  await editor.waitFor(`document.querySelectorAll('.col.form hr.sep').length >= 2`, 'hr in design');
  await click('出現設定');
  await editor.waitFor(`document.querySelectorAll('.col.form hr.sep').length >= 2`, 'hr in appearance');
  await click('フロー');
  await editor.waitFor(`document.querySelectorAll('.col.panel hr.sep').length >= 2`, 'hr in node panel');
});
await step('端末別の表示: モバイルを非表示にするとスマホ幅のプレビューで消え、PC幅では表示される', async () => {
  await click('出現設定');
  await editor.waitFor(`document.querySelectorAll('input[type=checkbox][data-field], .col.form input[type=checkbox]').length >= 4`, 'device checkboxes');
  await editor.eval(`(() => { const boxes = [...document.querySelectorAll('.col.form input[type=checkbox]')]; const mobile = boxes[boxes.length - 1]; mobile.checked = false; mobile.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const widget = `document.querySelector('iframe').contentDocument.getElementById('kurumi-chatbot-widget-v1').shadowRoot.querySelector('.km_widget')`;
  await editor.waitFor(`${widget}.classList.contains('km_hide-mobile')`, 'hide-mobile class', 6000);
  assert.equal(await editor.eval(`getComputedStyle(${widget}).display`), 'none', 'スマホ幅(375px)では非表示');
  await editor.eval(`document.querySelector('.preview-tools [data-device="pc"]').click()`);
  await editor.waitFor(`getComputedStyle(${widget}).display !== 'none'`, 'visible on PC width', 4000);
  assert.ok(await editor.eval(`document.querySelector('iframe').clientWidth >= 1000`), 'PCプレビューは広い幅で描画される');
  await editor.eval(`document.querySelector('.preview-tools [data-device="tablet"]').click()`);
  await editor.waitFor(`getComputedStyle(${widget}).display !== 'none'`, 'visible on tablet width', 4000);
  // 元に戻す
  await editor.eval(`(() => { const boxes = [...document.querySelectorAll('.col.form input[type=checkbox]')]; const mobile = boxes[boxes.length - 1]; mobile.checked = true; mobile.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await editor.eval(`document.querySelector('.preview-tools [data-device="sp"]').click()`);
  await editor.waitFor(`!${widget}.classList.contains('km_hide-mobile')`, 'restored');
  await click('フロー');
  await editor.waitFor(`document.querySelectorAll('.flow-card').length > 0`);
});
await step('設定画面のUIフォントはLato（同梱ファイルを読み込み）で、UIに太字（weight>400）が無い', async () => {
  assert.ok(await editor.eval(`document.fonts.load('14px Lato', 'Abc').then(f => f.length > 0 && f.every(x => x.status === 'loaded'))`), 'Latoの同梱ファイルが読み込まれる');
  assert.ok((await editor.eval(`getComputedStyle(document.body).fontFamily`)).startsWith('Lato'));
  const bold = await editor.eval(`JSON.stringify([...document.querySelectorAll('#app *')].filter(el => !el.closest('.rich') && parseInt(getComputedStyle(el).fontWeight, 10) > 400).map(el => el.tagName + '.' + el.className).slice(0, 5))`);
  assert.equal(bold, '[]', '太字の要素: ' + bold);
});
await step('デザイン: チャットのフォントを変更するとプレビューのウィジェットに反映される', async () => {
  await click('デザイン');
  const root = `document.querySelector('iframe').contentDocument.getElementById('kurumi-chatbot-widget-v1').shadowRoot`;
  const set = v => editor.eval(`(() => { const s = document.querySelector('select[data-field="setting:fontFamily"]'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await set('mincho');
  await editor.waitFor(`getComputedStyle(${root}.querySelector('.km_widget')).fontFamily.includes('Mincho')`, 'mincho applied', 6000);
  await set('inherit');
  await editor.waitFor(`!getComputedStyle(${root}.querySelector('.km_widget')).fontFamily.includes('Mincho')`, 'inherit applied', 6000);
  await set('default');
  await editor.waitFor(`getComputedStyle(${root}.querySelector('.km_widget')).fontFamily.includes('system-ui')`, 'default restored', 6000);
  await click('フロー');
  await editor.waitFor(`document.querySelectorAll('.flow-card').length > 0`);
});
await step('自動整列: カードが重ならず開始点が左端、長い線は通り道を通り、保存・再読み込み後も維持され、カードを動かすと通り道は外れる', async () => {
  await editor.eval(`[...document.querySelectorAll('.canvas-tools button')].find(b => b.textContent.trim() === '自動整列').click()`);
  await editor.waitFor(`document.querySelector('.status').textContent === '保存済み'`, 'saved after layout', 4000);
  const layout = JSON.parse(await editor.eval(`JSON.stringify([...document.querySelectorAll('.flow-card')].map(c => ({ id: c.dataset.id, start: c.classList.contains('start'), x: c.offsetLeft, y: c.offsetTop, w: c.offsetWidth, h: c.offsetHeight })))`));
  let overlap = 0;
  for (let i = 0; i < layout.length; i++) for (let j = i + 1; j < layout.length; j++) { const a = layout[i], b = layout[j]; if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) overlap++; }
  assert.equal(overlap, 0, 'カードの重なり');
  assert.equal(layout.find(c => c.start).x, Math.min(...layout.map(c => c.x)), '開始点が左端');
  const routed = () => editor.eval(`[...document.querySelectorAll('.link-path')].filter(p => / L/.test(p.getAttribute('d') || '')).length`);
  const before = await routed();
  assert.ok(before >= 1, '通り道を使う線がある: ' + before);
  const saved = await editor.eval(`(() => { const all = JSON.parse(localStorage.getItem('kurumi-chatbot-dev')); const p = Object.values(all)[0]; return Object.keys(p.editor.edgeRoutes || {}).length; })()`);
  assert.ok(saved >= 1, '通り道が保存されている');
  // 表示範囲に全カードが収まる（切れない）
  assert.ok(await editor.eval(`(() => { const w = document.querySelector('.canvas-wrap').getBoundingClientRect(); return [...document.querySelectorAll('.flow-card')].every(c => { const r = c.getBoundingClientRect(); return r.left >= w.left - 1 && r.right <= w.right + 1 && r.top >= w.top - 1 && r.bottom <= w.bottom + 1; }); })()`), '全体が表示範囲に収まる');
  // 開始カードを動かすと、そこから出る線の通り道は外れる（従来の曲線に戻る）
  await editor.eval(`(() => { const c = document.querySelector('.flow-card.start'); c.focus(); c.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true })); })()`);
  await editor.waitFor(`[...document.querySelectorAll('.link-path')].filter(p => / L/.test(p.getAttribute('d') || '')).length < ${before}`, 'routes dropped after move');
  // 元の整列に戻して、再読み込み後も通り道が維持されることを確認する
  await editor.eval(`[...document.querySelectorAll('.canvas-tools button')].find(b => b.textContent.trim() === '自動整列').click()`);
  await editor.waitFor(`document.querySelector('.status').textContent === '保存済み'`, 'saved again', 4000);
  await editor.eval(`location.reload()`);
  await editor.waitFor(`!!document.querySelector('.project-row')`, 'list after reload');
  await editor.eval(`[...document.querySelectorAll('.project-row')][0].querySelector('button.primary').click()`);
  await editor.waitFor(`document.querySelectorAll('.flow-card').length > 0`, 'reopened');
  await editor.waitFor(`[...document.querySelectorAll('.link-path')].filter(p => / L/.test(p.getAttribute('d') || '')).length === ${before}`, 'routes restored after reload');
});
await step('設定画面の字間（letter-spacing 0.15em）が、本文・ボタン・入力欄に適用されている', async () => {
  const ls = sel => editor.eval(`getComputedStyle(document.querySelector('${sel}')).letterSpacing`);
  const px = async sel => parseFloat(await ls(sel));
  for (const sel of ['.tabs button', '.canvas-tools button', '.col.panel input[type=text]', '.flow-card .m']) { const fs = await editor.eval(`parseFloat(getComputedStyle(document.querySelector('${sel}')).fontSize)`); assert.ok(Math.abs((await px(sel)) - fs * 0.15) < 0.05, sel + ': ' + await ls(sel)); }
});
await step('出現設定タブ: 起動ボタンの表示秒数がプレビューに反映され、時間後に出現する', async () => {
  await click('出現設定');
  await editor.waitFor(`!!document.querySelector('input[data-field="appearance:launcherDelay"]')`, 'appearance form');
  await editor.eval(`(() => { const i = document.querySelector('input[data-field="appearance:launcherDelay"]'); i.value = '2'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const launcher = `document.querySelector('iframe').contentDocument.getElementById('kurumi-chatbot-widget-v1').shadowRoot.querySelector('.km_launcher')`;
  await editor.waitFor(`${launcher}.hidden === true`, 'launcher hidden during delay');
  await editor.waitFor(`${launcher}.hidden === false`, 'launcher shown after delay', 5000);
  // 設定値を0に戻し、案内ボックスもプレビューに出る（開始ノードの回答と選択肢）
  await editor.eval(`(() => { const i = document.querySelector('input[data-field="appearance:launcherDelay"]'); i.value = '0'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await editor.waitFor(`(() => { const t = document.querySelector('iframe').contentDocument.getElementById('kurumi-chatbot-widget-v1').shadowRoot.querySelector('.km_teaser'); return t && !t.hidden && t.querySelectorAll('.km_choice').length > 0; })()`, 'teaser in preview', 6000);
});
await step('出現設定: 範囲外の秒数はエラーになる', async () => {
  await editor.eval(`(() => { const i = document.querySelector('input[data-field="appearance:teaserDelay"]'); i.value = '9999'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await editor.waitFor(`document.querySelector('.issue-badge .e').textContent === 'エラー 1'`);
  await editor.eval(`(() => { const i = document.querySelector('input[data-field="appearance:teaserDelay"]'); i.value = '3'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await editor.waitFor(`document.querySelector('.issue-badge .e').textContent === 'エラー 0'`);
});
await step('デザインタブ: 色・位置・タイトル・配色プリセットがプレビューへ即時反映（会話は維持）', async () => {
  await click('デザイン');
  await editor.eval(`(() => { const t = document.querySelector('input[data-field="setting:title"]'); t.value = '変更後タイトル'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await editor.waitFor(`document.querySelector('iframe').contentDocument.getElementById('kurumi-chatbot-widget-v1').shadowRoot.querySelector('h2').textContent === '変更後タイトル'`, 'title in preview');
  await editor.eval(`[...document.querySelectorAll('.preset-chip')].find(b => b.textContent.includes('くるみネイビー')).click()`);
  await editor.waitFor(`document.querySelector('.contrast-note')?.textContent.includes('読みやすい配色です')`, 'contrast note updated');
  assert.equal(await editor.eval(`document.querySelector('input[data-field="setting:primaryColor"]').value.toLowerCase()`), '#093353');
  assert.ok(await editor.eval(`(() => { const k = document.querySelector('.col.form .kurumi-says.compact'); return !!k && k.querySelector('img').complete && k.querySelector('img').naturalWidth > 0 && k.querySelector('.kurumi-bubble').textContent.length > 0; })()`), 'デザイン画面にくるみ吹き出し');
});
await step('応答設定タブ: 表示目安の試算とくるみ吹き出しが表示される', async () => {
  await click('応答設定');
  await editor.waitFor(`document.querySelector('.typing-preview')?.textContent.includes('表示の目安')`, 'typing preview');
  assert.ok(await editor.eval(`!!document.querySelector('.col.form .kurumi-says.compact .kurumi-bubble')`), '応答設定画面にくるみ吹き出し');
});
await step('再読み込み後も保存内容が復元される（A02相当）', async () => {
  await editor.waitFor(`document.querySelector('.status').textContent === '保存済み'`, 'saved before reload', 4000);
  await editor.eval(`location.reload()`);
  await editor.waitFor(`document.body.textContent.includes('ノード 11個')`, 'list after reload');
});
await step('ソース出力画面でエラーなし・ソースが生成される', async () => {
  await click('編集');
  await editor.waitFor(`document.querySelectorAll('.flow-card').length === 11`);
  await click('ソース出力');
  await editor.waitFor(`document.querySelector('textarea.source')?.value.includes('createChatbot(CONFIG)')`, 'source');
  assert.ok(await editor.eval(`!!document.querySelector('.page .kurumi-says.compact .kurumi-bubble')`), 'ソース出力画面にくるみ吹き出し');
  // 概要の吹き出し（冒頭）、4ステップの設置手順、サービス別（Studio / Jimdo / Wix）の説明と参考画面
  assert.ok((await editor.eval(`document.querySelector('.page .kurumi-says:not(.compact) .kurumi-bubble')?.textContent || ''`)).includes('コード'), '冒頭に概要を話す吹き出し');
  assert.equal(await editor.eval(`document.querySelectorAll('.install .steps .step').length`), 4);
  assert.deepEqual(JSON.parse(await editor.eval(`JSON.stringify([...document.querySelectorAll('.cms-card h3')].map(h => h.textContent))`)), ['Studioの場合', 'Jimdoの場合', 'Wixの場合']);
  await editor.waitFor(`[...document.querySelectorAll('.cms-card img')].every(i => i.complete && i.naturalWidth > 0)`, 'cms images');
  assert.equal(await editor.eval(`document.querySelectorAll('.cms-card img').length`), 3);
  assert.ok(await editor.eval(`[...document.querySelectorAll('.cms-card a')].every(a => a.target === '_blank' && a.rel.includes('noopener'))`), '画像リンクは新しいタブ');
  assert.ok(!(await editor.eval(`document.body.textContent.includes('外部リンク')`)), '廃止した「外部リンク」の説明が残っていない');
  embedHtml = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>t</title></head><body><p>host page</p>${await editor.eval(`document.querySelector('textarea.source').value`)}</body></html>`;
  const src = embedHtml;
  assert.ok(!src.includes('改名テスト'), '管理用ノード名がソースに含まれない');
  assert.ok(src.includes('変更後タイトル'));
});

// ---- 出力ソースの単体動作（拡張機能なしの通常ページ）----
const site = await openPage(`${base}/__embed__`);
const shadow = expr => `(document.getElementById('kurumi-chatbot-widget-v1').shadowRoot.${expr})`;
const teaserSite = await openPage(`${base}/__embed__`);
const tShadow = expr => `(document.getElementById('kurumi-chatbot-widget-v1').shadowRoot.${expr})`;
await step('出力ソース: 案内ボックスは設定秒数（3秒）後に出現し、開始ノードの回答と選択肢を表示', async () => {
  await teaserSite.waitFor(`!!document.getElementById('kurumi-chatbot-widget-v1')`);
  assert.equal(await teaserSite.eval(tShadow(`querySelector('.km_teaser').hidden`)), true, '出現前は非表示');
  await teaserSite.waitFor(tShadow(`querySelector('.km_teaser').hidden === false`), 'teaser visible', 6000);
  assert.equal(await teaserSite.eval(tShadow(`querySelectorAll('.km_teaser-actions .km_choice').length`)), 4);
  assert.ok((await teaserSite.eval(tShadow(`querySelector('.km_teaser-body').textContent`))).includes('どのようなことをお知りになりたいですか'));
});
await step('出力ソース: 案内ボックスの書式（太字）とリンク（新しいタブ・noopener）が反映される', async () => {
  const info = await teaserSite.eval(`(() => { const a = document.getElementById('kurumi-chatbot-widget-v1').shadowRoot.querySelector('.km_teaser a.km_rich-link'); return JSON.stringify({ href: a.href, target: a.target, rel: a.rel, bold: a.classList.contains('km_rb'), text: a.textContent }); })()`);
  const o = JSON.parse(info);
  assert.equal(o.href, 'https://example.com/x');
  assert.equal(o.target, '_blank');
  assert.ok(o.rel.includes('noopener') && o.rel.includes('noreferrer'));
  assert.equal(o.bold, true);
  assert.equal(o.text, '太字とリンク');
});
await step('出力ソース: 案内ボックスの選択肢を押すとチャットが開き、その分岐へ進む', async () => {
  await teaserSite.eval(tShadow(`querySelectorAll('.km_teaser-actions .km_choice')[1].click()`));
  assert.equal(await teaserSite.eval(tShadow(`querySelector('.km_panel').hidden`)), false);
  assert.equal(await teaserSite.eval(tShadow(`querySelector('.km_teaser').hidden`)), true);
  await teaserSite.waitFor(tShadow(`querySelectorAll('.km_log .km_message.km_user').length === 1`), 'user choice shown');
  await teaserSite.waitFor(tShadow(`querySelectorAll('.km_log .km_message').length >= 4`), 'answer to choice', 6000);
  assert.ok((await teaserSite.eval(tShadow(`querySelectorAll('.km_log .km_message')[3].textContent`))).length > 0);
});
await step('出力ソース: 起動ボタンで開き、入力中→回答→選択肢が出る', async () => {
  await site.waitFor(`!!document.getElementById('kurumi-chatbot-widget-v1')`);
  await site.eval(shadow(`querySelector('.km_launcher').click()`));
  await site.waitFor(shadow(`querySelector('.km_typing').hidden === false`), 'typing');
  await site.waitFor(shadow(`querySelectorAll('.km_actions .km_choice').length === 4`), 'choices', 9000);
  assert.equal(await site.eval(shadow(`querySelectorAll('.km_log .km_message').length`)), 2);
});
await step('出力ソース: 選択→遷移、ひとつ戻る、最初から', async () => {
  await site.eval(shadow(`querySelector('.km_actions .km_choice').click()`));
  await site.waitFor(shadow(`querySelectorAll('.km_log .km_message').length >= 4`), 'after choice', 6000);
  await site.waitFor(shadow(`querySelector('.km_back').disabled === false`));
  await site.eval(shadow(`querySelector('.km_back').click()`));
  await site.waitFor(`(() => { const r = document.getElementById('kurumi-chatbot-widget-v1').shadowRoot; return r.querySelectorAll('.km_actions .km_choice').length === 4 && r.querySelector('.km_back').disabled === true; })()`, 'back to start');
  await site.eval(shadow(`querySelector('.km_restart').click()`));
  await site.waitFor(shadow(`querySelector('.km_typing').hidden === false`), 'typing after restart');
});
await step('出力ソース: 「powered by くるみチャットボット」が入力案内ボックスの外側の下に同じ文字色で表示される（URL未設定の間はリンクなし）', async () => {
  const info = JSON.parse(await site.eval(`(() => { const r = document.getElementById('kurumi-chatbot-widget-v1').shadowRoot; const hint = r.querySelector('.km_input-hint'); const p = r.querySelector('.km_powered'); return JSON.stringify({ text: p.textContent.trim(), hintColor: getComputedStyle(hint).color, color: getComputedStyle(p).color, below: !hint.contains(p) && hint.nextElementSibling === p, anchors: p.querySelectorAll('a').length }); })()`));
  assert.equal(info.text, 'powered by くるみチャットボット');
  assert.equal(info.color, info.hintColor, '「選択肢からお選びください」と同じ文字色');
  assert.equal(info.below, true, 'ボックスの外側の下');
  assert.equal(info.anchors, 0, 'URL未設定の間はリンクを付けない');
});
const linkSite = await openPage(`${base}/__embed_link__`);
await step('出力ソース: リンク先を設定した場合は「くるみチャットボット」の文字だけにリンクが付き、新しいタブで開く', async () => {
  await linkSite.waitFor(`!!document.getElementById('kurumi-chatbot-widget-v1')`);
  const info = JSON.parse(await linkSite.eval(`(() => { const p = document.getElementById('kurumi-chatbot-widget-v1').shadowRoot.querySelector('.km_powered'); const a = p.querySelector('a'); return JSON.stringify({ text: p.textContent.trim(), a: a && { href: a.href, text: a.textContent, target: a.target, rel: a.rel } }); })()`));
  assert.equal(info.text, 'powered by くるみチャットボット');
  assert.equal(info.a.text, 'くるみチャットボット');
  assert.equal(info.a.href, 'https://example.com/powered-test');
  assert.equal(info.a.target, '_blank');
  assert.ok(info.a.rel.includes('noopener') && info.a.rel.includes('noreferrer'));
});
await step('出力ソース: 二重設置しても1個だけ', async () => {
  const n = await site.eval(`(() => { const s = [...document.scripts].find(x => x.textContent.includes('createChatbot')); const c = document.createElement('script'); c.textContent = s.textContent; document.body.append(c); return document.querySelectorAll('#kurumi-chatbot-widget-v1').length; })()`);
  assert.equal(n, 1);
  assert.ok(site.logs.some(l => l.includes('2個目は表示しません')));
});
await step('出力ソース: コンソールエラーなし', () => assert.ok(!site.logs.some(l => l.includes('EXCEPTION') || l.includes('[くるみチャットボット]') && !l.includes('2個目')), site.logs.join('\n')));
await step('編集画面: コンソール例外なし', () => assert.ok(!editor.logs.some(l => l.includes('EXCEPTION')), editor.logs.join('\n')));

// ---- 一覧画面の「AIチャットで簡単にチャットボットを作る方法」（新しいタブで、保存済みのプロジェクトがある状態から確認）----
const guide = await openPage(`${base}/editor.html`);
await step('一覧画面の最下部に「AIチャットで簡単にチャットボットを作る方法」（4ステップ＋12業種）がある', async () => {
  await guide.waitFor(`!!document.querySelector('section.guide')`, 'guide section');
  assert.equal(await guide.eval(`document.querySelector('section.guide h2').textContent`), 'AIチャットで簡単にチャットボットを作る方法');
  assert.equal(await guide.eval(`document.querySelectorAll('section.guide .step').length`), 4);
  assert.equal(await guide.eval(`document.querySelectorAll('section.guide .prompt-card').length`), 12);
  assert.ok(await guide.eval(`document.querySelector('section.guide').getBoundingClientRect().top > document.querySelector('.project-row').getBoundingClientRect().bottom`), '一覧より下にある');
  // 業種フィルターが機能し、「すべて」で12件に戻る
  await guide.eval(`[...document.querySelectorAll('.filter-bar button')].find(b => b.dataset.group === 'consult').click()`);
  assert.equal(await guide.eval(`[...document.querySelectorAll('section.guide .prompt-card')].filter(c => !c.hidden).length`), 3);
  await guide.eval(`[...document.querySelectorAll('.filter-bar button')].find(b => b.dataset.group === 'all').click()`);
  assert.equal(await guide.eval(`[...document.querySelectorAll('section.guide .prompt-card')].filter(c => !c.hidden).length`), 12);
});
await step('くるみの吹き出し（画像＋大きめの文字）と、同系色で角丸の大きいステップ説明が表示される', async () => {
  assert.ok(await guide.eval(`(() => { const i = document.querySelector('.kurumi-img'); return i.complete && i.naturalWidth > 0; })()`), 'kurumi.png が表示される');
  assert.ok((await guide.eval(`document.querySelector('.kurumi-bubble').textContent`)).startsWith('くるみがご案内します。'));
  assert.equal(await guide.eval(`getComputedStyle(document.querySelector('.guide .kurumi-bubble')).fontSize`), '15px', '設定TOPの吹き出しは15px');
  assert.ok(await guide.eval(`(() => { const a = document.querySelector('.kurumi-img').getBoundingClientRect(), b = document.querySelector('.kurumi-bubble').getBoundingClientRect(); return a.right <= b.left && Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 30; })()`), '画像が吹き出しの横に並ぶ');
  // 吹き出しとステップは同じ配色で、枠線がなく、影で浮かせ、角丸が大きい
  const look = JSON.parse(await guide.eval(`(() => { const cs = e => getComputedStyle(e); const b = document.querySelector('.kurumi-bubble'); const items = [b, ...document.querySelectorAll('.step')]; return JSON.stringify(items.map(e => ({ bg: cs(e).backgroundColor, border: cs(e).borderTopWidth, shadow: cs(e).boxShadow, radius: parseFloat(cs(e).borderTopLeftRadius) }))); })()`));
  assert.equal(look.length, 5);
  assert.equal(look[0].bg, 'rgb(255, 255, 255)', '吹き出しの背景は白');
  assert.equal(await guide.eval(`getComputedStyle(document.querySelector('.kurumi-bubble')).color`), 'rgb(111, 71, 0)', '吹き出しの文字色は #6f4700');
  for (const x of look.slice(1)) assert.equal(x.bg, look[1].bg, 'ステップは同じ背景色');
  for (const x of look) { assert.ok(true); assert.equal(x.border, '0px', '枠線なし'); assert.notEqual(x.shadow, 'none', '影がある'); assert.ok(x.radius >= 16); }
  assert.ok(/rgba\(9, 51, 83, 0\.1[0-9]*\)/.test(look[0].shadow), '影はネイビー系で、以前（0.04）より濃い: ' + look[0].shadow);
});
await step('プロンプトの「コピー」で業種別のプロンプトがクリップボードに入る', async () => {
  await guide.eval(`window.__copied = ''; navigator.clipboard.writeText = t => { window.__copied = t; return Promise.resolve(); }`);
  await guide.eval(`document.querySelector('section.guide .prompt-card button.primary').click()`);
  await guide.waitFor(`window.__copied.includes('kurumi-chatbot-project') && window.__copied.includes('カフェ・飲食店')`, 'copied');
  await guide.waitFor(`document.querySelector('section.guide .prompt-card button.primary').textContent === 'コピーしました'`, 'copied label');
});
await step('AIの回答（説明文＋コードブロック）を貼り付けて取り込み、編集画面で開ける', async () => {
  const fence = '`'.repeat(3);
  const answer = '作りました！\n' + fence + 'json\n' + EXAMPLE_JSON + '\n' + fence + '\nご確認ください。';
  await guide.eval(`window.confirm = () => true; (() => { const t = document.querySelector('textarea.guide-paste'); t.value = ${JSON.stringify(answer)}; })()`);
  await guide.eval(`[...document.querySelectorAll('section.guide button')].find(b => b.textContent.trim() === '取り込む').click()`);
  await guide.waitFor(`document.body.textContent.includes('1件を取り込みました') && document.body.textContent.includes('〇〇のチャットボット')`, 'imported');
  await guide.eval(`[...document.querySelectorAll('.project-row')].find(r => r.textContent.includes('〇〇のチャットボット')).querySelector('button.primary').click()`);
  await guide.waitFor(`document.querySelectorAll('.flow-card').length === 3`, 'opened');
  await guide.waitFor(`document.querySelector('.issue-badge .e').textContent === 'エラー 0'`, 'no errors');
});
const gclick = text => guide.eval(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`);
await guide.eval(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '← 一覧').click()`);
await step('初期配置: 位置のないJSON（AIの出力想定）を取り込んで開くと、自動整列済みで重ならず、保存もされる', async () => {
  const proj = JSON.parse(EXAMPLE_JSON); // 位置を含まない見本
  proj.project.name = '初期配置テスト';
  proj.project.bot.nodes.push({ id: 'n_extra', name: '追加', message: ['追加です'], choices: [] });
  proj.project.bot.nodes[0].choices.push({ label: '追加', next: 'n_extra' });
  await guide.eval(`location.reload()`);
  await guide.waitFor(`!!document.querySelector('textarea.guide-paste')`, 'list');
  await guide.eval(`window.confirm = () => true; document.querySelector('textarea.guide-paste').value = ${JSON.stringify(JSON.stringify(proj))};`);
  await gclick('取り込む');
  await guide.waitFor(`document.body.textContent.includes('初期配置テスト')`, 'imported');
  await guide.eval(`[...document.querySelectorAll('.project-row')].find(r => r.textContent.includes('初期配置テスト')).querySelector('button.primary').click()`);
  await guide.waitFor(`document.querySelectorAll('.flow-card').length === 4`, 'opened');
  await guide.waitFor(`document.querySelector('.status').textContent === '保存済み'`, 'saved layout', 5000);
  const cards = JSON.parse(await guide.eval(`JSON.stringify([...document.querySelectorAll('.flow-card')].map(c => ({ start: c.classList.contains('start'), x: c.offsetLeft, y: c.offsetTop, w: c.offsetWidth, h: c.offsetHeight })))`));
  assert.ok(new Set(cards.map(c => c.x + ',' + c.y)).size === 4, '全カードの位置が異なる（全部が0,0に重なっていない）');
  let overlap = 0;
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) { const a = cards[i], b = cards[j]; if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) overlap++; }
  assert.equal(overlap, 0);
  assert.equal(cards.find(c => c.start).x, Math.min(...cards.map(c => c.x)), '開始点が左端');
  const saved = await guide.eval(`(() => { const all = JSON.parse(localStorage.getItem('kurumi-chatbot-dev')); const p = Object.values(all).find(p => p && p.name === '初期配置テスト' && p.editor); return Object.keys(p.editor.nodePositions).length; })()`);
  assert.equal(saved, 4, '整列後の位置が保存されている');
  await gclick('← 一覧');
});
await step('初期配置: サンプルから作成した直後も、自動整列済みで重ならない', async () => {
  await guide.waitFor(`!!document.querySelector('.project-row')`, 'list');
  await gclick('サンプルから作成');
  await guide.waitFor(`document.querySelectorAll('.flow-card').length === 10`, 'sample opened');
  const cards = JSON.parse(await guide.eval(`JSON.stringify([...document.querySelectorAll('.flow-card')].map(c => ({ x: c.offsetLeft, y: c.offsetTop, w: c.offsetWidth, h: c.offsetHeight })))`));
  let overlap = 0;
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) { const a = cards[i], b = cards[j]; if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) overlap++; }
  assert.equal(overlap, 0);
  assert.ok(new Set(cards.map(c => c.x)).size >= 3, '列に分かれて配置されている');
  await gclick('← 一覧');
  await guide.waitFor(`!!document.querySelector('.project-row')`, 'back to list');
});
// ---- 対話形式でチャットボットを作成 ----
await guide.eval(`location.reload()`);
await guide.waitFor(`!!document.querySelector('.list-toolbar')`, 'list for wizard');
await step('トップ: 「対話形式でチャットボットを作成」が「空のプロジェクトを作成」より左にある', async () => {
  const labels = JSON.parse(await guide.eval(`JSON.stringify([...document.querySelectorAll('.list-toolbar button')].map(b => b.textContent.trim()))`));
  assert.ok(labels.indexOf('対話形式でチャットボットを作成') === 0, labels.join(' | '));
  assert.ok(labels.indexOf('対話形式でチャットボットを作成') < labels.findIndex(l => l.includes('空のプロジェクトを作成')));
});
await step('対話画面: 背景は白で、ヘッダーなどはなく、くるみ・質問・選択肢だけが表示される', async () => {
  await guide.eval(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '対話形式でチャットボットを作成').click()`);
  await guide.waitFor(`!!document.querySelector('.wz .wz-bubble')`, 'wizard');
  assert.equal(await guide.eval(`document.querySelectorAll('header.topbar, .tabs').length`), 0, 'ヘッダー・タブは出ない');
  assert.equal(await guide.eval(`getComputedStyle(document.body).backgroundColor + '|' + getComputedStyle(document.querySelector('.wz')).backgroundColor`), 'rgb(255, 255, 255)|rgb(255, 255, 255)');
  assert.ok(await guide.eval(`(() => { const i = document.querySelector('.wz-kurumi'); return i.complete && i.naturalWidth > 0; })()`), 'くるみが表示される');
  assert.ok((await guide.eval(`document.querySelector('.wz-bubble').textContent`)).includes('どんなお仕事'));
  assert.equal(await guide.eval(`document.querySelectorAll('.wz-choice').length`), 12, '業種の選択肢');
  assert.equal(await guide.eval(`getComputedStyle(document.querySelector('.wz-bubble')).color`), 'rgb(111, 71, 0)');
  assert.equal(await guide.eval(`document.activeElement === document.querySelector('.wz-bubble')`), true, '質問にフォーカスが移る');
  assert.ok((await guide.eval(`document.querySelector('.wz-progress').textContent`)).includes('1 / 6'));
});
await step('対話: ひとつ前にもどれて、6問に答えると確認画面に進む（選ぶたびに画面が進む）', async () => {
  const pick = text => guide.eval(`[...document.querySelectorAll('.wz-choice')].find(b => b.textContent.includes(${JSON.stringify(text)})).click()`);
  await pick('不動産会社');
  await guide.waitFor(`document.querySelector('.wz-bubble').textContent.includes('どんなチャット')`, 'q2');
  await guide.eval(`[...document.querySelectorAll('.wz-link')].find(b => b.textContent.includes('もどる')).click()`);
  await guide.waitFor(`document.querySelector('.wz-bubble').textContent.includes('どんなお仕事')`, 'back to q1');
  await pick('不動産会社');
  await guide.waitFor(`document.querySelector('.wz-bubble').textContent.includes('どんなチャット')`, 'q2 again');
  await pick('予約・お問い合わせ');
  await guide.waitFor(`document.querySelector('.wz-bubble').textContent.includes('どのくらいの内容')`, 'q3');
  await pick('しっかり');
  await guide.waitFor(`document.querySelector('.wz-bubble').textContent.includes('話し方')`, 'q4');
  await pick('ていねい');
  await guide.waitFor(`document.querySelector('.wz-bubble').textContent.includes('色')`, 'q5');
  assert.equal(await guide.eval(`document.querySelectorAll('.wz-swatch').length`), 6, '色の見本つき');
  await pick('グリーン');
  await guide.waitFor(`document.querySelector('.wz-bubble').textContent.includes('アイコンの形')`, 'q6');
  await pick('丸');
  await guide.waitFor(`document.querySelector('.wz-bubble').textContent.includes('できました')`, 'confirm');
  assert.equal(await guide.eval(`document.querySelectorAll('.wz-summary li').length`), 6);
  assert.ok((await guide.eval(`document.querySelector('.wz-summary').textContent`)).includes('不動産会社'));
});
await step('確認画面で作成すると、編集画面が開き、自動整列済み・エラーなし・指定した内容で保存される', async () => {
  await guide.eval(`[...document.querySelectorAll('.wz-choice')].find(b => b.textContent.includes('この内容で作成する')).click()`);
  await guide.waitFor(`document.querySelectorAll('.flow-card').length === 7`, 'opened editor');
  await guide.waitFor(`document.querySelector('.issue-badge .e').textContent === 'エラー 0'`, 'no errors');
  await guide.waitFor(`document.querySelector('.status').textContent === '保存済み'`, 'saved', 5000);
  const cards = JSON.parse(await guide.eval(`JSON.stringify([...document.querySelectorAll('.flow-card')].map(c => ({ x: c.offsetLeft, y: c.offsetTop, w: c.offsetWidth, h: c.offsetHeight })))`));
  let overlap = 0;
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) { const a = cards[i], b = cards[j]; if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) overlap++; }
  assert.equal(overlap, 0, '自動整列で重ならない');
  const saved = JSON.parse(await guide.eval(`(() => { const all = JSON.parse(localStorage.getItem('kurumi-chatbot-dev')); const p = Object.values(all).find(p => p && p.name === '不動産会社のチャットボット'); return JSON.stringify({ color: p.bot.primaryColor, shape: p.bot.launcherShape, first: p.bot.nodes.find(n => n.id === p.bot.start).choices[0].label, positions: Object.keys(p.editor.nodePositions).length }); })()`));
  assert.deepEqual(saved, { color: '#2f6f4f', shape: 'round', first: 'ご予約・お問い合わせ', positions: 7 });
});
await step('対話: 「やめる」で一覧に戻り、何も作られない', async () => {
  await guide.eval(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '← 一覧').click()`);
  await guide.waitFor(`!!document.querySelector('.list-toolbar')`, 'list');
  const before = await guide.eval(`document.querySelectorAll('.project-row').length`);
  await guide.eval(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '対話形式でチャットボットを作成').click()`);
  await guide.waitFor(`!!document.querySelector('.wz')`, 'wizard again');
  await guide.eval(`[...document.querySelectorAll('.wz-choice')][0].click()`);
  await guide.eval(`[...document.querySelectorAll('.wz-link')].find(b => b.textContent.trim() === 'やめる').click()`);
  await guide.waitFor(`!!document.querySelector('.list-toolbar') && !document.querySelector('.wz')`, 'cancelled');
  assert.equal(await guide.eval(`document.querySelectorAll('.project-row').length`), before);
});
guide.close();

editor.close(); site.close();
chrome.kill();
server.close();
console.log(failed ? `\n${failed} 件失敗` : '\nすべて成功');
process.exit(failed ? 1 : 0);
