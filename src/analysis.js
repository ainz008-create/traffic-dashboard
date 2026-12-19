// 도로별 현황, 정체 구간, 평소 패턴, 예측, 검색
// gg 자료는 링크 순서가 없어서 노드 ID로 정체 구간을 잇는다
const { db } = require('./db');
const { ruleFor, GRADE_LABEL, cleanName, isRampLink, isOrderedSource } = require('./rules');
const config = require('./config');

const KST = 9 * 3600;
const BIN = 15 * 60; // 평소 패턴은 15분 단위
const MIN_SECTION_KM = 0.5; // 이보다 짧은 막힘 구간은 목록에서 생략
// 막힘 구간 순위: 정체 1km = 지체 2km 로 보고 길이와 심각도를 함께 반영
const impact = (s) => s.km * (s.grade === 3 ? 1 : 0.5);
const kstDate = (ts) => new Date((ts + KST) * 1000);
const dayType = (ts) => { const d = kstDate(ts).getUTCDay(); return d === 0 ? 'sun' : d === 6 ? 'sat' : 'wd'; };
const binOf = (ts) => Math.floor(((ts + KST) % 86400) / BIN);
const kstDayStart = (ts) => ts - ((ts + KST) % 86400);
const round = (v, d = 1) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const nowSec = () => Math.floor(Date.now() / 1000);
const UNNAMED = '이름 없는 지점';

// 기본 조회
// 전국 소스가 켜져서 경기도 수집 대상에서 빠진 도로(경기도 고속도로)는 목록·검색에서 숨긴다
const activeRoad = (r) => r.source !== 'gg' || config.gg.ranks.length === 0 || config.gg.ranks.includes(String(r.rank));
function roadsMeta() {
  return db.prepare('SELECT road_id, source, name, rank FROM roads').all().filter(activeRoad);
}

function groupBy(arr, fn) {
  const m = new Map();
  for (const x of arr) { const k = fn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
}

// 지난 시간 다시 보기: asOf 가 있으면 그 시각 기준으로 모든 분석을 계산 (동기 함수 안에서만 사용)
let asOf = null;
function withAsOf(at, fn) {
  const prev = asOf;
  asOf = at || null;
  try { return fn(); } finally { asOf = prev; }
}
const currentAsOf = () => asOf;

function latestTsFor(roadId) {
  if (asOf) return db.prepare('SELECT MAX(ts) AS ts FROM road_obs WHERE road_id = ? AND ts <= ?').get(roadId, asOf)?.ts ?? null;
  return db.prepare('SELECT MAX(ts) AS ts FROM road_obs WHERE road_id = ?').get(roadId)?.ts ?? null;
}

// 최근 24시간 안에 속도가 들어온 링크 + 해당 시각 관측값. 이름 정리, IC 연결로 제외
function linkStates(roadId, ts, source) {
  const rows = db.prepare(`SELECT l.link_key, l.link_id, l.dir, l.seq, l.start_name, l.end_name, l.start_node, l.end_node, l.length_m,
      o.spd, o.vol, o.grade
    FROM links l LEFT JOIN obs o ON o.link_key = l.link_key AND o.ts = ?
    WHERE l.road_id = ?
      AND EXISTS (SELECT 1 FROM obs x WHERE x.link_key = l.link_key AND x.ts > ? AND x.spd > 0)
    ORDER BY l.dir, l.seq`).all(ts, roadId, ts - 86400);
  return rows
    .filter((l) => isOrderedSource(source) || !isRampLink(l))
    .map((l) => ({ ...l, start_name: cleanName(l.start_name), end_name: cleanName(l.end_name), grade: l.grade ?? 0 }));
}

// 방향 이름: 순서 있는 자료는 "첫 지점 → 마지막 지점", 순서 없는 자료는 "전체 구간"
function dirLabels(states, ordered) {
  const out = {};
  for (const [dir, ls] of groupBy(states, (l) => l.dir)) {
    if (!ordered) { out[dir] = '전체 구간'; continue; }
    const s = ls.find((l) => l.start_name)?.start_name, e = [...ls].reverse().find((l) => l.end_name)?.end_name;
    out[dir] = s && e ? `${s} → ${e}` : `방향 ${dir}`;
  }
  return out;
}

const rankLabel = (rule, source) => rule.name + (source === 'seoul' ? ' · 서울시 자료' : '');

// 평소 패턴 (같은 요일유형, 15분 구간별 평균)
const profileCache = new Map();
function profile(roadId, dir, refTs) {
  const today = kstDayStart(refTs);
  const ck = `${roadId}|${dir}|${today}`;
  const hit = profileCache.get(ck);
  if (hit && Date.now() - hit.at < 10 * 60000) return hit.p;

  const rows = db.prepare(`SELECT ts, travel_min, avg_spd, cong_km FROM road_obs
    WHERE road_id = ? AND dir = ? AND ts >= ? AND ts < ?`).all(roadId, dir, today - 28 * 86400, today);
  const bins = { wd: [], sat: [], sun: [] };
  const days = new Set();
  for (const r of rows) {
    const t = dayType(r.ts), b = binOf(r.ts);
    const slot = (bins[t][b] ||= { n: 0, travel: 0, spd: 0, cong: 0 });
    slot.n++; slot.travel += r.travel_min; slot.spd += r.avg_spd; slot.cong += r.cong_km;
    days.add(`${t}:${kstDayStart(r.ts)}`);
  }
  const p = { bins, days: { wd: 0, sat: 0, sun: 0 } };
  for (const k of days) p.days[k.split(':')[0]]++;
  profileCache.set(ck, { at: Date.now(), p });
  return p;
}

function usualAt(p, ts) {
  const s = p.bins[dayType(ts)][binOf(ts)];
  return s && s.n > 0 ? { travel: s.travel / s.n, spd: s.spd / s.n, cong: s.cong / s.n, n: s.n } : null;
}

// 예측: 평소 패턴 + 현재 편차(반감기 1시간). 평소 자료 2일 미만이면 최근 45분 추세
function forecast(roadId, dir, nowTs, curSpd, maxSpd) {
  const p = profile(roadId, dir, nowTs);
  const base = usualAt(p, nowTs);
  const steps = [];
  const horizon = 180, step = 15;
  const clamp = (v) => Math.min(maxSpd, Math.max(5, v));
  if (base && p.days[dayType(nowTs)] >= 2) {
    const ratio = curSpd / base.spd;
    for (let h = step; h <= horizon; h += step) {
      const u = usualAt(p, nowTs + h * 60);
      if (!u) continue;
      const k = Math.exp(-h / 60 * Math.LN2);
      steps.push({ ts: nowTs + h * 60, avg_spd: clamp(u.spd * (1 + (ratio - 1) * k)) });
    }
    return { method: 'pattern', label: `평소 패턴(${p.days[dayType(nowTs)]}일) + 현재 편차 보정(1시간 반감)`, steps };
  }
  const recent = db.prepare('SELECT ts, avg_spd FROM road_obs WHERE road_id = ? AND dir = ? AND ts > ? ORDER BY ts')
    .all(roadId, dir, nowTs - 45 * 60);
  let slope = 0; // 분당 변화량
  if (recent.length >= 3) {
    const n = recent.length, mx = recent.reduce((a, r) => a + r.ts, 0) / n, my = recent.reduce((a, r) => a + r.avg_spd, 0) / n;
    const sxy = recent.reduce((a, r) => a + (r.ts - mx) * (r.avg_spd - my), 0);
    const sxx = recent.reduce((a, r) => a + (r.ts - mx) ** 2, 0);
    slope = sxx > 0 ? (sxy / sxx) * 60 : 0;
  }
  for (let h = step; h <= horizon; h += step) {
    const damp = 30 * (1 - Math.exp(-h / 30)); // 추세는 약 30분만큼만 반영
    steps.push({ ts: nowTs + h * 60, avg_spd: clamp(curSpd + slope * damp) });
  }
  return { method: 'trend', label: '최근 45분 추세 연장 (평소 패턴 자료 2일 미만)', steps };
}

// 막히는 구간 묶기
function finishSection(chain) {
  let km = 0, travel = 0, jam = 0;
  for (const l of chain) {
    const k = (l.length_m || 0) / 1000;
    km += k;
    if (l.spd > 0) travel += (k / l.spd) * 60;
    if (l.grade === 3) jam += k;
  }
  // 이름 없는 노드는 가까운 쪽 이름으로 대신
  const from = chain[0].start_name || chain[0].end_name || chain.find((l) => l.start_name)?.start_name || UNNAMED;
  const last = chain[chain.length - 1];
  const to = last.end_name || last.start_name || [...chain].reverse().find((l) => l.end_name)?.end_name || UNNAMED;
  const g = jam >= km / 2 ? 3 : 2;
  const sec = { from, to, km: round(km), avg_spd: travel > 0 ? round(km / (travel / 60), 0) : null, grade: g, grade_label: GRADE_LABEL[g], links: chain.length };
  Object.defineProperty(sec, 'chain', { value: chain, enumerable: false }); // 분석용 (JSON 에는 안 나감)
  return sec;
}

// 순서 있는 자료: 같은 방향의 연속된 지체·정체 링크
function sectionsOrdered(links) {
  const out = [];
  let cur = [];
  for (const l of links) {
    if (l.grade >= 2) cur.push(l);
    else if (cur.length) { out.push(cur); cur = []; }
  }
  if (cur.length) out.push(cur);
  return out.map(finishSection);
}

// 순서 없는 자료: 지체·정체 링크를 노드 ID 로 잇는다 (A의 종료노드 = B의 시작노드)
function sectionsByNodes(links) {
  // 노드 ID 가 아직 없는 예전 자료는 지점 이름으로 대신 잇는다
  const sk = (l) => l.start_node || (l.start_name && `n:${l.start_name}`);
  const ek = (l) => l.end_node || (l.end_name && `n:${l.end_name}`);
  const cong = links.filter((l) => l.grade >= 2 && l.length_m > 0 && sk(l) && ek(l));
  const byStart = groupBy(cong, sk);
  const hasIncoming = (l) => cong.some((p) => p !== l && ek(p) === sk(l) && sk(p) !== ek(l));
  const used = new Set();
  const chains = [];
  const walk = (head) => {
    const chain = [];
    let cur = head;
    while (cur && !used.has(cur)) {
      used.add(cur); chain.push(cur);
      const prev = cur;
      cur = (byStart.get(ek(cur)) || [])
        .filter((n) => !used.has(n) && ek(n) !== sk(prev)) // 되돌아가는 링크 제외
        .sort((a, b) => b.length_m - a.length_m)[0];
    }
    if (chain.length) chains.push(chain);
  };
  cong.filter((l) => !hasIncoming(l)).forEach(walk);
  cong.forEach((l) => { if (!used.has(l)) walk(l); });
  return chains.map(finishSection);
}

function sectionsFor(links, ordered) {
  const secs = ordered ? sectionsOrdered(links) : sectionsByNodes(links);
  return secs.filter((s) => s.km >= MIN_SECTION_KM).sort((a, b) => impact(b) - impact(a));
}

// 링크 목록 → 길이 기준 상태 구성
function composition(links) {
  const c = { good: 0, slow: 0, jam: 0, none: 0 };
  for (const l of links) {
    const km = (l.length_m || 0) / 1000;
    if (l.grade === 3) c.jam += km; else if (l.grade === 2) c.slow += km; else if (l.grade === 1) c.good += km; else c.none += km;
  }
  for (const k in c) c[k] = round(c[k]);
  return c;
}

// 개요
const overviewCache = new Map(); // asOf(없으면 'now') → { at, data }
function overview() {
  const ck = asOf || 'now';
  const hit = overviewCache.get(ck);
  if (hit && (asOf || Date.now() - hit.at < 30000)) return hit.data;
  const now = asOf || nowSec();
  const roads = [];
  const hotspots = [];
  let totCong = 0, totSlow = 0, totKm = 0, totTravel = 0, totDelay = 0, usualCong = 0, usualN = 0;
  let latest = null;

  for (const r of roadsMeta()) {
    const ts = latestTsFor(r.road_id);
    if (!ts || now - ts > 3 * 3600) continue; // 3시간 넘게 갱신 없으면 제외
    latest = Math.max(latest ?? 0, ts);
    const ordered = isOrderedSource(r.source);
    const rows = db.prepare('SELECT * FROM road_obs WHERE road_id = ? AND ts = ?').all(r.road_id, ts);
    const states = linkStates(r.road_id, ts, r.source);
    const labels = dirLabels(states, ordered);
    const rule = ruleFor(r.rank);

    const dirs = rows.map((o) => {
      const p = profile(r.road_id, o.dir, ts);
      const u = usualAt(p, ts);
      if (u) { usualCong += u.cong; usualN++; }
      const secs = sectionsFor(states.filter((s) => s.dir === o.dir), ordered);
      secs.forEach((s) => hotspots.push({ road_id: r.road_id, road: r.name, dir: o.dir, dir_label: ordered ? labels[o.dir] : null, ...s }));
      return {
        dir: o.dir, label: labels[o.dir] || o.dir,
        avg_spd: round(o.avg_spd, 0), cong_km: round(o.cong_km), slow_km: round(o.slow_km), total_km: round(o.total_km),
        delay_min: round(o.delay_min, 0),
        index: round(((o.cong_km + 0.5 * o.slow_km) / o.total_km) * 100, 0), // 정체 지수(0~100)
        usual_spd: u ? round(u.spd, 0) : null,
      };
    });
    if (!dirs.length) continue;
    rows.forEach((o) => { totCong += o.cong_km; totSlow += o.slow_km; totKm += o.total_km; totTravel += o.travel_min; totDelay += o.delay_min; });
    roads.push({
      road_id: r.road_id, name: r.name, rank: r.rank, rank_label: rankLabel(rule, r.source), source: r.source, ts,
      index: Math.max(...dirs.map((d) => d.index)), cong_km: round(dirs.reduce((a, d) => a + d.cong_km, 0)),
      slow_km: round(dirs.reduce((a, d) => a + d.slow_km, 0)), avg_spd: dirs.length === 1 ? dirs[0].avg_spd : null,
      delay_min: round(dirs.reduce((a, d) => a + d.delay_min, 0), 0), dirs,
    });
  }
  roads.sort((a, b) => b.index - a.index || b.cong_km - a.cong_km);
  hotspots.sort((a, b) => impact(b) - impact(a));

  const data = {
    mode: config.mode,
    updated_ts: latest,
    kpi: {
      cong_km: round(totCong), slow_km: round(totSlow), total_km: round(totKm),
      avg_spd: totTravel > 0 ? round(totKm / (totTravel / 60), 0) : null,
      delay_min: round(totDelay, 0),
      usual_cong_km: usualN ? round(usualCong) : null,
      worst: roads[0] ? { name: roads[0].name, index: roads[0].index } : null,
      sections: hotspots.filter((h) => h.grade === 3).length,
    },
    roads,
    hotspots: hotspots.slice(0, 15),
  };
  overviewCache.set(ck, { at: Date.now(), data });
  if (overviewCache.size > 80) overviewCache.delete(overviewCache.keys().next().value);
  return data;
}

// 도로 상세
// 링크별 평소 속도 (같은 요일유형, 같은 15분, 최근 4주, 이틀 이상)
const linkUsualCache = new Map();
function linkUsualNow(roadId, ts) {
  if (!ts) return new Map();
  const bin = binOf(ts), type = dayType(ts), today = kstDayStart(ts);
  const ck = `${roadId}|${type}|${bin}|${today}`;
  const hit = linkUsualCache.get(ck);
  if (hit) return hit;
  const dow = '(((ts + 32400) / 86400) + 4) % 7'; // 0 일요일
  const typeCond = type === 'wd' ? `${dow} BETWEEN 1 AND 5` : type === 'sat' ? `${dow} = 6` : `${dow} = 0`;
  const rows = db.prepare(`SELECT link_key, AVG(spd) spd, COUNT(DISTINCT (ts + 32400) / 86400) days FROM obs
    WHERE link_key >= ? AND link_key < ? AND ts >= ? AND ts < ? AND spd > 0 AND ((ts + 32400) % 86400) / 900 = ? AND ${typeCond}
    GROUP BY link_key`).all(`${roadId}:`, `${roadId};`, today - 28 * 86400, today, bin);
  const m = new Map(rows.filter((r) => r.days >= 2).map((r) => [r.link_key, Math.round(r.spd)]));
  linkUsualCache.set(ck, m);
  if (linkUsualCache.size > 300) linkUsualCache.delete(linkUsualCache.keys().next().value);
  return m;
}

// 순서 없는 자료(gg): 노드 연결로 이어지는 순서대로 정렬 (이어지지 않는 링크는 뒤에)
function orderByNodes(links) {
  const sk = (l) => l.start_node || (l.start_name && `n:${l.start_name}`);
  const ek = (l) => l.end_node || (l.end_name && `n:${l.end_name}`);
  const byStart = groupBy(links.filter(sk), sk);
  const ends = new Set(links.map(ek).filter(Boolean));
  const used = new Set(), out = [];
  const walk = (l) => {
    let cur = l, prev = null;
    while (cur && !used.has(cur)) {
      used.add(cur); out.push(cur);
      prev = cur;
      cur = (byStart.get(ek(cur)) || []).find((n) => !used.has(n) && ek(n) !== sk(prev));
    }
  };
  links.filter((l) => !ends.has(sk(l))).sort((a, b) => String(a.start_name).localeCompare(String(b.start_name), 'ko')).forEach(walk);
  links.forEach((l) => { if (!used.has(l)) walk(l); });
  return out;
}

function roadDetail(roadId) {
  const meta = db.prepare('SELECT road_id, source, name, rank FROM roads WHERE road_id = ?').get(roadId);
  if (!meta) return null;
  const ts = latestTsFor(roadId);
  const rule = ruleFor(meta.rank);
  const ordered = isOrderedSource(meta.source);
  const states = ts ? linkStates(roadId, ts, meta.source) : [];
  const labels = dirLabels(states, ordered);
  const dirs = [];

  for (const [dir, ls] of groupBy(states, (s) => s.dir)) {
    const cur = db.prepare('SELECT * FROM road_obs WHERE road_id = ? AND dir = ? AND ts = ?').get(roadId, dir, ts);
    const hist = db.prepare('SELECT ts, avg_spd, travel_min FROM road_obs WHERE road_id = ? AND dir = ? AND ts > ? ORDER BY ts')
      .all(roadId, dir, ts - 24 * 3600);
    const p = profile(roadId, dir, ts);
    const usual = [];
    for (let t = Math.ceil((ts - 24 * 3600) / BIN) * BIN; t <= ts + 3 * 3600; t += BIN) {
      const u = usualAt(p, t);
      if (u) usual.push({ ts: t, avg_spd: round(u.spd, 1), travel_min: round(u.travel) });
    }
    const usualNow = usualAt(p, ts);

    let fc = null, advice = null;
    if (cur) {
      fc = forecast(roadId, dir, ts, cur.avg_spd, rule.freeFlow * 1.2);
      // 출발 추천: 순서 있는 자료는 전 구간 통행시간, 순서 없는 자료는 "10km 달리는 데 걸리는 시간"
      const dist = ordered ? cur.total_km : 10;
      const minutes = (spd) => (dist / spd) * 60;
      const options = [{ ts, avg_spd: cur.avg_spd, label: '지금' }]
        .concat(fc.steps.filter((s) => (s.ts - ts) % 1800 === 0 && s.ts - ts <= 7200)
          .map((s) => ({ ...s, label: `${(s.ts - ts) / 60}분 뒤` })))
        .map((o) => ({ ...o, travel_min: minutes(o.avg_spd) }));
      // 지금보다 3분 이상(그리고 5% 이상) 빨라질 때만 "나중에 출발"을 추천
      const cand = options.reduce((a, b) => (b.travel_min < a.travel_min ? b : a));
      const gain = options[0].travel_min - cand.travel_min;
      const best = gain >= (ordered ? 3 : 1) && gain / options[0].travel_min >= 0.05 ? cand : options[0];
      advice = {
        basis: ordered ? `${labels[dir]} 전 구간 ${round(dist)}km` : '10km 주행',
        options: options.map((o) => ({ label: o.label, ts: o.ts, travel_min: round(o.travel_min, 0), avg_spd: round(o.avg_spd, 0), best: o === best })),
        message: best.label === '지금'
          ? '현재 출발이 가장 빠름'
          : `${best.label} 출발 시 약 ${Math.round(gain)}분 단축 예상`,
      };
    }

    // 표: 순서 있는 자료는 도로 순서대로, 순서 없는 자료는 막히는 링크부터
    const tableLinks = ordered ? ls : orderByNodes(ls);
    const usualLink = linkUsualNow(roadId, ts);
    dirs.push({
      dir, label: labels[dir] || dir, ordered,
      current: cur ? {
        avg_spd: round(cur.avg_spd, 0), travel_min: round(cur.travel_min, 0), free_min: round((cur.total_km / rule.freeFlow) * 60, 0),
        cong_km: round(cur.cong_km), slow_km: round(cur.slow_km), total_km: round(cur.total_km), delay_min: round(cur.delay_min, 0),
        usual_spd: usualNow ? round(usualNow.spd, 0) : null, links: ls.length,
      } : null,
      composition: composition(ls),
      links: tableLinks.map((l) => ({
        id: l.link_id, from: l.start_name || UNNAMED, to: l.end_name || UNNAMED, km: round((l.length_m || 0) / 1000, 2),
        spd: l.spd == null ? null : Math.round(l.spd), grade: l.grade, grade_label: GRADE_LABEL[l.grade],
        usual_spd: usualLink.get(`${roadId}:${l.link_id}`) ?? null,
      })),
      sections: sectionsFor(ls, ordered),
      history: hist.map((h) => ({ ts: h.ts, avg_spd: round(h.avg_spd, 1) })),
      usual,
      forecast: fc ? { method: fc.method, label: fc.label, steps: fc.steps.map((s) => ({ ts: s.ts, avg_spd: round(s.avg_spd, 1) })) } : null,
      advice,
    });
  }
  return { road_id: roadId, name: meta.name, rank: meta.rank, rank_label: rankLabel(rule, meta.source), source: meta.source, ts, rule, ordered, dirs };
}

// 검색 (도로명, 지점명). 비교 규칙은 fuzzy.js
const fuzzy = require('./fuzzy');

function search(q) {
  const p = fuzzy.prepare(q);
  if (!p.c) return { roads: [], places: [] };
  const ov = overview();
  const roads = ov.roads.map((r) => ({ r, s: fuzzy.score(p, r.name) })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || b.r.index - a.r.index).slice(0, 8)
    .map(({ r, s }) => ({ road_id: r.road_id, name: r.name, rank_label: r.rank_label, index: r.index, cong_km: r.cong_km, avg_spd: r.avg_spd, score: s }));
  const scoreCache = new Map();
  const nodeScore = (name) => { if (!scoreCache.has(name)) scoreCache.set(name, fuzzy.score(p, name)); return scoreCache.get(name); };

  // 지점별로 지나는 링크 상태 요약
  const places = [];
  for (const r of ov.roads) {
    const ordered = isOrderedSource(r.source);
    const states = linkStates(r.road_id, r.ts, r.source);
    const labels = dirLabels(states, ordered);
    const byNode = new Map();
    for (const l of states) {
      for (const node of [l.start_name, l.end_name]) {
        if (!node || !nodeScore(node)) continue;
        const key = ordered ? `${l.dir}|${node}` : node;
        if (!byNode.has(key)) byNode.set(key, { node, dir: l.dir, links: [], score: nodeScore(node) });
        byNode.get(key).links.push(l);
      }
    }
    for (const g of byNode.values()) {
      const worst = Math.max(...g.links.map((l) => l.grade));
      const spds = g.links.filter((l) => l.spd > 0).map((l) => l.spd);
      places.push({
        road_id: r.road_id, road: r.name, dir: ordered ? g.dir : null, dir_label: ordered ? labels[g.dir] : null, node: g.node, score: g.score,
        links: g.links.length, grade: worst, grade_label: GRADE_LABEL[worst],
        min_spd: spds.length ? Math.min(...spds) : null, max_spd: spds.length ? Math.max(...spds) : null,
      });
    }
  }
  places.sort((a, b) => b.score - a.score || a.node.localeCompare(b.node, 'ko') || a.road.localeCompare(b.road, 'ko'));
  return { roads, places: places.slice(0, 30) };
}

// 특정 지점을 지나는 링크들 (검색 결과 카드용)
function placeDetail(roadId, node) {
  const meta = db.prepare('SELECT road_id, source, name FROM roads WHERE road_id = ?').get(roadId);
  const ts = latestTsFor(roadId);
  if (!meta || !ts || !node) return null;
  const states = linkStates(roadId, ts, meta.source).filter((l) => l.start_name === node || l.end_name === node);
  return {
    road: meta.name, node, ts,
    links: states.map((l) => ({
      from: l.start_name || UNNAMED, to: l.end_name || UNNAMED, outgoing: l.start_name === node,
      km: round((l.length_m || 0) / 1000, 2), spd: l.spd, grade: l.grade, grade_label: GRADE_LABEL[l.grade],
    })).sort((a, b) => Number(b.outgoing) - Number(a.outgoing) || b.grade - a.grade),
  };
}

// 지금 가장 막히는 IC→IC 구간 (원활 속도 대비 가장 느린 순). 정체가 없을 때도 가장 느린 곳을 보여준다
const topCache = new Map();
function topLinks(n = 5) {
  const ov = overview();
  const ck = `${ov.updated_ts}|${n}`;
  if (topCache.has(ck)) return topCache.get(ck);
  const cand = [];
  for (const r of ov.roads) {
    const rule = ruleFor(r.rank);
    const ordered = isOrderedSource(r.source);
    const labels = dirLabels(linkStates(r.road_id, r.ts, r.source), ordered);
    for (const l of linkStates(r.road_id, r.ts, r.source)) {
      if (!(l.spd > 0) || !(l.length_m >= 500) || !l.start_name || !l.end_name) continue;
      cand.push({ road_id: r.road_id, road: r.name, rank: r.rank, ts: r.ts, dir: ordered ? l.dir : null, dir_label: ordered ? labels[l.dir] : null,
        id: l.link_id, from: l.start_name, to: l.end_name, km: round(l.length_m / 1000), spd: Math.round(l.spd), grade: l.grade,
        ratio: l.spd / rule.freeFlow });
    }
  }
  cand.sort((a, b) => a.ratio - b.ratio || b.km - a.km);
  // 같은 도로·방향에서 이어진 구간이 목록을 독차지하지 않게 도로·방향당 2개까지
  const per = new Map(), out = [];
  for (const c of cand) {
    const k = `${c.road_id}|${c.dir}`;
    if ((per.get(k) || 0) >= 2) continue;
    per.set(k, (per.get(k) || 0) + 1);
    out.push(c);
    if (out.length >= n) break;
  }
  for (const c of out) {
    c.usual_spd = linkUsualNow(c.road_id, c.ts).get(`${c.road_id}:${c.id}`) ?? null;
    delete c.ratio; delete c.ts;
  }
  const data = { ts: ov.updated_ts, congested: out.some((c) => c.grade >= 2), items: out };
  topCache.set(ck, data);
  if (topCache.size > 60) topCache.delete(topCache.keys().next().value);
  return data;
}

// 요일 x 시간 패턴 (최근 4주). roadId 없으면 전체 도로 합산
const patternCache = new Map();
function pattern(roadId, dir) {
  const ck = `${roadId || 'all'}|${dir || 'all'}`;
  const hit = patternCache.get(ck);
  if (hit && Date.now() - hit.at < 10 * 60000) return hit.data;
  const since = nowSec() - 28 * 86400;
  const active = new Set(roadsMeta().map((r) => r.road_id));
  const rows = roadId
    ? db.prepare(`SELECT ts, dir, avg_spd, cong_km, slow_km, total_km, travel_min, vol FROM road_obs WHERE road_id = ? AND ts >= ?${dir ? ' AND dir = ?' : ''}`)
      .all(...[roadId, since, ...(dir ? [dir] : [])]).map((r) => ({ ...r, road_id: roadId }))
    : db.prepare('SELECT ts, road_id, dir, avg_spd, cong_km, slow_km, total_km, travel_min, vol FROM road_obs WHERE ts >= ?').all(since).filter((r) => active.has(r.road_id));

  // 10분 단위로 묶어 도로·방향 값 합산 (수집 주기가 달라도 같은 칸에 들어가게)
  const buckets = new Map();
  for (const r of rows) {
    if (!(r.total_km > 0)) continue;
    const b = Math.floor(r.ts / 600) * 600;
    if (!buckets.has(b)) buckets.set(b, new Map());
    buckets.get(b).set(`${r.road_id}|${r.dir}`, r);
  }
  const data = aggregatePattern(buckets);
  Object.assign(data, { road_id: roadId || null, dir: dir || null });
  patternCache.set(ck, { at: Date.now(), data });
  if (patternCache.size > 200) patternCache.delete(patternCache.keys().next().value);
  return data;
}

// 구간 패턴: 한 방향의 링크 from~to 만 (링크 관측값으로 직접 계산)
function patternSection(roadId, dir, fromId, toId) {
  const ck = `${roadId}|${dir}|${fromId}|${toId}`;
  const hit = patternCache.get(ck);
  if (hit && Date.now() - hit.at < 10 * 60000) return hit.data;
  const links = db.prepare('SELECT link_key, link_id, length_m FROM links WHERE road_id = ? AND dir = ? ORDER BY seq').all(roadId, dir);
  let i = links.findIndex((l) => l.link_id === fromId), j = links.findIndex((l) => l.link_id === toId);
  if (i < 0 || j < 0) return null;
  if (i > j) [i, j] = [j, i];
  const part = links.slice(i, j + 1);
  const len = new Map(part.map((l) => [l.link_key, (l.length_m || 0) / 1000]));
  const q = db.prepare('SELECT ts, spd, grade, vol FROM obs WHERE link_key = ? AND ts >= ?');
  const since = nowSec() - 28 * 86400;
  const buckets = new Map(); // b → Map(link_key → row)
  for (const l of part) {
    for (const r of q.all(l.link_key, since)) {
      const b = Math.floor(r.ts / 600) * 600;
      if (!buckets.has(b)) buckets.set(b, new Map());
      buckets.get(b).set(l.link_key, r);
    }
  }
  // 링크 값을 도로 집계와 같은 모양으로
  const summed = new Map();
  for (const [b, m] of buckets) {
    let cong = 0, slow = 0, km = 0, travel = 0, vol = 0;
    for (const [key, r] of m) {
      const k = len.get(key);
      if (!(k > 0) || !(r.spd > 0)) continue;
      km += k; travel += (k / r.spd) * 60; vol += r.vol || 0;
      if (r.grade === 3) cong += k; else if (r.grade === 2) slow += k;
    }
    if (km > 0) summed.set(b, new Map([['x', { cong_km: cong, slow_km: slow, total_km: km, travel_min: travel, vol }]]));
  }
  const data = aggregatePattern(summed);
  Object.assign(data, { road_id: roadId, dir, from: fromId, to: toId });
  patternCache.set(ck, { at: Date.now(), data });
  return data;
}

// 구간 고르기용 지점 목록 (진행 순서)
function patternPoints(roadId, dir) {
  return db.prepare('SELECT link_id, start_name, end_name FROM links WHERE road_id = ? AND dir = ? ORDER BY seq').all(roadId, dir)
    .filter((l) => l.start_name || l.end_name).map((l) => ({ link_id: l.link_id, from: cleanName(l.start_name), to: cleanName(l.end_name) }));
}

function aggregatePattern(buckets) {
  const wd = (ts) => (kstDate(ts).getUTCDay() + 6) % 7; // 0 월 ... 6 일
  const hr = (ts) => kstDate(ts).getUTCHours();
  const cells = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ n: 0, idx: 0, spd: 0, vol: 0, days: new Set() })));
  const byDate = new Map(); // 날짜 → 24시간 [{n, idx, spd, vol}]
  for (const [b, m] of buckets) {
    let cong = 0, slow = 0, km = 0, travel = 0, vol = 0;
    for (const r of m.values()) { cong += r.cong_km; slow += r.slow_km; km += r.total_km; travel += r.travel_min || 0; vol += r.vol || 0; }
    if (km <= 0) continue;
    const v = { idx: ((cong + 0.5 * slow) / km) * 100, spd: travel > 0 ? km / (travel / 60) : null, vol: vol / km };
    const c = cells[wd(b)][hr(b)];
    c.n++; c.idx += v.idx; c.spd += v.spd || 0; c.vol += v.vol; c.days.add(kstDayStart(b));
    const day = kstDayStart(b);
    if (!byDate.has(day)) byDate.set(day, Array.from({ length: 24 }, () => ({ n: 0, idx: 0, spd: 0, vol: 0 })));
    const d = byDate.get(day)[hr(b)];
    d.n++; d.idx += v.idx; d.spd += v.spd || 0; d.vol += v.vol;
  }
  const avg = (c) => (c.n ? { idx: round(c.idx / c.n, 0), spd: round(c.spd / c.n, 0), vol: c.vol / c.n } : null);
  const grid = cells.map((row) => row.map((c) => (c.n ? { ...avg(c), days: c.days.size } : null)));
  // 교통량은 단위가 소스마다 달라 이 범위 안 최댓값 = 100 인 상대값으로
  const maxVol = Math.max(1e-9, ...grid.flat().filter(Boolean).map((c) => c.vol));
  for (const row of grid) for (const c of row) if (c) c.vol = round((c.vol / maxVol) * 100, 0);
  // 요일별 가장 최근 날짜의 시간대 값
  const recent = Array.from({ length: 7 }, () => null);
  for (const [day, hours] of [...byDate].sort((a, b) => b[0] - a[0])) {
    const w = wd(day + 12 * 3600);
    if (recent[w]) continue;
    recent[w] = { date: day, hours: hours.map((h) => (h.n ? { idx: round(h.idx / h.n, 0), spd: round(h.spd / h.n, 0), vol: round((h.vol / h.n / maxVol) * 100, 0) } : null)) };
  }
  const days = new Set([...byDate.keys()]).size;
  return { days, grid, recent };
}

// 다시 보기용 시간축: 최근 48시간, 10분 단위 전체 정체·지체 길이
function timeline(hours = 48) {
  const now = nowSec();
  const rows = db.prepare('SELECT ts, road_id, dir, cong_km, slow_km FROM road_obs WHERE ts >= ? ORDER BY ts').all(now - hours * 3600);
  const active = new Set(roadsMeta().map((r) => r.road_id));
  const buckets = new Map(); // ts10 → Map(road|dir → row)
  for (const r of rows) {
    if (!active.has(r.road_id)) continue;
    const b = Math.floor(r.ts / 600) * 600;
    if (!buckets.has(b)) buckets.set(b, new Map());
    buckets.get(b).set(`${r.road_id}|${r.dir}`, r);
  }
  // 소스마다 수집 주기가 달라 빈 칸이 생기므로 도로별 마지막 값을 이어서 씀(30분까지)
  const last = new Map();
  const out = [];
  for (const b of [...buckets.keys()].sort((x, y) => x - y)) {
    for (const [k, r] of buckets.get(b)) last.set(k, r);
    let cong = 0, slow = 0;
    for (const [k, r] of last) { if (b - r.ts > 1800) { last.delete(k); continue; } cong += r.cong_km; slow += r.slow_km; }
    out.push({ ts: b + 599, cong_km: round(cong), slow_km: round(slow) });
  }
  return { from: now - hours * 3600, to: now, points: out };
}

// 돌발상황 (ITS)
// 가장 최근 수집에 들어 있던 것만 "현재 진행 중"으로 본다
const EVENT_TYPE = { acc: '사고', cor: '공사', wea: '기상', ete: '기타', dis: '재난', mnt: '행사' };
function eventLabel(type) {
  const t = String(type || '');
  if (/사고/.test(t)) return '사고';
  if (/공사|보수|작업/.test(t)) return '공사';
  if (/기상|강설|결빙|안개|호우/.test(t)) return '기상';
  for (const [k, v] of Object.entries(EVENT_TYPE)) if (t.toLowerCase().startsWith(k)) return v;
  return t || '기타';
}
const normRoad = (s) => String(s || '').replace(/\s+/g, '').replace(/(고속도로|고속국도|선)$/, '');

function events(roadId) {
  const ts = asOf || Number(db.prepare("SELECT value FROM meta WHERE key = 'its_events_ts'").get()?.value || 0);
  if (!ts) return { ts: null, items: [] };
  // 다시 보기: 그 시각에 목록에 있던 것 (수집 간격 15분 + 여유)
  let rows = asOf
    ? db.prepare('SELECT * FROM events WHERE first_seen <= ? AND last_seen >= ? ORDER BY start_at DESC').all(asOf + 900, asOf - 1800)
    : db.prepare('SELECT * FROM events WHERE last_seen >= ? ORDER BY start_at DESC').all(ts);
  if (roadId) {
    const road = db.prepare('SELECT road_id, route_id, name FROM roads WHERE road_id = ?').get(roadId);
    if (!road) return { ts, items: [] };
    const linkIds = new Set(db.prepare('SELECT link_id FROM links WHERE road_id = ?').all(roadId).map((l) => String(l.link_id)));
    rows = rows.filter((e) => (e.link_id && linkIds.has(e.link_id))
      || (road.route_id && e.road_no && String(road.route_id) === e.road_no && /^(its|ex):/.test(road.road_id))
      || (e.road_name && normRoad(e.road_name) === normRoad(road.name)));
  }
  // 링크로 어느 도로인지 붙인다 (도로 목록에서 바로 열 수 있게)
  const roadOfLink = db.prepare('SELECT road_id FROM links WHERE link_id = ? LIMIT 1');
  const natRoads = db.prepare("SELECT road_id, route_id, name FROM roads WHERE source IN ('ex', 'its')").all();
  const roadOf = (e) => (e.link_id ? roadOfLink.get(e.link_id)?.road_id : null)
    ?? natRoads.find((r) => (e.road_no && r.route_id === e.road_no) || (e.road_name && normRoad(r.name) === normRoad(e.road_name)))?.road_id ?? null;
  return {
    ts,
    items: rows.slice(0, 200).map((e) => ({
      kind: eventLabel(e.type), detail: e.detail, road_name: e.road_name, road_no: e.road_no,
      road_id: roadOf(e),
      message: e.message, lanes: e.lanes, start_at: e.start_at, end_at: e.end_at,
    })),
  };
}

module.exports = { linkUsualNow, withAsOf, currentAsOf, timeline, topLinks, pattern, patternSection, patternPoints, overview, roadDetail, search, placeDetail, events, linkStates, sectionsFor, dirLabels, dayType, binOf, kstDayStart };
