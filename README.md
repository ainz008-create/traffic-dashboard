# 수도권 고속도로 정체 분석

서울·경기 고속도로와 도시고속도로의 **실시간 정체 상황**을 5분마다 수집해서 보여주고,
쌓인 데이터로 **평소와 비교**하고 **앞으로 3시간 통행시간을 예측**하는 웹서비스입니다.
(지능사물인터넷 기말프로젝트)

## 주요 기능

| 화면 | 내용 |
|---|---|
| 전체 요약 | 정체·지체 구간 총길이, 평균 통행속도, 가장 막히는 도로, **평소 이 시간 대비 증감** |
| 도로별 정체 순위 | 정체 지수(0~100)로 정렬, 고속도로/도시고속도로 필터 |
| 검색 (상단) | 도로명("경부", 공백 무시) 또는 IC·JC 이름("판교JC")으로 찾기 → "검색한 지점" 카드에 그 지점에서 나가고 들어오는 구간의 지금 상태 |
| 구간 상태 | 경기도 자료: 원활·지체·정체 길이 구성 막대 + 노드로 이어 붙인 막히는 구간 목록 / 데모·서울 자료: 방향별 구간 띠 |
| 평균 속도 차트 | 최근 24시간 실측, 같은 요일유형의 평소 패턴, 3시간 예측, 지체·정체 기준선 |
| 언제 출발할까? | 지금 / 30분 / 60분 / 90분 / 120분 뒤 출발 시 예상 통행시간 비교와 추천 |
| 지금 막히는 구간 | 연속된 지체·정체 링크를 "OO IC → OO JC 6.4km" 구간으로 묶어 표시 |

### 경기도 자료의 특징과 처리
- 구간정보 API 의 방향(`routeWay`)·순서(`routeSeq`)가 대부분 비어 있고 응답이 수십 초 걸려서 쓰지 않음
- "도로별 소통정보"에는 본선 외에 IC 주변 연결로·일반도로 링크도 섞여 있음 → 시작·끝 이름이 같은 IC 안쪽 연결로는 제외
- 이름 없는 노드는 API 가 "없음"으로 줌 → 이웃 링크 이름으로 대신하거나 "이름 없는 지점"
- 막히는 구간은 **앞 링크의 종료 노드 ID = 다음 링크의 시작 노드 ID** 로 이어 붙여 만들고, 0.5km 미만은 생략
- 링크 길이 = 속도 × 통행시간 (spd km/h × trvlTime 초 ÷ 3.6)

### 분석·예측 방법 (지능 요소)
- **정체 지수** = (정체 km + 0.5 × 지체 km) ÷ 관측 km × 100
- **평균 속도**는 거리 가중(구간 길이 ÷ 통행시간 합) 방식이라 짧은 구간이 결과를 왜곡하지 않음
- **평소 패턴**: 지난 28일 중 같은 요일유형(평일/토/일)의 15분 단위 평균 통행시간
- **예측(평균 속도)**: `예측(t+h) = 평소(t+h) × (1 + (지금/평소(t) − 1) × 0.5^(h/60분))`
  → "지금 평소보다 얼마나 느린지"가 1시간마다 절반씩 평소 쪽으로 돌아간다고 가정.
  같은 요일유형 데이터가 2일치 미만이면 최근 45분 추세를 감쇠시켜 연장

## 지도앱 (카카오맵)

- 화면: 왼쪽 패널(길찾기 / 도로 현황 / 사고·공사) + 오른쪽 카카오 지도.
- 정체 색: 각 구간의 시작·끝 IC·JC 좌표를 카카오 장소 검색으로 한 번 찾아 `node_geo` 표에 저장하고(수집 때마다 조금씩), 두 점을 이은 선을 상태 색으로 그린다 (`/api/map`).
- 길찾기: 출발·도착은 주소·장소·IC 이름 아무거나. 카카오모빌리티 자동차 길찾기로 경로와 대안을 받고,
  지나는 고속도로에 이 사이트의 정체·사고 정보와 속도 예측(출발 시각별 예상 소요)을 붙인다 (`/api/directions`).
- 필요한 설정: `.env` 의 `KAKAO_JS_KEY`(지도), `KAKAO_REST_KEY`(장소 검색·길찾기). JavaScript 키에는 사이트 주소를 JavaScript SDK 도메인으로 등록해야 지도가 뜬다.

## 경로 비교 · 비슷한 말 검색

- 경로: 각 구간을 "시작 지점 → 끝 지점" 방향 간선으로, 이름이 같은 지점(예: 신갈JC)을 도로 사이 연결점으로 보고 도로망을 만든다.
  지금 속도로 계산한 통행시간 + 도로를 갈아탈 때 2분을 비용으로 최단 경로를 찾고(다익스트라),
  찾은 경로의 비용을 높여 다시 찾는 방식으로 많이 겹치지 않는 대안을 최대 3개 보여준다 (`src/route.js`, `/api/route?from=&to=`).
- 검색: 띄어쓰기, 초성(ㄱㅂ), 자모 단위 오타, 나들목=IC·분기점=JC·요금소=TG, "고속도로"·"선" 생략을 허용한다 (`src/fuzzy.js`).

## 구조

```
[경기도교통정보센터 API] ─┐
[서울시 TOPIS API (선택)] ─┼─▶ 수집기 (5분) ─▶ SQLite ─▶ 분석·예측 ─▶ JSON API ─▶ 웹페이지
                           │    src/collector.js   data/traffic.db   src/analysis.js  src/server.js  public/
```

- **설치할 패키지가 없습니다.** Node.js 22.13 이상의 내장 기능(`fetch`, `node:sqlite`, `http`)만 사용
- 웹서버와 수집기가 하나의 프로세스로 돌아가서 EC2 한 대에 올리기 쉬움

```
src/
  config.js            .env 읽기
  sources/gyeonggi.js  경기도 API (도로 목록 → 구간정보 → 소통정보)
  sources/seoul.js     서울시 API (선택, data/seoul-links.json 필요)
  sources/demo.js      데모용 합성 데이터
  collector.js         수집·저장·도로별 집계
  analysis.js          개요/상세/평소 패턴/예측/출발 추천
  rules.js             원활·지체·정체 판정 기준
  db.js                SQLite 스키마
  server.js            웹서버 + API
public/                index.html, style.css, app.js (차트는 SVG 직접 그림)
scripts/               seed-demo.js, check-api.js, collect-once.js, seoul-links.js
deploy/traffic.service systemd 자동 실행 설정
```

### API
| 경로 | 설명 |
|---|---|
| `GET /api/overview` | 전체 요약, 도로 순위, 정체 구간 |
| `GET /api/road?id=gg:0010` | 도로 상세 (방향별 구간, 24시간 추이, 평소, 예측, 출발 추천) |
| `GET /api/search?q=판교` | 도로명·IC·JC 검색 |
| `GET /api/place?road=gg:...&node=판교JC` | 지점을 지나는 구간들의 현재 상태 |
| `GET /api/status` | 수집기 상태, 마지막 수집 시각, 오류 |

## 내 컴퓨터에서 실행하기

Node.js 22.13 이상이 필요합니다 (`node -v` 로 확인).

```bash
cp .env.example .env      # 키 입력 (아래 참고)
npm run check-api         # API 키가 동작하는지 확인
npm start                 # http://localhost:3000
```

키 없이 화면만 보고 싶으면 `npm run demo` (지난 15일치 합성 데이터를 만들고 '데모 데이터' 표시와 함께 실행).

## .env 설정
| 키 | 설명 |
|---|---|
| `GG_API_KEY` | 경기도교통정보센터 통합 공개키 **(필수)** |
| `GG_ROAD_RANKS` | 수집할 도로 등급. 기본 `101,102` (고속도로, 도시고속도로) |
| `GG_ROAD_FILTER` | 특정 도로만: 예) `경부,영동,서해안,수도권제1순환,중부` |
| `SEOUL_TRAFFIC_KEY`, `SEOUL_LINKINFO_KEY` | 서울시 실시간 도로소통정보 / 링크정보 키 (선택) |
| `COLLECT_INTERVAL_MIN` | 수집 주기(분), 기본 5 |
| `PORT` | 웹서버 포트, 기본 3000 |

주의: `.env` 는 `.gitignore` 에 들어 있어 GitHub 에 올라가지 않습니다. **키를 코드에 직접 쓰지 마세요.**

### 서울 데이터 켜기
서울시 실시간 API는 링크 ID를 하나씩 넣어 조회하는 방식이라, 어떤 링크를 수집할지 목록이 필요합니다.
`.env` 에 서울 키 4개(실시간 도로소통정보, 링크정보, 도로정보, 도로별 링크정보)를 넣고

```bash
npm run seoul-links
```

를 실행하면 도시고속도로(올림픽대로, 강변북로, 내부순환로 등)의 방향별 링크 목록이 `data/seoul-links.json` 으로 만들어지고,
서버를 다시 시작하면 서울 수집이 켜집니다 (호출량이 많아 기본 10분 주기). 수집할 도로는 `SEOUL_ROAD_NAMES` 로 조정합니다.

## AWS EC2 에 배포하기 (Ubuntu)

1. EC2 인스턴스 생성 (Ubuntu 24.04, t2.micro/t3.micro). 보안그룹 인바운드에 **TCP 3000**(또는 80) 추가
2. 접속 후 Node.js 22 설치
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt-get install -y nodejs git
   node -v   # v22.13 이상인지 확인
   ```
3. 코드 받기와 설정
   ```bash
   git clone https://github.com/<내아이디>/traffic-dashboard.git
   cd traffic-dashboard
   cp .env.example .env && nano .env     # GG_API_KEY 입력 (80번으로 열려면 PORT=80)
   npm run check-api
   ```
4. 자동 실행 등록 (재부팅·오류 시 자동 재시작)
   ```bash
   sudo cp deploy/traffic.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now traffic
   journalctl -u traffic -f      # 로그 확인
   ```
5. 브라우저에서 `http://<EC2 퍼블릭 IP>:3000` 접속

> 평가일(12/18)까지 IP가 바뀌지 않도록 **탄력적 IP(Elastic IP)** 를 붙여두는 걸 권장합니다.
> 예측 기능은 평일 데이터가 2일 이상 쌓여야 "평소 패턴" 방식으로 바뀌므로 **가능한 한 빨리 배포해서 수집을 시작**하세요.

## 전국 확장 (한국도로공사, 선택)

`.env` 에 `EX_API_KEY`(data.ex.co.kr 인증키)를 넣으면 고속도로는 한국도로공사 실시간 콘존 소통정보로 전국을 10분마다 수집하고,
경기도 API 는 수도권 도시고속도로만 5분마다 수집한다. 돌발상황(사고·공사)은 15분마다 받는다. 확인: `npm run check-ex`.

- 콘존 ID(예: `0010CZE010`)에 노선·방향·순번이 들어 있어 방향별 구간 띠를 그린다. 구간 이름은 콘존 이름("구서IC-영락IC")을 쓴다.
- 한 콘존에 검지기가 여러 개면 평균을 낸다. 길이는 속도 × 통행시간으로 계산한다.

## 전국 확장 (ITS 국가교통정보센터, 대안)

AWS 에서는 ITS 서버 접속이 막혀 있어 기본으로 쓰지 않는다 (도로공사 키가 있으면 ITS 는 꺼짐).

`.env` 에 `ITS_API_KEY` 를 넣으면 고속도로는 ITS 교통소통정보로 전국을 수집하고, 경기도 API 는 수도권 도시고속도로만 5분마다 수집한다.

- 월 호출 한도(1000건)를 지키기 위해 호출할 때마다 횟수를 DB 에 기록하고, 남은 횟수 ÷ 남은 시간으로 간격을 정한다.
  소통정보와 돌발상황을 2:1 로 나누며 최소 간격은 30분 / 60분. 사용량은 `/api/status` 의 `its` 항목이나 `npm run check-its -- budget` 으로 확인.
- `ITS_SPREAD_UNTIL` 시각까지 남은 호출을 나눠 쓰고, 그 뒤에는 월말까지 나눠 쓴다. `ITS_RESERVE` 만큼은 남겨 둔다.
- ITS 응답에는 지점 이름이 없어서 표준노드링크(국가교통정보센터 배포)로 붙인다.
  zip 을 `nodelink/` 에 풀고 `npm run build-nodelink` 를 실행하면 `data/nodelink-ex.json` 이 생긴다(이 파일만 커밋).
- 돌발상황(사고·공사)은 메인 화면 하단과 도로 상세에 표시된다.

## 데이터 출처
- 경기도교통정보센터 OPEN API (openapigits.gg.go.kr)
- 서울특별시 TOPIS OPEN API (data.seoul.go.kr)
