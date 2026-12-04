// 서울 도시고속도로의 링크 목록(data/seoul-links.json)을 자동으로 만든다.  (npm run seoul-links)
//  1) 도로정보 API      → 도로명 ↔ 도로 축 코드
//  2) 도로별 링크정보 API → 축 코드별 방향·순번·링크 ID
// 서울 API 의 정확한 서비스명이 문서에 잘 안 나와 있어서 후보 이름을 차례로 시도한다.
// 맞는 이름을 알면 .env 의 SEOUL_ROAD_SERVICE / SEOUL_ROADLINK_SERVICE 로 지정할 수 있다.
const fs = require('node:fs');
const config = require('../src/config');
const { records, first } = require('../src/xml');
const { fetchText, mask } = require('../src/http');

const ROAD_KEY = process.env.SEOUL_ROAD_KEY || '';
const ROADLINK_KEY = process.env.SEOUL_ROADLINK_KEY || '';
const ROAD_SERVICES = [process.env.SEOUL_ROAD_SERVICE, 'RoadInfo', 'RoadInfoList', 'TopisRoadInfo'].filter(Boolean);
const ROADLINK_SERVICES = [process.env.SEOUL_ROADLINK_SERVICE, 'LinkWithLoad', 'LinkWithRoad', 'RoadLinkInfo', 'LinkWithRoadInfo'].filter(Boolean);

// 수집할 도로 (도로명에 이 글자가 들어가면 포함). .env 의 SEOUL_ROAD_NAMES 로 바꿀 수 있음
const TARGETS = (process.env.SEOUL_ROAD_NAMES ||
  '올림픽대로,강변북로,내부순환로,동부간선,서부간선,북부간선,강남순환,분당수서,경부고속').split(',').map((s) => s.trim()).filter(Boolean);

const pick = (obj, ...res) => {
  for (const re of res) { const k = Object.keys(obj).find((x) => re.test(x)); if (k) return obj[k]; }
  return undefined;
};

async function seoulGet(key, service, start, end, ...params) {
  const url = [config.seoul.base, key, 'xml', service, start, end, ...params.map(encodeURIComponent)].join('/');
  const xml = await fetchText(url, { retries: 0 });
  const code = first(xml, 'CODE');
  const msg = first(xml, 'MESSAGE');
  return { xml, code, msg, url: mask(url) };
}

// 후보 서비스명 중 정상 응답이 오는 것을 찾는다
async function findService(key, candidates, probeParams, keyField) {
  for (const svc of candidates) {
    try {
      const r = await seoulGet(key, svc, 1, 5, ...probeParams);
      const rows = records(r.xml, keyField);
      const ok = rows.length > 0 || r.code === 'INFO-000' || r.code === 'INFO-200';
      console.log(`  - ${svc}: ${ok ? 'OK' : 'X'} ${r.code ?? ''} ${r.msg ?? ''}`);
      if (ok) return svc;
    } catch (e) {
      console.log(`  - ${svc}: X ${e.message.slice(0, 80)}`);
    }
  }
  return null;
}

(async () => {
  if (!ROAD_KEY || !ROADLINK_KEY) {
    console.error('.env 에 SEOUL_ROAD_KEY(도로정보)와 SEOUL_ROADLINK_KEY(도로별 링크정보)를 넣어주세요.');
    process.exit(1);
  }

  // 1) 도로정보
  console.log('① 도로정보 서비스 찾는 중…');
  const roadSvc = await findService(ROAD_KEY, ROAD_SERVICES, [], 'axis_cd')
    || await findService(ROAD_KEY, ROAD_SERVICES, [], 'AXIS_CD');
  if (!roadSvc) {
    console.error('도로정보 서비스명을 찾지 못했어요. 서울 열린데이터광장 API 상세 페이지의 샘플 URL 에서 서비스명을 확인해 .env 에 SEOUL_ROAD_SERVICE=이름 으로 넣어주세요.');
    process.exit(1);
  }
  const allRoads = [];
  for (let s = 1; ; s += 1000) {
    const r = await seoulGet(ROAD_KEY, roadSvc, s, s + 999);
    const rows = records(r.xml, 'axis_cd').concat(records(r.xml, 'AXIS_CD'));
    allRoads.push(...rows);
    if (rows.length < 1000) break;
  }
  fs.mkdirSync(`${config.root}/data/api-samples`, { recursive: true });
  fs.writeFileSync(`${config.root}/data/api-samples/seoul-roads.json`, JSON.stringify(allRoads, null, 2));
  console.log(`  도로 ${allRoads.length}개 (전체 목록: data/api-samples/seoul-roads.json)`);

  const roads = allRoads.map((r) => ({
    code: pick(r, /^axis_cd$/i, /axis.*cd/i, /cd$/i),
    name: pick(r, /^axis_name$/i, /axis.*n(a)?m/i, /road.*n(a)?m/i, /n(a)?m/i) || '',
  })).filter((r) => r.code && TARGETS.some((t) => r.name.includes(t)));
  console.log(`  대상 도로: ${roads.map((r) => `${r.name}(${r.code})`).join(', ') || '없음'}`);
  if (!roads.length) {
    console.error('대상 도로를 찾지 못했어요. data/api-samples/seoul-roads.json 의 도로명을 보고 SEOUL_ROAD_NAMES 를 조정하세요.');
    process.exit(1);
  }

  // 2) 도로별 링크정보
  console.log('② 도로별 링크정보 서비스 찾는 중…');
  const linkSvc = await findService(ROADLINK_KEY, ROADLINK_SERVICES, [roads[0].code], 'link_id')
    || await findService(ROADLINK_KEY, ROADLINK_SERVICES, [roads[0].code], 'LINK_ID');
  if (!linkSvc) {
    console.error('도로별 링크정보 서비스명을 찾지 못했어요. 샘플 URL 의 서비스명을 .env 에 SEOUL_ROADLINK_SERVICE=이름 으로 넣어주세요.');
    process.exit(1);
  }

  const out = { generated_at: new Date().toISOString(), road_service: roadSvc, link_service: linkSvc, roads: [] };
  let total = 0;
  for (const road of roads) {
    const r = await seoulGet(ROADLINK_KEY, linkSvc, 1, 1000, road.code);
    const rows = records(r.xml, 'link_id').concat(records(r.xml, 'LINK_ID'));
    const dirs = {};
    for (const row of rows) {
      const dir = String(pick(row, /^axis_dir$/i, /dir/i) ?? '0');
      const seq = Number(pick(row, /^link_seq$/i, /seq/i) ?? 0);
      const id = pick(row, /^link_id$/i);
      (dirs[dir] ||= []).push({ seq, id });
    }
    const directions = {};
    for (const [d, arr] of Object.entries(dirs)) directions[d] = arr.sort((a, b) => a.seq - b.seq).map((x) => String(x.id));
    const n = Object.values(directions).reduce((a, x) => a + x.length, 0);
    total += n;
    console.log(`  ${road.name}: 방향 ${Object.keys(directions).length}개, 링크 ${n}개`);
    out.roads.push({ name: road.name, code: road.code, rank: '102', directions });
  }
  fs.writeFileSync(config.seoul.linksFile, JSON.stringify(out, null, 2));
  console.log(`\n완료: ${config.seoul.linksFile} 생성 완료 (도로 ${out.roads.length}개, 링크 ${total}개)`);
  console.log(`   서울 실시간 API 를 수집 1회당 약 ${total}번 호출합니다. 너무 많으면 SEOUL_ROAD_NAMES 로 도로를 줄이세요.`);
  console.log('   서버를 다시 시작하면 서울 수집이 켜집니다.');
})();
