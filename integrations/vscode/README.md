# Context Flow — VS Code / Cursor 확장 ([`#158`](https://github.com/jeff8287/context-flow/issues/158))

열린 모든 VS Code / Cursor 작업 폴더의 코딩 에이전트 세션(Claude Code, Codex, Gemini CLI, agy, Antigravity)을 사이드바에서 상태별로 보고, 가운데 탭의 **2D 지도**로 펼쳐 대화 미리보기·조각 걸기·터미널 이동/재개·웹 관제 허브 열기까지 이어 가는 로컬 확장입니다. 데이터는 모두 로컬 Context Flow 서버(`http://127.0.0.1:8801`)에서 읽습니다.

## 사이드바 (Activity Bar의 Context Flow)

- **배지**: 응답을 기다리는 세션 수(턴 도중 허용·입력 기다림 + 턴을 마치고 다음 말을 기다림)를 Activity Bar 아이콘에 숫자로 보입니다.
- **최근 세션**: 프로젝트를 가로질러 최근에 쓴 세션 6개입니다. 프로젝트 이름과 상태가 함께 나옵니다.
- **프로젝트별 요약**: 프로젝트마다 `응답 필요 N · 작업 중 N`을 보이고, 그 아래 세션을 응답 필요 → 작업 중 → 쉬는 중 순으로 놓습니다. 응답 필요가 있는 프로젝트는 펼쳐진 채로 열립니다.
- 세션 줄을 누르면 2D 지도가 열리고 그 세션이 골라집니다. 줄 오른쪽 단추는 **터미널로 이동/재개**(`$(terminal)`)와 **이 세션을 웹 관제 허브에서 열기**(`$(link-external)`)입니다.
- 제목줄 단추: **2D 지도 열기**, **세션으로 바로 가기**(응답 필요 순 목록에서 골라 바로 터미널/재개/웹으로 이동), **웹 관제 허브 열기**, **새로고침**.
- **알림**: 세션이 새로 응답을 기다리기 시작하면 VS Code 알림으로 알려 주고, 알림의 단추로 바로 그 세션에 갑니다. 그 세션의 터미널을 이미 보고 있으면 알리지 않습니다. `contextFlow.notify`로 정합니다.

## 가운데 탭 2D 지도 (`Cmd+Shift+G` / `Ctrl+Shift+G`, `contextFlow.openGraph`)

- 왼쪽 2D 캔버스에서 프로젝트별 구역, 전달·파일 읽기·같은 파일 수정 연결, 지연(`2분+ 조용`)과 지난 결론 경고(`!결론`)를 봅니다. 그리는 코드(`panel/graph.js`, `panel/time.js`)는 Orca 패널과 같은 파일입니다(`integrations/shared/`에서 복사).
- **카드 본문 클릭**은 오른쪽(`#detail`)에서 대화와 조각만 미리 봅니다. 터미널이나 브라우저가 갑자기 열리지 않습니다.
- 카드 단추는 세션이 어디서 도는지에 따라 하나입니다.
  - **`[↗ 터미널]`**: 이 창의 통합 터미널에서 도는 세션입니다. 그 터미널로 포커스를 옮깁니다.
  - **`[▶ 열기]`**: 닫힌 CLI 세션입니다. 작업 폴더에서 새 통합 터미널을 열고 `claude --resume <id>`, `codex resume <id>`, `gemini --resume <id>`, `agy`로 이어 갑니다.
  - **`[↗ 웹]`**: 이 창 밖(다른 터미널 앱, Orca)에서 지금 작업 중인 세션이거나, 터미널로 재개할 수 없는 클라이언트(Antigravity 등)입니다. 같은 세션을 두 번 띄우지 않도록 웹 관제 허브(`/?projects=active&session=<id>`)에서 엽니다. Cursor의 자체 채팅 패널은 확장 API로 열 수 없어서 이 길로 이어집니다.
- 머리의 **`[웹]`** 단추는 `전체` 보기에서 웹 관제 허브(`/?projects=active`)를, `현재` 보기에서 그 프로젝트를 엽니다. 고른 세션이 있으면 `&session=…`을 붙여 그 세션 창까지 엽니다.
- **바구니와 걸어 둔 조각**은 서버의 `/api/basket`, `/api/queue`를 그대로 씁니다. 웹 화면·Orca·Herdr에서 담은 조각이 여기 바구니에도 보이고, 여기서 담은 조각을 웹에서 이어서 보낼 수 있습니다. 지도를 다시 읽을 때마다 바구니도 다시 읽습니다.

## 터미널과 세션을 맞추는 법

한 터미널은 한 세션에만 붙습니다. 다음 순서로 찾습니다.

1. 이 확장이 그 세션을 재개한 터미널이거나, 셸 통합이 본 명령이 그 세션 id로 재개한 터미널(`claude --resume <id>` 등). 터미널 이름에 세션 id 앞 8자가 들어 있는 경우도 같습니다.
2. 터미널 이름에 세션 제목 앞부분이 들어 있는 터미널.
3. VS Code 셸 통합(1.93+)이 그 폴더에서 에이전트 CLI(`claude`, `codex`, `gemini`, `agy`, `npx @openai/codex` 등)가 시작된 것을 보았고 아직 끝나지 않은 터미널. 명령이 시작된 뒤 생긴 그 CLI의 세션을 붙이고, 없으면 그 폴더에서 그 CLI로 가장 최근에 쓴 세션을 붙입니다. CLI가 끝나면 터미널을 놓습니다.
4. 셸 통합이 없을 때는 폴더가 같고 이름에 CLI 이름(`claude` 등)이 든 터미널.

## 언제 다시 읽나

서버의 `/api/events?project=<id>`를 지도에 있는 프로젝트마다 하나씩 열어 두고, 기록이 바뀌었다는 말이 오면 지도를 다시 읽습니다. 시간만 지나서 바뀌는 것(조용해진 세션)을 위해 창에 포커스가 있을 때 30초마다 한 번 더 읽습니다. 사이드바와 2D 지도는 한 번 읽은 지도를 함께 씁니다.

## 설정

| 설정 | 기본값 | 뜻 |
|---|---|---|
| `contextFlow.serverUrl` | `http://127.0.0.1:8801` | 로컬 Context Flow 서버 주소 |
| `contextFlow.notify` | `needs` | `needs`: 턴 도중 허용·입력을 기다릴 때만 알림. `all`: 턴을 마치고 다음 말을 기다릴 때도 알림. `off`: 알리지 않음(배지는 셉니다) |
| `contextFlow.bizrouterMinutes` | `5` | BizRouter 잔액 조회 간격(분). `0`이면 자동 조회를 끕니다 |

**BizRouter 상태바**: 사용량 조회 전용 키를 VS Code `SecretStorage`에 저장하고 잔여 크레딧·미청구 금액을 보입니다(`Context Flow: BizRouter 사용량 조회 키 설정`).

## 로컬 설치 (VS Code & Cursor)

공유 모듈을 동기화한 뒤 확장 폴더를 심볼릭 링크로 연결하고 창을 다시 불러옵니다(`Developer: Reload Window`).

```bash
node integrations/sync.mjs

# VS Code
ln -s "$(pwd)/integrations/vscode" "$HOME/.vscode/extensions/context-flow"

# Cursor
ln -s "$(pwd)/integrations/vscode" "$HOME/.cursor/extensions/context-flow"
```

설치하지 않고 한 번만 띄워 보려면 개발 호스트로 엽니다. 쓰던 설정과 확장은 건드리지 않습니다.

```bash
"/Applications/Visual Studio Code.app/Contents/MacOS/Code" --extensionDevelopmentPath="$(pwd)/integrations/vscode" --new-window <작업 폴더>
```

## 검증

```bash
node --disable-warning=ExperimentalWarning --test integrations/test/vscode.test.mjs integrations/test/integrations.test.mjs
```

`vscode.test.mjs`는 VS Code API를 흉내 낸 객체와 가짜 서버로 사이드바·배지·알림·프로젝트별 이벤트 스트림·터미널 맞추기·재개·웹 허브 주소를 확인합니다. `integrations.test.mjs`는 이 폴더의 공유 사본(`lib/bizrouter.mjs`, `lib/context-flow.mjs`, `panel/graph.js`, `panel/time.js`, `panel/web/*`)이 원본과 같은지, 패널이 가져오는 파일이 모두 이 폴더 안에 있는지 확인합니다.
