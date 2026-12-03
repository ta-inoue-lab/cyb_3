import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { QUESTIONS, QUESTION_COUNT, createSession, answer, back, currentQuestion, isConfirm, summaryOf } from '../extension/wizard/flow.js';
import { buildProject, isComplete } from '../extension/wizard/build.js';
import { INDUSTRIES } from '../extension/shared/prompts.js';
import { validateBot, contrastRatio } from '../extension/shared/validation.js';
import { exportProjectJson, parseImportText, LIMITS } from '../extension/shared/model.js';

const firstValues = () => QUESTIONS.map(q => q.options[0].value);
const fill = values => values.reduce((s, v) => answer(s, v), createSession());

test('質問は6つで、すべて選択式（選択肢が2つ以上）。業種はAI用プロンプトと同じ12種類', () => {
  assert.equal(QUESTION_COUNT, 6);
  assert.deepEqual(QUESTIONS.map(q => q.id), ['industry', 'purpose', 'volume', 'tone', 'color', 'shape']);
  for (const q of QUESTIONS) { assert.ok(q.options.length >= 2, q.id); assert.equal(new Set(q.options.map(o => o.value)).size, q.options.length); }
  assert.deepEqual(QUESTIONS[0].options.map(o => o.value), INDUSTRIES.map(i => i.id));
});

test('進行: 選ぶと次へ進み、6つ答えると確認画面。もどる・選び直し・不正な値の扱い', () => {
  let s = createSession();
  assert.equal(currentQuestion(s).id, 'industry');
  assert.equal(answer(s, 'not-an-option'), s, '存在しない選択肢は無視する');
  s = answer(s, 'cafe');
  assert.equal(s.step, 1);
  assert.equal(back(back(s)).step, 0, '先頭より前にはもどらない');
  s = fill(firstValues());
  assert.ok(isConfirm(s) && currentQuestion(s) === null);
  assert.equal(answer(s, 'x'), s, '確認画面では質問に答えられない');
  assert.equal(summaryOf(s).length, 6);
  assert.ok(summaryOf(s).every(i => i.title && i.value));
  // 途中で選び直すと、それ以降の回答は捨てる
  let t = fill(firstValues().slice(0, 3));
  t = back(back(t));
  assert.equal(t.step, 1);
  t = answer(t, 'booking');
  assert.equal(t.answers.purpose, 'booking');
  assert.equal(t.answers.volume, undefined);
});

test('組み立て: 12業種×3目的×3ボリューム×3話し方×6色×2形の全パターンで、エラーも警告もなく出力できる', () => {
  let count = 0;
  const [, purposes, volumes, tones, colors, shapes] = QUESTIONS.map(q => q.options.map(o => o.value));
  for (const industry of INDUSTRIES) for (const purpose of purposes) for (const volume of volumes) for (const tone of tones) for (const color of colors) for (const shape of shapes) {
    const project = buildProject({ industry: industry.id, purpose, volume, tone, color, shape });
    assert.deepEqual(validateBot(project.bot), [], `${industry.id}/${purpose}/${volume}/${tone}/${color}/${shape}`);
    count++;
  }
  assert.equal(count, 12 * 3 * 3 * 3 * 6 * 2);
});

test('組み立て: 目的・ボリュームの違いがフローに反映される', () => {
  const base = { industry: 'cafe', purpose: 'faq', volume: 'standard', tone: 'gentle', color: 'navy', shape: 'round' };
  const startOf = p => p.bot.nodes.find(n => n.id === p.bot.start);
  const faq = buildProject(base);
  assert.equal(startOf(faq).choices.length, 5);
  assert.equal(faq.bot.nodes.length, 6);
  assert.equal(buildProject({ ...base, volume: 'small' }).bot.nodes.length, 4);
  const booking = buildProject({ ...base, purpose: 'booking' });
  assert.equal(startOf(booking).choices[0].label, 'ご予約・お問い合わせ');
  assert.equal(startOf(booking).choices.length, 6);
  assert.equal(startOf(buildProject({ ...base, purpose: 'intro' })).choices[0].label, 'おすすめ・特長');
  // 「しっかり」: 続きの案内がつき、最後の項目にはつかない（循環しない）
  const large = buildProject({ ...base, volume: 'large' });
  const topicNodes = large.bot.nodes.filter(n => n.id !== large.bot.start);
  assert.equal(topicNodes.filter(n => n.choices.length).length, 4);
  assert.equal(topicNodes.at(-1).choices.length, 0);
  assert.ok(!validateBot(large.bot).some(i => i.code === 'cycle'));
  // 色・形・タイトル・位置
  assert.equal(faq.bot.primaryColor, '#1f3a5f');
  assert.equal(faq.bot.launcherShape, 'round');
  assert.equal(buildProject({ ...base, shape: 'square' }).bot.launcherShape, 'square');
  assert.ok(faq.bot.title.includes('カフェ'));
  assert.deepEqual(faq.editor.nodePositions, {}, '位置は、開いたときの自動整列で決まる');
  assert.ok(faq.name.length <= LIMITS.projectName && faq.id);
});

test('組み立て: 話し方が文面に反映され、内容が未入力の箇所には【要確認】の目印がつく', () => {
  const base = { industry: 'salon', purpose: 'faq', volume: 'standard', color: 'plum', shape: 'round' };
  const text = p => JSON.stringify(p.bot.nodes.map(n => n.message));
  assert.ok(text(buildProject({ ...base, tone: 'gentle' })).includes('ご覧いただきありがとうございます'));
  assert.ok(text(buildProject({ ...base, tone: 'polite' })).includes('いらっしゃいませ'));
  assert.ok(text(buildProject({ ...base, tone: 'friendly' })).includes('なんでも聞いてくださいね'));
  const p = buildProject({ ...base, tone: 'gentle' });
  assert.ok(p.bot.nodes.filter(n => n.id !== p.bot.start).every(n => JSON.stringify(n.message).includes('【要確認】')));
});

test('色: 白い文字でも読める（コントラスト比4.5以上）', () => {
  for (const o of QUESTIONS.find(q => q.id === 'color').options) assert.ok(contrastRatio(o.swatch, '#ffffff') >= 4.5, `${o.value} ${o.swatch}`);
});

test('組み立てたプロジェクトは、JSONに書き出して取り込み直しても同じ（既存の取り込みと互換）', () => {
  const project = buildProject({ industry: 'clinic', purpose: 'booking', volume: 'large', tone: 'polite', color: 'green', shape: 'square' });
  const [loaded] = parseImportText(exportProjectJson(project));
  assert.equal(loaded.bot.nodes.length, project.bot.nodes.length);
  assert.deepEqual(validateBot(loaded.bot), []);
});

test('回答がそろっていないと作成できない', () => {
  assert.equal(isComplete({}), false);
  assert.equal(isComplete(fill(firstValues()).answers), true);
  assert.throws(() => buildProject({ industry: 'cafe' }));
  assert.throws(() => buildProject({ ...fill(firstValues()).answers, color: 'rainbow' }));
});

test('疎結合: 対話モードは、編集画面・保存・既存のロジックに依存せず、editor.js からの接続は import と呼び出しだけ', async () => {
  const dir = new URL('../extension/wizard/', import.meta.url);
  const files = (await readdir(dir)).filter(f => f.endsWith('.js')).sort();
  assert.deepEqual(files, ['build.js', 'flow.js', 'wizard.js']);
  const allowed = ['./flow.js', './build.js', '../shared/model.js', '../shared/prompts.js', '../shared/validation.js'];
  for (const f of files) {
    const source = await readFile(new URL(f, dir), 'utf8');
    const imports = [...source.matchAll(/import[^;]*?from\s+'([^']+)'/g)].map(m => m[1]);
    for (const spec of imports) assert.ok(allowed.includes(spec), `${f} が想定外のファイル ${spec} を読み込んでいる`);
  }
  // flow.js と build.js は、画面（DOM）や保存先にも触らない
  for (const f of ['flow.js', 'build.js']) assert.ok(!/document\.|window\.|localStorage|chrome\./.test(await readFile(new URL(f, dir), 'utf8')), f);
  const editor = await readFile(new URL('../extension/editor.js', import.meta.url), 'utf8');
  assert.equal([...editor.matchAll(/wizard\/wizard\.js/g)].length, 1);
  assert.equal([...editor.matchAll(/startWizard\(/g)].length, 1);
});
