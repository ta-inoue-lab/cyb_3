// 会話フローの自動整列（階層型レイアウト）。DOMに依存しない純粋関数で、単体テストできる。
//
// 手順:
//  1. 列の決定   開始点から深さ優先で「戻る辺」（循環をつくる辺）を見つけて除き、最長経路で列（左→右）を割り当てる
//  2. 長い辺     2列以上またがる辺には、各列に仮の中継点を置き、他のカードを避ける通り道を確保する
//  3. 並び順     隣り合う列どうしで、つながる相手の位置の平均で並べ替えを繰り返し、辺の交差が最も少ない並びを採用する
//  4. 縦位置     カードの高さと選択肢の行の位置を使い、つながる線がなるべく水平になるよう、重ならない範囲で配置する
//  開始点から到達できないノードも、追加の起点として同じ図の中に整列する（つながるノードの近くに置かれる）。開始点へ入る線は、常に「戻る辺」として扱い、開始点を左端に保つ。
//  戻り値: { positions: Map(id → {x,y}), routes: Map('ノードid|選択肢の番号' → { kind, pts }) }
//  routes は線の通り道。
//   kind 'lane'   : 2列以上またがる辺。各列で「カードの左端の手前 → 右端の先」の水平な区間を通り、列の隙間でだけ曲がる
//   kind 'around' : 戻る辺（循環）。ソースの右の隙間から上へ上がり、全体の上のレーンを左へ戻って、ターゲットの左の隙間から入る

export const LAYOUT = Object.freeze({ cardWidth: 220, colGap: 100, cardPad: 20, dummyPad: 6, attach: 18, sweeps: 8, relax: 4, laneGap: 14 });

// nodes: [{ id, choices: [{ next }], height, ports?: number[] }]  ports=各選択肢の行の中心（カード上端からの距離）
export function computeLayout(nodes, startId, options = {}) {
  const cfg = { ...LAYOUT, ...options };
  const byId = new Map(nodes.map(n => [n.id, n]));
  if (!nodes.length) return { positions: new Map(), routes: new Map() };
  const hasStart = byId.has(startId);
  // 開始点を最初の起点にし、到達できないノードは作成順に追加の起点とする
  const { pos, routes } = layoutGroup(nodes.map(n => n.id), hasStart ? [startId] : [], hasStart ? startId : null, byId, cfg);
  const positions = new Map();
  for (const [id, p] of pos) positions.set(id, { x: p.x, y: Math.round(p.y) });
  for (const r of routes.values()) r.pts = r.pts.map(p => ({ x: p.x, y: Math.round(p.y) }));
  return { positions, routes };
}

function layoutGroup(groupIds, rootIds, startId, byId, cfg) {
  const inGroup = new Set(groupIds);

  // ---- 1. 戻る辺の検出と列の割り当て ----
  const color = new Map(); // 1=探索中 2=完了
  const order = [];        // 先行順（初期の並び順に使う）
  const post = [];         // 後行順
  const back = new Set();  // 'from|idx'
  const visit = id => {
    color.set(id, 1);
    order.push(id);
    byId.get(id).choices.forEach((c, idx) => {
      if (!inGroup.has(c.next) || c.next === id) { if (c.next === id) back.add(`${id}|${idx}`); return; }
      if (c.next === startId) { back.add(`${id}|${idx}`); return; } // 開始点は常に左端
      if (!color.has(c.next)) visit(c.next);
      else if (color.get(c.next) === 1) back.add(`${id}|${idx}`);
    });
    color.set(id, 2);
    post.push(id);
  };
  for (const r of rootIds) if (inGroup.has(r) && !color.has(r)) visit(r);
  for (const id of groupIds) if (!color.has(id)) visit(id);

  const layer = new Map(groupIds.map(id => [id, 0]));
  for (const id of [...post].reverse()) {
    byId.get(id).choices.forEach((c, idx) => {
      if (!inGroup.has(c.next) || back.has(`${id}|${idx}`)) return;
      layer.set(c.next, Math.max(layer.get(c.next), layer.get(id) + 1));
    });
  }
  const preorder = new Map(order.map((id, i) => [id, i]));

  // ---- 2. 仮の中継点を入れた層構造 ----
  const items = new Map(); // id -> { id, layer, h, pad, dummy, ports, key }
  for (const id of groupIds) {
    const n = byId.get(id);
    items.set(id, { id, layer: layer.get(id), h: n.height, pad: cfg.cardPad, dummy: false, ports: n.choices.map((_, i) => (n.ports && Number.isFinite(n.ports[i]) ? n.ports[i] : n.height / 2)), key: preorder.get(id) });
  }
  const edges = []; // { from, to, frac, port }  frac=辺の出る位置の目安（0〜1）、port=辺が出るカード内の位置
  let dummyCount = 0;
  const chains = new Map(); // 'id|idx' -> 中継点のid（左から順）
  for (const id of groupIds) {
    const n = byId.get(id);
    const total = n.choices.length;
    n.choices.forEach((c, idx) => {
      if (!inGroup.has(c.next) || back.has(`${id}|${idx}`)) return;
      const frac = (idx + 0.5) / total;
      let prev = id;
      let prevPort = items.get(id).ports[idx];
      let prevFrac = frac;
      const chain = [];
      for (let l = layer.get(id) + 1; l < layer.get(c.next); l++) {
        const d = `__dummy${dummyCount++}`;
        chain.push(d);
        items.set(d, { id: d, layer: l, h: 0, pad: cfg.dummyPad, dummy: true, ports: [0], key: preorder.get(id) + 0.5 });
        edges.push({ from: prev, to: d, frac: prevFrac, port: prevPort });
        prev = d; prevPort = 0; prevFrac = 0.5;
      }
      edges.push({ from: prev, to: c.next, frac: prevFrac, port: prevPort });
      if (chain.length) chains.set(`${id}|${idx}`, chain);
    });
  }
  const maxLayer = Math.max(0, ...[...items.values()].map(i => i.layer));
  const layers = Array.from({ length: maxLayer + 1 }, () => []);
  for (const it of items.values()) layers[it.layer].push(it.id);
  for (const l of layers) l.sort((a, b) => items.get(a).key - items.get(b).key || (a < b ? -1 : 1));
  const inEdges = new Map(), outEdges = new Map();
  for (const id of items.keys()) { inEdges.set(id, []); outEdges.set(id, []); }
  for (const e of edges) { outEdges.get(e.from).push(e); inEdges.get(e.to).push(e); }

  // ---- 3. 交差の削減（平均位置による並べ替えを往復） ----
  const posIn = l => new Map(layers[l].map((id, i) => [id, i]));
  const pairCrossings = l => { // 列 l と l+1 の間の辺の交差数
    const pos = posIn(l), next = posIn(l + 1);
    const segs = [];
    for (const id of layers[l]) for (const e of outEdges.get(id)) segs.push([pos.get(id) + e.frac, next.get(e.to)]);
    let total = 0;
    for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
      if ((segs[i][0] - segs[j][0]) * (segs[i][1] - segs[j][1]) < 0) total++;
    }
    return total;
  };
  const crossings = () => { let total = 0; for (let l = 0; l < maxLayer; l++) total += pairCrossings(l); return total; };
  const local = l => (l > 0 ? pairCrossings(l - 1) : 0) + (l < maxLayer ? pairCrossings(l) : 0);
  const sortBy = (l, keyOf) => {
    const keyed = layers[l].map((id, i) => ({ id, i, k: keyOf(id) }));
    keyed.forEach(k => { if (k.k === null) k.k = k.i; });
    keyed.sort((a, b) => a.k - b.k || a.i - b.i);
    layers[l] = keyed.map(k => k.id);
  };
  let best = layers.map(l => [...l]);
  let bestCross = crossings();
  for (let s = 0; s < cfg.sweeps && bestCross > 0; s++) {
    for (let l = 1; l <= maxLayer; l++) { // 左から右へ: 親の位置に合わせる
      const prev = posIn(l - 1);
      sortBy(l, id => { const es = inEdges.get(id); return es.length ? es.reduce((a, e) => a + prev.get(e.from) + e.frac, 0) / es.length : null; });
    }
    for (let l = maxLayer - 1; l >= 0; l--) { // 右から左へ: 子の位置に合わせる
      const nxt = posIn(l + 1);
      sortBy(l, id => { const es = outEdges.get(id); return es.length ? es.reduce((a, e) => a + nxt.get(e.to), 0) / es.length : null; });
    }
    const c = crossings();
    if (c < bestCross) { bestCross = c; best = layers.map(l => [...l]); }
  }
  for (let l = 0; l <= maxLayer; l++) layers[l] = best[l];
  // 隣り合う2枚を入れ替えて交差が減るなら入れ替える（減らなくなるまで）
  for (let pass = 0; pass < 12; pass++) {
    let improved = false;
    for (let l = 0; l <= maxLayer; l++) {
      for (let i = 0; i + 1 < layers[l].length; i++) {
        const before = local(l);
        [layers[l][i], layers[l][i + 1]] = [layers[l][i + 1], layers[l][i]];
        if (local(l) < before) improved = true;
        else [layers[l][i], layers[l][i + 1]] = [layers[l][i + 1], layers[l][i]];
      }
    }
    if (!improved) break;
  }

  // ---- 4. 縦位置（つながる線をなるべく水平に、カードが重ならない範囲で配置） ----
  const y = new Map();
  for (const l of layers) { let cursor = 0; for (const id of l) { const it = items.get(id); y.set(id, cursor); cursor += it.h + it.pad * 2; } }
  const place = (l, desired) => {
    // 隣り合うカードの間隔を保つ制約のもとで、希望位置との二乗誤差が最小になる位置（等値回帰）
    const list = layers[l];
    const offset = [];
    let acc = 0;
    list.forEach((id, i) => { const it = items.get(id); if (i > 0) { const p = items.get(list[i - 1]); acc += p.h + p.pad + it.pad; } offset.push(acc); });
    const blocks = [];
    list.forEach((id, i) => {
      blocks.push({ sum: desired.get(id) - offset[i], n: 1, first: i });
      while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].n > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].n) {
        const b = blocks.pop(), a = blocks.pop();
        blocks.push({ sum: a.sum + b.sum, n: a.n + b.n, first: a.first });
      }
    });
    for (const b of blocks) for (let i = b.first; i < b.first + b.n; i++) y.set(list[i], b.sum / b.n + offset[i]);
  };
  const attach = id => (items.get(id).dummy ? 0 : cfg.attach);
  for (let r = 0; r < cfg.relax; r++) {
    for (let l = 1; l <= maxLayer; l++) { // 親の出口の高さに、子の入口を合わせる
      const desired = new Map();
      for (const id of layers[l]) {
        const es = inEdges.get(id);
        desired.set(id, es.length ? es.reduce((a, e) => a + y.get(e.from) + e.port, 0) / es.length - attach(id) : y.get(id));
      }
      place(l, desired);
    }
    for (let l = maxLayer - 1; l >= 0; l--) { // 子の入口の高さに、親の出口を合わせる
      const desired = new Map();
      for (const id of layers[l]) {
        const es = outEdges.get(id);
        desired.set(id, es.length ? es.reduce((a, e) => a + y.get(e.to) + attach(e.to) - e.port, 0) / es.length : y.get(id));
      }
      place(l, desired);
    }
  }
  let minY = Infinity;
  for (const id of y.keys()) minY = Math.min(minY, y.get(id)); // 通り道も含めて、座標が負にならないようにそろえる
  const colX = l => l * (cfg.cardWidth + cfg.colGap);
  const out = new Map();
  for (const id of groupIds) out.set(id, { x: colX(layer.get(id)), y: y.get(id) - minY });
  const routes = new Map();
  for (const [key, chain] of chains) {
    const pts = [];
    for (const d of chain) { const l = items.get(d).layer; const yy = y.get(d) - minY; pts.push({ x: colX(l) - 10, y: yy }, { x: colX(l) + cfg.cardWidth + 10, y: yy }); }
    routes.set(key, { kind: 'lane', pts });
  }
  // 戻る辺（自己接続は除く）: 全体の上に専用のレーンを設け、カードを横切らずに戻す。レーンの分だけ全体を下げる
  const backEdges = [];
  for (const id of groupIds) byId.get(id).choices.forEach((c, idx) => { if (back.has(`${id}|${idx}`) && c.next !== id && inGroup.has(c.next)) backEdges.push({ id, idx, next: c.next }); });
  if (backEdges.length) {
    const shift = cfg.laneGap * backEdges.length + 24;
    for (const p of out.values()) p.y += shift;
    for (const r of routes.values()) for (const p of r.pts) p.y += shift;
    backEdges.forEach(({ id, idx, next }, k) => {
      const s = out.get(id), t = out.get(next);
      const laneY = cfg.laneGap * k + 8;
      const sx = s.x + cfg.cardWidth + 16 + (k % 5) * 6, tx = t.x - 16 - (k % 5) * 6; // 同じ隙間を通る線が重ならないよう、少しずつずらす
      routes.set(`${id}|${idx}`, { kind: 'around', pts: [{ x: sx, y: s.y + (byId.get(id).ports && Number.isFinite(byId.get(id).ports[idx]) ? byId.get(id).ports[idx] : byId.get(id).height / 2) }, { x: sx, y: laneY }, { x: tx, y: laneY }, { x: tx, y: t.y + cfg.attach }] });
    });
  }
  return { pos: out, routes };
}
