// 수도권 고속도로 정체 분석 — 화면 (외부 라이브러리 없음, 그래프는 SVG 로 직접 그림)
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 0) => (v == null ? '–' : Number(v).toLocaleString('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d }));
const hhmm = (ts) => new Date(ts * 1000).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false });
const fullTime = (ts) => new Date(ts * 1000).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const GRADE = { 0: '정보 없음', 1: '원활', 2: '지체', 3: '정체' };
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const gradeColor = (g) => css(['--none', '--good', '--warn', '--crit'][g ?? 0] || '--none');
const chip = (g) => `<span class="st g${g ?? 0}">${GRADE[g ?? 0]}</span>`;
const normQ = (v) => String(v || '').replace(/\s+/g, '').toLowerCase();
const km = (v) => `${fmt(v, v >= 100 ? 0 : 1)}km`;

const state = { overview: null, rank: 'all', q: '', qPlaceRoads: null, roadId: null, dir: null, detail: null, mark: null };

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// ── 노선 표지 ─────────────────────────────────────
// 경기도 routeId 의 4~9번째 자리가 고속도로 노선 번호 (1010000011 → 1번 경부, 1010000501 → 50번 영동)
function routeNo(roadId, rank) {
  const m = String(roadId).match(/^gg:(\d{10})$/);
  if (!m || String(rank) !== '101') return null;
  const n = parseInt(m[1].slice(3, 9), 10);
  return n > 0 && n < 1000 ? n : null;
}
function mark(roadId, rank) {
  if (String(rank) !== '101') return '<span class="citymark" aria-hidden="true">도시</span>';
  const n = routeNo(roadId, rank);
  const fs = n == null ? 0 : n >= 100 ? 12.5 : 15;
  return `<svg class="shield" viewBox="0 0 40 40" aria-hidden="true">
    <path d="M4 4H36V22C36 30.5 28.5 34.8 20 38C11.5 34.8 4 30.5 4 22Z" fill="#1f4e9c"/>
    <path d="M4 4H36V11.5H4Z" fill="#d22f2f"/>
    ${n == null ? '' : `<text x="20" y="${n >= 100 ? 28 : 29}" text-anchor="middle" font-size="${fs}">${n}</text>`}
  </svg>`;
}

// ── 툴팁 ──────────────────────────────────────────
const tip = $('#tip');
function showTip(html, x, y) {
  tip.innerHTML = html; tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let left = x + 14, top = y + 14;
  if (left + w > innerWidth - 8) left = x - w - 14;
  if (top + h > innerHeight - 8) top = y - h - 14;
  tip.style.left = `${left}px`; tip.style.top = `${top}px`;
}
const hideTip = () => { tip.hidden = true; };

// 원활·지체·정체·정보없음 길이 → 막대
function compOf(r) {
  const total = r.dirs ? r.dirs.reduce((a, d) => a + (d.total_km || 0), 0) : 0;
  return { good: Math.max(0, total - r.cong_km - r.slow_km), slow: r.slow_km, jam: r.cong_km, none: 0 };
}
function bar(c, cls) {
  const parts = [[c.good, 1], [c.slow, 2], [c.jam, 3], [c.none || 0, 0]].filter(([v]) => v > 0.05);
  return `<div class="${cls}" aria-hidden="true">${parts.map(([v, g]) => `<span style="flex:${v} 0 0;background:${gradeColor(g)}"></span>`).join('')}</div>`;
}

// ── 개요 ──────────────────────────────────────────
async function loadOverview() {
  try {
    state.overview = await getJSON('/api/overview');
  } catch {
    $('#updated').textContent = '서버에 연결하지 못했어요';
    return;
  }
  const o = state.overview;
  $('#modeBadge').hidden = o.mode !== 'demo';
  $('#updated').textContent = o.updated_ts ? (innerWidth < 560 ? `${hhmm(o.updated_ts)} 기준` : `${fullTime(o.updated_ts)} 기준`) : '수집 전';
  renderHeadline(o);
  renderRoadList();
  renderHotspots(o);
  if (!state.roadId && o.roads[0]) selectRoad(o.roads[0].road_id);
  else if (state.roadId) loadDetail();
}

function renderHeadline(o) {
  const k = o.kpi;
  if (!o.roads.length) {
    $('#headline').innerHTML = '<p class="say">아직 수집된 자료가 없어요. 서버를 켜 두면 5분 안에 첫 자료가 들어와요.</p>';
    return;
  }
  const say = k.cong_km >= 1
    ? `지금 수도권 고속도로는 ${km(k.cong_km)}가 막혀 있어요.`
    : k.slow_km >= 1 ? `지금 수도권 고속도로는 대체로 원활하고, ${km(k.slow_km)}에서 속도가 줄었어요.`
    : '지금 수도권 고속도로는 모두 원활해요.';
  const diff = k.usual_cong_km != null ? k.cong_km - k.usual_cong_km : null;
  const facts = [
    ['지체 구간', km(k.slow_km)],
    ['평균 속도', `${fmt(k.avg_spd)}km/h`],
    ['가장 막힌 도로', esc(k.worst?.name ?? '–')],
  ];
  if (diff != null && Math.abs(diff) >= 0.5) facts.push(['평소 이 시간보다 정체', `<span class="${diff > 0 ? 'delta-up' : 'delta-down'}">${diff > 0 ? '+' : '−'}${km(Math.abs(diff))}</span>`]);
  $('#headline').innerHTML = `<p class="say">${say}</p>
    <ul class="facts">${facts.map(([l, v]) => `<li>${l}<b>${v}</b></li>`).join('')}</ul>`;
}

function renderRoadList() {
  if (!state.overview) return;
  const roads = state.overview.roads.filter((r) => (state.rank === 'all' || r.rank === state.rank)
    && (!state.q || normQ(r.name).includes(normQ(state.q)) || state.qPlaceRoads?.has(r.road_id)));
  $('#roadList').innerHTML = roads.map((r) => {
    const spd = r.avg_spd ?? (r.dirs.length ? Math.round(r.dirs.reduce((a, d) => a + d.avg_spd, 0) / r.dirs.length) : null);
    const sub = r.cong_km >= 0.1 || r.slow_km >= 0.1 ? `정체 ${km(r.cong_km)}, 지체 ${km(r.slow_km)}` : '막히는 곳 없음';
    return `<li><button type="button" data-id="${esc(r.road_id)}" ${r.road_id === state.roadId ? 'aria-current="true"' : ''}>
      ${mark(r.road_id, r.rank)}
      <span class="nm">${esc(r.name)}</span>
      <span class="spd">${fmt(spd)}<small>km/h</small></span>
      <span class="mini">${bar(compOf(r), 'mini-bar')}</span>
      <span class="sub">${sub}</span>
    </button></li>`;
  }).join('') || '<li class="muted" style="padding:10px 8px">조건에 맞는 도로가 없어요.</li>';
}

function renderHotspots(o) {
  const body = $('#hotspots tbody');
  if (!o.hotspots.length) {
    body.innerHTML = '<tr><td colspan="5" class="muted">지금은 지체·정체 구간이 없어요.</td></tr>';
    return;
  }
  const rank = new Map(o.roads.map((r) => [r.road_id, r.rank]));
  body.innerHTML = o.hotspots.map((h) => `
    <tr class="clickable" data-id="${esc(h.road_id)}" data-dir="${esc(h.dir ?? '')}">
      <td>${chip(h.grade)}</td>
      <td><span class="road-cell">${mark(h.road_id, rank.get(h.road_id))}${esc(h.road)}</span>${h.dir_label ? `<div class="muted" style="font-size:12.5px">${esc(h.dir_label)}</div>` : ''}</td>
      <td><span class="place">${esc(h.from)}</span><span class="arrow">→</span><span class="place">${esc(h.to)}</span></td>
      <td class="num">${km(h.km)}</td><td class="num">${fmt(h.avg_spd)}km/h</td>
    </tr>`).join('');
}

// ── 상세 ──────────────────────────────────────────
function selectRoad(id, dir = null, markName = null) {
  state.roadId = id; state.dir = dir; state.mark = markName;
  renderRoadList();
  loadDetail();
}

async function loadDetail() {
  try {
    state.detail = await getJSON(`/api/road?id=${encodeURIComponent(state.roadId)}`);
  } catch { $('#detail').innerHTML = '<p class="empty">도로 정보를 불러오지 못했어요. 새로고침해 보세요.</p>'; return; }
  const d = state.detail;
  if (!d.dirs.length) { $('#detail').innerHTML = '<p class="empty">이 도로는 아직 수집된 자료가 없어요.</p>'; return; }
  if (!d.dirs.some((x) => x.dir === state.dir)) {
    state.dir = [...d.dirs].sort((a, b) => (b.current?.cong_km ?? 0) + (b.current?.slow_km ?? 0) / 2 - ((a.current?.cong_km ?? 0) + (a.current?.slow_km ?? 0) / 2))[0].dir;
  }
  renderDetail();
}

function verdict(c, ordered) {
  if (!c) return '';
  let s;
  if (c.cong_km >= 1) s = `평균 <b>${fmt(c.avg_spd)}km/h</b>, 막히는 곳이 있어요. 정체 <b>${km(c.cong_km)}</b>, 지체 <b>${km(c.slow_km)}</b>예요.`;
  else if (c.slow_km >= 1) s = `평균 <b>${fmt(c.avg_spd)}km/h</b>로 대체로 원활해요. 속도가 준 곳은 <b>${km(c.slow_km)}</b>예요.`;
  else s = `평균 <b>${fmt(c.avg_spd)}km/h</b>로 원활해요.`;
  if (ordered && c.travel_min) s += ` 끝까지 <b>${fmt(c.travel_min)}분</b> 걸려요.`;
  if (c.usual_spd != null) {
    const dv = c.avg_spd - c.usual_spd;
    if (Math.abs(dv) >= 3) s += ` 평소 이 시간보다 ${fmt(Math.abs(dv))}km/h ${dv < 0 ? '느려요' : '빨라요'}.`;
    else s += ' 평소 이 시간과 비슷해요.';
  }
  return s;
}

function renderDetail() {
  const d = state.detail;
  const x = d.dirs.find((v) => v.dir === state.dir) || d.dirs[0];
  const c = x.current;
  const ordered = x.ordered;
  const sec = x.sections;
  const SHOW = 8;

  let figures = '';
  if (c && ordered) {
    const usualNow = x.usual.length ? nearest(x.usual, d.ts) : null;
    figures = `
      <div><dt>평균 속도</dt><dd>${fmt(c.avg_spd)}<small>km/h</small></dd></div>
      <div><dt>끝까지 걸리는 시간</dt><dd>${fmt(c.travel_min)}<small>분</small></dd><div class="note">원활하면 ${fmt(c.free_min)}분</div></div>
      <div><dt>평소 이 시간</dt><dd>${usualNow ? `${fmt(usualNow.travel_min)}<small>분</small>` : '–'}</dd>${usualNow ? '' : '<div class="note">자료 쌓는 중</div>'}</div>
      <div><dt>정체 / 지체</dt><dd>${fmt(c.cong_km, 1)}<small>/ ${fmt(c.slow_km, 1)}km</small></dd></div>`;
  } else if (c) {
    figures = `
      <div><dt>평균 속도</dt><dd>${fmt(c.avg_spd)}<small>km/h</small></dd><div class="note">원활 기준 ${d.rule.slow}km/h 이상</div></div>
      <div><dt>평소 이 시간</dt><dd>${c.usual_spd != null ? `${fmt(c.usual_spd)}<small>km/h</small>` : '–'}</dd>${c.usual_spd != null ? '' : '<div class="note">같은 요일 자료 쌓는 중</div>'}</div>
      <div><dt>정체</dt><dd>${fmt(c.cong_km, 1)}<small>km</small></dd></div>
      <div><dt>지체</dt><dd>${fmt(c.slow_km, 1)}<small>km</small></dd><div class="note">관측 ${fmt(c.total_km, 0)}km 중</div></div>`;
  }

  const secRow = (s) => `<tr>
    <td>${chip(s.grade)}</td>
    <td><span class="place">${esc(s.from)}</span><span class="arrow">→</span><span class="place">${esc(s.to)}</span></td>
    <td class="num">${km(s.km)}</td><td class="num">${fmt(s.avg_spd)}km/h</td></tr>`;
  const secTable = (rows) => `<div class="table-wrap"><table class="table"><thead><tr><th>상태</th><th>구간</th><th class="num">길이</th><th class="num">평균 속도</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  const legend = `<div class="legend">${[1, 2, 3, 0].map((g) => chip(g)).join('')}</div>`;

  $('#detail').innerHTML = `
    <div class="road-title">${mark(d.road_id, d.rank)}<h1>${esc(d.name)}</h1></div>
    <p class="collected">${esc(d.rank_label)}, ${d.ts ? `${fullTime(d.ts)} 수집` : ''}</p>
    <div id="focus"></div>
    ${d.dirs.length > 1 ? `<div class="tabs" role="tablist" aria-label="방향">
      ${d.dirs.map((v) => `<button type="button" role="tab" data-dir="${esc(v.dir)}" class="${v.dir === x.dir ? 'on' : ''}" aria-selected="${v.dir === x.dir}">${esc(v.label)}</button>`).join('')}
    </div>` : ''}
    <p class="verdict">${verdict(c, ordered)}</p>
    ${figures ? `<dl class="figures">${figures}</dl>` : ''}

    <div class="block">
      <div class="block-head"><h2>${ordered ? '구간별 상태' : '도로 상태'}</h2>${ordered ? legend : ''}</div>
      ${ordered ? '<div class="strip" id="strip"></div>' : `${bar(x.composition, 'big-bar')}
        <div class="comp-legend">${[['good', 1], ['slow', 2], ['jam', 3], ['none', 0]].filter(([k]) => x.composition[k] > 0)
          .map(([k, g]) => `<span>${chip(g)}<span class="km">${km(x.composition[k])}</span></span>`).join('')}</div>`}
    </div>

    <div class="block">
      <h2>막히는 구간${sec.length ? ` <span class="muted" style="font-weight:500;font-size:14px">${sec.length}곳</span>` : ''}</h2>
      ${sec.length ? secTable(sec.slice(0, SHOW).map(secRow).join('')) : '<p class="muted">지금 막히는 구간이 없어요.</p>'}
      ${sec.length > SHOW ? `<details class="more"><summary>나머지 ${sec.length - SHOW}곳 보기</summary>${secTable(sec.slice(SHOW).map(secRow).join(''))}</details>` : ''}
      ${!ordered ? '<p class="source-note">경기도 자료에는 방향과 순서가 없어서, 앞 구간이 끝나는 지점에서 다음 구간이 시작하면 하나로 이어 붙였어요. IC 주변 일반도로가 일부 섞일 수 있어요.</p>' : ''}
    </div>

    <div class="block">
      <div class="block-head"><h2>평균 속도 추이</h2>
        <div class="legend"><span><i class="ln"></i>오늘</span><span><i class="ln usual"></i>평소</span><span><i class="ln fc"></i>예측</span></div>
      </div>
      <div class="chart" id="chart"></div>
      ${x.forecast ? `<p class="chart-note">${esc(x.forecast.label)}</p>` : ''}
    </div>

    ${x.advice ? `<div class="block">
      <h2>언제 출발할까</h2>
      <p class="muted" style="margin:4px 0 12px;font-size:14px">${esc(x.advice.basis)} 예상 시간</p>
      <p class="advice-msg">${esc(x.advice.message)}</p>
      <div class="advice" id="advice"></div>
    </div>` : ''}

    <div class="block">
      <details><summary>링크 ${x.links.length}개 전체 보기</summary>
        <div class="table-wrap"><table class="table"><thead><tr><th>상태</th><th>구간</th><th class="num">길이</th><th class="num">속도</th></tr></thead><tbody>
        ${x.links.map((l) => `<tr><td>${chip(l.grade)}</td><td>${esc(l.from)}<span class="arrow">→</span>${esc(l.to)}</td><td class="num">${km(l.km)}</td><td class="num">${l.spd == null ? '–' : `${fmt(l.spd)}km/h`}</td></tr>`).join('')}
        </tbody></table></div></details>
    </div>`;

  $('#detail .tabs')?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-dir]');
    if (b) { state.dir = b.dataset.dir; renderDetail(); }
  });
  if (ordered) drawStrip(x);
  drawChart(x, d.ts, d.rule);
  if (x.advice) drawAdvice(x.advice);
  renderFocus();
}

// 검색한 지점: 그 지점에서 나가고 들어오는 구간의 지금 상태
async function renderFocus() {
  const el = $('#focus');
  if (!el || !state.mark) { if (el) el.innerHTML = ''; return; }
  const name = state.mark, road = state.roadId;
  let p;
  try { p = await getJSON(`/api/place?road=${encodeURIComponent(road)}&node=${encodeURIComponent(name)}`); } catch { p = null; }
  if (state.mark !== name || state.roadId !== road) return;
  const rows = p?.links ?? [];
  el.innerHTML = `<div class="focus" role="status">
    <div class="focus-head"><p>검색한 지점 <b>${esc(name)}</b></p><button type="button" class="linkbtn" id="focusClear">닫기</button></div>
    ${rows.length ? `<table class="table"><tbody>${rows.map((l) => `<tr>
      <td>${chip(l.grade)}</td>
      <td><span class="place">${esc(l.from)}</span><span class="arrow">→</span><span class="place">${esc(l.to)}</span></td>
      <td class="dirtag">${l.outgoing ? '나가는 쪽' : '들어오는 쪽'}</td>
      <td class="num">${l.spd == null ? '–' : `${fmt(l.spd)}km/h`}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted" style="margin:6px 0 0;font-size:14px">이 지점을 지나는 구간의 최근 자료가 없어요.</p>'}
  </div>`;
  $('#focusClear').onclick = () => { state.mark = null; renderFocus(); };
}

const nearest = (arr, ts) => arr.reduce((a, b) => (Math.abs(b.ts - ts) < Math.abs(a.ts - ts) ? b : a));

// 구간 띠 (방향·순서가 있는 자료): 링크 길이에 비례한 막대를 이어 붙임
function drawStrip(x) {
  const el = $('#strip');
  const W = Math.max(320, el.clientWidth || 760), H = 70, padX = 2, barY = 20, barH = 18, gap = 2;
  const total = x.links.reduce((a, l) => a + (l.km || 0), 0) || 1;
  const usable = W - padX * 2 - gap * (x.links.length - 1);
  let cx = padX;
  const rects = x.links.map((l, i) => {
    const w = Math.max(2, (l.km / total) * usable);
    const r = { x: cx, w, l, i };
    cx += w + gap;
    return r;
  });
  const first = x.links[0], last = x.links[x.links.length - 1];
  let markX = null;
  if (state.mark) {
    const a = rects.find((r) => r.l.from === state.mark), b = rects.find((r) => r.l.to === state.mark);
    markX = a ? a.x : b ? b.x + b.w : null;
  }
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(x.label)} 구간별 상태">
    ${markX != null ? `<line class="marker" x1="${markX}" x2="${markX}" y1="${barY - 5}" y2="${barY + barH + 3}"/>
      <text class="marker-label" x="${Math.min(Math.max(markX, 40), W - 40)}" y="${barY - 9}" text-anchor="middle">${esc(state.mark)}</text>` : ''}
    ${rects.map((r) => `<rect class="seg-rect" data-i="${r.i}" x="${r.x.toFixed(1)}" y="${barY}" width="${r.w.toFixed(1)}" height="${barH}" rx="3" fill="${gradeColor(r.l.grade)}"/>`).join('')}
    <text x="${padX}" y="${barY + barH + 20}" font-size="13" fill="${css('--ink-2')}">${esc(first?.from ?? '')}</text>
    <text x="${W - padX}" y="${barY + barH + 20}" font-size="13" text-anchor="end" fill="${css('--ink-2')}">${esc(last?.to ?? '')}</text>
    <text x="${W / 2}" y="${barY + barH + 20}" font-size="12" text-anchor="middle" fill="${css('--ink-3')}">${km(total)}</text>
  </svg>`;
  el.querySelectorAll('.seg-rect').forEach((node) => {
    const l = x.links[Number(node.dataset.i)];
    const html = `<b>${esc(l.from)} → ${esc(l.to)}</b><div class="row"><span>${GRADE[l.grade]}</span><span>${l.spd == null ? '–' : `${fmt(l.spd)}km/h`}</span></div><div class="row"><span>길이</span><span>${km(l.km)}</span></div>`;
    node.addEventListener('mousemove', (e) => showTip(html, e.clientX, e.clientY));
    node.addEventListener('mouseleave', hideTip);
  });
}

// 평균 속도 차트: 오늘(실선) · 평소(회색 점선) · 예측(점선), y축 하나(km/h), 지체·정체 기준선
function drawChart(x, nowTs, rule) {
  const el = $('#chart');
  const W = Math.max(320, el.clientWidth || 760), H = W < 500 ? 220 : 250, m = { l: 56, r: 12, t: 14, b: 28 };
  const hist = x.history, usual = x.usual, fc = x.forecast?.steps ?? [];
  if (!hist.length) { el.innerHTML = '<p class="muted">아직 그래프를 그릴 만큼 자료가 없어요.</p>'; return; }
  const last = hist[hist.length - 1];
  const fcLine = fc.length ? [{ ts: last.ts, avg_spd: last.avg_spd }, ...fc] : [];
  const x0 = nowTs - 24 * 3600, x1 = nowTs + 3 * 3600;
  const all = [...hist, ...usual, ...fcLine].map((p) => p.avg_spd).filter((v) => v != null);
  const y1 = Math.ceil(Math.max(rule.slow * 1.15, ...all) * 1.08 / 10) * 10;
  const sx = (t) => m.l + ((t - x0) / (x1 - x0)) * (W - m.l - m.r);
  const sy = (v) => m.t + (1 - v / y1) * (H - m.t - m.b);
  // 수집이 30분 넘게 끊긴 곳은 선을 잇지 않음
  const path = (pts) => {
    let prev = null;
    return pts.filter((p) => p.ts >= x0 && p.ts <= x1 && p.avg_spd != null).map((p) => {
      const cmd = prev && p.ts - prev.ts <= 1800 ? 'L' : 'M';
      prev = p;
      return `${cmd}${sx(p.ts).toFixed(1)},${sy(p.avg_spd).toFixed(1)}`;
    }).join('');
  };
  const stepY = niceStep(y1 / 5);
  const yTicks = [];
  for (let v = 0; v <= y1; v += stepY) yTicks.push(v);
  const xTicks = [];
  const KST = 9 * 3600;
  const xs = W < 560 ? 21600 : 10800;
  for (let t = Math.ceil((x0 + KST) / xs) * xs - KST; t <= x1; t += xs) xTicks.push(t);
  const thr = [[rule.slow, `지체 ${rule.slow}`], [rule.jam, `정체 ${rule.jam}`]];
  const navy = css('--navy');

  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="평균 속도 추이와 3시간 예측">
    ${yTicks.map((v) => `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${sy(v)}" y2="${sy(v)}"/><text x="${m.l - 8}" y="${sy(v) + 4}" text-anchor="end">${v}km/h</text>`).join('')}
    <line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}"/>
    ${xTicks.map((t) => `<text x="${sx(t)}" y="${H - 8}" text-anchor="middle">${hhmm(t)}</text>`).join('')}
    ${thr.map(([v, label]) => `<line class="thr" x1="${m.l}" x2="${W - m.r}" y1="${sy(v)}" y2="${sy(v)}"/><text x="${W - m.r}" y="${sy(v) - 4}" text-anchor="end">${label}</text>`).join('')}
    <line class="now" x1="${sx(nowTs)}" x2="${sx(nowTs)}" y1="${m.t}" y2="${H - m.b}"/>
    <text x="${sx(nowTs) + 5}" y="${m.t + 4}">지금</text>
    <path class="usual" d="${path(usual)}"/>
    <path class="actual" d="${path(hist)}"/>
    <path class="fc" d="${path(fcLine)}"/>
    ${hist.length < 40 ? hist.filter((p) => p.ts >= x0).map((p) => `<circle cx="${sx(p.ts)}" cy="${sy(p.avg_spd)}" r="2.5" fill="${navy}"/>`).join('') : ''}
    <circle class="dot" cx="${sx(last.ts)}" cy="${sy(last.avg_spd)}" r="4.5" fill="${navy}"/>
    <g id="hover" style="display:none"><line class="cross" y1="${m.t}" y2="${H - m.b}"/><circle class="dot hv-a" r="4" fill="${navy}"/><circle class="dot hv-u" r="4" fill="${css('--usual')}"/></g>
    <rect id="hit" x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent"/>
  </svg>`;

  const svg = el.querySelector('svg'), hover = svg.querySelector('#hover');
  const series = [...hist.map((p) => ({ ...p, kind: 'a' })), ...fc.map((p) => ({ ...p, kind: 'f' }))];
  svg.querySelector('#hit').addEventListener('mousemove', (e) => {
    const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
    const loc = pt.matrixTransform(svg.getScreenCTM().inverse());
    const t = x0 + ((loc.x - m.l) / (W - m.l - m.r)) * (x1 - x0);
    const p = nearest(series, t);
    const u = usual.length ? nearest(usual, p.ts) : null;
    const uOk = u && Math.abs(u.ts - p.ts) <= 900;
    hover.style.display = '';
    hover.querySelector('line').setAttribute('x1', sx(p.ts)); hover.querySelector('line').setAttribute('x2', sx(p.ts));
    const a = hover.querySelector('.hv-a'); a.setAttribute('cx', sx(p.ts)); a.setAttribute('cy', sy(p.avg_spd));
    const hu = hover.querySelector('.hv-u');
    if (uOk) { hu.style.display = ''; hu.setAttribute('cx', sx(p.ts)); hu.setAttribute('cy', sy(u.avg_spd)); } else hu.style.display = 'none';
    showTip(`<b>${fullTime(p.ts)}</b>
      <div class="row"><span>${p.kind === 'a' ? '오늘' : '예측'}</span><span>${fmt(p.avg_spd)}km/h</span></div>
      ${uOk ? `<div class="row"><span>평소</span><span>${fmt(u.avg_spd)}km/h</span></div>` : ''}`, e.clientX, e.clientY);
  });
  svg.querySelector('#hit').addEventListener('mouseleave', () => { hover.style.display = 'none'; hideTip(); });
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

function drawAdvice(a) {
  const max = Math.max(...a.options.map((o) => o.travel_min));
  $('#advice').innerHTML = a.options.map((o) => `
    <div class="row ${o.best ? 'best' : ''}">
      <span class="when">${esc(o.label)}<small>${hhmm(o.ts)}</small></span>
      <div><div class="fill" style="width:${(o.travel_min / max) * 100}%"></div></div>
      <span class="num">${fmt(o.travel_min)}분</span>
    </div>`).join('');
}

// ── 목록·표 이벤트 ─────────────────────────────────
$('#roadList').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-id]');
  if (b) selectRoad(b.dataset.id);
});
$('#hotspots').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (tr) { selectRoad(tr.dataset.id, tr.dataset.dir || null); $('#detail').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
});
document.querySelector('.seg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-rank]');
  if (!b) return;
  state.rank = b.dataset.rank;
  document.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b));
  renderRoadList();
});
$('#refresh').addEventListener('click', loadOverview);

// ── 검색 ──────────────────────────────────────────
const hl = (text, q) => {
  const t = String(text ?? ''), nq = normQ(q);
  if (!nq) return esc(t);
  // 공백을 무시하고 일치하는 부분을 찾아 강조
  const chars = [...t]; const idx = [];
  chars.forEach((c, i) => { if (!/\s/.test(c)) idx.push(i); });
  const flat = idx.map((i) => chars[i]).join('').toLowerCase();
  const at = flat.indexOf(nq);
  if (at < 0) return esc(t);
  const s0 = idx[at], s1 = idx[at + nq.length - 1] + 1;
  return esc(chars.slice(0, s0).join('')) + '<mark>' + esc(chars.slice(s0, s1).join('')) + '</mark>' + esc(chars.slice(s1).join(''));
};
let searchTimer, searchSeq = 0;
const box = $('#searchResults');
$('#roadQ').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 200);
});
$('#roadQ').addEventListener('focus', () => { if (box.innerHTML && $('#roadQ').value.trim()) box.hidden = false; });
$('#roadQ').addEventListener('keydown', (e) => {
  const items = [...box.querySelectorAll('button[data-id]')];
  const cur = items.findIndex((x) => x.classList.contains('active'));
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!items.length) return;
    const next = e.key === 'ArrowDown' ? Math.min(items.length - 1, cur + 1) : Math.max(0, cur - 1);
    items.forEach((x, i) => x.classList.toggle('active', i === next));
    items[next].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    e.preventDefault();
    clearTimeout(searchTimer);
    if (box.hidden || !items.length) runSearch().then(() => box.querySelector('button[data-id]')?.click());
    else (items[cur] || items[0]).click();
  } else if (e.key === 'Escape') {
    clearSearch();
  }
});
document.addEventListener('click', (e) => { if (!e.target.closest('.search')) box.hidden = true; });

function clearSearch() {
  $('#roadQ').value = '';
  state.q = ''; state.qPlaceRoads = null;
  box.hidden = true; box.innerHTML = '';
  renderRoadList(); renderFilterNote();
}
function renderFilterNote() {
  const el = $('#filterNote');
  if (!state.q) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `<span>"${esc(state.q)}" 검색 결과</span><button type="button" class="linkbtn">모두 보기</button>`;
  el.querySelector('button').onclick = clearSearch;
}

async function runSearch() {
  const q = $('#roadQ').value.trim();
  const seq = ++searchSeq;
  state.q = q;
  if (!q) { clearSearch(); return; }
  let d;
  try {
    d = await getJSON(`/api/search?q=${encodeURIComponent(q)}`);
  } catch (e) {
    if (seq !== searchSeq) return;
    box.innerHTML = `<div class="msg">검색하지 못했어요 (${esc(e.message)}). 서버를 다시 켠 뒤 새로고침해 보세요.</div>`;
    box.hidden = false;
    return;
  }
  if (seq !== searchSeq) return; // 더 최근 입력이 있으면 무시
  state.qPlaceRoads = new Set(d.places.map((p) => p.road_id));
  renderRoadList(); renderFilterNote();
  if (!d.roads.length && !d.places.length) {
    box.innerHTML = `<div class="msg">"${esc(q)}"와 맞는 도로나 IC·JC가 없어요. 이름 일부만 넣어 보세요 (예: 판교, 경부).</div>`;
    box.hidden = false;
    return;
  }
  const rank = new Map((state.overview?.roads ?? []).map((r) => [r.road_id, r.rank]));
  box.innerHTML = (d.roads.length ? `<div class="grp">도로</div>` + d.roads.map((r) => `
      <button type="button" data-id="${esc(r.road_id)}">
        ${mark(r.road_id, rank.get(r.road_id))}<span class="t">${hl(r.name, q)}</span><span></span>
        <span class="d">${r.avg_spd != null ? `평균 ${fmt(r.avg_spd)}km/h, ` : ''}정체 ${km(r.cong_km)}</span>
      </button>`).join('') : '')
    + (d.places.length ? `<div class="grp">IC·JC·지점</div>` + d.places.map((p) => `
      <button type="button" data-id="${esc(p.road_id)}" data-dir="${esc(p.dir ?? '')}" data-mark="${esc(p.node)}">
        ${mark(p.road_id, rank.get(p.road_id))}<span class="t">${hl(p.node, q)}</span>${chip(p.grade)}
        <span class="d">${esc(p.road)}${p.dir_label ? ` ${esc(p.dir_label)}` : ''}, 지나는 구간 ${p.links}개${p.min_spd != null ? `, ${p.min_spd === p.max_spd ? fmt(p.min_spd) : `${fmt(p.min_spd)}~${fmt(p.max_spd)}`}km/h` : ''}</span>
      </button>`).join('') : '');
  box.hidden = false;
}
$('#searchResults').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-id]');
  if (!b) return;
  box.hidden = true;
  selectRoad(b.dataset.id, b.dataset.dir || null, b.dataset.mark || null);
  $('#detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

let rz, lastW = innerWidth;
addEventListener('resize', () => {
  if (innerWidth === lastW) return; // 모바일 주소창 높이 변화는 무시
  lastW = innerWidth; clearTimeout(rz);
  rz = setTimeout(() => { if (state.detail) renderDetail(); }, 200);
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { renderRoadList(); if (state.detail) renderDetail(); });

loadOverview();
setInterval(loadOverview, 60000);
