# 오케스트레이션 도구와 잇기

Context Flow는 세션 사이에서 맥락이 움직인 길을 봅니다. 오케스트레이션 도구는 세션을 띄우고, worktree로 떼어 놓고, 일을 나눕니다. 발표에서 두 쪽이 서로의 빈 곳을 메운다고 했고, 향후 계획의 첫째로 통합을 들었습니다. 이 문서는 어느 도구와 어떤 방식으로 먼저 이을지 정하려고 다섯 도구를 살핀 결과입니다([#129](https://github.com/jeff8287/context-flow/issues/129)).

확인한 날은 2026-12-10입니다. 이 컴퓨터에는 Orca 1.4.301과 Herdr 0.9.5가 있고, Conductor, Claude Squad, OpenClaw는 없습니다. 그래서 뒤의 셋은 공개 문서로만 보았습니다. 표의 칸마다 어떻게 알았는지를 괄호에 적었습니다.

## 1. 도구마다 확인한 것

| 도구 | 세션을 띄울 때 남기는 것 | 그 도구가 띄운 세션의 기록이 평소 자리에 남나 | 다른 화면을 품는 방법 | 그 도구를 거쳐 조각을 보내기 |
|---|---|---|---|---|
| Orca | worktree마다 사람이 붙인 이름, 메모, 브랜치, 연결한 이슈와 PR. `orca worktree list --json`이 줍니다. 에이전트마다 어느 worktree와 작업 공간에서 도는지는 `orca agent list --json`과 플러그인 API의 `agents.list`가 줍니다. 지나간 worktree는 `~/Library/Application Support/orca/orca-usage-worktree-history.json`에 남습니다 (이 컴퓨터에서 봄) | 남습니다. 터미널에서 돈 Claude Code 세션은 지도에 올랐고, 그 세션으로 보낸 조각이 실선이 됐습니다. Orca의 `codex-runtime-home`에는 기록 파일이 하나도 없었습니다 (플러그인 시험, 이 컴퓨터에서 봄). Orca를 거친 Codex 세션은 시험하지 않았습니다 | 사이드바 패널. 이 저장소의 Orca 플러그인이 지도, 대화, 조각의 길, 시간 흐름을 패널에 띄웁니다. 패널 frame은 네트워크가 닫혀 있어 Context Flow 화면을 직접 띄우지 못하고, 워커가 서버의 API를 대신 부릅니다 (플러그인) | 됩니다. Orca가 터미널로 보내는 프롬프트에 워커가 조각을 붙이고(`agent.prompt.before`), 전달은 `via: orca`로 적힙니다. 사람이 터미널에 친 말과 채팅 화면의 말에는 이 훅이 불리지 않습니다 (플러그인 시험) |
| Herdr | workspace마다 이름, 폴더(`identity_cwd`), 탭과 pane의 배치. `~/.config/herdr/session-snapshots/`에 남습니다. pane과 세션은 Herdr integration이 알려 주는 네이티브 세션 id(`agent_session`)로 이어집니다 (이 컴퓨터에서 봄, 플러그인) | 남습니다. Herdr pane에서 돈 Claude Code 세션이 지도에 올랐고, 보낸 조각이 실선이 됐습니다 (플러그인 시험) | split pane. 이 저장소의 Herdr 플러그인이 지도, 조각의 길, 시간 흐름을 터미널 글자로 그립니다 (플러그인) | 됩니다. `herdr agent prompt`로 보내고, 전달은 `via: herdr`로 적힙니다 (플러그인 시험) |
| Conductor | workspace 하나가 브랜치 하나, worktree 하나입니다. worktree는 `~/conductor/workspaces/`에 두고(전에는 `<저장소>/.conductor/`), 앱의 workspace와 채팅 상태는 `~/Library/Application Support/com.conductor.app`에 둡니다 (문서). 그 안의 형식은 확인하지 못했습니다 | 남는다고 봅니다. Claude Code를 workspace 폴더에서 돌리므로 기록이 `~/.claude/projects/`에 쌓입니다 (문서) | `conductor://` 딥링크는 workspace 만들기, 계획, 설정을 엽니다. workspace 안에 다른 주소를 여는 방법은 문서에 없습니다 (문서) | MCP 서버가 workspace 만들기, 세션 시작, 프롬프트 보내기를 하지만 클라우드 workspace용입니다. 로컬 workspace에 보내는 길은 확인하지 못했습니다 (문서) |
| Claude Squad | 세션마다 worktree 하나와 tmux 세션 하나. 상태는 `~/.claude-squad/state.json`, worktree는 `~/.claude-squad/worktrees/<이름>_<시각>/`에 둡니다 (문서) | 남는다고 봅니다. Claude Code가 `~/.claude/projects/`에 기록을 쓰고, Claude Squad도 거기서 세션을 찾아 다시 엽니다 (문서) | 찾지 못했습니다. TUI 하나가 세션 목록과 미리보기를 그립니다 (문서) | 첫 프롬프트를 tmux 입력으로 넣습니다. 그 세션의 Claude Code에 Context Flow 훅이 있으면 걸어 둔 조각이 실릴 것으로 보지만 시험하지 않았습니다 (문서, 추정) |
| OpenClaw | 확인하지 못했습니다. 문서에서는 주 에이전트가 Claude Code, Codex, OpenCode 세션에 일을 맡기고 worktree에서 돌릴 수 있다고 봤습니다 (문서) | 확인하지 못했습니다 | 확인하지 못했습니다 | 확인하지 못했습니다 |

출처: Conductor의 [0.25.0 변경 기록](https://www.conductor.build/changelog/0.25.0-workspace-storage-improvements-ai-response-metadata-and-slash-commands), [딥링크](https://www.conductor.build/docs/reference/deep-links), [MCP](https://www.conductor.build/docs/api/mcp), [병렬 세션 안내](https://www.conductor.build/docs/guides/parallel-agents/run-multiple-claude-code-sessions). Claude Squad의 [저장소](https://github.com/smtg-ai/claude-squad)와 [구조 정리](https://github.com/dbrowneup/Linus/blob/main/docs/repo-notes/claude-squad.md). OpenClaw의 [Code Agent 플러그인](https://hub.openclaw.ai/goldmar/plugins/openclaw-code-agent)과 [session-tool 문서](https://github.com/openclaw/docs/blob/main/docs/concepts/session-tool.md). Orca와 Herdr의 플러그인 시험은 [integrations/README.md](../integrations/README.md)의 '지금 상태'에 있습니다.

## 2. 잇는 방식 셋

| | 무엇을 하나 | Orca | Herdr | Conductor | Claude Squad | OpenClaw |
|---|---|---|---|---|---|---|
| 읽기 | 그 도구의 작업과 worktree 기록을 읽어 세션을 묶고 이름 붙입니다 | 넘기기 기록(`handoffLinks`)과 worktree 목록을 읽어, 세션에 작업 이름, 메모, 브랜치, 연결을 붙입니다([#150](https://github.com/jeff8287/context-flow/issues/150)) | workspace 이름과 폴더를 읽을 수 있고 아직 읽지 않습니다 | worktree 폴더 자리는 알고, workspace 이름이 든 형식은 모릅니다 | worktree 폴더와 `state.json`의 자리는 압니다 | 모릅니다 |
| 품기 | 그 도구 안에 Context Flow를 띄웁니다 | 이미 합니다(사이드바 패널) | 이미 합니다(split pane) | 길을 찾지 못했습니다 | 길을 찾지 못했습니다 | 모릅니다 |
| 거치기 | 그 도구나 프록시를 거쳐 조각을 보내 기록에 남깁니다 | 이미 합니다(`agent.prompt.before`) | 이미 합니다(`herdr agent prompt`) | 로컬 workspace에는 길을 찾지 못했습니다 | 그 세션의 Claude Code 훅으로 될 것으로 봅니다 | 모릅니다 |

품기와 거치기는 Orca와 Herdr에서 이미 됩니다. 다섯 도구 모두에 남은 것은 읽기입니다. 지금 지도는 세션이 어느 작업에서 돌았는지 모르고 폴더 경로로만 세션을 구별합니다. 그래서 오케스트레이션 도구로 나란히 띄운 세션들이 사람이 그 도구에서 붙인 작업 이름 없이 지도에 오릅니다. 교수님이 말한 실제 사용에서의 통합도 이 빈 곳에 닿아 있습니다. 사람은 작업 이름으로 기억하고, 지도는 세션 제목과 폴더로만 보여 줍니다.

## 3. 첫 대상: Orca의 worktree 읽기

첫 구현은 Orca의 worktree 목록을 읽어, 같은 worktree에서 돈 세션을 묶고 Orca에서 붙인 이름, 메모, 연결한 이슈와 PR을 지도에 보이는 것입니다([#150](https://github.com/jeff8287/context-flow/issues/150)). 까닭은 넷입니다.

- **이 컴퓨터에서 바로 확인할 수 있습니다.** Orca가 깔려 있고 worktree가 29개 있어, 실제 기록으로 결과를 볼 수 있습니다. Conductor와 Claude Squad는 깔려 있지 않아 문서로만 알고, OpenClaw는 아는 것이 거의 없습니다.
- **읽을 것이 정해진 꼴로 나옵니다.** `orca worktree list --json`이 이름, 메모, 브랜치, 연결한 이슈와 PR을 필드로 줍니다. 앱 데이터의 형식을 거꾸로 읽어야 하는 Conductor보다 깨질 일이 적습니다.
- **Orca는 읽기만 남았습니다.** 품기와 거치기가 이미 되므로, 읽기가 들어가면 한 도구에서 세 방식이 모두 됩니다. 통합을 처음부터 끝까지 보여 줄 수 있는 첫 도구입니다.
- **#123과 이어집니다.** #123은 linked worktree의 세션을 본 저장소의 프로젝트로 묶습니다. #150은 그 위에 Orca가 아는 이름과 연결을 얹습니다. #123이 먼저 들어가야 Orca worktree의 세션이 한 지도에 모입니다.

## 4. 다음 대상과 남은 물음

- **Conductor와 Claude Squad의 읽기.** 둘 다 세션을 worktree 폴더에서 돌려 기록이 평소 자리에 남으므로, 지금도 지도에 오릅니다. #123이 들어가면 worktree 폴더의 자리(`~/conductor/workspaces/`, `~/.claude-squad/worktrees/`)만으로 본 저장소에 묶입니다. 작업 이름까지 읽으려면 Conductor는 앱 데이터의 형식을, Claude Squad는 `state.json`의 형식을 실제 설치에서 확인해야 합니다.
- **Herdr의 읽기.** workspace 이름은 `session-snapshots`에 있지만, Herdr의 workspace는 작업 하나가 아니라 화면 배치에 가깝습니다. 묶음 이름으로 쓸지는 Orca의 결과를 보고 정합니다.
- **Claude Squad를 거치기.** 그 세션의 Claude Code에 Context Flow 훅이 있으면 걸어 둔 조각이 실릴 것으로 보지만, Claude Squad를 깔아 시험해야 합니다.
- **OpenClaw.** 세션 기록의 자리, 품기, 거치기를 아무것도 확인하지 못했습니다. 깔아서 보기 전에는 대상으로 삼지 않습니다.
- **Conductor의 클라우드 workspace.** MCP로 프롬프트를 보낼 수 있지만, 그 세션의 기록은 이 컴퓨터에 없어 지도에 오르지 않습니다. Context Flow가 이 컴퓨터의 기록만 읽는 한 다루지 않습니다.
