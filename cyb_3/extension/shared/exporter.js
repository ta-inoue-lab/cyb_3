// 編集データ → 実行用CONFIG → 埋め込みソース / デモHTML
import { reachableIds } from './validation.js';

// 吹き出しの出力形式: 書式なしは文字列、書式ありは [文字列 | {t, b?, s?, u?}] の配列
const isPlainRun = r => !r.bold && !r.size && !r.href;
function toBubble(runs) {
  if (runs.every(isPlainRun)) return runs.map(r => r.text).join('');
  return runs.map(r => (isPlainRun(r) ? r.text : { t: r.text, ...(r.bold ? { b: true } : {}), ...(r.size ? { s: r.size } : {}), ...(r.href ? { u: r.href } : {}) }));
}

// 編集データから、公開してよい項目だけを再構築する（管理用名・座標・選択肢IDは含めない）。
export function toConfig(bot) {
  const byId = new Map(bot.nodes.map(n => [n.id, n]));
  const reach = reachableIds(bot);
  const nodes = Object.create(null);
  for (const n of bot.nodes) {
    if (!reach.has(n.id)) continue;
    const out = { message: n.message.map(toBubble) };
    if (n.choices.length) out.choices = n.choices.map(c => ({ label: c.label, next: c.next }));
    nodes[n.id] = out;
  }
  return {
    title: bot.title,
    subtitle: bot.subtitle,
    launcherLabel: bot.launcherLabel,
    primaryColor: bot.primaryColor,
    primaryTextColor: bot.primaryTextColor,
    accentColor: bot.accentColor,
    position: bot.position,
    launcherShape: bot.launcherShape,
    fontFamily: bot.fontFamily,
    typing: { minDelay: bot.typing.minDelay, perCharacter: bot.typing.perCharacter, maxDelay: bot.typing.maxDelay },
    appearance: { ...bot.appearance, launcherDevices: { ...bot.appearance.launcherDevices } },
    start: bot.start,
    nodes
  };
}

// scriptタグ内でも壊れないようJSONを直列化する。
export function serializeForScript(value) {
  return JSON.stringify(value, null, 2)
    .replace(/</g, '\\u003C')
    .replace(/>/g, '\\u003E')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const GUIDE = `<!--
  くるみチャットボット埋め込みソース
  設置方法: このブロック全体を、設置先HTMLの </body> の直前、またはCMSのスクリプト設置欄に貼り付けてください。
  内容を変更したときは、くるみチャットボットで再出力し、既存のブロックを置き換えてください。
  注意: ここに含まれる回答文や設定は、サイトの訪問者にも見える公開情報です。APIキー等の秘密情報は入力しないでください。
-->`;

export function buildEmbed(config, runtimeSource) {
  return `${GUIDE}
<script>
(() => {
  'use strict';
  const CONFIG = ${serializeForScript(config).replace(/\n/g, '\n  ')};

${runtimeSource.trim().split('\n').map(line => (line ? '  ' + line : line)).join('\n')}

  const start = () => createChatbot(CONFIG);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
</script>
`;
}

const escapeHtmlText = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function buildDemo(config, runtimeSource) {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtmlText(config.title)} - 動作確認ページ</title>
</head>
<body>
<h1>チャットボット動作確認ページ</h1>
<p>画面の${config.position === 'left' ? '左下' : '右下'}の起動ボタンから動作を確認できます。</p>
${buildEmbed(config, runtimeSource)}</body>
</html>
`;
}
