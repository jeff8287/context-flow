# context-flow 플러그인

맥락 흐름 화면에서 걸어 둔 조각을, 받는 세션에 **다음 말을 칠 때** 함께 실어 보내는 훅 하나입니다. Codex(데스크톱 앱, CLI), Claude Code, Gemini 앱과 앱에 든 agy CLI가 같은 플러그인(`context-flow` 폴더)을 쓰고, Gemini CLI는 이 `plugin` 폴더를 확장으로 설치해 같은 훅 스크립트를 부릅니다.

## 하는 일

1. 화면에서 조각을 붙이고 '다음 말에 싣기'를 누르면 서버가 조각을 `~/.context-flow/pending/<받는 세션 id>/<조각 id>.json`에 둡니다.
2. 그 세션에 말을 치면(어디서 치든) 클라이언트가 훅 `hooks/along.sh`를 부릅니다. Codex와 Claude Code는 `UserPromptSubmit`, Gemini CLI는 `BeforeAgent`로 부릅니다. Gemini 앱과 agy CLI는 모델을 부르기 전마다 `PreInvocation`으로 부르고, 훅은 한 턴의 첫 호출(`invocationNum`이 0)에서만 조각을 가져갑니다. 걸린 것이 하나도 없으면 여기서 바로 끝납니다. node를 띄우지 않습니다.
3. 걸린 것이 있으면 `hooks/along.mjs`가 그 세션의 조각을 가져가 클라이언트가 받는 모양으로 냅니다. Gemini 앱에는 `injectSteps`의 시스템 메시지로, 나머지에는 `additionalContext`로 냅니다. 가져간 조각은 `~/.context-flow/transfers.jsonl`에 한 줄씩 적습니다(`via: "hook"`).
4. 화면은 받은 세션의 기록에서 조각의 표식(`<context-piece id="…">`)을 찾았을 때만 실선을 그립니다. Codex는 developer 메시지로, Claude Code는 `hook_additional_context` 첨부로 남깁니다. Gemini CLI는 사용자 메시지 안의 `<hook_context>` 부분으로, Gemini 앱은 사용자 입력 바로 뒤의 시스템 메시지 단계로 남깁니다.

훅은 화면에서 조각을 걸어 둔 세션에서만 무언가를 합니다. 나머지 세션에서는 걸린 것이 있는지만 보고 끝나며, 아무것도 기록하지 않습니다.

## 설치

저장소의 `plugin` 폴더가 마켓플레이스입니다. 아래 경로를 저장소를 받아 둔 곳으로 바꿔 주세요.

Codex

```sh
codex plugin marketplace add /path/to/context-flow/plugin
codex plugin add context-flow@context-flow
```

그다음 훅을 한 번 승인해야 합니다. 터미널에서 `codex`를 열면 "Hooks need review"가 뜨고(또는 `/hooks`), 거기서 context-flow의 훅을 승인합니다. 승인 전부터 열려 있던 데스크톱 스레드는 앱을 끝냈다 다시 연 뒤부터 훅을 부릅니다. 스크립트나 `hooks.json`을 고치면 판 번호를 올려 다시 설치하고 다시 승인합니다. Codex는 승인한 뒤 정의가 바뀐 훅을 부르지 않습니다.

Claude Code

```sh
claude plugin marketplace add /path/to/context-flow/plugin
claude plugin install context-flow@context-flow
```

사용자 범위로 설치됩니다. 마켓플레이스와 켬 표시가 `~/.claude/settings.json`(`extraKnownMarketplaces`, `enabledPlugins`)에 적힙니다. Codex와 달리 훅을 따로 승인하는 단계는 없습니다. 다만 터미널에서 처음 여는 폴더는 Claude Code가 폴더를 신뢰하는지 먼저 묻습니다.

Claude Code는 마켓플레이스를 추가한 폴더를 그 경로 그대로 읽습니다. 저장소를 옮기거나 지우면 플러그인은 설치 목록에 남아도 불러지지 않고(`claude plugin list`의 failed to load), 화면도 Claude Code에 훅이 없다고 보입니다. 그때는 `claude plugin marketplace remove context-flow`를 실행한 뒤 위의 두 명령을 새 경로로 다시 실행하거나, 화면의 설치 단추를 누릅니다.

PATH에 `claude`가 없고 Claude 데스크톱 앱만 있으면, 화면의 **새 세션 → Claude Code → Context Flow 플러그인 설치**를 누릅니다. 서버가 앱에 든 Claude Code로 위의 두 명령을 사용자 범위로 실행합니다.

Gemini CLI

```sh
gemini extensions install /path/to/context-flow/plugin
```

Gemini CLI가 그 폴더를 믿는지 묻고, 믿는다고 하면 확장을 `~/.gemini/extensions/context-flow`에 복사합니다. 저장소를 고쳐 가며 쓰려면 `install` 대신 `gemini extensions link /path/to/context-flow/plugin`으로 연결합니다. 확장은 Gemini CLI가 시작할 때 읽으므로, 설치 전부터 열려 있던 Gemini CLI는 다시 시작합니다.

Gemini 앱

```sh
/Applications/Gemini.app/Contents/Helpers/agy plugin install /path/to/context-flow/plugin/context-flow
```

`~/.gemini/config/plugins/context-flow`에 복사되고 바로 켜집니다. 끄고 켜는 것은 `agy plugin disable context-flow`, `agy plugin enable context-flow`나 앱 설정의 플러그인 항목에서 합니다. 저장소 하나에서만 쓰려면 이 폴더를 그 저장소의 `.agents/plugins/context-flow`에 두어도 됩니다. agy CLI는 앱에 든 실행 파일이라 같은 플러그인을 씁니다.

지우기

```sh
codex plugin remove context-flow@context-flow
codex plugin marketplace remove context-flow
claude plugin uninstall context-flow@context-flow
claude plugin marketplace remove context-flow
gemini extensions uninstall context-flow
/Applications/Gemini.app/Contents/Helpers/agy plugin uninstall context-flow
```

## 알아 둘 것

- **긴 조각.** Claude Code는 훅이 더한 글이 10,000자를 넘으면 짧은 미리보기로 바꿉니다. 그래서 훅이 9,000자 안에 맞춥니다. 제 몫을 넘는 조각은 앞부분만 싣고 전체를 `~/.context-flow/pieces/<조각 id>.txt`에 둔 뒤 그 경로를 적습니다. Codex는 46,000자를 통째로 받는 것을 확인했고 40,000자까지 그대로 싣습니다. Gemini CLI 0.72는 훅이 더한 글의 길이를 제한하지 않아 Codex처럼 40,000자까지 싣습니다. Gemini 앱(1.150.3)은 시스템 메시지를 모델에 보낼 때 48 KiB에서 자릅니다. 그래서 한글이 한 글자에 3바이트여도 그 안에 드는 15,000자까지 싣습니다.
- **Gemini CLI의 꺾쇠.** Gemini CLI는 훅이 더한 글의 `<`와 `>`를 `&lt;`, `&gt;`로 바꿔 요청에 붙입니다. 모델과 기록에는 바뀐 모양으로 가고, 화면은 기록을 읽을 때 되돌려 표식을 찾습니다.
- **node.** 훅은 node로 돕니다. 화면의 서버가 조각을 걸어 둘 때 제가 도는 node의 경로를 `~/.context-flow/node`에 적어 두고, 훅이 그것을 먼저 씁니다. 데스크톱에서 시작한 클라이언트는 PATH에 node가 없을 수 있기 때문입니다. 찾지 못하면 `~/.context-flow/hook.log`에 한 줄 남기고 말은 그대로 갑니다.
- **말을 막지 않습니다.** 어떤 경우에도 그렇습니다. 잘못되면 조용히 끝나고 조각은 다음 말을 기다립니다.
- **환경 변수.** `CONTEXT_FLOW_HOME`으로 `~/.context-flow` 대신 다른 폴더를 쓸 수 있고, `CONTEXT_FLOW_NODE`로 훅이 돌 node를 정할 수 있습니다. 데모가 이 둘을 씁니다.

## 확인한 것 (2026-11-25, macOS)

- Codex CLI 0.166.0과 데스크톱 앱에 든 엔진 0.171.0-alpha.13이 플러그인의 UserPromptSubmit 훅을 부르고, 훅이 낸 `additionalContext`가 그 턴에 실립니다.
- Codex 데스크톱 앱이 쥔 스레드에서, 훅을 승인하고 앱을 끝냈다 다시 연 뒤의 첫 말에 걸어 둔 조각이 실렸습니다.
- Claude Code 2.1.331에 위 명령으로 설치했고, 터미널에서 대화형으로 연 세션에 걸어 둔 조각이 실렸습니다.
- 2026-12-03에 Claude 데스크톱 앱 Code 탭(내장 Claude Code 2.1.334)의 로컬 세션에서도, 사용자 범위로 설치한 이 훅이 불려 걸어 둔 조각이 실렸습니다. 같은 내장 실행 파일로 빈 설정 폴더에 마켓플레이스를 더하고 플러그인을 설치했습니다.
- 두 쪽 모두 받은 세션의 기록에 표식이 남고 화면에 실선이 생겼습니다.
- 2026-12-03, Gemini 앱 1.150.3. 확인용 저장소의 `.agents/`에 둔 PreInvocation 훅이 사용자 입력 바로 뒤에 시스템 메시지 단계를 남겼고, 모델이 그 안의 표식을 되짚었습니다. 도구를 쓴 턴에서는 두 번째 모델 호출의 `invocationNum`이 1이었고, 그때 낸 빈 답은 아무 단계도 남기지 않았습니다. 4만 자짜리 조각은 기록에는 통째로 남았지만 모델에는 48 KiB에서 잘려 갔습니다.
- 같은 날 이 `context-flow` 폴더를 확인용 저장소의 `.agents/plugins/`에 두고 조각 하나를 걸어 둔 뒤 앱에서 말을 쳤습니다. 앱을 다시 켜지 않아도 훅이 불려 조각이 실렸고, 모델이 조각의 글을 되짚었고, 받은 대화의 기록에서 표식을 찾아 실선이 생겼습니다. 이때 앱의 훅 프로세스에는 환경 변수를 넘길 수 없어 `hooks.json`의 명령 앞에 `CONTEXT_FLOW_HOME`을 붙인 사본을 썼습니다. `agy plugin install`이 `~/.gemini/config/plugins/context-flow`에 복사하는 것은 홈을 바꾼 시험 폴더에서만 확인했습니다.
- 2026-12-03, agy CLI 1.5.5. 확인용 저장소의 `.agents/hooks.json`에 둔 PreInvocation 훅을 CLI 대화에서도 불렀습니다. 넘어오는 값은 앱과 같은 `conversationId`, `invocationNum`에 `rootConversationId`가 더 있습니다. 사용자 범위로 설치한 플러그인이 CLI 대화에 조각을 싣는 것은 확인하지 못했습니다.
- 2026-12-03, Gemini CLI 0.72.0. 개인 Google 계정 로그인이 거절되고 API 키가 없어, 모델이 조각을 받아 답하는 것까지는 확인하지 못했습니다. 따로 만든 `GEMINI_CLI_HOME`에 이 폴더를 확장으로 연결하거나 설치하고 가짜 API 키로 돌려, BeforeAgent 훅이 불려 조각을 가져가고 세션 기록의 사용자 메시지에 `<hook_context>`로 남는 것까지 확인했습니다.
- 2026-12-04, 이 컴퓨터의 실제 홈에 위의 명령대로 설치하고, 서비스로 띄운 서버에서 조각을 걸어 둔 뒤 그 클라이언트에서 말을 쳤습니다([#115](https://github.com/jeff8287/context-flow/issues/115)).
  - agy CLI 1.5.24. `agy plugin install`로 설치한 플러그인이 터미널의 `agy --conversation <id> -p …`(print 모드)에도 불려 조각이 실렸습니다. 받은 대화의 기록에 표식이 남았고, 화면의 그 대화에 실선이 생겼고, 모델이 조각의 글(Gemini 앱 대화의 답 한 줄)을 그대로 답했습니다.
  - Gemini 앱 1.150.3. 같은 플러그인으로, 앱 창에서 친 말에 조각이 실렸습니다. 앱은 그 턴에 'Hook Json PreInvocation' 단계를 보였고, 기록에 표식이 남아 실선이 생겼습니다. agy CLI 대화의 요청 한 줄(한국어)을 조각으로 걸었을 때 모델이 그 글을 글자 그대로 답했습니다. 사본에 `CONTEXT_FLOW_HOME`을 붙이지 않아도, 서비스로 띄운 서버의 저장소(`~/.context-flow`)를 그대로 썼습니다.
  - Gemini CLI 0.72.0. `gemini extensions install … --consent`로 설치하니 화면이 확장을 '준비됨'으로 읽었습니다. 이 컴퓨터의 설정은 개인 계정 로그인이라 모델을 부르기 전에 거절되고 BeforeAgent 훅도 불리지 않았습니다. 같은 명령으로 따로 만든 `GEMINI_CLI_HOME`에 설치하고 가짜 API 키로 돌리면, 훅이 조각을 가져가고 기록에 `<hook_context>`로 남은 뒤 API 오류로 그 요청이 되감겼습니다.

저장소의 데모(`npm run demo`)는 클라이언트를 대역으로 바꾸되 이 훅 스크립트는 그대로 부릅니다.
