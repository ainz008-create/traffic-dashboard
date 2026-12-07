// 요일 x 시간 패턴: 히트맵(정체 지수) + 선택한 요일의 시간대별 평균 속도·교통량
// app.js 의 $, esc, fmt, showTip, hideTip, getJSON 사용
const Pattern = (() => {
  const DAYS = ['월', '화', '수', '목', '금', '토', '일'];
  // 정체 지수 0~100, 한 가지 색(빨강) 밝음→어두움
  const STEPS = [[5, '#fdecea'], [15, '#f8c9c4'], [30, '#f19d95'], [45, '#e3675e'], [60, '#c93a31'], [101, '#97211b']];
  const colorOf = (v) => STEPS.find(([max]) => v < max)[1];
  const todayIdx = () => (new Date(Date.now() + 9 * 3600e3).getUTCDay() + 6) % 7;
  const dateLabel = (ts) => { const d = new Date((ts + 9 * 3600) * 1000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };

  // 도로·방향 고르기 (도로 현황 탭용)
  function picker(el, road, dir, points, from, to) {
    const roads = state.overview?.roads || [];
    if (!roads.length) return null;
    const cur = roads.find((r) => r.road_id === road) || roads[0];
    const dirs = cur.dirs || [];
    const d = dirs.find((x) => x.dir === dir) ? dir : dirs[0]?.dir || '';
    const sorted = [...roads].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    const html = `<div class="pt-pick">
      <select class="pt-road" aria-label="도로">${sorted.map((r) => `<option value="${esc(r.road_id)}" ${r.road_id === cur.road_id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
      ${dirs.length > 1 ? `<select class="pt-dir" aria-label="방향">${dirs.map((x) => `<option value="${esc(x.dir)}" ${x.dir === d ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>` : ''}
      ${points?.length > 1 ? `<div class="pt-sec"><span>구간</span>
        <select class="pt-from" aria-label="구간 시작">${points.map((p, i) => `<option value="${esc(p.link_id)}" ${(from ? p.link_id === from : i === 0) ? 'selected' : ''}>${esc(p.from || '이름 없음')}</option>`).join('')}</select>
        <span>→</span>
        <select class="pt-to" aria-label="구간 끝">${points.map((p, i) => `<option value="${esc(p.link_id)}" ${(to ? p.link_id === to : i === points.length - 1) ? 'selected' : ''}>${esc(p.to || '이름 없음')}</option>`).join('')}</select>
      </div>` : ''}
    </div>`;
    return { html, road: cur.road_id, dir: dirs.length > 1 ? d : '', name: cur.name };
  }

  async function mount(el, { road = '', dir = '', from = '', to = '', title = '', pick = false, compact = false } = {}) {
    let pk = null, section = !pick && !!(from && to);
    if (pick) {
      pk = picker(el, road, dir);
      if (!pk) { el.innerHTML = '<p class="muted">도로 목록을 불러오는 중…</p>'; return; }
      road = pk.road; dir = pk.dir;
      // 방향이 있는 도로는 구간(시작~끝 IC)도 고를 수 있게
      if (dir) {
        let points = [];
        try { points = await getJSON(`/api/pattern/points?road=${encodeURIComponent(road)}&dir=${encodeURIComponent(dir)}`); } catch { /* 구간 선택 없이 */ }
        pk = picker(el, road, dir, points, from, to);
        section = !!(from && to && points.length && (from !== points[0].link_id || to !== points[points.length - 1].link_id));
      }
    }
    el.innerHTML = `${title ? `<h2>${esc(title)}</h2>` : ''}${pk ? pk.html : ''}<p class="muted">패턴 불러오는 중…</p>`;
    if (pk) {
      const v = (c) => el.querySelector(c)?.value || '';
      el.querySelector('.pt-road').addEventListener('change', () => mount(el, { road: v('.pt-road'), title, pick }));
      el.querySelector('.pt-dir')?.addEventListener('change', () => mount(el, { road: v('.pt-road'), dir: v('.pt-dir'), title, pick }));
      const sec = () => mount(el, { road: v('.pt-road'), dir: v('.pt-dir'), from: v('.pt-from'), to: v('.pt-to'), title, pick });
      el.querySelector('.pt-from')?.addEventListener('change', sec);
      el.querySelector('.pt-to')?.addEventListener('change', sec);
    }
    let d;
    try { d = await getJSON(`/api/pattern?road=${encodeURIComponent(road)}&dir=${encodeURIComponent(dir)}${section ? `&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}` : ''}`); }
    catch { el.innerHTML = '<p class="muted">패턴을 불러오지 못함</p>'; return; }
    const st = { d, day: todayIdx() };
    const keep = pk ? el.querySelector('.pt-pick') : null;
    el.innerHTML = `
      ${title ? `<h2>${esc(title)}</h2>` : ''}
      <div class="pt-pick-slot"></div>
      <p class="pt-note">${compact ? `이 구간의 요일·시간대별 정체 지수 (자료 ${d.days}일치${d.days < 14 ? ', 쌓일수록 정확해짐' : ''}). 요일을 누르면 시간대별 그래프.`
        : `최근 4주 요일·시간대별 평균 정체 지수. 자료 ${d.days}일치${d.days < 14 ? ' (요일당 1~2일이라 아직 얕음, 쌓일수록 정확해짐)' : ''}. 요일을 누르면 시간대별 그래프.`}</p>
      <div class="pt-heat"></div>
      <div class="pt-legend">${[['0', STEPS[0][1]], ['15', STEPS[1][1]], ['30', STEPS[2][1]], ['45', STEPS[3][1]], ['60', STEPS[4][1]], ['60+', STEPS[5][1]]]
        .map(([l, c]) => `<span><i style="background:${c}"></i>${l}</span>`).join('')}<span><i class="none"></i>자료 없음</span><span class="muted">정체 지수 (정체 km + 지체 km × 0.5) ÷ 관측 km × 100</span></div>
      <div class="pt-day"></div>`;
    if (keep) el.querySelector('.pt-pick-slot').replaceWith(keep); else el.querySelector('.pt-pick-slot').remove();
    const draw = () => { heat(el.querySelector('.pt-heat'), st, draw); day(el.querySelector('.pt-day'), st); };
    draw();
  }

  function heat(box, st, redraw) {
    const W = Math.max(300, box.clientWidth || 400), L = 22, T = 16, cw = (W - L) / 24, ch = 20, H = T + ch * 7 + 2;
    const cells = [];
    st.d.grid.forEach((row, r) => row.forEach((c, h) => {
      const x = L + h * cw, y = T + r * ch;
      cells.push(c
        ? `<rect x="${x + 0.5}" y="${y + 0.5}" width="${cw - 1}" height="${ch - 1}" rx="2" fill="${colorOf(c.idx)}" data-r="${r}" data-h="${h}"/>`
        : `<rect x="${x + 0.5}" y="${y + 0.5}" width="${cw - 1}" height="${ch - 1}" rx="2" fill="url(#ptHatch)" data-r="${r}" data-h="${h}"/>`);
    }));
    const hours = [0, 3, 6, 9, 12, 15, 18, 21].map((h) => `<text x="${L + h * cw + 1}" y="11" class="ax">${h}시</text>`).join('');
    const days = DAYS.map((n, r) => `<text x="0" y="${T + r * ch + 14}" class="ax ${r === st.day ? 'on' : ''}" data-r="${r}">${n}</text>`).join('');
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="요일·시간대별 정체 지수">
      <defs><pattern id="ptHatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="var(--panel)"/><line x1="0" y1="0" x2="0" y2="5" stroke="var(--line)" stroke-width="2"/></pattern></defs>
      ${hours}${days}${cells.join('')}
      <rect x="${L - 1}" y="${T + st.day * ch}" width="${W - L + 1}" height="${ch}" fill="none" stroke="var(--ink)" stroke-width="1.5" rx="3"/>
    </svg>`;
    const svg = box.querySelector('svg');
    svg.addEventListener('mousemove', (e) => {
      const t = e.target.closest('rect[data-r]');
      if (!t) { hideTip(); return; }
      const r = +t.dataset.r, h = +t.dataset.h, c = st.d.grid[r][h];
      showTip(`<strong>${DAYS[r]}요일 ${h}시</strong>${c
        ? `<div class="row"><span>정체 지수</span><b>${c.idx}</b></div><div class="row"><span>평균 속도</span><b>${fmt(c.spd)}km/h</b></div><div class="row"><span>교통량(상대)</span><b>${c.vol}</b></div><div class="row"><span>평균 낸 날</span><b>${c.days}일</b></div>`
        : '<div>자료 없음</div>'}`, e.clientX, e.clientY);
    });
    svg.addEventListener('mouseleave', hideTip);
    svg.addEventListener('click', (e) => {
      const t = e.target.closest('[data-r]');
      if (!t) return;
      st.day = +t.dataset.r; hideTip(); redraw();
    });
  }

  // 선택한 요일: 평균 vs 가장 최근 그 요일, 평균 속도와 교통량을 따로 (축 하나씩)
  function day(box, st) {
    const avg = st.d.grid[st.day];
    // 그 요일 자료가 하루뿐이면 평균 = 최근이라 최근 선은 생략
    const rec = avg.some((c) => c && c.days > 1) ? st.d.recent[st.day] : null;
    const known = avg.filter(Boolean);
    if (!known.length) { box.innerHTML = `<p class="muted">${DAYS[st.day]}요일 자료 없음</p>`; return; }
    const worst = known.reduce((a, c) => (c.idx > a.idx ? c : a), known[0]);
    const worstH = avg.indexOf(worst);
    const recLabel = rec ? `최근 ${dateLabel(rec.date)}` : null;
    box.innerHTML = `
      <h3>${DAYS[st.day]}요일 시간대별</h3>
      <p class="pt-sum">${worst.idx >= 5 ? `가장 막히는 시간 <strong>${worstH}시</strong> (정체 지수 ${worst.idx}, 평균 ${fmt(worst.spd)}km/h)` : '하루 종일 대체로 원활'}</p>
      <div class="pt-legend2"><span><i class="ln"></i>${DAYS[st.day]}요일 평균</span>${recLabel ? `<span><i class="ln recent"></i>${recLabel}</span>` : ''}</div>
      <div class="pt-chart" data-k="spd"></div>
      <div class="pt-chart" data-k="vol"></div>
      <details class="pt-table"><summary>표로 보기</summary><div class="table-wrap"><table class="table"><thead><tr><th>시</th><th class="num">정체 지수</th><th class="num">평균 속도</th><th class="num">교통량</th>${rec ? `<th class="num">${recLabel} 속도</th>` : ''}</tr></thead>
        <tbody>${avg.map((c, h) => `<tr><td>${h}시</td><td class="num">${c ? c.idx : '–'}</td><td class="num">${c ? `${fmt(c.spd)}km/h` : '–'}</td><td class="num">${c ? c.vol : '–'}</td>${rec ? `<td class="num">${rec.hours[h] ? `${fmt(rec.hours[h].spd)}km/h` : '–'}</td>` : ''}</tr>`).join('')}</tbody></table></div></details>`;
    box.querySelectorAll('.pt-chart').forEach((c) => line(c, c.dataset.k, avg, rec?.hours, st, recLabel));
  }

  function line(box, k, avg, recent, st, recLabel) {
    const W = Math.max(300, box.clientWidth || 400), H = 120, m = { l: 40, r: 8, t: 18, b: 18 };
    const title = k === 'spd' ? '평균 속도 (km/h)' : '교통량 (상대값, 최대 = 100)';
    const vals = [...avg, ...(recent || [])].filter(Boolean).map((c) => c[k]).filter((v) => v != null);
    const y1 = k === 'vol' ? 100 : Math.max(40, Math.ceil(Math.max(...vals) / 20) * 20);
    const sx = (h) => m.l + (h / 23) * (W - m.l - m.r), sy = (v) => m.t + (1 - v / y1) * (H - m.t - m.b);
    const path = (arr) => {
      let d = '', pen = false;
      arr.forEach((c, h) => { if (c && c[k] != null) { d += `${pen ? 'L' : 'M'}${sx(h).toFixed(1)},${sy(c[k]).toFixed(1)}`; pen = true; } else pen = false; });
      return d;
    };
    const grid = [0, y1 / 2, y1].map((v) => `<line x1="${m.l}" x2="${W - m.r}" y1="${sy(v)}" y2="${sy(v)}" class="gl"/><text x="${m.l - 5}" y="${sy(v) + 4}" class="ax" text-anchor="end">${fmt(v)}</text>`).join('');
    const xs = [0, 6, 12, 18, 23].map((h) => `<text x="${sx(h)}" y="${H - 4}" class="ax" text-anchor="middle">${h}시</text>`).join('');
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${title}">
      <text x="${m.l}" y="11" class="ttl">${title}</text>${grid}${xs}
      ${recent ? `<path d="${path(recent)}" class="ln-recent"/>` : ''}
      <path d="${path(avg)}" class="ln-avg"/>
      <line class="cross" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" visibility="hidden"/>
      <rect x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent" class="hit"/>
    </svg>`;
    const svg = box.querySelector('svg'), cross = svg.querySelector('.cross');
    svg.querySelector('.hit').addEventListener('mousemove', (e) => {
      const r = svg.getBoundingClientRect();
      const h = Math.max(0, Math.min(23, Math.round(((e.clientX - r.left) * (W / r.width) - m.l) / (W - m.l - m.r) * 23)));
      cross.setAttribute('x1', sx(h)); cross.setAttribute('x2', sx(h)); cross.setAttribute('visibility', 'visible');
      const unit = k === 'spd' ? 'km/h' : '';
      const a = avg[h]?.[k], b = recent?.[h]?.[k];
      showTip(`<strong>${DAYS[st.day]}요일 ${h}시</strong><div class="row"><span>평균</span><b>${a != null ? `${fmt(a)}${unit}` : '–'}</b></div>${recent ? `<div class="row"><span>${recLabel}</span><b>${b != null ? `${fmt(b)}${unit}` : '–'}</b></div>` : ''}`, e.clientX, e.clientY);
    });
    svg.querySelector('.hit').addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); hideTip(); });
  }

  return { mount };
})();
