# 처음 공유한 뒤 바뀐 것

2026-11-25에 저장소를 처음 공유한 뒤 합쳐진 것을 정리했습니다. 화면에서 새로 할 수 있는 것, 기록을 읽는 법이 바뀐 것, 알아 둘 것의 순서입니다. 자세한 사용법은 각 줄의 문서에 있습니다.

## 갱신하는 법

```sh
git pull
npm install
npm run build
npm run service -- restart   # 서비스로 띄워 두었을 때. 아니면 npm run serve를 다시 돌립니다
```

서비스로 띄워 둔 서버가 업데이트 단추가 든 판이면, 화면의 **업데이트** 단추가 위의 네 줄을 대신합니다. 그 전의 판에서는 한 번만 손으로 돌립니다. Dock의 앱은 다시 설치하지 않아도 됩니다.

데모는 `npm run demo`를 다시 돌리면 새 기록으로 시작합니다. 플러그인은 다시 설치하지 않아도 됩니다.

둘러보기가 든 판으로 갱신하면 화면을 처음 열 때 둘러보기를 한 번 권합니다. 건너뛰기를 누르면 다시 권하지 않습니다.

## 화면에서 새로 할 수 있는 것

| 무엇 | 어디서 | 자세히 | PR |
|---|---|---|---|
| **같은 말 카드·타일·같은 요청 테두리·상태 단추의 흠을 고치고, 예약 표시와 시간 흐름 근거 등급을 더했습니다.** 같은 말 카드의 '허용 기다림'이 대화의 허용 상자 규칙과 겹쳐 넘치던 것과 요약 줄 전체가 빨개지던 것을 고쳤습니다. 지도의 '같은 요청' 테두리가 받지 않은 세션까지 감싸지 않게 받은 타일 묶음마다 나누고, 이름표에 지도 밖 수와 마우스 올림 강조·우클릭 메뉴를 더했습니다. 켜진 상태 단추에 포인터를 올리면 글자가 사라지던 것을 고쳤고, 실패한 타일이 목록과 같은 빨간 `!`와 글자로 보이고 멀리서도 모서리 `!`가 남게 했습니다. 예약이 걸린 세션은 목록 줄과 타일에 **예약** 표시가 붙고 우클릭 메뉴에서 바로 보거나 취소합니다. 시간 흐름 화살표도 지도와 같은 근거 등급 대시로 그리고 접힌 쉼 툴팁과 서랍 범례를 더했습니다. 찾기 칸·입력칸과 한글 조합 중의 `Esc`는 고르기를 풀지 않습니다 | 목록, 지도, 시간 흐름, 알림 카드, 범례 | [USAGE.md](USAGE.md#지도), [USAGE.md](USAGE.md#시간-흐름) | [#181](https://github.com/jeff8287/context-flow/pull/181) |
| **여기서 보낸 말이 실패하면 어디에 있는 세션이든 알립니다.** 대화를 열어 두지 않은 세션의 턴이 실패하면 전에는 '끝났습니다'로 알렸습니다. 이제 까닭과 함께 알리고, 목록과 타일에 **답하지 못함**이나 **예약 실패**로 남습니다. 지도에 없는 프로젝트의 세션도 같습니다. Orca의 채팅으로 넘긴 말만은 Orca가 받은 데까지 압니다. **같은 말 보내기**는 카드 한 장이 세션마다 어떻게 됐는지를 보여 주고, 답하기 전에 실패한 세션에만 다시 보냅니다. **예약한 말은 서버를 다시 시작해도 남고**, 보내지 못한 예약은 적은 그대로 다시 보냅니다. 서버를 끝내며 끊은 턴도 다음 서버가 실패로 알립니다 | 목록, 지도, 알림 카드, 대화창, 서버 `/api/events`의 `sent`, `/api/follow-up/again`, `/api/sent/seen` | [USAGE.md](USAGE.md#알림과-빠른-반영) | [#177](https://github.com/jeff8287/context-flow/pull/177) |
| **오른쪽 단추로 메뉴가 뜨고, 여러 세션을 한 번에 고릅니다.** 세션, 프로젝트, 대화 속의 말, 지도의 선과 빈 곳에서 오른쪽 단추를 누르면 할 수 있는 일이 나옵니다. ⌘(Ctrl)를 누른 채 누르면 하나씩, Shift를 누른 채 누르거나 지도에서 끌면 한꺼번에 고르고, 고른 세션을 함께 열거나 나란히 보거나 지도에서 내리거나 내보내거나 **같은 말을 모두에 보냅니다**. 세션을 목록 맨 위에 **고정**하고, **별명**을 붙이고, 목록에서 **숨깁니다**(이 도구에만 적히고 클라이언트의 기록은 그대로입니다). ⌘ 누르기로 창을 열던 것은 ⌥(Alt) 누르기로 바뀌었습니다 | 왼쪽 목록, 지도, 시간 흐름, 대화창, 서버 `/api/sessions/mark` | [USAGE.md](USAGE.md#우클릭-메뉴와-여러-세션-고르기), [DESIGN.md](DESIGN.md#화면) | [#172](https://github.com/jeff8287/context-flow/pull/172) |
| **에이전트가 밟은 단계가 어느 세션에서나 보이고, 턴이 끝나도 남습니다.** 터미널이나 클라이언트의 앱에서 도는 세션도 지금 실행 중인 단계가 '작업 중' 아래에 나옵니다. 턴이 끝나면 '작업 과정' 줄에 단계 수와 실패 수가 남고, 펼치면 단계가 말과 변경 사이의 제자리에 나옵니다. **Orca에 열려 있는 세션에는 말이 Orca를 거쳐 갑니다.** 이 화면에서 보낸 말이 Orca 창에도 뜨고, 입력칸의 **보낼 곳**에서 '여기서 따로'로 바꾸면 전처럼 이 화면이 직접 이어 씁니다. 보낸 말과 허용 카드가 대화를 다시 그릴 때 사라져 '작업 중'만 남던 것을 고쳤습니다. 다른 프로그램에서 방금 시작한 세션이 '이전 세션' 뒤에 숨지 않게, 마지막으로 움직인 세션 셋은 목록 앞에 늘 보입니다 | 왼쪽 목록, 대화창, 입력칸, 서버 `/api/steps`, `/api/doing`, `/api/talk`, `/api/send` | [USAGE.md](USAGE.md#대화), [ARCHITECTURE.md](ARCHITECTURE.md) | [#166](https://github.com/jeff8287/context-flow/issues/166), [#167](https://github.com/jeff8287/context-flow/issues/167) |
| **대화가 열자마자 읽히고, Orca에서 하는 일이 바로 보입니다.** 따로 뜨는 창은 머리 한 줄(클라이언트, 이름, 상태) 아래에 바로 대화가 나오고(창의 43%이던 대화가 77%), 더 크게 열리며 크기를 기억합니다. 빈자리가 없으면 창들이 지도 높이로 나란히 서고, **나란히 펴기** 단추로 직접 세우거나 되돌립니다. 대화는 마지막 요청부터 열리고, 요청이 위로 밀리면 맨 위에 **요청** 한 줄이 붙으며, 읽는 동안 말이 더해져도 자리를 지키고 **새 내용 ↓**을 띄웁니다. Orca가 돌리는 턴은 지금 실행 중인 단계와 마지막 말을 1초마다 읽어 '작업 중' 아래에 보여 줍니다. 입력칸에 **추론**(Claude Code `--effort`, Codex의 턴 effort) 선택과 **마이크**(말로 쓰기, 한국어·English)가 생겼습니다 | 따로 뜨는 창, 대화창, 입력칸, 서버 `/api/doing` | [USAGE.md](USAGE.md#대화), [USAGE.md](USAGE.md#알림과-빠른-반영) | [#164](https://github.com/jeff8287/context-flow/issues/164) |
| **여러 세션을 따로 뜨는 창으로 함께 엽니다.** 타일이나 세션 줄을 ⌘(Ctrl)를 누른 채 누르면 그 세션이 타일 옆에 작은 창으로 뜹니다(네 개까지). 창은 세션의 색을 띠고 타일과 점선으로 이어집니다. 지도는 2배 넘게 확대하면 타일에 최근의 요청과 답을 여러 개 적습니다. 목록의 세션 줄은 타일과 같은 이름을 두 줄까지 보이고, 클라이언트를 그 표시(Claude, Codex, Gemini, Orca)로 나타내며, '이전 세션'은 열두 개씩 펴고 다시 접습니다. Orca가 worktree 없이 연 폴더의 채팅은 그 폴더의 프로젝트에 듭니다 | 지도, 왼쪽 목록 | [USAGE.md](USAGE.md) 2절 '세션 목록', '여러 세션을 따로 뜨는 창으로 함께 열기' | [#164](https://github.com/jeff8287/context-flow/issues/164) |
| **프로젝트와 세션을 한 목록에서 고릅니다.** 프로젝트 단추의 드롭다운을 없애고, 왼쪽 목록에 프로젝트를 모두 두고 그 아래에 세션을 답니다. 지도에 없는 프로젝트도 줄을 눌러 들여다보고(이름과 상태만 읽습니다), '지도'로 함께 올리고, '이것만'으로 그것만 봅니다. 세션 줄을 누르면 대화가 열리고 앞의 네모만 지도 켜기·끄기입니다. `내 차례`·`작업 중`·`답 기다림`으로 거릅니다. **⌘K**(Ctrl+K)로 프로젝트나 세션 이름을 쳐서 바로 가고, 경로를 쳐서 폴더를 더합니다 | 왼쪽 목록, 서버 `/api/sessions` | [USAGE.md](USAGE.md) 1절 '프로젝트 목록 다루기', 2절 '세션 목록' | [#164](https://github.com/jeff8287/context-flow/issues/164) |
| **두 세션 나란히 보기.** 세션 창 머리의 나란히 보기 단추로 지금 세션을 왼쪽에 고정하고 다른 세션을 오른쪽 창에 띄웁니다. 두 창이 스크롤, 입력 중인 글, `대화`·`터미널`·`맥락` 탭, 답 스트림을 따로 갖고, **옆 창에 걸기**와 끌어 놓기로 조각을 옆 세션에 넘깁니다 | 세션 창, 지도, 독 | [USAGE.md](USAGE.md#대화) | [#162](https://github.com/jeff8287/context-flow/issues/162) |
| **채팅 입력창 편의 기능 (`@` 파일 자동완성·`/` 슬래시 명령·예약 전송).** 입력창에서 `@`로 현재 프로젝트·워크트리 파일(`.gitignore` 반영)을 검색·삽입하고, `/`로 `/fork`·`/summary`·`/terminal`·`/redo`를 실행하며, 작성 중인 글(draft)을 유지합니다. 작업 중인 세션에는 **예약 전송**으로 턴 종료 뒤 자동 전송을 걸고 취소할 수 있습니다 | 세션 창 입력칸, 서버 `/api/session/files`·`/api/follow-up` | [USAGE.md](USAGE.md#대화) | [#161](https://github.com/jeff8287/context-flow/issues/161) |
| **대화창 코드 하이라이팅·Diff 뷰·Mermaid 시각화.** 오프셋 보존형 다국어 문법 하이라이팅과 원클릭 복사 헤더, 파일 변경(`change`) unified diff 컬러링·접기/펼치기, 오프라인 인라인 Mermaid SVG 렌더링(`flowchart`·`sequence`·`state`·`pie`, `소스 보기`·`크게 보기`) 지원 | 대화창 코드블록, 작업 과정 | [USAGE.md](USAGE.md#대화) | [#160](https://github.com/jeff8287/context-flow/issues/160) |
| **세션 내장 실시간 TTY(PTY) 터미널.** 웹/앱 `터미널` 탭을 `xterm.js` + WebSocket(`/api/pty/ws`) + Python `pty` 브리지(파이프 폴백 포함)로 전환해 `Ctrl+C`·창 크기 연동·`여기서 CLI 재개`·`입력칸에 붙이기`·최소화/세션 전환 중 상태 유지 지원 | 플로팅 창 터미널 탭, 서버 `/api/pty` | [README.md](../README.md#무엇을-보여-주나), [USAGE.md](USAGE.md#대화) | [#159](https://github.com/jeff8287/context-flow/issues/159) |
| **Orca 자체 채팅(`client: "orca"`) 연동.** Orca 앱 Chat 탭 기록(`agent-session-domain.db`)을 지도·시간 흐름·목록에 올리고(`adopted_native_id` 중복 제거), `orca agent send`·`wait`로 웹/앱 입력창에서 직접 답장과 조각 이어 보내기 지원 | 지도, 대화창, Orca DB | [USAGE.md](USAGE.md#프로젝트와-세션이-정해지는-법) | [#163](https://github.com/jeff8287/context-flow/issues/163) |
| `/?projects=active` 다중 프로젝트 커맨드 허브와 상단 허브 바, 플로팅 세션 창·최소화 독(`#win-dock`, `Esc`/`Alt+1..6`/`Alt+T`/`Alt+N`), 세션 내장 `터미널` 탭(`>_`, `/api/shell/stream`), `npx` CLI 실행(`--open`) | 웹 허브, 플로팅 창, 터미널 | [README.md](../README.md#내-기록으로-쓰기), [USAGE.md](USAGE.md#1-띄우기) | |
| Orca 사이드바 2D 멀티 프로젝트 그래프(`전체`/`현재`), 카드 본문 미리보기 vs `[↗ 터미널]`/`[▶ 열기]`/`[↗ 폴더]` 분리, 연결선/파일겹침 인스펙터(`#edge-bar`), 2-클릭 조각 걸기, `[웹]` 허브 연동 | Orca 사이드바 패널 | [integrations/orca/README.md](../integrations/orca/README.md) | |
| VS Code / Cursor 확장 (`integrations/vscode/`): Activity Bar 세션 트리(프로젝트별 `응답 필요 N · 작업 중 N`, 최근 세션, 응답 필요 배지와 알림, 세션으로 바로 가기), 중앙 분할 2D 그래프 Webview(`Cmd+Alt+G`, Orca 패널과 같은 그래프 파일), 셸 통합으로 터미널 찾기·포커스·CLI 재개, 창 밖에서 작업 중인 세션은 웹 관제 허브(`/?projects=active&session=…`)로 열기, 서버 바구니·대기 조각 공유, 프로젝트별 `/api/events`로 실시간 갱신, BizRouter `SecretStorage` 상태바 | VS Code / Cursor 확장 | [integrations/vscode/README.md](../integrations/vscode/README.md) | [#158](https://github.com/jeff8287/context-flow/issues/158) |
| 주소 `?session=<세션>`으로 그 세션의 프로젝트와 대화를 열고, `&focus=1`이면 그 세션과 이어진 세션만 앞에 둡니다. 다른 프로그램은 세션 하나가 받은 것, 보낸 것, 걸어 둔 것, 같은 파일을 고친 세션을 근거 등급과 함께 JSON으로 묻습니다(`npm run context -- <세션>`, 키를 보인 `/api/context`) | 주소, 터미널, API | [USAGE.md](USAGE.md) 1절 '다른 프로그램에서 세션 하나의 맥락 묻기' | [#130](https://github.com/jeff8287/context-flow/issues/130) |
| Orca가 작업마다 만든 worktree에서 일한 세션에 Orca에서 붙인 작업 이름이 붙습니다. 세션 목록, 타일 아래 줄, 타일 카드, 대화창 머리에 나오고, 선이 없는 세션은 작업마다 'Orca · 작업 이름' 테로 묶입니다. 메모, 브랜치, 연결한 이슈와 PR은 마우스를 올리면 나옵니다 | 세션 목록, 지도, 대화창 | [USAGE.md](USAGE.md) 1절 '프로젝트와 세션이 정해지는 법', 2절 '지도' | [#150](https://github.com/jeff8287/context-flow/issues/150) |
| linked worktree에서 일한 세션은 타일 아래 줄과 대화창 머리에 브랜치가 나옵니다. 마우스를 올리면 worktree 이름도 나옵니다 | 지도, 대화창 | [USAGE.md](USAGE.md) 1절 '프로젝트와 세션이 정해지는 법', 2절 '지도' | [#123](https://github.com/jeff8287/context-flow/issues/123) |
| 처음 열면 둘러보기를 권합니다. 예시 프로젝트로 Claude와 ChatGPT를 흉내 낸 화면에서 일을 여러 세션에 나눈 뒤, 맥락 흐름에서 지도 읽기, 역추적, 조각 끌어다 넘기기, 확대, 포크, 새 세션, 시간 흐름을 단계마다 안내를 따라 해 봅니다. 내 기록은 읽지 않습니다 | 처음 열 때 뜨는 창, 지도 왼쪽 위 ? 단추 | [TOUR.md](TOUR.md) | |
| 대화에서 고른 글을 결론으로 표시하고, 같은 세션의 앞 결론을 대신한다고 적을 수 있습니다. 결론마다 받은 세션, 지난 결론만 받은 세션, 받지 않은 세션을 보이고, 지난 결론만 받은 세션의 타일에 표시를 답니다. 새 결론은 고른 세션들에 한 번에 걸어 둡니다 | 고른 글의 '결론' 단추, 결론 카드, 지도 | [USAGE.md](USAGE.md) 3절 '결론 표시', [DEMO.md](DEMO.md#20-고친-결론을-아직-받지-않은-세션을-찾는다) | [#128](https://github.com/jeff8287/context-flow/issues/128) |
| 어떤 선에도 닿지 않는 세션을 일한 폴더별로 묶고(둘 이상이면 테와 이름), 같은 때 작업한 세션을 한 줄에 시작한 차례로 띠 위에 놓습니다 | 지도 | [USAGE.md](USAGE.md) 2절 '지도', [WHY.md](WHY.md#39-지도의-꼴) 3.9절 | [#127](https://github.com/jeff8287/context-flow/issues/127) |
| 한 세션이 고친 파일을 다른 세션이 그 뒤에 읽었으면 고친 세션에서 읽은 세션으로 긴 대시 '읽음 N'을 긋습니다. 다섯 세션 이상이 읽는 파일은 선 대신 수로 알려 줍니다 | 지도, 선을 눌렀을 때의 카드, 알아둘 것 | [USAGE.md](USAGE.md) 2절 '지도', [WHY.md](WHY.md#32-증거를-세-등급으로-나눠-다르게-그린다) | [#125](https://github.com/jeff8287/context-flow/issues/125) |
| 같은 요청을 여러 세션에 30분 안에 보냈으면 그 세션들을 지도에서 한 테두리 안에 붙여 세우고 요청 첫머리를 적습니다. 대화창에서는 요청 아래의 '같은 요청 ‹ 1/N ›'로 다른 세션의 답을 차례로 넘겨 봅니다 | 지도, 타일 카드, 대화창 | [USAGE.md](USAGE.md) 2절 '지도', 3절 '같은 요청의 다른 답 보기', [DEMO.md](DEMO.md#19-같은-요청을-받은-두-세션의-답을-견준다) | [#126](https://github.com/jeff8287/context-flow/issues/126) |
| 두 세션이 같은 파일을 30분 안에 서로 이어 고치고 있고 하나가 작업 중이면, 두 타일 사이 점선과 이름표가 경고색으로 바뀌고 알림이 한 번 뜹니다. 타일 아래 표시, 타일 카드, 범례, 시간 흐름 서랍의 띠로도 보입니다 | 지도, 알림, 시간 흐름 서랍 | [USAGE.md](USAGE.md) 2절 '지도', '알림과 빠른 반영' | [#124](https://github.com/jeff8287/context-flow/issues/124) |
| 세션 색을 기록의 계보에서 계산하고, 받은 조각과 붙여넣기 추정을 타일 위에 표시합니다. 두 테마에서 세션색 위 글자와 표시의 대비를 맞췄습니다 | 세션 목록, 지도, 대화 | [DESIGN.md](DESIGN.md#화면), [DEMO.md](DEMO.md#18-어두운-테마에서-계보-색과-받은-조각을-본다) | [#111](https://github.com/jeff8287/context-flow/issues/111) |
| 다른 창에서 나눈 대화가 1~2초 안에 화면에 따라옵니다. 세션이 끝나거나 나를 기다리기 시작하면 카드와 탭 제목, 시스템 알림으로 알려 줍니다 | 왼쪽 위 종 단추 | [USAGE.md](USAGE.md) 2절 '알림과 빠른 반영' | [#8](https://github.com/jeff8287/context-flow/pull/8), [#10](https://github.com/jeff8287/context-flow/pull/10) |
| 말에 그림과 파일을 붙이고, 그 말만 다른 모델로 보냅니다 | 입력칸의 클립 단추와 '모델' | [USAGE.md](USAGE.md) 3절, [DEMO.md](DEMO.md) 11절 | [#11](https://github.com/jeff8287/context-flow/pull/11) |
| 보낸 요청을 고쳐 다시 보냅니다. 원래 세션은 그대로 두고 그 요청 앞에서 새 세션이 갈라져 나옵니다. 마지막 답은 '다시 받기'로 한 번 더 받습니다 | 요청 말풍선에 마우스를 올리면 뜨는 '고쳐 보내기' | [DEMO.md](DEMO.md) 9절 | [#12](https://github.com/jeff8287/context-flow/pull/12) |
| 고른 답이나 세션 끝까지의 대화로 새 세션을 포크합니다. 첫 말에 조각을 붙이고 이름도 정할 수 있습니다 | 답 말풍선의 '여기서 포크하기', 대화창 맨 위 '세션 포크' | [USAGE.md](USAGE.md) 3절, [DEMO.md](DEMO.md) 16절 | [#79](https://github.com/jeff8287/context-flow/issues/79) |
| 대화의 LaTeX 수식(`$…$`, `$$…$$`, `\(…\)`, `\[…\]`)을 수식으로 그리고, 답이 가리키는 프로젝트 폴더 안의 그림을 대화 안에서 보여 줍니다. 금액과 셸 변수의 `$`는 글로 둡니다 | 대화창 | [USAGE.md](USAGE.md) 2절 '화면' | [#89](https://github.com/jeff8287/context-flow/pull/89) |
| 같은 자리에서 갈라진 갈래를 ‹ 1/3 ›으로 넘겨 봅니다 | 고쳐 보낸 요청 아래 | [DEMO.md](DEMO.md) 9절 | [#17](https://github.com/jeff8287/context-flow/pull/17) |
| 지난 대화에 붙어 갔던 그림이 보이고, 고쳐 보낼 때 그림과 파일이 입력칸에 다시 붙습니다 | 대화의 요청 말풍선 | [USAGE.md](USAGE.md) 3절 | [#16](https://github.com/jeff8287/context-flow/pull/16) |
| 화면을 Dock의 앱으로 설치합니다. 서버가 꺼져 있으면 그렇다고 알려 주고, 다시 뜨면 저절로 돌아옵니다 | 왼쪽 위 설치 단추 | [USAGE.md](USAGE.md) 5절 'Dock의 앱으로 쓰기' | [#13](https://github.com/jeff8287/context-flow/pull/13) |
| Codex 데스크톱 앱 없이 씁니다. Claude Code만 쓰거나 Codex를 CLI로만 써도, 세션이 일한 폴더(git 작업 폴더)가 프로젝트로 잡힙니다 | 왼쪽 위 프로젝트 고르기 | [USAGE.md](USAGE.md) 1절 '프로젝트와 세션이 정해지는 법' | [#30](https://github.com/jeff8287/context-flow/pull/30) |
| 읽을 세션이 하나도 없으면 빈 화면 대신 기록을 어디서 찾아봤는지와 할 일을 보여 주고, 첫 세션이 생기면 저절로 이어집니다. 새 세션 창은 이 컴퓨터에 없는 클라이언트를 '찾지 못함'으로 보입니다 | 지도 자리, 새 세션 창 | [USAGE.md](USAGE.md) 1절, 8절 | [#40](https://github.com/jeff8287/context-flow/pull/40) |
| 세션이 하나도 없을 때 화면에서 폴더를 골라 첫 세션을 시작합니다. 홈 폴더부터 폴더를 따라 내려가거나 경로를 적고, 홈 근처의 git 저장소는 바로 고릅니다 | 안내 카드의 '폴더를 골라 첫 세션 시작', 새 세션 | [USAGE.md](USAGE.md) 1절 | [#44](https://github.com/jeff8287/context-flow/pull/44) |
| 프로젝트가 있을 때도 새 세션 창의 '다른 폴더…'로 프로젝트 밖의 폴더(방금 만든 저장소 같은)에서 바로 시작합니다. 어느 프로젝트에도 없는 폴더는 새 프로젝트가 되어 지도에 함께 올라가고, 그 뒤로 프로젝트 목록에 남습니다 | 새 세션 창의 '폴더' | [USAGE.md](USAGE.md) 1절 | [#46](https://github.com/jeff8287/context-flow/pull/46) |
| 이렇게 더한 프로젝트를 목록에서 뺍니다. 한 번 더 묻고, 지도에서도 내립니다. 세션의 기록은 그대로입니다 | 프로젝트 목록의 × | [USAGE.md](USAGE.md) 1절 | [#48](https://github.com/jeff8287/context-flow/pull/48) |
| 목록에서 뺀 프로젝트를 잠시 뜨는 카드의 '되돌리기'로 원래 자리와 지도에 되돌립니다 | 빼고 난 뒤의 카드 | [USAGE.md](USAGE.md) 1절 | [#54](https://github.com/jeff8287/context-flow/pull/54) |
| 프로젝트 목록 맨 위 칸에서 이름이나 경로로 프로젝트를 찾고(↑↓, Enter), `~/` 경로를 쳐서 폴더를 프로젝트로 바로 더합니다. 모든 프로젝트를 ×로 묻지 않고 바로 빼고, Codex 사이드바의 것은 이 목록에서만 빠져 목록 아래 '목록에서 뺀 프로젝트'에서 다시 넣습니다 | 프로젝트 목록 | [USAGE.md](USAGE.md) 1절 '프로젝트 목록 다루기' | [#100](https://github.com/jeff8287/context-flow/pull/100) |
| 새 세션 창에서 모델을 권한과 떼어 고릅니다. 권한은 어느 세션처럼 할지 고르고, 모델은 그 클라이언트가 내주는 모델 가운데서 따로 고릅니다 | 새 세션 창의 '모델'과 '권한' | [USAGE.md](USAGE.md) 3절 | [#56](https://github.com/jeff8287/context-flow/pull/56) |
| 첫 세션 창에서 모델을 고릅니다. 그 클라이언트가 내주는 모델이 목록에 나오고, 고르지 않으면 기본 모델입니다 | 첫 세션 창의 '모델' | [USAGE.md](USAGE.md) 1절 | [#52](https://github.com/jeff8287/context-flow/pull/52) |
| 시간 흐름 서랍을 시간 축으로 확대합니다. Alt(Option)+휠과 핀치는 포인터 자리, `=`·`-`는 한 단계, `\`는 전체에 맞추기, 아래 범위 막대와 눈금 끌기로도 됩니다. 확대할수록 눈금이 잘게 나뉘고 겹쳐 있던 표식과 화살표가 갈라집니다. 턴이 많은 세션은 줌아웃하면 맥락이 오간 자리만, 더 멀리서는 갈라진 자리만 남기고 그 사이 턴들을 '턴 N' 막대로 묶습니다 | 시간 흐름 서랍 | [USAGE.md](USAGE.md) 2절 '시간 흐름' | [#76](https://github.com/jeff8287/context-flow/issues/76) |
| 시간 흐름의 하얀 세로선이 대화창과 같은 시각을 가리킵니다. 대화창을 넘기면 선이 따라가고, 선의 머리를 끌면 대화창이 따라갑니다. 줄 사이 화살표를 누르면 지도의 선처럼 넘어간 것이 대화창에 열립니다 | 시간 흐름 서랍, 대화창 | [USAGE.md](USAGE.md) 2절 '시간 흐름' | [#93](https://github.com/jeff8287/context-flow/issues/93) |
| 시간 흐름이 열려 있으면 대화창 위에 서랍의 다른 세션들이 접힌 목록으로 놓여, 하얀 선의 시각에 하던 일을 한 줄씩 보여 줍니다. 한 줄을 누르면 그 세션이 같은 시각에서 열립니다 | 대화창 위의 '시간 흐름의 다른 세션' | [USAGE.md](USAGE.md) 2절 '시간 흐름' | [#94](https://github.com/jeff8287/context-flow/issues/94) |
| 요청을 고치거나 대화를 되감기 전에 오간 말을, 대화가 갈린 자리에서 펼쳐 봅니다. 거기서도 조각을 담아 다른 세션이나 그 세션 자신에게 보냅니다 | 대화의 점선 줄 '고치기 전의 대화', '되감기 전의 대화' | [DEMO.md](DEMO.md) 10절 | [#26](https://github.com/jeff8287/context-flow/pull/26), [#32](https://github.com/jeff8287/context-flow/pull/32) |
| Claude 데스크톱 앱만 있어도 화면에서 Claude 세션을 시작하고 이어 쓰고 고쳐 보냅니다. 새 세션 창이 쓰는 Claude Code와 로그인 상태를 보여 주고, 걸어 두기에 필요한 플러그인을 단추로 설치합니다 | 새 세션 → Claude Code | [USAGE.md](USAGE.md#macos에서-claude-데스크톱-앱만-쓰는-경우) | [#80](https://github.com/jeff8287/context-flow/issues/80) |
| Gemini CLI 세션의 요청, 답변, 성공한 파일 변경을 읽습니다. 생성과 수정을 구분하고 목록, 지도, 시간 흐름에 마름모로 표시합니다 | 세션 목록, 지도, 시간 흐름 | [USAGE.md](USAGE.md) 1절, [DEMO.md](DEMO.md) 12절 | [#81](https://github.com/jeff8287/context-flow/issues/81) |
| Gemini 데스크톱 앱의 코드 모드(Antigravity)에서 나눈 대화를 읽습니다. Gemini CLI와 따로 'Gemini 앱'으로, 목록, 지도, 시간 흐름에 세모로 표시합니다 | 세션 목록, 지도, 시간 흐름 | [USAGE.md](USAGE.md) 1절, [DEMO.md](DEMO.md) 13절 | [#81](https://github.com/jeff8287/context-flow/issues/81) |
| Gemini CLI와 Gemini 앱 세션에도 조각을 걸어 둡니다. 그 세션에 터미널이나 앱에서 다음 말을 치면 훅이 조각을 싣고, 지도에 실선이 생깁니다. Gemini CLI는 `plugin` 폴더를 확장으로, Gemini 앱은 `plugin/context-flow`를 `agy` 플러그인으로 설치합니다 | 그 세션의 대화창 아래 '다음 말에 싣기', 지도의 타일에 조각 끌어 놓기 | [USAGE.md](USAGE.md) 4절, [DEMO.md](DEMO.md) 12절 | [#81](https://github.com/jeff8287/context-flow/issues/81) |
| Gemini 앱에 든 agy CLI로 나눈 대화를 'agy CLI'로 따로 읽고, 이 화면에서 이어 씁니다. 그 대화가 쓰던 모델로 답하고, 입력칸 아래에서 다른 모델을 고를 수 있고, 파일을 고치거나 명령을 실행하기 전의 허락을 카드로 받습니다. 고쳐 보내기와 새 세션은 Codex와 Claude Code만 됩니다 | 세션 목록, 지도, 시간 흐름, 대화창 | [USAGE.md](USAGE.md) 1절과 3절, [DEMO.md](DEMO.md) 14절 | [#81](https://github.com/jeff8287/context-flow/issues/81) |
| Codex나 Claude Code 세션의 대화창 위 '요약 담기'로, 그 세션의 에이전트가 쓴 지금까지의 요약을 바구니에 담아 다른 세션이나 새 세션에 넘깁니다. 요약은 클라이언트가 저장하지 않는 갈래에서 받고, 그 갈래는 읽기 전용(Codex는 읽기 전용 샌드박스와 승인 없음, Claude Code는 도구 없이 plan 모드)이며 훅, MCP 서버, 플러그인을 쓰지 않습니다. 받은 세션의 기록에 남으면 그 세션에서 나간 선이 생기고 맥락 탭에 '전달 · 요약'으로 나옵니다. Gemini 세션은 요약하지 않습니다 | 대화창 위, 바구니, 맥락 탭, 지도 | [USAGE.md](USAGE.md) 3절과 6절, [DEMO.md](DEMO.md) 15절 | [#81](https://github.com/jeff8287/context-flow/issues/81) |
| 지도를 가까이 확대하면 타일 오른쪽에 위에서 아래로 흐르는 대화 줄이 생기고, 갈라지거나 맥락이 오간 턴만 그 위에 동그라미로 보입니다. 선은 그 턴의 높이에서 나가고 들어오고, 확대할수록 합쳐져 있던 동그라미가 나뉘며 다른 턴의 선이 떨어져 보입니다. 가까이서는 선과 화살표가 화면에서 같은 크기라 확대할수록 화살표끼리 떨어지고, 화살표가 들어오는 자리에는 이름표가 앉지 않습니다. 이름표는 선이 몰린 자리를 비켜 앉고, 비킬 곳이 없으면 작게 줄어듭니다. 한 부모에서 서로 다른 턴 뒤에 갈라진 세션이 지도에서 구별됩니다. 동그라미를 누르면 대화가 그 턴으로 갑니다 | 지도의 +나 휠로 가까이 | [USAGE.md](USAGE.md) 2절 '지도', [DEMO.md](DEMO.md) 11절 '가까이, 멀리', 17절 | [#95](https://github.com/jeff8287/context-flow/issues/95) |
| 코드가 바뀌면 세션 목록 위에 '업데이트' 단추가 나옵니다. 누르면 새 커밋을 받고, 필요하면 `npm install`, 화면 빌드, 서버 다시 띄우기까지 한 뒤 창을 새로 엽니다 | 세션 목록 위 '업데이트' | [USAGE.md](USAGE.md) 5절 '코드가 바뀌었을 때' | [#99](https://github.com/jeff8287/context-flow/pull/99) |
| Codex 앱의 사이드바에 프로젝트가 있어도, 사이드바에 없는 폴더에서 일한 세션을 봅니다. 그 폴더가 프로젝트로 잡혀 프로젝트 목록의 '사이드바에 없는 폴더 · 최근에 일한 순' 아래에 나오고, 어느 클라이언트로 돌렸든 같은 폴더의 세션이 한 지도에 올라옵니다. 전에는 `CONTEXT_FLOW_PROJECTS=folders`로 띄워야 보였습니다 | 프로젝트 목록 | [USAGE.md](USAGE.md) 1절 '프로젝트와 세션이 정해지는 법' | [#101](https://github.com/jeff8287/context-flow/issues/101) |
| agy CLI 세션을 이 화면에서 새로 시작합니다. 새 세션 창과 첫 세션 창에서 agy CLI를 고르면 CLI가 새 대화를 열고, 고른 모델로 답합니다. Codex나 Claude Code 세션에서 담은 조각과 요약을 붙여 agy CLI 세션으로 넘길 수 있습니다. 고쳐 보내기, 포크, 요약 담기는 그대로 Codex와 Claude Code만 됩니다 | 새 세션 창, 지도의 빈 곳에 조각 놓기 | [USAGE.md](USAGE.md) 3절, [DEMO.md](DEMO.md) 14절 | [#103](https://github.com/jeff8287/context-flow/issues/103) |
| Gemini CLI 세션을 이 화면에서 이어 쓰고 새로 시작합니다. agy CLI와 같은 방식(ACP)이고, 파일을 고치거나 명령을 실행하기 전의 허락을 카드로 받습니다. 모델은 고르지 않으면 Gemini CLI에 설정된 대로입니다. API 키나 조직 계정으로 로그인한 Gemini CLI에서 되고, 개인 Google 계정이면 시작할 때 그 까닭을 알려 줍니다. 새 세션의 첫 턴이 실패하면 새 세션 창에 까닭이 나오고 적은 말이 남습니다 | 대화창, 새 세션 창 | [USAGE.md](USAGE.md) 3절, [DEMO.md](DEMO.md) 12절 | [#105](https://github.com/jeff8287/context-flow/issues/105) |

## 기록을 읽는 법이 바뀐 것

같은 기록인데 전에는 틀리게 읽히던 것들입니다. 갱신하면 지도와 대화가 아래처럼 달라져 보일 수 있습니다.

| 기록 | 전 | 지금 | PR |
|---|---|---|---|
| Codex 앱에서 메시지를 고쳐 다시 보낸 스레드 | 고친 뒤의 턴만 읽혀서 앞선 대화가 사라져 보였습니다 | 기록이 여러 파일에 걸쳐 있는 것을 거슬러 읽어 앞선 대화가 모두 나옵니다 | [#21](https://github.com/jeff8287/context-flow/pull/21) |
| 갈라진 세션 | 어느 세션에서 갈라졌는지만 알았습니다 | 어느 요청 앞에서 갈라졌는지도 압니다. 역추적은 그 요청 앞에 나온 조각만 갈라진 세션으로 따라갑니다 | [#17](https://github.com/jeff8287/context-flow/pull/17) |
| 갈라진 세션에 붙여넣은 글 | 원래 세션이 갈라진 뒤에 한 말을 붙여넣어도 물려받은 것으로 쳐서 선이 없었습니다 | 갈라진 자리 뒤의 말을 붙여넣은 것은 붙여넣기 선으로 잡힙니다 | [#22](https://github.com/jeff8287/context-flow/pull/22) |
| Claude Code에서 되감은(`/rewind`) 세션 | 되감아 버린 요청과 답까지 대화로 읽혔습니다 | Claude가 지금 기억하는 대화만 읽힙니다 | [#24](https://github.com/jeff8287/context-flow/pull/24) |
| Claude Code가 대화를 요약한(`/compact`, 자동 요약) 세션 | 요약 글이 사용자의 요청으로 읽혔고, 그 세션에서 고쳐 보내기가 시작하지 못했습니다 | 요약은 요청이 아닙니다. 요약 뒤의 요청은 고쳐 보낼 수 있고, 요약 앞의 요청은 안 되는 까닭을 알려 줍니다 | [#24](https://github.com/jeff8287/context-flow/pull/24) |
| Codex에서 승인을 거절한 파일 변경 | 고친 파일로 셌습니다. 변경 수, 같은 파일 겹침, 작업 과정의 '고친 파일'에 들어갔습니다 | 거절한 변경은 세지 않습니다 | [#82](https://github.com/jeff8287/context-flow/issues/82) |
| 작업 중인 세션의 '지금 고치는 파일' | 새 턴에서 아직 아무 파일도 고치지 않았거나 첫 변경의 승인을 기다리는 동안, 지난 턴에 고친 파일이 나왔습니다 | 이번 턴에 고친 파일만 나오고, 없으면 비어 있습니다 | [#82](https://github.com/jeff8287/context-flow/issues/82) |
| Claude 앱 Code 탭에서 worktree로 연 세션(Codex 사이드바가 없을 때) | worktree(`.claude/worktrees/<이름>`)마다 따로 프로젝트가 됐습니다 | 본 저장소 프로젝트에 나옵니다 | [#80](https://github.com/jeff8287/context-flow/issues/80) |
| Codex의 승인 검토 스레드만 일한 폴더(사이드바가 없을 때) | 세션이 하나도 없는 프로젝트로 목록에 나왔습니다 | 프로젝트로 치지 않습니다 | [#101](https://github.com/jeff8287/context-flow/issues/101) |
| 다른 창(Gemini 앱, 터미널의 agy CLI)에서 허락을 기다리거나 오래 걸리는 명령을 돌리는 대화 | 2분 조용하면 '답 기다림'으로 떨어졌고, 이 화면에서 말을 보낼 수 있었습니다 | 그 클라이언트가 살아 있는 동안 '작업 중'이고, 허락을 기다리면 '!'와 '허용 기다림', 알림이 나옵니다. 그 턴이 끝날 때까지 보내기는 막힙니다. Gemini CLI는 전과 같습니다 | [#109](https://github.com/jeff8287/context-flow/issues/109) |
| 답에 든 코드 블록 | 여는 줄의 언어 이름(```` ```js ````의 `js`)이 견주는 글에 남아, 화면에서 코드까지 복사해 붙인 글이 붙여넣기로 덜 잡히고 클립보드 재현율(#131)에서 옮긴 것으로 세지지 않았습니다 | 코드 블록을 여닫는 줄은 화면에 없으므로 글을 펼 때 뺍니다 | [#132](https://github.com/jeff8287/context-flow/issues/132) |
| 본 저장소 밖에 만든 linked worktree(`git worktree add ../<이름>`, Codex 앱의 `~/.codex/worktrees/…`, Orca 같은 도구가 만든 것)에서 일한 세션 | worktree마다 따로 프로젝트가 됐고, 본 저장소가 사이드바에 있어도 '사이드바에 없는 폴더'로 나왔습니다. 다른 worktree에서 같은 파일을 고친 것은 같은 파일 겹침으로 잡히지 않았습니다 | 본 저장소가 든 프로젝트에 나오고, worktree를 지운 뒤에도 그렇습니다. 같은 파일 겹침은 저장소 안의 경로로 견줍니다 | [#123](https://github.com/jeff8287/context-flow/issues/123) |

## 알아 둘 것

- **⌘(Ctrl)를 누른 채 세션을 누르면 이제 창이 뜨지 않고 그 세션이 골라집니다.** 따로 뜨는 창은 ⌥(Alt) 키를 누른 채 누르거나 우클릭 메뉴에서 엽니다. 이 갱신은 서버도 바뀌므로 서버를 다시 띄워야 고정, 별명, 숨기기가 됩니다(업데이트 단추가 알아서 합니다).
- **서비스로 띄워 둔 서버는 `npm run service -- install`을 한 번 다시 돌립니다.** 서비스가 macOS의 background 우선순위(`ProcessType` `Background`)로 돌아서, 서버가 막 뜬 뒤 큰 프로젝트의 첫 지도가 세 배쯤 늦게 만들어졌고 Orca 패널과 Herdr pane이 '서버가 답하지 않습니다'를 띄웠습니다. 이제 보통 우선순위(`Standard`)로 등록합니다. 업데이트 단추와 `restart`는 등록 파일을 다시 쓰지 않으므로 이번 한 번은 손으로 돌립니다([#134](https://github.com/jeff8287/context-flow/pull/134)).
- **시간 흐름의 갈라진 자리가 옮겨 갈 수 있습니다.** 앞의 답에서 나중에 갈라 낸 세션의 마름모는 이제 그 답이 든 턴의 끝에 찍히고, 누르면 그 턴이 열립니다. 전에는 갈라 낸 시각에 찍히고 다음 요청이 열렸습니다. 지도를 가까이 볼 때의 동그라미와 같은 턴입니다([#95](https://github.com/jeff8287/context-flow/issues/95)).
- 보이는 세션이 없는 프로젝트(보관된 세션만 있는 것 등)를 지도에 함께 올리면 지도가 그려지지 않고 프로젝트 단추도 그대로이던 것을 고쳤습니다([#46](https://github.com/jeff8287/context-flow/pull/46)).
- 타일 아래 줄을 다시 짰습니다. 상태는 작업 중일 때 말고는 잘리지 않습니다. 작은 표시는 한 묶음에 담기고 수는 둘 이상일 때만 붙습니다. 클라이언트 이름 글자는 줄 끝의 모양으로 바뀌었습니다. 동그라미가 Codex, 네모가 Claude Code이고 지도 범례에도 있습니다([#42](https://github.com/jeff8287/context-flow/pull/42)).
- **담아 둔 조각을 다시 담아야 할 수 있습니다.** 앱에서 메시지를 고친 적이 있는 Codex 스레드는 항목 번호가 달라졌습니다. 그런 스레드에서 전에 담아 둔 조각을 보낼 때 "붙인 조각을 기록에서 찾지 못했습니다"가 나오면 그 글을 다시 골라 담으면 됩니다.
- **요청 수가 줄어 보일 수 있습니다.** 되감은 Claude Code 세션은 버려진 턴이 대화에서 빠지고 접힌 줄로 옮겨 갑니다.
- **접힌 말은 대화가 아닙니다.** 에이전트가 더는 기억하지 못하는 말이라서 고쳐 보낼 수 없고, 요청 수와 붙여넣기 찾기에 들어가지 않고, 내보낸 파일에 글이 들어가지 않습니다. 조각은 담아서 보낼 수 있습니다.
- **Codex 데스크톱 앱이 열어 둔 스레드**에는 여전히 이 화면에서 바로 보낼 수 없습니다(걸어 두기를 씁니다). 그런 스레드에서 세션을 갈라 내는 것, 곧 고쳐 보내기는 됩니다.
- 플러그인이 0.1.2가 됐습니다. Codex와 Claude Code에서 하는 일은 그대로라 다시 설치하지 않아도 됩니다. Gemini CLI와 Gemini 앱에는 새로 설치합니다([USAGE.md](USAGE.md) 4절).
- **Codex에서는 훅을 다시 승인해야 할 수 있습니다.** Codex는 승인한 뒤 바뀐 플러그인 훅(0.1.2로 오른 것 포함)을 부르지 않는데, 화면은 승인 기록만 보고 준비됐다고 보였습니다. 이제 서버가 Codex에 훅 상태(`hooks/list`)를 물어 '훅을 승인해야 실립니다'로 알립니다. 터미널의 `/hooks`로 다시 승인합니다([#92](https://github.com/jeff8287/context-flow/pull/92)).
- **업데이트하거나 창을 새로 고칠 때마다 지도에 올려 둔 세션이 처음 상태로 돌아가던 것을 고쳤습니다.** 골라 둔 세션도 그대로 남습니다. 이 고침이 든 판으로 갱신하는 그 한 번은 전의 화면이 적어 둔 것이 없어서 처음 상태로 열립니다([#174](https://github.com/jeff8287/context-flow/pull/174)).
- **업데이트하거나 창을 새로 고친 뒤에 열어 둔 대화와 따로 뜬 창도 다시 열립니다.** 나란히 보기, 독, 창의 자리와 크기, 겹친 순서까지 그대로입니다. 독에 접어 둔 대화는 접힌 채 돌아오고, 그 대화에서 답하지 못한 턴의 표시는 펼쳐 볼 때까지 남습니다. 터미널 탭은 대화 탭으로 돌아옵니다. 이것도 이 판으로 갱신하는 그 한 번은 닫힌 채로 열립니다([#176](https://github.com/jeff8287/context-flow/pull/176)).
- 서비스가 떠 있는 채로 `npm run service -- install`을 다시 돌리면 실패하던 것을 고쳤습니다([#7](https://github.com/jeff8287/context-flow/pull/7)).

## 개발

- PR마다 타입 검사, 시험, 빌드가 돕니다([#7](https://github.com/jeff8287/context-flow/pull/7)). 시험은 모두 지어낸 기록으로 돕니다.
- PR마다 화면도 헤드리스 Chrome에서 눌러 봅니다. `npm run test:browser`가 여러 세션 고르기, 오른쪽 단추 메뉴, 같은 말 보내기, 고정·별명·숨기기를 확인하고, `demo:shots`가 DEMO.md의 단계를 끝까지 밟습니다. 화면이 오류를 내면 둘 다 실패로 끝납니다([#175](https://github.com/jeff8287/context-flow/pull/175)).
- 말로 쓰기의 화면 쪽 동작을 브라우저 시험에 더했습니다. 브라우저의 인식기 자리에 시험의 것을 넣어, 마이크를 열지 않고 들은 말이 적히는 자리, 손으로 고친 글, English로 바꾸기, 끝나는 때, 한 번에 한 입력칸만 듣는 것을 확인합니다. 실제 목소리로 하는 확인은 남아 있습니다([#165](https://github.com/jeff8287/context-flow/issues/165), [#179](https://github.com/jeff8287/context-flow/pull/179)).
- 데모의 그림을 `npm run demo:shots`로 다시 찍습니다. DEMO.md의 단계를 헤드리스 Chrome으로 차례대로 눌러 가며 찍으므로, 그림이 지금 화면과 같고 따라 하기의 단계가 실제로 되는지도 함께 확인됩니다. 이 명령으로 단계 그림을 모두 지금 화면으로 다시 찍었습니다. 데모의 Codex 대역이 화면의 서버가 스레드 목록을 읽는 순간과 겹치면 승인 뒤에 끝나 버리던 것도 고쳤습니다([#36](https://github.com/jeff8287/context-flow/pull/36)).
- Linux 컨테이너처럼 root로 도는 곳에서 `demo:shots`가 Chromium을 띄우지 못하던 것을 고쳤습니다. Chrome이 뜨지 않으면 Chrome이 남긴 말을 함께 알려 주고 뒷정리를 합니다([#39](https://github.com/jeff8287/context-flow/pull/39)).
- 사용자 평가의 설계와 화면을 더했습니다. `npm run study`가 지어낸 기록 둘(갈라진 세션이 많은 것, 나란히 띄운 것)로 지도 조건과 목록 조건의 화면, 기록에서 뽑은 다섯 질문과 정답, 참가자 번호로 순서를 돌리며 답과 시간, 확신, NASA-TLX를 받는 진행 화면을 만들고, `npm run study:analyze`가 조건을 짝지어 견줍니다([EVALUATION.md](EVALUATION.md), [#132](https://github.com/jeff8287/context-flow/issues/132)).
- 붙여넣기 찾기의 정확도를 재는 스크립트(`scripts/paste-eval.ts`, `scripts/clipboard-log.ts`)와 절차를 더했습니다. 판정할 표본과 판정 페이지를 만들고, 두 사람의 판정에서 정밀도와 코헨 카파를, 클립보드 기록에서 재현율을 내고, 기준을 바꿔 가며 그립니다([PASTE-EVAL.md](PASTE-EVAL.md), [#131](https://github.com/jeff8287/context-flow/issues/131)).
- 세션을 나란히 띄워 쓴 정도를 세는 `npm run census`가 읽은 파일의 선도 셉니다. 한쪽이 고친 파일을 다른 쪽이 읽은 쌍, 선도 같이 고친 파일도 같은 요청도 없는 쌍이 결과에 더해졌고, 화면의 요약은 그대로 여덟 줄입니다. 이 컴퓨터의 기록으로 다시 센 값은 [WHY.md의 2절](WHY.md#2-먼저-확인한-것-맥락은-실제로-어떻게-움직이나)에 적었습니다([#122](https://github.com/jeff8287/context-flow/issues/122), [#178](https://github.com/jeff8287/context-flow/pull/178)).
- 사전 연구를 한 자리에서 진행하는 `npm run pilot`을 더했습니다. 참가자 컴퓨터에서 동의, 세션 집계, 실습 과제와 클립보드 기록, 재현율 세기, 평가 과제, 인터뷰를 차례로 안내하고 넘길 파일을 한 폴더에 모읍니다. 진행자 문서와 참가자 안내문이 함께 있습니다([PILOT.md](PILOT.md), [PILOT-PARTICIPANT.md](PILOT-PARTICIPANT.md), [#132](https://github.com/jeff8287/context-flow/issues/132)).
- 세션 옆의 클라이언트 표시가 어디서 온 것이고 누구의 것인지를 README에 적었습니다. Claude, Codex, Gemini, Orca의 표시는 그 클라이언트를 가리키는 데에만 쓰고, 각 회사와 제휴하거나 허락을 받은 것이 아닙니다. Antigravity와 agy CLI는 손으로 비슷하게 그린 그림 대신 세모 도형으로 그립니다([README](../README.md#다른-회사의-이름과-표시), [#168](https://github.com/jeff8287/context-flow/issues/168), [#180](https://github.com/jeff8287/context-flow/pull/180)).
- 실제 클라이언트로 확인한 것과 하지 못한 것은 [WHY.md의 6절](WHY.md#6-한계와-확인하지-못한-것)에 날짜와 함께 적어 두었습니다.
