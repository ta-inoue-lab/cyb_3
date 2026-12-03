import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  createProject, createSampleProject, duplicateProject, parseImportText, exportProjectJson, exportBackupJson,
  reidentify, ImportError, SCHEMA_VERSION, safeFileName, createNode, bubbleOf, parseProject, extractJsonText
} from '../extension/shared/model.js';
import { validateBot, hasErrors, parseHttpUrl } from '../extension/shared/validation.js';
import { INDUSTRIES, buildPrompt, EXAMPLE_JSON } from '../extension/shared/prompts.js';
import { toConfig, serializeForScript, buildEmbed, buildDemo } from '../extension/shared/exporter.js';
import { createStore, ConflictError, QuotaError, acquireEditLock } from '../extension/shared/storage.js';

const runtimeSource = readFileSync(new URL('../extension/shared/runtime.js', import.meta.url), 'utf8');
const codes = (issues, level) => issues.filter(i => i.level === level).map(i => i.code);

test('サンプルは検証エラーなし（既定色の警告のみ）', () => {
  const issues = validateBot(createSampleProject().bot);
  assert.deepEqual(codes(issues, 'error'), []);
  // 既定色（#00a2dc と #fff）は仕様どおりコントラスト警告の対象
  assert.deepEqual(codes(issues, 'warning'), ['contrast']);
});

test('新規プロジェクトは出力可能', () => {
  assert.equal(hasErrors(validateBot(createProject().bot)), false);
});

test('検証: 構造エラーを検出する', () => {
  const p = createProject();
  const bot = p.bot;
  bot.start = 'none';
  bot.nodes[0].message = [bubbleOf('  ')];
  bot.nodes[0].choices = [{ id: 'c1', label: ' ', next: '' }, { id: 'c2', label: 'x', next: 'missing' }];
  bot.nodes[0].message.push([{ text: 'x', href: 'javascript:alert(1)' }]);
  bot.primaryColor = 'red';
  bot.typing.maxDelay = 10;
  const errs = codes(validateBot(bot), 'error');
  for (const c of ['start', 'message', 'choice-label', 'choice-next', 'link-url', 'setting']) assert.ok(errs.includes(c), c);
});

test('検証: 危険なURLを拒否する', () => {
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'https://user:pw@example.com/', '/relative', 'https://' + 'a'.repeat(2050)]) {
    assert.equal(parseHttpUrl(url), null, url);
  }
  assert.ok(parseHttpUrl('https://example.com/x?y=1'));
});

test('検証: 警告（到達不能・自己接続・循環・重複ラベル・コントラスト）', () => {
  const p = createProject();
  const a = p.bot.nodes[0];
  const b = createNode('B');
  b.message = [bubbleOf('b')];
  const orphan = createNode('孤立');
  orphan.message = [bubbleOf('o')];
  a.choices = [{ id: 'c1', label: 'dup', next: b.id }, { id: 'c2', label: 'dup', next: a.id }];
  b.choices = [{ id: 'c3', label: 'back', next: a.id }];
  p.bot.nodes.push(b, orphan);
  p.bot.primaryTextColor = '#00a2dd';
  const w = codes(validateBot(p.bot), 'warning');
  for (const c of ['unreachable', 'self-link', 'cycle', 'duplicate-label', 'contrast']) assert.ok(w.includes(c), c);
});

test('検証: 重複ノードIDと上限超過', () => {
  const p = createProject();
  p.bot.nodes.push({ ...p.bot.nodes[0] });
  assert.ok(codes(validateBot(p.bot), 'error').includes('duplicate-id'));
  const q = createProject();
  q.bot.nodes[0].message = [bubbleOf('あ'.repeat(2001))];
  assert.ok(codes(validateBot(q.bot), 'error').includes('limit'));
});

test('変換: 到達可能ノードのみ・管理用情報を含めない・辞書はプロトタイプなし', () => {
  const p = createSampleProject();
  const orphan = createNode('孤立');
  orphan.message = [bubbleOf('秘密の孤立ノード')];
  p.bot.nodes.push(orphan);
  const config = toConfig(p.bot);
  assert.equal(Object.getPrototypeOf(config.nodes), null);
  assert.equal(config.nodes[orphan.id], undefined);
  const json = JSON.stringify(config);
  assert.ok(!json.includes('最初の案内'));
  assert.ok(!json.includes('choice_'));
  assert.equal(Object.keys(config.nodes).length, 10);
  assert.ok(Array.isArray(config.nodes[config.start].message));
});

test('出力: scriptを壊す文字列・引用符・絵文字を安全に直列化', () => {
  const p = createProject();
  p.bot.nodes[0].message = [bubbleOf('</script><script>alert(1)</script> `x` "q" \'s\' ' + String.fromCharCode(0x2028) + ' 👨‍👩‍👧 <!-- &')];
  const embed = buildEmbed(toConfig(p.bot), runtimeSource);
  const scriptCloseCount = (embed.match(/<\/script/gi) || []).length;
  assert.equal(scriptCloseCount, 1, 'script終了タグは末尾の1個だけ');
  assert.ok(!embed.includes(String.fromCharCode(0x2028)));
  const json = serializeForScript({ a: '<>&' + String.fromCharCode(0x2028) });
  assert.ok(!/[<>&\u2028]/.test(json));
  assert.equal(JSON.parse(json).a, '<>&' + String.fromCharCode(0x2028));
  assert.equal((embed.match(/<!--/g) || []).length, 1, 'HTMLコメントは設置案内の1個だけ');
});

test('出力: ランタイム原本に危険な終端文字列がなく、構文が正しい', () => {
  assert.ok(!/<\/script/i.test(runtimeSource));
  assert.ok(!runtimeSource.includes('<!--'));
  new vm.Script(runtimeSource);
  const p = createSampleProject();
  const embed = buildEmbed(toConfig(p.bot), runtimeSource);
  const body = embed.slice(embed.indexOf('<script>') + 8, embed.lastIndexOf('</script>'));
  new vm.Script(body); // 埋め込み本体が構文的に有効
  const demo = buildDemo(toConfig(p.bot), runtimeSource);
  assert.ok(demo.startsWith('<!doctype html>'));
  assert.ok(embed.length < 100 * 1024, `サンプルの埋め込み断片は100KiB以下: ${embed.length}`);
});

test('インポート: 正常系（単体・一括）と再IDで既存を上書きしない', () => {
  const p = createSampleProject();
  const [single] = parseImportText(exportProjectJson(p));
  assert.deepEqual(single.bot.nodes.map(n => n.id), p.bot.nodes.map(n => n.id));
  assert.equal(parseImportText(exportBackupJson([p, createProject()])).length, 2);
  const copy = reidentify(single);
  assert.notEqual(copy.id, p.id);
  assert.equal(copy.revision, 1);
});

test('インポート: 破損・未知版・重複ID・不正ID・巨大ファイルを拒否', () => {
  const p = createProject();
  const good = JSON.parse(exportProjectJson(p));
  const bad = (mutate, re) => {
    const d = structuredClone(good);
    mutate(d);
    assert.throws(() => parseImportText(JSON.stringify(d)), re);
  };
  assert.throws(() => parseImportText('{broken'), ImportError);
  assert.throws(() => parseImportText('[]'), ImportError);
  bad(d => { d.schemaVersion = SCHEMA_VERSION + 1; }, /新しい形式/);
  bad(d => { d.format = 'other'; }, ImportError);
  bad(d => { d.project.bot.nodes.push(structuredClone(d.project.bot.nodes[0])); }, /重複/);
  bad(d => { d.project.bot.nodes[0].id = '__proto__'; }, /ID/);
  bad(d => { d.project.bot.nodes[0].message = [123]; }, ImportError);
  bad(d => { d.project.bot.typing = null; }, ImportError);
  assert.throws(() => parseImportText(JSON.stringify(good) + ' '.repeat(1024 * 1024)), /1MiB/);
});

test('インポート: 未知プロパティ・__proto__ を実行データへ引き継がない', () => {
  const p = createProject();
  const d = JSON.parse(exportProjectJson(p));
  d.project.bot.evil = '<img src=x>';
  d.project.editor = JSON.parse(`{"nodePositions":{"__proto__":{"x":1,"y":1},"${p.bot.nodes[0].id}":{"x":5,"y":6}}}`);
  const [out] = parseImportText(JSON.stringify(d));
  assert.equal(out.bot.evil, undefined);
  assert.equal(Object.keys(out.editor.nodePositions).length, 1);
  assert.deepEqual(out.editor.nodePositions[p.bot.nodes[0].id], { x: 5, y: 6 });
  assert.equal({}.x, undefined);
});

test('複製は元に影響しない', () => {
  const p = createSampleProject();
  const c = duplicateProject(p);
  c.bot.nodes[0].message[0] = '変更';
  assert.notEqual(p.bot.nodes[0].message[0], '変更');
  assert.notEqual(c.id, p.id);
});

test('ファイル名の安全化', () => {
  assert.equal(safeFileName('a/b\\c:d*e?'), 'a_b_c_d_e_');
  assert.equal(safeFileName('..'), 'chatbot');
});

test('出現設定: 既定値・旧データ互換・CONFIGへの反映', () => {
  const p = createProject();
  assert.deepEqual(p.bot.appearance, { launcherDelay: 0, launcherAnimation: 'pop', teaserEnabled: true, teaserDelay: 3, teaserAnimation: 'slide', launcherDevices: { pc: true, tablet: true, mobile: true } });
  p.bot.appearance.launcherDelay = 5;
  assert.equal(toConfig(p.bot).appearance.launcherDelay, 5);
  // appearance を持たない旧データでも読み込め、既定値が補われる
  const old = JSON.parse(exportProjectJson(createProject()));
  delete old.project.bot.appearance;
  const [loaded] = parseImportText(JSON.stringify(old));
  assert.equal(loaded.bot.appearance.teaserDelay, 3);
  // 型が不正なら拒否する
  old.project.bot.appearance = { teaserEnabled: 'yes' };
  assert.throws(() => parseImportText(JSON.stringify(old)), ImportError);
  // 新規プロジェクトの設定は互いに独立
  assert.notEqual(createProject().bot.appearance, createProject().bot.appearance);
});

test('出現設定: 検証（範囲・アニメーション名・秒数の前後関係）', () => {
  const p = createProject();
  p.bot.appearance.launcherDelay = -1;
  p.bot.appearance.teaserDelay = 601;
  p.bot.appearance.teaserAnimation = 'spin';
  const errs = validateBot(p.bot).filter(i => i.level === 'error').map(i => i.field);
  for (const f of ['appearance:launcherDelay', 'appearance:teaserDelay', 'appearance:teaserAnimation']) assert.ok(errs.includes(f), f);
  const q = createProject();
  q.bot.appearance.launcherDelay = 10;
  q.bot.appearance.teaserDelay = 2;
  assert.ok(codes(validateBot(q.bot), 'warning').includes('appearance'));
});

test('リッチテキスト: 出力形式（書式なしは文字列、書式ありはrun配列）', () => {
  const p = createProject();
  p.bot.nodes[0].message = [
    bubbleOf('plain'),
    [{ text: '太字', bold: true }, { text: ' と ' }, { text: '大', size: 'large' }, { text: 'リンク', href: 'https://example.com/a?b=1' }]
  ];
  const msg = toConfig(p.bot).nodes[p.bot.start].message;
  assert.equal(msg[0], 'plain');
  assert.deepEqual(msg[1], [{ t: '太字', b: true }, ' と ', { t: '大', s: 'large' }, { t: 'リンク', u: 'https://example.com/a?b=1' }]);
  assert.deepEqual(codes(validateBot(p.bot), 'error'), []);
});

test('リッチテキスト: scriptを壊す文字列がリンクや書式付き本文にあっても埋め込みが壊れない', () => {
  const p = createProject();
  p.bot.nodes[0].message = [[{ text: '</script><img src=x onerror=alert(1)>', bold: true }, { text: '</SCRIPT>', href: 'https://example.com/?q=</script>' }]];
  const embed = buildEmbed(toConfig(p.bot), runtimeSource);
  assert.equal((embed.match(/<\/script/gi) || []).length, 1);
});

test('リッチテキスト: リンクはhttp(s)のみ（javascript:等はエラー）', () => {
  for (const href of ['javascript:alert(1)', 'data:text/html,x', 'https://u:p@example.com/', '/relative']) {
    const p = createProject();
    p.bot.nodes[0].message = [[{ text: 'x', href }]];
    assert.ok(codes(validateBot(p.bot), 'error').includes('link-url'), href);
  }
});

test('リッチテキスト: インポートの検証（不正なsize・href型・書式区間の上限）', () => {
  const good = JSON.parse(exportProjectJson(createProject()));
  const bad = mutate => { const d = structuredClone(good); mutate(d); assert.throws(() => parseImportText(JSON.stringify(d)), ImportError); };
  bad(d => { d.project.bot.nodes[0].message = [[{ text: 'a', size: 'huge' }]]; });
  bad(d => { d.project.bot.nodes[0].message = [[{ text: 'a', bold: 'yes' }]]; });
  bad(d => { d.project.bot.nodes[0].message = [[{ text: 5 }]]; });
  bad(d => { d.project.bot.nodes[0].message = [Array.from({ length: 101 }, () => ({ text: 'a' }))]; });
  const d = structuredClone(good);
  d.project.bot.nodes[0].message = [[{ text: 'a', onclick: 'alert(1)', style: 'x' }]];
  const [out] = parseImportText(JSON.stringify(d));
  assert.deepEqual(out.bot.nodes[0].message[0], [{ text: 'a' }]); // 未知のプロパティは引き継がない
});

test('旧形式（schemaVersion 1）: 文字列の吹き出しを変換し、廃止した外部リンクは末尾の吹き出しへ移行', () => {
  const p = createProject();
  const old = JSON.parse(exportProjectJson(p));
  old.schemaVersion = 1;
  old.project.bot.nodes[0].message = ['一つ目', '二つ目'];
  old.project.bot.nodes[0].link = { label: 'お問い合わせ', url: 'https://example.com/contact/' };
  const [loaded] = parseImportText(JSON.stringify(old));
  const node = loaded.bot.nodes[0];
  assert.deepEqual(node.message, [[{ text: '一つ目' }], [{ text: '二つ目' }], [{ text: 'お問い合わせ', href: 'https://example.com/contact/' }]]);
  assert.equal('link' in node, false);
  // 保存済みの旧データ（storage上）も parseProject で同様に変換できる
  assert.equal(parseProject(old.project).bot.nodes[0].message.length, 3);
  assert.equal(exportProjectJson(loaded).includes('"schemaVersion": ' + SCHEMA_VERSION), true);
});

test('チャットアイコンの形: 既定は四角・丸を選択可・不正値はエラー・旧データ互換', () => {
  const p = createProject();
  assert.equal(p.bot.launcherShape, 'square');
  p.bot.launcherShape = 'round';
  assert.equal(toConfig(p.bot).launcherShape, 'round');
  assert.deepEqual(codes(validateBot(p.bot), 'error'), []);
  p.bot.launcherShape = 'triangle';
  assert.ok(validateBot(p.bot).some(i => i.field === 'setting:launcherShape'));
  const old = JSON.parse(exportProjectJson(createProject()));
  delete old.project.bot.launcherShape;
  assert.equal(parseImportText(JSON.stringify(old))[0].bot.launcherShape, 'square');
});

test('端末別の表示: 既定は全端末・設定が出力に反映・不正値はエラー・全て非表示は警告・旧データ互換', () => {
  const p = createProject();
  assert.deepEqual(p.bot.appearance.launcherDevices, { pc: true, tablet: true, mobile: true });
  p.bot.appearance.launcherDevices.mobile = false;
  assert.deepEqual(toConfig(p.bot).appearance.launcherDevices, { pc: true, tablet: true, mobile: false });
  assert.deepEqual(codes(validateBot(p.bot), 'error'), []);
  assert.ok(!codes(validateBot(p.bot), 'warning').includes('devices'));
  p.bot.appearance.launcherDevices = { pc: false, tablet: false, mobile: false };
  assert.ok(codes(validateBot(p.bot), 'warning').includes('devices'));
  p.bot.appearance.launcherDevices = { pc: 'yes', tablet: true, mobile: true };
  assert.ok(validateBot(p.bot).some(i => i.field === 'appearance:launcherDevices' && i.level === 'error'));
  // 新規プロジェクト同士で設定オブジェクトを共有しない
  const a = createProject(), b = createProject();
  a.bot.appearance.launcherDevices.pc = false;
  assert.equal(b.bot.appearance.launcherDevices.pc, true);
  // appearance.launcherDevices を持たない旧データ・不正な型
  const old = JSON.parse(exportProjectJson(createProject()));
  delete old.project.bot.appearance.launcherDevices;
  assert.deepEqual(parseImportText(JSON.stringify(old))[0].bot.appearance.launcherDevices, { pc: true, tablet: true, mobile: true });
  old.project.bot.appearance.launcherDevices = { mobile: 'no' };
  assert.throws(() => parseImportText(JSON.stringify(old)), ImportError);
});

test('名称変更: 書き出しは新形式名・旧名称（ChattyBotter）で書き出したJSONも取り込める', () => {
  const p = createSampleProject();
  const json = exportProjectJson(p);
  assert.ok(json.includes('"format": "kurumi-chatbot-project"'));
  assert.ok(!/chattybotter/i.test(json));
  const legacy = JSON.parse(json);
  legacy.format = 'chattybotter-project';
  assert.equal(parseImportText(JSON.stringify(legacy)).length, 1);
  assert.equal(parseImportText(exportBackupJson([p])).length, 1);
  const legacyBackup = JSON.parse(exportBackupJson([p, createProject()]));
  legacyBackup.format = 'chattybotter-backup';
  assert.equal(parseImportText(JSON.stringify(legacyBackup)).length, 2);
  assert.ok(!/chattybotter/i.test(buildEmbed(toConfig(p.bot), runtimeSource)), '埋め込みソースに旧名称が残らない');
});

test('チャットのフォント: 既定・許可リスト・出力への反映・旧データ互換', () => {
  const p = createProject();
  assert.equal(p.bot.fontFamily, 'default');
  for (const id of ['default', 'inherit', 'gothic', 'mincho', 'rounded']) {
    p.bot.fontFamily = id;
    assert.equal(toConfig(p.bot).fontFamily, id);
    assert.deepEqual(codes(validateBot(p.bot), 'error'), []);
  }
  p.bot.fontFamily = 'Comic Sans; } body { display:none';
  assert.ok(validateBot(p.bot).some(i => i.field === 'setting:fontFamily' && i.level === 'error'));
  const old = JSON.parse(exportProjectJson(createProject()));
  delete old.project.bot.fontFamily;
  assert.equal(parseImportText(JSON.stringify(old))[0].bot.fontFamily, 'default');
});

test('出力ソース: CSSクラス定義・HTML・JSのクラス名がすべて km_ で始まる（設置先サイトと干渉しない）', () => {
  const tpl = runtimeSource.slice(runtimeSource.indexOf('<style>'), runtimeSource.indexOf('</style>'));
  const defined = [...new Set([...tpl.matchAll(/\.([A-Za-z_][\w-]*)/g)].map(m => m[1]).filter(n => !/^\d/.test(n)))];
  assert.ok(defined.length > 30, 'クラス定義を取得できている');
  assert.deepEqual(defined.filter(n => !n.startsWith('km_')), [], 'CSS内に km_ 以外のクラスがある');
  const html = runtimeSource.slice(runtimeSource.indexOf('</style>'), runtimeSource.indexOf('const get = '));
  const used = [...html.matchAll(/class="([^"]+)"/g)].flatMap(m => m[1].split(/\s+/));
  assert.deepEqual(used.filter(n => !n.startsWith('km_')), [], 'HTML内に km_ 以外のクラスがある');
  const js = runtimeSource.slice(runtimeSource.indexOf('const get = '));
  const jsClasses = [...js.matchAll(/(?:className\s*=|classList\.(?:add|remove|toggle|contains)\(|get\()\s*'([^']+)'/g)].flatMap(m => m[1].replace(/\./g, ' ').trim().split(/\s+/));
  assert.ok(jsClasses.length > 20);
  assert.deepEqual(jsClasses.filter(n => !n.startsWith('km_') && !['h2'].includes(n)), [], 'JS内に km_ 以外のクラス指定がある');
  assert.ok(!/id="(?!km_)/.test(html), 'id属性も km_ で始まる');
});

test('AI用プロンプト: 見本JSONは取り込めて、エラーなく出力できる', () => {
  const [project] = parseImportText(EXAMPLE_JSON);
  assert.equal(project.bot.nodes.length, 3);
  assert.deepEqual(codes(validateBot(project.bot), 'error'), []);
  assert.doesNotThrow(() => buildEmbed(toConfig(project.bot), runtimeSource));
});

test('AI用プロンプト: 全業種で必要な要素を含み、長すぎない', () => {
  assert.ok(INDUSTRIES.length >= 10);
  assert.equal(new Set(INDUSTRIES.map(i => i.id)).size, INDUSTRIES.length, '業種idが重複しない');
  for (const industry of INDUSTRIES) {
    const prompt = buildPrompt(industry);
    assert.ok(prompt.includes(EXAMPLE_JSON), industry.id + ': 見本JSON');
    assert.ok(prompt.includes('kurumi-chatbot-project') && prompt.includes('【要確認】') && prompt.includes('"start"'), industry.id);
    for (const topic of industry.topics) assert.ok(prompt.includes(topic), industry.id + ': ' + topic);
    for (const info of industry.info) assert.ok(prompt.includes('・' + info + '：【　】'), industry.id + ': ' + info);
    assert.ok(prompt.length < 4000, industry.id + ' が長すぎる: ' + prompt.length);
    assert.ok(!/(api[_ -]?key|password|パスワード)/i.test(prompt), '認証情報の入力を促さない');
  }
});

test('取り込み: AIが省略しやすい項目は既定値で補い、貼り付けテキストからJSONを取り出せる', () => {
  const minimal = { format: 'kurumi-chatbot-project', schemaVersion: 2, project: { bot: { start: 'a', nodes: [{ id: 'a', message: ['こんにちは'] }, { id: 'b', message: ['やあ'], choices: [] }] } } };
  const [p] = parseImportText(JSON.stringify(minimal));
  assert.equal(p.bot.nodes[0].name, 'a');
  assert.deepEqual(p.bot.nodes[0].choices, []);
  assert.equal(p.bot.typing.minDelay, 650);
  assert.equal(p.bot.primaryColor, '#00a2dc');
  assert.ok(p.id && p.name);
  assert.deepEqual(codes(validateBot(p.bot), 'error'), []);
  // 型が不正な値は、省略とは違い拒否する
  const bad = structuredClone(minimal); bad.project.bot.title = 123;
  assert.throws(() => parseImportText(JSON.stringify(bad)), ImportError);
  const badTyping = structuredClone(minimal); badTyping.project.bot.typing = 'fast';
  assert.throws(() => parseImportText(JSON.stringify(badTyping)), ImportError);
  // 貼り付け: コードブロック・前後の説明文
  const json = JSON.stringify(minimal);
  const fence = '`'.repeat(3);
  for (const text of [json, fence + 'json\n' + json + '\n' + fence, '以下です。\n' + fence + 'json\n' + json + '\n' + fence + '\nご確認ください。', '説明 ' + json + ' 以上']) {
    assert.equal(parseImportText(extractJsonText(text)).length, 1);
  }
  assert.equal(extractJsonText('JSONではない文章'), 'JSONではない文章');
});

test('自動整列の通り道: 保存データに含まれて往復でき、不正なものは取り込みを拒否せず捨てる', () => {
  const p = createSampleProject();
  const choice = p.bot.nodes[0].choices[0];
  p.editor.edgeRoutes = { [choice.id]: { to: choice.next, from: { x: 0, y: 0 }, target: { x: 640, y: 10 }, pts: [{ x: 330, y: 5 }, { x: 570, y: 5 }] } };
  const [back] = parseImportText(exportProjectJson(p));
  assert.deepEqual(back.editor.edgeRoutes[choice.id].pts, [{ x: 330, y: 5 }, { x: 570, y: 5 }]);
  assert.deepEqual(createProject().editor.edgeRoutes, {});
  // 旧データ（edgeRoutes なし）や不正な経路でも取り込める
  const raw = JSON.parse(exportProjectJson(p));
  raw.project.editor.edgeRoutes = { [choice.id]: { to: 1, pts: 'x' }, bad: null, '__proto__': { to: 'a' } };
  assert.deepEqual(parseImportText(JSON.stringify(raw))[0].editor.edgeRoutes, {});
  delete raw.project.editor.edgeRoutes;
  assert.deepEqual(parseImportText(JSON.stringify(raw))[0].editor.edgeRoutes, {});
});

test('初期配置: サンプルや位置のないJSONは位置を未指定のまま保持し（古い格子状の配置を作らない）、位置のあるJSONはそのまま保つ', () => {
  const sample = createSampleProject();
  assert.deepEqual(sample.editor.nodePositions, {});
  // 位置を含まない（AIが作った）JSON
  const [noPos] = parseImportText(EXAMPLE_JSON);
  assert.equal(noPos.bot.nodes.length, 3);
  assert.deepEqual(noPos.editor.nodePositions, {});
  // 一部のノードだけ位置がある場合も、位置が無いノードは未指定
  const withSome = JSON.parse(exportProjectJson(createSampleProject()));
  const [first, second] = withSome.project.bot.nodes;
  withSome.project.editor = { nodePositions: { [first.id]: { x: 10, y: 20 }, [second.id]: { x: 'a', y: 1 } } };
  const [parsed] = parseImportText(JSON.stringify(withSome));
  assert.deepEqual(parsed.editor.nodePositions, { [first.id]: { x: 10, y: 20 } });
  // このツールで書き出した位置つきのJSONは、そのまま保たれる
  const laid = createSampleProject();
  laid.bot.nodes.forEach((n, i) => { laid.editor.nodePositions[n.id] = { x: i * 7, y: i * 3 }; });
  const [round] = parseImportText(exportProjectJson(laid));
  assert.deepEqual(round.editor.nodePositions, laid.editor.nodePositions);
});

// ---- 保存 ----
function memoryArea() {
  const data = {};
  return {
    data,
    async get(keys) {
      if (keys === null) return structuredClone(data);
      const k = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(k.filter(x => x in data).map(x => [x, structuredClone(data[x])]));
    },
    async set(obj) { Object.assign(data, structuredClone(obj)); },
    async remove(k) { delete data[k]; }
  };
}

test('保存: 作成・更新・revision競合・削除・一覧再構築', async () => {
  const area = memoryArea();
  const store = createStore(area);
  const p = createProject('A');
  await store.create(p);
  const saved = await store.save({ ...p, name: 'A2' }, 1);
  assert.equal(saved.revision, 2);
  await assert.rejects(store.save({ ...p, name: 'stale' }, 1), ConflictError);
  assert.equal((await store.load(p.id)).name, 'A2');
  area.data['project:broken'] = { nope: 1 };
  const { projects, broken } = await store.loadAll();
  assert.equal(projects.length, 1);
  assert.equal(broken.length, 1);
  await store.remove(p.id);
  assert.equal((await store.load(p.id)), null);
});

test('保存: 容量超過は保存せず既存データを維持', async () => {
  const area = memoryArea();
  const store = createStore(area);
  const p = createProject('A');
  await store.create(p);
  const big = structuredClone(p);
  big.bot.nodes[0].message = [bubbleOf('あ'.repeat(2000))];
  for (let i = 0; i < 99; i++) { const n = createNode('n' + i); n.message = [bubbleOf('あ'.repeat(2000))]; n.choices = []; big.bot.nodes.push(n); }
  for (let i = 0; i < 20; i++) big.bot.nodes[1 + i].message = Array.from({ length: 10 }, () => bubbleOf('あ'.repeat(2000)));
  await assert.rejects(store.save(big, 1), QuotaError);
  assert.equal((await store.load(p.id)).revision, 1);
});

test('編集ロック: 2つ目は取得できない', async () => {
  const held = new Set();
  const waiting = [];
  const locks = {
    request(name, opts, cb) {
      if (held.has(name)) return cb(null);
      held.add(name);
      return cb({}).then(() => held.delete(name));
    }
  };
  const first = await acquireEditLock('p1', locks);
  assert.ok(first);
  assert.equal(await acquireEditLock('p1', locks), null);
  first.release();
  await new Promise(r => setTimeout(r, 0));
  assert.ok(await acquireEditLock('p1', locks));
  void waiting;
});
