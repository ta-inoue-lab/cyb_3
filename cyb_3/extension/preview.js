// プレビュー専用ページ。親（編集画面）から設定JSONだけを受け取り、共通ランタイムで描画する。
// 受信時は送信元window・origin・種別・構造を検査し、文字列をコードとして実行しない。
(() => {
  'use strict';
  let bot = null;
  let flowKey = '';
  let options = { instant: false };
  let lastConfig = null;
  const note = document.getElementById('linkNote');
  let noteTimer = null;

  const isConfig = c => c && typeof c === 'object' && typeof c.start === 'string' && c.nodes && typeof c.nodes === 'object' && c.typing && typeof c.typing === 'object';

  function showLink(url) {
    note.textContent = '外部リンク（プレビューでは移動しません）: ' + url;
    note.hidden = false;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { note.hidden = true; }, 5000);
  }

  function mount(config, open) {
    if (bot) bot.destroy();
    lastConfig = config;
    bot = createChatbot(config, { instant: options.instant, onLink: showLink, open });
  }

  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.origin !== window.location.origin) return;
    const data = event.data;
    if (data && data.type === 'kurumi-chatbot:replay' && lastConfig) { mount(lastConfig, false); return; } // 出現タイミング・アニメーションの再生
    if (!data || data.type !== 'kurumi-chatbot:config' || !isConfig(data.config)) return;
    const config = data.config;
    const next = { instant: Boolean(data.options && data.options.instant) };
    // 会話フロー・開始点・応答時間・確認モードが変わったときだけ会話を作り直す。
    const key = JSON.stringify([config.start, config.nodes, config.typing, config.appearance, next.instant]);
    options = next;
    if (!bot || key !== flowKey) {
      const wasOpen = bot ? bot.isOpen() : false;
      flowKey = key;
      mount(config, wasOpen);
    } else {
      lastConfig = config;
      bot.updateTheme(config); // タイトル・色・位置は会話を維持したまま即時反映
    }
  });

  window.parent.postMessage({ type: 'kurumi-chatbot:ready' }, window.location.origin);
})();
