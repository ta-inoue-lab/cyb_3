// 「対話形式でチャットボットを作成」モードの質問定義と進行管理。
// 画面（DOM）にも、編集画面（editor.js）にも依存しない。業種のデータだけは、AI用プロンプトと共通の shared/prompts.js を使う。
import { INDUSTRIES } from '../shared/prompts.js';

// 質問は全部で6つ。最後に確認画面（質問ではなく、作成するかどうかの選択）が出る。
export const QUESTIONS = [
  {
    id: 'industry',
    ask: 'こんにちは、くるみです！いっしょにチャットボットを作りましょう。まず、どんなお仕事のチャットボットにしますか？',
    options: INDUSTRIES.map(i => ({ value: i.id, label: i.name, desc: i.desc }))
  },
  {
    id: 'purpose',
    ask: 'どんなチャットにしたいですか？',
    options: [
      { value: 'faq', label: 'よくある質問にお答えする', desc: 'お客様の疑問を、その場で解決します' },
      { value: 'booking', label: '予約・お問い合わせにつなげる', desc: '最初の選択肢に「ご予約・お問い合わせ」を用意します' },
      { value: 'intro', label: 'サービス・商品を紹介する', desc: '最初の選択肢に「おすすめ・特長」を用意します' }
    ]
  },
  {
    id: 'volume',
    ask: 'どのくらいの内容にしますか？あとから増やしたり減らしたりできます。',
    options: [
      { value: 'small', label: 'コンパクト', desc: '質問の項目は3つ。まずは小さく始めたい方に' },
      { value: 'standard', label: 'ふつう', desc: '質問の項目は5つ' },
      { value: 'large', label: 'しっかり', desc: '項目は5つ。回答のあとに、次の案内もつけます' }
    ]
  },
  {
    id: 'tone',
    ask: 'お客様への話し方は、どれがいいですか？',
    options: [
      { value: 'gentle', label: 'やさしい', desc: '「ご覧いただきありがとうございます」' },
      { value: 'polite', label: 'ていねい', desc: '「ご案内いたします」' },
      { value: 'friendly', label: '親しみやすい', desc: '「なんでも聞いてくださいね」' }
    ]
  },
  {
    id: 'color',
    ask: 'チャットの色は、どれにしますか？',
    options: [
      { value: 'navy', label: 'ネイビー', desc: '落ち着いた、信頼感のある色', swatch: '#1f3a5f' },
      { value: 'green', label: 'グリーン', desc: '自然で、やさしい色', swatch: '#2f6f4f' },
      { value: 'terracotta', label: 'テラコッタ', desc: 'あたたかみのある色', swatch: '#b4532a' },
      { value: 'plum', label: 'プラム', desc: '上品で、おしゃれな色', swatch: '#7a3b6e' },
      { value: 'sky', label: 'スカイ', desc: 'すっきりした、明るい色', swatch: '#0b6e99' },
      { value: 'charcoal', label: 'チャコール', desc: 'シンプルで、どんなサイトにも合う色', swatch: '#333f48' }
    ]
  },
  {
    id: 'shape',
    ask: '最後です！チャットを開くアイコンの形は、どちらにしますか？',
    options: [
      { value: 'round', label: '丸', desc: 'やわらかい印象' },
      { value: 'square', label: '四角', desc: 'きちんとした印象' }
    ]
  }
];

export const QUESTION_COUNT = QUESTIONS.length;

// ---- 進行（画面に依存しない状態遷移） ----
// session = { step: 0..QUESTION_COUNT, answers: { industry, ... } }。step === QUESTION_COUNT が確認画面。
export const createSession = () => ({ step: 0, answers: {} });

export const isConfirm = session => session.step >= QUESTION_COUNT;
export const currentQuestion = session => (isConfirm(session) ? null : QUESTIONS[session.step]);

// 選択肢を選ぶ。存在しない選択肢は無視する（改ざん・不整合の防止）。選び直した場合は、それ以降の回答を捨てる。
export function answer(session, value) {
  const q = currentQuestion(session);
  if (!q || !q.options.some(o => o.value === value)) return session;
  const answers = {};
  for (let i = 0; i < session.step; i++) answers[QUESTIONS[i].id] = session.answers[QUESTIONS[i].id];
  answers[q.id] = value;
  return { step: session.step + 1, answers };
}

export function back(session) {
  return session.step > 0 ? { step: session.step - 1, answers: { ...session.answers } } : session;
}

export const labelOf = (questionId, value) => {
  const q = QUESTIONS.find(item => item.id === questionId);
  const o = q && q.options.find(item => item.value === value);
  return o ? o.label : '';
};

// 確認画面に出す、選んだ内容の一覧
export const summaryOf = session => QUESTIONS.map(q => ({ id: q.id, title: q.id === 'industry' ? '業種' : { purpose: 'チャットの目的', volume: '内容のボリューム', tone: '話し方', color: '色', shape: 'アイコンの形' }[q.id], value: labelOf(q.id, session.answers[q.id]) }));
