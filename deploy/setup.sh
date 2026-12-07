#!/usr/bin/env bash
# 서버(Ubuntu) 한 번에 설치하기
#   git clone https://github.com/<아이디>/traffic-dashboard.git && bash traffic-dashboard/deploy/setup.sh
# 하는 일: Node.js 22 설치 → .env 작성(키 입력) → API 확인 → 자동 실행 등록 → 접속 주소 출력
set -e
cd "$(dirname "$0")/.."
APP_DIR="$(pwd)"
APP_USER="$(whoami)"

echo "== 1/4 Node.js 설치 확인"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
echo "   node $(node -v)"

echo "== 2/4 설정 파일(.env)"
if [ -f .env ]; then
  echo "   기존 .env 사용 (다시 만들려면 rm .env 후 재실행)"
else
  read -r -p "   경기도교통정보센터 API 키(GG_API_KEY): " GG_KEY < /dev/tty
  cp .env.example .env
  sed -i "s|^PORT=.*|PORT=80|" .env
  sed -i "s|^GG_API_KEY=.*|GG_API_KEY=${GG_KEY}|" .env
  echo "   .env 생성 완료 (PORT=80)"
fi

echo "== 3/4 API 확인"
npm run --silent check-api 2>&1 | grep -E "▶|결과코드|레코드|실패" | head -12 || true

echo "== 4/4 자동 실행 등록"
sudo tee /etc/systemd/system/traffic.service >/dev/null <<UNIT
[Unit]
Description=Sudogwon highway congestion dashboard
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${APP_USER}
WorkingDirectory=${APP_DIR}
ExecStart=$(command -v node) --no-warnings src/server.js
Restart=always
RestartSec=5
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable traffic >/dev/null 2>&1
sudo systemctl restart traffic
sleep 3
systemctl is-active --quiet traffic && echo "   실행 중" || { echo "   실행 실패: journalctl -u traffic -n 50 으로 확인"; exit 1; }

IP="$(curl -s --max-time 3 https://checkip.amazonaws.com || true)"
echo
echo "완료. 접속 주소: http://${IP:-<서버 공인 IP>}"
echo "첫 수집은 1~2분 걸립니다. 로그 보기: journalctl -u traffic -f"
echo "코드 업데이트: cd ${APP_DIR} && git pull && sudo systemctl restart traffic"
