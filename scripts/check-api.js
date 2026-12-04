// API 키가 제대로 동작하는지 확인 (npm run check-api)
// 각 API 를 한 번씩 호출해서 결과 개수와 첫 레코드를 보여준다. 결과는 data/api-samples/ 에 저장.
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/config');
const { records, first } = require('../src/xml');
const { fetchText, mask } = require('../src/http');

const outDir = path.join(config.root, 'data', 'api-samples');
fs.mkdirSync(outDir, { recursive: true });

async function tryCall(name, url, keyField) {
  process.stdout.write(`\n▶ ${name}\n  ${mask(url)}\n`);
  const t0 = Date.now();
  try {
    const xml = await fetchText(url, { retries: 0, timeoutMs: 120000 });
    fs.writeFileSync(path.join(outDir, `${name}.xml`), xml);
    const rows = records(xml, keyField);
    const code = first(xml, 'headerCd') ?? first(xml, 'CODE');
    const msg = first(xml, 'headerMsg') ?? first(xml, 'MESSAGE');
    console.log(`  결과코드: ${code ?? '-'} ${msg ?? ''}  (응답 ${((Date.now() - t0) / 1000).toFixed(1)}초)`);
    console.log(`  레코드 ${rows.length}건${rows[0] ? ', 첫 번째:' : ''}`);
    if (rows[0]) console.log('  ', rows[0]);
    return rows;
  } catch (e) {
    console.log(`  ❌ 실패: ${e.message}`);
    return [];
  }
}

(async () => {
  if (config.gg.key) {
    const base = config.gg.base, k = encodeURIComponent(config.gg.key);
    const roads = await tryCall('gg-roads', `${base}/getRoadInfoList?serviceKey=${k}`, 'routeId');
    const target = roads.find((r) => /경부/.test(r.routeNm || '')) || roads.find((r) => String(r.roadRank) === '101') || roads[0];
    if (roads.length) {
      const byRank = roads.reduce((m, r) => ((m[r.roadRank] = (m[r.roadRank] || 0) + 1), m), {});
      console.log('  도로 등급별 개수:', byRank);
      console.log('  고속도로·도시고속도로:', roads.filter((r) => ['101', '102'].includes(String(r.roadRank))).map((r) => `${r.routeNm}(${r.routeId})`).join(', '));
    }
    if (target) {
      await tryCall('gg-links', `${base}/getRoadLinkInfoList?serviceKey=${k}&routeId=${target.routeId}`, 'linkId');
      await tryCall('gg-traffic', `${base}/getRoadLinkTrafficInfoList?serviceKey=${k}&routeId=${target.routeId}`, 'linkId');
    }
    await tryCall('gg-congest', `${base}/getRoadLinkCongestInfo?serviceKey=${k}`, 'linkId');
  } else console.log('GG_API_KEY 가 비어 있어 경기도 확인을 건너뜁니다.');

  const sampleLink = process.argv[2] || '1220003800';
  if (config.seoul.trafficKey) {
    await tryCall('seoul-traffic', `${config.seoul.base}/${config.seoul.trafficKey}/xml/TrafficInfo/1/5/${sampleLink}`, 'link_id');
  }
  if (config.seoul.linkInfoKey) {
    await tryCall('seoul-linkinfo', `${config.seoul.base}/${config.seoul.linkInfoKey}/xml/LinkInfo/1/5/${sampleLink}`, 'link_id');
  }
  console.log(`\n원본 응답은 ${outDir} 에 저장했습니다. 이 파일들을 공유하면 파서를 정확히 맞출 수 있어요.`);
})();
