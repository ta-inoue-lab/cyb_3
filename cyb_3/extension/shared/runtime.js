/*
 * くるみチャットボットランタイム（プレビューと埋め込みソースで共通の原本）
 * 通常スクリプトとして読み込み、グローバル関数 createChatbot(CONFIG, options) を定義する。
 * 注意: この原本は埋め込みソースへ文字列として同梱されるため、
 *       「スクリプト終了タグ」や「HTMLコメント開始」に相当する文字列を書かないこと。
 */
function createChatbot(CONFIG, options) {
  'use strict';
  options = options || {};
  const HOST_ID = 'kurumi-chatbot-widget-v1';
  const MAX_VISITS = 1000;
  // 提供側が指定する固定のリンク先（利用者は変更できない）。http(s) の絶対URLを入れると「くるみチャットボット」にリンクが付く。
  // 空文字の間はリンクなし（文字のみ）で表示する。
  const POWERED_BY_URL = '';

  if (document.getElementById(HOST_ID)) {
    console.warn('[くるみチャットボット] すでにチャットボットが設置されているため、2個目は表示しません。');
    return null;
  }

  const nodes = CONFIG && CONFIG.nodes;
  const owns = key => typeof key === 'string' && nodes && Object.prototype.hasOwnProperty.call(nodes, key);
  const safeURL = value => {
    const url = new URL(value, document.baseURI);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('リンクはHTTP(S)のみ指定できます。');
    }
    return url.href;
  };
  const ANIMATIONS = ['none', 'fade', 'slide', 'pop', 'bounce'];
  const appearance = { launcherDelay: 0, launcherAnimation: 'pop', teaserEnabled: true, teaserDelay: 3, teaserAnimation: 'slide', ...(CONFIG && CONFIG.appearance) };
  const urlOk = value => { try { safeURL(value); return true; } catch { return false; } };
  // 吹き出し: 文字列、または [文字列 | { t, b?, s?, u? }] の配列
  const validRun = r => typeof r === 'string' || (r && typeof r === 'object' && typeof r.t === 'string'
    && (r.b === undefined || typeof r.b === 'boolean') && (r.s === undefined || r.s === 'small' || r.s === 'large')
    && (r.u === undefined || (typeof r.u === 'string' && urlOk(r.u))));
  const validBubble = b => typeof b === 'string' || (Array.isArray(b) && b.every(validRun));
  const plain = b => (typeof b === 'string' ? b : b.map(r => (typeof r === 'string' ? r : r.t)).join(''));
  const devices = { pc: true, tablet: true, mobile: true, ...(CONFIG && CONFIG.appearance && CONFIG.appearance.launcherDevices) };
  const typingSettings = { minDelay: 650, perCharacter: 28, maxDelay: 3200, ...(CONFIG && CONFIG.typing) };
  try {
    if (!CONFIG || typeof CONFIG !== 'object' || !nodes || typeof nodes !== 'object') throw new Error('設定が不正です。');
    if (!owns(CONFIG.start)) throw new Error('開始ノードが見つかりません。');
    for (const id of Object.keys(nodes)) {
      const node = nodes[id];
      const texts = Array.isArray(node.message) ? node.message : [node.message];
      if (!texts.length || !texts.every(validBubble)) throw new Error(id + ': message の形式を確認してください。');
      if (node.choices !== undefined && !Array.isArray(node.choices)) throw new Error(id + ': choices は配列で指定してください。');
      for (const choice of node.choices || []) {
        if (typeof choice.label !== 'string' || !owns(choice.next)) throw new Error(id + ': 選択肢または分岐先を確認してください。');
      }
    }
    if (!Object.values(typingSettings).every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0) || typingSettings.maxDelay < typingSettings.minDelay) {
      throw new Error('typing の待ち時間は0以上、maxDelay は minDelay 以上で指定してください。');
    }
    if (![appearance.launcherDelay, appearance.teaserDelay].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)) throw new Error('appearance の秒数は0以上の数値で指定してください。');
    for (const key of ['launcherAnimation', 'teaserAnimation']) if (!ANIMATIONS.includes(appearance[key])) appearance[key] = 'none';
  } catch (error) {
    console.error('[くるみチャットボット]', error.message);
    return null;
  }

  const host = document.createElement('div');
  host.id = HOST_ID;
  // Shadow DOM とホストのリセットで設置先のCSSから表示を分離する。
  for (const [key, value] of Object.entries({ all: 'initial', position: 'fixed', inset: '0', 'z-index': '2147483000', 'pointer-events': 'none', display: 'block' })) {
    host.style.setProperty(key, value, 'important');
  }
  const root = host.attachShadow({ mode: 'open' });
  const avatarSVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M12 3v3M10 3h4"/><rect x="5" y="6" width="14" height="13" rx="3" fill="#fff"/><path d="M2 10v5M22 10v5M9 15h6"/><circle cx="9" cy="11" r="1" fill="currentColor"/><circle cx="15" cy="11" r="1" fill="currentColor"/></svg>';
  root.innerHTML = `
    <style>
      :host{color-scheme:light}
      *{box-sizing:border-box}
      .km_widget{--km-primary:#00a2dc;--km-ink:#fff;--km-accent:#f3f3f2;--km-r:8px;--km-m:20px;--km-s:56px;--km-b:calc(var(--km-s) + var(--km-m) + 12px + env(safe-area-inset-bottom));font-size:13px;line-height:1.7;font-family:var(--km-font);color:#333;direction:ltr}
      button,a{-webkit-tap-highlight-color:transparent}
      button{font:inherit;cursor:pointer}
      :focus-visible{outline:3px solid #078494;outline-offset:3px}
      [hidden]{display:none!important}
      .km_launcher,.km_panel,.km_teaser{position:fixed;right:var(--km-m);pointer-events:auto}
      .km_left .km_launcher,.km_left .km_panel,.km_left .km_teaser{right:auto;left:var(--km-m)}
      .km_launcher{bottom:max(var(--km-m),env(safe-area-inset-bottom));display:grid;place-items:center;width:var(--km-s);height:var(--km-s);border:0;border-radius:var(--km-r);background:var(--km-primary);color:var(--km-ink);box-shadow:0 6px 20px #142c3e26;transition:transform .18s ease,box-shadow .18s ease}
      .km_launcher:hover{transform:translateY(-2px) scale(1.04);box-shadow:0 10px 24px #142c3e38}
      .km_launcher:active{transform:scale(.96)}
      .km_round .km_launcher{border-radius:50%}
      .km_launcher svg{width:27px;height:27px}
      .km_panel{bottom:var(--km-b);display:flex;flex-direction:column;width:min(340px,calc(100vw - 2*var(--km-m)));height:min(460px,calc(100vh - var(--km-b) - 24px));height:min(460px,calc(100dvh - var(--km-b) - 24px));overflow:hidden;background:#fff;border:1px solid #e5e5e5;border-radius:var(--km-r);box-shadow:0 8px 32px #142c3e20}
      .km_header{flex-shrink:0;display:flex;align-items:center;gap:10px;min-height:60px;padding:12px 14px;background:var(--km-primary);color:var(--km-ink)}
      .km_avatar{display:grid;place-items:center;flex-shrink:0;width:32px;height:32px;background:#eaf7fc;border:1px solid #d3eaf3;border-radius:var(--km-r);color:#267897}
      .km_avatar svg{width:24px;height:24px}
      .km_heading{flex:1;min-width:0}
      h2{margin:0;font-size:14px;font-weight:700;overflow-wrap:anywhere}
      .km_subtitle{margin:2px 0 0;font-size:11px;opacity:.85;overflow-wrap:anywhere}
      .km_close{flex-shrink:0;width:32px;height:32px;border:0;border-radius:var(--km-r);background:0 0;color:inherit;font-size:24px;font-weight:300;line-height:1;transition:background-color .14s ease}
      .km_close:hover{background:#ffffff22}
      .km_conversation{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:16px 12px;scrollbar-width:thin}
      .km_message-row{display:flex;align-items:flex-start;gap:9px;margin-bottom:9px;animation:km_msg .22s ease-out both}
      .km_message-row .km_avatar{width:25px;height:25px}
      .km_message-row .km_avatar svg{width:19px;height:19px}
      .km_continuation .km_avatar{visibility:hidden}
      .km_message-row.km_user{justify-content:flex-end;padding-left:34px}
      .km_message{width:fit-content;min-width:0;max-width:calc(100% - 34px);margin:0;padding:9px 12px;background:var(--km-accent);border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere}
      .km_message.km_user{max-width:100%;background:var(--km-primary);color:var(--km-ink)}
      .km_actions{display:flex;flex-wrap:wrap;gap:6px;padding:2px 0 0 34px}
      .km_actions:empty{display:none}
      .km_choice{max-width:100%;padding:5px 9px;background:#fff;border:1px solid #6a7479;border-radius:4px;color:#30393e;font-size:12px;line-height:1.6;text-align:left;overflow-wrap:anywhere;transition:background-color .14s ease,border-color .14s ease,transform .12s ease}
      .km_choice:hover{background:#f0f8fc;border-color:#0089bc;transform:translateY(-1px)}
      .km_choice:active{transform:none}
      .km_rb{font-weight:700}
      .km_rs-small{font-size:.85em}
      .km_rs-large{font-size:1.25em}
      .km_rich-link{color:#0a6f94;text-decoration:underline;overflow-wrap:anywhere}
      .km_message.km_user .km_rich-link{color:inherit}
      .km_end{margin:2px 0;color:#748087;font-size:11px}
      .km_typing .km_message{display:inline-flex;align-items:center;gap:9px;color:#6d767b;font-size:12px}
      .km_dots{display:inline-flex;gap:3px}
      .km_dots i{width:4px;height:4px;background:#88969e;border-radius:50%;animation:km_pulse 1.1s infinite ease-in-out}
      .km_dots i:nth-child(2){animation-delay:.15s}
      .km_dots i:nth-child(3){animation-delay:.3s}
      .km_footer{flex-shrink:0;padding:0 12px 12px}
      .km_tools{display:flex;justify-content:flex-end;gap:10px;padding:3px 0 7px}
      .km_tool{padding:3px 6px;border:0;border-radius:4px;background:0 0;color:#7a858b;font-size:10px;transition:background-color .14s ease,color .14s ease}
      .km_tool:hover:not(:disabled){background:#f2f4f5;color:#30393e}
      .km_tool:disabled{opacity:.4;cursor:default}
      .km_input-hint{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:36px;padding:6px 10px;border:1px solid #c6cbce;border-radius:var(--km-r);color:#8a949a;font-size:11px}
      .km_input-hint svg{width:16px;height:16px;flex-shrink:0}
      .km_powered{margin:0;color:#8a949a;font-size:11px;text-align:left}
      .km_powered a{color:inherit;text-decoration:underline}
      .km_teaser{bottom:var(--km-b);width:min(300px,calc(100vw - 2*var(--km-m)));padding:12px;background:#fff;border:1px solid #e5e5e5;border-radius:var(--km-r);box-shadow:0 8px 32px #142c3e26;color:#333;transition:box-shadow .18s ease}
      .km_teaser:hover{box-shadow:0 12px 36px #142c3e2e}
      .km_teaser-close{position:absolute;top:2px;right:2px;width:28px;height:28px;border:0;border-radius:var(--km-r);background:0 0;color:#6d767b;font-size:18px;line-height:1;transition:background-color .14s ease}
      .km_teaser-close:hover{background:#f0f2f3}
      .km_teaser-body{padding-right:18px;cursor:pointer;border-radius:4px;transition:background-color .14s ease}
      .km_teaser-body:hover{background:#f8fafb}
      .km_teaser-body p{margin:0 0 6px;white-space:pre-wrap;overflow-wrap:anywhere}
      .km_teaser-body p:last-child{margin:0}
      .km_teaser-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
      .km_anim-fade{animation:km_fade .5s ease both}
      .km_anim-slide{animation:km_slide .45s ease-out both}
      .km_anim-pop{animation:km_pop .45s cubic-bezier(.34,1.56,.64,1) both}
      .km_anim-bounce{animation:km_bounce .8s ease-out both}
      @keyframes km_msg{from{opacity:0;transform:translateY(6px)}}
      @keyframes km_pulse{0%,70%,100%{opacity:.35;transform:none}35%{opacity:1;transform:translateY(-2px)}}
      @keyframes km_fade{from{opacity:0}}
      @keyframes km_slide{from{opacity:0;transform:translateY(16px)}}
      @keyframes km_pop{from{opacity:0;transform:scale(.6)}}
      @keyframes km_bounce{0%{opacity:0;transform:translateY(24px)}50%{opacity:1;transform:translateY(-10px)}72%{transform:translateY(4px)}to{opacity:1;transform:none}}
      @media (prefers-reduced-motion:reduce){[class*=km_anim-],.km_message-row{animation:none}.km_dots i{animation:none;opacity:.7}}
      @media (max-width:480px){.km_widget{--km-m:12px;--km-s:52px}}
      @media (min-width:1025px){.km_hide-pc{display:none}}
      @media (min-width:768px) and (max-width:1024px){.km_hide-tablet{display:none}}
      @media (max-width:767px){.km_hide-mobile{display:none}}
    </style>
    <div class="km_widget">
      <section class="km_panel" id="km_panel" role="dialog" aria-modal="false" aria-labelledby="km_title" hidden>
        <header class="km_header">
          <span class="km_avatar" aria-hidden="true">${avatarSVG}</span>
          <div class="km_heading"><h2 id="km_title"></h2><p class="km_subtitle"></p></div>
          <button class="km_close" type="button" aria-label="チャットを閉じる">×</button>
        </header>
        <div class="km_conversation" role="region" aria-label="チャットの会話" tabindex="0">
          <div class="km_log" role="log" aria-label="会話履歴" aria-live="polite" aria-relevant="additions"></div>
          <div class="km_typing km_message-row km_bot" role="status" aria-live="polite" hidden>
            <span class="km_avatar" aria-hidden="true">${avatarSVG}</span>
            <p class="km_message"><span class="km_typing-label"></span><span class="km_dots" aria-hidden="true"><i></i><i></i><i></i></span></p>
          </div>
          <div class="km_actions" role="group" aria-label="回答の選択肢"></div>
        </div>
        <footer class="km_footer">
          <div class="km_tools"><button class="km_tool km_back" type="button">ひとつ戻る</button><button class="km_tool km_restart" type="button">最初から</button></div>
          <div class="km_input-hint"><span>選択肢からお選びください</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M20 11a8 8 0 0 1-8 8H7l-4 3V11a8.5 8.5 0 1 1 17 0Z"/></svg></div>
          <p class="km_powered">powered by <span class="km_powered-name">くるみチャットボット</span></p>
        </footer>
      </section>
      <section class="km_teaser" role="region" aria-label="チャットのご案内" hidden>
        <button class="km_teaser-close" type="button" aria-label="ご案内を閉じる">×</button>
        <div class="km_teaser-body" role="button" tabindex="0"></div>
        <div class="km_teaser-actions"></div>
      </section>
      <button class="km_launcher" type="button" aria-controls="km_panel" aria-expanded="false">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M20 11.5a8 8 0 0 1-8 8H5l-4 3 1.5-6A8.5 8.5 0 1 1 20 11.5Z" transform="translate(1 -1) scale(.95)"/><path d="M7 9h10M7 13h6"/></svg>
      </button>
    </div>`;

  const get = selector => root.querySelector(selector);
  const widget = get('.km_widget');
  const launcher = get('.km_launcher');
  const panel = get('.km_panel');
  const conversation = get('.km_conversation');
  const log = get('.km_log');
  const actions = get('.km_actions');
  const typing = get('.km_typing');
  const back = get('.km_back');
  const close = get('.km_close');
  const restart = get('.km_restart');
  const teaser = get('.km_teaser');
  const teaserBody = get('.km_teaser-body');
  const teaserActions = get('.km_teaser-actions');
  const teaserClose = get('.km_teaser-close');
  let launcherLabel = '';
  if (POWERED_BY_URL) {
    const name = get('.km_powered-name');
    const href = safeURL(POWERED_BY_URL);
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = name.textContent;
    if (typeof options.onLink === 'function') a.addEventListener('click', event => { event.preventDefault(); options.onLink(href); });
    name.replaceWith(a);
  }

  // フォントは許可した名前だけを受け付ける（未指定・不明な値は標準）。外部のWebフォントは読み込まない。
  const FONT_STACKS = {
    default: "system-ui, -apple-system, 'Segoe UI', 'Noto Sans JP', sans-serif",
    inherit: 'inherit',
    gothic: "'Hiragino Kaku Gothic ProN', 'Hiragino Sans', 'Yu Gothic', 'Meiryo', 'Noto Sans JP', sans-serif",
    mincho: "'Hiragino Mincho ProN', 'Yu Mincho', 'Noto Serif JP', 'MS PMincho', serif",
    rounded: "'Hiragino Maru Gothic ProN', 'M PLUS Rounded 1c', 'Yu Gothic UI', 'Meiryo UI', 'Noto Sans JP', sans-serif"
  };

  function applyTheme(cfg) {
    widget.style.setProperty('--km-font', FONT_STACKS[Object.hasOwn(FONT_STACKS, cfg.fontFamily) ? cfg.fontFamily : 'default']);
    for (const [key, value] of [['--km-primary', cfg.primaryColor], ['--km-ink', cfg.primaryTextColor], ['--km-accent', cfg.accentColor]]) {
      if (typeof value === 'string' && CSS.supports('color', value)) widget.style.setProperty(key, value);
    }
    widget.classList.toggle('km_left', cfg.position === 'left');
    widget.classList.toggle('km_round', cfg.launcherShape === 'round'); // 未指定・不正値は角形
    get('h2').textContent = cfg.title;
    get('.km_subtitle').textContent = cfg.subtitle || '';
    get('.km_subtitle').hidden = !cfg.subtitle;
    launcherLabel = cfg.launcherLabel;
    launcher.setAttribute('aria-label', panel.hidden ? launcherLabel : 'チャットを閉じる');
  }
  applyTheme(CONFIG);
  for (const key of ['pc', 'tablet', 'mobile']) if (devices[key] === false) widget.classList.add('km_hide-' + key);

  const textsFor = node => Array.isArray(node.message) ? node.message : [node.message];
  const replyDelay = bubble => options.instant ? 0 : Math.min(typingSettings.maxDelay, typingSettings.minDelay + Array.from(plain(bubble)).length * typingSettings.perCharacter);
  let path = [{ id: CONFIG.start, delivered: 0 }];
  let visits = 1;
  let started = false;
  let busy = false;
  let replyTimer = null;
  let replyGeneration = 0;
  const currentStep = () => path[path.length - 1];
  const current = () => nodes[currentStep().id];
  const scrollToEnd = () => { conversation.scrollTop = conversation.scrollHeight; };

  // 書式付きの吹き出しを組み立てる。ユーザー入力はtextContentで入れ、HTMLとしては解釈しない。
  function fillBubble(el, bubble) {
    if (typeof bubble === 'string') { el.textContent = bubble; return; }
    for (const run of bubble) {
      const r = typeof run === 'string' ? { t: run } : run;
      let node;
      if (r.u) {
        const href = safeURL(r.u);
        node = document.createElement('a');
        node.className = 'km_rich-link';
        node.href = href;
        node.target = '_blank';
        node.rel = 'noopener noreferrer';
        node.title = '新しいタブで開きます';
        if (typeof options.onLink === 'function') node.addEventListener('click', event => { event.preventDefault(); options.onLink(href); });
      } else node = document.createElement('span');
      node.textContent = r.t;
      if (r.b) node.classList.add('km_rb');
      if (r.s === 'small' || r.s === 'large') node.classList.add('km_rs-' + r.s);
      el.append(node);
    }
  }

  function message(text, user = false) {
    const row = document.createElement('div');
    row.className = 'km_message-row ' + (user ? 'km_user' : 'km_bot');
    if (!user) {
      row.classList.toggle('km_continuation', Boolean(log.lastElementChild && log.lastElementChild.classList.contains('km_bot')));
      const avatar = document.createElement('span');
      avatar.className = 'km_avatar';
      avatar.setAttribute('aria-hidden', 'true');
      avatar.innerHTML = avatarSVG; // 固定のSVGのみを挿入する。
      row.append(avatar);
    }
    const item = document.createElement('p');
    item.className = 'km_message' + (user ? ' km_user' : '');
    fillBubble(item, text); // 回答文や選択肢をHTMLとして解釈しない（textContentと固定要素のみ）。
    row.append(item);
    log.append(row);
  }

  function cancelReply() {
    if (replyTimer !== null) clearTimeout(replyTimer);
    replyTimer = null;
    replyGeneration += 1;
    busy = false;
    typing.hidden = true;
    get('.km_typing-label').textContent = '';
    actions.setAttribute('aria-busy', 'false');
  }

  function reply(focusAfter = false) {
    cancelReply();
    busy = true;
    const generation = replyGeneration;
    const step = currentStep();
    const texts = textsFor(current());
    actions.replaceChildren();
    actions.setAttribute('aria-busy', 'true');
    back.disabled = path.length === 1;
    function nextMessage() {
      if (step.delivered >= texts.length) {
        busy = false;
        typing.hidden = true;
        get('.km_typing-label').textContent = '';
        actions.setAttribute('aria-busy', 'false');
        // 待ち時間中に他の場所へ移った場合、フォーカスを奪わない。
        drawActions(focusAfter && !panel.hidden && root.activeElement === conversation);
        scrollToEnd();
        return;
      }
      const text = texts[step.delivered];
      typing.classList.toggle('km_continuation', Boolean(log.lastElementChild && log.lastElementChild.classList.contains('km_bot')));
      typing.hidden = false;
      get('.km_typing-label').textContent = '入力中…';
      scrollToEnd();
      replyTimer = setTimeout(() => {
        replyTimer = null;
        if (generation !== replyGeneration || !host.isConnected) return;
        typing.hidden = true;
        message(text);
        step.delivered += 1;
        nextMessage();
      }, replyDelay(text));
    }
    nextMessage();
  }

  function drawActions(focus = false) {
    actions.replaceChildren();
    const node = current();
    const limited = visits >= MAX_VISITS;
    if (!limited) {
      for (const choice of node.choices || []) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'km_choice';
        button.textContent = choice.label;
        button.addEventListener('click', () => {
          // 入力中の連打や、古い選択肢のイベントで分岐が重複しないようにする。
          if (busy || node !== current() || !button.isConnected || visits >= MAX_VISITS) return;
          visits += 1;
          path.push({ id: choice.next, answer: choice.label, delivered: 0 });
          message(choice.label, true);
          conversation.focus({ preventScroll: true });
          reply(true);
        });
        actions.append(button);
      }
    }
    if (limited) {
      const end = document.createElement('p');
      end.className = 'km_end';
      end.textContent = '会話が長くなったため、これ以上は進めません。「最初から」で再開してください。';
      actions.append(end);
    } else if (!actions.childElementCount) {
      const end = document.createElement('p');
      end.className = 'km_end';
      end.textContent = path.length === 1
        ? '「最初から」で再度ご確認いただけます。'
        : 'ほかの項目は「ひとつ戻る」からご確認いただけます。';
      actions.append(end);
    }
    back.disabled = path.length === 1;
    if (focus) (actions.querySelector('button, a') || restart).focus({ preventScroll: true });
  }

  function redraw() {
    cancelReply();
    log.replaceChildren();
    for (const step of path) {
      if (step.answer !== undefined) message(step.answer, true);
      for (const text of textsFor(nodes[step.id]).slice(0, step.delivered)) message(text);
    }
    drawActions(true);
    scrollToEnd();
  }

  function setOpen(open) {
    if (open) dismissTeaser();
    panel.hidden = !open;
    launcher.setAttribute('aria-expanded', String(open));
    launcher.setAttribute('aria-label', open ? 'チャットを閉じる' : launcherLabel);
    if (open) {
      if (!started) { started = true; reply(); }
      close.focus({ preventScroll: true });
      scrollToEnd();
    } else launcher.focus({ preventScroll: true });
  }

  // ===== 出現設定: 訪問（設置したスクリプトの実行）からの経過秒数で表示する =====
  const seconds = value => (options.instant ? 0 : value * 1000);
  const timers = [];
  let teaserDismissed = false;
  function animate(el, name) {
    el.classList.remove('km_anim-fade', 'km_anim-slide', 'km_anim-pop', 'km_anim-bounce');
    if (name !== 'none') { void el.offsetWidth; el.classList.add('km_anim-' + name); }
  }
  function dismissTeaser() {
    teaserDismissed = true;
    teaser.hidden = true;
  }
  function showTeaser() {
    if (teaserDismissed || !panel.hidden || !host.isConnected) return;
    const node = nodes[CONFIG.start];
    teaserBody.replaceChildren();
    teaserActions.replaceChildren();
    for (const text of textsFor(node)) {
      const p = document.createElement('p');
      fillBubble(p, text);
      teaserBody.append(p);
    }
    for (const choice of node.choices || []) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'km_choice';
      button.textContent = choice.label;
      button.addEventListener('click', () => openFromTeaser(choice));
      teaserActions.append(button);
    }
    teaser.hidden = false;
    animate(teaser, appearance.teaserAnimation);
  }
  // 案内ボックスから開く: 見せた回答は表示済みとして会話を始め、選ばれた選択肢へ進む。
  function openFromTeaser(choice) {
    dismissTeaser();
    if (!started) {
      started = true;
      const step = path[0];
      const texts = textsFor(nodes[step.id]);
      step.delivered = texts.length;
      for (const text of texts) message(text);
    }
    setOpen(true);
    if (choice && visits < MAX_VISITS) {
      visits += 1;
      path.push({ id: choice.next, answer: choice.label, delivered: 0 });
      message(choice.label, true);
      conversation.focus({ preventScroll: true });
      reply(true);
    } else {
      drawActions(false);
      scrollToEnd();
    }
  }
  teaserBody.addEventListener('click', event => { if (event.target.closest && event.target.closest('a')) return; openFromTeaser(null); }); // 文字のリンクは通常どおり開く
  teaserBody.addEventListener('keydown', event => {
    if (event.target !== teaserBody) return;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openFromTeaser(null); }
  });
  teaserClose.addEventListener('click', () => { dismissTeaser(); launcher.focus({ preventScroll: true }); });

  launcher.addEventListener('click', () => setOpen(panel.hidden));
  close.addEventListener('click', () => setOpen(false));
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) { event.preventDefault(); setOpen(false); }
    else if (event.key === 'Escape' && !teaser.hidden) { event.preventDefault(); dismissTeaser(); launcher.focus({ preventScroll: true }); }
  });
  back.addEventListener('click', () => {
    if (path.length > 1) {
      path.pop();
      // 途中表示だったノードへ戻る場合も、全回答を表示して選択肢を使えるようにする。
      const step = currentStep();
      step.delivered = textsFor(nodes[step.id]).length;
      redraw();
    }
  });
  restart.addEventListener('click', () => {
    cancelReply();
    path = [{ id: CONFIG.start, delivered: 0 }];
    visits = 1;
    log.replaceChildren();
    conversation.focus({ preventScroll: true });
    reply(true);
  });

  (options.target || document.body).append(host);
  if (options.open) setOpen(true);
  else {
    const launcherWait = seconds(appearance.launcherDelay);
    if (launcherWait > 0) {
      launcher.hidden = true;
      timers.push(setTimeout(() => { launcher.hidden = false; animate(launcher, appearance.launcherAnimation); }, launcherWait));
    } else animate(launcher, appearance.launcherAnimation);
    // 案内ボックスは起動ボタンより先には出さない
    if (appearance.teaserEnabled) timers.push(setTimeout(showTeaser, Math.max(launcherWait, seconds(appearance.teaserDelay))));
  }

  return {
    isOpen: () => !panel.hidden,
    updateTheme: applyTheme,
    destroy() { cancelReply(); timers.forEach(clearTimeout); host.remove(); }
  };
}
