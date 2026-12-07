// 정체 읽기: 지금 막힌 구간마다
//  1) 이상 정체 감지 : 같은 요일유형·같은 시간대의 평소 속도와 비교 → 평소와 다른 정체 / 상습 정체 / 평소 자료 부족
//     근처 사고·공사가 있으면 원인으로 추정
//  2) 정체 확산 예측 : (순서 있는 자료) 직전 수집 때와 비교해 정체 꼬리가 뒤로 얼마나 빨리 밀려오는지(충격파 속도)
//     → 뒤쪽 IC·JC 에 몇 분 뒤 닿을지
//  3) 해소 예상 시각 : 평소 패턴 + 현재 편차가 1시간마다 절반으로 줄어든다는 가정으로 원활 속도를 회복하는 시각
//     (평소 자료가 없으면 최근 30분 속도 추세로)
const { db } = require('./db');
const { ruleFor } = require('./rules');
const kakao = require('./kakao');
const fuzzy = require('./fuzzy');

const BIN = 15 * 60;
const HIST_DAYS = 28;
const MIN_KM = 1; // 이보다 짧은 막힘은 제외
const round = (v, d = 1) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const kmBetween = (a, b) => Math.sqrt(((a.lat - b.lat) * 111) ** 2 + ((a.lng - b.lng) * 88) ** 2);

const cache = new Map(); // 기준 시각 → { at, data }

// 링크별 평소 속도: { link_key → { bin → [일별 평균 …] } } (같은 요일유형만)
function usualByLink(A, linkKeys, ts) {
  const out = new Map();
  if (!linkKeys.length) return out;
  const today = A.kstDayStart(ts), type = A.dayType(ts);
  const q = db.prepare(`SELECT ts, spd FROM obs WHERE link_key = ? AND ts >= ? AND ts < ? AND spd > 0`);
  for (const key of linkKeys) {
    const perBinDay = new Map(); // bin → Map(day → [spd])
    for (const r of q.all(key, today - HIST_DAYS * 86400, today)) {
      if (A.dayType(r.ts) !== type) continue;
      const b = A.binOf(r.ts), day = A.kstDayStart(r.ts);
      if (!perBinDay.has(b)) perBinDay.set(b, new Map());
      const m = perBinDay.get(b);
      if (!m.has(day)) m.set(day, []);
      m.get(day).push(r.spd);
    }
    const bins = new Map();
    for (const [b, m] of perBinDay) bins.set(b, [...m.values()].map((v) => v.reduce((a, x) => a + x, 0) / v.length));
    out.set(key, bins);
  }
  return out;
}

// 구간 평소 속도 (거리 가중, 이틀 이상 자료가 있는 링크가 구간 길이의 70% 이상일 때만)
function sectionUsual(chain, keyOf, usual, bin) {
  let km = 0, kmKnown = 0, time = 0;
  for (const l of chain) {
    const k = (l.length_m || 0) / 1000;
    km += k;
    const days = usual.get(keyOf(l))?.get(((bin % 96) + 96) % 96);
    if (!days || days.length < 2) continue;
    const spd = days.reduce((a, x) => a + x, 0) / days.length;
    if (!(spd > 0)) continue;
    kmKnown += k; time += k / spd;
  }
  return km > 0 && kmKnown >= km * 0.7 && time > 0 ? kmKnown / time : null;
}

// 한 시점의 링크 속도·등급
function snapshot(keys, ts) {
  if (!keys.length) return new Map();
  const rows = db.prepare(`SELECT link_key, spd, grade FROM obs WHERE ts = ? AND link_key IN (${keys.map(() => '?').join(',')})`).all(ts, ...keys);
  return new Map(rows.map((r) => [r.link_key, r]));
}
function prevTs(key, ts, minGap) {
  return db.prepare('SELECT MAX(ts) t FROM obs WHERE link_key = ? AND ts <= ?').get(key, ts - minGap)?.t ?? null;
}

// 구간 평균 속도 (거리 가중)
function chainSpeed(chain, keyOf, snap) {
  let km = 0, time = 0;
  for (const l of chain) {
    const s = snap.get(keyOf(l))?.spd, k = (l.length_m || 0) / 1000;
    if (s > 0 && k > 0) { km += k; time += k / s; }
  }
  return time > 0 ? km / time : null;
}

// 사고·공사: 같은 도로이고, 좌표가 구간 근처(3km)이거나 내용에 구간 지점 이름이 있으면 "위치 일치"
function causeFor(A, roadId, sec, geoA, geoB) {
  const items = A.events(roadId).items;
  if (!items.length) return null;
  const names = new Set(sec.chain.flatMap((l) => [l.start_name, l.end_name]).filter(Boolean).map((n) => fuzzy.canon(n).replace(/(ic|jc|tg)$/, '')).filter((n) => n.length >= 2));
  const withCoords = db.prepare('SELECT message, x, y FROM events WHERE message = ? AND x IS NOT NULL LIMIT 1');
  let best = null;
  for (const e of items) {
    let hit = false;
    const msg = fuzzy.canon(e.message || '');
    for (const n of names) if (msg.includes(n)) { hit = true; break; }
    if (!hit && (geoA || geoB) && e.message) {
      const c = withCoords.get(e.message);
      if (c) {
        const p = { lat: c.y, lng: c.x };
        hit = [geoA, geoB].some((g) => g && kmBetween(g, p) <= 3);
      }
    }
    const score = (hit ? 10 : 0) + (e.kind === '사고' ? 3 : e.kind === '공사' ? 1 : 0);
    if (!best || score > best.score) best = { score, e, hit };
  }
  if (!best || (!best.hit && best.e.kind !== '사고')) return null;
  return { kind: best.e.kind, message: best.e.message, located: best.hit };
}

// 순서 있는 방향: 정체 꼬리(상류 끝)의 이동
function spreadFor(dirLinks, sec, keyOf, ts) {
  // 진행 방향 순서(seq) 기준 누적 거리
  const pos = new Map();
  let acc = 0;
  for (const l of dirLinks) { pos.set(keyOf(l), acc); acc += (l.length_m || 0) / 1000; }
  const first = sec.chain[0], last = sec.chain[sec.chain.length - 1];
  const tail = pos.get(keyOf(first)), head = pos.get(keyOf(last)) + (last.length_m || 0) / 1000;
  // 구간 하나가 수 km 라서 10분 간격 비교는 속도가 튄다 → 20분 이상 전 자료가 있으면 그걸 기준으로
  let pts = prevTs(keyOf(first), ts, 18 * 60);
  if (!pts || ts - pts > 45 * 60) pts = prevTs(keyOf(first), ts, 8 * 60);
  if (!pts || ts - pts > 45 * 60) return null;
  const snap = snapshot(dirLinks.map(keyOf), pts);
  // 이전 시점의 막힘 구간들 중 지금 구간과 겹치는 것
  const prevSecs = [];
  let cur = null;
  for (const l of dirLinks) {
    const g = snap.get(keyOf(l))?.grade || 0;
    const p0 = pos.get(keyOf(l)), p1 = p0 + (l.length_m || 0) / 1000;
    if (g >= 2) { if (cur) cur.end = p1; else cur = { start: p0, end: p1 }; } else if (cur) { prevSecs.push(cur); cur = null; }
  }
  if (cur) prevSecs.push(cur);
  const prev = prevSecs.filter((p) => p.end >= tail - 1 && p.start <= head + 1).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
  const hours = (ts - pts) / 3600;
  if (!prev) return { state: 'new', minutes_ago: Math.round((ts - pts) / 60) };
  const tailMove = prev.start - tail; // + 면 꼬리가 상류로 밀려옴(확산)
  const kmh = tailMove / hours;
  if (Math.abs(kmh) < 1.5) return { state: 'stable', kmh: 0 };
  if (kmh < 0) return { state: 'shrinking', kmh: round(-kmh, 0) };
  // 확산 중: 꼬리 뒤쪽 지점에 닿는 시간
  const reach = [];
  for (let i = dirLinks.findIndex((l) => l === first) - 1; i >= 0 && reach.length < 2; i--) {
    const l = dirLinks[i];
    const d = tail - pos.get(keyOf(l)); // 이 링크 시작 지점까지 거리
    const min = (d / kmh) * 60;
    if (min > 90) break;
    if (l.start_name) reach.push({ name: l.start_name, minutes: Math.max(1, Math.round(min)) });
  }
  // 고속도로 정체 충격파는 보통 시속 25km 이하. 그 이상은 구간 단위가 거친 탓이라 "빠르게"로만 표시
  return { state: 'spreading', kmh: Math.min(30, round(kmh, 0)), fast: kmh > 30, reach };
}

function build(A) {
  const ov = A.overview();
  const now = ov.updated_ts || Math.floor(Date.now() / 1000);
  const items = [];
  for (const r of ov.roads) {
    const ordered = r.source !== 'gg' && r.source !== 'its';
    const rule = ruleFor(r.rank);
    const states = A.linkStates(r.road_id, r.ts, r.source);
    const labels = A.dirLabels(states, ordered);
    const keyOf = (l) => `${r.road_id}:${l.link_id}`;
    const byDir = new Map();
    for (const l of states) { const k = ordered ? l.dir : 'all'; if (!byDir.has(k)) byDir.set(k, []); byDir.get(k).push(l); }
    for (const [dir, links] of byDir) {
      if (ordered) links.sort((a, b) => a.seq - b.seq);
      const secs = A.sectionsFor(links, ordered).filter((s) => s.km >= MIN_KM && s.chain);
      if (!secs.length) continue;
      const usual = usualByLink(A, [...new Set(secs.flatMap((s) => s.chain.map(keyOf)))], r.ts);
      const bin = A.binOf(r.ts);
      for (const sec of secs) {
        const cur = sec.avg_spd;
        const uNow = sectionUsual(sec.chain, keyOf, usual, bin);
        let kind = 'unknown';
        if (uNow != null) kind = uNow < rule.slow ? 'recurring' : cur != null && cur <= uNow * 0.65 ? 'anomaly' : 'usual';

        // 해소 예상
        let eta = null;
        if (uNow != null && cur != null) {
          const dev = cur / uNow - 1;
          for (let h = 15; h <= 180; h += 15) {
            const u = sectionUsual(sec.chain, keyOf, usual, bin + h / 15);
            if (u == null) continue;
            if (u * (1 + dev * 0.5 ** (h / 60)) >= rule.slow) { eta = { minutes: h, method: 'pattern' }; break; }
          }
          if (!eta) eta = { minutes: null, method: 'pattern', over: 180 };
        } else if (cur != null) {
          // 최근 30분 속도 추세
          const pts = [[0, cur]];
          let t = r.ts;
          for (let i = 0; i < 3; i++) {
            const p = prevTs(keyOf(sec.chain[0]), t, 4 * 60);
            if (!p || r.ts - p > 45 * 60) break;
            const s = chainSpeed(sec.chain, keyOf, snapshot(sec.chain.map(keyOf), p));
            if (s != null) pts.push([(p - r.ts) / 60, s]);
            t = p;
          }
          if (pts.length >= 3) {
            const n = pts.length, mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n;
            const slope = pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0);
            if (slope > 0.1) eta = { minutes: Math.min(180, Math.max(5, Math.round((rule.slow - cur) / slope / 5) * 5)), method: 'trend' };
          }
        }

        const geoA = kakao.geoOf(sec.from), geoB = kakao.geoOf(sec.to);
        const cause = causeFor(A, r.road_id, sec, geoA, geoB);
        const spread = ordered ? spreadFor(links, sec, keyOf, r.ts) : null;
        const severity = (kind === 'anomaly' ? 2 : kind === 'unknown' ? 1 : 0.5) * sec.km * (uNow && cur ? Math.max(0.2, (uNow - cur) / uNow) : 0.5)
          + (cause?.located ? 3 : 0) + (spread?.state === 'spreading' ? 2 : 0);

        items.push({
          id: `${r.road_id}|${dir}|${sec.chain[0].link_id}`,
          road_id: r.road_id, road: r.name, rank: r.rank, dir: ordered ? dir : null, dir_label: ordered ? labels[dir] : null,
          from: sec.from, to: sec.to, km: sec.km, grade: sec.grade, cur_spd: cur, usual_spd: round(uNow, 0),
          kind, severity: round(severity, 2), cause, spread, eta: eta ? { ...eta, at_ts: eta.minutes ? r.ts + eta.minutes * 60 : null } : null,
          a: geoA ? [geoA.lat, geoA.lng] : null, b: geoB ? [geoB.lat, geoB.lng] : null,
        });
      }
    }
  }
  const order = { anomaly: 0, unknown: 1, usual: 2, recurring: 3 };
  items.sort((x, y) => order[x.kind] - order[y.kind] || y.severity - x.severity);
  const count = (k) => items.filter((i) => i.kind === k).length;
  return { ts: now, items: items.slice(0, 80), counts: { anomaly: count('anomaly'), recurring: count('recurring') + count('usual'), unknown: count('unknown'), total: items.length } };
}

function insights(A) {
  const ov = A.overview();
  const hit = cache.get(ov.updated_ts);
  if (hit && (A.currentAsOf() || Date.now() - hit.at < 5 * 60000)) return hit.data;
  const t0 = Date.now();
  const data = build(A);
  if (Date.now() - t0 > 2000) console.log(`[분석] 정체 읽기 ${Date.now() - t0}ms`);
  cache.set(ov.updated_ts, { at: Date.now(), data });
  if (cache.size > 60) cache.delete(cache.keys().next().value);
  return data;
}

module.exports = { insights, kmBetween };
