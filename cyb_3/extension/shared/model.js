// データモデル・上限値・サンプル・インポート時の構造検証
export const FORMAT_PROJECT = 'kurumi-chatbot-project';
export const FORMAT_BACKUP = 'kurumi-chatbot-backup';
// 旧名称（ChattyBotter）で書き出したJSONの形式名。取り込み専用の互換用で、書き出しには使わない。
const LEGACY_FORMATS = { 'chattybotter-project': FORMAT_PROJECT, 'chattybotter-backup': FORMAT_BACKUP };
export const SCHEMA_VERSION = 2; // 2: 回答文をリッチテキスト（runs）化、ノードの外部リンクを廃止。1も読み込める

export const LIMITS = Object.freeze({
  nodes: 100,
  bubbles: 10,
  bubbleChars: 2000,
  runs: 100,
  choices: 10,
  choiceLabel: 100,
  url: 2048,
  projectName: 80,
  title: 80,
  subtitle: 120,
  launcherLabel: 80,
  nodeName: 80,
  delaySeconds: 600,
  singleJsonBytes: 1024 * 1024,
  bulkJsonBytes: 8 * 1024 * 1024,
  totalStorageBytes: 8 * 1024 * 1024
});

export const DEFAULT_BOT = Object.freeze({
  title: 'ご案内チャット',
  subtitle: '',
  launcherLabel: 'チャットで質問する',
  primaryColor: '#00a2dc',
  primaryTextColor: '#ffffff',
  accentColor: '#f3f3f2',
  position: 'right',
  launcherShape: 'square', // 'square' | 'round'
  fontFamily: 'default', // FONTS の id
  typing: Object.freeze({ minDelay: 650, perCharacter: 28, maxDelay: 3200 }),
  // 出現設定: 秒数は訪問（ページ表示）からの経過時間
  appearance: Object.freeze({ launcherDelay: 0, launcherAnimation: 'pop', teaserEnabled: true, teaserDelay: 3, teaserAnimation: 'slide', launcherDevices: Object.freeze({ pc: true, tablet: true, mobile: true }) })
});

// チャットのフォント。外部のWebフォントは読み込まず、閲覧者の端末にあるフォントを使う（実際の書体の指定は runtime.js）
export const FONTS = Object.freeze([
  ['default', '標準（端末のゴシック体）'], ['inherit', 'サイトのフォントを引き継ぐ'], ['gothic', 'ゴシック体'], ['mincho', '明朝体'], ['rounded', '丸ゴシック体']
]);

export const ANIMATIONS = Object.freeze([
  ['none', 'なし'], ['fade', 'フェードイン'], ['slide', '下からスライド'], ['pop', 'ポップ（拡大）'], ['bounce', 'バウンス']
]);

// ノードIDは出力時にオブジェクトのキーになるため、安全な文字だけを許可する。
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
export const isSafeId = id => typeof id === 'string' && ID_PATTERN.test(id) && id !== '__proto__';

export class ImportError extends Error {}

export function newId(prefix) {
  return `${prefix}_${crypto.randomUUID()}`;
}

const now = () => new Date().toISOString();

// ---- 吹き出し（簡易リッチテキスト） ----
// 吹き出し = run の配列。run = { text, bold?: true, size?: 'small' | 'large', href?: string }
// HTMLは保持せず、許可した属性だけを持つ（表示側も textContent と固定要素で組み立てる）。
export const RUN_SIZES = Object.freeze(['small', 'large']);
export const bubbleOf = text => (text === '' ? [] : [{ text }]);
export const bubblePlain = bubble => (Array.isArray(bubble) ? bubble.map(r => r.text).join('') : String(bubble ?? ''));

export function parseBubble(raw, label) {
  let runs;
  if (typeof raw === 'string') runs = bubbleOf(raw); // schemaVersion 1（文字列の吹き出し）
  else if (Array.isArray(raw)) {
    if (raw.length > LIMITS.runs) fail(`${label} の書式区間が上限（${LIMITS.runs}）を超えています。`);
    runs = raw.map((r, i) => {
      if (typeof r === 'string') return { text: r };
      if (!isObj(r)) fail(`${label} の書式区間${i + 1}が不正です。`);
      const run = { text: str(r.text, `${label} の本文`) };
      if (r.bold === true) run.bold = true;
      else if (r.bold !== undefined && r.bold !== false) fail(`${label} の太字指定が不正です。`);
      if (r.size !== undefined && r.size !== null) {
        if (!RUN_SIZES.includes(r.size)) fail(`${label} の文字サイズ指定が不正です。`);
        run.size = r.size;
      }
      if (r.href !== undefined && r.href !== null) run.href = str(r.href, `${label} のリンクURL`, LIMITS.url);
      return run;
    }).filter(run => run.text !== '');
  } else fail(`${label} の形式が不正です。`);
  if (Array.from(bubblePlain(runs)).length > LIMITS.bubbleChars) fail(`${label} が上限（${LIMITS.bubbleChars}文字）を超えています。`);
  return runs;
}

export function createNode(name = '新しいノード') {
  return { id: newId('node'), name, message: [[]], choices: [] };
}

export function createProject(name = '新しいボット') {
  const node = createNode('最初の案内');
  node.message = [bubbleOf('どのようなことをお知りになりたいですか？')];
  const t = now();
  return {
    id: newId('project'),
    name,
    revision: 1,
    createdAt: t,
    updatedAt: t,
    bot: { ...DEFAULT_BOT, typing: { ...DEFAULT_BOT.typing }, appearance: { ...DEFAULT_BOT.appearance, launcherDevices: { ...DEFAULT_BOT.appearance.launcherDevices } }, start: node.id, nodes: [node] },
    editor: { nodePositions: { [node.id]: { x: 0, y: 0 } }, viewport: { x: 40, y: 40, zoom: 1 }, edgeRoutes: {} }
  };
}

// 添付HTML相当のサンプル。キーはローカル名で、生成時にUUID付きIDへ置き換える。
const SAMPLE = [
  ['welcome', '最初の案内', ['ご不明な点はありますか？お気軽にお問い合わせください。', 'どのようなことをお知りになりたいですか？'],
    [['サービスについて', 'service'], ['料金について', 'price'], ['導入の流れ', 'steps'], ['よくある質問', 'faq']]],
  ['service', 'サービス概要', ['こちらはルールベースチャットボットのサンプルです。\nあらかじめ設定した選択肢に応じて、ご案内を切り替えます。'],
    [['何に使える？', 'usecases'], ['カスタマイズできる？', 'customize']]],
  ['usecases', '利用例', ['よくある質問への回答、サービスのご紹介、料金や導入手順のご案内に使えます。\nこの文章をご自身のサービス内容に置き換えてください。'],
    [['導入の流れを見る', 'steps']]],
  ['customize', 'カスタマイズ', ['チャット名・配色・表示位置・回答文・選択肢を変更できます。'], []],
  ['price', '料金案内', ['【料金案内のサンプル】\nこちらにプラン名、金額、対応範囲などを記載できます。'],
    [['導入の流れを見る', 'steps'], ['よくある質問を見る', 'faq']]],
  ['steps', '導入の流れ', ['① 回答文と選択肢を編集\n② サイトのHTMLにソースを貼り付け\n③ 表示と分岐を確認\n\nこのサンプルは、サーバーやAPIの設定なしで動作します。'], []],
  ['faq', 'よくある質問', ['ご確認になりたい項目を選んでください。'],
    [['AIは使っていますか？', 'ai'], ['回答や履歴は保存されますか？', 'privacy'], ['スマートフォンでも使える？', 'mobile']]],
  ['ai', 'AIの利用', ['AIは使っていません。\n設定したルールに沿って回答するため、決められたご案内を行えます。'], []],
  ['privacy', '履歴の扱い', ['このサンプルには、回答や会話履歴の保存・外部送信機能はありません。\n閉じて開き直すと会話は続きますが、ページを再読み込みするとリセットされます。'], []],
  ['mobile', 'スマートフォン', ['はい。画面の大きさに合わせて表示されます。\n右上の「閉じる」ボタンで、いつでも閉じられます。'], []]
];

export function createSampleProject(name = 'サンプル（サービス案内）') {
  const project = createProject(name);
  const idOf = new Map(SAMPLE.map(([key]) => [key, newId('node')]));
  const nodes = SAMPLE.map(([key, nodeName, message, choices]) => {
    const id = idOf.get(key);
    return { id, name: nodeName, message: message.map(bubbleOf), choices: choices.map(([label, next]) => ({ id: newId('choice'), label, next: idOf.get(next) })) };
  });
  project.bot.nodes = nodes;
  project.bot.start = idOf.get('welcome');
  project.editor.nodePositions = {}; // 位置は未指定。編集画面で開いたときに、自動整列（shared/layout.js）で決まる
  return project;
}

export function duplicateProject(source, name) {
  const copy = structuredClone(source);
  const t = now();
  copy.id = newId('project');
  copy.name = name ?? `${source.name} のコピー`;
  copy.revision = 1;
  copy.createdAt = t;
  copy.updatedAt = t;
  return copy;
}

export function duplicateNode(project, nodeId) {
  const source = project.bot.nodes.find(node => node.id === nodeId);
  if (!source) return null;
  const copy = structuredClone(source);
  copy.id = newId('node');
  copy.name = `${source.name} のコピー`;
  copy.choices.forEach(choice => { choice.id = newId('choice'); });
  project.bot.nodes.push(copy);
  const base = project.editor.nodePositions[source.id] || { x: 0, y: 0 };
  project.editor.nodePositions[copy.id] = { x: base.x + 40, y: base.y + 40 };
  return copy;
}

// ---- インポート時の構造検証（許可フィールドだけを再構築する） ----
const fail = message => { throw new ImportError(message); };
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v, label, max) => {
  if (typeof v !== 'string') fail(`${label} が文字列ではありません。`);
  if (max !== undefined && Array.from(v).length > max) fail(`${label} が上限（${max}文字）を超えています。`);
  return v;
};
const num = (v, label) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${label} が数値ではありません。`);
  return v;
};

// 自動整列が求めた長い線の通り道（表示の補助）。不正なものは取り込みを拒否せず捨てる。
function parseEdgeRoutes(editor) {
  const out = Object.create(null);
  const src = isObj(editor) && isObj(editor.edgeRoutes) ? editor.edgeRoutes : {};
  const pt = p => (isObj(p) && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null);
  for (const [key, r] of Object.entries(src)) {
    if (!isSafeId(key) || !isObj(r) || typeof r.to !== 'string' || !Array.isArray(r.pts) || r.pts.length > 400) continue;
    const from = pt(r.from), target = pt(r.target), pts = r.pts.map(pt);
    if (from && target && pts.every(Boolean)) out[key] = { to: r.to, from, target, kind: r.kind === 'around' ? 'around' : 'lane', pts };
  }
  return { ...out };
}

export function parseProject(raw) {
  if (!isObj(raw)) fail('プロジェクトの形式が不正です。');
  const bot = raw.bot;
  if (!isObj(bot)) fail('bot の形式が不正です。');
  // AIが作ったJSONなど、省略された項目は既定値で補う（idは省略時に新規発行）。形式が不正な値は拒否する。
  const projectId = raw.id === undefined ? newId('project') : raw.id;
  if (!isSafeId(projectId)) fail('プロジェクトIDが不正です。');
  if (!Array.isArray(bot.nodes)) fail('nodes が配列ではありません。');
  if (bot.nodes.length > LIMITS.nodes) fail(`ノード数が上限（${LIMITS.nodes}）を超えています。`);
  const typingSrc = bot.typing === undefined ? {} : bot.typing;
  if (!isObj(typingSrc)) fail('typing の形式が不正です。');
  const optStr = (v, def, label, max) => (v === undefined ? def : str(v, label, max));

  // 出現設定は後から追加した項目のため、未指定なら既定値を使う（旧データも読み込める）
  const ap = bot.appearance === undefined ? {} : bot.appearance;
  if (!isObj(ap)) fail('appearance の形式が不正です。');
  const D = DEFAULT_BOT.appearance;
  const pick = (key, check) => (ap[key] === undefined ? D[key] : check(ap[key]));
  const appearance = {
    launcherDelay: pick('launcherDelay', v => num(v, '起動ボタンの表示秒数')),
    launcherAnimation: pick('launcherAnimation', v => str(v, '起動ボタンのアニメーション')),
    teaserEnabled: pick('teaserEnabled', v => (typeof v === 'boolean' ? v : fail('案内ボックスの表示設定が不正です。'))),
    teaserDelay: pick('teaserDelay', v => num(v, '案内ボックスの表示秒数')),
    teaserAnimation: pick('teaserAnimation', v => str(v, '案内ボックスのアニメーション')),
    // 端末別の表示（PC / タブレット / モバイル）。未指定の端末は表示する
    launcherDevices: (() => {
      const src = ap.launcherDevices === undefined ? {} : ap.launcherDevices;
      if (!isObj(src)) fail('端末別の表示設定が不正です。');
      const out = {};
      for (const key of ['pc', 'tablet', 'mobile']) out[key] = src[key] === undefined ? true : (typeof src[key] === 'boolean' ? src[key] : fail('端末別の表示設定が不正です。'));
      return out;
    })()
  };

  const ids = new Set();
  const nodes = bot.nodes.map((n, i) => {
    const label = `ノード${i + 1}`;
    if (!isObj(n)) fail(`${label} の形式が不正です。`);
    if (!isSafeId(n.id)) fail(`${label} のIDが不正です。`);
    if (ids.has(n.id)) fail(`ノードIDが重複しています: ${n.id}`);
    ids.add(n.id);
    if (!Array.isArray(n.message) || n.message.length > LIMITS.bubbles) fail(`${label} の回答文が不正、または上限（${LIMITS.bubbles}）を超えています。`);
    if (n.choices === undefined) n.choices = []; // 選択肢なし（行き止まり）は省略可
    if (!Array.isArray(n.choices) || n.choices.length > LIMITS.choices) fail(`${label} の選択肢が不正、または上限（${LIMITS.choices}）を超えています。`);
    const message = n.message.map((m, j) => parseBubble(m, `${label} の回答${j + 1}`));
    // 廃止した「外部リンク」は、情報を失わないよう末尾の吹き出しのリンク付き文字へ移行する
    if (isObj(n.link) && typeof n.link.label === 'string' && typeof n.link.url === 'string' && n.link.label && n.link.url) {
      const run = { text: n.link.label, href: n.link.url };
      if (message.length < LIMITS.bubbles) message.push([run]);
      else message[message.length - 1].push({ text: '\n' }, run);
    }
    return {
      id: n.id,
      name: optStr(n.name, n.id, `${label} の名前`, LIMITS.nodeName),
      message,
      choices: n.choices.map((c, j) => {
        if (!isObj(c)) fail(`${label} の選択肢${j + 1}が不正です。`);
        return {
          id: isSafeId(c.id) ? c.id : newId('choice'),
          label: str(c.label, `${label} の選択肢${j + 1}のラベル`, LIMITS.choiceLabel),
          next: typeof c.next === 'string' ? c.next : ''
        };
      })
    };
  });

  const positions = Object.create(null);
  const srcPos = isObj(raw.editor) && isObj(raw.editor.nodePositions) ? raw.editor.nodePositions : {};
  for (const n of nodes) {
    const p = Object.prototype.hasOwnProperty.call(srcPos, n.id) ? srcPos[n.id] : null;
    if (isObj(p) && Number.isFinite(p.x) && Number.isFinite(p.y)) positions[n.id] = { x: p.x, y: p.y }; // 位置が無い・不正なノードは未指定（開いたときに自動整列）
  }
  const vp = isObj(raw.editor) && isObj(raw.editor.viewport) ? raw.editor.viewport : {};
  const viewport = { x: Number.isFinite(vp.x) ? vp.x : 40, y: Number.isFinite(vp.y) ? vp.y : 40, zoom: Number.isFinite(vp.zoom) && vp.zoom > 0.1 && vp.zoom < 4 ? vp.zoom : 1 };

  return {
    id: projectId,
    name: optStr(raw.name, 'AIで作成したチャットボット', 'プロジェクト名', LIMITS.projectName),
    revision: Number.isInteger(raw.revision) && raw.revision > 0 ? raw.revision : 1,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now(),
    bot: {
      title: optStr(bot.title, DEFAULT_BOT.title, 'タイトル', LIMITS.title),
      subtitle: optStr(bot.subtitle, DEFAULT_BOT.subtitle, 'サブタイトル', LIMITS.subtitle),
      launcherLabel: optStr(bot.launcherLabel, DEFAULT_BOT.launcherLabel, '起動ボタンのラベル', LIMITS.launcherLabel),
      primaryColor: optStr(bot.primaryColor, DEFAULT_BOT.primaryColor, 'メインカラー'),
      primaryTextColor: optStr(bot.primaryTextColor, DEFAULT_BOT.primaryTextColor, 'メイン文字色'),
      accentColor: optStr(bot.accentColor, DEFAULT_BOT.accentColor, '吹き出し色'),
      position: optStr(bot.position, DEFAULT_BOT.position, '表示位置'),
      fontFamily: bot.fontFamily === undefined ? DEFAULT_BOT.fontFamily : str(bot.fontFamily, 'チャットのフォント'),
      launcherShape: bot.launcherShape === undefined ? DEFAULT_BOT.launcherShape : str(bot.launcherShape, 'チャットアイコンの形'),
      typing: Object.fromEntries([['minDelay', '最小待ち時間'], ['perCharacter', '1文字の加算時間'], ['maxDelay', '最大待ち時間']].map(([k, label]) => [k, typingSrc[k] === undefined ? DEFAULT_BOT.typing[k] : num(typingSrc[k], label)])),
      appearance,
      start: typeof bot.start === 'string' ? bot.start : '',
      nodes
    },
    editor: { nodePositions: { ...positions }, viewport, edgeRoutes: parseEdgeRoutes(raw.editor) }
  };
}

const byteLength = text => new TextEncoder().encode(text).length;

// JSONテキストから取り込み候補を作る。1件でも不正なら全体を拒否する。
export function parseImportText(text) {
  const size = byteLength(text);
  if (size > LIMITS.bulkJsonBytes) fail('ファイルサイズが上限（8MiB）を超えています。');
  let data;
  try { data = JSON.parse(text); } catch { fail('JSONとして読み取れません。ファイルが破損している可能性があります。'); }
  if (!isObj(data)) fail('くるみチャットボットのファイルではありません。');
  if (!Number.isInteger(data.schemaVersion) || data.schemaVersion < 1) fail('schemaVersion が不正です。');
  if (data.schemaVersion > SCHEMA_VERSION) fail(`新しい形式（schemaVersion ${data.schemaVersion}）のため取り込めません。対応版のくるみチャットボットをご利用ください。`);
  const format = LEGACY_FORMATS[data.format] ?? data.format;
  if (format === FORMAT_PROJECT) {
    if (size > LIMITS.singleJsonBytes) fail('単体プロジェクトのサイズが上限（1MiB）を超えています。');
    return [parseProject(data.project)];
  }
  if (format === FORMAT_BACKUP) {
    if (!Array.isArray(data.projects) || !data.projects.length) fail('バックアップにプロジェクトが含まれていません。');
    const projects = data.projects.map(parseProject);
    if (new Set(projects.map(p => p.id)).size !== projects.length) fail('プロジェクトIDが重複しています。');
    return projects;
  }
  return fail('くるみチャットボットのファイルではありません。');
}

// 取り込み時は既存を上書きせず、新しいIDを付けて追加する。
export function reidentify(project) {
  const t = now();
  return { ...structuredClone(project), id: newId('project'), revision: 1, createdAt: t, updatedAt: t };
}

export function exportProjectJson(project) {
  return JSON.stringify({ format: FORMAT_PROJECT, schemaVersion: SCHEMA_VERSION, project }, null, 2);
}

export function exportBackupJson(projects) {
  return JSON.stringify({ format: FORMAT_BACKUP, schemaVersion: SCHEMA_VERSION, projects }, null, 2);
}

export function safeFileName(name, fallback = 'chatbot') {
  const cleaned = String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim().slice(0, 60);
  return cleaned || fallback;
}

export function yyyymmdd(date = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}`;
}

// AIチャットの回答をそのまま貼り付けても取り込めるよう、コードブロックの囲みや前後の説明文を除いてJSON部分だけを返す。
export function extractJsonText(text) {
  let t = String(text ?? '').trim();
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1].includes('{')) t = fenced[1].trim();
  const first = t.indexOf('{'), last = t.lastIndexOf('}');
  return first >= 0 && last > first ? t.slice(first, last + 1) : t;
}
