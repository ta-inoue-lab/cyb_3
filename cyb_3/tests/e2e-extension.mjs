// 拡張機能として読み込んだ状態の確認（manifest・service worker・chrome.storage・CSP）: node tests/e2e-extension.mjs
// Chrome の CDP（Extensions.loadUnpacked）で extension/ を読み込む。
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9334;
const profile = await mkdtemp(path.join(tmpdir(), 'cb-ext-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, '--enable-unsafe-extension-debugging', `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const finish = code => { chrome.kill(); process.exit(code); };

let version;
for (let i = 0; i < 50 && !version; i++) { try { version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); } catch { await sleep(300); } }
const open = async url => { const w = new WebSocket(url); await new Promise(r => w.addEventListener('open', r)); return w; };
const makeClient = ws => {
  let id = 0; const pending = new Map(); const logs = [];
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') logs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded') logs.push(m.params.entry.text);
  });
  const send = (method, params = {}) => new Promise(r => { id += 1; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  return { send, logs };
};

const browser = makeClient(await open(version.webSocketDebuggerUrl));
const loaded = await browser.send('Extensions.loadUnpacked', { path: path.resolve('extension') });
if (!loaded.result?.id) { console.log('FAIL 拡張機能を読み込めません:', JSON.stringify(loaded)); finish(1); }
const extId = loaded.result.id;
console.log('ok   拡張機能を読み込み:', extId);

await sleep(800);
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const hasWorker = targets.some(t => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extId}/`));
console.log(hasWorker ? 'ok   service worker（background.js）が起動' : 'note service worker は未起動（アイコン操作まで休止の可能性）');

const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?chrome-extension://${extId}/editor.html`, { method: 'PUT' })).json();
const page = makeClient(await open(t.webSocketDebuggerUrl));
await page.send('Runtime.enable'); await page.send('Log.enable');
const ev = async expr => (await page.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.result?.value;
const waitFor = async (expr, label) => { for (let i = 0; i < 60; i++) { try { if (await ev(expr)) { console.log('ok  ', label); return true; } } catch { /* retry */ } await sleep(150); } console.log('FAIL', label); return false; };

let ok = true;
ok &&= await waitFor(`document.body.textContent.includes('プロジェクトがありません')`, '管理画面（一覧）が表示される');
await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'サンプルから作成').click()`);
ok &&= await waitFor(`document.querySelectorAll('.flow-card').length === 10`, '編集画面が表示される');
ok &&= await waitFor(`!!document.querySelector('iframe')?.contentDocument?.getElementById('kurumi-chatbot-widget-v1')`, '拡張機能CSP下でプレビューが描画される');
await ev(`(() => { const i = document.querySelector('.panel input[type=text]'); i.value = 'ext-save-test'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
ok &&= await waitFor(`document.querySelector('.status').textContent === '保存済み'`, '保存済み表示（chrome.storage.local）');
const stored = await ev(`chrome.storage.local.get(null).then(a => Object.keys(a).filter(k => k.startsWith('project:')).length)`);
console.log(stored === 1 ? 'ok   chrome.storage.local に project:<id> が1件保存された' : `FAIL 保存キー数=${stored}`);
const csp = page.logs.filter(l => /Content Security Policy|Refused to/i.test(l));
console.log(csp.length ? `FAIL CSP違反: ${csp.join(' | ')}` : 'ok   CSP違反なし');
console.log(page.logs.length ? `ログ: ${page.logs.join(' | ')}` : 'ok   コンソール例外なし');
finish(ok && stored === 1 && !csp.length ? 0 : 1);
