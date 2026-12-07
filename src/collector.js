// 수집기: 도로·링크 기준정보 동기화(하루 1회) + 소통정보 주기 수집 + 도로별 집계
const config = require('./config');
const { db, stmts, tx, getMeta, setMeta, prune } = require('./db');
const { ruleFor, gradeFromSpeed, isRampLink, cleanName } = require('./rules');

const sources = config.mode === 'demo'
  ? [require('./sources/demo')]
  : [require('./sources/gyeonggi'), require('./sources/seoul'), require('./sources/its'), require('./sources/ex')];

const status = { lastRun: null, lastOk: null, lastError: null, lastCount: 0, running: false };

const linkKey = (roadId, linkId) => `${roadId}:${linkId}`;
const nowSec = () => Math.floor(Date.now() / 1000);

function saveRoads(roads) {
  const t = nowSec();
  tx(() => {
    for (const r of roads) {
      stmts.upsertRoad.run(r.road_id, r.source, r.route_id, r.name, r.rank, t);
      for (const l of r.links) {
        stmts.upsertLink.run(linkKey(r.road_id, l.link_id), r.road_id, l.link_id, String(l.dir), l.seq ?? 0,
          cleanName(l.start_name), cleanName(l.end_name), l.length_m ?? null, t, l.start_node ?? null, l.end_node ?? null);
      }
    }
  });
}

async function syncRoads(force = false) {
  for (const src of sources) {
    if (!src.enabled()) continue;
    const key = `roads_synced_${src.name}`;
    const last = Number(getMeta(key) || 0);
    const changed = src.version && src.version() > last; // 설정 파일이 바뀌었으면 즉시 재동기화
    if (!force && !changed && nowSec() - last < 86400) continue;
    try {
      const roads = await src.syncRoads();
      if (roads === null) continue; // 도로 목록을 따로 받지 않는 소스 (ITS)
      saveRoads(roads);
      setMeta(key, nowSec());
      console.log(`[수집기] ${src.label}: 도로 ${roads.length}개 동기화`);
    } catch (e) {
      console.error(`[수집기] ${src.label} 도로 동기화 실패:`, e.message);
      status.lastError = `${src.label}: ${e.message}`;
    }
  }
}

function loadRoads() {
  const roads = db.prepare('SELECT * FROM roads').all();
  const links = db.prepare('SELECT * FROM links ORDER BY road_id, dir, seq').all();
  const byRoad = new Map(roads.map((r) => [r.road_id, { ...r, links: [] }]));
  for (const l of links) byRoad.get(l.road_id)?.links.push(l);
  return [...byRoad.values()];
}

// 한 시점(ts)의 링크 관측값 → 도로·방향 집계
function aggregate(ts, roadIds) {
  const q = db.prepare(`SELECT l.road_id, l.dir, l.length_m, l.start_name, l.end_name, o.spd, o.vol, o.grade, r.rank, r.source
    FROM obs o JOIN links l ON l.link_key = o.link_key JOIN roads r ON r.road_id = l.road_id
    WHERE o.ts = ? AND l.road_id = ?`);
  for (const roadId of roadIds) {
    const groups = new Map();
    for (const row of q.all(ts, roadId)) {
      if (!(row.spd > 0) || !(row.length_m > 0)) continue;
      if (row.source === 'gg' && isRampLink(row)) continue; // IC 안쪽 연결로 제외
      const g = groups.get(row.dir) || { km: 0, cong: 0, slow: 0, travel: 0, free: 0, vol: 0 };
      const km = row.length_m / 1000;
      g.km += km;
      g.travel += (km / row.spd) * 60;
      g.free += (km / ruleFor(row.rank).freeFlow) * 60;
      if (row.grade === 3) g.cong += km; else if (row.grade === 2) g.slow += km;
      g.vol += row.vol || 0;
      groups.set(row.dir, g);
    }
    for (const [dir, g] of groups) {
      if (g.km === 0) continue;
      stmts.insertRoadObs.run(ts, roadId, dir, g.km / (g.travel / 60), g.cong, g.slow, g.km,
        Math.max(0, g.travel - g.free), g.travel, g.vol);
    }
  }
}

// 수집 결과 저장 (live·demo·백필 공용)
function store(ts, rows, roadsById) {
  const touched = new Set();
  tx(() => {
    for (const row of rows) {
      const road = roadsById.get(row.road_id);
      if (!road) continue;
      const key = linkKey(row.road_id, row.link_id);
      // 소통정보에 들어 있는 이름·노드·길이로 링크 정보를 항상 최신으로 (경기도는 이것이 유일한 기준정보)
      if (!road.linkKeys.has(key) || row.start_node || row.length_m) {
        stmts.upsertLink.run(key, row.road_id, row.link_id, String(row.dir ?? '0'), row.seq ?? 0,
          cleanName(row.start_name), cleanName(row.end_name), row.length_m ?? null, nowSec(), row.start_node ?? null, row.end_node ?? null);
        road.linkKeys.add(key);
      }
      const spd = row.spd > 0 ? row.spd : null;
      const grade = row.grade >= 1 && row.grade <= 3 ? row.grade : gradeFromSpeed(spd, road.rank);
      stmts.insertObs.run(ts, key, spd, row.vol ?? null, row.trvl ?? null, null, grade);
      touched.add(row.road_id);
    }
    aggregate(ts, touched);
  });
  return touched.size;
}

function indexRoads() {
  return new Map(loadRoads().map((r) => [r.road_id, { ...r, linkKeys: new Set(r.links.map((l) => l.link_key)) }]));
}

async function collect() {
  if (status.running) return;
  status.running = true;
  status.lastRun = new Date().toISOString();
  try {
    await syncRoads();
    const roads = loadRoads();
    const step = config.intervalMin * 60;
    const ts = Math.floor(nowSec() / step) * step;
    let rows = [];
    for (const src of sources) {
      if (!src.enabled()) continue;
      try {
        const got = await src.fetchTraffic(roads);
        if (got.roads?.length) saveRoads(got.roads); // 응답에서 새로 알게 된 도로 (ITS)
        rows = rows.concat(got);
      } catch (e) {
        console.error(`[수집기] ${src.label} 수집 실패:`, e.message);
        status.lastError = `${src.label}: ${e.message}`;
      }
      if (src.fetchEvents) {
        try { await src.fetchEvents(); } catch (e) {
          console.error(`[수집기] ${src.label} 돌발상황 실패:`, e.message);
          status.lastError = `${src.label}: ${e.message}`;
        }
      }
    }
    if (rows.length) {
      store(ts, rows, indexRoads());
      status.lastOk = new Date().toISOString();
      status.lastCount = rows.length;
      setMeta('last_collect_ts', ts);
    }
    console.log(`[수집기] ${new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })} 링크 ${rows.length}건 저장`);
    if (Math.random() < 0.02) prune(config.retentionDays);
    // 지도용: 아직 좌표가 없는 IC·JC 를 조금씩 찾는다 (카카오 키가 있을 때)
    require('./kakao').geocodePending(require('./analysis')).catch((e) => console.warn('[카카오] 좌표 찾기 오류:', e.message));
  } catch (e) {
    status.lastError = e.message;
    console.error('[수집기] 오류:', e);
  } finally {
    status.running = false;
  }
}

// 한 번만 실행되는 데이터 정리 (v2)
//  - 경기도 링크의 엉터리 방향 그룹("", 0, 1, 2)을 하나("all")로 합치고 "없음" 이름 제거
//  - 경기도 도로 집계를 다시 계산, 도로 목록 다시 받기(누락된 도로 복구)
function migrate() {
  if (getMeta('schema_v2')) return;
  const n = db.prepare("SELECT COUNT(*) AS n FROM links WHERE road_id LIKE 'gg:%'").get().n;
  if (n > 0) {
    console.log('[수집기] 경기도 데이터 구조를 정리하는 중… (한 번만)');
    tx(() => {
      db.exec(`UPDATE links SET dir = 'all', seq = 0 WHERE road_id LIKE 'gg:%'`);
      db.exec(`UPDATE links SET start_name = NULL WHERE start_name IN ('없음', '-', '')`);
      db.exec(`UPDATE links SET end_name = NULL WHERE end_name IN ('없음', '-', '')`);
      db.exec(`DELETE FROM road_obs WHERE road_id LIKE 'gg:%'`);
      const roadIds = db.prepare("SELECT road_id FROM roads WHERE road_id LIKE 'gg:%'").all().map((r) => r.road_id);
      for (const { ts } of db.prepare('SELECT DISTINCT ts FROM obs ORDER BY ts').all()) aggregate(ts, roadIds);
    });
  }
  setMeta('roads_synced_gg', 0);
  setMeta('schema_v2', 1);
}
migrate();

function start() {
  const active = sources.filter((s) => s.enabled());
  if (active.length === 0) {
    console.warn('[수집기] 활성화된 데이터 소스가 없습니다. .env 의 GG_API_KEY 를 확인하거나 DATA_MODE=demo 로 실행하세요.');
  }
  collect();
  // 수집 주기 경계에 맞춰 실행 (예: 5분 → 00, 05, 10분 …) + API 반영 지연을 고려해 40초 뒤
  const step = config.intervalMin * 60000;
  const delay = step - (Date.now() % step) + 40000;
  setTimeout(() => { collect(); setInterval(collect, step); }, delay);
}

module.exports = { start, collect, syncRoads, store, indexRoads, status, sources };
