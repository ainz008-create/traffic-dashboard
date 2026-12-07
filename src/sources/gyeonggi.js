// 경기도교통정보센터 API (getRoadInfoList, getRoadLinkTrafficInfoList)
// 구간정보 API는 방향·순서가 비어 있고 느려서 안 씀. 길이 = spd * trvlTime / 3.6
const config = require('../config');
const { records, first } = require('../xml');
const { fetchText, pool, mask } = require('../http');
const { cleanName } = require('../rules');

const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));

async function call(op, params = {}, opts = {}) {
  const qs = new URLSearchParams({ serviceKey: config.gg.key, ...params });
  const url = `${config.gg.base}/${op}?${qs}`;
  const xml = await fetchText(url, { timeoutMs: 60000, ...opts });
  const code = first(xml, 'headerCd');
  const msg = first(xml, 'headerMsg');
  return { xml, code, msg, url: mask(url) };
}

function checkHeader(res, rows, label) {
  // 성공 코드는 0 ("정상적으로 처리되었습니다.")
  if (rows.length === 0 && res.code && !['0', '00', '000'].includes(res.code)) {
    throw new Error(`[경기] ${label} 실패 (headerCd=${res.code}, ${res.msg || ''}) ${res.url}`);
  }
}

async function syncRoads() {
  if (!config.gg.key) return [];
  const res = await call('getRoadInfoList');
  const rows = records(res.xml, 'routeId');
  checkHeader(res, rows, '주요도로 목록');

  const roads = rows
    .filter((r) => config.gg.ranks.length === 0 || config.gg.ranks.includes(String(r.roadRank)))
    .filter((r) => config.gg.filter.length === 0 || config.gg.filter.some((f) => (r.routeNm || '').replace(/\s+/g, '').includes(f.replace(/\s+/g, ''))))
    .filter((r) => !/미수집/.test(r.routeNm || ''));

  return [...new Map(roads.map((r) => [r.routeId, r])).values()].map((r) => ({
    road_id: `gg:${r.routeId}`,
    source: 'gg',
    route_id: r.routeId,
    name: (r.routeNm || `도로 ${r.routeId}`).trim(),
    rank: String(r.roadRank || ''),
    links: [], // 링크는 소통정보 수집 때 채워진다
  }));
}

async function fetchTraffic(roads) {
  if (!config.gg.key) return [];
  // 이미 DB 에 있는 도로라도 지금 설정(GG_ROAD_RANKS)에 없는 등급이면 수집하지 않는다
  const ggRoads = roads.filter((r) => r.source === 'gg' && (config.gg.ranks.length === 0 || config.gg.ranks.includes(String(r.rank))));
  // 도로 하나에 15~20초씩 걸려서 동시 6개로 호출
  const results = await pool(ggRoads, 6, async (road) => {
    const res = await call('getRoadLinkTrafficInfoList', { routeId: road.route_id });
    const rows = records(res.xml, 'linkId');
    if (res.code === '4') return []; // 결과 없음 (예: 제2경인 인천대교 구간) → 조용히 넘어감
    checkHeader(res, rows, `${road.name} 소통정보`);
    return rows.map((t) => {
      const spd = num(t.spd), trvl = num(t.trvlTime);
      return {
        road_id: road.road_id,
        link_id: t.linkId,
        dir: 'all',
        seq: 0,
        start_node: t.startNodeId || null,
        end_node: t.endNodeId || null,
        start_name: cleanName(t.startNodeNm),
        end_name: cleanName(t.endNodeNm),
        length_m: spd > 0 && trvl > 0 ? (spd * trvl) / 3.6 : null,
        spd,
        trvl,
        vol: num(t.vol),
        grade: num(t.congGrade),
      };
    });
  });
  const out = [];
  results.forEach((r, i) => {
    if (r?.error) console.warn(`[경기] ${ggRoads[i].name} 소통정보 실패:`, r.error.message);
    else out.push(...r);
  });
  return out;
}

module.exports = { name: 'gg', label: '경기도교통정보센터', syncRoads, fetchTraffic, enabled: () => !!config.gg.key };
