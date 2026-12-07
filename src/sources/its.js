// ITS 국가교통정보센터 OPEN API (전국 고속도로)
//  - trafficInfo : 교통소통정보 (roadName, linkId, startNodeId, endNodeId, speed, travelTime, createdDate …)
//  - eventInfo   : 돌발상황정보 (eventType, roadName, roadNo, linkId, coordX/Y, message, startDate, endDate …)
//
// 월 호출 한도(기본 1000건)가 있어서 호출할 때마다 meta 에 횟수를 기록하고,
// 남은 횟수 ÷ 남은 시간으로 다음 호출 간격을 정한다 (소통정보 2 : 돌발 1 비율, 최소 30분 / 60분).
// 지점 이름은 응답에 없어서 표준노드링크 표(data/nodelink-ex.json)로 붙인다. 표가 없으면 이름 없이 수집만 한다.
const config = require('../config');
const { records } = require('../xml');
const { fetchText, mask } = require('../http');
const { getMeta, setMeta, db } = require('../db');
const { gradeFromSpeed } = require('../rules');
const nodelink = require('../nodelink');

const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const nowSec = () => Math.floor(Date.now() / 1000);

// ── 호출 수 관리 ────────────────────────────────────
// 한도는 달 단위(한국 시간 기준)로 센다
const monthKey = (d = new Date()) => {
  const k = new Date(d.getTime() + 9 * 3600e3);
  return `${k.getUTCFullYear()}${String(k.getUTCMonth() + 1).padStart(2, '0')}`;
};
const usedKey = () => `its_calls_${monthKey()}`;
const used = () => Number(getMeta(usedKey()) || 0);
function countCall() { setMeta(usedKey(), used() + 1); }

// 이번 달 남은 시간(초). ITS_SPREAD_UNTIL 이 앞으로의 시각이면 그때까지 나눠 쓴다 (예: 평가 마감)
function secondsLeft() {
  const now = Date.now();
  const until = Date.parse(process.env.ITS_SPREAD_UNTIL || '');
  if (until > now) return (until - now) / 1000;
  const k = new Date(now + 9 * 3600e3);
  const nextMonth = Date.UTC(k.getUTCFullYear(), k.getUTCMonth() + 1, 1) - 9 * 3600e3;
  return Math.max(3600, (nextMonth - now) / 1000);
}

// kind: 'traffic' (몫 2/3, 최소 config 주기) | 'events' (몫 1/3, 최소 60분)
function intervalFor(kind) {
  const usable = config.its.monthlyLimit - config.its.reserve - used();
  if (usable <= 0) return Infinity;
  const share = kind === 'traffic' ? 2 / 3 : 1 / 3;
  const min = kind === 'traffic' ? config.its.intervalMin * 60 : Math.max(60, config.its.intervalMin * 2) * 60;
  return Math.max(min, secondsLeft() / Math.max(1, Math.floor(usable * share)));
}

function due(kind) {
  const last = Number(getMeta(`its_last_${kind}`) || 0);
  const gap = intervalFor(kind);
  // 수집기는 5분마다 돌기 때문에 2분 여유를 둔다
  return Number.isFinite(gap) && nowSec() - last >= gap - 120;
}

function budget() {
  const u = used();
  return {
    month: monthKey(), used: u, limit: config.its.monthlyLimit, reserve: config.its.reserve,
    traffic_every_min: Math.round(intervalFor('traffic') / 60) || null,
    events_every_min: Math.round(intervalFor('events') / 60) || null,
    last_traffic: Number(getMeta('its_last_traffic') || 0) || null,
    last_events: Number(getMeta('its_last_events') || 0) || null,
  };
}

// ── 호출 + 응답 해석 ────────────────────────────────
function url(op, extra = {}) {
  const [minX, maxX, minY, maxY] = config.its.bbox;
  const qs = new URLSearchParams({
    apiKey: config.its.key, type: config.its.type, minX, maxX, minY, maxY, getType: 'json', ...extra,
  });
  return `${config.its.base}/${op}?${qs}`;
}

// JSON(기본) 과 XML 응답을 모두 받아 [{...}] 배열로
function parseItems(text, keyField) {
  const t = text.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    const j = JSON.parse(t);
    const header = j.header || j.response?.header || {};
    const body = j.body || j.response?.body || j;
    let items = body.items ?? body.item ?? j.items ?? [];
    if (items && !Array.isArray(items)) items = items.item ?? [items];
    if (!Array.isArray(items)) items = [items];
    return { items, code: header.resultCode ?? null, msg: header.resultMsg ?? '' };
  }
  const code = (t.match(/<resultCode>([^<]*)<\/resultCode>/) || [])[1] ?? null;
  const msg = (t.match(/<resultMsg>([^<]*)<\/resultMsg>/) || [])[1] ?? '';
  return { items: records(t, keyField), code, msg };
}

async function call(op, keyField, extra) {
  const u = url(op, extra);
  countCall(); // 실패해도 한도에서 빠질 수 있으니 먼저 센다
  const text = await fetchText(u, { timeoutMs: 120000, retries: 0 });
  const r = parseItems(text, keyField);
  if (r.items.length === 0 && r.code && !['0', '00', '000', 'SUCCESS'].includes(String(r.code))) {
    throw new Error(`[ITS] ${op} 실패 (resultCode=${r.code}, ${r.msg}) ${mask(u)}`);
  }
  return r.items;
}

// ── 도로 묶기 ───────────────────────────────────────
// 노선번호가 있으면 번호로, 없으면 도로명으로 묶는다
function roadOf(item, nl) {
  const info = nl?.links[item.linkId];
  const no = (info?.[5] || String(parseInt(item.roadNo, 10) || '')).trim();
  const name = (info?.[4] || item.roadName || '').trim();
  if (!no && !name) return null;
  const id = no ? `its:${no}` : `its:${name.replace(/\s+/g, '')}`;
  return { road_id: id, route_id: no || null, name: name || `${no}번 고속도로`, rank: info?.[3] || '101' };
}

async function fetchTraffic() {
  if (!config.its.key || !due('traffic')) return [];
  setMeta('its_last_traffic', nowSec()); // 실패해도 다음 주기까지 기다린다 (한도 보호)
  const items = await call('trafficInfo', 'linkId', { drcType: 'all' });
  const nl = nodelink.load();
  const roads = new Map();
  const rows = [];
  for (const it of items) {
    if (!it.linkId) continue;
    const road = roadOf(it, nl);
    if (!road) continue;
    // 같은 도로명에 번호가 다르게 붙는 경우가 있어 이름은 가장 먼저 본 것을 쓴다
    if (!roads.has(road.road_id)) roads.set(road.road_id, road);
    const info = nl?.links[it.linkId];
    const f = it.startNodeId || info?.[0] || null, t = it.endNodeId || info?.[1] || null;
    const spd = num(it.speed), trvl = num(it.travelTime);
    rows.push({
      road_id: road.road_id,
      link_id: String(it.linkId),
      dir: 'all',
      seq: 0,
      start_node: f,
      end_node: t,
      start_name: (f && nl?.nodes[f]) || null,
      end_name: (t && nl?.nodes[t]) || null,
      length_m: info?.[2] || (spd > 0 && trvl > 0 ? (spd * trvl) / 3.6 : null),
      spd,
      trvl,
      vol: null,
      grade: gradeFromSpeed(spd, road.rank),
    });
  }
  console.log(`[ITS] 소통정보 ${items.length}건 → 도로 ${roads.size}개 (이번 달 ${used()}/${config.its.monthlyLimit}회, 다음 ${Math.round(intervalFor('traffic') / 60)}분 뒤)`);
  rows.roads = [...roads.values()].map((r) => ({ ...r, source: 'its', links: [] }));
  return rows;
}

// ── 돌발상황(사고·공사) ─────────────────────────────
const upsertEvent = db.prepare(`INSERT INTO events (id, type, detail, road_name, road_no, link_id, x, y, lanes, message, start_at, end_at, first_seen, last_seen)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET detail = excluded.detail, lanes = excluded.lanes, message = excluded.message,
    end_at = excluded.end_at, last_seen = excluded.last_seen`);

async function fetchEvents() {
  if (!config.its.key || !due('events')) return 0;
  setMeta('its_last_events', nowSec());
  const items = await call('eventInfo', 'eventType', { eventType: 'all' });
  const t = nowSec();
  for (const e of items) {
    const id = [e.linkId, e.eventType, e.eventDetailType, e.startDate].join('|');
    upsertEvent.run(id, e.eventType || null, e.eventDetailType || null, (e.roadName || '').trim() || null,
      String(parseInt(e.roadNo, 10) || '') || null, e.linkId ? String(e.linkId) : null, num(e.coordX), num(e.coordY),
      e.lanesBlocked || e.lanesBlockType || null, (e.message || '').trim() || null, e.startDate || null, e.endDate || null, t, t);
  }
  setMeta('its_events_ts', t);
  console.log(`[ITS] 돌발상황 ${items.length}건 (이번 달 ${used()}/${config.its.monthlyLimit}회)`);
  return items.length;
}

module.exports = {
  name: 'its', label: 'ITS 국가교통정보센터',
  enabled: () => !!config.its.key,
  syncRoads: async () => null, // 도로 목록은 소통정보 응답에서 만든다
  fetchTraffic, fetchEvents, budget, parseItems, url,
};
