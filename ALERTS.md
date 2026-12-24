# ID CHAT 알림

기존 설치에서는 프로젝트 루트에서 아래 명령으로 패치를 확인한 후 한 번만 적용한다. 전체 ZIP으로 새로 설치했다면 패치는 필요 없다.

    git apply --check ID-CHAT-alerts.patch
    git apply ID-CHAT-alerts.patch

## 실행

기존 봇과 같은 프로세스에서 동작한다. Node.js 22 이상과 pnpm을 사용한다. 기존 루트 .env 또는 호스팅 서비스의 비밀 설정에 DISCORD_BOT_TOKEN을 유지하고 YouTube Data API v3를 활성화한 프로젝트의 YOUTUBE_API_KEY를 추가한다. 키를 Git에 커밋하지 않는다. 치지직만 사용할 때는 YouTube 키가 없어도 된다.

    pnpm install --frozen-lockfile
    pnpm --filter @workspace/scripts discord:bot

Discord 개발자 포털에서 기존 봇의 Server Members Intent와 Message Content Intent를 유지한다. 봇에 채널 보기, 메시지 보내기, 링크 임베드, @everyone 멘션 권한을 부여한다. 봇 시작 시 서버 명령이 재등록된다. 동일한 봇을 여러 프로세스로 실행하지 않는다. 기존 .discord-bot-data/store.json을 유지하고 영구 디스크에 둔다. DISCORD_BOT_DATA_DIR 지정 시 기존 기능을 포함한 전체 저장 경로가 바뀐다.

## 관리자 명령

- /알림 태그:유튜브 링크:https://www.youtube.com/@example
- /알림 태그:치지직 링크:https://chzzk.naver.com/채널ID
- /알림 태그:유튜브 작업:테스트
- /알림 태그:치지직 작업:삭제

두 플랫폼 모두 링크와 작업 중 하나만 입력한다. 채널당 플랫폼별 1개까지 등록한다. 교체는 삭제 후 재등록한다. 테스트는 실제 멘션을 끄고 현재 채널에만 예시를 게시한다. 설정 결과는 실행자만 볼 수 있다. 실제 알림은 전체 멘션을 전송한다.

## 운영상 한계

- 유튜브는 YOUTUBE_POLL_SECONDS(기본 60, 최소 30), 치지직은 CHZZK_POLL_SECONDS(기본 30, 최소 15) 간격으로 한 차례 조회가 끝난 후 다시 확인한다. 조회 사이에 끝난 방송, 장애 중 종료된 방송은 놓칠 수 있다.
- 유튜브는 공개 업로드 재생목록과 영상 정보를 조회한다. 기본값에서 채널 하나당 하루 약 2,880회 요청에 등록·테스트와 추가 페이지 요청이 더해진다. 채널 수와 할당량에 맞게 주기를 늘린다. 기존 영상 또는 현재 방송은 최초 등록 때 제외한다. 재생목록 반영이 늦거나 공개 시각이 과거로 기록된 영상은 누락될 수 있다.
- 치지직은 공식 Open API의 channels 및 lives를 사용한다. 루트에서 bash scripts/setup-chzzk.sh 실행 후 PM2를 재시작한다. CHZZK_CLIENT_ID 및 CHZZK_CLIENT_SECRET은 서버에만 보관한다. 공개 방송 목록을 20개씩 순회하므로 조회량과 감지 지연은 방송 수에 따라 증가한다. 개발자 센터에서 할당량을 확인하고 필요하면 CHZZK_POLL_SECONDS를 늘린다.
- 전송 실패는 디스크에 보관하고 다음 주기에 재시도한다. 오래된 실패 항목이 같은 구독의 후속 전송을 지연시킬 수 있다. Discord 전송 직후 저장 전에 중단되면 nonce 중복 방지 기간이 지난 뒤 중복될 가능성이 있다.
- 실제 운영 전 별도 테스트 채널에서 두 플랫폼의 등록, 테스트, 삭제와 실제 공개 이벤트 수신을 확인한다.

## 로컬 검증

    pnpm --filter @workspace/scripts typecheck
    cd scripts
    node --import tsx --test test/alerts.test.ts

테스트는 임시 저장 폴더와 모의 API를 사용한다.
