// 「対話形式でチャットボットを作成」モードの画面。
// 公開するのは startWizard だけ。保存や画面遷移は、呼び出し側が onComplete / onCancel で受け取って行う。
//   startWizard(container, { onComplete(project), onCancel() })
// 画面は、くるみ・質問・選択肢だけを白い背景に出す。
import { createSession, answer, back, currentQuestion, isConfirm, summaryOf, QUESTION_COUNT } from './flow.js';
import { buildProject } from './build.js';

const el = (tag, attrs = {}, ...kids) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, String(v));
  }
  node.append(...kids.flat().filter(kid => kid != null && kid !== false));
  return node;
};

// 専用スタイルは、この画面を開くときにだけ読み込む（編集画面のCSSには混ぜない）
function ensureStyles() {
  if (document.querySelector('link[data-wizard-css]')) return;
  document.head.append(el('link', { rel: 'stylesheet', href: new URL('./wizard.css', import.meta.url).href, 'data-wizard-css': '' }));
}

export function startWizard(container, { onComplete, onCancel }) {
  ensureStyles();
  let session = createSession();
  let direction = 'forward';

  const root = el('main', { class: 'wz' });
  container.replaceChildren(root);

  const choiceButton = (label, desc, onClick, swatch) => el('button', { type: 'button', class: 'wz-choice', onclick: onClick },
    swatch && el('span', { class: 'wz-swatch', style: `background:${swatch}`, 'aria-hidden': 'true' }),
    el('span', { class: 'wz-choice-text' }, el('span', { class: 'wz-choice-label' }, label), desc && el('span', { class: 'wz-choice-desc' }, desc)));

  function render() {
    const confirm = isConfirm(session);
    const q = currentQuestion(session);
    const ask = confirm
      ? 'できました！こんな内容でチャットボットを作ります。「【要確認】」と書いた所は、あとで編集画面で、お店の内容に書き換えてくださいね。'
      : q.ask;

    const bubble = el('p', { class: 'wz-bubble', id: 'wz-ask', tabindex: '-1' }, ask);
    const nav = el('nav', { class: 'wz-nav', 'aria-label': '操作' },
      session.step > 0 && el('button', { type: 'button', class: 'wz-link', onclick: () => { direction = 'back'; session = back(session); render(); } }, '← ひとつ前にもどる'),
      el('button', { type: 'button', class: 'wz-link', onclick: () => onCancel() }, 'やめる'));

    let body;
    if (confirm) {
      body = [
        el('ul', { class: 'wz-summary' }, summaryOf(session).map(item => el('li', {}, el('span', { class: 'wz-summary-key' }, item.title), el('span', {}, item.value)))),
        el('div', { class: 'wz-choices wz-choices-confirm', role: 'group', 'aria-labelledby': 'wz-ask' },
          choiceButton('この内容で作成する', '作成すると、編集画面が開きます', () => onComplete(buildProject(session.answers))),
          choiceButton('はじめからやり直す', null, () => { direction = 'back'; session = createSession(); render(); }))
      ];
    } else {
      body = el('div', { class: 'wz-choices' + (q.options.length > 6 ? ' wz-choices-many' : ''), role: 'group', 'aria-labelledby': 'wz-ask' },
        q.options.map(o => choiceButton(o.label, o.desc, () => { direction = 'forward'; session = answer(session, o.value); render(); }, o.swatch)));
    }

    root.replaceChildren(
      el('p', { class: 'wz-progress', 'aria-live': 'polite' }, confirm ? '最後の確認' : `質問 ${session.step + 1} / ${QUESTION_COUNT}`),
      el('div', { class: 'wz-says' }, el('img', { class: 'wz-kurumi', src: 'images/kurumi.png', alt: 'くるみ', height: 150 }), bubble),
      ...[].concat(body),
      nav);
    root.dataset.direction = direction;
    root.classList.remove('wz-enter'); void root.offsetWidth; root.classList.add('wz-enter'); // 画面が切り替わる動き
    bubble.focus({ preventScroll: true }); // スクリーンリーダーが質問を読み上げ、キーボードで続けて選べる
  }
  render();
}
