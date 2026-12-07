// 한국도로공사 고속도로 공공데이터 포털 OPEN API (data.ex.co.kr)
//  - odtraffic/trafficAmountByRealtime : 콘존(IC~IC 구간)별 실시간 속도·통행시간·교통량
//      routeName, routeNo, conzoneId(예: 0010CZE010 = 노선 0010, 방향 E, 순번 010), conzoneName("구서IC-영락IC"),
//      vdsId, speed, timeAvg(통행시간 초), trafficAmout, grade, updownTypeCode(E 종점방향 / S 기점방향), stdDate, stdHour
//      한 콘존에 검지기(VDS)가 여러 개면 행이 여러 개라 콘존 단위로 평균을 낸다
//  - burstInfo/realTimeSms : 실시간 돌발상황(사고·공사)
const config = require('../config');
const { fetchText, mask } = require('../http');
const { getMeta, setMeta, db } = require('../db');
const { gradeFromSpeed } = require('../rules');

const num = (v) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const nowSec = () => Math.floor(Date.now() / 1000);

async function getJSON(op, params = {}) {
  const qs = new URLSearchParams({ key: config.ex.key, type: 'json', ...params });
  const url = `${config.ex.base}/${op}?${qs}`;
  const text = await fetchText(url, { timeoutMs: 120000, retries: 1 });
  const t = text.trim();
  if (!t.startsWith('{')) {
    const blocked = /Request Blocked/i.test(t);
    throw new Error(`[도로공사] ${op} ${blocked ? '요청 차단됨(Request Blocked)' : 'JSON 이 아닌 응답'}: ${t.slice(0, 120).replace(/\s+/g, ' ')} ${mask(url)}`);
  }
  const j = JSON.parse(t);
  if (j.code && !/^(SUCCESS|0+)$/i.test(String(j.code)) && !Array.isArray(j.list)) {
    throw new Error(`[도로공사] ${op} 실패 (${j.code} ${j.message || ''}) ${mask(url)}`);
  }
  return j;
}

// 목록 필드 이름이 API 마다 달라서 첫 번째 배열을 찾는다
const listOf = (j) => Object.values(j).find(Array.isArray) || [];

// 쪽 나눔이 있으면 끝까지 받는다
async function getAll(op, params = {}) {
  const first = await getJSON(op, { numOfRows: 10000, pageNo: 1, ...params });
  let items = listOf(first);
  const pages = Math.min(50, Number(first.pageSize) || 1);
  for (let p = 2; p <= pages; p++) items = items.concat(listOf(await getJSON(op, { numOfRows: 10000, pageNo: p, ...params })));
  return items;
}

// 노선명 "경부선" → "경부고속도로", 노선번호 "0010" → 1번 (도로공사 노선코드는 번호 × 10, 지선은 끝자리가 0 이 아님)
// "남해선(순천-부산)" → "남해고속도로(순천-부산)"
const roadName = (n) => String(n || '').trim().replace(/선(?=\(|$)/, '고속도로');
const routeNumber = (code) => {
  const n = parseInt(code, 10);
  if (!(n > 0)) return null;
  return n % 10 === 0 ? n / 10 : n;
};

function due() {
  const last = Number(getMeta('ex_last_traffic') || 0);
  return nowSec() - last >= config.ex.intervalMin * 60 - 120;
}

async function fetchTraffic() {
  if (!config.ex.key || !due()) return [];
  setMeta('ex_last_traffic', nowSec());
  const items = await getAll('odtraffic/trafficAmountByRealtime');

  // 콘존 단위로 묶기
  const zones = new Map();
  for (const it of items) {
    const id = String(it.conzoneId || '').trim();
    if (!id || !it.routeNo) continue;
    const z = zones.get(id) || { it, spd: [], time: [], vol: 0 };
    const spd = num(it.speed), tm = num(it.timeAvg);
    if (spd > 0) z.spd.push(spd);
    if (tm > 0) z.time.push(tm);
    z.vol += num(it.trafficAmout) || 0;
    zones.set(id, z);
  }

  const roads = new Map();
  const rows = [];
  for (const [id, z] of zones) {
    const it = z.it;
    const code = String(it.routeNo).trim();
    const roadId = `ex:${code}`;
    if (!roads.has(roadId)) {
      roads.set(roadId, { road_id: roadId, source: 'ex', route_id: code, name: roadName(it.routeName) || `${routeNumber(code)}번 고속도로`, rank: '101', links: [] });
    }
    const parts = String(it.conzoneName || '').split('-').map((s) => s.trim()).filter(Boolean);
    const from = parts[0] || null, to = parts.length > 1 ? parts[parts.length - 1] : null;
    const spd = z.spd.length ? z.spd.reduce((a, b) => a + b, 0) / z.spd.length : null;
    const trvl = z.time.length ? z.time.reduce((a, b) => a + b, 0) / z.time.length : null;
    const m = id.match(/CZ([A-Z])(\d+)$/);
    rows.push({
      road_id: roadId,
      link_id: id,
      dir: String(it.updownTypeCode || m?.[1] || 'E').trim(),
      seq: m ? parseInt(m[2], 10) : 0,
      start_node: null,
      end_node: null,
      start_name: from,
      end_name: to,
      length_m: spd > 0 && trvl > 0 ? (spd * trvl) / 3.6 : null, // 속도 × 통행시간
      spd,
      trvl,
      vol: z.vol,
      grade: gradeFromSpeed(spd, '101'),
    });
  }
  // 콘존 이름 "A-B" 는 진행 방향 순서로 본다.
  //  1) 양방향 이름이 똑같이 적혀 있으면(방향 구분 없는 이름) S 방향 이름을 뒤집는다
  //  2) 순번(seq) 순서가 이름 순서와 반대로 이어지면 순번을 뒤집어 구간 띠가 진행 방향을 따르게 한다
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.road_id}|${r.dir}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const pairKey = (r) => `${r.start_name}>${r.end_name}`;
  for (const [k, list] of groups) {
    const [roadId, dir] = k.split('|');
    if (dir !== 'S' || !groups.has(`${roadId}|E`)) continue;
    const ePairs = new Set(groups.get(`${roadId}|E`).map(pairKey));
    const same = list.filter((r) => ePairs.has(pairKey(r))).length;
    if (same > list.length / 2) for (const r of list) [r.start_name, r.end_name] = [r.end_name, r.start_name];
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.seq - b.seq);
    let fwd = 0, back = 0;
    for (let i = 1; i < list.length; i++) {
      if (list[i - 1].end_name && list[i - 1].end_name === list[i].start_name) fwd++;
      if (list[i - 1].start_name && list[i - 1].start_name === list[i].end_name) back++;
    }
    if (back > fwd) for (const r of list) r.seq = 100000 - r.seq;
  }
  console.log(`[도로공사] 검지기 ${items.length}건 → 콘존 ${zones.size}개, 노선 ${roads.size}개`);
  rows.roads = [...roads.values()];
  return rows;
}

// ── 돌발상황 ─────────────────────────────────────────
const upsertEvent = db.prepare(`INSERT INTO events (id, type, detail, road_name, road_no, link_id, x, y, lanes, message, start_at, end_at, first_seen, last_seen)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET detail = excluded.detail, lanes = excluded.lanes, message = excluded.message,
    end_at = excluded.end_at, last_seen = excluded.last_seen`);

// 좌표: 응답의 latitude 와 altitude(실제로는 경도) 를 쓰고, 대한민국 범위를 벗어나면 버림
function coords(e) {
  let lat = num(e.latitude ?? e.yValue ?? e.coordY), lng = num(e.altitude ?? e.longitude ?? e.xValue ?? e.coordX);
  if (lat > 100 && lng < 100) [lat, lng] = [lng, lat];
  return lat >= 33 && lat <= 39 && lng >= 124 && lng <= 132 ? [lng, lat] : [null, null];
}
const pick = (o, re) => { for (const [k, v] of Object.entries(o)) if (re.test(k) && v != null && String(v).trim()) return String(v).trim(); return null; };

async function fetchEvents() {
  if (!config.ex.key) return 0;
  const last = Number(getMeta('ex_last_events') || 0);
  if (nowSec() - last < 15 * 60 - 120) return 0; // 15분마다
  setMeta('ex_last_events', nowSec());
  const items = await getAll('burstInfo/realTimeSms');
  const t = nowSec();
  let n = 0;
  for (const e of items) {
    if (/이벤트|홍보/.test(e.accType || '')) continue;
    const date = String(e.accDate || '').replace(/\./g, '-');
    // 처리 상태가 '진행'이 아니면서 사흘 넘게 지난 항목은 제외 (목록에 끝난 항목이 섞여 있음)
    const old = date && Date.parse(`${date}T00:00:00+09:00`) < Date.now() - 3 * 86400e3;
    if (old && !/진행/.test(e.accProcessNM || '')) continue;
    const lanes = [1, 2, 3, 4, 5, 6].filter((i) => e[`laneYn${i}`] === 'Y');
    // 예) accPointNM "동탄방향 26.0" + smsText "K (2차로) 비탈면보수 작업중"
    const message = [e.accPointNM, e.smsText].map((v) => String(v || '').trim()).filter(Boolean).join(' · ') || null;
    const road = pick(e, /^(roadNM|routeN(ame|m))$/i);
    const id = ['ex', e.accDate, e.accHour, e.accTypeCode, road, e.startEndTypeCode, message].join('|');
    upsertEvent.run(id, e.accType || null, e.startEndTypeCode || null, road ? roadName(road) : null,
      (pick(e, /^(nosunNM|routeNo)$/i) || '').padStart(4, '0') || null, null, ...coords(e),
      lanes.length ? `${lanes.join('·')}차로 통제` : null, message,
      date && e.accHour ? `${date} ${e.accHour}` : date || null, null, t, t);
    n++;
  }
  setMeta('its_events_ts', t); // 화면은 이 시각에 본 항목을 "진행 중"으로 표시
  console.log(`[도로공사] 돌발상황 ${items.length}건 중 ${n}건 반영`);
  return n;
}

module.exports = {
  name: 'ex', label: '한국도로공사',
  enabled: () => !!config.ex.key,
  syncRoads: async () => null, // 노선 목록은 소통정보 응답에서 만든다
  fetchTraffic, fetchEvents, getJSON, listOf, routeNumber,
};
