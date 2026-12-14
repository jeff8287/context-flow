# Context Flow for Orca

Orca(데스크톱 앱)에 Context Flow를 붙이는 플러그인입니다. 이 폴더 하나로 완결되므로 그대로 다른 저장소로 옮길 수 있습니다.

| 기능 | 어디에 | 어떻게 |
|---|---|---|
| BizRouter 잔액 | 상태 표시줄 | 워커가 몇 분마다(설정 `bizrouterMinutes`, 기본 5분) 조회합니다. 항목을 누르면 바로 다시 조회합니다. 실패하면 마지막 값을 '조회 실패'와 함께 두고, 실패한 까닭과 시각은 항목의 설명에 나옵니다 |
| Context Flow 지도 | 사이드바 패널 'Context Flow' (2D 그래프 · 목록 · 시간 흐름) | `전체` (열린 모든 로컬 프로젝트) 또는 `현재` 범위로 세션과 전달·읽기·파일 겹침 연결, 응답 대기(`허용 기다림`/`답 기다림`), 지연(`N분 조용`), `!결론` 경고를 보여 줍니다. **카드 본문**을 누르면 아래 `#detail`에서 대화·연결선(`#edge-bar`)을 미리 보고, **`[↗ 터미널]` / `[▶ 열기]` / `[↗ 폴더]`** 단추를 누르면 가운데 창으로 옮기거나 터미널 세션을 재개합니다. 바구니에 조각을 담은 뒤에는 2-클릭으로 **`[📥 방금 담은 조각 걸기]`** 가 가능합니다. 상단 **`[웹]`** 단추는 다중 프로젝트 웹 커맨드 허브(`?projects=active`)를 엽니다 |
| 조각 싣기 | 패널 → 에이전트 | 패널은 조각을 서버의 대기함에 걸어 둡니다(`/api/queue`). Orca가 그 에이전트의 터미널에 프롬프트를 보낼 때(`orca terminal send` 등, `agent.prompt.before`)는 워커가 그 프롬프트 뒤에 붙이고, 사람이 터미널에 직접 칠 때는 에이전트 쪽 Context Flow 훅이 싣습니다. 먼저 가져가는 쪽만 실으므로 두 번 붙지 않습니다. 채팅으로 돌리는 에이전트에는 실리지 않습니다(아래 'Orca에서 막힌 것') |
| 조각 되짚기 | 대화 탭의 '되짚기', 조각 탭의 바구니와 받은 조각 | 고른 구간이 지나온 길을 서버(`/api/trace`)에서 읽어, 화면의 '조각의 길'과 같은 줄로 보입니다. 처음 나온 세션부터 차례로 자리마다 세션 이름, 클라이언트 모양, 넘어간 방식(조각으로 보냄, 붙여넣기 흔적), 프로젝트 사이인지, 고치거나 되감기 전의 말인지를 적습니다. 길 위의 세션은 지도와 시간 흐름에서 두드러집니다. '그 자리 열기'는 그 세션의 대화를 그 구간에 표시해 열고, '터미널로'는 그 세션을 돌리는 Orca 터미널로 옮깁니다 |
| 시간 흐름 | 패널 위의 '시간 흐름' | 지도의 세션이 시작한 차례로 한 줄씩 놓입니다. 요청(세로 막대), 턴을 마친 답(동그라미), 변경(작은 네모), 작업 구간(막대), 줄 사이로 넘어간 맥락(화살표), 30분 넘는 쉼(점선 하나로 접음)을 화면과 같은 규칙으로 그리고, 자리가 모자란 줄은 화면처럼 오간 자리나 갈라진 자리로 간추립니다. 시간 축으로만 확대합니다(Alt나 Ctrl+휠, 줄 위에서 `=` `-` `\`, 위의 단추). 줄을 누르면 하얀 선이 그 시각에 서고 대화창이 그때 한 말로 갑니다. 대화창을 넘기면 하얀 선이 따라갑니다. 아래 목록은 그 시각에 다른 세션이 하던 일입니다 |

## 필요한 것

- Orca 1.4.260 이상(플러그인 host API 1.10).
- 이 컴퓨터에서 도는 Context Flow 서버(`npm run serve` 또는 `npm run service -- install`). 주소는 플러그인 설정 '서버 주소'에서 바꿉니다.
- 사람이 친 말에 조각이 실리려면 에이전트의 클라이언트에 Context Flow 훅([plugin/README.md](../../plugin/README.md))이 설치돼 있어야 합니다.
- BizRouter 사용량 조회 전용 키(`sk-br-usage-v1-`). 패널 아래 BizRouter 칸에 넣으면 워커가 플러그인 secrets(OS 키체인)에 둡니다.

## 설치 (개발 폴더로)

```sh
orca plugin validate integrations/orca --json
orca plugin dev load integrations/orca --json     # approval_required와 함께 권한 목록과 fingerprint가 나옵니다
orca plugin dev load integrations/orca --approve <fingerprint> --json
```

코드를 실행하는 플러그인이라 처음 불러올 때 Orca가 승인을 묻습니다. 요청하는 권한과 까닭은 이렇습니다.

| 권한 | 쓰는 곳 |
|---|---|
| `workspace:read` | 열린 모든 로컬 프로젝트 폴더·세션 상태(`workspace.readContext`, `workspace.list`) |
| `workspace:write` | 작업 공간 이동·터미널 포커스(`workspace.open`, `terminal.focus`) |
| `agent:read` | 어느 터미널/채팅 탭이 어느 세션을 돌리는지(`agents.list`, `agent.status.changed`) |
| `agent:launch` | 닫힌 CLI 세션을 가운데 터미널에서 재개(`agent.resume`, `session.resume`) |
| `secrets:own` | BizRouter 키 |
| `storage:own` | 마지막으로 읽은 잔액과 실패 |
| `settings:own` | 서버 주소, 잔액 갱신 간격 |

훅은 `agent.prompt.before` 하나이고, 실패하거나 2초를 넘으면 Orca는 훅이 없는 것처럼 프롬프트를 그대로 보냅니다.

## Orca에서 막힌 것

Orca 1.4.295에서 실험한 결과입니다.

- `agent.prompt.before`가 불린 것은 `orca terminal send`로 터미널에 보낸 프롬프트(`inputKind` `driving`)였습니다. 사람이 터미널이나 채팅 입력창에 친 말과 `orca agent send`로 채팅에 보낸 말에는 불리지 않았습니다.
- 채팅으로 돌리는 에이전트에서는 Claude Code의 훅도 돌지 않아, 그 세션에 걸어 둔 조각이 실리지 않습니다. 채팅 탭에는 터미널이 없어 `terminal.focus`로 옮길 수도 없고(`orca terminal switch`는 `terminal_handle_stale`), 채팅 탭을 여는 플러그인 API도 없습니다.
- 채팅의 '터미널에서 계속'은 원래 세션에서 갈라진 새 세션을 만듭니다. 채팅 세션에 걸어 둔 조각은 따라가지 않으므로, 터미널에 새로 생긴 세션을 골라 다시 겁니다. 패널도 채팅 세션을 고르면 그렇게 안내합니다.

## 웹 화면에서 줄인 것

패널 폭이 좁아서 시간 흐름에서 다음을 뺐습니다.

- 웹 화면에서 켜고 끄는 세션 고르기. 패널의 시간 흐름에는 패널 지도에 오른 세션(`현재` 범위 최근 30개, `전체` 범위 최대 48개)이 놓입니다
- 확대했을 때 서랍 아래에 나오는 범위 막대
- 위의 시각 눈금을 끌어 구간을 고르는 것
- 하얀 선의 머리를 끌어 대화창을 따라 넘기는 것. 패널에서는 줄을 누른 자리에 하얀 선이 섭니다
- 작업 구간에 적히는 요청의 첫머리. 이름 칸은 세션 이름의 앞 아홉 글자만 보입니다
- 줄에 마우스를 올렸을 때 지도와 대화창에서 그 세션을 함께 두드러지게 하는 것
- 대화창 위에 접혀 있던 다른 세션 목록은 시간 흐름 아래의 목록으로 옮겼습니다

조각의 길에서는 `전체` 범위에서도 지도에 오르지 않은(닫혀 있거나 상한 밖의) 프로젝트 자리를 눌러 그 프로젝트를 함께 올려 이어 따라가는 것을 뺐습니다. `현재` 범위에서는 현재 작업 공간의 프로젝트 하나만 지도에 오릅니다. 지도에 없는 자리는 '프로젝트 ○○ · 지도에 없음'으로 적힙니다.

## 패널이 Context Flow 화면을 직접 띄우지 않는 까닭

Orca의 패널 frame은 네트워크가 닫혀 있어, 플러그인 폴더 밖의 주소(127.0.0.1 포함)를 불러올 수 없습니다(Orca 문서 'Files and assets'). 그래서 패널은 워커에 묻고(`plugin.request`), 워커가 Context Flow 서버의 API를 대신 불러 지도와 대화를 넘깁니다. 전체 웹 커맨드 허브는 상단 '웹' 단추가 브라우저로 엽니다(`shell.openExternal`, 처음에는 Orca가 127.0.0.1을 열어도 되는지 묻습니다).

사이드바에서 세션을 고르고 상단 **웹**을 누르면 같은 세션의 대화가 열립니다. Context Flow 입력창에서 `@파일` 검색, `/` 명령, **예약 전송**을 사용할 수 있습니다.

Orca는 `plugin.request` 하나에 1 MiB까지만 답합니다. 그래서 프로젝트의 말 머리(시간 흐름, 세션 색, 조각의 길에 쓰는 것)는 지도와 따로 여러 번에 나눠 받고(`items.read`), 대화는 고른 자리 앞뒤 80개까지 받되 긴 말이 많으면 고른 자리에서 먼 쪽부터 덜어 한 번에 넘어가는 만큼만 받습니다.

## 시험

```sh
orca plugin test integrations/orca --json      # worker/main.test.mjs
orca plugin check integrations/orca --json
orca plugin shot local.context-flow --panel map
orca plugin shot local.context-flow --status-bar
```
