import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, LAYOUT } from '../extension/shared/layout.js';
const place = (nodes, start) => computeLayout(nodes, start).positions;
import { createSampleProject } from '../extension/shared/model.js';

// ---- テスト用の部品 ----
// 長い辺の通り道（各列の水平な区間）が、どのカードとも重ならないか数える
function laneHits(nodes, pos, routes) {
  let hits = 0;
  for (const { kind, pts } of routes.values()) if (kind === 'lane') for (let i = 0; i + 1 < pts.length; i += 2) {
    const [l, r] = [pts[i], pts[i + 1]];
    for (const n of nodes) {
      const p = pos.get(n.id);
      if (l.x < p.x + W && p.x < r.x && p.y <= l.y && l.y <= p.y + n.height) hits++;
    }
  }
  return hits;
}

const W = LAYOUT.cardWidth;
// カードの高さと選択肢の行の位置の簡易モデル（見出し30 + 回答2行60 + 選択肢1行あたり34）
const cardOf = (id, choices) => ({ id, choices: choices.map(next => ({ next })), height: 30 + 60 + 34 * choices.length + 26, ports: choices.map((_, i) => 30 + 60 + 34 * i + 15) });

// 辺（選択肢の行 → 通り道 → 遷移先カードの見出し）を折れ線とみなして、品質を測る。
//   cross: 共通のカードを持たない辺どうしの交差の数  hits: 辺が（端点ではない）別のカードの中を通る回数
function quality(nodes, pos, routes = new Map()) {
  const edges = [];
  for (const n of nodes) n.choices.forEach((c, i) => {
    const to = pos.get(c.next), from = pos.get(n.id);
    if (!to || c.next === n.id) return;
    const via = ((routes.get(`${n.id}|${i}`) || { pts: [] }).pts).map(p => [p.x, p.y]);
    edges.push({ a: n.id, b: c.next, pts: [[from.x + W, from.y + n.ports[i]], ...via, [to.x, to.y + LAYOUT.attach]] });
  });
  const ccw = (p, q, r) => (r[1] - p[1]) * (q[0] - p[0]) - (q[1] - p[1]) * (r[0] - p[0]);
  const segs = edges.flatMap((e, ei) => e.pts.slice(1).map((q, i) => ({ ei, a: e.pts[i], b: q })));
  let cross = 0;
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const s = segs[i], u = segs[j];
    if (s.ei === u.ei) continue;
    const e1 = edges[s.ei], e2 = edges[u.ei];
    if (e1.a === e2.a || e1.a === e2.b || e1.b === e2.a || e1.b === e2.b) continue;
    if (ccw(s.a, s.b, u.a) * ccw(s.a, s.b, u.b) < 0 && ccw(u.a, u.b, s.a) * ccw(u.a, u.b, s.b) < 0) cross++;
  }
  let hits = 0;
  for (const e of edges) for (const n of nodes) {
    if (n.id === e.a || n.id === e.b) continue;
    const p = pos.get(n.id);
    const inside = e.pts.slice(1).some((q, i) => { const s = e.pts[i]; for (let k = 0; k <= 20; k++) { const x = s[0] + (q[0] - s[0]) * k / 20, y = s[1] + (q[1] - s[1]) * k / 20; if (x > p.x && x < p.x + W && y > p.y && y < p.y + n.height) return true; } return false; });
    if (inside) hits++;
  }
  return { cross, hits, total: cross + hits };
}
const runQuality = (nodes, start) => { const r = computeLayout(nodes, start); return quality(nodes, r.positions, r.routes); };

function overlaps(nodes, pos) {
  let count = 0;
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const a = pos.get(nodes[i].id), b = pos.get(nodes[j].id);
    if (a.x < b.x + W && b.x < a.x + W && a.y < b.y + nodes[j].height && b.y < a.y + nodes[i].height) count++;
  }
  return count;
}

// 再現できる乱数（テストが毎回同じ結果になるように）
function rng(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; }

function randomGraph(seed) {
  const r = rng(seed);
  const count = 8 + Math.floor(r() * 30);
  const ids = Array.from({ length: count }, (_, i) => 'n' + i);
  const nodes = ids.map((id, i) => {
    const outs = [];
    const degree = i === count - 1 ? 0 : 1 + Math.floor(r() * 4);
    for (let k = 0; k < degree; k++) {
      const forward = r() < 0.85;
      const t = forward ? Math.min(count - 1, i + 1 + Math.floor(r() * Math.min(6, count - i - 1) || 0)) : Math.floor(r() * (i + 1)); // 一部は戻る辺（循環）
      if (t !== i || !forward) outs.push(ids[t]);
    }
    return cardOf(id, outs);
  });
  return nodes;
}

const sample = () => {
  const p = createSampleProject();
  return { nodes: p.bot.nodes.map(n => cardOf(n.id, n.choices.map(c => c.next))), start: p.bot.start };
};

// 実際のチャットボットに近い形: 木構造（1〜5個の分岐）に、ときどき別の枝への合流がある
function flowGraph(seed) {
  const r = rng(seed);
  const total = 8 + Math.floor(r() * 25);
  const ids = Array.from({ length: total }, (_, i) => 'n' + i);
  const kids = new Map(ids.map(id => [id, []]));
  for (let i = 1; i < total; i++) kids.get(ids[Math.floor(r() * i)]).push(ids[i]);   // 親は必ず先のノード（木）
  for (let i = 0; i < total; i++) if (r() < 0.25 && i + 2 < total) kids.get(ids[i]).push(ids[i + 2 + Math.floor(r() * (total - i - 2))]); // 合流
  return ids.map(id => cardOf(id, [...new Set(kids.get(id))].slice(0, 6)));
}

// 品質の上限（回帰を検知するための基準。実測値に余裕を持たせている）
const LIMIT_FLOW_CROSS = 90, LIMIT_FLOW_WORST = 8, LIMIT_DENSE_CROSS = 2700;

// ---- テスト ----
test('サンプル: 線がカードを横切らず、交差は最小限で、カードが重ならない', () => {
  const { nodes, start } = sample();
  const r = computeLayout(nodes, start);
  const q = quality(nodes, r.positions, r.routes);
  assert.equal(q.hits, 0, '線がカードを横切らない');
  assert.ok(q.cross <= 1, `交差は最小限（${q.cross}）`);
  assert.equal(overlaps(nodes, r.positions), 0);
  assert.equal(r.positions.size, nodes.length);
});

test('開始点は左端、辺は（循環を除き）左から右へ向かう', () => {
  const { nodes, start } = sample();
  const pos = place(nodes, start);
  assert.equal(pos.get(start).x, 0);
  assert.ok([...pos.values()].every(v => v.x >= 0));
  for (const n of nodes) for (const c of n.choices) assert.ok(pos.get(c.next).x > pos.get(n.id).x, `${n.id} → ${c.next}`);
});

test('実際のフローに近い100通り: 重ならず、線がカードを横切らず、交差が少ない', () => {
  let cross = 0, hits = 0, worst = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const nodes = flowGraph(seed);
    const r = computeLayout(nodes, 'n0');
    assert.equal(overlaps(nodes, r.positions), 0, 'カードの重なり seed ' + seed);
    const q = quality(nodes, r.positions, r.routes);
    cross += q.cross; hits += q.hits; worst = Math.max(worst, q.cross);
  }
  assert.equal(hits, 0, '線がカードを横切る回数');
  assert.ok(cross <= LIMIT_FLOW_CROSS, `交差の合計 ${cross}`);
  assert.ok(worst <= LIMIT_FLOW_WORST, `最悪のケースの交差 ${worst}`);
});

test('密で循環もあるランダムな100通り: 重ならず、線がカードを横切らない', () => {
  let cross = 0, hits = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const nodes = randomGraph(seed);
    const r = computeLayout(nodes, 'n0');
    assert.equal(r.positions.size, nodes.length, 'seed ' + seed);
    assert.equal(overlaps(nodes, r.positions), 0, 'カードの重なり seed ' + seed);
    for (const v of r.positions.values()) assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y));
    const q = quality(nodes, r.positions, r.routes);
    cross += q.cross; hits += q.hits;
  }
  assert.ok(hits <= 5, '線がカードを横切る回数: ' + hits);
  assert.ok(cross <= LIMIT_DENSE_CROSS, `交差の合計 ${cross}`);
});

test('循環・自己接続・到達できないノード・存在しない遷移先でも崩れない', () => {
  const nodes = [
    cardOf('start', ['a', 'b']), cardOf('a', ['b', 'start']), cardOf('b', ['b', 'c', 'missing']), cardOf('c', []),
    cardOf('orphan1', ['orphan2']), cardOf('orphan2', ['orphan1']), cardOf('lonely', [])
  ];
  const pos = place(nodes, 'start');
  assert.equal(pos.size, nodes.length);
  assert.equal(overlaps(nodes, pos), 0);
  assert.equal(pos.get('start').x, 0);
  // 到達できないノードも図の中に置かれ、開始点は左端のまま
  assert.equal(pos.get('start').x, 0);
  for (const id of ['orphan1', 'orphan2', 'lonely']) assert.ok(Number.isFinite(pos.get(id).x) && pos.get(id).y >= 0, id);
  // 到達できないノードから開始点への辺があっても、開始点は動かない
  const withBack = [cardOf('start', ['a']), cardOf('a', []), cardOf('orphan', ['start', 'a'])];
  const p2 = place(withBack, 'start');
  assert.equal(p2.get('start').x, 0);
  assert.equal(overlaps(withBack, p2), 0);
});

test('選択肢が多い（背の高い）カードどうしでも重ならない', () => {
  const kids = Array.from({ length: 10 }, (_, i) => 'k' + i);
  const nodes = [cardOf('root', kids), ...kids.map(k => cardOf(k, ['x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8', 'x9', 'x10'])), ...Array.from({ length: 10 }, (_, i) => cardOf('x' + (i + 1), []))];
  const pos = place(nodes, 'root');
  assert.equal(overlaps(nodes, pos), 0);
});

test('2列以上にまたがる辺があっても、途中の列のカードを避ける（重ならない）', () => {
  const nodes = [cardOf('s', ['a', 'z']), cardOf('a', ['b']), cardOf('b', ['c']), cardOf('c', ['z']), cardOf('z', [])];
  const pos = place(nodes, 's');
  assert.equal(overlaps(nodes, pos), 0);
  assert.equal(pos.get('z').x, 4 * (W + LAYOUT.colGap));
});

test('結果は毎回同じ（決定的）で、100ノードでも十分速い', () => {
  const nodes = Array.from({ length: 100 }, (_, i) => cardOf('n' + i, [i + 1, i + 2, i + 7].filter(t => t < 100).map(t => 'n' + t)));
  const t0 = performance.now();
  const a = place(nodes, 'n0');
  const elapsed = performance.now() - t0;
  const b = place(nodes, 'n0');
  assert.deepEqual([...a], [...b]);
  assert.ok(elapsed < 1500, `処理時間 ${Math.round(elapsed)}ms`);
  assert.equal(overlaps(nodes, a), 0);
});

test('入力が空・開始点が存在しなくても例外にならない', () => {
  assert.equal(place([], 'x').size, 0);
  const nodes = [cardOf('a', ['b']), cardOf('b', [])];
  assert.equal(place(nodes, 'missing').size, 2);
});

test('長い辺の通り道: 開始点から遠い列への辺は、途中の列のカードを避ける', () => {
  const { nodes, start } = sample();
  const { positions, routes } = computeLayout(nodes, start);
  assert.ok(routes.size >= 1, '2列以上またがる辺がある');
  assert.equal(laneHits(nodes, positions, routes), 0);
  for (const { kind, pts } of routes.values()) {
    assert.equal(kind, 'lane');
    assert.equal(pts.length % 2, 0);
    for (let i = 0; i < pts.length; i += 2) { assert.equal(pts[i].y, pts[i + 1].y, '各列では水平'); assert.ok(pts[i].x < pts[i + 1].x); }
    for (let i = 2; i < pts.length; i += 2) assert.ok(pts[i].x > pts[i - 1].x, '左から右へ進む');
  }
});

test('通り道はランダムな100通りでも、カードを横切らない', () => {
  let hits = 0, total = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const nodes = flowGraph(seed);
    const { positions, routes } = computeLayout(nodes, 'n0');
    hits += laneHits(nodes, positions, routes);
    total += routes.size;
    for (const { pts } of routes.values()) for (const p of pts) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && p.y >= 0);
  }
  assert.ok(total > 50, '検証対象の長い辺が十分ある: ' + total);
  assert.equal(hits, 0, 'カードを横切る通り道: ' + hits);
});

test('戻る選択肢（循環）: 全体の上のレーンを通り、カードを横切らない', () => {
  // 最初 → 料金 → 詳細、詳細と料金から「最初に戻る」。さらに自己接続も混ぜる
  const nodes = [cardOf('start', ['price', 'faq']), cardOf('price', ['detail', 'start']), cardOf('detail', ['start', 'detail']), cardOf('faq', ['start'])];
  const { positions, routes } = computeLayout(nodes, 'start');
  const around = [...routes.entries()].filter(([, r]) => r.kind === 'around');
  assert.equal(around.length, 3, '自己接続を除く戻る辺は3本');
  assert.ok(!routes.has('detail|1'), '自己接続はエディタ側の専用の曲線で描く');
  const top = Math.min(...[...positions.values()].map(p => p.y));
  const colWidth = W + LAYOUT.colGap;
  for (const [, { pts }] of around) {
    assert.equal(pts.length, 4);
    assert.ok(pts[1].y < top && pts[2].y < top, 'レーンはすべてのカードより上');
    assert.equal(pts[0].x, pts[1].x); assert.equal(pts[2].x, pts[3].x); // 上り・下りは垂直
    assert.ok(pts[2].x < pts[1].x, '左へ戻る');
    for (const p of [pts[0], pts[3]]) assert.ok(((p.x % colWidth) + colWidth) % colWidth > W - 0.001 || ((p.x % colWidth) + colWidth) % colWidth < 1, '垂直部分は列の隙間を通る: ' + p.x);
  }
  assert.ok([...positions.values()].every(p => p.y >= 0));
  const q = quality(nodes, positions, routes);
  assert.equal(q.hits, 0, '戻る線がカードを横切らない');
  assert.equal(overlaps(nodes, positions), 0);
});
