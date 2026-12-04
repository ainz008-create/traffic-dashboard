// 서울 열린데이터광장 TOPIS OPEN API
//  - TrafficInfo : 링크별 실시간 속도 (링크 ID 를 넣어 1개씩 조회)
//  - LinkInfo    : 링크 이름/시종점/길이
// 서울 API 는 링크 ID 를 알아야 하므로 data/seoul-links.json 에 도로별 링크 목록을 둔다.
//
// data/seoul-links.json 형식:
// { "roads": [ { "name": "올림픽대로", "rank": "102",
//               "directions": { "행주대교→강일IC": ["1220003800", ...], "강일IC→행주대교": [...] } } ] }
const fs = require('node:fs');
const config = require('../config');
const { records } = require('../xml');
const { fetchText, pool } = require('../http');

const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const pick = (obj, re) => { const k = Object.keys(obj).find((x) => re.test(x)); return k ? obj[k] : undefined; };

function loadLinkFile() {
  if (!fs.existsSync(config.seoul.linksFile)) return null;
  try { return JSON.parse(fs.readFileSync(config.seoul.linksFile, 'utf8')); } catch (e) {
    console.warn('[서울] seoul-links.json 파싱 실패:', e.message); return null;
  }
}

const enabled = () => !!config.seoul.trafficKey && !!loadLinkFile();

async function seoulCall(key, service, linkId) {
  const url = `${config.seoul.base}/${key}/xml/${service}/1/5/${encodeURIComponent(linkId)}`;
  const xml = await fetchText(url);
  const rows = records(xml, 'link_id').concat(records(xml, 'LINK_ID'));
  if (rows.length === 0 && /INFO-|ERROR-/.test(xml)) {
    const m = xml.match(/<CODE>([^<]+)<\/CODE>[\s\S]*?<MESSAGE>([^<]*)<\/MESSAGE>/);
    if (m && m[1] !== 'INFO-000') throw new Error(`[서울] ${service} ${m[1]} ${m[2]}`);
  }
  return rows;
}

async function syncRoads() {
  const file = loadLinkFile();
  if (!file || !config.seoul.trafficKey) return [];
  const roads = [];
  for (const r of file.roads || []) {
    const links = [];
    for (const [dir, ids] of Object.entries(r.directions || {})) {
      ids.forEach((id, i) => links.push({ link_id: String(id), dir, seq: i, start_name: null, end_name: null, length_m: null }));
    }
    // LinkInfo 키가 있으면 링크 이름/길이를 채운다 (처음 한 번)
    if (config.seoul.linkInfoKey) {
      await pool(links, 5, async (l) => {
        const rows = await seoulCall(config.seoul.linkInfoKey, 'LinkInfo', l.link_id);
        const row = rows[0];
        if (!row) return;
        l.start_name = pick(row, /^st_node_nm$/i) || pick(row, /st.*nm/i) || null;
        l.end_name = pick(row, /^ed_node_nm$/i) || pick(row, /ed.*nm/i) || null;
        l.length_m = num(pick(row, /map_dist|dist|len/i));
      });
    }
    roads.push({ road_id: `se:${r.name}`, source: 'seoul', route_id: r.name, name: r.name, rank: String(r.rank || '102'), links });
  }
  return roads;
}

let lastSeoulRun = 0;
async function fetchTraffic(roads) {
  if (!config.seoul.trafficKey) return [];
  // 서울 API 는 링크당 1회 호출이라 별도 주기(기본 10분)로 수집
  if (Date.now() - lastSeoulRun < config.seoul.intervalMin * 60000 - 30000) return [];
  lastSeoulRun = Date.now();

  const jobs = [];
  for (const road of roads.filter((r) => r.source === 'seoul')) {
    for (const l of road.links) jobs.push({ road, l });
  }
  const results = await pool(jobs, 5, async ({ road, l }) => {
    const rows = await seoulCall(config.seoul.trafficKey, 'TrafficInfo', l.link_id);
    const row = rows[0];
    if (!row) return null;
    return {
      road_id: road.road_id,
      link_id: l.link_id,
      dir: l.dir,
      seq: l.seq,
      spd: num(pick(row, /prcs_spd|spd/i)),
      vol: null,
      grade: null, // 속도로 계산
    };
  });
  const errs = results.filter((r) => r?.error);
  if (errs.length) console.warn(`[서울] ${errs.length}/${jobs.length} 링크 실패. 예: ${errs[0].error.message}`);
  return results.filter((r) => r && !r.error);
}

// 링크 목록 파일이 바뀌면 다시 동기화하도록 수정 시각을 알려줌
const version = () => (fs.existsSync(config.seoul.linksFile) ? Math.floor(fs.statSync(config.seoul.linksFile).mtimeMs / 1000) : 0);

module.exports = { name: 'seoul', label: '서울시 TOPIS', syncRoads, fetchTraffic, enabled, version };
