# Orca와 Herdr에서 쓰기

Context Flow를 Orca(데스크톱 앱)와 Herdr(터미널 TUI)에서 쓰는 플러그인 둘입니다. 둘 다 같은 다섯 가지를 합니다.

| | Orca (`orca/`) | Herdr (`herdr/`) |
|---|---|---|
| BizRouter 잔액 상시 표시 | 상태 표시줄 항목. 누르면 다시 조회하고, 실패한 까닭은 항목의 설명에 나옵니다 | 탭 줄 오른쪽(`[ui] tab_bar_right`의 command 항목) |
| Context Flow 지도 | 사이드바 패널 | `placement = "split"` pane의 터미널 화면 |
| 조각을 받을 에이전트의 프롬프트에 싣기 | 패널에서 걸어 두면, Orca가 그 에이전트의 터미널에 보내는 프롬프트(`orca terminal send` 등)에는 워커가 붙이고(`agent.prompt.before`), 사람이 터미널에 친 말에는 에이전트 쪽 Context Flow 훅이 싣습니다. Orca 채팅 화면의 말에는 실리지 않습니다 | pane에서 걸어 두면 에이전트 쪽 Context Flow 훅이 싣고, 바로 보낼 때는 `herdr agent prompt`로 보냅니다 |
| 조각 되짚기(화면의 '조각의 길') | 대화 탭에서 고른 글, 바구니의 조각, 받은 조각에서 '되짚기'. 길 위의 세션은 지도에서 두드러지고, 자리를 누르면 그 대화가 그 자리에서 열립니다 | 대화 보기(t)에서 문단을 고른 뒤, 또는 바구니(b)에서 r. 길 위의 세션은 지도 줄 앞에 ▸가 붙습니다 |
| 시간 흐름(화면의 시간 흐름 서랍) | 패널 위의 '시간 흐름'. 하얀 선과 대화창이 같은 시각을 가리키고, 그 시각에 다른 세션이 하던 일이 아래 목록에 나옵니다 | 지도에서 v. 하얀 선은 반전된 열이고, 그 아래에 세션마다 그 시각에 하던 일이 나옵니다 |

모델 계정은 각 공식 CLI(Codex, Claude Code, agy)에 로그인한 그대로 씁니다. 두 플러그인은 구독 로그인 토큰을 읽거나 넘기지 않습니다.

## 두 플러그인이 함께 쓰는 것

- **Context Flow 서버.** 지도, 대화, 바구니, 조각 걸기는 모두 서버의 로컬 API(`http://127.0.0.1:8801`)로 합니다. 쓰기 요청에는 서버가 만든 키(`~/.context-flow/api-token`)를 보입니다([docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)의 '로컬 API'). 서버의 답은 15초까지 기다립니다. 서버가 막 뜬 뒤 큰 프로젝트의 지도는 처음 만드는 데 몇 초가 걸리고, 같은 프로젝트를 여러 화면이 함께 물으면 앞의 지도가 끝나기를 기다렸다가 다음 지도를 함께 받기 때문입니다. Orca 패널이 워커를 기다리는 20초보다는 짧습니다.
- **조각의 길.** 어느 길로 가든 조각은 Context Flow의 표식(`<context-piece id="…">`)과 함께 받는 세션의 프롬프트에 들어가고, 그 세션의 기록에서 표식이 발견될 때 지도에 실선이 생깁니다. 걸어 둔 조각은 서버의 대기함(`~/.context-flow/pending`)에 있고, 먼저 가져가는 쪽(플러그인의 `/api/take` 또는 에이전트 쪽 훅)만 싣습니다. 그래서 둘이 함께 설치돼 있어도 한 번만 실립니다.
- **바구니.** Context Flow 화면과 같은 바구니입니다. 한쪽에서 담은 조각이 다른 쪽에도 보입니다.
- **BizRouter 조회.** [shared/bizrouter.mjs](shared/bizrouter.mjs) 한 곳에 있습니다. 사용량 조회 전용 키(`sk-br-usage-v1-`)로 `GET /billing`을 부르고, 선불 조직은 보유 크레딧을, 후불 조직은 미청구 사용액을 `BizRouter ₩12,345 · 14:32` 꼴로 보입니다. 키는 로그와 화면에 남기지 않습니다.
- **화면의 계산.** 조각의 길과 시간 흐름은 웹 화면이 쓰는 순수 함수로 계산합니다. 시간 축 접기와 확대(`packages/web/src/axis.ts`), 줄을 어느 단계로 그릴지(`digest.ts`), 턴과 선의 끝(`turns.ts`), 하얀 선과 대화(`playhead.ts`), 작업 구간·표식·오간 자리·넘어간 맥락·그 시각에 하던 일(`lanework.ts`), 조각의 길의 줄(`way.ts`), 이름(`words.ts`), 세션의 색과 주인 세션(`packages/core/src/session-colours.ts`)입니다. 길 자체는 서버의 `/api/trace`가 찾습니다.

`shared/`의 파일과 위의 화면 모듈은 각 플러그인 폴더에 사본으로 들어 있습니다. 두 폴더를 각각 다른 저장소로 옮겨도 그대로 돌게 하려는 것입니다. 화면 모듈은 타입만 얹은 TypeScript(`erasableSyntaxOnly`)여서, `sync.mjs`가 Node의 `stripTypeScriptTypes`로 타입만 걷어 내고 import 경로를 옆의 사본으로 바꿔 `orca/panel/web/*.js`와 `herdr/lib/web/*.mjs`에 씁니다. 빌드 도구는 쓰지 않습니다. 원본을 고친 뒤에는 `node integrations/sync.mjs`로 사본을 맞춥니다. 사본이 원본과 다르거나 사본 폴더에 다른 파일이 있으면 `npm test`가 실패합니다.

설치와 쓰는 법은 [orca/README.md](orca/README.md), [herdr/README.md](herdr/README.md)에 있습니다.

## 지금 상태 (2026-12-07)

Orca 1.4.295, Herdr 0.9.5, Claude Code 2.1.337(Haiku)로 확인한 것과 하지 못한 것입니다.

- 검사. `npm run check`, `npm run build`, `npm test`가 모두 통과합니다. Orca의 `plugin validate`, `plugin test`(3개), `plugin check`도 통과합니다.
- Orca에서 실선. 한 세션의 답 한 문장을 패널에서 바구니에 담아 Orca 터미널 탭의 Claude Code 세션에 걸고 `orca terminal send`로 말을 보냈습니다. 워커의 `agent.prompt.before`가 조각을 표식과 함께 붙였고, Claude가 그 문장을 답했습니다. 전달은 `via: orca`로 적혔고 지도에 실선이 생겼습니다. 표식은 받는 세션 기록의 사용자 말에 한 번만 있습니다.
- Herdr에서 실선. Herdr pane의 Claude Code 세션에 지도 pane에서 같은 조각을 걸자(w) 사이드바 Agent 행에 `조각 1`이 떴습니다. 걸어 둔 그 조각을 다시 골라 지금 보내기(s)로 보냈는데 조각은 한 번만 실렸고, Claude가 그 문장을 답했습니다. 전달은 `via: herdr`로 적혔고 Herdr 지도와 Orca 패널 양쪽에 실선이 생겼습니다. `plugin link`, `plugin action list`·`invoke`(map, send-now, bizrouter-key), `plugin pane open`, `plugin log list`, 단축키 `prefix+m`도 확인했습니다.
- BizRouter. 실제 키가 없어 대역 서버(`CONTEXT_FLOW_BIZROUTER_URL`)와 가짜 키로 시험했습니다. Herdr 탭 줄과 지도 머리에 `BizRouter ₩48,211 · 20:42`가 떴고, 대역 서버를 끄자 마지막 값에 '조회 실패'가 붙었고, 키를 지우자 '키 없음'이 됐습니다. 키는 플러그인 로그와 상태 파일에 남지 않았습니다. Orca 상태 표시줄은 '키 없음'까지만 화면에서 봤고, 값 표시는 워커 시험의 대역으로만 확인했습니다. Orca 워커에는 조회 주소를 바꾸는 설정이 없습니다.
- 사람이 친 말. Orca 패널에서 Orca 터미널 탭의 Claude Code 세션에 조각을 걸고, 그 터미널에 사람이 말을 쳤습니다. Orca의 `agent.prompt.before`는 불리지 않았고, Claude Code의 Context Flow 훅이 조각을 실어 Claude가 그 문장을 답했습니다. 전달은 `via: hook`으로 적혔고 지도에 실선이 생겼습니다.
- 확인하지 못한 것. BizRouter `/billing`의 주소(`BILLING_URL`)와 응답 필드 이름(`credit_balance_krw`, `outstanding_balance_krw`)은 실제 키나 문서 원문으로 확인하지 못했습니다. 후불 조직의 `outstanding_balance_krw`만 문서 예시에서 봤습니다. Codex 세션으로는 시험하지 않았습니다.
- 큰 프로젝트에서 '서버가 답하지 않습니다'. 서버가 막 뜬 뒤 여러 화면이 같은 프로젝트의 지도를 함께 물으면, 서버가 화면마다 지도를 따로 만들며 서로 늦춰 8초를 넘겼습니다. 이 컴퓨터의 기록으로 서버를 새로 띄우고 플러그인의 `ask()`로 지도를 동시에 물었습니다. dataviz(세션 161개)를 여섯 번 물으면 고치기 전에는 여섯 모두 8초에 '답하지 않습니다'로 끝났고, 지금은 모두 2.7초에 받습니다. dataviz와 SIGMOD 2027(세션 129개)을 여섯 번씩 함께 물으면 고치기 전에는 열두 번 모두 끊겼고, 지금은 4.3초와 5.5초에 받습니다. 한 프로젝트를 처음 읽는 데는 가장 큰 SIGMOD 2027이 3.4초 걸렸습니다. 이 고침을 launchd 서비스에 올리고 서비스를 다시 띄운 직후 두 프로젝트의 Herdr pane을 함께 열자, 두 pane 모두 15초 뒤 같은 안내를 띄웠습니다. 서비스가 macOS의 background 우선순위(`ProcessType` `Background`)로 돌았기 때문입니다. 같은 서버를 시험용 launchd agent로 띄워 두 프로젝트를 여섯 번씩 함께 물으면 `Background`에서 16.0초와 20.5초, `Standard`에서 5.0초와 6.0초, `Interactive`에서 4.7초와 5.7초가 걸렸습니다. 그래서 서비스를 `Standard`로 등록합니다(2026-12-08).
- 지도를 읽지 못한 Herdr pane. 전에는 처음 지도 읽기에 실패하면 r을 누를 때까지 그 안내에 머물렀습니다. 지금은 5초마다 다시 읽습니다. 실제 Herdr pane에서 dataviz 폴더의 지도를 열어 세 경우를 보았습니다. 서버가 없는 주소로 열고 4초 뒤 서버를 띄우면, 고치기 전에는 45초가 지나도 '닿지 못했습니다'에 머물렀고 지금은 8.2초에 지도가 뜹니다. 첫 지도 요청만 20초 늦추면 15.2초에 '답하지 않습니다'가 뜨고 15.7초에 지도가 뜹니다. 지도를 읽은 뒤 기록이 바뀌었다는 알림 다음의 읽기만 20초 늦추면, 지도 위에 '답하지 않습니다'가 뜨고 5초 남짓 뒤 다시 읽어 안내가 사라집니다(2026-12-09).
- 서버가 답하지 않았다는 안내. 키로 한 일(r, b 등)이 서버의 답을 받지 못하면 전에는 맨 아래 줄에 '닿지 못했습니다'가 남아, 지도를 다시 읽은 뒤에도 다음 키를 누를 때까지 그대로였습니다. 지금은 그 안내가 지도 위 줄에 나오고 지도를 다시 읽으면 사라집니다. 시험 서버를 끄고 r과 b를 누른 뒤 다시 켜자, 고치기 전에는 8초 뒤에도 맨 아래 줄에 안내가 남았고 지금은 3.7초 뒤 지도를 다시 읽으며 두 줄 모두 비었습니다. 서버가 지도를 반쯤 보내다 끊기면 전에는 'Cannot read properties of undefined'가 뜬 채 다시 읽지 않았고, 지금은 '서버의 답이 중간에 끊겼습니다'를 보이고 5초 뒤 다시 읽습니다(2026-12-10).
- 첫 지도를 읽는 동안의 Herdr pane. 전에는 첫 지도를 다 읽을 때까지 pane이 비어 있었습니다. 지금은 바로 머리줄과 폴더, '지도를 읽는 중입니다'가 나오고, 서버가 답하면 지도로 바뀝니다. 첫 지도 요청을 6초 늦추자 고치기 전에는 6.8초 동안 빈 화면이었고, 지금은 0.2초에 안내가 뜨고 6.6초에 지도로 바뀝니다(2026-12-10).
- Orca에서 막힌 것은 [orca/README.md](orca/README.md#orca에서-막힌-것)에 있습니다.
