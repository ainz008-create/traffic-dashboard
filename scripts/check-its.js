// ITS API 연결 확인 (호출 1회 = 월 한도에서 1건 차감)
//   npm run check-its            → 교통소통정보 1회
//   npm run check-its -- events  → 돌발상황정보 1회
//   npm run check-its -- budget  → 호출하지 않고 이번 달 사용량만 보기
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/config');
const its = require('../src/sources/its');
const { fetchText, mask } = require('../src/http');
const { getMeta, setMeta } = require('../src/db');

(async () => {
  if (!config.its.key) { console.error('.env 에 ITS_API_KEY 가 없습니다.'); process.exit(1); }
  const what = process.argv[2] || 'traffic';
  const b = its.budget();
  console.log(`이번 달(${b.month}) 사용 ${b.used}/${b.limit}회 · 예비 ${b.reserve}회 · 소통정보 ${b.traffic_every_min}분마다 · 돌발 ${b.events_every_min}분마다`);
  if (what === 'budget') return;

  const op = what === 'events' ? 'eventInfo' : 'trafficInfo';
  const url = its.url(op, what === 'events' ? { eventType: 'all' } : { drcType: 'all' });
  console.log(`호출: ${mask(url)}`);
  const key = `its_calls_${b.month}`;
  setMeta(key, Number(getMeta(key) || 0) + 1);
  const t0 = Date.now();
  let text;
  try { text = await fetchText(url, { timeoutMs: 120000, retries: 0 }); } catch (e) {
    console.error(`실패 (${((Date.now() - t0) / 1000).toFixed(1)}초): ${e.message}`);
    console.error('주소(호스트·포트)가 다를 수 있습니다. .env 에 ITS_API_BASE=https://www.its.go.kr:9443 로 바꿔 다시 시도해 보세요.');
    process.exit(1);
  }
  const dir = path.join(config.root, 'data', 'api-samples');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `its-${op}.txt`), text);
  console.log(`응답 ${(text.length / 1024).toFixed(0)}KB, ${((Date.now() - t0) / 1000).toFixed(1)}초 → data/api-samples/its-${op}.txt`);
  console.log(`앞부분: ${text.slice(0, 300).replace(/\s+/g, ' ')}`);
  const r = its.parseItems(text, what === 'events' ? 'eventType' : 'linkId');
  console.log(`결과코드 ${r.code ?? '(없음)'} ${r.msg || ''} · 항목 ${r.items.length}개`);
  if (r.items[0]) {
    console.log('항목 필드:', Object.keys(r.items[0]).join(', '));
    console.log('첫 항목:', JSON.stringify(r.items[0]));
  }
  if (op === 'trafficInfo' && r.items.length) {
    const names = new Map();
    for (const it of r.items) names.set(it.roadName, (names.get(it.roadName) || 0) + 1);
    console.log(`도로 ${names.size}개:`, [...names].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([n, c]) => `${n}(${c})`).join(', '));
  }
})();
