// 출발지 → 도착지 경로 비교
//  - 도로망: 각 구간(링크)을 "시작 지점 → 끝 지점" 방향 간선으로, 이름이 같은 지점(예: 신갈JC)을 도로 사이 연결점으로 본다
//  - 비용: 현재 속도로 계산한 통행시간 (속도 정보가 없으면 원활 속도로 가정) + 다른 도로로 갈아탈 때 2분
//  - 대안: 찾은 경로의 구간 비용을 높여 다시 찾는 방식으로, 앞의 경로와 많이 겹치지 않는 경로를 최대 3개까지
const { ruleFor, GRADE_LABEL } = require('./rules');
const fuzzy = require('./fuzzy');

const TRANSFER_SEC = 120;
const round = (v, d = 1) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

let cache = null;

// analysis 를 인자로 받아 순환 참조를 피한다
function graph(analysis) {
  const ov = analysis.overview();
  const stamp = ov.roads.map((r) => r.ts).sort().join(',');
  if (cache && cache.stamp === stamp && Date.now() - cache.at < 60000) return cache;

  const nodes = new Map(); // key → { name, roads:Set }
  const edges = []; // { id, from, to, road, roadName, dir, link }
  const roadInfo = new Map();
  for (const r of ov.roads) {
    roadInfo.set(r.road_id, { name: r.name, rank: r.rank, source: r.source });
    const free = ruleFor(r.rank).freeFlow;
    for (const l of analysis.linkStates(r.road_id, r.ts, r.source)) {
      if (!l.start_name || !l.end_name || !(l.length_m > 0)) continue;
      const a = fuzzy.canon(l.start_name), b = fuzzy.canon(l.end_name);
      if (!a || !b || a === b) continue;
      for (const [k, name] of [[a, l.start_name], [b, l.end_name]]) {
        if (!nodes.has(k)) nodes.set(k, { key: k, name, roads: new Set() });
        nodes.get(k).roads.add(r.road_id);
      }
      const km = l.length_m / 1000;
      const spd = l.spd > 0 ? l.spd : null;
      edges.push({
        id: edges.length, from: a, to: b, road: r.road_id, dir: l.dir,
        km, spd, grade: l.grade || 0, sec: (km / (spd || free)) * 3600, freeSec: (km / free) * 3600,
        start: l.start_name, end: l.end_name,
      });
    }
  }
  const out = new Map(); // `${node}|${road}` → edges
  for (const e of edges) {
    const k = `${e.from}|${e.road}`;
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(e);
  }
  cache = { stamp, at: Date.now(), nodes, edges, out, roadInfo, ov };
  return cache;
}

// 작은 이진 힙
class Heap {
  constructor() { this.a = []; }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() {
    const a = this.a; const top = a[0]; const last = a.pop();
    if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } }
    return top;
  }
  get size() { return this.a.length; }
}

// 상태 = 지점|도로. 같은 지점에서 다른 도로로 옮기면 TRANSFER_SEC
function shortest(g, from, to, weight) {
  const dist = new Map(), prev = new Map();
  const h = new Heap();
  for (const road of g.nodes.get(from).roads) { const s = `${from}|${road}`; dist.set(s, 0); h.push([0, s]); }
  let goal = null;
  while (h.size) {
    const [d, s] = h.pop();
    if (d > (dist.get(s) ?? Infinity)) continue;
    const [node, road] = s.split('|');
    if (node === to) { goal = s; break; }
    for (const e of g.out.get(s) || []) {
      const t = `${e.to}|${e.road}`, nd = d + weight(e);
      if (nd < (dist.get(t) ?? Infinity)) { dist.set(t, nd); prev.set(t, { s, e }); h.push([nd, t]); }
    }
    for (const other of g.nodes.get(node).roads) {
      if (other === road) continue;
      const t = `${node}|${other}`, nd = d + TRANSFER_SEC;
      if (nd < (dist.get(t) ?? Infinity)) { dist.set(t, nd); prev.set(t, { s, e: null }); h.push([nd, t]); }
    }
  }
  if (!goal) return null;
  const path = [];
  for (let s = goal; prev.has(s); s = prev.get(s).s) if (prev.get(s).e) path.push(prev.get(s).e);
  return path.reverse();
}

// 경로 → 도로별 구간 묶음과 요약
function describe(g, path, events) {
  const legs = [];
  for (const e of path) {
    let leg = legs[legs.length - 1];
    if (!leg || leg.road_id !== e.road) {
      const info = g.roadInfo.get(e.road);
      leg = { road_id: e.road, road: info.name, rank: info.rank, from: e.start, to: e.end, km: 0, sec: 0, freeSec: 0, cong_km: 0, slow_km: 0, links: [] };
      legs.push(leg);
    }
    leg.to = e.end;
    leg.km += e.km; leg.sec += e.sec; leg.freeSec += e.freeSec;
    if (e.grade === 3) leg.cong_km += e.km; else if (e.grade === 2) leg.slow_km += e.km;
    leg.links.push(e);
  }
  let km = 0, sec = TRANSFER_SEC * Math.max(0, legs.length - 1), freeSec = sec, cong = 0, slow = 0;
  const outLegs = legs.map((l) => {
    km += l.km; sec += l.sec; freeSec += l.freeSec; cong += l.cong_km; slow += l.slow_km;
    // 이어진 지체·정체 구간 묶기
    const jams = [];
    for (const e of l.links) {
      const last = jams[jams.length - 1];
      if (e.grade >= 2) {
        if (last && last.open) { last.to = e.end; last.km += e.km; last.sec += e.sec; last.grade = Math.max(last.grade, e.grade); }
        else jams.push({ from: e.start, to: e.end, km: e.km, sec: e.sec, grade: e.grade, open: true });
      } else if (last) last.open = false;
    }
    const ev = events(l.road_id).items;
    return {
      road_id: l.road_id, road: l.road, rank: l.rank, from: l.from, to: l.to,
      km: round(l.km), minutes: round(l.sec / 60, 0), avg_spd: l.sec > 0 ? round(l.km / (l.sec / 3600), 0) : null,
      cong_km: round(l.cong_km), slow_km: round(l.slow_km),
      composition: { good: round(l.km - l.cong_km - l.slow_km - l.links.filter((e) => !e.grade).reduce((a, e) => a + e.km, 0)), slow: round(l.slow_km), jam: round(l.cong_km), none: round(l.links.filter((e) => !e.grade).reduce((a, e) => a + e.km, 0)) },
      jams: jams.filter((j) => j.km >= 0.3).sort((a, b) => b.grade - a.grade || b.km - a.km).slice(0, 5)
        .map((j) => ({ from: j.from, to: j.to, km: round(j.km), avg_spd: j.sec > 0 ? round(j.km / (j.sec / 3600), 0) : null, grade: j.grade, grade_label: GRADE_LABEL[j.grade] })),
      events: { accidents: ev.filter((e) => e.kind === '사고').length, works: ev.filter((e) => e.kind === '공사').length,
        top: ev.filter((e) => e.kind === '사고').slice(0, 3).map((e) => ({ kind: e.kind, message: e.message, detail: e.detail })) },
    };
  });
  return {
    legs: outLegs,
    km: round(km), minutes: round(sec / 60, 0), free_minutes: round(freeSec / 60, 0), delay_minutes: Math.max(0, round((sec - freeSec) / 60, 0)),
    cong_km: round(cong), slow_km: round(slow), roads: outLegs.map((l) => l.road),
    edgeIds: path.map((e) => e.id),
  };
}

// 지점 이름 후보 (자동완성, 출발·도착 해석)
function places(analysis, q, limit = 8) {
  const g = graph(analysis);
  const p = fuzzy.prepare(q);
  const hits = [];
  for (const n of g.nodes.values()) {
    const s = fuzzy.score(p, n.name);
    if (s > 0) hits.push({ s, n });
  }
  // 점수 → IC·TG 우선(출발·도착으로 쓰기 좋음) → 지나는 도로 많은 순
  hits.sort((a, b) => b.s - a.s || Number(/jc$/i.test(a.n.name)) - Number(/jc$/i.test(b.n.name)) || b.n.roads.size - a.n.roads.size || a.n.name.localeCompare(b.n.name, 'ko'));
  return hits.slice(0, limit).map(({ s, n }) => ({
    name: n.name, key: n.key, score: s, roads: [...n.roads].map((id) => g.roadInfo.get(id)?.name).filter(Boolean),
  }));
}

function route(analysis, fromQ, toQ) {
  const g = graph(analysis);
  const fromC = places(analysis, fromQ, 5), toC = places(analysis, toQ, 5);
  const base = { from: fromC[0] || null, to: toC[0] || null, from_candidates: fromC, to_candidates: toC, options: [] };
  if (!fromC.length || !toC.length) return { ...base, error: !fromC.length ? '출발지를 찾지 못함' : '도착지를 찾지 못함' };
  if (fromC[0].key === toC[0].key) return { ...base, error: '출발지와 도착지가 같음' };

  const penalty = new Map();
  const options = [];
  const events = (id) => analysis.events(id);
  for (let i = 0; i < 8 && options.length < 3; i++) {
    const path = shortest(g, fromC[0].key, toC[0].key, (e) => e.sec * (penalty.get(e.id) || 1));
    if (!path || !path.length) break;
    const d = describe(g, path, events);
    // 이미 찾은 경로와 거리 기준 70% 넘게 겹치면 버림
    const ids = new Set(d.edgeIds);
    const similar = options.some((o) => {
      const shared = o.edgeIds.filter((id) => ids.has(id)).reduce((a, id) => a + g.edges[id].km, 0);
      return shared / Math.min(o.km, d.km) > 0.7;
    });
    if (!similar) options.push(d);
    for (const id of d.edgeIds) penalty.set(id, (penalty.get(id) || 1) * 1.6);
  }
  if (!options.length) return { ...base, error: '두 지점을 잇는 고속도로 경로를 찾지 못함 (수집 중인 도로망 밖일 수 있음)' };

  options.sort((a, b) => a.minutes - b.minutes);
  const best = options[0];
  // 너무 돌아가는 대안은 빼기 (가장 빠른 경로의 1.5배 또는 +40분 초과)
  for (let i = options.length - 1; i > 0; i--) {
    if (options[i].minutes > Math.max(best.minutes * 1.5, best.minutes + 15) && options[i].minutes > best.minutes + 40) options.splice(i, 1);
  }
  return {
    ...base,
    ts: Math.max(...g.ov.roads.map((r) => r.ts)),
    options: options.map((o, i) => {
      const { edgeIds, ...rest } = o;
      return { ...rest, label: i === 0 ? '가장 빠름' : `+${o.minutes - best.minutes}분`, compare: i === 0 ? null : { minutes: o.minutes - best.minutes, km: round(o.km - best.km), cong_km: round(o.cong_km - best.cong_km) } };
    }),
  };
}

module.exports = { route, places };
