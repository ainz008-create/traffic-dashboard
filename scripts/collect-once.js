// 수집을 한 번만 실행 (cron 으로 돌리거나 테스트할 때)
const collector = require('../src/collector');
(async () => {
  await collector.syncRoads(process.argv.includes('--resync'));
  await collector.collect();
  console.log(collector.status);
})();
