// SQLite (node:sqlite)
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
const db = new DatabaseSync(config.dbFile);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS roads (
  road_id    TEXT PRIMARY KEY,      -- 'gg:<routeId>' | 'se:<도로명>'
  source     TEXT NOT NULL,         -- gg | seoul | demo
  route_id   TEXT,
  name       TEXT NOT NULL,
  rank       TEXT,                  -- 101 고속도로, 102 도시고속도로
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS links (
  link_key   TEXT PRIMARY KEY,      -- '<source>:<linkId>'
  road_id    TEXT NOT NULL,
  link_id    TEXT NOT NULL,
  dir        TEXT NOT NULL,         -- 원본 방향 코드
  seq        INTEGER NOT NULL,      -- 도로 내 순서
  start_name TEXT,
  end_name   TEXT,
  length_m   REAL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_links_road ON links(road_id, dir, seq);

-- 링크별 관측값 (수집 시각 ts = epoch 초, 수집 주기로 내림)
CREATE TABLE IF NOT EXISTS obs (
  ts       INTEGER NOT NULL,
  link_key TEXT NOT NULL,
  spd      REAL,      -- km/h
  vol      REAL,      -- 교통량
  trvl     REAL,      -- 통행시간(초)
  delay    REAL,      -- 지체시간(초)
  grade    INTEGER,   -- 0 정보없음 1 원활 2 지체 3 정체
  PRIMARY KEY (ts, link_key)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_obs_link ON obs(link_key, ts);

-- 도로·방향별 집계 (분석·예측에 사용)
CREATE TABLE IF NOT EXISTS road_obs (
  ts         INTEGER NOT NULL,
  road_id    TEXT NOT NULL,
  dir        TEXT NOT NULL,
  avg_spd    REAL,    -- 거리가중 평균속도
  cong_km    REAL,    -- 정체 구간 길이
  slow_km    REAL,    -- 지체 구간 길이
  total_km   REAL,    -- 정보가 있는 구간 길이
  delay_min  REAL,    -- 총 지체시간(분)
  travel_min REAL,    -- 전 구간 통행시간(분)
  vol        REAL,
  PRIMARY KEY (ts, road_id, dir)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_road_obs ON road_obs(road_id, dir, ts);

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
-- IC·JC 등 지점 이름 → 좌표 (카카오 장소 검색 결과, 지도에 정체 구간을 그릴 때 사용)
CREATE TABLE IF NOT EXISTS node_geo (
  name_key TEXT PRIMARY KEY, name TEXT, lat REAL, lng REAL, place_name TEXT, category TEXT, tried_at INTEGER
);
-- 구간 실제 도로 모양 (카카오 길찾기로 한 번만 받아 저장)
CREATE TABLE IF NOT EXISTS seg_geom (key TEXT PRIMARY KEY, path TEXT, ok INTEGER, tried_at INTEGER);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, type TEXT, detail TEXT, road_name TEXT, road_no TEXT, link_id TEXT,
  x REAL, y REAL, lanes TEXT, message TEXT, start_at TEXT, end_at TEXT, first_seen INTEGER, last_seen INTEGER
);
`);

// v2: 링크의 시작/종료 노드 ID (경기도 자료는 방향·순서 필드가 비어 있어 노드 연결로 구간을 잇는다)
for (const col of ['start_node', 'end_node']) {
  try { db.exec(`ALTER TABLE links ADD COLUMN ${col} TEXT`); } catch { /* 이미 있음 */ }
}

const stmts = {
  upsertRoad: db.prepare(`INSERT INTO roads(road_id, source, route_id, name, rank, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(road_id) DO UPDATE SET name=excluded.name, rank=excluded.rank, updated_at=excluded.updated_at`),
  upsertLink: db.prepare(`INSERT INTO links(link_key, road_id, link_id, dir, seq, start_name, end_name, length_m, updated_at, start_node, end_node)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(link_key) DO UPDATE SET road_id=excluded.road_id, dir=excluded.dir, seq=excluded.seq,
      start_name=COALESCE(excluded.start_name, links.start_name), end_name=COALESCE(excluded.end_name, links.end_name),
      length_m=COALESCE(excluded.length_m, links.length_m), updated_at=excluded.updated_at,
      start_node=COALESCE(excluded.start_node, links.start_node), end_node=COALESCE(excluded.end_node, links.end_node)`),
  insertObs: db.prepare(`INSERT OR REPLACE INTO obs(ts, link_key, spd, vol, trvl, delay, grade) VALUES (?, ?, ?, ?, ?, ?, ?)`),
  insertRoadObs: db.prepare(`INSERT OR REPLACE INTO road_obs(ts, road_id, dir, avg_spd, cong_km, slow_km, total_km, delay_min, travel_min, vol)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  fillLength: db.prepare(`UPDATE links SET length_m = ? WHERE link_key = ? AND (length_m IS NULL OR length_m <= 0)`),
  getMeta: db.prepare(`SELECT value FROM meta WHERE key = ?`),
  setMeta: db.prepare(`INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`),
};

function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

const getMeta = (k) => stmts.getMeta.get(k)?.value ?? null;
const setMeta = (k, v) => stmts.setMeta.run(k, String(v));

function prune(retentionDays) {
  const cutoff = Math.floor(Date.now() / 1000) - retentionDays * 86400;
  db.prepare('DELETE FROM obs WHERE ts < ?').run(cutoff);
  db.prepare('DELETE FROM road_obs WHERE ts < ?').run(cutoff);
  db.prepare('DELETE FROM events WHERE last_seen < ?').run(Math.floor(Date.now() / 1000) - 3 * 86400);
}

module.exports = { db, stmts, tx, getMeta, setMeta, prune };
