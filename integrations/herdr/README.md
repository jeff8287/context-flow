# Context Flow for Herdr

Herdr TUI(0.9.5 이상)에 Context Flow를 붙이는 플러그인입니다. 이 폴더 하나로 완결되므로 그대로 다른 저장소로 옮길 수 있습니다. macOS에서만 씁니다(BizRouter 키를 키체인에 둡니다).

| 기능 | 어디에 | 어떻게 |
|---|---|---|
| BizRouter 잔액 | 탭 줄 오른쪽 | `[ui] tab_bar_right`의 command 항목이 5분마다 `bin/balance.mjs`를 돌립니다. 실패하면 마지막 값을 '조회 실패'와 함께 보입니다(Herdr는 실패한 항목을 지우므로, 마지막 값을 상태 폴더의 `bizrouter.json`에 둡니다) |
| Context Flow 지도 | split pane | 지금 workspace 폴더가 든 Context Flow 프로젝트의 세션과 상태, 기록된 전달(━━▶), 찾아낸 붙여넣기(┄┄▶), 걸어 둔 조각(··▶)을 보입니다. Enter로 그 세션을 돌리는 pane으로 옮기고(`herdr agent focus`), o로 브라우저에서 전체 지도를 엽니다 |
| 조각 싣기 | 지도 pane, action | t로 세션의 대화에서 문단을 골라 바구니에 담고, b의 바구니에서 w로 그 세션의 다음 말에 걸어 둡니다(에이전트 쪽 Context Flow 훅이 싣습니다). s는 함께 보낼 말을 받아 지금 보냅니다(`herdr agent prompt`). action 'send-now'는 고른 pane의 에이전트에 걸려 있는 조각을 지금 보냅니다 |
| 걸린 조각 수 | 사이드바 Agent 행의 `$cf` | 조각을 걸거나 보낼 때, 에이전트가 발견되거나 상태가 바뀔 때 다시 적고, 10분이 지나면 저절로 사라집니다 |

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
