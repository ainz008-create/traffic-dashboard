// 지도용 구간 좌표, 길찾기 결과 가공
const kakao = require('./kakao');
const fuzzy = require('./fuzzy');
const { db } = require('./db');

const round = (v, d = 1) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
const { kmBetween } = require('./insights');

const segCache = new Map();
const getGeom = db.prepare('SELECT path, ok FROM seg_geom WHERE key = ?');
const putGeom = db.prepare('INSERT OR REPLACE INTO seg_geom (key, path, ok, tried_at) VALUES (?, ?, ?, ?)');

// 점 줄이기 (Douglas-Peucker, 위경도 단위 허용 오차)
function simplify(pts, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const [ay, ax] = pts[i], [by, bx] = pts[j];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1e-12;
    let best = -1, bd = 0;
    for (let k = i + 1; k < j; k++) {
      const d = Math.abs(dy * (pts[k][1] - ax) - dx * (pts[k][0] - ay)) / len;
      if (d > bd) { bd = d; best = k; }
    }
    if (bd > tol) { keep[best] = 1; stack.push([i, best], [best, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}

// 구간 실제 모양: 카카오 길찾기로 두 지점 사이 경로를 받아 그 도로 이름에 해당하는 부분만 저장
let filling = false;
async function fillGeometry(analysis, limit) {
  if (filling || !kakao.enabled() || analysis.currentAsOf()) return 0;
  filling = true;
  let done = 0;
  try {
    const now = Math.floor(Date.now() / 1000);
    const data = segments(analysis);
    for (const r of data.roads) {
      const base = normRoad(r.name);
      for (const sg of r.segs) {
        if (done >= limit) return done;
        const key = `${r.road_id}|${[fuzzy.canon(sg.f), fuzzy.canon(sg.t)].sort().join('|')}`;
        const old = getGeom.get(key);
        if (old && (old.ok || now - (db.prepare('SELECT tried_at FROM seg_geom WHERE key = ?').get(key)?.tried_at || 0) < 7 * 86400)) continue;
        done++;
        let routes;
        try { routes = await kakao.directions({ lat: sg.a[0], lng: sg.a[1] }, { lat: sg.b[0], lng: sg.b[1] }, 'RECOMMEND', false); }
        catch (e) {
          if (/429|quota|한도/i.test(e.message)) { console.warn('[카카오] 길찾기 쿼터 소진, 도로 모양 받기 중단'); return done; }
          putGeom.run(key, null, 0, now); continue;
        }
        const roads = (routes[0]?.sections || []).flatMap((x) => x.roads || []);
        const toPts = (rds) => rds.flatMap((rd) => { const v = rd.vertexes || [], o = []; for (let i = 0; i + 1 < v.length; i += 2) o.push([v[i + 1], v[i]]); return o; });
        // 그 도로 구간만 (IC 진출입로·일반도로 제외)
        const match = roads.filter((rd) => { const n = normRoad(rd.name || ''); return n && (n.includes(base) || base.includes(n)); });
        let pts = toPts(match.length ? match : []);
        if (pts.length < 2) {
          // 이름이 안 맞으면 경로 전체가 직선거리와 크게 다르지 않을 때만 사용
          const dist = roads.reduce((a, rd) => a + (rd.distance || 0), 0) / 1000;
          const straight = kmBetween({ lat: sg.a[0], lng: sg.a[1] }, { lat: sg.b[0], lng: sg.b[1] });
          pts = dist > 0 && dist <= straight * 1.6 + 1 ? toPts(roads) : [];
        }
        // 두 지점에 가장 가까운 점 사이만 남김 (경로 앞뒤의 진출입 부분 제거)
        if (pts.length >= 2) {
          const near = (lat, lng) => pts.reduce((bi, p, i) => ((p[0] - lat) ** 2 + (p[1] - lng) ** 2 < (pts[bi][0] - lat) ** 2 + (pts[bi][1] - lng) ** 2 ? i : bi), 0);
          const ia = near(sg.a[0], sg.a[1]), ib = near(sg.b[0], sg.b[1]);
          pts = pts.slice(Math.min(ia, ib), Math.max(ia, ib) + 1);
        }
        if (pts.length >= 2) {
          const path = simplify(pts, 0.00012).map(([y, x]) => [round(y, 5), round(x, 5)]);
          putGeom.run(key, JSON.stringify(path), 1, now);
        } else putGeom.run(key, null, 0, now);
        await new Promise((res) => setTimeout(res, 150));
      }
    }
  } finally {
    filling = false;
    if (done) console.log(`[카카오] 도로 모양 ${done}개 처리 (저장 ${db.prepare('SELECT COUNT(*) n FROM seg_geom WHERE ok = 1').get().n}개)`);
  }
  return done;
}
function segments(analysis) {
  const ov = analysis.overview();
  const stamp = `${ov.updated_ts}|${db.prepare('SELECT COUNT(*) n FROM node_geo WHERE lat IS NOT NULL').get().n}|${db.prepare('SELECT COUNT(*) n FROM seg_geom WHERE ok = 1').get().n}`;
  if (segCache.has(stamp)) return segCache.get(stamp);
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
      const gk = `${r.road_id}|${k}`;
      const prev = pairs.get(k);
      if (!prev || l.grade > prev.g) {
        const geom = getGeom.get(gk);
        pairs.set(k, { a: [round(a.lat, 5), round(a.lng, 5)], b: [round(b.lat, 5), round(b.lng, 5)], g: l.grade || 0, s: l.spd ? Math.round(l.spd) : null, f: l.start_name, t: l.end_name, id: l.link_id, d: l.dir,
          ...(geom?.ok ? { p: JSON.parse(geom.path) } : {}) });
      }
    }
    if (pairs.size) roads.push({ road_id: r.road_id, name: r.name, rank: r.rank, segs: [...pairs.values()] });
  }
  const at = analysis.currentAsOf();
  const evs = at
    ? db.prepare(`SELECT type, detail, road_name, message, lanes, start_at, x, y FROM events
        WHERE first_seen <= ? AND last_seen >= ? AND x IS NOT NULL AND y IS NOT NULL`).all(at + 900, at - 1800)
    : db.prepare(`SELECT type, detail, road_name, message, lanes, start_at, x, y FROM events
        WHERE last_seen >= (SELECT COALESCE(MAX(value), 0) FROM meta WHERE key = 'its_events_ts') AND x IS NOT NULL AND y IS NOT NULL`).all();
  const data = {
    ts: ov.updated_ts, roads, coverage: { placed, total },
    events: evs.map((e) => ({ kind: /사고/.test(e.type || '') ? '사고' : /공사|작업|보수/.test(e.type || '') ? '공사' : e.type || '기타',
      road: e.road_name, message: e.message, lanes: e.lanes, start_at: e.start_at, lat: e.y, lng: e.x })),
  };
  segCache.set(stamp, data);
  if (segCache.size > 60) segCache.delete(segCache.keys().next().value);
  return data;
}

// 길찾기
const normRoad = (s) => fuzzy.canon(s).replace(/선$/, '');

// ── 경로 위 고속도로 구간 ──
const HW = /고속(도로|국도)/;
const isHighway = (name, our) => HW.test(name || '') || String(our?.rank) === '101';
const PLACE = /(IC|JC|TG|나들목|분기점|톨게이트|요금소)$/i;
const shortPlace = (n) => n.trim().replace(/나들목$/, 'IC').replace(/분기점$/, 'JC').replace(/(톨게이트|요금소)$/, 'TG');

// 카카오 도로명 → 노선 번호 (도로 이름에서 "고속도로"를 뺀 이름 기준)
const ROUTE_NO = {
  경부: 1, 남해: 10, 광주대구: 12, 무안광주: 12, 서해안: 15, 울산: 16, 새만금포항: 20, 호남: 25, 순천완주: 27, 세종포천: 29,
  당진영덕: 30, 중부: 35, 제2중부: 37, 평택제천: 40, 중부내륙: 45, 영동: 50, 광주원주: 52, 중앙: 55, 서울양양: 60, 동해: 65,
  수도권제1순환: 100, 서울외곽순환: 100, 남해제1지선: 102, 남해제2지선: 104, 제2경인: 110, 경인: 120, 인천국제공항: 130,
  서천공주: 151, 평택시흥: 153, 호남지선: 251, 대전남부순환: 300, 수도권제2순환: 400, 중부내륙지선: 451, 중앙지선: 551,
  부산외곽순환: 600, 대구외곽순환: 700,
};
const routeNoOf = (name) => ROUTE_NO[(name || '').replace(/\s|\(.*\)/g, '').replace(/고속(도로|국도)$/, '').replace(/선$/, '')] ?? null;

// IC·JC 좌표 (지도에 정체 구간 그리려고 찾아 둔 것) 10분마다 다시 읽음
let placeRows = { at: 0, rows: [] };
function placeList() {
  if (Date.now() - placeRows.at > 600000) {
    const rows = db.prepare('SELECT name, lat, lng FROM node_geo WHERE lat IS NOT NULL').all().filter((r) => r.name && PLACE.test(r.name.trim()));
    placeRows = { at: Date.now(), rows };
  }
  return placeRows.rows;
}

// 4km 안에서 가장 가까운 IC·JC. 그 도로 위 지점이면 우선, 고속도로끼리 갈아타는 곳이면 JC 우선
function nearestPlace(pt, onRoad, wantJC) {
  let best = null;
  for (const r of placeList()) {
    if (Math.abs(r.lat - pt.lat) > 0.04 || Math.abs(r.lng - pt.lng) > 0.05) continue;
    const d = kmBetween(r, pt);
    if (d > 4) continue;
    let s = d;
    if (onRoad?.has(fuzzy.canon(r.name))) s -= 1.5;
    if (/(JC|분기점)$/i.test(r.name.trim()) === !!wantJC) s -= 0.7;
    if (!best || s < best.s) best = { s, name: shortPlace(r.name) };
  }
  return best?.name || null;
}

const firstPt = (rd) => { const v = rd.vertexes || []; return v.length >= 2 ? { lat: v[1], lng: v[0] } : null; };
const lastPt = (rd) => { const v = rd.vertexes || []; return v.length >= 2 ? { lat: v[v.length - 1], lng: v[v.length - 2] } : null; };

// 고속도로 구간 앞(뒤) 2.5km 안의 진출입로: 이름이 "OOIC", "OO분기점" 이면 그대로 쓰고, 다른 고속도로가 붙어 있으면 JC 로 본다
function rampInfo(roads, i, step, selfName) {
  let m = 0, name = null, hw = false;
  for (; i >= 0 && i < roads.length && m < 2500; i += step) {
    const n = (roads[i].name || '').trim();
    if (!name && PLACE.test(n)) name = shortPlace(n);
    if (n !== selfName && HW.test(n)) { hw = true; break; }
    m += roads[i].distance || 0;
  }
  return { name, hw };
}

function highwayLeg(roads, leg, onRoad) {
  const rs = roads.slice(leg.i0, leg.i1 + 1);
  const pts = [];
  for (const rd of rs) { const v = rd.vertexes || []; for (let i = 0; i + 1 < v.length; i += 2) pts.push([v[i + 1], v[i]]); }
  if (pts.length < 2) return null;
  const start = { lat: pts[0][0], lng: pts[0][1] }, end = { lat: pts[pts.length - 1][0], lng: pts[pts.length - 1][1] };
  const before = rampInfo(roads, leg.i0 - 1, -1, leg.name), after = rampInfo(roads, leg.i1 + 1, 1, leg.name);
  // 구간 안의 지체·정체: 진입 후 몇 km 지점부터 몇 km
  const jams = [];
  let d = 0, run = null;
  const close = () => {
    if (run && run.m >= 500) {
      jams.push({ at_km: round(run.d / 1000), km: round(run.m / 1000), grade: run.g, avg_spd: run.sec > 0 ? Math.round(run.m / 1000 / (run.sec / 3600)) : null,
        near: run.pt ? nearestPlace(run.pt, onRoad, false) : null });
    }
    run = null;
  };
  for (const rd of rs) {
    const g = kakao.GRADE[rd.traffic_state] ?? 0;
    if (g >= 2) {
      if (!run) run = { d, m: 0, sec: 0, g, pt: firstPt(rd) };
      run.m += rd.distance; run.sec += rd.duration; run.g = Math.max(run.g, g);
    } else close();
    d += rd.distance;
  }
  close();
  return {
    raw: pts,
    no: routeNoOf(leg.name),
    from: before.name || nearestPlace(start, onRoad, before.hw), to: after.name || nearestPlace(end, onRoad, after.hw),
    via_jc: { from: before.hw, to: after.hw },
    start: [round(start.lat, 6), round(start.lng, 6)], end: [round(end.lat, 6), round(end.lng, 6)],
    path: simplify(pts, 0.00004).map(([y, x]) => [round(y, 6), round(x, 6)]),
    jams: jams.sort((a, b) => b.grade - a.grade || b.km - a.km).slice(0, 4).sort((a, b) => a.at_km - b.at_km),
  };
}

// 점을 경로 위에 투영: 경로 시작부터 몇 km 지점인지(at), 경로에서 얼마나 떨어졌는지(off)
function projector(pts) {
  const xy = pts.map(([la, ln]) => [ln * 88, la * 111]);
  const cum = [0];
  for (let i = 1; i < xy.length; i++) cum.push(cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
  return (lat, lng) => {
    const px = lng * 88, py = lat * 111;
    let best = { off: Infinity, at: 0 };
    for (let i = 1; i < xy.length; i++) {
      const [ax, ay] = xy[i - 1], [bx, by] = xy[i];
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1e-12;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      const off = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      if (off < best.off) best = { off, at: cum[i - 1] + t * Math.sqrt(len2) };
    }
    return best;
  };
}

// 고속도로 구간 상세: 이 사이트가 수집한 IC→IC 소구간(현재·평소 속도)과 구간 위 사고·공사
function highwayDetail(analysis, our, hw, rawPts, events) {
  const proj = projector(rawPts);
  const secs = [];
  if (our) {
    const usual = analysis.linkUsualNow(our.road_id, our.ts);
    for (const l of analysis.linkStates(our.road_id, our.ts, our.source)) {
      const a = kakao.geoOf(l.start_name), b = kakao.geoOf(l.end_name);
      if (!a || !b) continue;
      const pa = proj(a.lat, a.lng), pb = proj(b.lat, b.lng);
      // 경로 1.5km 안에 있고, 가는 방향과 같은 쪽 링크만
      if (pa.off > 1.5 || pb.off > 1.5 || pb.at - pa.at < 0.3) continue;
      secs.push({ from: l.start_name, to: l.end_name, at: pa.at, km: l.length_m > 0 ? l.length_m / 1000 : pb.at - pa.at,
        spd: l.spd > 0 ? Math.round(l.spd) : null, usual: usual.get(l.link_key) ?? null, grade: l.grade || 0 });
    }
    secs.sort((x, y) => x.at - y.at);
  }
  // 같은 출발 지점이 겹치면(자료가 둘인 도로) 하나만
  const seen = new Set();
  const list = secs.filter((x) => { const k = fuzzy.canon(x.from); if (seen.has(k)) return false; seen.add(k); return true; })
    .map((x) => ({ from: x.from, to: x.to, at_km: round(x.at), km: round(x.km), spd: x.spd, usual_spd: x.usual, grade: x.grade }));
  const evs = events.map((e) => ({ e, p: proj(e.lat, e.lng) })).filter(({ p }) => p.off <= 1)
    .sort((x, y) => x.p.at - y.p.at).slice(0, 5)
    .map(({ e, p }) => ({ kind: e.kind, message: e.message, lanes: e.lanes, at_km: round(p.at) }));
  return { secs: list, events: evs, has_data: !!our };
}

// IC 이름을 못 찾은 끝점은 동네 이름으로 ("용인시 기흥구 부근")
async function fillHighwayNames(o) {
  const jobs = [];
  for (const l of o.legs) {
    if (!l.hw) continue;
    for (const [k, pt] of [['from', l.hw.start], ['to', l.hw.end]]) {
      if (l.hw[k]) continue;
      jobs.push(kakao.region(pt[0], pt[1]).then((n) => { if (n) { l.hw[k] = `${n} 부근`; l.hw[`${k}_area`] = true; } }).catch(() => {}));
    }
  }
  await Promise.all(jobs);
  // 고속도로 사이의 짧은 연결로는 "신갈JC 연결로"처럼
  o.legs.forEach((l, i) => {
    const a = o.legs[i - 1], b = o.legs[i + 1];
    if (l.minor && a?.hw && b?.hw && l.km < 3) l.name = `${a.hw.to || b.hw.from || 'JC'} 연결로`;
  });
}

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
  for (const [i, rd] of roads.entries()) {
    const name = (rd.name || '').trim() || '이름 없는 도로';
    const g = kakao.GRADE[rd.traffic_state] ?? 0;
    let leg = legs[legs.length - 1];
    // 고속도로 중간에 300m 미만으로 다른 이름(교량·터널 등)이 끼면 앞 구간에 이어 붙임
    const back = legs[legs.length - 2];
    if (leg && leg.name !== name && back && back.name === name && HW.test(name) && leg.m < 300) {
      legs.pop();
      back.m += leg.m; back.sec += leg.sec; for (const k in leg.comp) back.comp[k] += leg.comp[k];
      leg = back;
    }
    if (!leg || leg.name !== name) { leg = { name, m: 0, sec: 0, comp: { good: 0, slow: 0, jam: 0, none: 0 }, i0: i }; legs.push(leg); }
    leg.i1 = i;
    leg.m += rd.distance; leg.sec += rd.duration;
    leg.comp[['none', 'good', 'slow', 'jam'][g]] += rd.distance / 1000;
  }
  // 짧은 일반도로 구간은 "일반도로"로 묶어 목록을 줄임
  const main = [];
  for (const l of legs) {
    const our = ourByName.get(normRoad(l.name));
    if (!our && l.m < 1500 && !HW.test(l.name)) {
      const last = main[main.length - 1];
      if (last && last.minor) { last.m += l.m; last.sec += l.sec; for (const k in l.comp) last.comp[k] += l.comp[k]; continue; }
      main.push({ ...l, name: '일반도로', minor: true });
      continue;
    }
    main.push({ ...l, our });
  }
  const ev = (id) => analysis.events(id).items;
  const mapEvents = main.some((l) => isHighway(l.name, l.our)) ? segments(analysis).events : [];
  const outLegs = main.map((l) => {
    const o = {
      name: l.name, minor: !!l.minor, km: round(l.m / 1000), minutes: Math.max(1, Math.round(l.sec / 60)),
      avg_spd: l.sec > 0 ? Math.round((l.m / 1000) / (l.sec / 3600)) : null,
      composition: Object.fromEntries(Object.entries(l.comp).map(([k, v]) => [k, round(v)])),
    };
    if (isHighway(l.name, l.our) && l.m >= 500) {
      const onRoad = l.our ? new Set(analysis.linkStates(l.our.road_id, l.our.ts, l.our.source).flatMap((x) => [x.start_name, x.end_name]).filter(Boolean).map((n) => fuzzy.canon(n))) : null;
      o.hw = highwayLeg(roads, l, onRoad);
      if (o.hw) {
        o.hw.detail = highwayDetail(analysis, l.our, o.hw, o.hw.raw, mapEvents);
        delete o.hw.raw;
      }
    }
    if (l.our) {
      const items = ev(l.our.road_id);
      o.road = { road_id: l.our.road_id, rank: l.our.rank, index: l.our.index, cong_km: l.our.cong_km, slow_km: l.our.slow_km,
        accidents: items.filter((e) => e.kind === '사고').length, works: items.filter((e) => e.kind === '공사').length,
        top: items.filter((e) => e.kind === '사고').slice(0, 2).map((e) => e.message) };
    }
    return o;
  });
  // 경로 위 첫 번째 큰 막힘(지체·정체가 2km 이상 이어지는 곳)과, 거기까지의 거리·시간
  let jam = null, dAcc = 0, tAcc = 0, run = null;
  for (const rd of roads) {
    const g = kakao.GRADE[rd.traffic_state] ?? 0;
    const v = rd.vertexes || [];
    if (g >= 2) {
      if (!run) run = { d0: dAcc, t0: tAcc, m: 0, sec: 0, start: v.length >= 2 ? { lat: v[1], lng: v[0] } : null };
      run.m += rd.distance; run.sec += rd.duration;
    } else if (run) { if (run.m >= 2000) { jam = run; break; } run = null; }
    dAcc += rd.distance; tAcc += rd.duration;
  }
  if (!jam && run && run.m >= 2000) jam = run;
  // 휴게소 찾을 때 쓸 경로 위 점들 (누적 거리와 좌표)
  const marks = [];
  { let d = 0; for (const rd of roads) { const v = rd.vertexes || []; if (v.length >= 2) marks.push({ d, lat: v[1], lng: v[0] }); d += rd.distance; } }
  const sum = route.summary;
  const jamKm = outLegs.reduce((a, l) => a + (l.composition.jam || 0), 0);
  const slowKm = outLegs.reduce((a, l) => a + (l.composition.slow || 0), 0);
  const hwKm = outLegs.reduce((a, l) => a + (l.hw ? l.km : 0), 0);
  return {
    minutes: Math.round(sum.duration / 60), km: round(sum.distance / 1000), toll: sum.fare?.toll ?? null, hw_km: round(hwKm),
    jam_km: round(jamKm), slow_km: round(slowKm), lines, legs: outLegs, secByLeg: main.map((l) => ({ sec: l.sec, our: l.our })), jam, marks,
  };
}

// 출발 시각별 소요: 매칭된 고속도로 구간만 예측 속도 비율 적용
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

// 경로 근처(1.5km)에 있는 이상 정체·확산 중인 정체
function warningsOnRoute(ins, o) {
  const pts = o.marks;
  const near = (p) => p && pts.some((m) => Math.abs(m.lat - p[0]) < 0.03 && Math.abs(m.lng - p[1]) < 0.04 && kmBetween(m, { lat: p[0], lng: p[1] }) <= 1.5);
  return ins.items.filter((i) => (i.kind === 'anomaly' || i.spread?.state === 'spreading') && (near(i.a) || near(i.b))).slice(0, 3)
    .map((i) => ({ road: i.road, road_id: i.road_id, from: i.from, to: i.to, km: i.km, kind: i.kind, cur_spd: i.cur_spd, usual_spd: i.usual_spd, eta: i.eta, spread: i.spread, cause: i.cause }));
}

// 휴게소 대기 제안: 정체 해소 예상 시각과 도착 시각 비교
async function restAdvice(ins, o) {
  const jam = o.jam;
  if (!jam || !jam.start) return null;
  // 이 정체가 이 사이트가 분석한 구간인지 (구간 양 끝 4km 안)
  const match = ins.items.filter((i) => i.eta && [i.a, i.b].some((p) => p && kmBetween(jam.start, { lat: p[0], lng: p[1] }) <= 4))
    .sort((x, y) => y.km - x.km)[0];
  const reachMin = Math.round(jam.t0 / 60);
  const base = { jam: { km: round(jam.m / 1000), reach_min: reachMin, minutes: Math.round(jam.sec / 60) }, match: match ? { road: match.road, from: match.from, to: match.to, kind: match.kind, eta: match.eta, spread: match.spread } : null };
  if (!match) return { type: 'unknown', ...base };
  const etaMin = match.eta.minutes ?? 240;
  const wait = etaMin - reachMin;
  if (wait < 10) return { type: 'clears', ...base };
  // 정체 시작 8km 전 지점 근처 휴게소
  const target = Math.max(2000, jam.d0 - 8000);
  const p = o.marks.reduce((a, m) => (Math.abs(m.d - target) < Math.abs(a.d - target) ? m : a), o.marks[0]);
  if (!p || jam.d0 < 3000 || !kakao.enabled()) return { type: 'wait', wait_min: wait, ...base };
  const found = (await kakao.keyword('휴게소', { x: p.lng, y: p.lat, radius: 15000, size: 10 }))
    .filter((d) => /휴게소/.test(d.name) && /휴게소/.test(d.category + d.name))
    .map((d) => ({ ...d, off: Math.min(...o.marks.map((m) => kmBetween(m, d))) }))
    .filter((d) => d.off <= 1.5 && d.off < 99)
    .sort((a, b) => a.off - b.off)[0];
  if (!found) return { type: 'wait', wait_min: wait, ...base };
  const rest = Math.min(60, Math.round(wait / 5) * 5);
  const freeSec = (jam.m / 1000 / 90) * 3600;
  const delay = Math.max(0, jam.sec - freeSec) / 60;
  const saved = delay * Math.min(1, rest / wait);
  const arriveRest = Math.round(o.minutes - saved + rest);
  return {
    type: arriveRest - o.minutes <= 12 ? 'rest' : 'wait', wait_min: wait, ...base,
    rest: { name: found.name, lat: found.lat, lng: found.lng, minutes: rest, arrive_now_min: o.minutes, arrive_rest_min: arriveRest, saved_min: Math.round(saved) },
  };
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
  const ins = require('./insights').insights(analysis);
  for (const [i, o] of options.entries()) {
    o.label = i === 0 ? '가장 빠름' : `대안 ${i}`;
    o.departures = departures(analysis, o);
    o.warnings = warningsOnRoute(ins, o);
    try { o.advice = await restAdvice(ins, o); } catch (e) { console.warn('[휴게소]', e.message); o.advice = null; }
    await fillHighwayNames(o);
    delete o.secByLeg; delete o.jam; delete o.marks;
  }
  return { ts: ov.updated_ts, options };
}

module.exports = { segments, directions, fillGeometry };
