// 데모 DB 를 만든다: 지난 15일치 5분 간격 합성 데이터를 채워서 패턴·예측 기능을 바로 볼 수 있게 함
process.env.DATA_MODE = 'demo';
const config = require('../src/config');
const fs = require('node:fs');
for (const f of [config.dbFile, `${config.dbFile}-wal`, `${config.dbFile}-shm`]) if (fs.existsSync(f)) fs.rmSync(f);

const demo = require('../src/sources/demo');
const collector = require('../src/collector');

(async () => {
  await collector.syncRoads(true);
  const roads = collector.indexRoads();
  const step = config.intervalMin * 60;
  const end = Math.floor(Date.now() / 1000 / step) * step;
  const start = end - 15 * 86400;
  let n = 0;
  for (let ts = start; ts <= end; ts += step) {
    collector.store(ts, demo.trafficAt(ts), roads);
    if (++n % 500 === 0) process.stdout.write(`\r데모 데이터 생성 중... ${Math.round(((ts - start) / (end - start)) * 100)}%`);
  }
  console.log(`\r데모 데이터 생성 완료: ${n}개 시점 → ${config.dbFile}`);
})();
