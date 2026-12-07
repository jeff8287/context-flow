# Context Flow for Orca

Orca(데스크톱 앱)에 Context Flow를 붙이는 플러그인입니다. 이 폴더 하나로 완결되므로 그대로 다른 저장소로 옮길 수 있습니다.

| 기능 | 어디에 | 어떻게 |
|---|---|---|
| BizRouter 잔액 | 상태 표시줄 | 워커가 몇 분마다(설정 `bizrouterMinutes`, 기본 5분) 조회합니다. 항목을 누르면 바로 다시 조회합니다. 실패하면 마지막 값을 '조회 실패'와 함께 두고, 실패한 까닭과 시각은 항목의 설명에 나옵니다 |
| Context Flow 지도 | 사이드바 패널 'Context Flow' | 지금 고른 작업 공간의 폴더가 든 Context Flow 프로젝트의 세션, 기록된 전달(실선), 찾아낸 붙여넣기(점선), 걸어 둔 조각(점점선)을 보입니다. 세션을 누르면 그 세션을 돌리는 Orca 터미널로 옮깁니다. 대화 탭에서 글을 끌어 골라 바구니에 담고, 조각 탭에서 그 세션의 다음 말에 싣습니다 |
| 조각 싣기 | 패널 → 에이전트 | 패널은 조각을 서버의 대기함에 걸어 둡니다(`/api/queue`). Orca가 그 에이전트의 터미널에 프롬프트를 보낼 때(`orca terminal send` 등, `agent.prompt.before`)는 워커가 그 프롬프트 뒤에 붙이고, 사람이 터미널에 직접 칠 때는 에이전트 쪽 Context Flow 훅이 싣습니다. 먼저 가져가는 쪽만 실으므로 두 번 붙지 않습니다. 채팅으로 돌리는 에이전트에는 실리지 않습니다(아래 'Orca에서 막힌 것') |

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
| `workspace:read` | 고른 작업 공간과 그 폴더(`workspace.readContext`, `workspace.list`) |
| `workspace:write` | 세션을 누르면 그 터미널로 옮기기(`terminal.focus`) |
| `agent:read` | 어느 터미널이 어느 세션을 돌리는지(`agents.list`, `agent.status.changed`) |
| `secrets:own` | BizRouter 키 |
| `storage:own` | 마지막으로 읽은 잔액과 실패 |
| `settings:own` | 서버 주소, 잔액 갱신 간격 |

훅은 `agent.prompt.before` 하나이고, 실패하거나 2초를 넘으면 Orca는 훅이 없는 것처럼 프롬프트를 그대로 보냅니다.

## Orca에서 막힌 것

Orca 1.4.295에서 실험한 결과입니다.

- `agent.prompt.before`가 불린 것은 `orca terminal send`로 터미널에 보낸 프롬프트(`inputKind` `driving`)였습니다. 사람이 터미널이나 채팅 입력창에 친 말과 `orca agent send`로 채팅에 보낸 말에는 불리지 않았습니다.
- 채팅으로 돌리는 에이전트에서는 Claude Code의 훅도 돌지 않아, 그 세션에 걸어 둔 조각이 실리지 않습니다. 채팅 탭에는 터미널이 없어 `terminal.focus`로 옮길 수도 없고(`orca terminal switch`는 `terminal_handle_stale`), 채팅 탭을 여는 플러그인 API도 없습니다.
- 채팅의 '터미널에서 계속'은 원래 세션에서 갈라진 새 세션을 만듭니다. 채팅 세션에 걸어 둔 조각은 따라가지 않으므로, 터미널에 새로 생긴 세션을 골라 다시 겁니다. 패널도 채팅 세션을 고르면 그렇게 안내합니다.

## 패널이 Context Flow 화면을 직접 띄우지 않는 까닭

Orca의 패널 frame은 네트워크가 닫혀 있어, 플러그인 폴더 밖의 주소(127.0.0.1 포함)를 불러올 수 없습니다(Orca 문서 'Files and assets'). 그래서 패널은 워커에 묻고(`plugin.request`), 워커가 Context Flow 서버의 API를 대신 불러 지도와 대화를 넘깁니다. 전체 지도는 '전체 지도' 단추가 브라우저로 엽니다(`shell.openExternal`, 처음에는 Orca가 127.0.0.1을 열어도 되는지 묻습니다).

## 시험

```sh
orca plugin test integrations/orca --json      # worker/main.test.mjs
orca plugin check integrations/orca --json
orca plugin shot local.context-flow --panel map
orca plugin shot local.context-flow --status-bar
```
