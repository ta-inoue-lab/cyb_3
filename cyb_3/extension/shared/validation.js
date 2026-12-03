// フロー・設定の検証（エラーは出力不可、警告は確認の上で出力可）
import { LIMITS, ANIMATIONS, FONTS, DEFAULT_BOT, isSafeId } from './model.js';

const HEX = /^#[0-9a-fA-F]{6}$/;

export function parseHttpUrl(value) {
  if (typeof value !== 'string' || !value || value.length > LIMITS.url) return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const blank = text => typeof text !== 'string' || text.trim() === '';
const len = text => Array.from(text).length;

/**
 * @returns {{level:'error'|'warning', code:string, message:string, nodeId?:string, nodeName?:string, field?:string}[]}
 */
export function validateBot(bot) {
  const issues = [];
  const add = (level, code, message, extra = {}) => issues.push({ level, code, message, ...extra });
  const err = (code, message, extra) => add('error', code, message, extra);
  const warn = (code, message, extra) => add('warning', code, message, extra);

  // --- 設定 ---
  const text = (key, label, min, max) => {
    const v = bot[key];
    if (typeof v !== 'string' || len(v) < min || len(v) > max) err('setting', `${label}は${min === 0 ? '' : `${min}～`}${max}文字以内で入力してください。`, { field: `setting:${key}` });
  };
  text('title', 'チャットタイトル', 1, LIMITS.title);
  text('subtitle', 'サブタイトル', 0, LIMITS.subtitle);
  text('launcherLabel', '起動ボタンの読み上げラベル', 1, LIMITS.launcherLabel);
  for (const [key, label] of [['primaryColor', 'メインカラー'], ['primaryTextColor', 'メイン部分の文字色'], ['accentColor', 'ボット吹き出し色']]) {
    if (!HEX.test(bot[key] ?? '')) err('setting', `${label}は #RRGGBB 形式で指定してください。`, { field: `setting:${key}` });
  }
  if (!['right', 'left'].includes(bot.position)) err('setting', '表示位置は右下または左下を選択してください。', { field: 'setting:position' });
  if (!FONTS.some(([id]) => id === bot.fontFamily)) err('setting', 'チャットのフォントの指定が不正です。', { field: 'setting:fontFamily' });
  if (!['square', 'round'].includes(bot.launcherShape)) err('setting', 'チャットアイコンの形は角形または丸形を選択してください。', { field: 'setting:launcherShape' });
  const t = bot.typing || {};
  const int = (key, label, min, max) => {
    const v = t[key];
    if (!Number.isInteger(v) || v < min || v > max) { err('setting', `${label}は${min}～${max}の整数で指定してください。`, { field: `typing:${key}` }); return false; }
    return true;
  };
  const okMin = int('minDelay', '最小待ち時間', 0, 10000);
  int('perCharacter', '1文字の加算時間', 0, 200);
  if (okMin) int('maxDelay', '最大待ち時間', t.minDelay, 30000);
  else if (!Number.isInteger(t.maxDelay) || t.maxDelay < 0 || t.maxDelay > 30000) err('setting', '最大待ち時間は最小待ち時間以上30000以下の整数で指定してください。', { field: 'typing:maxDelay' });

  // --- 出現設定 ---
  const ap = bot.appearance || DEFAULT_BOT.appearance;
  for (const [key, label] of [['launcherDelay', '起動ボタンの表示秒数'], ['teaserDelay', '案内ボックスの表示秒数']]) {
    if (!Number.isInteger(ap[key]) || ap[key] < 0 || ap[key] > LIMITS.delaySeconds) err('setting', `${label}は0～${LIMITS.delaySeconds}の整数（秒）で指定してください。`, { field: `appearance:${key}` });
  }
  for (const [key, label] of [['launcherAnimation', '起動ボタンのアニメーション'], ['teaserAnimation', '案内ボックスのアニメーション']]) {
    if (!ANIMATIONS.some(([id]) => id === ap[key])) err('setting', `${label}の指定が不正です。`, { field: `appearance:${key}` });
  }
  const dev = ap.launcherDevices;
  if (!dev || typeof dev !== 'object' || ['pc', 'tablet', 'mobile'].some(k => typeof dev[k] !== 'boolean')) err('setting', '端末別の表示設定が不正です。', { field: 'appearance:launcherDevices' });
  else if (!dev.pc && !dev.tablet && !dev.mobile) warn('devices', 'すべての端末で非表示になっているため、チャットは表示されません。', { field: 'appearance:launcherDevices' });
  if (typeof ap.teaserEnabled !== 'boolean') err('setting', '案内ボックスの表示設定が不正です。', { field: 'appearance:teaserEnabled' });
  else if (ap.teaserEnabled && Number.isInteger(ap.teaserDelay) && Number.isInteger(ap.launcherDelay) && ap.teaserDelay < ap.launcherDelay) {
    warn('appearance', '案内ボックスは起動ボタンの表示後に出現します（案内ボックスの秒数が起動ボタンより短いため、起動ボタンと同時に表示されます）。', { field: 'appearance:teaserDelay' });
  }

  // --- ノード ---
  const nodes = Array.isArray(bot.nodes) ? bot.nodes : [];
  if (!Array.isArray(bot.nodes)) err('structure', 'ノード一覧の形式が不正です。');
  if (nodes.length > LIMITS.nodes) err('limit', `ノード数が上限（${LIMITS.nodes}）を超えています。`);
  const seen = new Set();
  const ids = new Set();
  for (const n of nodes) {
    if (!isSafeId(n.id)) err('structure', `ノードIDが不正です（${n.name ?? '不明'}）。`, { nodeId: n.id, nodeName: n.name });
    if (seen.has(n.id)) err('duplicate-id', `ノードIDが重複しています: ${n.name}`, { nodeId: n.id, nodeName: n.name });
    seen.add(n.id);
    ids.add(n.id);
  }
  if (!bot.start || !ids.has(bot.start)) err('start', '開始ノードが未設定、または存在しません。', { field: 'start' });

  for (const n of nodes) {
    const at = extra => ({ nodeId: n.id, nodeName: n.name, ...extra });
    if (!Array.isArray(n.message) || n.message.length === 0) {
      err('message', `「${n.name}」に回答文がありません。`, at({ field: 'message' }));
    } else {
      if (n.message.length > LIMITS.bubbles) err('limit', `「${n.name}」の吹き出しが上限（${LIMITS.bubbles}）を超えています。`, at({ field: 'message' }));
      n.message.forEach((m, i) => {
        const field = `message:${i}`;
        if (!Array.isArray(m)) { err('structure', `「${n.name}」の回答文${i + 1}の形式が不正です。`, at({ field })); return; }
        const plain = m.map(r => r.text).join('');
        if (blank(plain)) err('message', `「${n.name}」の回答文${i + 1}が空です。`, at({ field }));
        else if (len(plain) > LIMITS.bubbleChars) err('limit', `「${n.name}」の回答文${i + 1}が${LIMITS.bubbleChars}文字を超えています。`, at({ field }));
        if (m.length > LIMITS.runs) err('limit', `「${n.name}」の回答文${i + 1}の書式の区切りが多すぎます（上限${LIMITS.runs}）。書式を整理してください。`, at({ field }));
        // 文字に設定したリンクは http(s) の絶対URLのみ許可する
        if (m.some(r => r.href !== undefined && !parseHttpUrl(r.href))) {
          err('link-url', `「${n.name}」の回答文${i + 1}に、http(s) の絶対URL（2048文字以内、認証情報なし）ではないリンクがあります。`, at({ field }));
        }
      });
    }
    const choices = Array.isArray(n.choices) ? n.choices : [];
    if (!Array.isArray(n.choices)) err('structure', `「${n.name}」の選択肢の形式が不正です。`, at());
    if (choices.length > LIMITS.choices) err('limit', `「${n.name}」の選択肢が上限（${LIMITS.choices}）を超えています。`, at({ field: 'choices' }));
    const labels = new Map();
    choices.forEach((c, i) => {
      const field = `choice:${i}`;
      if (blank(c.label)) err('choice-label', `「${n.name}」の選択肢${i + 1}のラベルが空です。`, at({ field }));
      else if (len(c.label) > LIMITS.choiceLabel) err('limit', `「${n.name}」の選択肢${i + 1}のラベルが${LIMITS.choiceLabel}文字を超えています。`, at({ field }));
      if (!c.next) err('choice-next', `「${n.name}」の選択肢${i + 1}の遷移先が未設定です。`, at({ field }));
      else if (!ids.has(c.next)) err('choice-next', `「${n.name}」の選択肢${i + 1}の遷移先が存在しません。`, at({ field }));
      else if (c.next === n.id) warn('self-link', `「${n.name}」の選択肢${i + 1}が自分自身へ接続しています。意図したフローか確認してください。`, at({ field }));
      if (!blank(c.label)) labels.set(c.label.trim(), (labels.get(c.label.trim()) || 0) + 1);
    });
    for (const [label, count] of labels) {
      if (count > 1) warn('duplicate-label', `「${n.name}」に同じ選択肢ラベル「${label}」が${count}個あります。区別できるラベルを推奨します。`, at({ field: 'choices' }));
    }
  }

  // --- 警告: 到達可能性・循環・配色 ---
  if (ids.has(bot.start)) {
    const byId = new Map(nodes.map(n => [n.id, n]));
    const reach = reachableIds(bot);
    for (const n of nodes) {
      if (!reach.has(n.id)) warn('unreachable', `「${n.name}」は開始点から到達できません。接続または削除を検討してください（出力には含まれません）。`, { nodeId: n.id, nodeName: n.name });
    }
    const loop = findCycle(bot, byId);
    if (loop) warn('cycle', `「${byId.get(loop).name}」を含む循環があります。意図したフローか確認してください。`, { nodeId: loop, nodeName: byId.get(loop).name });
  }
  if (HEX.test(bot.primaryColor ?? '') && HEX.test(bot.primaryTextColor ?? '') && contrastRatio(bot.primaryColor, bot.primaryTextColor) < 4.5) {
    warn('contrast', 'メインカラーとその文字色のコントラスト比が4.5未満です。読みづらい可能性があります。', { field: 'setting:primaryTextColor' });
  }
  if (HEX.test(bot.accentColor ?? '') && contrastRatio(bot.accentColor, '#333333') < 4.5) {
    warn('contrast', 'ボット吹き出し色と本文色（#333333）のコントラスト比が4.5未満です。', { field: 'setting:accentColor' });
  }
  return issues;
}

export function reachableIds(bot) {
  const byId = new Map(bot.nodes.map(n => [n.id, n]));
  const seen = new Set();
  const stack = byId.has(bot.start) ? [bot.start] : [];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const c of byId.get(id)?.choices || []) if (byId.has(c.next)) stack.push(c.next);
  }
  return seen;
}

// 自己接続を除く循環を1つ検出し、そのノードIDを返す。
function findCycle(bot, byId) {
  const state = new Map();
  let found = null;
  const visit = id => {
    state.set(id, 1);
    for (const c of byId.get(id).choices || []) {
      if (found || c.next === id || !byId.has(c.next)) continue;
      const s = state.get(c.next);
      if (s === 1) { found = c.next; return; }
      if (!s) visit(c.next);
    }
    state.set(id, 2);
  };
  if (byId.has(bot.start)) visit(bot.start);
  return found;
}

export const hasErrors = issues => issues.some(i => i.level === 'error');
