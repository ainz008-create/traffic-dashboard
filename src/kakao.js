// 카카오 로컬(장소 검색), 카카오모빌리티 길찾기
const config = require('./config');
const { db } = require('./db');
const fuzzy = require('./fuzzy');
const { mask } = require('./http');

const enabled = () => !!config.kakao.restKey;
const LOCAL = (process.env.KAKAO_LOCAL_BASE || 'https://dapi.kakao.com').replace(/\/$/, '');
const NAVI = (process.env.KAKAO_NAVI_BASE || 'https://apis-navi.kakaomobility.com').replace(/\/$/, '');

async function kget(url, timeoutMs = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { Authorization: `KakaoAK ${config.kakao.restKey}` } });
    const text = await res.text();
    if (!res.ok) throw new Error(`[카카오] HTTP ${res.status} ${text.slice(0, 160)} ${mask(url)}`);
    return JSON.parse(text);
  } finally {
    clearTimeout(t);
  }
}

// 장소 검색
async function keyword(query, { size = 10, x, y, radius } = {}) {
  const qs = new URLSearchParams({ query, size: String(size) });
  if (x && y) { qs.set('x', x); qs.set('y', y); qs.set('sort', radius ? 'distance' : 'accuracy'); }
  if (radius) qs.set('radius', String(Math.min(20000, radius)));
  const j = await kget(`${LOCAL}/v2/local/search/keyword.json?${qs}`);
  return (j.documents || []).map((d) => ({
    id: d.id, name: d.place_name, category: d.category_name || '', address: d.road_address_name || d.address_name || '',
    lat: Number(d.y), lng: Number(d.x),
  }));
}

// IC·JC 좌표 찾기 (한 번 찾으면 DB 에 저장)
const getGeo = db.prepare('SELECT * FROM node_geo WHERE name_key = ?');
const putGeo = db.prepare(`INSERT INTO node_geo (name_key, name, lat, lng, place_name, category, tried_at) VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(name_key) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, place_name = excluded.place_name, category = excluded.category, tried_at = excluded.tried_at`);

const FACILITY = /도로시설|나들목|분기점|톨게이트|요금소|교차로|교량|IC|JC/i;
const dist2 = (a, b) => (a.lat - b.lat) ** 2 + ((a.lng - b.lng) * 0.8) ** 2;

// "판교JC" → 검색어 후보: 판교JC, 판교분기점 / "서울TG" → 서울TG, 서울톨게이트, 서울요금소
function queriesFor(name) {
  const n = name.trim();
  const qs = [n];
  if (/JC$/i.test(n)) qs.push(n.replace(/JC$/i, '분기점'));
  if (/IC$/i.test(n)) qs.push(n.replace(/IC$/i, '나들목'));
  if (/TG$/i.test(n)) qs.push(n.replace(/TG$/i, '톨게이트'), n.replace(/TG$/i, '요금소'));
  return qs;
}

async function geocodeName(name, hint) {
  const base = fuzzy.canon(name).replace(/(ic|jc|tg)$/, '');
  let best = null;
  for (const q of queriesFor(name)) {
    const docs = await keyword(q, { size: 10, ...(hint ? { x: hint.lng, y: hint.lat } : {}) });
    for (const d of docs) {
      const nameHit = fuzzy.canon(d.name).includes(base);
      const fac = FACILITY.test(d.category) || FACILITY.test(d.name);
      if (!nameHit) continue;
      // 점수: 이름 일치 + 도로시설 분류 + 주변 지점과 가까움
      let s = 10 + (fac ? 20 : 0) + (fuzzy.canon(d.name) === fuzzy.canon(name) ? 10 : 0);
      if (hint) s -= Math.min(25, Math.sqrt(dist2(d, hint)) * 40); // 약 0.1도(10km)마다 -4
      if (!best || s > best.s) best = { s, d };
    }
    if (best && best.s >= 30) break;
  }
  return best && best.s >= 5 ? best.d : null;
}

// 좌표 없는 지점을 수집 때마다 일부씩 지오코딩 (같은 도로 직전 지점을 힌트로)
let geocoding = false;
async function geocodePending(analysis) {
  if (!enabled() || geocoding) return 0;
  geocoding = true;
  let done = 0;
  try {
    const now = Math.floor(Date.now() / 1000);
    for (const r of analysis.overview().roads) {
      if (done >= config.kakao.geocodePerRun) break;
      const states = analysis.linkStates(r.road_id, r.ts, r.source);
      let hint = null;
      for (const l of states) {
        for (const name of [l.start_name, l.end_name]) {
          if (!name || done >= config.kakao.geocodePerRun) continue;
          const key = fuzzy.canon(name);
          const g = getGeo.get(key);
          if (g && g.lat != null) { hint = { lat: g.lat, lng: g.lng }; continue; }
          if (g && now - g.tried_at < 7 * 86400) continue; // 못 찾은 이름은 일주일 뒤 다시
          try {
            const d = await geocodeName(name, hint);
            putGeo.run(key, name, d?.lat ?? null, d?.lng ?? null, d?.name ?? null, d?.category ?? null, now);
            if (d) hint = { lat: d.lat, lng: d.lng };
          } catch (e) {
            console.warn('[카카오] 좌표 찾기 실패:', e.message);
            return done;
          }
          done++;
        }
      }
    }
    if (done) console.log(`[카카오] 지점 좌표 ${done}개 새로 찾음 (전체 ${db.prepare('SELECT COUNT(*) n FROM node_geo WHERE lat IS NOT NULL').get().n}개)`);
  } finally {
    geocoding = false;
  }
  return done;
}

function geoOf(name) {
  if (!name) return null;
  const g = getGeo.get(fuzzy.canon(name));
  return g && g.lat != null ? { lat: g.lat, lng: g.lng } : null;
}

// 좌표 → "성남시 분당구 정자동" (IC 이름을 못 찾았을 때 대신 씀)
const regionCache = new Map();
async function region(lat, lng) {
  const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
  if (regionCache.has(key)) return regionCache.get(key);
  const j = await kget(`${LOCAL}/v2/local/geo/coord2regioncode.json?x=${lng}&y=${lat}`, 8000);
  const d = (j.documents || []).find((x) => x.region_type === 'B') || j.documents?.[0];
  const name = d ? [d.region_2depth_name, d.region_3depth_name].filter(Boolean).join(' ') || d.region_1depth_name : null;
  regionCache.set(key, name);
  if (regionCache.size > 2000) regionCache.delete(regionCache.keys().next().value);
  return name;
}

// 길찾기
// traffic_state: 0 정보없음, 1 정체, 2 지체, 3 서행, 4 원활, 6 사고 통제 → 이 사이트의 등급(0~3)
const GRADE = { 1: 3, 2: 2, 3: 2, 4: 1, 6: 3 };
const dirCache = new Map();

async function directions(from, to, priority = 'RECOMMEND', alternatives = true) {
  const key = `${from.lng.toFixed(5)},${from.lat.toFixed(5)}|${to.lng.toFixed(5)},${to.lat.toFixed(5)}|${priority}|${alternatives}`;
  const hit = dirCache.get(key);
  if (hit && Date.now() - hit.at < 120000) return hit.data;
  const qs = new URLSearchParams({
    origin: `${from.lng},${from.lat}`, destination: `${to.lng},${to.lat}`,
    priority, alternatives: String(alternatives), road_details: 'false', summary: 'false',
  });
  const j = await kget(`${NAVI}/v1/directions?${qs}`, 20000);
  const routes = (j.routes || []).filter((r) => r.result_code === 0);
  if (!routes.length && j.routes?.[0]) throw new Error(j.routes[0].result_msg || '경로 없음');
  dirCache.set(key, { at: Date.now(), data: routes });
  if (dirCache.size > 200) dirCache.delete(dirCache.keys().next().value);
  return routes;
}

module.exports = { enabled, keyword, region, directions, geocodePending, geoOf, GRADE };
