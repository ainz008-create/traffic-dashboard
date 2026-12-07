// data/nodelink-ex.json (scripts/build-nodelink.js 결과) 읽기
//   links: { 링크ID: [시작노드, 종료노드, 길이m, 도로등급, 도로명, 노선번호] }
//   nodes: { 노드ID: 지점 이름 }
const fs = require('node:fs');
const config = require('./config');

let cache = null;
function load() {
  const file = config.its.nodelinkFile;
  if (!fs.existsSync(file)) return null;
  const mtime = fs.statSync(file).mtimeMs;
  if (cache && cache.mtime === mtime) return cache.data;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    cache = { mtime, data: { links: raw.links || {}, nodes: raw.nodes || {} } };
    console.log(`[노드링크] 링크 ${Object.keys(cache.data.links).length}개, 지점 이름 ${Object.keys(cache.data.nodes).length}개 불러옴`);
    return cache.data;
  } catch (e) {
    console.warn('[노드링크] 파일을 읽지 못했습니다:', e.message);
    return null;
  }
}

module.exports = { load };
