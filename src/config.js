// .env 로드 + 설정
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    } else {
      val = val.replace(/\s+#.*$/, ''); // 값 뒤 주석 제거
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}
loadEnvFile(path.join(ROOT, '.env'));
if (process.argv.includes('--demo')) process.env.DATA_MODE = 'demo';

const env = (k, d = '') => (process.env[k] ?? d).toString().trim();
const list = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);

const config = {
  root: ROOT,
  port: Number(env('PORT', '3000')),
  mode: env('DATA_MODE', 'live'), // live | demo
  intervalMin: Math.max(1, Number(env('COLLECT_INTERVAL_MIN', '5'))),
  retentionDays: Number(env('RETENTION_DAYS', '30')),
  dbFile: path.join(ROOT, 'data', env('DATA_MODE', 'live') === 'demo' ? 'demo.db' : 'traffic.db'),
  gg: {
    key: env('GG_API_KEY'),
    base: env('GG_API_BASE', 'https://openapigits.gg.go.kr/api/rest'),
    ranks: list(env('GG_ROAD_RANKS', '101,102')),
    filter: list(env('GG_ROAD_FILTER')),
  },
  seoul: {
    trafficKey: env('SEOUL_TRAFFIC_KEY'),
    linkInfoKey: env('SEOUL_LINKINFO_KEY'),
    base: env('SEOUL_API_BASE', 'http://openapi.seoul.go.kr:8088'),
    linksFile: path.join(ROOT, 'data', 'seoul-links.json'),
    intervalMin: Math.max(5, Number(env('SEOUL_INTERVAL_MIN', '10'))),
  },
  // ITS (월 호출 한도 있음)
  its: {
    key: env('ITS_API_KEY'),
    base: env('ITS_API_BASE', 'https://openapi.its.go.kr:9443').replace(/\/$/, ''),
    type: env('ITS_ROAD_TYPE', 'ex'), // ex = 고속도로
    bbox: list(env('ITS_BBOX', '124.5,132.0,33.0,38.7')).map(Number), // minX,maxX,minY,maxY (대한민국 전체)
    intervalMin: Math.max(10, Number(env('ITS_INTERVAL_MIN', '30'))),
    monthlyLimit: Number(env('ITS_MONTHLY_LIMIT', '1000')),
    reserve: Number(env('ITS_RESERVE', '30')), // 테스트 등에 남겨 둘 호출 수
    nodelinkFile: path.join(ROOT, 'data', 'nodelink-ex.json'),
  },
};

// 한국도로공사 (전국 고속도로 콘존별 실시간 속도)
config.ex = {
  key: env('EX_API_KEY'),
  base: env('EX_API_BASE', 'https://data.ex.co.kr/openapi').replace(/\/$/, ''),
  intervalMin: Math.max(5, Number(env('EX_INTERVAL_MIN', '10'))), // 응답이 커서 기본 10분
};
if (config.ex.key) config.its.key = '';

// 카카오: JS 키는 지도용, REST 키는 서버 전용
config.kakao = {
  jsKey: env('KAKAO_JS_KEY'),
  restKey: env('KAKAO_REST_KEY'),
  geocodePerRun: Number(env('KAKAO_GEOCODE_PER_RUN', '120')), // 수집 1회마다 좌표를 찾을 IC·JC 수
  geomPerRun: Number(env('KAKAO_GEOM_PER_RUN', '30')), // 수집 1회마다 도로 모양을 받을 구간 수
}; // 둘 다 있으면 도로공사만 사용

// 전국 소스가 있으면 gg 는 도시고속도로(102)만 (중복 방지)
if ((config.ex.key || config.its.key) && config.mode !== 'demo' && env('GG_KEEP_HIGHWAYS') !== '1') config.gg.ranks = ['102'];

module.exports = config;
