// 데모(가짜) 데이터 — API 키 없이 화면 개발/발표 리허설용.
// 실제 도로·IC 이름을 쓰지만 속도 값은 출퇴근·주말 패턴을 흉내 낸 "합성 데이터"이며, 화면에 '데모' 표시가 붙는다.
const { ruleFor, gradeFromSpeed } = require('../rules');

const ROADS = [
  { id: 'D101', name: '경부고속도로', rank: '101', inbound: 'B', heat: 1.0, hot: [2, 4],
    nodes: ['한남IC', '서초IC', '양재IC', '판교JC', '신갈JC', '수원신갈IC', '기흥IC', '오산IC', '안성JC'] },
  { id: 'D102', name: '영동고속도로', rank: '101', inbound: 'A', heat: 0.85, hot: [3, 6],
    nodes: ['서창JC', '안산JC', '군포IC', '부곡IC', '북수원IC', '동수원IC', '신갈JC', '용인IC', '양지IC', '호법JC'] },
  { id: 'D103', name: '서해안고속도로', rank: '101', inbound: 'B', heat: 0.9, hot: [1],
    nodes: ['금천IC', '일직JC', '광명역IC', '매송IC', '비봉IC', '발안IC', '서평택JC'] },
  { id: 'D104', name: '수도권제1순환고속도로', rank: '101', inbound: 'A', heat: 0.8, hot: [2, 4],
    nodes: ['판교JC', '성남IC', '송파IC', '하남JC', '토평IC', '구리IC', '퇴계원IC', '의정부IC'] },
  { id: 'D105', name: '중부고속도로', rank: '101', inbound: 'B', heat: 0.75, hot: [0, 3],
    nodes: ['하남JC', '산곡JC', '경기광주JC', '곤지암IC', '서이천IC', '호법JC'] },
  { id: 'D201', name: '올림픽대로', rank: '102', inbound: 'A', heat: 1.05, hot: [2, 4],
    nodes: ['행주대교', '가양대교', '염창IC', '여의도', '반포대교', '잠실대교', '강일IC'] },
  { id: 'D202', name: '강변북로', rank: '102', inbound: 'B', heat: 1.0, hot: [1, 3],
    nodes: ['가양대교북단', '성산대교북단', '마포대교북단', '한남대교북단', '영동대교북단', '구리암사대교북단'] },
  { id: 'D203', name: '내부순환로', rank: '102', inbound: 'A', heat: 0.9, hot: [2],
    nodes: ['성산IC', '홍은IC', '정릉IC', '길음IC', '월곡IC', '마장IC', '성동JC'] },
];

// 결정적 의사난수 (같은 입력 → 같은 값)
function hash(...parts) {
  let h = 2166136261;
  for (const ch of parts.join('|')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 100000) / 100000;
}
const gauss = (x, mu, sd) => Math.exp(-((x - mu) ** 2) / (2 * sd * sd));

function linksOf(road) {
  const out = [];
  const n = road.nodes.length;
  for (let i = 0; i < n - 1; i++) {
    const len = 2500 + Math.round(hash(road.id, i, 'len') * 6000);
    out.push({ link_id: `${road.id}A${i}`, dir: 'A', seq: i, start_name: road.nodes[i], end_name: road.nodes[i + 1], length_m: len, idx: i });
    out.push({ link_id: `${road.id}B${i}`, dir: 'B', seq: n - 2 - i, start_name: road.nodes[i + 1], end_name: road.nodes[i], length_m: len, idx: i });
  }
  return out;
}

// 시각(초)·도로·방향·구간 위치 → 속도
function speedAt(road, link, tsSec) {
  const d = new Date((tsSec + 9 * 3600) * 1000); // KST
  const h = d.getUTCHours() + d.getUTCMinutes() / 60;
  const dow = d.getUTCDay(); // 0 일 ~ 6 토
  const inbound = link.dir === road.inbound;
  let demand;
  if (dow >= 1 && dow <= 5) {
    demand = gauss(h, 8, 0.9) * (inbound ? 1 : 0.45)
      + gauss(h, 18.6, 1.1) * (inbound ? 0.5 : 1)
      + gauss(h, 13, 2.5) * 0.25;
    if (dow === 5) demand += gauss(h, 17.5, 2) * 0.35 * (inbound ? 0.6 : 1); // 금요일 저녁
  } else if (dow === 6) {
    demand = gauss(h, 10.5, 1.8) * (inbound ? 0.4 : 1) + gauss(h, 16, 2) * 0.45;
  } else {
    demand = gauss(h, 11, 2) * 0.35 + gauss(h, 17.5, 1.7) * (inbound ? 1.05 : 0.4);
  }
  const bottleneck = Math.max(0.35, ...road.hot.map((p) => gauss(link.idx, p, 0.9)));
  const dayNoise = 0.85 + 0.3 * hash(road.id, link.dir, Math.floor(tsSec / 86400));
  const c = Math.min(1, Math.max(0, demand * bottleneck * road.heat * dayNoise));
  const ff = ruleFor(road.rank).freeFlow * (0.93 + 0.1 * hash(link.link_id, 'ff'));
  const jitter = (hash(link.link_id, Math.floor(tsSec / 300)) - 0.5) * 6;
  return Math.max(6, Math.round(ff * (1 - 0.88 * c ** 1.4) + jitter));
}

async function syncRoads() {
  return ROADS.map((r) => ({
    road_id: `demo:${r.id}`, source: 'demo', route_id: r.id, name: r.name, rank: r.rank,
    links: linksOf(r).map(({ idx, ...l }) => l),
  }));
}

function trafficAt(tsSec) {
  const rows = [];
  for (const r of ROADS) {
    for (const l of linksOf(r)) {
      const spd = speedAt(r, l, tsSec);
      rows.push({
        road_id: `demo:${r.id}`, link_id: l.link_id, dir: l.dir, seq: l.seq,
        spd, vol: Math.round(spd * 12 + hash(l.link_id, tsSec) * 80), grade: gradeFromSpeed(spd, r.rank),
      });
    }
  }
  return rows;
}

async function fetchTraffic() {
  return trafficAt(Math.floor(Date.now() / 1000));
}

module.exports = { name: 'demo', label: '데모 데이터', syncRoads, fetchTraffic, trafficAt, enabled: () => true };
