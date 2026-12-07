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
  const its = String(roadId).match(/^its:(\d{1,3})$/); // ITS 는 노선번호를 그대로 id 로 씀
  if (its) return Number(its[1]) || null;
  const ex = String(roadId).match(/^ex:(\d{3,4})$/); // 도로공사 노선코드 = 번호 × 10 (0010 → 1, 0500 → 50)
  if (ex) { const n = parseInt(ex[1], 10); return n % 10 === 0 ? n / 10 : n; }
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
    $('#updated').textContent = '서버 연결 실패';
    return;
  }
  const o = state.overview;
  $('#modeBadge').hidden = o.mode !== 'demo';
  $('#updated').textContent = o.updated_ts ? `${innerWidth < 560 ? hhmm(o.updated_ts) : fullTime(o.updated_ts)} 갱신` : '수집 전';
  renderHeadline(o);
  renderRoadList();
  renderHotspots(o);
  applyScope(o);
  loadEvents();
  if (!state.roadId && o.roads[0]) selectRoad(o.roads[0].road_id);
  else if (state.roadId) loadDetail();
}

function renderHeadline(o) {
  const k = o.kpi;
  if (!o.roads.length) {
    $('#headline').innerHTML = '<p class="muted">수집된 자료 없음. 서버 실행 후 5분 안에 첫 자료가 들어옵니다.</p>';
    return;
  }
  const diff = k.usual_cong_km != null ? k.cong_km - k.usual_cong_km : null;
  const cells = [
    ['정체', km(k.cong_km), diff != null && Math.abs(diff) >= 0.5 ? `평소 대비 <span class="${diff > 0 ? 'delta-up' : 'delta-down'}">${diff > 0 ? '+' : '−'}${km(Math.abs(diff))}</span>` : ''],
    ['지체', km(k.slow_km), `관측 ${fmt(k.total_km, 0)}km`],
    ['평균 속도', `${fmt(k.avg_spd)}km/h`, '거리 가중 평균'],
    ['정체 최다 도로', esc(k.worst?.name ?? '–'), `${o.roads.length}개 도로 중`],
  ];
  $('#headline').innerHTML = `<table class="summary"><caption>${o.roads.some((r) => r.source === 'its' || r.source === 'ex') ? (o.roads.some((r) => r.source === 'gg') ? '전국 고속도로·수도권 도시고속도로 현황' : '전국 고속도로 현황') : '수도권 고속도로 현황'}</caption><tbody><tr>
    ${cells.map(([l, v, n]) => `<td><span class="lbl">${l}</span><span class="val">${v}</span>${n ? `<span class="note">${n}</span>` : ''}</td>`).join('')}
  </tr></tbody></table>`;
}

function renderRoadList() {
  if (!state.overview) return;
  const roads = state.overview.roads.filter((r) => (state.rank === 'all' || r.rank === state.rank)
    && (!state.q || normQ(r.name).includes(normQ(state.q)) || state.qRoads?.has(r.road_id) || state.qPlaceRoads?.has(r.road_id)));
  $('#roadList').innerHTML = roads.map((r) => {
    const spd = r.avg_spd ?? (r.dirs.length ? Math.round(r.dirs.reduce((a, d) => a + d.avg_spd, 0) / r.dirs.length) : null);
    const sub = r.cong_km >= 0.1 || r.slow_km >= 0.1 ? `정체 ${km(r.cong_km)} / 지체 ${km(r.slow_km)}` : '정체 없음';
    return `<li><button type="button" data-id="${esc(r.road_id)}" ${r.road_id === state.roadId ? 'aria-current="true"' : ''}>
      ${mark(r.road_id, r.rank)}
      <span class="nm">${esc(r.name)}</span>
      <span class="spd">${fmt(spd)}<small>km/h</small></span>
      <span class="mini">${bar(compOf(r), 'mini-bar')}</span>
      <span class="sub">${sub}</span>
    </button></li>`;
  }).join('') || '<li class="muted" style="padding:10px 8px">해당 도로 없음</li>';
}

function renderHotspots(o) {
  const body = $('#hotspots tbody');
  if (!o.hotspots.length) {
    body.innerHTML = '<tr><td colspan="5" class="muted">지체·정체 구간 없음</td></tr>';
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

// 전국(ITS) 자료가 들어오면 제목·필터 이름을 바꾼다
function applyScope(o) {
  const national = o.roads.some((r) => r.source === 'its' || r.source === 'ex');
  const title = national ? '고속도로 정체 분석' : '수도권 고속도로 정체 분석';
  $('.brand').textContent = title;
  document.title = title;
  $('#sources').textContent = national
    ? (o.roads.some((r) => r.source === 'ex')
      ? '경기도교통정보센터(수도권 도시고속도로, 5분 간격), 한국도로공사 고속도로 공공데이터(전국 고속도로·돌발상황, 10분 간격)'
      : '경기도교통정보센터(수도권 도시고속도로, 5분 간격), ITS 국가교통정보센터(전국 고속도로·돌발상황, 30분 이상 간격)')
    : '경기도교통정보센터 오픈 API (5분 간격 수집)';
}

// ── 돌발상황 (ITS) ────────────────────────────────
const evTime = (s) => {
  const m = String(s || '').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/) || String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  return m ? `${Number(m[2])}/${Number(m[3])} ${m[4]}:${m[5]}` : '';
};
const evRow = (e, withRoad) => `<tr${e.road_id ? ` class="clickable" data-id="${esc(e.road_id)}"` : ''}>
  <td><span class="ev ev-${e.kind === '사고' ? 'acc' : e.kind === '공사' ? 'cor' : 'etc'}">${esc(e.kind)}</span></td>
  ${withRoad ? `<td>${esc(e.road_name || '–')}</td>` : ''}
  <td>${esc(e.message || e.detail || '')}${e.lanes ? ` <span class="muted">(${esc(e.lanes)})</span>` : ''}</td>
  <td class="num">${evTime(e.start_at)}</td></tr>`;

async function loadEvents() {
  const sec = $('#events');
  let r;
  try { r = await getJSON('/api/events'); } catch { return; }
  if (!r.ts) { sec.hidden = true; return; }
  sec.hidden = false;
  const items = [...r.items].sort((a, b) => (a.kind === '사고' ? 0 : 1) - (b.kind === '사고' ? 0 : 1));
  $('#eventsNote').textContent = `${hhmm(r.ts)} 기준, 사고 ${items.filter((e) => e.kind === '사고').length}건 · 공사 ${items.filter((e) => e.kind === '공사').length}건 · 전체 ${items.length}건`;
  $('#eventTable tbody').innerHTML = items.slice(0, 30).map((e) => evRow(e, true)).join('')
    || '<tr><td colspan="4" class="muted">진행 중인 사고·공사 없음</td></tr>';
}

async function loadRoadEvents(roadId) {
  let r;
  try { r = await getJSON(`/api/events?road=${encodeURIComponent(roadId)}`); } catch { return; }
  const el = $('#roadEvents');
  if (!el || state.roadId !== roadId || !r.ts) return;
  el.hidden = false;
  el.innerHTML = `<h2>사고·공사 <span class="muted" style="font-weight:400;font-size:14px">${r.items.length}건</span></h2>`
    + (r.items.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>종류</th><th>내용</th><th class="num">시작</th></tr></thead><tbody>${r.items.map((e) => evRow(e, false)).join('')}</tbody></table></div>`
      : '<p class="muted">진행 중인 사고·공사 없음</p>');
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
  } catch { $('#detail').innerHTML = '<p class="empty">도로 정보를 불러오지 못했습니다. 새로고침 후 다시 시도하세요.</p>'; return; }
  const d = state.detail;
  if (!d.dirs.length) { $('#detail').innerHTML = '<p class="empty">수집된 자료 없음</p>'; return; }
  if (!d.dirs.some((x) => x.dir === state.dir)) {
    state.dir = [...d.dirs].sort((a, b) => (b.current?.cong_km ?? 0) + (b.current?.slow_km ?? 0) / 2 - ((a.current?.cong_km ?? 0) + (a.current?.slow_km ?? 0) / 2))[0].dir;
  }
  renderDetail();
}

// 도로 상태 한 단어 (정체 지수 기준)
function overall(c) {
  if (!c || !c.total_km) return 0;
  const ix = (c.cong_km + 0.5 * c.slow_km) / c.total_km * 100;
  return ix >= 40 ? 3 : ix >= 15 ? 2 : 1;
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
      <div><dt>전 구간 소요시간</dt><dd>${fmt(c.travel_min)}<small>분</small></dd><div class="note">원활 시 ${fmt(c.free_min)}분</div></div>
      <div><dt>평소 이 시간</dt><dd>${usualNow ? `${fmt(usualNow.travel_min)}<small>분</small>` : '–'}</dd>${usualNow ? '' : '<div class="note">수집 중</div>'}</div>
      <div><dt>정체 / 지체</dt><dd>${fmt(c.cong_km, 1)}<small>/ ${fmt(c.slow_km, 1)}km</small></dd></div>`;
  } else if (c) {
    figures = `
      <div><dt>평균 속도</dt><dd>${fmt(c.avg_spd)}<small>km/h</small></dd><div class="note">원활 기준 ${d.rule.slow}km/h 이상</div></div>
      <div><dt>평소 이 시간</dt><dd>${c.usual_spd != null ? `${fmt(c.usual_spd)}<small>km/h</small>` : '–'}</dd>${c.usual_spd != null ? '' : '<div class="note">평소 패턴 수집 중</div>'}</div>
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
    <p class="collected">${esc(d.rank_label)}${d.ts ? ` | ${fullTime(d.ts)} 기준` : ''}</p>
    <div id="focus"></div>
    ${d.dirs.length > 1 ? `<div class="tabs" role="tablist" aria-label="방향">
      ${d.dirs.map((v) => `<button type="button" role="tab" data-dir="${esc(v.dir)}" class="${v.dir === x.dir ? 'on' : ''}" aria-selected="${v.dir === x.dir}">${esc(v.label)}</button>`).join('')}
    </div>` : ''}
    ${c ? `<p class="verdict">현재 ${chip(overall(c))}${c.usual_spd != null ? `<span class="muted">평소 이 시간 ${fmt(c.usual_spd)}km/h</span>` : ''}</p>` : ''}
    ${figures ? `<dl class="figures">${figures}</dl>` : ''}

    <div class="block">
      <div class="block-head"><h2>${ordered ? '구간별 상태' : '도로 상태'}</h2>${ordered ? legend : ''}</div>
      ${ordered ? '<div class="strip" id="strip"></div>' : `${bar(x.composition, 'big-bar')}
        <div class="comp-legend">${[['good', 1], ['slow', 2], ['jam', 3], ['none', 0]].filter(([k]) => x.composition[k] > 0)
          .map(([k, g]) => `<span>${chip(g)}<span class="km">${km(x.composition[k])}</span></span>`).join('')}</div>`}
    </div>

    <div class="block">
      <h2>정체·지체 구간${sec.length ? ` <span class="muted" style="font-weight:400;font-size:14px">${sec.length}곳</span>` : ''}</h2>
      ${sec.length ? secTable(sec.slice(0, SHOW).map(secRow).join('')) : '<p class="muted">정체 구간 없음</p>'}
      ${sec.length > SHOW ? `<details class="more"><summary>나머지 ${sec.length - SHOW}곳</summary>${secTable(sec.slice(SHOW).map(secRow).join(''))}</details>` : ''}
      ${!ordered ? `<p class="source-note">${d.source === 'its'
        ? 'ITS 자료는 방향·순서 정보가 없어, 한 구간의 끝 지점이 다음 구간의 시작 지점과 같으면 이어서 하나의 정체 구간으로 묶음. 30분 이상 간격으로 수집.'
        : '경기도 자료에는 방향·순서 정보가 없어, 한 구간의 끝 지점이 다음 구간의 시작 지점과 같으면 이어서 하나의 정체 구간으로 묶음. IC 주변 일반도로가 일부 포함될 수 있음.'}</p>` : ''}
    </div>

    <div class="block" id="roadEvents" hidden>
    </div>

    <div class="block">
      <div class="block-head"><h2>평균 속도 추이 (24시간 + 3시간 예측)</h2>
        <div class="legend"><span><i class="ln"></i>실측</span><span><i class="ln usual"></i>평소</span><span><i class="ln fc"></i>예측</span></div>
      </div>
      <div class="chart" id="chart"></div>
      ${x.forecast ? `<p class="chart-note">예측 방법: ${esc(x.forecast.label)}</p>` : ''}
    </div>

    ${x.advice ? `<div class="block">
      <h2>출발 시각별 예상 소요시간</h2>
      <p class="muted" style="margin:4px 0 12px;font-size:14px">기준: ${esc(x.advice.basis)}</p>
      <p class="advice-msg">${esc(x.advice.message)}</p>
      <div class="advice" id="advice"></div>
    </div>` : ''}

    <div class="block">
      <details><summary>세부 구간 ${x.links.length}개</summary>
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
  loadRoadEvents(d.road_id);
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
    <div class="focus-head"><p>검색 지점: <b>${esc(name)}</b> <span class="muted">(${esc(state.detail?.name ?? '')})</span></p><button type="button" class="linkbtn" id="focusClear">닫기</button></div>
    ${rows.length ? `<table class="table"><tbody>${rows.map((l) => `<tr>
      <td>${chip(l.grade)}</td>
      <td><span class="place">${esc(l.from)}</span><span class="arrow">→</span><span class="place">${esc(l.to)}</span></td>
      <td class="dirtag">${l.outgoing ? '출발' : '도착'}</td>
      <td class="num">${l.spd == null ? '–' : `${fmt(l.spd)}km/h`}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted" style="margin:6px 0 0;font-size:14px">최근 자료 없음</p>'}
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
  if (!hist.length) { el.innerHTML = '<p class="muted">자료 부족 (수집 중)</p>'; return; }
  const last = hist[hist.length - 1];
  const fcLine = fc.length ? [{ ts: last.ts, avg_spd: last.avg_spd }, ...fc] : [];
  const x0 = nowTs - 24 * 3600, x1 = nowTs + 3 * 3600;
  const all = [...hist, ...usual, ...fcLine].map((p) => p.avg_spd).filter((v) => v != null);
  const y1 = Math.ceil(Math.max(rule.slow * 1.15, ...all) * 1.08 / 10) * 10;
  const sx = (t) => m.l + ((t - x0) / (x1 - x0)) * (W - m.l - m.r);
  const sy = (v) => m.t + (1 - v / y1) * (H - m.t - m.b);
  // 수집이 끊긴 곳은 선을 잇지 않음 (수도권 5분 수집은 30분, 전국 ITS 는 30~60분 수집이라 2시간 기준)
  const gapMax = state.detail?.source === 'its' ? 7200 : 1800;
  const path = (pts) => {
    let prev = null;
    return pts.filter((p) => p.ts >= x0 && p.ts <= x1 && p.avg_spd != null).map((p) => {
      const cmd = prev && p.ts - prev.ts <= gapMax ? 'L' : 'M';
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
  const thr = [[rule.slow, `원활 기준 ${rule.slow}km/h`], [rule.jam, `정체 기준 ${rule.jam}km/h`]];
  const navy = css('--navy');

  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="평균 속도 추이와 3시간 예측">
    ${yTicks.map((v) => `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${sy(v)}" y2="${sy(v)}"/><text x="${m.l - 8}" y="${sy(v) + 4}" text-anchor="end">${v}km/h</text>`).join('')}
    <line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}"/>
    ${xTicks.map((t) => `<text x="${sx(t)}" y="${H - 8}" text-anchor="middle">${hhmm(t)}</text>`).join('')}
    ${thr.map(([v, label]) => `<line class="thr" x1="${m.l}" x2="${W - m.r}" y1="${sy(v)}" y2="${sy(v)}"/><text x="${m.l + 6}" y="${sy(v) - 4}">${label}</text>`).join('')}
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
$('#eventTable').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (tr) { selectRoad(tr.dataset.id); $('#detail').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
});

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
  el.innerHTML = `<span>"${esc(state.q)}" 검색 결과</span><button type="button" class="linkbtn">전체 보기</button>`;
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
    box.innerHTML = `<div class="msg">검색 실패 (${esc(e.message)}). 서버 재시작 후 새로고침하세요.</div>`;
    box.hidden = false;
    return;
  }
  if (seq !== searchSeq) return; // 더 최근 입력이 있으면 무시
  state.qPlaceRoads = new Set(d.places.map((p) => p.road_id));
  state.qRoads = new Set(d.roads.map((r) => r.road_id));
  renderRoadList(); renderFilterNote();
  if (!d.roads.length && !d.places.length) {
    box.innerHTML = `<div class="msg">"${esc(q)}"와 비슷한 도로·지점 없음. 이름 일부나 초성으로 검색해 보세요 (예: 판교, ㄱㅂ).</div>`;
    box.hidden = false;
    return;
  }
  const rank = new Map((state.overview?.roads ?? []).map((r) => [r.road_id, r.rank]));
  box.innerHTML = (d.roads.length ? `<div class="grp">도로</div>` + d.roads.map((r) => `
      <button type="button" data-id="${esc(r.road_id)}">
        ${mark(r.road_id, rank.get(r.road_id))}<span class="t">${hl(r.name, q)}</span><span></span>
        <span class="d">${r.avg_spd != null ? `평균 ${fmt(r.avg_spd)}km/h | ` : ''}정체 ${km(r.cong_km)}</span>
      </button>`).join('') : '')
    + (d.places.length ? `<div class="grp">IC·JC·지점</div>` + d.places.map((p) => `
      <button type="button" data-id="${esc(p.road_id)}" data-dir="${esc(p.dir ?? '')}" data-mark="${esc(p.node)}">
        ${mark(p.road_id, rank.get(p.road_id))}<span class="t">${hl(p.node, q)}</span>${chip(p.grade)}
        <span class="d">${esc(p.road)}${p.dir_label ? ` ${esc(p.dir_label)}` : ''} | 이 지점을 지나는 구간 ${p.links}개${p.min_spd != null ? `, ${p.min_spd === p.max_spd ? fmt(p.min_spd) : `${fmt(p.min_spd)}~${fmt(p.max_spd)}`}km/h` : ''}</span>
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

// ── 경로 비교 ─────────────────────────────────────
// 지점 자동완성: 입력할 때마다 /api/places (띄어쓰기·초성·오타 허용)
function autocomplete(input, list) {
  let seq = 0, t, items = [], active = -1;
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; };
  const paint = () => {
    list.innerHTML = items.map((p, i) => `<button type="button" role="option" data-i="${i}" class="${i === active ? 'active' : ''}">
      <span class="t">${esc(p.name)}</span><span class="d">${esc(p.roads.slice(0, 3).join(', '))}${p.roads.length > 3 ? ` 외 ${p.roads.length - 3}` : ''}</span></button>`).join('')
      || '<div class="msg">비슷한 지점 없음</div>';
    list.hidden = false; input.setAttribute('aria-expanded', 'true');
  };
  const pick = (i) => { if (items[i]) input.value = items[i].name; close(); };
  input.acClose = () => { clearTimeout(t); seq++; close(); };
  input.addEventListener('input', () => {
    clearTimeout(t);
    const q = input.value.trim();
    if (!q) { close(); return; }
    t = setTimeout(async () => {
      const my = ++seq;
      try { items = await getJSON(`/api/places?q=${encodeURIComponent(q)}`); } catch { return; }
      if (my !== seq) return;
      active = -1; paint();
    }, 160);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { active = (active + 1) % items.length; paint(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = (active - 1 + items.length) % items.length; paint(); e.preventDefault(); }
    else if (e.key === 'Enter' && active >= 0) { pick(active); e.preventDefault(); }
    else if (e.key === 'Escape') close();
  });
  list.addEventListener('mousedown', (e) => { const b = e.target.closest('button[data-i]'); if (b) { e.preventDefault(); pick(Number(b.dataset.i)); } });
  input.addEventListener('blur', () => setTimeout(close, 120));
}
autocomplete($('#rFrom'), $('#rFromList'));
autocomplete($('#rTo'), $('#rToList'));
$('#rSwap').addEventListener('click', () => { const a = $('#rFrom').value; $('#rFrom').value = $('#rTo').value; $('#rTo').value = a; });

const routeState = { data: null, i: 0 };
$('#routeForm').addEventListener('submit', (e) => { e.preventDefault(); findRoute(); });

async function findRoute() {
  const from = $('#rFrom').value.trim(), to = $('#rTo').value.trim();
  const out = $('#routeResult');
  $('#rFrom').acClose(); $('#rTo').acClose();
  out.hidden = false;
  if (!from || !to) { out.innerHTML = '<p class="muted">출발과 도착 지점을 모두 입력하세요.</p>'; return; }
  out.innerHTML = '<p class="muted">경로 찾는 중…</p>';
  let d;
  try { d = await getJSON(`/api/route?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`); }
  catch (err) { out.innerHTML = `<p class="muted">경로를 불러오지 못했습니다 (${esc(err.message)}).</p>`; return; }
  routeState.data = d; routeState.i = 0;
  if (d.from) $('#rFrom').value = d.from.name;
  if (d.to) $('#rTo').value = d.to.name;
  renderRoute();
}

// 입력을 다른 지점으로 해석했을 수 있으니 다른 후보도 고를 수 있게
function candidateLine(label, cands, which) {
  const others = (cands || []).slice(1, 5);
  if (!others.length) return '';
  return `<p class="cands">${label} 다른 후보: ${others.map((c) => `<button type="button" class="linkbtn" data-which="${which}" data-name="${esc(c.name)}">${esc(c.name)}</button>`).join(' ')}</p>`;
}

function renderRoute() {
  const d = routeState.data, out = $('#routeResult');
  if (d.error || !d.options.length) {
    out.innerHTML = `<p class="route-error">${esc(d.error || '경로 없음')}</p>${candidateLine('출발', d.from_candidates, 'from')}${candidateLine('도착', d.to_candidates, 'to')}`;
    return;
  }
  const o = d.options[routeState.i];
  const rank = new Map((state.overview?.roads ?? []).map((r) => [r.road_id, r.rank]));
  // 같은 도로를 두 번 지나도 사고는 한 번만 센다
  const seenRoad = new Set();
  const acc = o.legs.reduce((a, l) => (seenRoad.has(l.road_id) ? a : (seenRoad.add(l.road_id), a + l.events.accidents)), 0);
  const shownEv = new Set();
  const tabs = d.options.map((x, i) => `<button type="button" role="tab" aria-selected="${i === routeState.i}" data-i="${i}">
      <span class="ot">${i === 0 ? '가장 빠름' : `대안 ${i}`}</span>
      <span class="om">${fmt(x.minutes)}분</span>
      <span class="od">${fmt(x.km, 0)}km${x.cong_km >= 0.5 ? ` · 정체 ${km(x.cong_km)}` : ''}</span>
    </button>`).join('');
  let why = '';
  if (routeState.i > 0) {
    const c = o.compare;
    const parts = [`가장 빠른 경로보다 ${fmt(c.minutes)}분 더 걸림`];
    if (c.km < -0.5) parts.push(`${km(-c.km)} 짧음`); else if (c.km > 0.5) parts.push(`${km(c.km)} 김`);
    if (c.cong_km < -0.5) parts.push(`정체 ${km(-c.cong_km)} 적음`);
    why = `<p class="why">${parts.join(', ')}</p>`;
  } else if (d.options.length > 1) {
    why = `<p class="why">다음 대안보다 ${fmt(d.options[1].minutes - o.minutes)}분 빠름</p>`;
  }
  out.innerHTML = `
    <p class="route-head"><strong>${esc(d.from.name)}</strong><span class="arrow">→</span><strong>${esc(d.to.name)}</strong>
      <span class="muted">${hhmm(d.ts)} 기준 현재 속도로 계산</span></p>
    ${candidateLine('출발', d.from_candidates, 'from')}${candidateLine('도착', d.to_candidates, 'to')}
    <div class="otabs" role="tablist" aria-label="경로 선택">${tabs}</div>
    <div class="route-body">
      <dl class="figures">
        <div><dt>예상 소요</dt><dd>${fmt(o.minutes)}<small>분</small></dd><div class="note">원활 시 ${fmt(o.free_minutes)}분${o.delay_minutes >= 1 ? `, 정체로 +${fmt(o.delay_minutes)}분` : ''}</div></div>
        <div><dt>거리</dt><dd>${fmt(o.km, 0)}<small>km</small></dd><div class="note">도로 ${o.legs.length}개</div></div>
        <div><dt>정체 / 지체</dt><dd>${fmt(o.cong_km, 1)}<small> / ${fmt(o.slow_km, 1)}km</small></dd></div>
        <div><dt>사고</dt><dd>${acc}<small>건</small></dd><div class="note">지나는 도로 기준</div></div>
      </dl>
      ${why}
      <ol class="chain">${o.legs.map((l) => `<li>${mark(l.road_id, rank.get(l.road_id) ?? l.rank)}<span>${esc(l.road)}</span></li>`).join('')}</ol>
      <div class="table-wrap"><table class="table legs">
        <thead><tr><th>도로</th><th>구간</th><th class="num">거리</th><th class="num">소요</th><th class="num">평균 속도</th><th>상태</th></tr></thead>
        <tbody>${o.legs.map((l) => `
          <tr class="clickable" data-id="${esc(l.road_id)}">
            <td><span class="road-cell">${mark(l.road_id, rank.get(l.road_id) ?? l.rank)}${esc(l.road)}</span></td>
            <td><span class="place">${esc(l.from)}</span><span class="arrow">→</span><span class="place">${esc(l.to)}</span></td>
            <td class="num">${km(l.km)}</td><td class="num">${fmt(l.minutes)}분</td><td class="num">${l.avg_spd != null ? `${fmt(l.avg_spd)}km/h` : '–'}</td>
            <td class="leg-state">${bar(l.composition, 'mini-bar')}</td>
          </tr>
          ${(() => { const ev = shownEv.has(l.road_id) ? [] : l.events.top; shownEv.add(l.road_id); l._ev = ev; return ''; })()}
          ${l.jams.length || l._ev.length ? `<tr class="leg-note"><td></td><td colspan="5">
            ${l.jams.map((j) => `<div>${chip(j.grade)} ${esc(j.from)} → ${esc(j.to)} <span class="muted">${km(j.km)}, ${fmt(j.avg_spd)}km/h</span></div>`).join('')}
            ${l._ev.map((e) => `<div><span class="ev ev-acc">사고</span> ${esc(e.message || '')}</div>`).join('')}
          </td></tr>` : ''}`).join('')}
        </tbody></table></div>
      <p class="source-note">각 구간의 지금 속도로 계산한 값이며, 다른 도로로 갈아탈 때마다 2분을 더함. 행을 누르면 해당 도로 상세로 이동.</p>
    </div>`;
}

$('#routeResult').addEventListener('click', (e) => {
  const tab = e.target.closest('.otabs button[data-i]');
  if (tab) { routeState.i = Number(tab.dataset.i); renderRoute(); return; }
  const cand = e.target.closest('button[data-which]');
  if (cand) { $(cand.dataset.which === 'from' ? '#rFrom' : '#rTo').value = cand.dataset.name; findRoute(); return; }
  const tr = e.target.closest('tr[data-id]');
  if (tr) { selectRoad(tr.dataset.id); $('#detail').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
});

loadOverview();
setInterval(loadOverview, 60000);
