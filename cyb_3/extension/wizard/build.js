// 対話の回答から、チャットボットのプロジェクトを組み立てる（純粋関数。画面・保存先には依存しない）。
// 出力は、AI用プロンプトで作らせるJSONと同じデータ構造で、モデル（shared/model.js）の形式に従う。
import { createProject, createNode, bubbleOf, newId } from '../shared/model.js';
import { INDUSTRIES } from '../shared/prompts.js';
import { QUESTIONS } from './flow.js';

const TONES = {
  gentle: { greet: ['こんにちは！ご覧いただきありがとうございます。', 'どのようなことをお知りになりたいですか？'], lead: topic => `${topic}について、ご案内しますね。`, next: topic => `続けて「${topic}」もご覧になりますか？` },
  polite: { greet: ['いらっしゃいませ。ご案内チャットでございます。', 'ご覧になりたい項目をお選びください。'], lead: topic => `${topic}について、ご案内いたします。`, next: topic => `あわせて「${topic}」もご案内できます。` },
  friendly: { greet: ['こんにちは！なんでも聞いてくださいね。', '気になることを、下から選んでください。'], lead: topic => `${topic}のことですね！お答えします。`, next: topic => `「${topic}」も気になりますか？` }
};

// 色は、白い文字が読める（コントラスト比4.5以上）濃さのものだけを使う。値は flow.js の見本の色と同じ。
const COLORS = Object.fromEntries(QUESTIONS.find(q => q.id === 'color').options.map(o => [o.value, o.swatch]));
const VOLUME = { small: { topics: 3, follow: false }, standard: { topics: 5, follow: false }, large: { topics: 5, follow: true } };
const NEED_CHECK = '【要確認】'; // AI用プロンプトと同じ。あとで本当の内容に書き換えてもらう目印

const EXTRA = {
  booking: { label: 'ご予約・お問い合わせ', name: 'ご予約・お問い合わせ', message: ['ご予約・お問い合わせの方法をご案内します。', `${NEED_CHECK}電話番号・予約ページ・メールなど、受け付けている方法を入力してください。`] },
  intro: { label: 'おすすめ・特長', name: 'おすすめ・特長', message: ['私たちの特長をご紹介します。', `${NEED_CHECK}おすすめのポイントや、選ばれている理由を入力してください。`] }
};

export function isComplete(answers) {
  return QUESTIONS.every(q => q.options.some(o => o.value === (answers || {})[q.id]));
}

export function buildProject(answers) {
  if (!isComplete(answers)) throw new Error('回答がそろっていません。');
  const industry = INDUSTRIES.find(i => i.id === answers.industry);
  const tone = TONES[answers.tone];
  const vol = VOLUME[answers.volume];

  const project = createProject(`${industry.name}のチャットボット`);
  const bot = project.bot;
  bot.title = `${industry.name}のご案内`.slice(0, 80);
  bot.primaryColor = COLORS[answers.color];
  bot.primaryTextColor = '#ffffff';
  bot.launcherShape = answers.shape;

  // 項目（トピック）。目的に合わせた先頭の項目＋業種の項目（最大6個に収まる）
  const topics = industry.topics.slice(0, vol.topics);
  const topicNodes = topics.map(topic => {
    const node = createNode(topic);
    node.message = [bubbleOf(tone.lead(topic)), bubbleOf(`${NEED_CHECK}${topic}の内容を入力してください。`)];
    return node;
  });
  if (vol.follow) { // 「しっかり」: 回答のあとに、次の項目へつなぐ選択肢をつける
    topicNodes.slice(0, -1).forEach((node, i) => { // 最後の項目には付けない（会話がぐるぐる回らないように）
      node.choices.push({ id: newId('choice'), label: topics[i + 1], next: topicNodes[i + 1].id });
      node.message.push(bubbleOf(tone.next(topics[i + 1])));
    });
  }

  const nodes = [];
  const start = createNode('最初の案内');
  start.id = bot.start;
  start.message = tone.greet.map(bubbleOf);
  nodes.push(start);
  const extra = EXTRA[answers.purpose];
  if (extra) {
    const node = createNode(extra.name);
    node.message = extra.message.map(bubbleOf);
    nodes.push(node);
    start.choices.push({ id: newId('choice'), label: extra.label, next: node.id });
  }
  for (const [i, node] of topicNodes.entries()) {
    nodes.push(node);
    start.choices.push({ id: newId('choice'), label: topics[i], next: node.id });
  }

  bot.nodes = nodes;
  bot.start = start.id;
  project.editor.nodePositions = {}; // 位置は、編集画面で開いたときに自動整列で決まる
  return project;
}
