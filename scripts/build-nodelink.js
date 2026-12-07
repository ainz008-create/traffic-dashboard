// 표준노드링크(ITS 국가교통정보센터 배포)에서 고속도로·도시고속도로 링크와 지점 이름만 뽑아
// data/nodelink-ex.json 을 만든다. (ITS 교통소통정보에는 지점 이름이 없어서 이 표로 붙인다)
//
// 사용법 (내 PC):  npm run build-nodelink -- "C:\traffic-dashboard\nodelink"
//   - 폴더 안(하위 폴더 포함)에서 MOCT_LINK.dbf, MOCT_NODE.dbf 를 찾아 읽는다
//   - 결과 파일은 몇 MB 이하라 GitHub 에 같이 올리면 서버도 그대로 쓴다
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/config');

const dir = process.argv[2] || path.join(config.root, 'nodelink');
if (!fs.existsSync(dir)) {
  console.error(`폴더가 없습니다: ${dir}\n표준노드링크 zip 을 이 폴더에 풀거나 경로를 넣어주세요.  예) npm run build-nodelink -- "C:\\nodelink"`);
  process.exit(1);
}

function findFile(root, re) {
  for (const name of fs.readdirSync(root)) {
    const p = path.join(root, name);
    if (fs.statSync(p).isDirectory()) { const r = findFile(p, re); if (r) return r; }
    else if (re.test(name)) return p;
  }
  return null;
}
const linkDbf = findFile(dir, /^MOCT_LINK\.dbf$/i);
const nodeDbf = findFile(dir, /^MOCT_NODE\.dbf$/i);
if (!linkDbf || !nodeDbf) {
  console.error(`MOCT_LINK.dbf / MOCT_NODE.dbf 를 찾지 못했습니다 (${dir}). zip 압축을 풀었는지 확인하세요.`);
  process.exit(1);
}

// 표준노드링크 DBF 의 한글은 EUC-KR(CP949)
const decoder = new TextDecoder('euc-kr');

// DBF 를 한 레코드씩 읽어 필요한 열만 넘겨준다
function readDbf(file, wanted, onRow) {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(32);
  fs.readSync(fd, head, 0, 32, 0);
  const nRec = head.readUInt32LE(4), headerLen = head.readUInt16LE(8), recLen = head.readUInt16LE(10);
  const hdr = Buffer.alloc(headerLen);
  fs.readSync(fd, hdr, 0, headerLen, 0);
  const fields = [];
  let off = 1;
  for (let p = 32; p + 32 <= headerLen && hdr[p] !== 0x0d; p += 32) {
    const name = hdr.toString('latin1', p, p + 11).replace(/\0.*$/, '').trim().toUpperCase();
    const len = hdr[p + 16];
    fields.push({ name, off, len });
    off += len;
  }
  const pick = {};
  for (const [key, re] of Object.entries(wanted)) {
    const f = fields.find((x) => re.test(x.name));
    if (!f && key.endsWith('?')) continue; // 선택 열
    if (!f) throw new Error(`${path.basename(file)} 에 ${key} 열이 없습니다. 열 목록: ${fields.map((x) => x.name).join(', ')}`);
    pick[key] = f;
  }
  const CHUNK = 4000;
  const buf = Buffer.alloc(recLen * CHUNK);
  for (let i = 0; i < nRec; i += CHUNK) {
    const n = Math.min(CHUNK, nRec - i);
    fs.readSync(fd, buf, 0, recLen * n, headerLen + i * recLen);
    for (let j = 0; j < n; j++) {
      const base = j * recLen;
      if (buf[base] === 0x2a) continue; // 삭제된 레코드
      const row = {};
      for (const [key, f] of Object.entries(pick)) {
        row[key] = decoder.decode(buf.subarray(base + f.off, base + f.off + f.len)).replace(/\0/g, '').trim();
      }
      onRow(row);
    }
    if (i % 100000 === 0) process.stdout.write(`\r  ${path.basename(file)} 읽는 중 ${Math.round((i / nRec) * 100)}%`);
  }
  fs.closeSync(fd);
  process.stdout.write(`\r  ${path.basename(file)} ${nRec}건 읽음        \n`);
}

// 열 이름 끝의 ? 는 선택 열
const RANKS = new Set(['101', '102']); // 101 고속국도, 102 도시고속도로
const links = {};
const usedNodes = new Set();
readDbf(linkDbf, {
  id: /^LINK_?ID$/, f: /^F_?NODE$/, t: /^T_?NODE$/, rank: /^ROAD_?RANK$/, name: /^ROAD_?NAME$/, len: /^LENGTH$/, 'no?': /^ROAD_?NO$/,
}, (r) => {
  if (!RANKS.has(r.rank)) return;
  const no = String(parseInt(r['no?'], 10) || '');
  links[r.id] = [r.f, r.t, Math.round(Number(r.len) || 0), r.rank, r.name, no];
  usedNodes.add(r.f); usedNodes.add(r.t);
});

const nodes = {};
readDbf(nodeDbf, { id: /^NODE_?ID$/, name: /^NODE_?NAME$/ }, (r) => {
  if (usedNodes.has(r.id) && r.name) nodes[r.id] = r.name;
});

const out = path.join(config.root, 'data', 'nodelink-ex.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ generated_at: new Date().toISOString(), source: path.basename(path.dirname(linkDbf)), links, nodes }));
const nLinks = Object.keys(links).length, nNodes = Object.keys(nodes).length;
console.log(`완료: ${out}`);
console.log(`  고속도로·도시고속도로 링크 ${nLinks}개, 이름 있는 지점 ${nNodes}개 (${(fs.statSync(out).size / 1e6).toFixed(1)}MB)`);
const sample = Object.entries(links).find(([, v]) => nodes[v[0]] && nodes[v[1]]);
if (sample) console.log(`  예) ${sample[1][4]}: ${nodes[sample[1][0]]} → ${nodes[sample[1][1]]} (${sample[1][2]}m)`);
console.log('이 파일을 git add / commit / push 하고 서버에서 git pull 하면 됩니다.');
