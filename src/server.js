// 웹서버: 정적 파일(public/) + JSON API + 백그라운드 수집기 (외부 패키지 없음)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const config = require('./config');
const collector = require('./collector');
const analysis = require('./analysis');
const route = require('./route');
const { getMeta } = require('./db');

const PUBLIC = path.join(config.root, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8' };

function send(req, res, status, body, type, extra = {}) {
  // 화면 파일은 매번 서버에 "바뀌었나?"를 확인(no-cache) → 코드 업데이트가 바로 반영됨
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
    if (url.pathname === '/api/overview') return json(req, res, 200, analysis.overview());
    if (url.pathname === '/api/road') {
      const d = analysis.roadDetail(url.searchParams.get('id') || '');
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
    if (url.pathname === '/api/places') return json(req, res, 200, route.places(analysis, url.searchParams.get('q') || ''));
    if (url.pathname === '/api/events') return json(req, res, 200, analysis.events(url.searchParams.get('road') || ''));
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
