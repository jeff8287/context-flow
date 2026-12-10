# Context Flow for Herdr

Herdr TUI(0.9.5 이상)에 Context Flow를 붙이는 플러그인입니다. 이 폴더 하나로 완결되므로 그대로 다른 저장소로 옮길 수 있습니다. macOS에서만 씁니다(BizRouter 키를 키체인에 둡니다).

| 기능 | 어디에 | 어떻게 |
|---|---|---|
| BizRouter 잔액 | 탭 줄 오른쪽 | `[ui] tab_bar_right`의 command 항목이 5분마다 `bin/balance.mjs`를 돌립니다. 실패하면 마지막 값을 '조회 실패'와 함께 보입니다(Herdr는 실패한 항목을 지우므로, 마지막 값을 상태 폴더의 `bizrouter.json`에 둡니다) |
| Context Flow 지도 | split pane | 지금 workspace 폴더가 든 Context Flow 프로젝트의 세션과 상태, 기록된 전달(━━▶), 찾아낸 붙여넣기(┄┄▶), 걸어 둔 조각(··▶)을 보입니다. Enter로 그 세션을 돌리는 pane으로 옮기고(`herdr agent focus`), o로 브라우저에서 전체 지도를 엽니다. 첫 지도를 읽는 동안에는 '지도를 읽는 중입니다'를 보입니다. 지도가 떠 있는 동안 서버가 꺼지면 바로 그렇다고 안내합니다. 서버가 꺼져 있거나 늦게 답해 지도를 읽지 못하면 까닭을 보이고 5초마다 다시 읽으므로, 서버가 답하면 키를 누르지 않아도 지도가 뜹니다. 키로 한 일이 서버의 답을 받지 못했을 때도 그 안내는 지도 위 줄에 나오고, 지도를 다시 읽으면 사라집니다 |
| 조각 싣기 | 지도 pane, action | t로 세션의 대화에서 문단을 골라 바구니에 담고, b의 바구니에서 w로 그 세션의 다음 말에 걸어 둡니다(에이전트 쪽 Context Flow 훅이 싣습니다). s는 함께 보낼 말을 받아 지금 보냅니다(`herdr agent prompt`). action 'send-now'는 고른 pane의 에이전트에 걸려 있는 조각을 지금 보냅니다 |
| 걸린 조각 수 | 사이드바 Agent 행의 `$cf` | 조각을 걸거나 보낼 때, 에이전트가 발견되거나 상태가 바뀔 때 다시 적고, 10분이 지나면 저절로 사라집니다 |
| 조각 되짚기 | 지도 pane | 대화 보기(t)에서 말을 골라 Enter, 문단을 고른 뒤(Space로 여러 문단) r. 바구니(b)에서도 r. 서버의 `/api/trace`가 찾은 길을 화면의 '조각의 길'과 같은 줄로 보입니다. 자리마다 클라이언트 모양(● Codex, ■ Claude Code, ◆ Gemini CLI, ▲ Gemini 앱, ▼ agy CLI), 세션 이름과 시각, 무엇인지(처음 나온 곳, 따라가는 조각, 고치거나 되감기 전의 말, 프로젝트 ○○ · 지도에 없음), 넘어간 방식(│ 조각으로 보냄, ┆ 붙여넣기 흔적)을 적습니다. ↑↓로 자리를 고르고 Enter로 그 대화를 그 자리에서 열고, g로 그 세션을 돌리는 pane으로 옮깁니다. 길 위의 세션은 지도 줄 앞에 ▸가 붙고, 지도에서 w로 길로 돌아옵니다. x로 따라가기를 끝냅니다 |
| 시간 흐름 | 지도 pane | 지도에서 v. 세션마다 한 줄에 요청(│), 턴을 마친 답(●), 변경(■), 작업 구간(━), 다른 줄에서 넘어온 맥락(↓ ↑, 온 쪽을 가리키고 붙여넣기는 흐리게), 30분 넘는 쉼을 접은 자리(┊)를 놓습니다. 자리가 모자란 줄은 화면처럼 오간 자리(◇)나 갈라진 자리(◆)와 그 사이를 묶은 막대로 간추립니다. 하얀 선은 반전된 열이고 ←→로 옮깁니다. `=`와 `-`로 시간 축만 확대하고 축소하며, `\`는 전체를 봅니다. ↑↓로 세션을 고르고 Enter로 그 세션의 그 시각 대화를 엽니다. 아래에 세션마다 하얀 선의 시각에 하던 일이 나옵니다 |

## 웹 화면에서 줄인 것

터미널 글자로 그리느라 다음을 줄였습니다.

- 한 열은 화면의 8픽셀입니다. 같은 열에 둘 이상이 오면 요청, 변경, 답 차례로 하나만 보이고, 넘어온 맥락의 화살표가 그 위에 섭니다
- 넘어간 맥락은 줄 사이를 잇는 곡선 대신 받은 줄의 그 열에 온 쪽을 가리키는 화살표로 그립니다
- 시각 눈금은 화면과 같은 단위로 고르지만, 앞 눈금에 글자가 붙는 눈금과 같은 날짜를 되풀이하는 눈금은 적지 않습니다
- 범위 막대, 눈금을 끌어 구간 고르기, 겹친 표식을 눌러 그 구간 확대하기가 없습니다. 확대는 하얀 선을 기준으로 합니다
- 작업 구간에 요청의 첫머리를 적지 않습니다
- 지도에 없는 프로젝트의 자리에서 그 프로젝트를 올려 이어 따라가는 것이 없습니다

## 필요한 것

- Herdr 0.9.5 이상, 이 컴퓨터에서 도는 Context Flow 서버.
- Herdr의 공식 integration. pane과 Context Flow 세션을 Herdr가 알려 주는 네이티브 세션 id(`agent_session`)로 잇습니다. 지도 pane과 send-now action은 세션을 모르는 에이전트에 어떤 integration이 필요한지 알려 줍니다.

  ```sh
  herdr integration install claude
  herdr integration install codex
  herdr integration install antigravity-cli
  ```

- 사람이 친 말에 걸어 둔 조각이 실리려면 에이전트의 클라이언트에 Context Flow 훅([plugin/README.md](../../plugin/README.md)).

## 설치

```sh
herdr plugin link integrations/herdr
herdr plugin action list --plugin context-flow
herdr plugin action invoke bizrouter-key --plugin context-flow   # 키를 키체인에 넣는 popup
```

그다음 [config.example.toml](config.example.toml)의 두 부분을 `~/.config/herdr/config.toml`에 더하고 `herdr server reload-config`를 돌립니다. 이 플러그인의 상태 폴더는 Herdr 0.9.5에서 `~/.local/state/herdr/plugins/context-flow`입니다. 지도는 action 'map'으로 엽니다. 키를 붙이려면 이렇게 씁니다.

```toml
[[keys.command]]
key = "prefix+m"
type = "plugin_action"
command = "context-flow.map"
description = "Context Flow 지도"
```

키는 `security`가 직접 묻고 받으므로 명령줄, 프로세스 목록, 플러그인 로그에 남지 않습니다. 키체인 항목 이름은 `context-flow-bizrouter`입니다.
