// HTTP 서버: public/ 정적 파일, /api/*, 수집기 실행
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const config = require('./config');
const collector = require('./collector');
const analysis = require('./analysis');
const route = require('./route');
const kakao = require('./kakao');
const mapdata = require('./mapdata');

// "37.5,127.0" → { lat, lng }
const parseLatLng = (v) => {
  const [lat, lng] = String(v || '').split(',').map(Number);
  return lat >= 33 && lat <= 39 && lng >= 124 && lng <= 132 ? { lat, lng } : null;
};

// 출발/도착 자동완성: 좌표 있는 IC·JC + 카카오 장소 검색
async function placesFor(q) {
  const ours = route.places(analysis, q, 6).map((p) => ({ type: 'ic', name: p.name, sub: p.roads.slice(0, 3).join(', '), ...(kakao.geoOf(p.name) || {}) }))
    .filter((p) => p.lat != null);
  let theirs = [];
  if (kakao.enabled() && q.trim().length >= 1) {
    try { theirs = (await kakao.keyword(q, { size: 8 })).map((d) => ({ type: 'place', name: d.name, sub: d.address, lat: d.lat, lng: d.lng })); } catch (e) { console.warn(e.message); }
  }
  const seen = new Set(ours.map((p) => p.name));
  return [...ours.slice(0, 4), ...theirs.filter((p) => !seen.has(p.name))].slice(0, 10);
}

async function handleAsync(url) {
  if (url.pathname === '/api/places') return [200, await placesFor(url.searchParams.get('q') || '')];
  if (url.pathname === '/api/directions') {
    if (!kakao.enabled()) return [503, { error: '서버에 카카오 REST 키가 설정되지 않음 (KAKAO_REST_KEY)' }];
    const from = parseLatLng(url.searchParams.get('from')), to = parseLatLng(url.searchParams.get('to'));
    if (!from || !to) return [400, { error: '출발·도착 좌표가 올바르지 않음' }];
    return [200, await mapdata.directions(analysis, from, to)];
  }
  return null;
}
const { getMeta } = require('./db');

const PUBLIC = path.join(config.root, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8' };

function send(req, res, status, body, type, extra = {}) {
  // 정적 파일은 no-cache (배포 직후 바로 반영)
  const headers = { 'Content-Type': type, 'Cache-Control': type.startsWith('application/json') ? 'no-store' : 'no-cache', ...extra };
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (/\bgzip\b/.test(req.headers['accept-encoding'] || '') && buf.length > 1024) {
    buf = zlib.gzipSync(buf); headers['Content-Encoding'] = 'gzip';
  }
  res.writeHead(status, headers);
  res.end(buf);
}
const json = (req, res, status, obj) => send(req, res, status, JSON.stringify(obj), 'application/json; charset=utf-8');

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    // ?at=초 : 지난 시간 다시 보기 (최근 14일)
    const atRaw = Number(url.searchParams.get('at') || 0);
    const at = atRaw > Date.now() / 1000 - 14 * 86400 && atRaw < Date.now() / 1000 ? Math.floor(atRaw) : null;
    const asOf = (fn) => analysis.withAsOf(at, fn);
    if (url.pathname === '/api/pattern') {
      const q = (k) => url.searchParams.get(k) || '';
      if (q('from') && q('to')) {
        const d = analysis.patternSection(q('road'), q('dir'), q('from'), q('to'));
        return d ? json(req, res, 200, d) : json(req, res, 404, { error: '구간을 찾을 수 없습니다' });
      }
      return json(req, res, 200, analysis.pattern(q('road'), q('dir')));
    }
    if (url.pathname === '/api/pattern/points') return json(req, res, 200, analysis.patternPoints(url.searchParams.get('road') || '', url.searchParams.get('dir') || ''));
    if (url.pathname === '/api/timeline') return json(req, res, 200, analysis.timeline(Math.min(14 * 24, Number(url.searchParams.get('hours') || 48))));
    if (url.pathname === '/api/top') return json(req, res, 200, asOf(() => analysis.topLinks(5)));
    if (url.pathname === '/api/overview') return json(req, res, 200, asOf(() => analysis.overview()));
    if (url.pathname === '/api/road') {
      const d = asOf(() => analysis.roadDetail(url.searchParams.get('id') || ''));
      return d ? json(req, res, 200, d) : json(req, res, 404, { error: '도로를 찾을 수 없습니다' });
    }
    if (url.pathname === '/api/search') return json(req, res, 200, analysis.search(url.searchParams.get('q') || ''));
    if (url.pathname === '/api/place') {
      const d = analysis.placeDetail(url.searchParams.get('road') || '', url.searchParams.get('node') || '');
      return d ? json(req, res, 200, d) : json(req, res, 404, { error: '지점을 찾을 수 없습니다' });
    }
    if (url.pathname === '/api/route') {
      const from = url.searchParams.get('from') || '', to = url.searchParams.get('to') || '';
      if (!from.trim() || !to.trim()) return json(req, res, 400, { error: '출발지와 도착지를 입력하세요' });
      return json(req, res, 200, route.route(analysis, from, to));
    }
    if (url.pathname === '/api/config') return json(req, res, 200, { kakaoJsKey: config.kakao.jsKey || null, directions: kakao.enabled() });
    if (url.pathname === '/api/map') return json(req, res, 200, asOf(() => mapdata.segments(analysis)));
    if (url.pathname === '/api/insights') return json(req, res, 200, asOf(() => require('./insights').insights(analysis)));
    if (url.pathname === '/api/places' || url.pathname === '/api/directions') {
      handleAsync(url).then(([status, body]) => json(req, res, status, body))
        .catch((e) => { console.error('[서버]', e.message); json(req, res, 502, { error: e.message }); });
      return;
    }
    if (url.pathname === '/api/events') return json(req, res, 200, asOf(() => analysis.events(url.searchParams.get('road') || '')));
    if (url.pathname === '/api/status') {
      return json(req, res, 200, {
        mode: config.mode, interval_min: config.intervalMin,
        sources: collector.sources.map((s) => ({ name: s.name, label: s.label, enabled: s.enabled() })),
        its: collector.sources.find((s) => s.name === 'its')?.budget?.() ?? null,
        collector: collector.status, last_collect_ts: Number(getMeta('last_collect_ts') || 0) || null,
      });
    }
    if (url.pathname === '/healthz') return send(req, res, 200, 'ok', 'text/plain');

    // 없는 API 주소는 웹페이지 대신 JSON 404
    if (url.pathname.startsWith('/api/')) return json(req, res, 404, { error: `없는 API: ${url.pathname}` });

    // 정적 파일
    let file = path.normalize(path.join(PUBLIC, decodeURIComponent(url.pathname)));
    if (!file.startsWith(PUBLIC)) return send(req, res, 403, 'forbidden', 'text/plain');
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) file = path.join(PUBLIC, 'index.html');
    const mtime = fs.statSync(file).mtime;
    const lastMod = mtime.toUTCString();
    if (req.headers['if-modified-since'] === lastMod) { res.writeHead(304, { 'Cache-Control': 'no-cache', 'Last-Modified': lastMod }); return res.end(); }
    return send(req, res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream', { 'Last-Modified': lastMod });
  } catch (e) {
    console.error('[서버] 오류:', e);
    return json(req, res, 500, { error: '서버 오류' });
  }
});

server.listen(config.port, () => {
  console.log(`[서버] http://localhost:${config.port}  (모드: ${config.mode}, 수집 주기 ${config.intervalMin}분)`);
  if (process.env.NO_COLLECT !== '1') collector.start();
});
