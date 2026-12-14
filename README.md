# 로드레이더

고속도로 이상 정체 탐지 사이트. 지능사물인터넷 기말프로젝트.

http://43.200.90.206/

## 하는 일

한국도로공사 전국 고속도로 소통정보(10분마다)와 경기도 도시고속도로 소통정보(5분마다),
도로공사 돌발상황(15분마다)을 서버에서 계속 받아서 SQLite에 쌓는다.

쌓인 자료로 구간(IC~IC)마다 같은 요일, 같은 시간대의 평소 속도를 구하고
지금 속도와 비교해서 평소와 다른 정체를 찾는다.

- 이상 정체: 지금 속도가 평소의 65% 이하. 평소에도 느린 곳은 상습 정체로 따로 표시
- 원인: 같은 도로 사고/공사 중 구간 이름이 들어있거나 3km 안에 있는 것
- 확산: 20분쯤 전과 비교해서 정체 꼬리가 뒤로 밀려온 속도
- 해소 시각: 평소와의 차이가 1시간마다 절반으로 준다고 보고 계산
- 길찾기: 카카오 길찾기 경로에 정체 정보를 붙이고, 앞 정체가 안 풀릴 것 같으면 휴게소에서 쉬었다 가는 경우를 계산
- 요일x시간 패턴: 구간별로 월~일, 0~23시 평균
- 다시 보기: 최근 48시간 재생

평소 속도는 최근 4주, 이틀 이상 자료가 있어야 계산된다.

## 실행

Node.js 22.13 이상 필요. 설치할 패키지 없음 (fetch, http, node:sqlite만 씀).

    cp .env.example .env
    (키 입력)
    npm run check-ex
    npm start

키 없이 보려면 npm run demo (가짜 데이터).

.env에 넣는 키

- EX_API_KEY: 한국도로공사 data.ex.co.kr
- GG_API_KEY: 경기도교통정보센터
- KAKAO_JS_KEY, KAKAO_REST_KEY: 카카오 지도, 장소 검색, 길찾기. JS 키는 사이트 주소를 도메인으로 등록해야 함

.env는 gitignore에 있어서 안 올라감.

## 서버

AWS EC2 (Ubuntu, t3.micro, 서울). deploy/traffic.service로 systemd에 등록해서 돌린다.

    sudo cp deploy/traffic.service /etc/systemd/system/
    sudo systemctl daemon-reload
    sudo systemctl enable --now traffic
    journalctl -u traffic -f

## 파일

    src/server.js        웹서버, API
    src/collector.js     수집
    src/sources/         API별 수집 코드 (ex 도로공사, gyeonggi 경기도, its/seoul은 지금 안 씀)
    src/db.js            DB 테이블
    src/analysis.js      도로/구간 상태, 평소 속도, 패턴
    src/insights.js      이상 정체, 확산, 해소 예측
    src/mapdata.js       지도 구간, 길찾기
    src/kakao.js         카카오 API
    src/fuzzy.js         검색 (띄어쓰기, 초성, 오타)
    public/              화면 (index.html, app.js, map.js, pattern.js)

## 참고

처음엔 ITS 국가교통정보센터 API를 쓰려고 했는데 AWS에서 접속이 막혀서 도로공사 API로 바꿈.

데이터: 한국도로공사 고속도로 공공데이터, 경기도교통정보센터, 카카오
