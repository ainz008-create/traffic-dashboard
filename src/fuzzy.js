// 비슷한 말 검색
//  - 띄어쓰기·대소문자 무시, 나들목=IC, 분기점=JC, 요금소·톨게이트=TG, "고속도로"·"선" 생략 허용
//  - 초성 검색 (ㄱㅂ → 경부)
//  - 자모 단위 오타 허용 (경부고속도러, 판교제이씨 같은 입력)
const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
const JONG = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

// 검색용으로 다듬기
function canon(v, keepRoadWord = false) {
  const s = String(v || '').toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[()·.,_\-[\]]/g, '')
    .replace(/나들목|인터체인지|아이씨/g, 'ic')
    .replace(/분기점|정션|제이씨/g, 'jc')
    .replace(/요금소|톨게이트|영업소|티지/g, 'tg');
  return keepRoadWord ? s : s.replace(/고속국도|고속도로/g, '');
}

const isCho = (s) => /^[ㄱ-ㅎ]+$/.test(s);
function chosung(s) {
  let out = '';
  for (const ch of s) {
    const c = ch.charCodeAt(0) - 0xac00;
    out += c >= 0 && c < 11172 ? CHO[Math.floor(c / 588)] : ch;
  }
  return out;
}
function jamo(s) {
  let out = '';
  for (const ch of s) {
    const c = ch.charCodeAt(0) - 0xac00;
    if (c >= 0 && c < 11172) out += CHO[Math.floor(c / 588)] + JUNG[Math.floor((c % 588) / 28)] + JONG[c % 28];
    else out += ch;
  }
  return out;
}

function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return m || n;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

// 질의를 한 번만 준비해 두고 여러 대상에 점수를 매긴다
function prepare(q) {
  const c = canon(q);
  const bare = c.replace(/선$/, '');
  return { raw: q, c, bare, cho: isCho(c), j: jamo(bare) };
}

// 0 = 관련 없음, 높을수록 가까움
function score(p, target) {
  if (!p.c) return 0;
  const t = canon(target);
  const tb = t.replace(/선$/, '');
  if (!t) return 0;
  if (t === p.c || tb === p.bare) return 100;
  if (t.startsWith(p.bare)) return 92 - Math.min(10, t.length - p.bare.length);
  if (t.includes(p.bare)) return 80;
  if (p.cho) {
    const tc = chosung(tb);
    if (tc.startsWith(p.c)) return 75;
    if (tc.includes(p.c)) return 68;
    return 0;
  }
  // 자모 단위: 입력 중인 글자("판교ㅈ"), 오타("경부고속도러"). 오타 비교는 "고속도로"를 살린 이름과 한다
  if (jamo(tb).includes(p.j)) return 66;
  if (p.j.length < 4) return 0;
  const tj = jamo(canon(target, true).replace(/선$/, ''));
  // 대상 안에서 질의 길이만큼 잘라 가장 가까운 부분과 비교
  let best = Infinity;
  const L = p.j.length;
  for (let i = 0; i + L - 1 <= tj.length + 1 && i < tj.length; i++) {
    best = Math.min(best, lev(p.j, tj.slice(i, i + L)));
    if (best === 0) break;
  }
  best = Math.min(best, lev(p.j, tj));
  const allowed = L <= 6 ? 1 : L <= 12 ? 2 : 3;
  return best <= allowed ? 60 - best * 8 : 0;
}

module.exports = { canon, prepare, score, chosung, jamo };
