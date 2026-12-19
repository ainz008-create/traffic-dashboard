// 카카오 지도: 정체 색 구간, 사고·공사 위치, 길찾기 경로
// app.js 의 state, selectRoad, showTab, esc, fmt, km, chip, bar, mark, hhmm, getJSON, $ 를 함께 쓴다
(() => {
  const COLORS = ['#9aa3ad', '#1fa14a', '#f0a400', '#db3434'];
  const m = { map: null, segs: [], events: [], route: [], marks: [], insPins: [], focus: null, hover: null, menu: null, data: null };
  const ins = { data: null, filter: 'all', sel: null };
  const route = { from: null, to: null, data: null, i: 0, hwOn: null };
  const HW_COLOR = '#1f4e9c';
  const hwShort = (name) => name.replace(/고속(도로|국도)$/, '');

  // 지도 불러오기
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

  // 정체 구간
  const weight = () => { const lv = m.map.getLevel(); return lv >= 12 ? 1.6 : lv >= 10 ? 2.5 : lv >= 8 ? 3.5 : lv >= 6 ? 5 : 6; };
  const pathOf = (sg) => (sg.p && sg.p.length > 1 ? sg.p : [sg.a, sg.b]).map((p) => new kakao.maps.LatLng(p[0], p[1]));
  const midOfSeg = (sg) => { const p = sg.p && sg.p.length > 1 ? sg.p[Math.floor(sg.p.length / 2)] : [(sg.a[0] + sg.b[0]) / 2, (sg.a[1] + sg.b[1]) / 2]; return new kakao.maps.LatLng(p[0], p[1]); };

  // 선 스타일: 전국 단위로 볼 때는 원활(초록)을 옅게, 정보 없음은 숨겨서 막힌 곳이 먼저 보이게.
  // 지체·정체는 흰 테두리를 깔아 다른 선 위로 띄움
  function styleSeg(it) {
    const lv = m.map.getLevel(), w = weight(), g = it.sg.g;
    let op = g === 3 ? 1 : g === 2 ? 0.95 : g === 1 ? (lv >= 11 ? 0.35 : 0.8) : (lv >= 10 ? 0 : 0.45);
    let wt = g >= 2 ? w + 0.5 : w, z = g * 2;
    if (m.focus) {
      if (it.road.road_id === m.focus) { wt += 2; op = Math.max(op, 0.75); z += 20; } else op *= 0.3;
    }
    it.line.setOptions({ strokeColor: COLORS[g], strokeWeight: wt, strokeOpacity: op, zIndex: z });
    if (g >= 2 && !it.casing) {
      it.casing = new kakao.maps.Polyline({ path: pathOf(it.sg), strokeColor: '#ffffff', strokeOpacity: 0.9 });
      if ($('#layerTraffic').checked) it.casing.setMap(m.map);
    }
    if (g < 2 && it.casing) { it.casing.setMap(null); it.casing = null; }
    it.casing?.setOptions({ strokeWeight: wt + 2.5, zIndex: z - 1, strokeOpacity: op * 0.9 });
  }

  async function loadLayers() {
    loadInsights();
    if (!m.map) return;
    let d;
    try { d = await getJSON(withAt('/api/map')); } catch { return; }
    m.data = d;
    const K = kakao.maps;
    // 다시 보기 재생 때 매번 선을 새로 만들지 않도록, 같은 구간은 색만 바꾼다
    const keep = new Map(m.segs.map((x) => [`${x.road.road_id}|${x.sg.f}|${x.sg.t}`, x]));
    const next = [];
    for (const r of d.roads) {
      for (const sg of r.segs) {
        const k = `${r.road_id}|${sg.f}|${sg.t}`;
        const old = keep.get(k);
        if (old) {
          keep.delete(k);
          const gotShape = sg.p && !(old.sg.p && old.sg.p.length === sg.p.length);
          old.sg = sg; old.road = r;
          if (gotShape) { old.line.setPath(pathOf(sg)); old.casing?.setPath(pathOf(sg)); }
          next.push(old);
          continue;
        }
        const line = new K.Polyline({ path: pathOf(sg), strokeWeight: weight(), strokeColor: COLORS[sg.g], strokeOpacity: 0.9 });
        const item = { line, road: r, sg, casing: null };
        K.event.addListener(line, 'mouseover', () => showHover(item));
        K.event.addListener(line, 'mouseout', () => m.hover.setMap(null));
        K.event.addListener(line, 'click', () => { selectRoad(item.road.road_id, item.sg.d || null, item.sg.f, item.sg.id || null); scrollToPanel(); });
        next.push(item);
      }
    }
    for (const x of keep.values()) { x.line.setMap(null); x.casing?.setMap(null); }
    m.segs = next;
    for (const it of m.segs) styleSeg(it);
    applyLayerVisibility();
    drawEvents(d.events);
    drawInsightPins();
    if (d.coverage.total && d.coverage.placed / d.coverage.total < 0.3) message(`지도 위치 준비 중 (${Math.round((d.coverage.placed / d.coverage.total) * 100)}%)`);
    else message('');
    if (state.roadId) highlight(state.roadId);
  }

  function showHover(item) {
    const { sg, road } = item;
    m.hover.setContent(`<div class="map-tip"><strong>${esc(road.name)}</strong><br>${esc(sg.f)} – ${esc(sg.t)}<br>${chip(sg.g)} ${sg.s != null ? `${sg.s}km/h` : ''}</div>`);
    m.hover.setPosition(midOfSeg(sg));
    m.hover.setMap(m.map);
  }

  function restyle() { for (const s of m.segs) styleSeg(s); }

  function applyLayerVisibility() {
    const on = $('#layerTraffic').checked;
    for (const s of m.segs) { s.line.setMap(on ? m.map : null); s.casing?.setMap(on ? m.map : null); }
    const ev = $('#layerEvents').checked;
    for (const o of m.events) o.setMap(ev ? m.map : null);
  }
  $('#layerTraffic').addEventListener('change', applyLayerVisibility);
  $('#layerEvents').addEventListener('change', applyLayerVisibility);

  // 선택한 도로 강조 + 화면 맞춤, 검색한 지점이 있으면 그곳으로
  function highlight(roadId) {
    m.focus = roadId;
    restyle();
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

  // 사고·공사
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

  // 표시 핀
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

  // 길찾기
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
    route.data = d; route.i = 0; route.hwOn = null;
    drawRoutes(true);
    scrollToMap();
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
        if (!sel) K.event.addListener(line, 'click', () => { route.i = idx; route.hwOn = null; drawRoutes(false); renderRoute(); });
        m.route.push(line);
      }
    });
    const o = route.data.options[route.i];
    drawHighways(o);
    const first = o.lines[0]?.path[0], lastLine = o.lines[o.lines.length - 1], last = lastLine?.path[lastLine.path.length - 1];
    if (first) addMark(new K.LatLng(first[0], first[1]), '출발', 'route', 'from');
    if (last) addMark(new K.LatLng(last[0], last[1]), '도착', 'route', 'to');
    if (fit && !bounds.isEmpty()) m.map.setBounds(bounds, 50, 50, 50, 50);
  }

  // 선택한 경로의 고속도로 구간: 파란 띠 + 노선 표지 + 진입·진출 IC
  function drawHighways(o) {
    const K = kakao.maps;
    const tag = (ll, html, cls, z) => {
      const el = document.createElement('div');
      el.className = cls; el.innerHTML = html;
      const ov = new K.CustomOverlay({ map: m.map, position: ll, content: el, zIndex: z, yAnchor: cls === 'ic-tag' ? 1.6 : 0.5, clickable: cls === 'hw-tag' });
      m.route.push(ov);
      return el;
    };
    const ics = new Set();
    o.legs.forEach((l, idx) => {
      if (!l.hw) return;
      const path = l.hw.path.map((p) => new K.LatLng(p[0], p[1]));
      const band = new K.Polyline({ map: m.map, path, strokeWeight: 16, strokeColor: HW_COLOR, strokeOpacity: 0.85, zIndex: 48 });
      K.event.addListener(band, 'click', () => focusHw(idx));
      m.route.push(band);
      const mid = l.hw.path[Math.floor(l.hw.path.length / 2)];
      const badge = tag(new K.LatLng(mid[0], mid[1]), `${l.hw.no ? `<b>${l.hw.no}</b>` : ''}${esc(hwShort(l.name))}`, 'hw-tag', 56);
      badge.addEventListener('click', () => focusHw(idx));
      for (const [k, pt] of [['from', l.hw.start], ['to', l.hw.end]]) {
        const name = l.hw[k];
        if (!name || l.hw[`${k}_area`] || ics.has(name)) continue;
        ics.add(name);
        tag(new K.LatLng(pt[0], pt[1]), esc(name), 'ic-tag', 55);
      }
    });
  }

  // 고속도로 구간 하나로 지도 이동 + 잠깐 깜빡임
  function focusHw(idx) {
    const l = route.data?.options[route.i]?.legs[idx];
    if (!l?.hw) return;
    if (route.hwOn !== idx) { route.hwOn = idx; renderRoute(); document.querySelector(`#routeResult [data-hw="${idx}"]`)?.focus({ preventScroll: true }); }
    if (!m.map) return;
    const K = kakao.maps;
    const path = l.hw.path.map((p) => new K.LatLng(p[0], p[1]));
    const b = new K.LatLngBounds();
    path.forEach((p) => b.extend(p));
    m.map.setBounds(b, 60, 60, 60, 60);
    scrollToMap();
    m.hwBlink?.setMap(null); clearTimeout(m.hwBlinkT);
    const glow = new K.Polyline({ map: m.map, path, strokeWeight: 20, strokeColor: '#ffd23f', strokeOpacity: 0.95, zIndex: 49 });
    m.hwBlink = glow;
    let n = 0;
    const tick = () => {
      n++;
      glow.setOptions({ strokeOpacity: n % 2 ? 0 : 0.95 });
      if (n < 6) m.hwBlinkT = setTimeout(tick, 350); else { glow.setMap(null); m.hwBlink = null; }
    };
    m.hwBlinkT = setTimeout(tick, 350);
  }

  function toggleHw(idx) {
    if (route.hwOn === idx) { route.hwOn = null; renderRoute(); document.querySelector(`#routeResult [data-hw="${idx}"]`)?.focus({ preventScroll: true }); return; }
    focusHw(idx);
  }

  // 지나는 도로: 고속도로는 카드(누르면 지도 이동 + 구간 상세), 나머지는 한 줄
  const place = (h, k) => `<span class="ic${h[`${k}_area`] ? ' area' : ''}">${esc(h[k] || '알 수 없는 곳')}</span>`;
  // 받침 있으면 "으로" (ㄹ 받침과 영문 IC·JC·TG 는 "로")
  const ro = (name) => { const c = (name || '곳').charCodeAt((name || '곳').length - 1) - 0xac00; return c >= 0 && c < 11172 && c % 28 && c % 28 !== 8 ? '으로' : '로'; };
  const atKm = (v) => (v < 0.1 ? '진입하자마자' : `진입 후 ${km(v)} 지점`);

  function hwDetail(l) {
    const d = l.hw.detail || { secs: [], events: [] };
    const secs = d.secs.length
      ? `<table class="hw-secs"><thead><tr><th>구간</th><th>거리</th><th>지금</th><th>평소</th></tr></thead><tbody>${d.secs.map((x) => `
          <tr><td><span class="dot g${x.grade}"></span>${esc(x.from)} → ${esc(x.to)}</td><td>${km(x.km)}</td>
            <td class="g${x.grade}">${x.spd ? `${fmt(x.spd)}km/h` : '–'}</td><td>${x.usual_spd ? `${fmt(x.usual_spd)}` : '–'}</td></tr>`).join('')}</tbody></table>`
      : `<p class="muted">${d.has_data ? '이 구간의 IC별 수집 자료가 아직 없음' : '이 고속도로는 이 사이트가 수집하지 않는 도로라 IC별 속도가 없음 (위 색 막대는 카카오 기준)'}</p>`;
    const evs = d.events.length
      ? `<ul class="hw-evs">${d.events.map((e) => `<li><span class="ev ${e.kind === '사고' ? 'ev-acc' : ''}">${esc(e.kind)}</span> ${atKm(e.at_km)}${e.lanes ? ` · ${esc(e.lanes)}` : ''}<div class="muted">${esc(e.message || '')}</div></li>`).join('')}</ul>`
      : '<p class="muted">구간 위 사고·공사 없음</p>';
    return `<div class="hw-detail">
      <h4>IC별 소통 상황</h4>${secs}
      <h4>사고·공사</h4>${evs}
      ${l.road ? `<button type="button" class="linkbtn" data-road="${esc(l.road.road_id)}">${esc(l.name)} 전체 분석 보기</button>` : ''}
    </div>`;
  }

  function legItem(l, idx) {
    const num = `<span class="lg-num">${km(l.km)} · ${fmt(l.minutes)}분${l.avg_spd ? ` · ${fmt(l.avg_spd)}km/h` : ''}</span>`;
    if (!l.hw) {
      return `<li class="${l.road ? 'ours' : ''} ${l.minor ? 'minor' : ''}">
        <div class="lg-head">${l.road ? mark(l.road.road_id, l.road.rank) : ''}<span class="nm">${esc(l.name)}</span>${num}</div>
        ${bar(l.composition, 'mini-bar')}
        ${l.road ? `<div class="lg-ours">${l.road.cong_km >= 0.1 ? `도로 전체 정체 ${km(l.road.cong_km)}` : '도로 전체 정체 없음'}${l.road.accidents ? ` <span class="ev ev-acc">사고 ${l.road.accidents}</span>` : ''}
          <button type="button" class="linkbtn" data-road="${esc(l.road.road_id)}">도로 분석 보기</button></div>` : ''}
      </li>`;
    }
    const open = route.hwOn === idx;
    const nEv = l.hw.detail?.events.length || 0;
    return `<li class="hw ${open ? 'on' : ''}" data-hw="${idx}" tabindex="0" aria-expanded="${open}">
      <div class="lg-head">${mark(l.road?.road_id || '', '101', l.hw.no)}<span class="nm">${esc(l.name)}</span>${num}</div>
      <div class="hw-span">${place(l.hw, 'from')}<small>${l.hw.via_jc.from ? '에서 갈아타서' : `${ro(l.hw.from)} 진입`}</small><span class="arr">→</span>${place(l.hw, 'to')}<small>${l.hw.via_jc.to ? '에서 갈아탐' : `${ro(l.hw.to)} 진출`}</small></div>
      ${bar(l.composition, 'mini-bar')}
      ${l.hw.jams.map((j) => `<div class="hw-jam g${j.grade}">${atKm(j.at_km)}${j.near ? `(${esc(j.near)} 부근)` : ''}부터 ${km(j.km)} ${GRADE[j.grade]}${j.avg_spd ? ` · ${fmt(j.avg_spd)}km/h` : ''}</div>`).join('')}
      <div class="hw-more">${open ? '구간 상세 접기 ▴' : `구간 상세 ▾${nEv ? ` <span class="ev ev-acc">사고·공사 ${nEv}</span>` : ''}`}</div>
      ${open ? hwDetail(l) : ''}
    </li>`;
  }

  function legsBlock(o) {
    const hws = o.legs.filter((l) => l.hw);
    const sum = hws.length
      ? `고속도로 ${new Set(hws.map((l) => l.name)).size}개 노선, ${km(o.hw_km)} · 전체 거리의 ${fmt((o.hw_km / o.km) * 100)}%. 고속도로를 누르면 구간 상세`
      : '이 경로는 고속도로를 지나지 않음';
    return `<div class="block"><h3>지나는 도로</h3><p class="hw-sum">${sum}</p>
      <ol class="legs-list">${o.legs.map(legItem).join('')}</ol></div>`;
  }

  // 쉬어가기 추천
  function adviceBox(o) {
    const a = o.advice;
    if (!a || a.type === 'unknown') return '';
    const j = a.match;
    const where = j ? `${esc(j.road)} ${esc(j.from)}→${esc(j.to)}` : '앞 정체';
    if (a.type === 'clears') {
      return `<div class="advice-box ok"><strong>앞 정체는 도착할 무렵 풀릴 전망</strong><p>${where} (약 ${a.jam.reach_min}분 뒤 도착) · 해소 예상 ${j?.eta?.at_ts ? hhmm(j.eta.at_ts) : ''}</p></div>`;
    }
    if (a.rest && a.type === 'rest') {
      return `<div class="advice-box rest"><strong>${esc(a.rest.name)}에서 ${a.rest.minutes}분 쉬어가기 추천</strong>
        <p>${where} 정체가 ${j?.eta?.at_ts ? `${hhmm(j.eta.at_ts)}쯤` : ''} 풀릴 전망이라, 쉬었다 가도 도착은 약 ${fmt(a.rest.arrive_rest_min - a.rest.arrive_now_min)}분 차이.
        정체 속에서 보낼 시간이 약 ${fmt(a.rest.saved_min)}분 줄어듦.</p>
        <button type="button" class="linkbtn" data-rest="${a.rest.lat},${a.rest.lng}">지도에서 휴게소 보기</button></div>`;
    }
    return `<div class="advice-box warn"><strong>앞 정체가 오래 갈 전망</strong>
      <p>${where}에 약 ${a.jam.reach_min}분 뒤 도착하는데, 풀리기까지 그보다 ${fmt(a.wait_min)}분 더 걸릴 것으로 예상.
      ${a.rest ? `${esc(a.rest.name)}에서 ${a.rest.minutes}분 쉬면 정체 속 시간은 약 ${fmt(a.rest.saved_min)}분 줄지만 도착은 ${fmt(a.rest.arrive_rest_min - a.rest.arrive_now_min)}분 늦어짐.` : '다른 경로(대안)도 비교해 보세요.'}</p>
      ${a.rest ? `<button type="button" class="linkbtn" data-rest="${a.rest.lat},${a.rest.lng}">지도에서 휴게소 보기</button>` : ''}</div>`;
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
        <div><dt>사고</dt><dd>${acc}<small>건</small></dd></div>
      </dl>
      ${adviceBox(o)}
      ${o.warnings?.length ? `<div class="block"><h3>경로 위 주의 구간</h3>${o.warnings.map((w) => `<div class="ins-card static">${insightCard({ ...w, grade: 3, rank: '101', id: '' }, true)}</div>`).join('')}</div>` : ''}
      ${dep ? `<div class="block"><h3>출발 시각별 예상 소요</h3><p class="advice-msg">${esc(dep.message)}</p>
        <div class="advice">${dep.options.map((x) => `<div class="row ${x === depBest ? 'best' : ''}">
          <span class="when">${x.after_min === 0 ? '지금' : `${x.after_min}분 뒤`}</span>
          <div><div class="fill" style="width:${(x.minutes / depMax) * 100}%"></div></div><span class="num">${fmt(x.minutes)}분</span></div>`).join('')}</div>
        </div>` : ''}
      ${legsBlock(o)}
`;
  }

  $('#routeResult').addEventListener('click', (e) => {
    const tab = e.target.closest('.otabs button[data-i]');
    if (tab) { route.i = Number(tab.dataset.i); route.hwOn = null; drawRoutes(false); renderRoute(); return; }
    const hw = e.target.closest('[data-hw]');
    if (hw && !e.target.closest('button')) { toggleHw(Number(hw.dataset.hw)); return; }
    const rd = e.target.closest('button[data-road]');
    if (rd) selectRoad(rd.dataset.road);
    const rest = e.target.closest('button[data-rest]');
    if (rest && m.map) {
      const [la, ln] = rest.dataset.rest.split(',').map(Number);
      const ll = new kakao.maps.LatLng(la, ln);
      clearMarks('rest'); addMark(ll, '휴게소', 'rest', 'rest');
      m.map.setLevel(6); m.map.panTo(ll);
    }
  });

  $('#routeResult').addEventListener('keydown', (e) => {
    const hw = e.target.closest('[data-hw]');
    if (hw && e.target === hw && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleHw(Number(hw.dataset.hw)); }
  });

  // 이상 정체
  const KIND = { anomaly: ['평소와 다른 정체', 'k-anomaly'], recurring: ['상습 정체', 'k-usual'], usual: ['상습 정체', 'k-usual'], unknown: ['', ''] };

  // 한 정체를 문장으로: 원인 → 확산 → 해소
  function insightLines(i) {
    const out = [];
    if (i.cause?.located) out.push(`<span class="why-k">원인 추정</span> ${esc(i.cause.kind)}: ${esc(i.cause.message || '')}`);
    const sp = i.spread;
    if (sp?.state === 'spreading') {
      out.push(`<span class="why-k">확산</span> 정체 꼬리가 ${sp.fast ? '빠르게(시속 30km 이상)' : `시속 ${fmt(sp.kmh)}km로`} 뒤로 번지는 중${sp.reach?.length ? ` → ${sp.reach.map((r) => `약 ${r.minutes}분 뒤 ${esc(r.name)}`).join(', ')}` : ''}`);
    } else if (sp?.state === 'shrinking') out.push(`<span class="why-k">확산</span> 정체가 시속 ${fmt(sp.kmh)}km로 줄어드는 중`);
    else if (sp?.state === 'new') out.push(`<span class="why-k">확산</span> 최근 ${sp.minutes_ago}분 사이 새로 생긴 정체`);
    if (i.eta?.minutes) out.push(`<span class="why-k">해소</span> 약 ${i.eta.minutes}분 뒤(${hhmm(i.eta.at_ts)}) 풀릴 전망${i.eta.method === 'trend' ? ' · 최근 30분 추세 기준' : ''}`);
    else if (i.eta?.over) out.push('<span class="why-k">해소</span> 3시간 안에 풀리기 어려울 전망');
    return out;
  }

  function insightCard(i, compact = false) {
    const [label, cls] = KIND[i.kind] || KIND.unknown;
    return `<div class="ins-head">${mark(i.road_id, i.rank)}<span class="nm">${esc(i.road)}</span>${label ? `<span class="kind ${cls}">${label}</span>` : ''}</div>
      <div class="ins-sec">${chip(i.grade)} <strong>${esc(i.from)}</strong><span class="arrow">→</span><strong>${esc(i.to)}</strong> <span class="muted">${km(i.km)}${i.dir_label && !compact ? ` · ${esc(i.dir_label)} 방향` : ''}</span></div>
      <div class="ins-spd">지금 <strong>${fmt(i.cur_spd)}km/h</strong>${i.usual_spd != null ? ` <span class="muted">· 평소 이 시간 ${fmt(i.usual_spd)}km/h</span>` : ''}</div>
      ${insightLines(i).map((t) => `<div class="ins-line">${t}</div>`).join('')}`;
  }

  async function loadInsights() {
    let d;
    try { d = await getJSON(withAt('/api/insights')); } catch { return; }
    ins.data = d;
    const c = d.counts;
    $('#insCount').textContent = c.anomaly ? String(c.anomaly) : '';
    const spreading = d.items.filter((i) => i.spread?.state === 'spreading').length;
    $('#insSummary').innerHTML = d.items.length
      ? `<span><strong>${c.anomaly}</strong>곳 평소와 다름</span><span><strong>${spreading}</strong>곳 번지는 중</span><span><strong>${c.recurring}</strong>곳 상습</span>`
      : '<span class="muted">1km 넘는 정체 없음</span>';
    renderInsights();
    drawInsightPins();
  }

  function filtered() {
    const f = ins.filter, items = ins.data?.items || [];
    if (f === 'all') return items;
    if (f === 'spreading') return items.filter((i) => i.spread?.state === 'spreading');
    if (f === 'recurring') return items.filter((i) => i.kind === 'recurring' || i.kind === 'usual');
    return items.filter((i) => i.kind === f);
  }

  function renderInsights() {
    const list = filtered();
    $('#insList').innerHTML = list.map((i) => `<li><button type="button" class="ins-card ${ins.sel === i.id ? 'on' : ''}" data-id="${esc(i.id)}">${insightCard(i)}</button>
      <button type="button" class="linkbtn ins-more" data-open="${esc(i.id)}">구간별 자세히</button></li>`).join('')
      || '<li class="muted ins-empty">해당하는 정체 없음</li>';
  }

  document.querySelector('.ins-filter').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-kind]');
    if (!b) return;
    ins.filter = b.dataset.kind;
    document.querySelectorAll('.ins-filter button').forEach((x) => x.classList.toggle('on', x === b));
    renderInsights();
  });
  $('#insList').addEventListener('click', (e) => {
    const more = e.target.closest('button[data-open]');
    if (more) {
      // id = 도로|방향|첫 링크
      const [road, dir, link] = more.dataset.open.split('|');
      selectRoad(road, dir === 'all' ? null : dir, null, link);
      return;
    }
    const b = e.target.closest('button[data-id]');
    if (b) { focusInsight(b.dataset.id); scrollToMap(); }
  });

  const midOf = (i) => (i.a && i.b ? [(i.a[0] + i.b[0]) / 2, (i.a[1] + i.b[1]) / 2] : i.a || i.b);

  function focusInsight(id) {
    const i = ins.data?.items.find((x) => x.id === id);
    if (!i) return;
    ins.sel = id;
    renderInsights();
    if (!m.map) return;
    highlight(i.road_id);
    if (i.a && i.b) {
      const b = new kakao.maps.LatLngBounds();
      b.extend(new kakao.maps.LatLng(...i.a)); b.extend(new kakao.maps.LatLng(...i.b));
      m.map.setBounds(b, 120, 120, 120, 120);
    } else if (midOf(i)) { m.map.setLevel(8); m.map.panTo(new kakao.maps.LatLng(...midOf(i))); }
    const p = midOf(i);
    if (p) {
      m.hover.setContent(`<div class="map-tip ins-tip">${insightCard(i, true)}</div>`);
      m.hover.setPosition(new kakao.maps.LatLng(...p)); m.hover.setMap(m.map);
    }
  }

  // 지도: 평소와 다른 정체·번지는 정체만 표시
  function drawInsightPins() {
    if (!m.map || !ins.data) return;
    m.insPins.forEach((o) => o.setMap(null));
    m.insPins = [];
    for (const i of ins.data.items) {
      if (i.kind !== 'anomaly' && i.spread?.state !== 'spreading') continue;
      const p = midOf(i);
      if (!p) continue;
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `ins-pin ${i.kind === 'anomaly' ? 'a' : 's'}`;
      el.textContent = `${i.road.replace(/고속도로.*$/, '')} ${i.kind === 'anomaly' ? '이상' : '확산'}`;
      el.addEventListener('click', () => { showTab('insights'); focusInsight(i.id); scrollToPanel(); });
      m.insPins.push(new kakao.maps.CustomOverlay({ position: new kakao.maps.LatLng(...p), content: el, yAnchor: 1.2, zIndex: 25, map: m.map }));
    }
  }

  // 지난 시간 다시 보기
  const rp = { points: [], idx: 0, playing: false, timer: null, loading: null };
  const rpEl = (id) => document.getElementById(id);

  async function openReplay() {
    let d;
    try { d = await getJSON('/api/timeline?hours=48'); } catch { return; }
    rp.points = d.points;
    if (rp.points.length < 2) { message('다시 볼 자료가 아직 부족함 (수집 시작 후 몇 시간 필요)'); setTimeout(() => message(''), 4000); return; }
    document.querySelector('.rp-body').hidden = false;
    rpEl('rpOpen').hidden = true;
    const r = rpEl('rpRange');
    r.max = String(rp.points.length - 1);
    r.value = r.max;
    rp.idx = rp.points.length - 1;
    drawSpark();
    label();
  }

  // 시간축 뒤에 전체 정체 길이 추이 (정체 + 지체의 절반)
  function drawSpark() {
    const svg = rpEl('rpSpark');
    const w = 1000, h = 40, n = rp.points.length;
    const val = (p) => p.cong_km + p.slow_km * 0.5;
    const max = Math.max(1, ...rp.points.map(val));
    const pts = rp.points.map((p, i) => `${(i / (n - 1)) * w},${h - (val(p) / max) * (h - 4)}`);
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.innerHTML = `<path d="M0,${h} L${pts.join(' L')} L${w},${h} Z" fill="rgba(219,52,52,.18)" stroke="#db3434" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`;
    // 날짜·시각 눈금 (6시간마다)
    const first = rp.points[0].ts, last = rp.points[n - 1].ts;
    const ticks = [];
    for (let t = Math.ceil((first + 9 * 3600) / 21600) * 21600 - 9 * 3600; t < last; t += 21600) {
      const d = new Date((t + 9 * 3600) * 1000);
      ticks.push(`<span style="left:${((t - first) / (last - first)) * 100}%">${d.getUTCHours() === 0 ? `${d.getUTCMonth() + 1}/${d.getUTCDate()}` : `${d.getUTCHours()}시`}</span>`);
    }
    rpEl('rpAxis').innerHTML = ticks.join('');
  }

  function label() {
    const p = rp.points[rp.idx];
    const isNow = rp.idx === rp.points.length - 1;
    rpEl('rpTime').textContent = isNow ? '지금' : `${fullTime(p.ts)} · 정체 ${km(p.cong_km)}`;
  }

  // 기준 시각을 바꾸고 화면 전체를 다시 불러온다 (지도·이상 정체·도로 현황)
  async function go(idx) {
    rp.idx = Math.max(0, Math.min(rp.points.length - 1, idx));
    rpEl('rpRange').value = String(rp.idx);
    const isNow = rp.idx === rp.points.length - 1;
    state.at = isNow ? null : rp.points[rp.idx].ts;
    document.body.classList.toggle('replaying', !!state.at);
    label();
    const job = loadOverview();
    rp.loading = job;
    await job;
  }

  let rpDeb;
  rpEl('rpOpen').addEventListener('click', openReplay);
  rpEl('rpRange').addEventListener('input', () => {
    stopPlay();
    rp.idx = Number(rpEl('rpRange').value); label();
    clearTimeout(rpDeb); rpDeb = setTimeout(() => go(rp.idx), 250);
  });
  function stopPlay() { rp.playing = false; clearTimeout(rp.timer); rpEl('rpPlay').textContent = '재생'; }
  async function step() {
    if (!rp.playing) return;
    if (rp.idx >= rp.points.length - 1) { stopPlay(); return; }
    await go(rp.idx + 1);
    rp.timer = setTimeout(step, 700);
  }
  rpEl('rpPlay').addEventListener('click', () => {
    if (rp.playing) { stopPlay(); return; }
    rp.playing = true; rpEl('rpPlay').textContent = '멈춤';
    if (rp.idx >= rp.points.length - 1) rp.idx = Math.max(0, rp.points.length - 37); // 끝에서 누르면 6시간 전부터
    step();
  });
  document.querySelector('.rp-quick').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-q]');
    if (!b || !rp.points.length) return;
    stopPlay();
    const val = (p) => p.cong_km + p.slow_km * 0.5;
    if (b.dataset.q === 'now') go(rp.points.length - 1);
    else if (b.dataset.q === 'peak') go(rp.points.reduce((bi, p, i) => (val(p) > val(rp.points[bi]) ? i : bi), 0));
    else {
      // 어제 17~20시 중 가장 막혔던 때
      const kst = (t) => new Date((t + 9 * 3600) * 1000);
      const today = kst(Date.now() / 1000).getUTCDate();
      let best = -1;
      rp.points.forEach((p, i) => {
        const d = kst(p.ts), hr = d.getUTCHours();
        if (d.getUTCDate() !== today && hr >= 17 && hr < 20 && (best < 0 || val(p) > val(rp.points[best]))) best = i;
      });
      go(best >= 0 ? best : 0);
    }
    showTab('insights');
  });
  rpEl('rpClose').addEventListener('click', () => {
    stopPlay();
    document.querySelector('.rp-body').hidden = true;
    rpEl('rpOpen').hidden = false;
    if (state.at) { state.at = null; document.body.classList.remove('replaying'); loadOverview(); }
  });

  // 구간 하나를 지도에서: 링크 ID 로 찾고, 없으면(반대 방향으로 그려진 경우) 지점 이름으로
  function focusLink(roadId, l) {
    if (!m.map || !l) return;
    highlight(roadId);
    const mine = m.segs.filter((s) => s.road.road_id === roadId);
    const hit = mine.find((s) => s.sg.id === l.id) || mine.find((s) => (s.sg.f === l.from && s.sg.t === l.to) || (s.sg.f === l.to && s.sg.t === l.from));
    if (!hit) { focusRoad(roadId, l.from); return; }
    const w = weight();
    hit.line.setOptions({ strokeWeight: w + 5, strokeOpacity: 1, zIndex: 40 });
    hit.casing?.setOptions({ strokeWeight: w + 9, zIndex: 39 });
    const b = new kakao.maps.LatLngBounds();
    for (const ll of pathOf(hit.sg)) b.extend(ll);
    m.map.setBounds(b, 90, 90, 90, 90);
    clearMarks('place');
    m.hover.setContent(`<div class="map-tip"><strong>${esc(l.from)} → ${esc(l.to)}</strong><br>${chip(l.grade)} ${l.spd != null ? `${l.spd}km/h` : ''}${l.usual_spd != null ? ` · 평소 ${l.usual_spd}km/h` : ''}</div>`);
    m.hover.setPosition(midOfSeg(hit.sg));
    m.hover.setMap(m.map);
  }

  window.mapApi = { focusLink, focusRoad, refresh: loadLayers, showInsights: () => drawInsightPins(), ready: false };
  loadInsights();
  boot();
})();
