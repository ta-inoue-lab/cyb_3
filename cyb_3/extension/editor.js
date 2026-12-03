// くるみチャットボット管理画面（プロジェクト一覧 / ボット編集 / 出力）
import {
  LIMITS, ANIMATIONS, FONTS, bubblePlain, createProject, createSampleProject, createNode, duplicateProject, duplicateNode, newId,
  parseImportText, extractJsonText, reidentify, exportProjectJson, exportBackupJson, safeFileName, yyyymmdd, ImportError
} from './shared/model.js';
import { validateBot, hasErrors, parseHttpUrl, contrastRatio } from './shared/validation.js';
import { toConfig, buildEmbed, buildDemo } from './shared/exporter.js';
import { createStore, acquireEditLock, ConflictError } from './shared/storage.js';
import { INDUSTRIES, buildPrompt } from './shared/prompts.js';
import { computeLayout } from './shared/layout.js';
import { startWizard } from './wizard/wizard.js';

// ---------- 小さなDOMヘルパ（ユーザー入力は常にtextContent/valueで扱う） ----------
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (['value', 'checked', 'disabled', 'hidden', 'selected'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const add = kid => {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) kid.forEach(add);
    else el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  };
  kids.forEach(add);
  return el;
};
const app = document.getElementById('app');
// ヘッダー左端に常時表示するキャラクター画像（ノードやボタンのアイコンは images/icon.png）
const brandIcon = () => h('img', { class: 'brand-icon', src: 'images/header.png', alt: 'くるみチャットボット', height: 38 });
const iconLabel = text => [h('img', { class: 'btn-icon', src: 'images/icon.png', alt: '', width: 16, height: 16 }), text];
const clear = el => el.replaceChildren();

// ---------- 保存領域（拡張機能外で開いた場合はlocalStorageで代替：開発確認用） ----------
function localArea() {
  const read = () => { try { return JSON.parse(localStorage.getItem('kurumi-chatbot-dev') || '{}'); } catch { return {}; } };
  return {
    async get(keys) { const all = read(); if (keys === null) return all; return Object.fromEntries([].concat(keys).filter(k => k in all).map(k => [k, all[k]])); },
    async set(obj) { localStorage.setItem('kurumi-chatbot-dev', JSON.stringify({ ...read(), ...obj })); },
    async remove(k) { const all = read(); delete all[k]; localStorage.setItem('kurumi-chatbot-dev', JSON.stringify(all)); }
  };
}
const store = createStore(globalThis.chrome?.storage?.local ?? localArea());

// ---------- 状態 ----------
const state = {
  view: 'list', project: null, lock: null, readOnly: false,
  tab: 'flow', selectedId: null, previewOpen: true, previewDevice: 'sp', instant: false,
  saveStatus: 'saved', saveError: '', dirty: false, saving: false, saveTimer: null,
  runtime: '', issues: [], lastGoodConfig: null, previewReady: false
};
let ui = {}; // 編集画面の主要DOM参照

const fetchRuntime = async () => {
  if (!state.runtime) state.runtime = await (await fetch('shared/runtime.js')).text();
  return state.runtime;
};

function download(filename, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const fmtDate = iso => { try { return new Date(iso).toLocaleString(); } catch { return iso; } };
const nodeById = id => state.project.bot.nodes.find(n => n.id === id);

// =====================================================================
// 保存
// =====================================================================
const STATUS_TEXT = { unsaved: '未保存', saving: '保存中…', saved: '保存済み', failed: '保存失敗' };
function setStatus(status, error = '') {
  state.saveStatus = status;
  state.saveError = error;
  if (ui.status) {
    ui.status.className = 'status ' + status;
    ui.status.textContent = STATUS_TEXT[status];
    ui.status.title = error;
  }
  if (ui.saveBanner) {
    ui.saveBanner.hidden = status !== 'failed';
    ui.saveBanner.textContent = status === 'failed' ? `保存に失敗しました（${error}）。編集内容は画面上に保持されています。再試行するか、JSONで退避してください。` : '';
  }
}

function markDirty() {
  if (state.readOnly) return;
  state.dirty = true;
  setStatus('unsaved');
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveNow, 800); // 変更から800ms後に自動保存
  refreshAll();
}

async function saveNow() {
  clearTimeout(state.saveTimer);
  if (!state.project || state.readOnly) return true;
  if (state.saving) { state.saveTimer = setTimeout(saveNow, 200); return false; }
  if (!state.dirty && state.saveStatus !== 'failed') return true;
  state.saving = true;
  state.dirty = false;
  setStatus('saving');
  const snapshot = structuredClone(state.project);
  try {
    const saved = await store.save(snapshot, snapshot.revision);
    state.project.revision = saved.revision;
    state.project.updatedAt = saved.updatedAt;
    setStatus(state.dirty ? 'unsaved' : 'saved'); // 保存APIの成功後にのみ「保存済み」
    if (state.dirty) state.saveTimer = setTimeout(saveNow, 800);
    return true;
  } catch (error) {
    state.dirty = true;
    setStatus('failed', error instanceof ConflictError ? error.message : (error.message || '不明なエラー'));
    return false;
  } finally {
    state.saving = false;
  }
}

window.addEventListener('beforeunload', event => {
  if (state.view !== 'list' && (state.dirty || state.saveStatus === 'failed' || state.saving)) { event.preventDefault(); event.returnValue = ''; }
});
window.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && state.project) { event.preventDefault(); saveNow(); }
});

// =====================================================================
// プロジェクト一覧
// =====================================================================
async function showList(notice = '') {
  if (state.project) {
    const ok = await leaveProject();
    if (!ok) return;
  }
  state.view = 'list';
  const { projects, broken } = await store.loadAll();
  const used = await store.usedBytes();
  clear(app);
  ui = {};
  const importInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: () => importFile(importInput.files[0]).finally(() => { importInput.value = ''; }) });
  app.append(
    h('header', { class: 'topbar' }, brandIcon(),
      h('h1', {}, 'くるみチャットボット'),
      h('span', { class: 'muted grow' }, 'Webサイト用チャットボットをGUIで作成'),
      h('span', { class: 'muted' }, `保存使用量 ${(used / 1024).toFixed(0)}KiB / 目安 8MiB`)),
    h('main', { class: 'page' },
      notice && h('div', { class: 'banner' }, notice),
      h('div', { class: 'list-toolbar' },
        h('div', { class: 'row wrap' },
          h('button', { class: 'primary', onclick: openWizard }, '対話形式でチャットボットを作成'),
          h('button', { class: 'primary', onclick: () => createAndOpen(createProject()) }, '＋ 空のプロジェクトを作成'),
          h('button', { onclick: () => createAndOpen(createSampleProject()) }, 'サンプルから作成'),
          h('button', { onclick: () => importInput.click() }, 'JSONを取り込む'),
          importInput,
          h('button', { onclick: () => exportAll(projects), disabled: !projects.length }, '全プロジェクトをバックアップ')),
        h('button', { onclick: () => document.getElementById('guide-title')?.scrollIntoView({ behavior: 'smooth' }) }, 'AIチャットで作る方法 ↓')),
      !projects.length && h('div', { class: 'empty-card' },
        h('p', {}, 'プロジェクトがありません。「空のプロジェクトを作成」または「サンプルから作成」から始めてください。'),
        h('p', { class: 'muted', style: 'margin:0;font-size:13px' }, '下の「AIチャットで簡単にチャットボットを作る方法」を使うと、業種に合わせたたたき台をすぐ作れます。')),
      projects.length > 0 && h('div', { class: 'list-section-head' }, h('span', {}, `保存済みプロジェクト（${projects.length}件）`)),
      projects.map(p => {
        const invalid = hasErrors(validateBot(p.bot));
        return h('div', { class: 'project-row' },
          h('div', { class: 'grow' },
            h('div', { class: 'row wrap', style: 'gap:6px' },
              h('span', { class: 'nm' }, p.name),
              h('span', { class: 'tag ' + (invalid ? 'err' : 'ok') }, invalid ? '要修正' : '出力OK')),
            h('div', { class: 'muted', style: 'font-size:12px' }, `更新 ${fmtDate(p.updatedAt)} ・ ノード ${p.bot.nodes.length}個`)),
          h('div', { class: 'project-actions' },
            h('button', { class: 'primary', onclick: () => openProject(p.id) }, '編集'),
            h('span', { class: 'project-actions-sep', 'aria-hidden': 'true' }),
            h('button', { onclick: () => renameProject(p) }, '名前変更'),
            h('button', { onclick: () => copyProject(p) }, '複製'),
            h('button', { onclick: () => download(`${safeFileName(p.name)}.kurumi-chatbot.json`, exportProjectJson(p), 'application/json') }, 'JSON'),
            h('button', { class: 'danger', onclick: () => deleteProject(p) }, '削除')));
      }),
      broken.length > 0 && h('div', { class: 'banner error' }, `読み込めないデータが${broken.length}件あります（削除・上書きはしていません）: ${broken.map(b => b.key).join(', ')}`),
      guideSection()));
}

// 対話形式の作成モード（wizard/ に独立）。ここでは、画面を渡して、完成したプロジェクトを受け取るだけ。
function openWizard() {
  state.view = 'wizard';
  startWizard(app, { onComplete: project => createAndOpen(project), onCancel: () => showList() });
}

async function createAndOpen(project) {
  try {
    await store.create(project);
    await openProject(project.id);
  } catch (error) { await showList(`作成に失敗しました: ${error.message}`); }
}
async function renameProject(p) {
  const name = prompt('プロジェクト名（1～80文字）', p.name);
  if (name === null) return;
  const trimmed = name.trim();
  if (!trimmed || Array.from(trimmed).length > LIMITS.projectName) { alert('プロジェクト名は1～80文字で入力してください。'); return; }
  const lock = await acquireEditLock(p.id);
  if (!lock) { alert('このプロジェクトは別のタブで編集中のため、名前を変更できません。'); return; }
  try {
    const latest = await store.load(p.id);
    await store.save({ ...latest, name: trimmed }, latest.revision);
  } catch (error) { alert(`保存に失敗しました: ${error.message}`); }
  lock.release();
  showList();
}
async function copyProject(p) {
  try { await store.create(duplicateProject(p)); await showList('複製しました。'); } catch (error) { await showList(`複製に失敗しました: ${error.message}`); }
}
async function deleteProject(p) {
  if (!confirm(`「${p.name}」を削除します。元に戻せません（必要なら先にJSONで退避してください）。\n削除しますか？`)) return;
  const lock = await acquireEditLock(p.id);
  if (!lock) { alert('このプロジェクトは別のタブで編集中のため、削除できません。'); return; }
  await store.remove(p.id);
  lock.release();
  showList('削除しました。');
}
function exportAll(projects) {
  download(`くるみチャットボット_backup_${yyyymmdd()}.json`, exportBackupJson(projects), 'application/json');
}

async function importFile(file) {
  if (!file) return;
  if (file.size > LIMITS.bulkJsonBytes) { alert('取り込めませんでした: ファイルサイズが上限（8MiB）を超えています。\n既存のデータは変更されていません。'); return; }
  await importText(await file.text());
}

async function importText(text) {
  try {
    const parsed = parseImportText(text); // 全件を先に検証
    const items = parsed.map(reidentify);
    const summary = items.map(p => `・${p.name}（ノード${p.bot.nodes.length}個）`).join('\n');
    if (!confirm(`次の${items.length}件を新しいプロジェクトとして追加します。既存のデータは上書きしません。\n\n${summary}\n\n取り込みますか？`)) return;
    const done = [];
    for (const item of items) {
      try { await store.create(item); done.push(item.name); } catch (error) {
        await showList(`取り込みを中断しました。成功 ${done.length}件、失敗: 「${item.name}」（${error.message}）。既存のプロジェクトは維持されています。`);
        return;
      }
    }
    await showList(`${done.length}件を取り込みました。`);
  } catch (error) {
    alert(`取り込めませんでした: ${error instanceof ImportError ? error.message : '予期しないエラーが発生しました。'}\n既存のデータは変更されていません。`);
  }
}

// =====================================================================
// 一覧画面: 「AIチャットで簡単にチャットボットを作る方法」
// =====================================================================
const GUIDE_STEPS = [
  ['プロンプトをコピー', 'お店に近い業種を下から選んで、「コピー」を押します。'],
  ['AIに貼り付けて送信', 'ChatGPT や Gemini などに貼り付けて、【　】の中をお店の情報に書き換えて送ります。', 'お客様の個人情報や社外秘の情報は入力しないでください。'],
  ['出てきたJSONを取り込む', 'AIが出したJSON（コードの部分）をコピーして、下の欄に貼り付け、「取り込む」を押します。ファイルでもらったときは、上の「JSONを取り込む」から。'],
  ['仕上げて確認', '「編集」で自由に直せます。「要確認」と書かれた所や、金額・営業時間は、ご自身で必ず確認してくださいね。']
];

const INDUSTRY_GROUPS = [
  ['all', 'すべて（12業種）', null],
  ['store', '店舗・サロン・教室', ['cafe', 'salon', 'clinic', 'school', 'hotel']],
  ['consult', '相談・不動産・工事', ['realestate', 'reform', 'professional']],
  ['business', 'EC・法人・IT・その他', ['shop', 'btob', 'it', 'general']]
];

const kurumiSays = (text, compact = false) => h('div', { class: 'kurumi-says' + (compact ? ' compact' : '') },
  h('img', { class: 'kurumi-img', src: 'images/kurumi.png', alt: compact ? '' : 'くるみ', height: compact ? 64 : 104 }),
  h('p', { class: 'kurumi-bubble' }, text));

function guideSection() {
  const copyButton = (industry, label = 'コピー') => {
    const button = h('button', { class: 'primary small' }, label);
    button.addEventListener('click', async () => {
      const text = buildPrompt(industry);
      const card = button.closest('.prompt-card');
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = 'コピーしました';
        card?.classList.add('copied');
      } catch {
        const area = card.querySelector('textarea');
        area.closest('details').open = true;
        area.focus(); area.select();
        button.textContent = '下の文章をコピーしてください';
      }
      setTimeout(() => { button.textContent = label; card?.classList.remove('copied'); }, 2500);
    });
    return button;
  };
  const cards = INDUSTRIES.map(industry => h('div', { class: 'prompt-card', 'data-industry': industry.id },
    h('div', { class: 'nm' }, industry.name),
    h('div', { class: 'ds' }, industry.desc),
    h('div', {}, copyButton(industry)),
    h('details', {}, h('summary', {}, '中身を見る'), h('textarea', { readonly: true, rows: 9, 'aria-label': industry.name + 'のプロンプト', value: buildPrompt(industry) }))));
  const filterBar = h('div', { class: 'filter-bar', role: 'group', 'aria-label': '業種の絞り込み' });
  const applyFilter = groupId => {
    const ids = INDUSTRY_GROUPS.find(([id]) => id === groupId)?.[2];
    for (const btn of filterBar.children) btn.setAttribute('aria-pressed', String(btn.dataset.group === groupId));
    for (const card of cards) card.hidden = Boolean(ids && !ids.includes(card.dataset.industry));
  };
  for (const [id, label] of INDUSTRY_GROUPS) {
    filterBar.append(h('button', { type: 'button', class: 'small', 'data-group': id, 'aria-pressed': String(id === 'all'), onclick: () => applyFilter(id) }, label));
  }
  const paste = h('textarea', { class: 'guide-paste', rows: 5, placeholder: 'ここに、AIが出したJSONを貼り付けます（.jsonファイルのドラッグ＆ドロップも可）', 'aria-label': 'AIが出力したJSONを貼り付ける欄' });
  paste.addEventListener('dragover', e => { e.preventDefault(); paste.classList.add('drag-over'); });
  paste.addEventListener('dragleave', () => paste.classList.remove('drag-over'));
  paste.addEventListener('drop', async e => {
    paste.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    e.preventDefault();
    if (file.size > LIMITS.bulkJsonBytes) { alert('ファイルサイズが上限（8MiB）を超えています。'); return; }
    paste.value = await file.text();
  });
  return h('section', { class: 'guide', 'aria-labelledby': 'guide-title' },
    h('hr', { class: 'sep' }),
    h('h2', { id: 'guide-title' }, 'AIチャットで簡単にチャットボットを作る方法'),
    kurumiSays('くるみがご案内します。ChatGPT や Gemini などのAIチャットにお願いするだけで、チャットボットのたたき台ができます。'),
    h('ol', { class: 'steps' }, GUIDE_STEPS.map(([title, text, note], i) => h('li', { class: 'step' },
      h('div', {}, h('span', { class: 'step-no' }, String(i + 1)), h('span', { class: 'step-title' }, title)),
      h('p', {}, text), note && h('p', { class: 'step-note' }, note)))),
    h('h3', {}, 'ステップ1：業種に合うプロンプトを選ぶ'),
    filterBar,
    h('div', { class: 'prompt-grid' }, cards),
    h('h3', {}, 'ステップ3：AIが出したJSONを取り込む'),
    paste,
    h('div', { class: 'row wrap', style: 'margin-top:8px' },
      h('button', { class: 'primary', onclick: () => { if (!paste.value.trim()) { alert('JSONを貼り付けてください。'); return; } importText(extractJsonText(paste.value)); } }, '取り込む'),
      h('span', { class: 'muted' }, '説明文やコードブロックの囲みが付いていても、そのまま貼り付けて大丈夫です。')));
}

// =====================================================================
// 編集画面
// =====================================================================
async function openProject(id) {
  const project = await store.load(id);
  if (!project) { await showList('プロジェクトが見つかりません。'); return; }
  const lock = await acquireEditLock(id);
  state.project = project;
  state.lock = lock;
  state.readOnly = !lock;
  state.selectedId = project.bot.start;
  state.dirty = false;
  state.saveStatus = 'saved';
  state.tab = 'flow';
  state.lastGoodConfig = null;
  state.previewReady = false;
  // 位置が未指定のノードがある（サンプル、位置を含まないJSON、AIが作ったJSONなど）ときは、開いた直後に自動整列する
  const needsLayout = project.bot.nodes.some(node => !project.editor.nodePositions[node.id]);
  await fetchRuntime();
  renderEditor();
  if (needsLayout) autoLayout();
}

async function leaveProject() {
  if (state.dirty || state.saveStatus === 'failed') {
    const ok = await saveNow();
    if (!ok && !confirm('保存に失敗しています。このまま移動すると、未保存の変更が失われる可能性があります。\n（先にJSONで退避できます）\n移動しますか？')) return false;
  }
  if (state.lock) state.lock.release();
  state.lock = null; state.project = null; state.readOnly = false;
  return true;
}

function renderEditor() {
  state.view = 'edit';
  clear(app);
  ui = {};
  const p = state.project;
  ui.name = h('input', { type: 'text', class: 'name-input', value: p.name, maxlength: LIMITS.projectName, 'aria-label': 'プロジェクト名', disabled: state.readOnly,
    oninput: e => { p.name = e.target.value; markDirty(); } });
  ui.status = h('span', { class: 'status saved', role: 'status' }, STATUS_TEXT.saved);
  ui.badge = h('span', { class: 'issue-badge', role: 'status', tabindex: '0',
    onclick: () => { if (state.issues.length) gotoIssue(state.issues[0]); },
    onkeydown: e => { if ((e.key === 'Enter' || e.key === ' ') && state.issues.length) { e.preventDefault(); gotoIssue(state.issues[0]); } } });
  ui.saveBanner = h('div', { class: 'banner error', hidden: true, role: 'alert' });
  ui.previewBtn = h('button', { 'aria-pressed': String(state.previewOpen), onclick: () => { state.previewOpen = !state.previewOpen; ui.previewBtn.setAttribute('aria-pressed', String(state.previewOpen)); renderBody(); } }, 'プレビュー');
  ui.tabs = h('div', { class: 'tabs', role: 'tablist' }, [['flow', 'フロー'], ['design', 'デザイン'], ['typing', '応答設定'], ['appearance', '出現設定']].map(([key, label]) =>
    h('button', { role: 'tab', 'aria-selected': String(state.tab === key), 'data-tab': key, onclick: () => { state.tab = key; for (const b of ui.tabs.children) b.setAttribute('aria-selected', String(b.dataset.tab === key)); renderBody(); } }, label)));
  ui.body = h('div', { class: 'workspace' });
  app.append(
    h('header', { class: 'topbar' }, brandIcon(),
      h('button', { onclick: () => showList() }, '← 一覧'),
      ui.name, ui.status,
      h('span', { class: 'grow' }), ui.badge,
      h('button', { onclick: saveNow, disabled: state.readOnly }, '保存'),
      ui.previewBtn,
      h('button', { class: 'primary', onclick: showExport }, iconLabel('ソース出力'))),
    ...(state.readOnly ? [h('div', { class: 'banner', role: 'alert' }, 'このプロジェクトは別のタブで編集中です。このタブでは閲覧とJSON出力のみ可能です。')] : []),
    ui.saveBanner, ui.tabs, ui.body);
  renderBody();
  refreshAll();
}

function renderBody() {
  clear(ui.body);
  // タブ切替で古いDOMを参照し続けないようリセットする
  Object.assign(ui, { flowCards: null, canvas: null, panel: null, form: null, nodeIssues: null, iframe: null });
  const editArea = h('fieldset', { class: 'edit-area', disabled: state.readOnly });
  if (state.tab === 'flow') {
    ui.canvas = buildCanvas();
    ui.panel = h('div', { class: 'col panel', 'aria-label': 'ノード編集' });
    editArea.append(ui.canvas.wrap, ui.panel);
    renderFlow();
    renderPanel();
  } else {
    ui.form = h('div', { class: 'col form' });
    editArea.append(ui.form);
    renderForm();
  }
  ui.body.append(editArea);
  if (state.previewOpen) ui.body.append(buildPreview());
  refreshAll();
}

// ---- 検証・更新の一括反映 ----
let previewTimer = null;
function refreshAll() {
  if (!state.project) return;
  state.issues = validateBot(state.project.bot);
  const errors = state.issues.filter(i => i.level === 'error').length;
  const warnings = state.issues.length - errors;
  if (ui.badge) {
    clear(ui.badge);
    ui.badge.append(h('span', { class: 'e' }, `エラー ${errors}`), ' / ', h('span', { class: 'w' }, `警告 ${warnings}`));
    ui.badge.classList.toggle('clickable', state.issues.length > 0);
    ui.badge.title = state.issues.length ? 'クリックして最初の項目へ移動' : 'エラー・警告はありません';
  }
  if (ui.contrastNote) updateContrastNote();
  if (ui.typingPreview) updateTypingPreview();
  for (const slot of document.querySelectorAll('.issue-slot')) {
    const field = slot.dataset.field;
    const nodeId = slot.dataset.node;
    const list = state.issues.filter(i => i.field === field && (nodeId ? i.nodeId === nodeId : !i.nodeId));
    slot.textContent = list.map(i => i.message).join(' ');
    slot.classList.toggle('warn', list.length > 0 && list.every(i => i.level === 'warning'));
  }
  if (ui.flowCards) updateCardStates();
  if (ui.nodeIssues) renderNodeIssues();
  clearTimeout(previewTimer);
  previewTimer = setTimeout(sendPreview, 150);
}

// =====================================================================
// フロー表示
// =====================================================================
const CARD_W = 220;
function buildCanvas() {
  const vp = state.project.editor.viewport;
  const layer = h('div', { class: 'canvas-layer' });
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const makeMarker = (id, color) => {
    const m = document.createElementNS(ns, 'marker');
    m.setAttribute('id', id); m.setAttribute('viewBox', '0 0 10 10');
    m.setAttribute('refX', '9'); m.setAttribute('refY', '5');
    m.setAttribute('markerWidth', '6'); m.setAttribute('markerHeight', '6');
    m.setAttribute('orient', 'auto');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M 0 1 L 10 5 L 0 9 z'); p.setAttribute('fill', color);
    m.append(p); return m;
  };
  const defs = document.createElementNS(ns, 'defs');
  defs.append(makeMarker('km-arrow', '#8a8a8a'), makeMarker('km-arrow-active', '#093353'));
  const linksGroup = document.createElementNS(ns, 'g');
  svg.append(defs, linksGroup);
  layer.append(svg);
  const wrap = h('div', { class: 'canvas-wrap', role: 'region', 'aria-label': '会話フロー（カードを選んで右の欄で編集できます。ドラッグで移動）' });
  const zoomBtn = h('button', { type: 'button', class: 'zoom-readout', title: '100%に戻す', 'aria-label': 'ズーム倍率（クリックで100%に戻す）' }, Math.round(vp.zoom * 100) + '%');
  const apply = () => {
    layer.style.transform = `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})`;
    zoomBtn.textContent = Math.round(vp.zoom * 100) + '%';
  };
  const zoomBy = (factor, cx, cy) => {
    const next = Math.min(2, Math.max(0.3, vp.zoom * factor));
    const k = next / vp.zoom;
    vp.x = cx - (cx - vp.x) * k; vp.y = cy - (cy - vp.y) * k; vp.zoom = next;
    apply(); persistView();
  };
  const center = () => { const r = wrap.getBoundingClientRect(); return [r.width / 2, r.height / 2]; };
  zoomBtn.addEventListener('click', () => zoomBy(1 / vp.zoom, ...center()));
  wrap.append(
    h('div', { class: 'canvas-tools' },
      h('button', { class: 'small', title: '拡大', 'aria-label': '拡大', onclick: () => zoomBy(1.2, ...center()) }, '＋'),
      zoomBtn,
      h('button', { class: 'small', title: '縮小', 'aria-label': '縮小', onclick: () => zoomBy(1 / 1.2, ...center()) }, '－'),
      h('button', { class: 'small primary', onclick: addNodeFromList, title: 'ノードを追加' }, iconLabel('ノードを追加')),
      h('button', { class: 'small', onclick: fitView }, '全体表示'),
      h('button', { class: 'small', onclick: autoLayout, disabled: state.readOnly }, '自動整列')),
    h('div', { class: 'issue-slot canvas-note', 'data-field': 'start', role: 'status' }),
    layer,
    h('div', { class: 'canvas-legend', 'aria-hidden': 'true' },
      h('span', {}, h('span', { class: 'legend-dot start' }), '開始'),
      h('span', {}, h('span', { class: 'legend-dot unlinked' }), '未接続'),
      h('span', {}, '背景ドラッグ: 移動 / ホイール: ズーム / 選択肢をドラッグ: 接続')));
  wrap.addEventListener('wheel', e => { e.preventDefault(); const r = wrap.getBoundingClientRect(); zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  // 背景ドラッグでキャンバスを移動
  wrap.addEventListener('pointerdown', e => {
    if (e.target !== wrap && e.target !== layer && e.target !== svg) return;
    const start = { x: e.clientX, y: e.clientY, vx: vp.x, vy: vp.y };
    wrap.setPointerCapture(e.pointerId);
    wrap.classList.add('panning');
    const move = ev => { vp.x = start.vx + ev.clientX - start.x; vp.y = start.vy + ev.clientY - start.y; apply(); };
    const up = () => { wrap.classList.remove('panning'); wrap.removeEventListener('pointermove', move); wrap.removeEventListener('pointerup', up); persistView(); };
    wrap.addEventListener('pointermove', move); wrap.addEventListener('pointerup', up);
  });
  apply();
  return { wrap, layer, svg, linksGroup, apply, vp };
}
let viewTimer = null;
function persistView() { if (state.readOnly) return; clearTimeout(viewTimer); viewTimer = setTimeout(markDirty, 400); }

function renderFlow() {
  const { layer, svg } = ui.canvas;
  for (const old of layer.querySelectorAll('.flow-card')) old.remove();
  ui.flowCards = new Map();
  const pos = state.project.editor.nodePositions;
  for (const node of state.project.bot.nodes) {
    if (!pos[node.id]) pos[node.id] = { x: 0, y: 0 };
    const card = h('div', { class: 'flow-card', tabindex: '0', role: 'button', 'data-id': node.id });
    card.style.left = pos[node.id].x + 'px';
    card.style.top = pos[node.id].y + 'px';
    card.append(h('div', { class: 't' }), h('div', { class: 'm' }), h('div', { class: 'c' }), h('div', { class: 'b' }));
    card.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectNode(node.id); }
      if (!state.readOnly && e.altKey && e.key.startsWith('Arrow')) { // Alt+矢印でカードを移動（キーボード操作）
        e.preventDefault();
        const d = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[e.key];
        pos[node.id].x += d[0]; pos[node.id].y += d[1];
        card.style.left = pos[node.id].x + 'px'; card.style.top = pos[node.id].y + 'px';
        drawLinks(); markDirty();
      }
    });
    card.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const start = { x: e.clientX, y: e.clientY, px: pos[node.id].x, py: pos[node.id].y };
      let moved = false;
      card.setPointerCapture(e.pointerId);
      const move = ev => {
        if (state.readOnly) return;
        const dx = (ev.clientX - start.x) / ui.canvas.vp.zoom, dy = (ev.clientY - start.y) / ui.canvas.vp.zoom;
        if (!moved && Math.hypot(dx, dy) < 3) return;
        moved = true;
        pos[node.id].x = Math.round(start.px + dx); pos[node.id].y = Math.round(start.py + dy);
        card.style.left = pos[node.id].x + 'px'; card.style.top = pos[node.id].y + 'px';
        drawLinks();
      };
      const up = () => { card.removeEventListener('pointermove', move); card.removeEventListener('pointerup', up); if (moved) markDirty(); else selectNode(node.id); };
      card.addEventListener('pointermove', move); card.addEventListener('pointerup', up);
    });
    layer.append(card);
    ui.flowCards.set(node.id, card);
  }
  updateCardStates();
}

function updateCardStates() {
  const bot = state.project.bot;
  const problem = new Set(state.issues.filter(i => i.level === 'error' && i.nodeId).map(i => i.nodeId));
  const unreachable = new Set(state.issues.filter(i => i.code === 'unreachable').map(i => i.nodeId));
  for (const node of bot.nodes) {
    const card = ui.flowCards.get(node.id);
    if (!card) continue;
    card.classList.toggle('selected', node.id === state.selectedId);
    card.classList.toggle('start', node.id === bot.start);
    card.classList.toggle('problem', problem.has(node.id));
    card.classList.toggle('unreachable', unreachable.has(node.id));
    card.setAttribute('aria-pressed', String(node.id === state.selectedId));
    card.children[0].replaceChildren(h('img', { class: 'node-icon', src: 'images/icon.png', alt: '', width: 18, height: 18 }), node.name || '（名前なし）');
    card.children[1].textContent = node.message.map(bubblePlain).find(m => m.trim()) || '（回答文なし）';
    // 選択肢はカード内に行として表示し、行をドラッグして遷移先ノードへ接続する
    clear(card.children[2]);
    node.choices.forEach(choice => {
      const row = h('div', { class: 'choice-row' + (nodeById(choice.next) ? '' : ' unlinked'), 'data-choice': choice.id,
        title: 'ドラッグして遷移先のノードに接続' }, choice.label.trim() || '（ラベル未入力）');
      row.addEventListener('pointerdown', e => startConnect(e, node, choice, row));
      card.children[2].append(row);
    });
    clear(card.children[3]);
    if (node.id === bot.start) card.children[3].append(h('span', { class: 'tag' }, '開始'));
    if (problem.has(node.id)) card.children[3].append(h('span', { class: 'tag err' }, '要修正'));
  }
  drawLinks();
}

// 選択肢の行からドラッグして、離した位置にあるノードへ接続する
function startConnect(e, node, choice, row) {
  if (e.button !== 0) return;
  e.stopPropagation();
  e.preventDefault();
  if (state.readOnly) return;
  const { wrap, layer, svg, vp } = ui.canvas;
  const ns = 'http://www.w3.org/2000/svg';
  const pos = state.project.editor.nodePositions[node.id];
  const card = ui.flowCards.get(node.id);
  const x1 = pos.x + CARD_W, y1 = pos.y + row.offsetTop + row.offsetHeight / 2;
  const temp = document.createElementNS(ns, 'path');
  temp.setAttribute('class', 'link-path temp');
  svg.append(temp);
  row.setPointerCapture(e.pointerId);
  let moved = false;
  const toLayer = ev => { const r = wrap.getBoundingClientRect(); return [(ev.clientX - r.left - vp.x) / vp.zoom, (ev.clientY - r.top - vp.y) / vp.zoom]; };
  const move = ev => {
    moved = true;
    const [x2, y2] = toLayer(ev);
    const dx = Math.max(40, Math.abs(x2 - x1) / 2);
    temp.setAttribute('d', `M${x1} ${y1} C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`);
    const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.flow-card');
    for (const c of ui.flowCards.values()) c.classList.toggle('drop-target', c === over);
  };
  const up = ev => {
    row.removeEventListener('pointermove', move); row.removeEventListener('pointerup', up); row.removeEventListener('pointercancel', up);
    temp.remove();
    for (const c of ui.flowCards.values()) c.classList.remove('drop-target');
    const target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.flow-card');
    if (moved && target && target.dataset.id && target.dataset.id !== choice.next) { choice.next = target.dataset.id; markDirty(); if (state.selectedId === node.id) renderPanel(); }
    else if (!moved) selectNode(node.id);
    void layer; void card;
  };
  row.addEventListener('pointermove', move); row.addEventListener('pointerup', up); row.addEventListener('pointercancel', up);
}

// 折れ線の角を丸める（半径は線分の半分まで）
function roundedPolyline(pts, r) {
  let d = `M${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const l1 = Math.hypot(b.x - a.x, b.y - a.y), l2 = Math.hypot(c.x - b.x, c.y - b.y);
    if (!l1 || !l2) continue;
    const r1 = Math.min(r, l1 / 2), r2 = Math.min(r, l2 / 2);
    d += ` L${b.x - (b.x - a.x) / l1 * r1} ${b.y - (b.y - a.y) / l1 * r1} Q${b.x} ${b.y} ${b.x + (c.x - b.x) / l2 * r2} ${b.y + (c.y - b.y) / l2 * r2}`;
  }
  const last = pts[pts.length - 1];
  return d + ` L${last.x} ${last.y}`;
}

// 保存してある通り道が、いまの位置関係（始点・終点のカードの位置と遷移先）に合っているときだけ使う
function validRoute(choice, fromId) {
  const r = (state.project.editor.edgeRoutes || {})[choice.id];
  const pos = state.project.editor.nodePositions;
  const a = pos[fromId], b = pos[choice.next];
  if (!r || r.to !== choice.next || !a || !b) return null;
  return r.from.x === a.x && r.from.y === a.y && r.target.x === b.x && r.target.y === b.y ? r : null;
}

function drawLinks() {
  const { linksGroup } = ui.canvas;
  const pos = state.project.editor.nodePositions;
  const ns = 'http://www.w3.org/2000/svg';
  linksGroup.replaceChildren();
  const drawNodeLinks = (node, active) => {
    const from = ui.flowCards.get(node.id);
    if (!from) return;
    node.choices.forEach(choice => {
      const to = ui.flowCards.get(choice.next);
      const fp = pos[node.id];
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('class', 'link-path' + (to ? (active ? ' active' : '') : ' dangling'));
      const row = from.querySelector(`[data-choice="${choice.id}"]`);
      const x1 = fp.x + CARD_W, y1 = fp.y + (row ? row.offsetTop + row.offsetHeight / 2 : from.offsetHeight / 2);
      if (!to) { path.setAttribute('d', `M${x1} ${y1} h40`); }
      else if (choice.next === node.id) {
        path.setAttribute('d', `M${x1} ${y1} c60 -40 60 80 0 40`);
        path.setAttribute('marker-end', active ? 'url(#km-arrow-active)' : 'url(#km-arrow)');
      } else {
        const tp = pos[choice.next];
        const x2 = tp.x, y2 = tp.y + 18; // 接続先はカード見出しの高さ
        const route = validRoute(choice, node.id);
        if (route && route.kind === 'around') { // 戻る線: カードの上のレーンを通って戻る（角を丸めた折れ線）
          path.setAttribute('d', roundedPolyline([{ x: x1, y: y1 }, ...route.pts, { x: x2, y: y2 }], 10));
        } else if (route) { // 自動整列で求めた通り道: 各列のカードの手前〜先を水平に通り、列の隙間でだけ曲がる
          const pts = [{ x: x1, y: y1 }, ...route.pts, { x: x2, y: y2 }];
          let d = `M${x1} ${y1}`;
          for (let i = 1; i < pts.length; i++) {
            const a = pts[i - 1], b = pts[i];
            if (a.y === b.y && a.x < b.x && i > 1 && i < pts.length - 1 && (i % 2 === 0)) d += ` L${b.x} ${b.y}`; // 同じ列の中は直線
            else { const dx = Math.max(20, (b.x - a.x) / 2); d += ` C${a.x + dx} ${a.y} ${b.x - dx} ${b.y} ${b.x} ${b.y}`; }
          }
          path.setAttribute('d', d);
        } else {
          const dx = Math.max(40, Math.abs(x2 - x1) / 2);
          path.setAttribute('d', `M${x1} ${y1} C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`);
        }
        path.setAttribute('marker-end', active ? 'url(#km-arrow-active)' : 'url(#km-arrow)');
      }
      linksGroup.append(path);
    });
  };
  // 非選択ノードの線を先に描き、選択ノードの強調線を上に重ねる
  for (const node of state.project.bot.nodes) if (node.id !== state.selectedId) drawNodeLinks(node, false);
  const sel = nodeById(state.selectedId);
  if (sel) drawNodeLinks(sel, true);
}

function fitView() {
  const { wrap, vp, apply } = ui.canvas;
  const bot = state.project.bot;
  const pos = state.project.editor.nodePositions;
  const points = []; // 表示範囲に入れる点（カードの四隅と、有効な線の通り道）
  for (const node of bot.nodes) {
    const p = pos[node.id];
    if (p) points.push([p.x, p.y], [p.x + CARD_W, p.y + ((ui.flowCards && ui.flowCards.get(node.id)?.offsetHeight) || 120)]);
    for (const choice of node.choices) { const route = validRoute(choice, node.id); if (route) for (const q of route.pts) points.push([q.x, q.y]); }
  }
  if (!points.length) return;
  const minX = Math.min(...points.map(q => q[0])), maxX = Math.max(...points.map(q => q[0]));
  const minY = Math.min(...points.map(q => q[1])), maxY = Math.max(...points.map(q => q[1]));
  const r = wrap.getBoundingClientRect();
  vp.zoom = Math.min(1, Math.max(0.3, Math.min((r.width - 60) / (maxX - minX || 1), (r.height - 60) / (maxY - minY || 1))));
  vp.x = 30 - minX * vp.zoom; vp.y = 30 - minY * vp.zoom;
  apply(); persistView();
}

// ノードのつながりを分析して整列する（アルゴリズムは shared/layout.js）。実際のカードの高さと選択肢の行の位置を測って渡す。
function autoLayout() {
  const bot = state.project.bot;
  const pos = state.project.editor.nodePositions;
  const input = bot.nodes.map(node => {
    const card = ui.flowCards.get(node.id);
    return {
      id: node.id,
      choices: node.choices.map(c => ({ next: c.next })),
      height: card ? card.offsetHeight : 120,
      ports: node.choices.map(c => { const row = card && card.querySelector(`[data-choice="${c.id}"]`); return row ? row.offsetTop + row.offsetHeight / 2 : undefined; })
    };
  });
  const { positions, routes } = computeLayout(input, bot.start);
  for (const [id, p] of positions) pos[id] = p;
  // 長い線の通り道を保存する。始点・終点の位置と一緒に持ち、カードを動かして位置がずれたら使わない（従来の曲線に戻る）
  const edgeRoutes = {};
  for (const node of bot.nodes) node.choices.forEach((choice, idx) => {
    const pts = routes.get(`${node.id}|${idx}`);
    if (pts && pos[choice.next]) edgeRoutes[choice.id] = { to: choice.next, from: { ...pos[node.id] }, target: { ...pos[choice.next] }, kind: pts.kind, pts: pts.pts };
  });
  state.project.editor.edgeRoutes = edgeRoutes;
  renderFlow();
  fitView();
  markDirty();
}

// =====================================================================
// ノード編集
// =====================================================================
function selectNode(id, reveal = false) {
  state.selectedId = id;
  if (reveal && ui.canvas) { // 一覧から選んだノードを表示領域の中央へ
    const { wrap, vp, apply } = ui.canvas;
    const p = state.project.editor.nodePositions[id];
    const r = wrap.getBoundingClientRect();
    if (p) { vp.x = r.width / 2 - (p.x + CARD_W / 2) * vp.zoom; vp.y = r.height / 2 - (p.y + 40) * vp.zoom; apply(); }
  }
  if (ui.flowCards) updateCardStates();
  renderPanel();
}

function addNode(position) {
  const bot = state.project.bot;
  if (bot.nodes.length >= LIMITS.nodes) { alert(`ノード数の上限（${LIMITS.nodes}）に達しています。`); return null; }
  const node = createNode(`新しいノード ${bot.nodes.length + 1}`);
  bot.nodes.push(node);
  state.project.editor.nodePositions[node.id] = position;
  return node;
}
function addNodeFromList() {
  const pos = state.project.editor.nodePositions;
  const all = Object.values(pos);
  const node = addNode({ x: all.length ? Math.max(...all.map(p => p.x)) : 0, y: all.length ? Math.max(...all.map(p => p.y)) + 170 : 0 });
  if (!node) return;
  renderFlow(); selectNode(node.id, true); markDirty();
}

function removeNode(id) {
  const bot = state.project.bot;
  const node = nodeById(id);
  if (id === bot.start) { alert('開始ノードは削除できません。先に別のノードを開始点に設定してください。'); return; }
  const refs = [];
  for (const n of bot.nodes) n.choices.forEach(c => { if (c.next === id && n.id !== id) refs.push({ n, c }); });
  if (refs.length) {
    const list = refs.map(({ n, c }) => `・「${n.name}」の選択肢「${c.label}」`).join('\n');
    if (!confirm(`「${node.name}」は次の選択肢から参照されています。\n\n${list}\n\n「OK」で参照元の選択肢も削除して削除します。「キャンセル」で削除を中止します。`)) return;
    for (const { n, c } of refs) n.choices = n.choices.filter(x => x !== c);
  } else if (!confirm(`「${node.name}」を削除します。よろしいですか？`)) return;
  bot.nodes = bot.nodes.filter(n => n.id !== id);
  delete state.project.editor.nodePositions[id];
  state.selectedId = bot.start;
  renderFlow(); renderPanel(); markDirty();
}

// 入力欄。fieldKey は検証結果の field と対応し、検証一覧から該当箇所へ移動するために使う。
const textField = (label, value, onInput, { multiline = false, max, fieldKey, nodeId, type = 'text', hint = '' } = {}) => {
  const input = multiline
    ? h('textarea', { value, maxlength: max, rows: 3, 'data-field': fieldKey, oninput: e => onInput(e.target.value) })
    : h('input', { type, value, maxlength: max, 'data-field': fieldKey, oninput: e => onInput(e.target.value) });
  return h('label', { class: 'field' }, label, hint && h('span', { class: 'hint' }, ' ' + hint), input,
    h('div', { class: 'issue-slot', 'data-field': fieldKey, 'data-node': nodeId, role: 'status' }));
};

// ---- 簡易リッチテキスト編集（太字・文字サイズ・文字へのリンク） ----
// モデルは runs（{text, bold?, size?, href?}）。HTMLは保存せず、編集欄のDOMから許可した属性だけを読み取る。
const SIZE_EM = { small: '.85em', large: '1.25em' };
function renderRuns(root, runs) {
  for (const run of runs) {
    const frag = document.createDocumentFragment();
    run.text.split('\n').forEach((line, i) => { if (i) frag.append(document.createElement('br')); if (line) frag.append(document.createTextNode(line)); });
    let node = frag;
    if (run.bold) { const b = document.createElement('b'); b.append(node); node = b; }
    if (run.size) { const s = document.createElement('span'); s.style.fontSize = SIZE_EM[run.size]; s.append(node); node = s; }
    if (run.href) { const a = document.createElement('a'); a.setAttribute('href', run.href); a.append(node); node = a; }
    root.append(node);
  }
}
function readRuns(root) {
  const base = parseFloat(getComputedStyle(root).fontSize) || 16;
  const runs = [];
  const push = (text, el) => {
    if (!text) return;
    const cs = getComputedStyle(el);
    const run = { text };
    if (parseInt(cs.fontWeight, 10) >= 600) run.bold = true;
    const ratio = parseFloat(cs.fontSize) / base;
    if (ratio < 0.95) run.size = 'small'; else if (ratio > 1.1) run.size = 'large';
    const a = el.closest('a[href]');
    if (a && root.contains(a)) run.href = a.getAttribute('href');
    const last = runs[runs.length - 1];
    if (last && !last.bold === !run.bold && last.size === run.size && last.href === run.href) last.text += text; else runs.push(run);
  };
  const walk = parent => {
    for (const child of parent.childNodes) {
      if (child.nodeType === 3) push(child.nodeValue.replace(/\u00a0/g, ' '), parent.nodeType === 1 ? parent : root);
      else if (child.nodeName === 'BR') push('\n', parent.nodeType === 1 ? parent : root);
      else if (child.nodeType === 1) {
        if (/^(DIV|P)$/.test(child.nodeName) && runs.length && !runs[runs.length - 1].text.endsWith('\n')) push('\n', child);
        walk(child);
      }
    }
  };
  walk(root);
  // 末尾の改行は意味を持たないため除く
  while (runs.length) {
    const last = runs[runs.length - 1];
    last.text = last.text.replace(/\n+$/, '');
    if (last.text === '') runs.pop(); else break;
  }
  return runs;
}
function richEditor(runs, label, fieldKey, onChange) {
  const editable = h('div', { class: 'rich', contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, 'data-field': fieldKey });
  renderRuns(editable, runs);
  const sync = () => onChange(readRuns(editable));
  const selectionInside = () => { const sel = getSelection(); return sel.rangeCount > 0 && editable.contains(sel.anchorNode); };
  const exec = (name, value) => { if (!selectionInside()) { editable.focus(); } document.execCommand(name, false, value); sync(); };
  editable.addEventListener('input', sync);
  editable.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); document.execCommand('insertLineBreak'); } });
  editable.addEventListener('paste', e => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); }); // 貼り付けは常にプレーンテキスト
  editable.addEventListener('drop', e => e.preventDefault());
  const tool = (text, title, fn) => h('button', { type: 'button', class: 'small', title, 'aria-label': title, onmousedown: e => e.preventDefault(), onclick: fn }, text); // 選択範囲を保つ
  const addLink = () => {
    const sel = getSelection();
    if (!selectionInside() || sel.isCollapsed) { alert('リンクを付ける文字を、編集欄の中で選択してください。'); return; }
    const saved = sel.getRangeAt(0).cloneRange();
    const url = prompt('リンク先のURL（http:// または https:// から入力）', 'https://');
    if (url === null) return;
    if (!parseHttpUrl(url.trim())) { alert('http(s) の絶対URLを入力してください（認証情報付き・2048文字超は不可）。'); return; }
    editable.focus();
    sel.removeAllRanges(); sel.addRange(saved);
    exec('createLink', url.trim());
  };
  return h('div', {},
    h('div', { class: 'rich-tools', role: 'toolbar', 'aria-label': `${label}の書式` },
      tool('B', '太字', () => exec('bold')),
      h('span', { class: 'rich-sep', 'aria-hidden': 'true' }),
      tool('小', '文字を小さく', () => exec('fontSize', '2')),
      tool('標準', '標準の大きさ', () => exec('fontSize', '3')),
      tool('大', '文字を大きく', () => exec('fontSize', '5')),
      h('span', { class: 'rich-sep', 'aria-hidden': 'true' }),
      tool('リンク', '選択した文字にリンクを設定', addLink),
      tool('解除', '選択した文字のリンクを解除', () => exec('unlink'))),
    editable,
    h('div', { class: 'rich-hint' }, '文字を選択して上の書式ボタンで装飾できます'));
}

function renderPanel() {
  clear(ui.panel);
  ui.nodeIssues = null;
  const bot = state.project.bot;
  const node = nodeById(state.selectedId);
  if (!node) { ui.panel.append(h('p', { class: 'muted' }, 'ノードを選択してください。')); return; }
  const changed = () => { markDirty(); };
  ui.nodeIssues = h('ul', { class: 'node-issues', hidden: true });
  const messages = h('div');
  const choices = h('div');
  const rebuildMessages = () => {
    clear(messages);
    node.message.forEach((text, i) => messages.append(h('div', { class: 'bubble' },
      h('div', { class: 'bubble-head' }, h('span', { class: 'grow' }, `吹き出し ${i + 1}`),
        h('button', { class: 'small', 'aria-label': '上へ', disabled: i === 0, onclick: () => { move(node.message, i, -1); rebuildMessages(); changed(); } }, '↑'),
        h('button', { class: 'small', 'aria-label': '下へ', disabled: i === node.message.length - 1, onclick: () => { move(node.message, i, 1); rebuildMessages(); changed(); } }, '↓'),
        h('button', { class: 'small danger', 'aria-label': '削除', onclick: () => { node.message.splice(i, 1); rebuildMessages(); changed(); } }, '削除')),
      richEditor(text, `回答文 ${i + 1}`, `message:${i}`, runs => { node.message[i] = runs; changed(); }),
      h('div', { class: 'issue-slot', 'data-field': `message:${i}`, 'data-node': node.id }))));
    messages.append(
      h('div', { class: 'issue-slot', 'data-field': 'message', 'data-node': node.id }),
      h('button', { class: 'small', disabled: node.message.length >= LIMITS.bubbles, onclick: () => { node.message.push([]); rebuildMessages(); changed(); [...messages.querySelectorAll('.bubble .rich')].pop()?.focus(); } }, '＋ 吹き出しを追加'));
  };
  const rebuildChoices = () => {
    clear(choices);
    node.choices.forEach((choice, i) => {
      const select = h('select', { 'aria-label': `選択肢 ${i + 1} の遷移先`, onchange: e => {
        if (e.target.value === '__new__') {
          const base = state.project.editor.nodePositions[node.id];
          const created = addNode({ x: base.x + 300, y: base.y + i * 150 });
          if (!created) { e.target.value = choice.next; return; }
          choice.next = created.id;
          renderFlow(); rebuildChoices(); changed();
        } else { choice.next = e.target.value; changed(); }
      } },
        h('option', { value: '', selected: !choice.next }, '（遷移先を選択）'),
        bot.nodes.map(n => h('option', { value: n.id, selected: n.id === choice.next }, n.name || '（名前なし）')),
        h('option', { value: '__new__' }, '＋ 新しいノードを作成して接続'));
      choices.append(h('div', { class: 'choice-item' + (nodeById(choice.next) ? '' : ' unlinked') },
        h('div', { class: 'choice-head' }, h('span', { class: 'grow' }, `選択肢 ${i + 1}`),
          !nodeById(choice.next) && h('span', { class: 'tag err' }, '未接続'),
          h('button', { class: 'small', 'aria-label': '上へ', disabled: i === 0, onclick: () => { move(node.choices, i, -1); rebuildChoices(); changed(); } }, '↑'),
          h('button', { class: 'small', 'aria-label': '下へ', disabled: i === node.choices.length - 1, onclick: () => { move(node.choices, i, 1); rebuildChoices(); changed(); } }, '↓'),
          h('button', { class: 'small danger', 'aria-label': '削除', onclick: () => { node.choices.splice(i, 1); rebuildChoices(); changed(); } }, '削除')),
        h('input', { type: 'text', value: choice.label, maxlength: LIMITS.choiceLabel, placeholder: 'ラベル', 'aria-label': `選択肢 ${i + 1} のラベル`, 'data-field': `choice:${i}`, oninput: e => { choice.label = e.target.value; changed(); } }),
        h('details', { class: 'dest', open: !nodeById(choice.next) }, h('summary', {}, '遷移先を変更'), h('div', { style: 'margin-top:4px' }, select)),
        h('div', { class: 'issue-slot', 'data-field': `choice:${i}`, 'data-node': node.id })));
    });
    if (node.choices.length === 0) choices.append(h('p', { class: 'empty-note' }, '選択肢がないため、この回答で会話が一区切りになります（終端ノード）。'));
    choices.append(
      h('div', { class: 'issue-slot', 'data-field': 'choices', 'data-node': node.id }),
      h('button', { class: 'small', disabled: node.choices.length >= LIMITS.choices, onclick: () => { node.choices.push({ id: newId('choice'), label: '', next: '' }); rebuildChoices(); changed(); [...choices.querySelectorAll('.choice-item input')].pop()?.focus(); } }, '＋ 選択肢を追加'));
  };
  rebuildMessages();
  rebuildChoices();

  ui.panel.append(
    h('div', { class: 'panel-head' },
      h('h3', {}, 'ノード編集'),
      h('span', { class: 'tag ' + (node.id === bot.start ? 'ok' : '') },
        node.id === bot.start ? '開始ノード' : (node.choices.length ? `選択肢 ${node.choices.length}個` : '終端ノード'))),
    ui.nodeIssues,
    textField('管理用ノード名（訪問者には表示されません）', node.name, v => { node.name = v; changed(); }, { max: LIMITS.nodeName, fieldKey: 'name', nodeId: node.id }),
    h('hr', { class: 'sep' }),
    h('div', { class: 'field', style: 'font-size:13px' }, '回答文（吹き出し）', messages),
    h('hr', { class: 'sep' }),
    h('div', { class: 'field', style: 'font-size:13px' }, '選択肢（クイック返信）', choices),
    h('hr', { class: 'sep' }),
    h('div', { class: 'row wrap' },
      h('button', { 'data-field': 'start', disabled: node.id === bot.start, onclick: () => { bot.start = node.id; renderPanel(); changed(); } }, node.id === bot.start ? '開始ノードです' : 'このノードを開始点にする'),
      h('button', { onclick: () => { const copy = duplicateNode(state.project, node.id); if (copy) { renderFlow(); selectNode(copy.id, true); changed(); } }, disabled: bot.nodes.length >= LIMITS.nodes }, '複製'),
      h('button', { class: 'danger', onclick: () => removeNode(node.id) }, '削除')));
  refreshAll();
}
function move(arr, i, d) { const [x] = arr.splice(i, 1); arr.splice(i + d, 0, x); }

function renderNodeIssues() {
  const list = state.issues.filter(i => i.nodeId === state.selectedId);
  clear(ui.nodeIssues);
  ui.nodeIssues.hidden = !list.length;
  for (const i of list) ui.nodeIssues.append(h('li', { class: i.level === 'error' ? 'e' : '' }, (i.level === 'error' ? 'エラー: ' : '警告: ') + i.message));
}

// =====================================================================
// デザイン・応答設定
// =====================================================================
function colorField(label, key) {
  const bot = state.project.bot;
  const text = h('input', { type: 'text', value: bot[key], maxlength: 7, 'data-field': `setting:${key}`, 'aria-label': `${label}（#RRGGBB）`, style: 'width:120px' });
  const picker = h('input', { type: 'color', value: /^#[0-9a-fA-F]{6}$/.test(bot[key]) ? bot[key] : '#000000', 'aria-label': `${label}のカラーピッカー`, style: 'width:48px;padding:0;height:32px' });
  text.addEventListener('input', () => { bot[key] = text.value; if (/^#[0-9a-fA-F]{6}$/.test(text.value)) picker.value = text.value; markDirty(); });
  picker.addEventListener('input', () => { bot[key] = picker.value; text.value = picker.value; markDirty(); });
  return h('div', { class: 'field' }, label, h('div', { class: 'row', style: 'margin-top:3px' }, picker, text), h('div', { class: 'issue-slot', 'data-field': `setting:${key}` }));
}
function numberField(label, key, min, max, { group = 'typing', unit = 'ms', hint = '' } = {}) {
  const target = group === 'typing' ? state.project.bot.typing : state.project.bot.appearance;
  const input = h('input', { type: 'number', min, max, step: 1, value: target[key], 'data-field': `${group}:${key}`, style: 'width:140px',
    oninput: e => { target[key] = e.target.value === '' ? NaN : Number(e.target.value); markDirty(); } });
  return h('label', { class: 'field' }, label, h('span', { class: 'hint' }, ` （${min}～${max}${unit}）${hint}`), h('div', {}, input), h('div', { class: 'issue-slot', 'data-field': `${group}:${key}` }));
}
function animationField(label, key) {
  const ap = state.project.bot.appearance;
  return h('label', { class: 'field' }, label,
    h('select', { 'data-field': `appearance:${key}`, style: 'width:220px;display:block', onchange: e => { ap[key] = e.target.value; markDirty(); } },
      ANIMATIONS.map(([id, name]) => h('option', { value: id, selected: ap[key] === id }, name))),
    h('div', { class: 'issue-slot', 'data-field': `appearance:${key}` }));
}
const COLOR_PRESETS = [
  { name: 'さわやかブルー', primary: '#0077a8', text: '#ffffff', accent: '#f3f5f7' },
  { name: 'くるみネイビー', primary: '#093353', text: '#ffffff', accent: '#f6efdc' },
  { name: 'フォレスト', primary: '#1b6b46', text: '#ffffff', accent: '#f2f7f4' },
  { name: 'ウォームコーラル', primary: '#c84b31', text: '#ffffff', accent: '#fdf5f2' },
  { name: 'シックグレー', primary: '#343d46', text: '#ffffff', accent: '#f4f4f4' },
  { name: 'やさしい砂色', primary: '#eae0c7', text: '#1f2a30', accent: '#f7f5f0' }
];
function updateContrastNote() {
  if (!ui.contrastNote || !state.project) return;
  const bot = state.project.bot;
  const hex = /^#[0-9a-fA-F]{6}$/;
  if (!hex.test(bot.primaryColor) || !hex.test(bot.primaryTextColor)) { ui.contrastNote.hidden = true; return; }
  const r = contrastRatio(bot.primaryColor, bot.primaryTextColor);
  ui.contrastNote.hidden = false;
  ui.contrastNote.className = 'contrast-note ' + (r >= 4.5 ? 'ok' : 'warn');
  ui.contrastNote.textContent = `メイン色 × 文字色のコントラスト比: ${r.toFixed(1)}（${r >= 4.5 ? '読みやすい配色です' : '4.5以上をおすすめします'}）`;
}
function updateTypingPreview() {
  if (!ui.typingPreview || !state.project) return;
  const t = state.project.bot.typing;
  if (![t.minDelay, t.perCharacter, t.maxDelay].every(v => Number.isFinite(v) && v >= 0)) { ui.typingPreview.textContent = ''; return; }
  const calc = len => (Math.min(t.maxDelay, t.minDelay + len * t.perCharacter) / 1000).toFixed(2);
  ui.typingPreview.textContent = `表示の目安：10文字の吹き出し → 約 ${calc(10)}秒 ／ 40文字 → 約 ${calc(40)}秒`;
}
function renderForm() {
  const bot = state.project.bot;
  clear(ui.form);
  ui.contrastNote = null;
  ui.typingPreview = null;
  if (state.tab === 'design') {
    const applyPreset = preset => {
      bot.primaryColor = preset.primary; bot.primaryTextColor = preset.text; bot.accentColor = preset.accent;
      renderForm(); markDirty();
    };
    ui.contrastNote = h('div', { class: 'contrast-note ok', role: 'status' });
    ui.form.append(
      h('h2', {}, 'デザイン'),
      kurumiSays('チャットの色や文字、アイコンの形・表示位置など、訪問者に見えるデザインを整える画面です。右のプレビューで見た目を確かめながら調整できます。', true),
      h('h3', {}, 'テキスト'),
      textField('チャットタイトル', bot.title, v => { bot.title = v; markDirty(); }, { max: LIMITS.title, fieldKey: 'setting:title' }),
      textField('サブタイトル', bot.subtitle, v => { bot.subtitle = v; markDirty(); }, { max: LIMITS.subtitle, fieldKey: 'setting:subtitle', hint: '（空欄の場合は表示されません）' }),
      textField('起動ボタンの読み上げラベル', bot.launcherLabel, v => { bot.launcherLabel = v; markDirty(); }, { max: LIMITS.launcherLabel, fieldKey: 'setting:launcherLabel', hint: '（ボタン上には表示されません）' }),
      h('label', { class: 'field' }, 'フォント', h('span', { class: 'hint' }, ' （閲覧者の端末にあるフォントで表示します。端末により見え方が異なる場合があります）'),
        h('select', { 'data-field': 'setting:fontFamily', style: 'width:260px;display:block', onchange: e => { bot.fontFamily = e.target.value; markDirty(); } },
          FONTS.map(([id, name]) => h('option', { value: id, selected: bot.fontFamily === id }, name))),
        h('div', { class: 'issue-slot', 'data-field': 'setting:fontFamily' })),
      h('hr', { class: 'sep' }),
      h('h3', {}, '色'),
      h('div', { class: 'muted', style: 'font-size:12px;margin-bottom:4px' }, 'おすすめの配色（ワンクリックで反映）'),
      h('div', { class: 'preset-list' }, COLOR_PRESETS.map(preset => {
        const active = bot.primaryColor.toLowerCase() === preset.primary && bot.primaryTextColor.toLowerCase() === preset.text && bot.accentColor.toLowerCase() === preset.accent;
        return h('button', { type: 'button', class: 'preset-chip' + (active ? ' active' : ''), onclick: () => applyPreset(preset) },
          h('span', { class: 'preset-swatch', style: `background:${preset.primary}` }), preset.name);
      })),
      ui.contrastNote,
      h('div', { class: 'color-grid' },
        colorField('メインカラー', 'primaryColor'),
        colorField('メイン部分の文字色', 'primaryTextColor'),
        colorField('ボット吹き出し色', 'accentColor')),
      h('hr', { class: 'sep' }),
      h('h3', {}, 'チャットアイコン・配置'),
      h('label', { class: 'field' }, '表示位置',
        h('select', { 'data-field': 'setting:position', style: 'width:200px;display:block', onchange: e => { bot.position = e.target.value; markDirty(); } },
          h('option', { value: 'right', selected: bot.position === 'right' }, '右下'), h('option', { value: 'left', selected: bot.position === 'left' }, '左下')),
        h('div', { class: 'issue-slot', 'data-field': 'setting:position' })),
      h('label', { class: 'field' }, 'チャットアイコンの形',
        h('select', { 'data-field': 'setting:launcherShape', style: 'width:200px;display:block', onchange: e => { bot.launcherShape = e.target.value; markDirty(); } },
          h('option', { value: 'square', selected: bot.launcherShape !== 'round' }, '四角'), h('option', { value: 'round', selected: bot.launcherShape === 'round' }, '丸')),
        h('div', { class: 'issue-slot', 'data-field': 'setting:launcherShape' })));
    updateContrastNote();
  } else if (state.tab === 'appearance') {
    const ap = bot.appearance;
    const teaserOffNote = h('p', { class: 'muted', style: 'font-size:12px;margin:0 0 8px', hidden: ap.teaserEnabled }, '※ 案内ボックスがオフのため、下の設定は訪問者には表示されません。');
    ui.form.append(
      h('h2', {}, '出現設定'),
      kurumiSays('訪問者がページを開いてから何秒後にアイコンや案内ボックスを出すか、表示する端末（PC・スマホ等）と合わせて管理する画面です。0秒ですぐ表示、プレビューの「出現を再生」で動きを確認できます。', true),
      h('h3', {}, 'チャットアイコン（起動ボタン）'),
      numberField('表示するまでの秒数', 'launcherDelay', 0, LIMITS.delaySeconds, { group: 'appearance', unit: '秒' }),
      animationField('出現アニメーション', 'launcherAnimation'),
      h('hr', { class: 'sep' }),
      h('h3', {}, '案内ボックス（最初の案内と選択肢）'),
      h('p', { class: 'muted' }, 'チャットアイコンの上に、開始ノードの回答文と選択肢を白いボックスで表示します。選択肢を押すと、チャットが開いてその分岐へ進みます。'),
      h('label', { class: 'field' }, h('input', { type: 'checkbox', checked: ap.teaserEnabled, 'data-field': 'appearance:teaserEnabled', onchange: e => { ap.teaserEnabled = e.target.checked; teaserOffNote.hidden = ap.teaserEnabled; markDirty(); } }), ' 案内ボックスを表示する',
        h('div', { class: 'issue-slot', 'data-field': 'appearance:teaserEnabled' })),
      teaserOffNote,
      numberField('表示するまでの秒数', 'teaserDelay', 0, LIMITS.delaySeconds, { group: 'appearance', unit: '秒', hint: ' ※チャットアイコンより先には表示されません' }),
      animationField('出現アニメーション', 'teaserAnimation'),
      h('hr', { class: 'sep' }),
      h('h3', {}, '表示する端末'),
      h('p', { class: 'muted' }, 'チェックを外した端末では、チャットアイコン・案内ボックス・チャットを表示しません（画面幅で判定し、ウィンドウの大きさを変えると切り替わります）。'),
      ...[['pc', 'PC（画面幅 1025px 以上）'], ['tablet', 'タブレット（768px〜1024px）'], ['mobile', 'モバイル（767px 以下）']].map(([key, label]) =>
        h('label', { class: 'field', style: 'font-weight:400' }, h('input', { type: 'checkbox', checked: ap.launcherDevices[key], 'data-field': key === 'pc' ? 'appearance:launcherDevices' : null, onchange: e => { ap.launcherDevices[key] = e.target.checked; markDirty(); } }), ' ' + label)),
      h('div', { class: 'issue-slot', 'data-field': 'appearance:launcherDevices' }));
  } else {
    ui.typingPreview = h('div', { class: 'typing-preview', role: 'status' });
    ui.form.append(
      h('h2', {}, '応答設定'),
      kurumiSays('ボットが返答するまでの「入力中…」の待ち時間を調整する画面です。文字数に応じて少し間を空けると、自然な会話らしくなります。', true),
      h('p', { class: 'muted' }, '計算式：最小待ち時間 ＋ 文字数 × 1文字の加算時間（最大待ち時間で上限）'),
      numberField('最小待ち時間', 'minDelay', 0, 10000),
      numberField('1文字の加算時間', 'perCharacter', 0, 200),
      numberField('最大待ち時間', 'maxDelay', 0, 30000),
      ui.typingPreview);
    updateTypingPreview();
  }
}

// =====================================================================
// プレビュー
// =====================================================================
function buildPreview() {
  ui.previewMsg = h('div', { class: 'banner', hidden: true, role: 'status' });
  ui.iframe = h('iframe', { src: 'preview.html', title: 'チャットボットのプレビュー' });
  state.previewReady = false;
  ui.stage = h('div', { class: 'preview-stage' }, ui.iframe);
  ui.frameWrap = h('div', { class: 'preview-frame-wrap' }, ui.stage);
  new ResizeObserver(fitPreview).observe(ui.frameWrap);
  const deviceButton = (key, label) => h('button', { class: 'small', 'data-device': key, 'aria-pressed': String(state.previewDevice === key), onclick: () => setPreviewDevice(key) }, label);
  return h('div', { class: 'col preview' },
    h('div', { class: 'preview-tools' },
      h('div', { class: 'preview-devices', role: 'group', 'aria-label': 'プレビュー幅' },
        deviceButton('pc', 'PC'), deviceButton('tablet', 'タブレット'), deviceButton('sp', 'スマホ')),
      h('button', { class: 'small', onclick: replayPreview }, '出現を再生'),
      h('label', {}, h('input', { type: 'checkbox', checked: state.instant, onchange: e => { state.instant = e.target.checked; sendPreview(); } }), ' 確認モード（待ち時間を省略・出力には影響しません）')),
    ui.previewMsg, ui.frameWrap);
}
// プレビュー幅: PC 1280px / タブレット 820px / スマホ 375px。表示領域に収まるよう縮小して表示する
const PREVIEW_WIDTH = { pc: 1280, tablet: 820, sp: 375 };
function fitPreview() {
  if (!ui.frameWrap || !ui.stage || !ui.iframe) return;
  const width = PREVIEW_WIDTH[state.previewDevice];
  const availW = ui.frameWrap.clientWidth - 20, availH = ui.frameWrap.clientHeight - 20;
  if (availW <= 0 || availH <= 0) return;
  const scale = Math.min(1, availW / width);
  ui.stage.style.width = Math.round(width * scale) + 'px';
  ui.stage.style.height = availH + 'px';
  ui.iframe.style.width = width + 'px';
  ui.iframe.style.height = Math.round(availH / scale) + 'px';
  ui.iframe.style.transform = `scale(${scale})`;
}
function setPreviewDevice(key) {
  state.previewDevice = key;
  for (const b of ui.frameWrap.parentElement.querySelectorAll('[data-device]')) b.setAttribute('aria-pressed', String(b.dataset.device === key));
  fitPreview();
}
window.addEventListener('message', event => {
  if (event.origin !== window.location.origin || !ui.iframe || event.source !== ui.iframe.contentWindow) return;
  if (event.data && event.data.type === 'kurumi-chatbot:ready') { state.previewReady = true; state.lastGoodConfig = null; sendPreview(true); }
});
function replayPreview() {
  if (ui.iframe && state.previewReady) ui.iframe.contentWindow.postMessage({ type: 'kurumi-chatbot:replay' }, window.location.origin);
}
function sendPreview(force = false) {
  if (!ui.iframe || !state.project || !state.previewReady) return;
  const errors = state.issues.filter(i => i.level === 'error');
  if (errors.length) {
    ui.previewMsg.hidden = false;
    ui.previewMsg.className = 'banner error';
    ui.previewMsg.textContent = `エラーが${errors.length}件あるため、最新の変更はプレビューに未反映です（直前の有効な状態を表示中）。例: ${errors[0].message}`;
    return;
  }
  ui.previewMsg.hidden = true;
  const config = toConfig(state.project.bot);
  ui.iframe.contentWindow.postMessage({ type: 'kurumi-chatbot:config', config, options: { instant: state.instant } }, window.location.origin);
  void force;
}

// =====================================================================
// 出力画面
// =====================================================================
// ---- 設置の手順（やさしい言葉のステップ）と、サービス別の参考画面 ----
const INSTALL_STEPS = [
  ['コードをコピー', '上の「ソースをコピー」を押します。'],
  ['コードを入れる場所を開く', 'サイトの編集画面で、HTMLやコードを入れられる部品を追加します。場所はサービスごとに違うので、下の「サービス別」を見てください。'],
  ['貼り付けて、公開する', 'その部品にコードを貼り付けて、サイトを保存・公開します。'],
  ['表示を確かめる', 'PCとスマホで、アイコンが出るか、選択肢を押せるか、閉じられるかを見てみましょう。']
];
const CMS_GUIDES = [
  { id: 'studio', name: 'Studio', image: 'images/cms-studio.png', alt: 'Studioの編集画面。左の「追加」メニューの「基本」にある「埋め込み」の「Blank」が赤枠で示されている',
    steps: ['左のメニューの「追加」を開き、「基本」を選びます。', '「埋め込み」の中の「Blank」を、ページに追加します。', '追加した部品に、コピーしたコードを貼り付けます。'] },
  { id: 'jimdo', name: 'Jimdo', image: 'images/cms-jimdo.png', alt: 'Jimdoのコンテンツ追加メニュー。「その他コンテンツ」の「ウィジェット / HTML」が赤枠で示されている',
    steps: ['ページに、コンテンツを追加します。', '「その他コンテンツ」の中の「ウィジェット / HTML」を選びます。', '表示された入力欄に、コピーしたコードを貼り付けます。'] },
  { id: 'wix', name: 'Wix', image: 'images/cms-wix.png', alt: 'Wixの追加メニュー。左の「</>」から開く「埋め込み」の「埋め込みコード」が赤枠で示されている',
    steps: ['左のメニューの「</>」（埋め込み）を開きます。', '「埋め込みコード」を選んで、ページに追加します。', '「HTMLコード」を入れる欄に、コピーしたコードを貼り付けます。'] }
];

function installGuide() {
  return h('section', { class: 'install' },
    h('h2', {}, 'サイトに設置する手順'),
    kurumiSays('むずかしくありません。4つのステップで終わります。', true),
    h('ol', { class: 'steps' }, INSTALL_STEPS.map(([title, text], i) => h('li', { class: 'step' },
      h('div', {}, h('span', { class: 'step-no' }, String(i + 1)), h('span', { class: 'step-title' }, title)),
      h('p', {}, text)))),
    h('p', { class: 'muted' }, '内容を直したあとは、もう一度コードを出力して、前のコードと入れ替えてください（サイトには自動で反映されません）。'),
    h('h3', { class: 'install-sub' }, 'サービス別：コードを入れる場所（参考）'),
    h('p', { class: 'muted' }, 'よく使われるサービスの画面です。赤い枠の場所を使います。画像を押すと大きく開きます。'),
    h('div', { class: 'cms-grid' }, CMS_GUIDES.map(cms => h('section', { class: 'cms-card', 'data-cms': cms.id },
      h('h3', {}, cms.name + 'の場合'),
      h('ol', {}, cms.steps.map(text => h('li', {}, text))),
      h('a', { href: cms.image, target: '_blank', rel: 'noopener noreferrer', 'aria-label': cms.name + 'の参考画面を大きく開く（新しいタブ）' },
        h('img', { src: cms.image, alt: cms.alt, loading: 'lazy' }))))),
    h('p', { class: 'muted' }, 'サービスの画面や名前は、更新で変わることがあります。見つからないときは、各サービスのヘルプで「HTML」「埋め込み」「コード」を探してみてください。'),
    h('div', { class: 'banner' }, 'ご注意：チャットの文章や設定は、サイトを見た人にも読める情報です。パスワードや、お客様の個人情報・社外秘の情報は入れないでください。サービスによっては、コードが動かないことがあります。'));
}

async function showExport() {
  const project = state.project;
  state.view = 'export';
  const snapshot = structuredClone(project); // 出力時点のスナップショット
  const issues = validateBot(snapshot.bot);
  const blocked = hasErrors(issues);
  const runtime = await fetchRuntime();
  let embed = '', demo = '';
  if (!blocked) { const config = toConfig(snapshot.bot); embed = buildEmbed(config, runtime); demo = buildDemo(config, runtime); }
  const unsaved = state.dirty || state.saveStatus === 'failed' || state.saveStatus === 'saving';
  const source = h('textarea', { class: 'source', readonly: true, 'aria-label': '埋め込みソース', value: embed });
  const copyMsg = h('span', { class: 'muted', role: 'status' });
  clear(app);
  ui = {};
  app.append(
    h('header', { class: 'topbar' }, brandIcon(),
      h('button', { onclick: () => { state.view = 'edit'; renderEditor(); } }, '← 編集に戻る'),
      h('h1', {}, `ソース出力：${snapshot.name}`)),
    h('main', { class: 'page' },
      unsaved && h('div', { class: 'banner error' }, '保存されていない変更を含む内容を出力しています。'),
      kurumiSays('ここでは、作ったチャットボットを、あなたのサイトに表示するための「コード」を出力できます。コピーして貼り付けるだけで設置できます。まずは、公開できる状態かをチェックしましょう。'),
      h('h2', {}, '検証結果'),
      issues.length === 0 ? h('div', { class: 'banner ok' }, 'エラー・警告はありません。そのままサイトへ設置できます。') :
        h('ul', { class: 'issue-list' }, issues.map(i => h('li', {}, h('button', { class: i.level === 'error' ? 'e' : 'w', onclick: () => gotoIssue(i) },
          (i.level === 'error' ? '【エラー】' : '【警告】') + i.message)))),
      blocked && h('div', { class: 'banner error' }, 'エラーを解消するとソースを出力できます。項目をクリックすると該当の編集箇所へ移動します。'),
      !blocked && h('section', { class: 'export-card' },
        h('h2', { style: 'margin-top:0' }, '埋め込みソース'),
        h('div', { class: 'row wrap', style: 'margin-bottom:8px' },
          (() => {
            const btn = h('button', { class: 'primary' }, 'ソースをコピー');
            btn.addEventListener('click', async () => {
              try {
                await navigator.clipboard.writeText(embed);
                copyMsg.textContent = 'コピーしました。';
                btn.textContent = 'コピーしました';
                setTimeout(() => { btn.textContent = 'ソースをコピー'; }, 2000);
              } catch {
                source.focus(); source.select();
                copyMsg.textContent = '自動コピーできませんでした。ソース欄を選択しました。Ctrl+C（macOSはCommand+C）でコピーしてください。';
              }
            });
            return btn;
          })(),
          h('button', { onclick: () => download('chatbot-embed.html', embed, 'text/html') }, 'chatbot-embed.html を保存'),
          h('button', { onclick: () => download('chatbot-demo.html', demo, 'text/html') }, '確認用 chatbot-demo.html を保存'),
          h('button', { onclick: () => download(`${safeFileName(snapshot.name)}.kurumi-chatbot.json`, exportProjectJson(snapshot), 'application/json') }, 'プロジェクトJSONを保存'),
          copyMsg),
        source,
        h('p', { class: 'muted', style: 'margin-bottom:0' }, `サイズ: ${(new TextEncoder().encode(embed).length / 1024).toFixed(1)}KiB`)),
      blocked && h('button', { onclick: () => download(`${safeFileName(snapshot.name)}.kurumi-chatbot.json`, exportProjectJson(snapshot), 'application/json') }, 'プロジェクトJSONを保存（バックアップ）'),
      installGuide()));
}

async function gotoIssue(issue) {
  state.view = 'edit';
  const field = issue.field || '';
  state.tab = field.startsWith('typing:') ? 'typing' : field.startsWith('appearance:') ? 'appearance' : (field.startsWith('setting:') ? 'design' : 'flow');
  if (issue.nodeId) state.selectedId = issue.nodeId;
  renderEditor();
  const target = issue.nodeId ? ui.panel.querySelector(`[data-field="${field}"]`) : ui.form?.querySelector(`[data-field="${field}"]`);
  (target || ui.name)?.focus?.();
}

// ---------- 起動 ----------
showList().catch(error => {
  clear(app);
  app.append(h('main', { class: 'page' }, h('div', { class: 'banner error' }, `起動に失敗しました: ${error.message}`)));
});
