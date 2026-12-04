// .env 파일을 읽어 process.env 에 채운 뒤 설정 객체를 만든다 (외부 라이브러리 없음)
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
};

module.exports = config;
