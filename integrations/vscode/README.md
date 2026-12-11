# Context Flow — VS Code / Cursor 확장 ([`#158`](https://github.com/jeff8287/context-flow/issues/158))

열린 모든 VS Code / Cursor 작업 폴더의 코딩 에이전트 세션(Claude Code, Codex, Gemini CLI, Antigravity)을 한 **2D 지도**로 보고, 카드 한 번으로 대화 미리보기·조각 큐잉·터미널 포커스/재개를 바로 이어가는 로컬 확장입니다.

## 주요 기능

- **Activity Bar 세션 트리** (`Context Flow`): 열린 작업 폴더별로 응답 대기·작업 중·쉬는 세션을 상태 우선순위로 정렬해 보여 줍니다.
- **중앙 탭 2D 그래프** (`Cmd+Shift+G` / `Ctrl+Shift+G`, `contextFlow.openGraph`):
  - 왼쪽 2D 캔버스에서 프로젝트별 구역, 전달(`transfer`)·파일 읽기(`read`)·같은 파일 수정(`overlaps`) 연결, 지연(`2분+ 조용`) 및 이전 결론 경고(`!결론`)를 한눈에 확인합니다.
  - **카드 본문 클릭**은 오른쪽 분할 패널(`#detail`)에서 대화와 조각만 미리 봅니다(갑자기 터미널이 튀지 않음).
  - **`[↗ 터미널]`** 은 해당 폴더/세션에 붙은 VS Code/Cursor 통합 터미널로 포커스합니다.
  - **`[▶ 열기]`** 는 닫힌 CLI 세션(`claude --resume`, `codex resume`, `gemini --resume`, `agy`)을 새 통합 터미널에서 바로 재개합니다.
  - **`[↗ 웹]`** 및 헤더 **`[웹]`** 버튼은 다중 프로젝트 웹 커맨드 허브(`http://127.0.0.1:8801/?projects=active`)를 엽니다.
- **2-클릭 바구니 큐잉 & 연결선 인스펙터**: 선(전달·파일 겹침)을 클릭하면 양쪽 세션의 정확한 발화 위치로 이동하고, 대화를 긁어 담은 조각을 다른 터미널 세션에 `[📥 방금 담은 조각 걸기]` 한 번으로 걸 수 있습니다.
- **BizRouter 상태바**: `VS Code SecretStorage`에 사용량 조회 키를 안전하게 저장해 잔여 크레딧·미청구 금액을 표시합니다.

## 로컬 설치 (VS Code & Cursor)

먼저 공유 모듈을 동기화한 뒤 확장 디렉터리를 심볼릭 링크로 연결하고 IDE를 다시 불러옵니다(`Developer: Reload Window`).

```bash
node integrations/sync.mjs

# VS Code
ln -s "$(pwd)/integrations/vscode" "$HOME/.vscode/extensions/context-flow"

# Cursor
ln -s "$(pwd)/integrations/vscode" "$HOME/.cursor/extensions/context-flow"
```

> Context Flow 서버가 `http://127.0.0.1:8801` 이외의 주소에서 돌고 있다면 설정의 `contextFlow.serverUrl`을 바꾸면 됩니다.

## 검증

```bash
node --disable-warning=ExperimentalWarning --test integrations/test/vscode.test.mjs integrations/test/integrations.test.mjs
```
