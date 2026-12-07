// 지도에 올릴 자료
//  - segments  : 도로별 구간을 IC·JC 좌표로 이은 선 + 현재 상태 (정체 색)
//  - directions: 카카오 길찾기 결과를 정리하고, 지나는 고속도로에 이 사이트의 분석(정체·사고·예측)을 붙인다
const kakao = require('./kakao');
const fuzzy = require('./fuzzy');
const { db } = require('./db');

const round = (v, d = 1) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
const kmBetween = (a, b) => {
  const dy = (a.lat - b.lat) * 111, dx = (a.lng - b.lng) * 88;
  return Math.sqrt(dx * dx + dy * dy);
};

let segCache = null;
function segments(analysis) {
  const ov = analysis.overview();
  const stamp = `${ov.updated_ts}|${db.prepare('SELECT COUNT(*) n FROM node_geo WHERE lat IS NOT NULL').get().n}`;
  if (segCache && segCache.stamp === stamp) return segCache.data;
  const roads = [];
  let total = 0, placed = 0;
  for (const r of ov.roads) {
    const pairs = new Map();
    for (const l of analysis.linkStates(r.road_id, r.ts, r.source)) {
      total++;
      const a = kakao.geoOf(l.start_name), b = kakao.geoOf(l.end_name);
      if (!a || !b) continue;
      const km = kmBetween(a, b);
      // 좌표가 엉뚱하게 잡혔을 수 있으니 구간 길이와 크게 다르면 버림
      if (km > 40 || (l.length_m > 0 && km > (l.length_m / 1000) * 2.5 + 3)) continue;
      placed++;
      // 양방향을 한 선으로: 더 나쁜 쪽 상태를 그림
      const k = [fuzzy.canon(l.start_name), fuzzy.canon(l.end_name)].sort().join('|');
      const prev = pairs.get(k);
      if (!prev || l.grade > prev.g) {
        pairs.set(k, { a: [round(a.lat, 5), round(a.lng, 5)], b: [round(b.lat, 5), round(b.lng, 5)], g: l.grade || 0, s: l.spd ? Math.round(l.spd) : null, f: l.start_name, t: l.end_name });
      }
    }
    if (pairs.size) roads.push({ road_id: r.road_id, name: r.name, rank: r.rank, segs: [...pairs.values()] });
  }
  const evs = db.prepare(`SELECT type, detail, road_name, message, lanes, start_at, x, y FROM events
    WHERE last_seen >= (SELECT COALESCE(MAX(value), 0) FROM meta WHERE key = 'its_events_ts') AND x IS NOT NULL AND y IS NOT NULL`).all();
  const data = {
    ts: ov.updated_ts, roads, coverage: { placed, total },
    events: evs.map((e) => ({ kind: /사고/.test(e.type || '') ? '사고' : /공사|작업|보수/.test(e.type || '') ? '공사' : e.type || '기타',
      road: e.road_name, message: e.message, lanes: e.lanes, start_at: e.start_at, lat: e.y, lng: e.x })),
  };
  segCache = { stamp, data };
  return data;
}

// ── 길찾기 ──────────────────────────────────────────
const normRoad = (s) => fuzzy.canon(s).replace(/선$/, '');

function summarizeRoute(route, ourByName, analysis) {
  const roads = route.sections.flatMap((s) => s.roads || []);
  // 지도용 선: 같은 상태끼리 이어 붙임
  const lines = [];
  for (const rd of roads) {
    const g = kakao.GRADE[rd.traffic_state] ?? 0;
    const v = rd.vertexes || [];
    const path = [];
    for (let i = 0; i + 1 < v.length; i += 2) path.push([round(v[i + 1], 6), round(v[i], 6)]);
    if (!path.length) continue;
    const last = lines[lines.length - 1];
    if (last && last.g === g) last.path.push(...path.slice(1)); else lines.push({ g, path });
  }
  // 도로 이름별 구간 (연속된 같은 이름은 합침)
  const legs = [];
  for (const rd of roads) {
    const name = (rd.name || '').trim() || '이름 없는 도로';
    const g = kakao.GRADE[rd.traffic_state] ?? 0;
    let leg = legs[legs.length - 1];
    if (!leg || leg.name !== name) { leg = { name, m: 0, sec: 0, comp: { good: 0, slow: 0, jam: 0, none: 0 } }; legs.push(leg); }
    leg.m += rd.distance; leg.sec += rd.duration;
    leg.comp[['none', 'good', 'slow', 'jam'][g]] += rd.distance / 1000;
  }
  // 짧은 일반도로 구간은 "일반도로"로 묶어 목록을 줄임
  const main = [];
  for (const l of legs) {
    const our = ourByName.get(normRoad(l.name));
    if (!our && l.m < 1500) {
      const last = main[main.length - 1];
      if (last && last.minor) { last.m += l.m; last.sec += l.sec; for (const k in l.comp) last.comp[k] += l.comp[k]; continue; }
      main.push({ ...l, name: '일반도로', minor: true });
      continue;
    }
    main.push({ ...l, our });
  }
  const ev = (id) => analysis.events(id).items;
  const outLegs = main.map((l) => {
    const o = {
      name: l.name, minor: !!l.minor, km: round(l.m / 1000), minutes: Math.max(1, Math.round(l.sec / 60)),
      avg_spd: l.sec > 0 ? Math.round((l.m / 1000) / (l.sec / 3600)) : null,
      composition: Object.fromEntries(Object.entries(l.comp).map(([k, v]) => [k, round(v)])),
    };
    if (l.our) {
      const items = ev(l.our.road_id);
      o.road = { road_id: l.our.road_id, rank: l.our.rank, index: l.our.index, cong_km: l.our.cong_km, slow_km: l.our.slow_km,
        accidents: items.filter((e) => e.kind === '사고').length, works: items.filter((e) => e.kind === '공사').length,
        top: items.filter((e) => e.kind === '사고').slice(0, 2).map((e) => e.message) };
    }
    return o;
  });
  const sum = route.summary;
  const jamKm = outLegs.reduce((a, l) => a + (l.composition.jam || 0), 0);
  const slowKm = outLegs.reduce((a, l) => a + (l.composition.slow || 0), 0);
  return {
    minutes: Math.round(sum.duration / 60), km: round(sum.distance / 1000), toll: sum.fare?.toll ?? null,
    jam_km: round(jamKm), slow_km: round(slowKm), lines, legs: outLegs, secByLeg: main.map((l) => ({ sec: l.sec, our: l.our })),
  };
}

// 출발 시각별 예상: 지나는 고속도로는 이 사이트의 속도 예측 비율을 곱하고, 나머지는 그대로
function departures(analysis, opt) {
  const factorsByRoad = new Map();
  for (const { our } of opt.secByLeg) {
    if (!our || factorsByRoad.has(our.road_id)) continue;
    const d = analysis.roadDetail(our.road_id);
    const per = [];
    for (const dir of d?.dirs || []) {
      const cur = dir.current?.avg_spd;
      const steps = dir.forecast?.steps || [];
      if (!(cur > 0) || !steps.length) continue;
      per.push((h) => {
        if (h === 0) return 1;
        const target = d.ts + h * 60;
        const s = steps.reduce((best, x) => (Math.abs(x.ts - target) < Math.abs(best.ts - target) ? x : best), steps[0]);
        return Math.min(2, Math.max(0.6, cur / s.avg_spd));
      });
    }
    factorsByRoad.set(our.road_id, per);
  }
  if (![...factorsByRoad.values()].some((p) => p.length)) return null;
  const opts = [0, 30, 60, 90, 120].map((h) => {
    let sec = 0;
    for (const { sec: s, our } of opt.secByLeg) {
      const per = our ? factorsByRoad.get(our.road_id) : null;
      const f = per && per.length ? per.reduce((a, fn) => a + fn(h), 0) / per.length : 1;
      sec += s * f;
    }
    return { after_min: h, minutes: Math.round(sec / 60) };
  });
  // 카카오가 준 총 소요시간에 맞춰 비율로 환산 (h=0 이 카카오 소요시간과 같아지게)
  const base = opts[0].minutes || 1;
  for (const o of opts) o.minutes = Math.round(opt.minutes * (o.minutes / base));
  const best = opts.reduce((a, b) => (b.minutes < a.minutes - 1 ? b : a), opts[0]);
  return { options: opts, message: best.after_min === 0 ? '지금 출발이 가장 빠름' : `${best.after_min}분 뒤 출발 시 약 ${opts[0].minutes - best.minutes}분 단축 예상` };
}

async function directions(analysis, from, to) {
  const ov = analysis.overview();
  const ourByName = new Map(ov.roads.map((r) => [normRoad(r.name), r]));
  let routes = await kakao.directions(from, to, 'RECOMMEND', true);
  // 대안이 하나뿐이면 최단 거리 경로도 받아 비교
  if (routes.length < 2) {
    try {
      const more = await kakao.directions(from, to, 'DISTANCE', false);
      for (const r of more) if (!routes.some((x) => Math.abs(x.summary.distance - r.summary.distance) < x.summary.distance * 0.03)) routes = routes.concat(r);
    } catch { /* 대안 없이 진행 */ }
  }
  const options = routes.slice(0, 3).map((r) => summarizeRoute(r, ourByName, analysis))
    .sort((a, b) => a.minutes - b.minutes);
  options.forEach((o, i) => {
    o.label = i === 0 ? '가장 빠름' : `대안 ${i}`;
    o.departures = departures(analysis, o);
    delete o.secByLeg;
  });
  return { ts: ov.updated_ts, options };
}

module.exports = { segments, directions };
