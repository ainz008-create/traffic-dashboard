// fetch + 타임아웃 + 재시도 + 동시성 제한
async function fetchText(url, { timeoutMs = 15000, retries = 1 } = {}) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/xml,text/xml,*/*' } });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      return text;
    } catch (e) {
      lastErr = e;
      if (i < retries) await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr;
}

// 작업 배열을 limit 개씩 병렬 실행
async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      try { results[i] = await worker(items[i], i); } catch (e) { results[i] = { error: e }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

// 키가 로그에 찍히지 않도록 가림
const mask = (url) => url.replace(/(serviceKey=)[^&]+/i, '$1***').replace(/(:8088\/)[^/]+/, '$1***').replace(/(apiKey=)[^&]+/i, '$1***').replace(/([?&]key=)[^&]+/i, '$1***');

module.exports = { fetchText, pool, mask };
