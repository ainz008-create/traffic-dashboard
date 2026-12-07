// 카카오 지도: 정체 색 구간, 사고·공사 위치, 길찾기 경로
// app.js 의 state, selectRoad, showTab, esc, fmt, km, chip, bar, mark, hhmm, getJSON, $ 를 함께 쓴다
(() => {
  const COLORS = ['#9aa3ad', '#1fa14a', '#f0a400', '#db3434'];
  const m = { map: null, segs: [], events: [], route: [], marks: [], focus: null, hover: null, menu: null, data: null };
  const route = { from: null, to: null, data: null, i: 0 };

  // ── 지도 불러오기 ─────────────────────────────────
  function message(text) { const el = $('#mapMsg'); el.textContent = text; el.hidden = !text; }

  async function boot() {
    let cfg;
    try { cfg = await getJSON('/api/config'); } catch { message('서버 설정을 불러오지 못함'); return; }
    route.enabled = cfg.directions;
    if (!cfg.kakaoJsKey) { message('지도 키가 설정되지 않음 (서버 .env 의 KAKAO_JS_KEY)'); return; }
    const s = document.createElement('script');
    s.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(cfg.kakaoJsKey)}&autoload=false`;
    s.onerror = () => message('카카오 지도를 불러오지 못함. JavaScript 키와 등록한 도메인을 확인하세요.');
    s.onload = () => kakao.maps.load(init);
    document.head.appendChild(s);
  }

  function init() {
    const K = kakao.maps;
    m.map = new K.Map($('#map'), { center: new K.LatLng(36.35, 127.85), level: 12 });
    m.map.addControl(new K.ZoomControl(), K.ControlPosition.RIGHT);
    K.event.addListener(m.map, 'zoom_changed', restyle);
    K.event.addListener(m.map, 'rightclick', (e) => openMenu(e.latLng));
    K.event.addListener(m.map, 'click', () => closeMenu());
    m.hover = new K.CustomOverlay({ yAnchor: 1.3, zIndex: 20 });
    loadLayers();
    window.mapApi.ready = true;
  }

  // ── 정체 구간 ─────────────────────────────────────
  const weight = () => { const lv = m.map.getLevel(); return lv >= 12 ? 2 : lv >= 10 ? 3 : lv >= 8 ? 4 : 6; };

  async function loadLayers() {
    if (!m.map) return;
    let d;
    try { d = await getJSON('/api/map'); } catch { return; }
    m.data = d;
    const K = kakao.maps;
    m.segs.forEach((s) => s.line.setMap(null));
    m.segs = [];
    for (const r of d.roads) {
      for (const sg of r.segs) {
        const line = new K.Polyline({
          path: [new K.LatLng(sg.a[0], sg.a[1]), new K.LatLng(sg.b[0], sg.b[1])],
          strokeWeight: weight(), strokeColor: COLORS[sg.g], strokeOpacity: 0.9, zIndex: sg.g,
        });
        const item = { line, road: r, sg };
        K.event.addListener(line, 'mouseover', () => showHover(item));
        K.event.addListener(line, 'mouseout', () => m.hover.setMap(null));
        K.event.addListener(line, 'click', () => selectRoad(r.road_id, null, sg.f));
        m.segs.push(item);
      }
    }
    applyLayerVisibility();
    drawEvents(d.events);
    if (d.coverage.total && d.coverage.placed / d.coverage.total < 0.5) {
      message(`지도에 위치를 찾은 구간 ${Math.round((d.coverage.placed / d.coverage.total) * 100)}% (IC·JC 좌표를 찾는 중, 몇 시간 안에 채워짐)`);
    } else message('');
    if (state.roadId) highlight(state.roadId);
  }

  function showHover(item) {
    const { sg, road } = item;
    m.hover.setContent(`<div class="map-tip"><strong>${esc(road.name)}</strong><br>${esc(sg.f)} – ${esc(sg.t)}<br>${chip(sg.g)} ${sg.s != null ? `${sg.s}km/h` : ''}</div>`);
    m.hover.setPosition(new kakao.maps.LatLng((sg.a[0] + sg.b[0]) / 2, (sg.a[1] + sg.b[1]) / 2));
    m.hover.setMap(m.map);
  }

  function restyle() {
    const w = weight();
    for (const s of m.segs) s.line.setOptions({ strokeWeight: m.focus === s.road.road_id ? w + 3 : w });
  }

  function applyLayerVisibility() {
    const on = $('#layerTraffic').checked;
    for (const s of m.segs) s.line.setMap(on ? m.map : null);
    const ev = $('#layerEvents').checked;
    for (const o of m.events) o.setMap(ev ? m.map : null);
  }
  $('#layerTraffic').addEventListener('change', applyLayerVisibility);
  $('#layerEvents').addEventListener('change', applyLayerVisibility);

  // 선택한 도로 강조 + 화면 맞춤, 검색한 지점이 있으면 그곳으로
  function highlight(roadId) {
    m.focus = roadId;
    const w = weight();
    for (const s of m.segs) {
      const mine = s.road.road_id === roadId;
      s.line.setOptions({ strokeWeight: mine ? w + 3 : w, strokeOpacity: !roadId || mine ? 0.95 : 0.35, zIndex: mine ? 10 + s.sg.g : s.sg.g });
    }
  }

  function focusRoad(roadId, placeName) {
    if (!m.map) return;
    highlight(roadId);
    clearMarks('place');
    if (!roadId) return;
    const mine = m.segs.filter((s) => s.road.road_id === roadId);
    if (placeName) {
      const hit = mine.find((s) => s.sg.f === placeName || s.sg.t === placeName);
      if (hit) {
        const p = hit.sg.f === placeName ? hit.sg.a : hit.sg.b;
        const ll = new kakao.maps.LatLng(p[0], p[1]);
        m.map.setLevel(7); m.map.panTo(ll);
        addMark(ll, placeName, 'place');
        return;
      }
    }
    if (mine.length) {
      const b = new kakao.maps.LatLngBounds();
      for (const s of mine) { b.extend(new kakao.maps.LatLng(...s.sg.a)); b.extend(new kakao.maps.LatLng(...s.sg.b)); }
      m.map.setBounds(b, 40, 40, 40, 40);
    }
  }

  // ── 사고·공사 ─────────────────────────────────────
  function drawEvents(list) {
    m.events.forEach((o) => o.setMap(null));
    m.events = [];
    for (const e of list || []) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `ev-pin ${e.kind === '사고' ? 'acc' : e.kind === '공사' ? 'cor' : 'etc'}`;
      el.title = `${e.kind} ${e.road || ''} ${e.message || ''}`;
      el.textContent = e.kind === '사고' ? '!' : '';
      el.addEventListener('click', () => {
        m.hover.setContent(`<div class="map-tip"><strong>${esc(e.kind)} · ${esc(e.road || '')}</strong><br>${esc(e.message || '')}${e.lanes ? `<br>${esc(e.lanes)}` : ''}</div>`);
        m.hover.setPosition(new kakao.maps.LatLng(e.lat, e.lng)); m.hover.setMap(m.map);
      });
      m.events.push(new kakao.maps.CustomOverlay({ position: new kakao.maps.LatLng(e.lat, e.lng), content: el, zIndex: 15 }));
    }
    applyLayerVisibility();
  }

  // ── 표시 핀 ───────────────────────────────────────
  function addMark(ll, label, group, cls = '') {
    const el = document.createElement('div');
    el.className = `pin ${cls}`;
    el.textContent = label;
    const o = new kakao.maps.CustomOverlay({ position: ll, content: el, yAnchor: 1.15, zIndex: 30 });
    o.setMap(m.map);
    m.marks.push({ o, group });
  }
  function clearMarks(group) {
    m.marks = m.marks.filter((x) => { if (x.group === group) { x.o.setMap(null); return false; } return true; });
  }

  // 오른쪽 클릭 메뉴: 여기서 출발 / 여기로 도착
  function openMenu(ll) {
    closeMenu();
    const el = document.createElement('div');
    el.className = 'map-menu';
    el.innerHTML = '<button type="button" data-k="from">여기서 출발</button><button type="button" data-k="to">여기로 도착</button>';
    el.addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-k]');
      if (!b) return;
      setPoint(b.dataset.k, { name: `지도에서 고른 위치`, lat: ll.getLat(), lng: ll.getLng() });
      closeMenu();
      showTab('route');
      if (route.from && route.to) findRoute();
    });
    m.menu = new kakao.maps.CustomOverlay({ position: ll, content: el, xAnchor: 0, yAnchor: 0, zIndex: 40 });
    m.menu.setMap(m.map);
  }
  function closeMenu() { if (m.menu) { m.menu.setMap(null); m.menu = null; } }

  // ── 길찾기 ───────────────────────────────────────
  function setPoint(which, p) {
    route[which] = p;
    $(which === 'from' ? '#rFrom' : '#rTo').value = p ? p.name : '';
  }

  function autocomplete(which) {
    const input = $(which === 'from' ? '#rFrom' : '#rTo'), list = $(which === 'from' ? '#rFromList' : '#rToList');
    let seq = 0, t, items = [], active = -1;
    const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; };
    const paint = () => {
      list.innerHTML = items.map((p, i) => `<button type="button" role="option" data-i="${i}" class="${i === active ? 'active' : ''}">
        <span class="t">${p.type === 'ic' ? '<span class="kind">IC·JC</span>' : ''}${esc(p.name)}</span><span class="d">${esc(p.sub || '')}</span></button>`).join('')
        || '<div class="msg">비슷한 장소 없음</div>';
      list.hidden = false; input.setAttribute('aria-expanded', 'true');
    };
    const pick = (i) => { if (items[i]) setPoint(which, items[i]); close(); };
    input.addEventListener('input', () => {
      route[which] = null;
      clearTimeout(t);
      const q = input.value.trim();
      if (!q) { close(); return; }
      t = setTimeout(async () => {
        const my = ++seq;
        try { items = await getJSON(`/api/places?q=${encodeURIComponent(q)}`); } catch { return; }
        if (my !== seq) return;
        active = -1; paint();
      }, 200);
    });
    input.addEventListener('keydown', (e) => {
      if (list.hidden || !items.length) return;
      if (e.key === 'ArrowDown') { active = (active + 1) % items.length; paint(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { active = (active - 1 + items.length) % items.length; paint(); e.preventDefault(); }
      else if (e.key === 'Enter' && active >= 0) { pick(active); e.preventDefault(); }
      else if (e.key === 'Escape') close();
    });
    list.addEventListener('mousedown', (e) => { const b = e.target.closest('button[data-i]'); if (b) { e.preventDefault(); pick(Number(b.dataset.i)); } });
    input.addEventListener('blur', () => setTimeout(close, 150));
    input.acClose = () => { clearTimeout(t); seq++; close(); };
  }
  autocomplete('from');
  autocomplete('to');

  $('#rSwap').addEventListener('click', () => { const a = route.from; setPoint('from', route.to); setPoint('to', a); });
  $('#rHere').addEventListener('click', () => {
    if (!navigator.geolocation) { $('#routeResult').innerHTML = '<p class="muted">이 브라우저는 위치 기능을 지원하지 않음</p>'; return; }
    $('#rHere').disabled = true;
    navigator.geolocation.getCurrentPosition((pos) => {
      $('#rHere').disabled = false;
      setPoint('from', { name: '내 위치', lat: pos.coords.latitude, lng: pos.coords.longitude });
    }, () => {
      $('#rHere').disabled = false;
      $('#routeResult').innerHTML = '<p class="muted">위치를 가져오지 못함. 브라우저 위치 권한을 확인하세요 (http 주소에서는 막힐 수 있음).</p>';
    }, { timeout: 8000 });
  });
  $('#routeForm').addEventListener('submit', (e) => { e.preventDefault(); findRoute(); });

  // 입력만 하고 목록에서 고르지 않았으면 첫 번째 검색 결과를 쓴다
  async function resolve(which) {
    if (route[which]) return route[which];
    const q = $(which === 'from' ? '#rFrom' : '#rTo').value.trim();
    if (!q) return null;
    const list = await getJSON(`/api/places?q=${encodeURIComponent(q)}`);
    if (list[0]) setPoint(which, list[0]);
    return list[0] || null;
  }

  async function findRoute() {
    const out = $('#routeResult');
    $('#rFrom').acClose(); $('#rTo').acClose();
    if (!route.enabled) { out.innerHTML = '<p class="route-error">길찾기 키가 설정되지 않음 (서버 .env 의 KAKAO_REST_KEY)</p>'; return; }
    out.innerHTML = '<p class="muted">경로 찾는 중…</p>';
    let from, to;
    try { [from, to] = await Promise.all([resolve('from'), resolve('to')]); } catch { out.innerHTML = '<p class="route-error">장소 검색 실패</p>'; return; }
    if (!from || !to) { out.innerHTML = `<p class="route-error">${!from ? '출발지' : '도착지'}를 찾지 못함. 다른 이름으로 검색해 보세요.</p>`; return; }
    let d;
    try { d = await getJSON(`/api/directions?from=${from.lat},${from.lng}&to=${to.lat},${to.lng}`); }
    catch (err) { out.innerHTML = `<p class="route-error">경로를 찾지 못함 (${esc(err.message)})</p>`; return; }
    if (!d.options?.length) { out.innerHTML = '<p class="route-error">경로 없음</p>'; return; }
    route.data = d; route.i = 0;
    drawRoutes(true);
    renderRoute();
  }

  function drawRoutes(fit) {
    if (!m.map || !route.data) return;
    const K = kakao.maps;
    m.route.forEach((l) => l.setMap(null));
    m.route = [];
    clearMarks('route');
    const bounds = new K.LatLngBounds();
    route.data.options.forEach((o, idx) => {
      const sel = idx === route.i;
      for (const ln of o.lines) {
        const path = ln.path.map((p) => new K.LatLng(p[0], p[1]));
        if (sel) path.forEach((p) => bounds.extend(p));
        if (sel) m.route.push(new K.Polyline({ map: m.map, path, strokeWeight: 10, strokeColor: '#ffffff', strokeOpacity: 1, zIndex: 50 }));
        const line = new K.Polyline({
          map: m.map, path, strokeWeight: sel ? 6 : 5, zIndex: sel ? 51 : 45,
          strokeColor: sel ? COLORS[ln.g] : '#7d8794', strokeOpacity: sel ? 1 : 0.55,
        });
        if (!sel) K.event.addListener(line, 'click', () => { route.i = idx; drawRoutes(false); renderRoute(); });
        m.route.push(line);
      }
    });
    const o = route.data.options[route.i];
    const first = o.lines[0]?.path[0], lastLine = o.lines[o.lines.length - 1], last = lastLine?.path[lastLine.path.length - 1];
    if (first) addMark(new K.LatLng(first[0], first[1]), '출발', 'route', 'from');
    if (last) addMark(new K.LatLng(last[0], last[1]), '도착', 'route', 'to');
    if (fit && !bounds.isEmpty()) m.map.setBounds(bounds, 50, 50, 50, 50);
  }

  function renderRoute() {
    const d = route.data, o = d.options[route.i], out = $('#routeResult');
    const tabs = d.options.map((x, i) => `<button type="button" role="tab" aria-selected="${i === route.i}" data-i="${i}">
        <span class="ot">${esc(x.label)}</span><span class="om">${fmt(x.minutes)}분</span>
        <span class="od">${fmt(x.km, 0)}km${x.jam_km >= 0.5 ? ` · 정체 ${km(x.jam_km)}` : ''}</span></button>`).join('');
    const best = d.options[0];
    const why = route.i > 0 ? `<p class="why">가장 빠른 경로보다 ${fmt(o.minutes - best.minutes)}분 더 걸림${o.km < best.km - 1 ? `, ${km(best.km - o.km)} 짧음` : ''}${o.jam_km < best.jam_km - 0.5 ? `, 정체 ${km(best.jam_km - o.jam_km)} 적음` : ''}</p>` : '';
    const acc = o.legs.reduce((a, l) => a + (l.road?.accidents || 0), 0);
    const dep = o.departures;
    const depMax = dep ? Math.max(...dep.options.map((x) => x.minutes)) : 0;
    const depBest = dep ? dep.options.reduce((a, b) => (b.minutes < a.minutes - 1 ? b : a), dep.options[0]) : null;
    out.innerHTML = `
      <div class="otabs" role="tablist" aria-label="경로 선택">${tabs}</div>
      ${why}
      <dl class="figures">
        <div><dt>예상 소요</dt><dd>${fmt(o.minutes)}<small>분</small></dd></div>
        <div><dt>거리</dt><dd>${fmt(o.km, 0)}<small>km</small></dd>${o.toll ? `<div class="note">통행료 ${fmt(o.toll)}원</div>` : ''}</div>
        <div><dt>정체 / 지체</dt><dd>${fmt(o.jam_km, 1)}<small> / ${fmt(o.slow_km, 1)}km</small></dd></div>
        <div><dt>사고</dt><dd>${acc}<small>건</small></dd><div class="note">지나는 고속도로</div></div>
      </dl>
      ${dep ? `<div class="block"><h3>출발 시각별 예상 소요</h3><p class="advice-msg">${esc(dep.message)}</p>
        <div class="advice">${dep.options.map((x) => `<div class="row ${x === depBest ? 'best' : ''}">
          <span class="when">${x.after_min === 0 ? '지금' : `${x.after_min}분 뒤`}</span>
          <div><div class="fill" style="width:${(x.minutes / depMax) * 100}%"></div></div><span class="num">${fmt(x.minutes)}분</span></div>`).join('')}</div>
        <p class="source-note">고속도로 구간에만 이 사이트의 속도 예측을 반영, 나머지 도로는 지금 소요시간 그대로.</p></div>` : ''}
      <div class="block"><h3>지나는 도로</h3>
        <ol class="legs-list">${o.legs.map((l) => `
          <li class="${l.road ? 'ours' : ''} ${l.minor ? 'minor' : ''}">
            <div class="lg-head">${l.road ? mark(l.road.road_id, l.road.rank) : ''}<span class="nm">${esc(l.name)}</span>
              <span class="lg-num">${km(l.km)} · ${fmt(l.minutes)}분${l.avg_spd ? ` · ${fmt(l.avg_spd)}km/h` : ''}</span></div>
            ${bar(l.composition, 'mini-bar')}
            ${l.road ? `<div class="lg-ours">이 도로 전체: 정체 ${km(l.road.cong_km)} / 지체 ${km(l.road.slow_km)}${l.road.accidents ? `, <span class="ev ev-acc">사고 ${l.road.accidents}</span>` : ''}
              <button type="button" class="linkbtn" data-road="${esc(l.road.road_id)}">도로 분석 보기</button>
              ${l.road.top.map((t) => `<div class="muted">${esc(t || '')}</div>`).join('')}</div>` : ''}
          </li>`).join('')}</ol></div>
      <p class="source-note">경로·소요시간: 카카오모빌리티 길찾기 (${hhmm(d.ts)} 기준). 고속도로 정체·사고·예측: 이 사이트의 수집 자료.</p>`;
  }

  $('#routeResult').addEventListener('click', (e) => {
    const tab = e.target.closest('.otabs button[data-i]');
    if (tab) { route.i = Number(tab.dataset.i); drawRoutes(false); renderRoute(); return; }
    const rd = e.target.closest('button[data-road]');
    if (rd) selectRoad(rd.dataset.road);
  });

  window.mapApi = { focusRoad, refresh: loadLayers, ready: false };
  boot();
})();
