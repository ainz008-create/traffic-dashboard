// 화면 스크립트 (차트는 SVG 직접 그림)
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

const state = { at: null, overview: null, rank: 'all', q: '', qPlaceRoads: null, roadId: null, dir: null, detail: null, mark: null };

// 모바일: 지도가 위, 패널이 아래로 쌓이는 화면
const isMobile = () => matchMedia('(max-width: 860px)').matches;
const scrollToMap = () => { if (isMobile()) window.scrollTo({ top: 0, behavior: 'smooth' }); };
const scrollToPanel = () => { if (isMobile()) document.querySelector('.ptabs').scrollIntoView({ behavior: 'smooth', block: 'start' }); };

// 지난 시간 다시 보기 중이면 모든 분석 요청에 기준 시각을 붙인다
const withAt = (u) => (state.at ? `${u}${u.includes('?') ? '&' : '?'}at=${state.at}` : u);

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// 노선 표지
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

// 툴팁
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

// 개요
async function loadOverview() {
  try {
    state.overview = await getJSON(withAt('/api/overview'));
  } catch {
    $('#updated').textContent = '서버 연결 실패';
    return;
  }
  const o = state.overview;
  $('#modeBadge').hidden = o.mode !== 'demo';
  $('#updated').textContent = state.at
    ? `다시 보기 · ${fullTime(o.updated_ts || state.at)}`
    : o.updated_ts ? `${innerWidth < 560 ? hhmm(o.updated_ts) : fullTime(o.updated_ts)} 갱신` : '수집 전';
  $('#updated').classList.toggle('replay-on', !!state.at);
  renderHeadline(o);
  renderRoadList();
  renderHotspots(o);
  loadTop();
  applyScope(o);
  loadEvents();
  if (state.roadId) loadDetail();
  await window.mapApi?.refresh();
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
  if (!state.overview || !$('#roadList')) return;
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
  if (!body) return;
  if (!o.hotspots.length) {
    body.innerHTML = '<tr><td colspan="3" class="muted">지체·정체 구간 없음</td></tr>';
    return;
  }
  const rank = new Map(o.roads.map((r) => [r.road_id, r.rank]));
  body.innerHTML = o.hotspots.slice(0, 30).map((h) => `
    <tr class="clickable" data-id="${esc(h.road_id)}" data-dir="${esc(h.dir ?? '')}" data-from="${esc(h.from)}">
      <td>${chip(h.grade)}</td>
      <td><span class="road-cell">${mark(h.road_id, rank.get(h.road_id))}${esc(h.road)}</span>
        <div class="hs-sec"><span class="place">${esc(h.from)}</span><span class="arrow">→</span><span class="place">${esc(h.to)}</span> <span class="muted">${fmt(h.avg_spd)}km/h</span></div></td>
      <td class="num">${km(h.km)}</td>
    </tr>`).join('');
}

// 전국(ITS) 자료가 들어오면 제목·필터 이름을 바꾼다
function applyScope(o) {
  const national = o.roads.some((r) => r.source === 'its' || r.source === 'ex');
  $('#sources').textContent = national
    ? (o.roads.some((r) => r.source === 'ex')
      ? '경기도교통정보센터(수도권 도시고속도로, 5분 간격), 한국도로공사 고속도로 공공데이터(전국 고속도로·돌발상황, 10분 간격)'
      : '경기도교통정보센터(수도권 도시고속도로, 5분 간격), ITS 국가교통정보센터(전국 고속도로·돌발상황, 30분 이상 간격)')
    : '경기도교통정보센터 오픈 API (5분 간격 수집)';
}

// 돌발상황 (ITS)
const evTime = (s) => {
  const m = String(s || '').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/) || String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  return m ? `${Number(m[2])}/${Number(m[3])} ${m[4]}:${m[5]}` : '';
};
const evRow = (e, withRoad) => `<tr${e.road_id ? ` class="clickable" data-id="${esc(e.road_id)}"` : ''}>
  <td><span class="ev ev-${e.kind === '사고' ? 'acc' : e.kind === '공사' ? 'cor' : 'etc'}">${esc(e.kind)}</span></td>
  <td>${withRoad ? `<strong>${esc(e.road_name || '–')}</strong>${e.detail ? ` <span class="muted">${esc(e.detail)}</span>` : ''}<br>` : ''}${esc(e.message || '')}${e.lanes ? ` <span class="muted">(${esc(e.lanes)})</span>` : ''}</td>
  <td class="num">${evTime(e.start_at)}</td></tr>`;

async function loadEvents() {
  const sec = $('#events');
  let r;
  try { r = await getJSON(withAt('/api/events')); } catch { return; }
  if (!r.ts) { $('#eventsNote').textContent = '사고·공사 자료 없음'; return; }
  const items = [...r.items].sort((a, b) => (a.kind === '사고' ? 0 : 1) - (b.kind === '사고' ? 0 : 1));
  const nAcc = items.filter((e) => e.kind === '사고').length;
  $('#evCount').textContent = nAcc ? `사고 ${nAcc}` : '';
  $('#eventsNote').textContent = `${hhmm(r.ts)} 기준, 사고 ${items.filter((e) => e.kind === '사고').length}건 · 공사 ${items.filter((e) => e.kind === '공사').length}건 · 전체 ${items.length}건`;
  $('#eventTable tbody').innerHTML = items.slice(0, 80).map((e) => evRow(e, true)).join('')
    || '<tr><td colspan="3" class="muted">진행 중인 사고·공사 없음</td></tr>';
}

async function loadRoadEvents(roadId) {
  let r;
  try { r = await getJSON(withAt(`/api/events?road=${encodeURIComponent(roadId)}`)); } catch { return; }
  const el = $('#roadEvents');
  if (!el || state.roadId !== roadId || !r.ts) return;
  el.hidden = false;
  el.innerHTML = `<h2>사고·공사 <span class="muted" style="font-weight:400;font-size:14px">${r.items.length}건</span></h2>`
    + (r.items.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>종류</th><th>내용</th><th class="num">시작</th></tr></thead><tbody>${r.items.map((e) => evRow(e, false)).join('')}</tbody></table></div>`
      : '<p class="muted">진행 중인 사고·공사 없음</p>');
}

// 상세
// 검색·지도·카드에서 도로로 들어옴. linkId 나 markName(지점 이름)이 있으면 그 구간을 펼친다
function selectRoad(id, dir = null, markName = null, linkId = null) {
  state.roadId = id; state.dir = dir; state.mark = markName; state.openLink = linkId;
  if (document.body.dataset.tab !== 'detail') state.prevTab = document.body.dataset.tab || 'insights';
  showTab('detail');
  $('.panel').scrollTop = 0;
  loadDetail();
  if (!linkId) window.mapApi?.focusRoad(id, markName);
}

// 지금 가장 막히는 구간 TOP 5 (첫 화면에서 바로 구간 상세로)
async function loadTop() {
  let t;
  try { t = await getJSON(withAt('/api/top')); } catch { return; }
  $('#topTitle').textContent = t.congested ? '지금 가장 막히는 구간' : '지금 가장 느린 구간 (큰 정체 없음)';
  $('#topList').innerHTML = t.items.map((l) => {
    const diff = l.usual_spd != null ? l.spd - l.usual_spd : null;
    return `<li class="lk g${l.grade}"><button type="button" class="lk-row" data-road="${esc(l.road_id)}" data-dir="${esc(l.dir ?? '')}" data-link="${esc(l.id)}">
      <span class="lk-name"><span class="top-road">${mark(l.road_id, l.rank)}${esc(l.road)}</span><span class="from">${esc(l.from)}</span><span class="arrow">→</span><span class="to">${esc(l.to)}</span></span>
      <span class="lk-spd"><b>${fmt(l.spd)}</b><small>km/h</small></span>
      <span class="lk-sub">${chip(l.grade)}<span>${km(l.km)}</span>${l.usual_spd != null ? `<span>평소 ${fmt(l.usual_spd)}km/h${diff != null && Math.abs(diff) >= 3 ? ` <em class="${diff < 0 ? 'down' : 'up'}">${diff > 0 ? '+' : '−'}${fmt(Math.abs(diff))}</em>` : ''}</span>` : ''}</span>
    </button></li>`;
  }).join('') || '<li class="muted lk-empty">자료 수집 중</li>';
}
$('#topList').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-link]');
  if (b) selectRoad(b.dataset.road, b.dataset.dir || null, null, b.dataset.link);
});

// 패널 탭
function showTab(name) {
  document.querySelectorAll('.ptabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  if (name !== 'detail' && document.body.dataset.tab === 'detail') { state.roadId = null; window.mapApi?.focusRoad(null); }
  document.querySelectorAll('.pane').forEach((p) => { p.hidden = p.dataset.pane !== name; });
  document.body.dataset.tab = name;
  if (name === 'insights') window.mapApi?.showInsights?.();
}
document.querySelector('.ptabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) showTab(b.dataset.tab);
});
$('#backToList').addEventListener('click', () => showTab(state.prevTab || 'insights'));

async function loadDetail() {
  try {
    state.detail = await getJSON(withAt(`/api/road?id=${encodeURIComponent(state.roadId)}`));
  } catch { $('#detail').innerHTML = '<p class="empty">도로 정보를 불러오지 못했습니다. 새로고침 후 다시 시도하세요.</p>'; return; }
  const d = state.detail;
  if (!d.dirs.length) { $('#detail').innerHTML = '<p class="empty">수집된 자료 없음</p>'; return; }
  // 펼칠 구간: 링크 ID 우선, 없으면 검색한 지점에서 출발하는 구간
  if (!state.openLink && state.mark) {
    const dirs = state.dir ? d.dirs.filter((x) => x.dir === state.dir) : d.dirs;
    for (const x of dirs) {
      const l = x.links.find((k) => k.from === state.mark) || x.links.find((k) => k.to === state.mark);
      if (l) { state.openLink = l.id; state.dir = x.dir; break; }
    }
  }
  if (state.openLink && !d.dirs.some((x) => x.dir === state.dir && x.links.some((l) => l.id === state.openLink))) {
    state.dir = d.dirs.find((x) => x.links.some((l) => l.id === state.openLink))?.dir ?? state.dir;
  }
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
  const jamN = x.links.filter((l) => l.grade >= 2).length;

  let figures = '';
  if (c) {
    figures = `
      <div><dt>평균 속도</dt><dd>${fmt(c.avg_spd)}<small>km/h</small></dd>${c.usual_spd != null ? `<div class="note">평소 이 시간 ${fmt(c.usual_spd)}km/h</div>` : ''}</div>
      ${ordered ? `<div><dt>전 구간 소요</dt><dd>${fmt(c.travel_min)}<small>분</small></dd><div class="note">원활 시 ${fmt(c.free_min)}분</div></div>`
        : `<div><dt>관측 길이</dt><dd>${fmt(c.total_km, 0)}<small>km</small></dd></div>`}
      <div><dt>정체 / 지체</dt><dd>${fmt(c.cong_km, 1)}<small> / ${fmt(c.slow_km, 1)}km</small></dd></div>
      <div><dt>막힌 구간</dt><dd>${jamN}<small>곳</small></dd><div class="note">전체 ${x.links.length}구간 중</div></div>`;
  }

  $('#detail').innerHTML = `
    <div class="road-title">${mark(d.road_id, d.rank)}<h1>${esc(d.name)}</h1></div>
    <p class="collected">${esc(d.rank_label)}${d.ts ? ` | ${fullTime(d.ts)} 기준` : ''}</p>
    ${d.dirs.length > 1 ? `<div class="tabs" role="tablist" aria-label="방향">
      ${d.dirs.map((v) => `<button type="button" role="tab" data-dir="${esc(v.dir)}" class="${v.dir === x.dir ? 'on' : ''}" aria-selected="${v.dir === x.dir}">${esc(v.label)}</button>`).join('')}
    </div>` : ''}
    ${figures ? `<dl class="figures">${figures}</dl>` : ''}
    ${ordered ? '<div class="strip" id="strip"></div>' : ''}

    <div class="block lk-block">
      <div class="block-head"><h2>구간별 (IC → IC)</h2>
        <label class="lk-filter"><input type="checkbox" id="onlyJam" ${state.onlyJam ? 'checked' : ''}> 막힌 구간만</label></div>
      <p class="lk-hint">${ordered ? '진행 순서대로' : '이어지는 순서대로'}. 구간을 누르면 요일·시간대별 기록이 펼쳐짐</p>
      <ol class="lk-list" id="lkList"></ol>
      ${!ordered ? '<p class="source-note">경기도 자료는 방향 구분이 없어 양방향 구간이 함께 나옴</p>' : ''}
    </div>

    <div class="block" id="roadEvents" hidden></div>

    <details class="block more-block" id="moreTrend"><summary>도로 전체 속도 추이 (24시간 + 3시간 예측)</summary>
      <div class="legend"><span><i class="ln"></i>실측</span><span><i class="ln usual"></i>평소</span><span><i class="ln fc"></i>예측</span></div>
      <div class="chart" id="chart"></div>
      ${x.forecast ? `<p class="chart-note">예측 방법: ${esc(x.forecast.label)}</p>` : ''}
    </details>
    ${x.advice ? `<details class="block more-block" id="moreAdvice"><summary>출발 시각별 예상 소요시간</summary>
      <p class="muted" style="margin:4px 0 8px;font-size:13px">기준: ${esc(x.advice.basis)}</p>
      <p class="advice-msg">${esc(x.advice.message)}</p>
      <div class="advice" id="advice"></div>
    </details>` : ''}
    <details class="block more-block" id="morePattern"><summary>도로 전체 요일·시간대 패턴</summary><div class="pt" id="ptRoad"></div></details>`;

  $('#detail .tabs')?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-dir]');
    if (b) { state.dir = b.dataset.dir; state.openLink = null; renderDetail(); }
  });
  $('#onlyJam').addEventListener('change', (e) => { state.onlyJam = e.target.checked; renderLinks(x); });
  $('#moreTrend').addEventListener('toggle', (e) => { if (e.target.open) drawChart(x, d.ts, d.rule); });
  $('#moreAdvice')?.addEventListener('toggle', (e) => { if (e.target.open) drawAdvice(x.advice); });
  $('#morePattern').addEventListener('toggle', (e) => {
    if (e.target.open && !$('#ptRoad').dataset.done) { $('#ptRoad').dataset.done = '1'; Pattern.mount($('#ptRoad'), { road: d.road_id, dir: x.dir }); }
  });
  if (ordered) drawStrip(x);
  renderLinks(x);
  loadRoadEvents(d.road_id);
}

// 구간 목록 (이 화면의 중심)
function renderLinks(x) {
  const d = state.detail;
  const list = state.onlyJam ? x.links.filter((l) => l.grade >= 2 || l.id === state.openLink) : x.links;
  $('#lkList').innerHTML = list.map((l) => {
    const open = l.id === state.openLink;
    const slow = l.spd != null && l.usual_spd != null && l.spd <= l.usual_spd * 0.65;
    const diff = l.spd != null && l.usual_spd != null ? l.spd - l.usual_spd : null;
    return `<li class="lk g${l.grade ?? 0} ${open ? 'open' : ''}" data-id="${esc(l.id)}">
      <button type="button" class="lk-row" data-id="${esc(l.id)}" aria-expanded="${open}">
        <span class="lk-name"><span class="from">${esc(l.from)}</span><span class="arrow">→</span><span class="to">${esc(l.to)}</span></span>
        <span class="lk-spd">${l.spd != null ? `<b>${fmt(l.spd)}</b><small>km/h</small>` : '<small>정보 없음</small>'}</span>
        <span class="lk-sub">${chip(l.grade)}<span>${km(l.km)}</span>${l.usual_spd != null ? `<span>평소 ${fmt(l.usual_spd)}km/h${diff != null && Math.abs(diff) >= 3 ? ` <em class="${diff < 0 ? 'down' : 'up'}">${diff > 0 ? '+' : '−'}${fmt(Math.abs(diff))}</em>` : ''}</span>` : ''}${slow ? '<span class="lk-flag">평소보다 느림</span>' : ''}</span>
      </button>
      ${open ? '<div class="lk-body"><div class="pt lk-pt"></div></div>' : ''}
    </li>`;
  }).join('') || '<li class="muted lk-empty">막힌 구간 없음</li>';
  const open = $('#lkList .lk.open');
  if (open) {
    Pattern.mount(open.querySelector('.lk-pt'), { road: d.road_id, dir: x.dir, from: state.openLink, to: state.openLink, compact: true });
    const l = x.links.find((k) => k.id === state.openLink);
    window.mapApi?.focusLink?.(d.road_id, l);
  }
}

$('#detail').addEventListener('click', (e) => {
  const b = e.target.closest('.lk-row');
  if (!b) return;
  const x = state.detail.dirs.find((v) => v.dir === state.dir) || state.detail.dirs[0];
  state.openLink = state.openLink === b.dataset.id ? null : b.dataset.id;
  renderLinks(x);
  $('#lkList .lk.open')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
});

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
    node.addEventListener('click', () => {
      hideTip(); state.openLink = l.id; renderLinks(x);
      $('#lkList .lk.open')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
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
  // 수집 공백은 선을 끊음 (gg 30분, its 2시간 기준)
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

// 목록·표 이벤트
$('#refresh').addEventListener('click', loadOverview);
$('#eventTable').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (tr) selectRoad(tr.dataset.id);
});

// 검색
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
  if (!el) return;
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

// 모바일에서 지도가 화면 밖으로 나가면 '지도 보기' 버튼
if ('IntersectionObserver' in window) {
  const btn = $('#toMap');
  new IntersectionObserver(([e]) => { btn.hidden = e.isIntersecting || !isMobile(); }, { threshold: 0.15 }).observe(document.querySelector('.mapwrap'));
  btn.addEventListener('click', scrollToMap);
}
