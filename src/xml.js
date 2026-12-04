// 아주 작은 XML 파서: 공공 API 응답처럼 단순한 XML(속성 거의 없음, 평평한 레코드)을 다룬다.
// 레코드 태그 이름(item, row, ...)을 몰라도 "특정 필드를 자식으로 가진 요소"를 찾아 객체로 돌려준다.

function decode(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&')
    .trim();
}

// XML 문자열 -> { name, children: [], text } 트리
function parse(xml) {
  const root = { name: '#root', children: [], text: '' };
  const stack = [root];
  const re = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/?([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>|[^<]+/g;
  let m;
  while ((m = re.exec(xml))) {
    const tok = m[0];
    if (tok.startsWith('<![CDATA[')) {
      stack[stack.length - 1].text += tok;
    } else if (tok.startsWith('<!--') || tok.startsWith('<?') || tok.startsWith('<!')) {
      continue;
    } else if (tok.startsWith('</')) {
      if (stack.length > 1) stack.pop();
    } else if (tok.startsWith('<')) {
      const name = m[1].includes(':') ? m[1].split(':').pop() : m[1];
      const node = { name, children: [], text: '' };
      stack[stack.length - 1].children.push(node);
      if (m[3] !== '/') stack.push(node);
    } else {
      stack[stack.length - 1].text += tok;
    }
  }
  return root;
}

function leafValue(node) {
  return node.children.length === 0 ? decode(node.text) : null;
}

// keyField 를 "직접 자식"으로 가진 모든 요소를 { 자식이름: 값 } 객체로 반환
function records(xml, keyField) {
  const out = [];
  const walk = (node) => {
    const hasKey = node.children.some((c) => c.name === keyField && c.children.length === 0);
    if (hasKey) {
      const obj = {};
      for (const c of node.children) {
        const v = leafValue(c);
        if (v !== null) obj[c.name] = v;
      }
      out.push(obj);
      return;
    }
    node.children.forEach(walk);
  };
  walk(parse(xml));
  return out;
}

// 문서 안에서 처음 나오는 leaf 태그 값 (헤더 코드 등)
function first(xml, tag) {
  let found = null;
  const walk = (node) => {
    if (found !== null) return;
    if (node.name === tag && node.children.length === 0) { found = decode(node.text); return; }
    node.children.forEach(walk);
  };
  walk(parse(xml));
  return found;
}

module.exports = { parse, records, first };
