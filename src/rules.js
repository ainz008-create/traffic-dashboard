// 도로 등급별 속도 기준

const RULES = {
  '101': { name: '고속도로', freeFlow: 100, slow: 70, jam: 40 },
  '102': { name: '도시고속도로', freeFlow: 80, slow: 60, jam: 30 },
  default: { name: '기타', freeFlow: 60, slow: 40, jam: 20 },
};

const ruleFor = (rank) => RULES[String(rank)] || RULES.default;

function gradeFromSpeed(spd, rank) {
  if (spd == null || !Number.isFinite(spd) || spd <= 0) return 0;
  const r = ruleFor(rank);
  if (spd < r.jam) return 3;
  if (spd < r.slow) return 2;
  return 1;
}

const GRADE_LABEL = { 0: '정보없음', 1: '원활', 2: '지체', 3: '정체' };

// 지점 이름 정리: API 가 이름 없는 노드에 "없음"을 넣어 준다
const cleanName = (n) => {
  const v = (n ?? '').toString().trim();
  return v && v !== '없음' && v !== '-' ? v : null;
};

// IC 내부 연결로(시작=끝 이름) 제외
const isRampLink = (l) => {
  const a = cleanName(l.start_name), b = cleanName(l.end_name);
  return !!a && a === b;
};

// 방향·순서가 의미 있는 자료인지 (경기도 자료는 아님 → 노드 연결로 구간을 잇는다)
// 경기도·ITS 자료는 링크 순서가 없어서 지점(노드) 연결로 구간을 묶는다
const isOrderedSource = (source) => source !== 'gg' && source !== 'its';

module.exports = { RULES, ruleFor, gradeFromSpeed, GRADE_LABEL, cleanName, isRampLink, isOrderedSource };
