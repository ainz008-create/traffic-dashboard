// 한국도로공사 API 연결 확인
//   npm run check-ex
const config = require('../src/config');
const ex = require('../src/sources/ex');

(async () => {
  if (!config.ex.key) { console.error('.env 에 EX_API_KEY 가 없습니다.'); process.exit(1); }
  for (const op of ['odtraffic/trafficAmountByRealtime', 'burstInfo/realTimeSms']) {
    const t0 = Date.now();
    try {
      const j = await ex.getJSON(op, { numOfRows: 10000, pageNo: 1 });
      const list = ex.listOf(j);
      console.log(`[${op}] ${((Date.now() - t0) / 1000).toFixed(1)}초, count=${j.count} pageSize=${j.pageSize ?? '-'} 받은 항목 ${list.length}개`);
      if (list[0]) console.log('  필드:', Object.keys(list[0]).join(', '));
      const sample = op.startsWith('burst') ? list.find((e) => !/이벤트|홍보/.test(e.accType || '')) || list[0] : list[0];
      if (sample) console.log('  예:', JSON.stringify(sample));
      if (op.startsWith('odtraffic')) {
        const routes = new Map();
        for (const it of list) routes.set(it.routeName, (routes.get(it.routeName) || 0) + 1);
        console.log(`  노선 ${routes.size}개:`, [...routes].slice(0, 12).map(([n, c]) => `${n}(${c})`).join(', '));
        const ezone = list.filter((it) => it.routeNo === '0010').slice(0, 4).map((it) => `${it.conzoneId} ${it.conzoneName} ${it.updownTypeCode}`);
        console.log('  경부선 앞부분:', ezone.join(' / '));
      }
    } catch (e) {
      console.error(`[${op}] 실패: ${e.message}`);
    }
  }
})();
