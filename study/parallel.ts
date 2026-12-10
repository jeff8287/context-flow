// The record of sessions run side by side, made up for the evaluation (#132): one repository, a worktree for each
// task, Claude Code in each. The person decided the cancellation rule yesterday in one session and handed it on to two
// of today's by pasting it; two did not get it. Two change one file at the same time, one of them still at work. A plan
// one session wrote is read by others. One waits to be allowed a change. Times are set back from the moment it is made.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { folderName } from "../packages/core/src/claude.ts";
import type { ClaudeLive, Live } from "../packages/core/src/live.ts";
import { noLive } from "../packages/core/src/live.ts";

const MINUTE = 60_000;

/** The rule decided yesterday: what two sessions are given, and two are not. */
export const RULE_TEXT = "취소는 이용 시작 24시간 전까지 받고, 그 전에 취소하면 전액을, 24시간 안에 취소하면 절반을 환불합니다. 취소가 되면 예약한 사람에게 바로 알림을 보내고, 좌석은 곧바로 다시 예약할 수 있게 엽니다.";

const PLAN = "# 예약 취소 작업 나누기\n\n- API: POST /reservations/{id}/cancel (취소 API 만들기)\n- 화면: 예약 목록의 취소 버튼과 확인 창 (취소 화면 만들기)\n- 환불: 결제 취소 요청과 상태 기록 (환불 처리)\n- 알림: 취소 알림 문구 (알림 문구 쓰기)\n";

/** One row of a transcript: what the person said, or what the agent said and did (an edit, a read), and when. */
interface Row { at: number; user?: string; say?: string; edit?: { path: string; lines: string[] }; read?: string; end?: boolean }

const line = (value: unknown) => JSON.stringify(value) + "\n";

/** A Claude Code session's transcript, named after its title, in the folder its client files it under. */
function session(claude: string, id: string, cwd: string, title: string, rows: Row[]): void {
  let text = line({ type: "summary", summary: title, leafUuid: id + "-0" });
  let before: string | null = null;
  rows.forEach((row, n) => {
    const more = { cwd, sessionId: id, timestamp: new Date(row.at).toISOString(), uuid: id + "-" + n, parentUuid: before };
    before = more.uuid;
    if (row.user !== undefined) {
      text += line({ type: "user", ...more, message: { role: "user", content: row.user } });
      return;
    }
    const use = row.edit ? { type: "tool_use", id: "tool-" + n, name: "Edit", input: { file_path: row.edit.path } } : row.read ? { type: "tool_use", id: "tool-" + n, name: "Read", input: { file_path: row.read } } : null;
    text += line({ type: "assistant", ...more, message: { role: "assistant", model: "claude-study", stop_reason: row.end ? "end_turn" : "tool_use", content: [...(row.say ? [{ type: "text", text: row.say }] : []), ...(use ? [use] : [])] } });
    if (row.edit) {
      const added = row.edit.lines.filter((one) => one.startsWith("+")).length;
      const removed = row.edit.lines.filter((one) => one.startsWith("-")).length;
      text += line({ type: "user", ...more, uuid: id + "-" + n + "r", parentUuid: before, timestamp: new Date(row.at + 2000).toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool-" + n, content: "ok" }] }, toolUseResult: { filePath: row.edit.path, structuredPatch: [{ oldStart: 1, oldLines: removed + 1, newStart: 1, newLines: added + 1, lines: row.edit.lines }] } });
      before = id + "-" + n + "r";
    }
  });
  const path = join(claude, "projects", folderName(cwd), id + ".jsonl");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** A linked worktree of the repository, as git makes one: a folder whose .git file names its place in the repository. */
function worktree(repo: string, name: string, branch: string): string {
  const tree = join(dirname(repo), "seat-app-" + name);
  const gitDir = join(repo, ".git", "worktrees", name);
  mkdirSync(gitDir, { recursive: true });
  writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/" + branch + "\n");
  mkdirSync(tree, { recursive: true });
  writeFileSync(join(tree, ".git"), "gitdir: " + gitDir + "\n");
  return tree;
}

/** Make the record under base (its Claude Code home, and the folders the sessions worked in), and say which sessions
 *  are at work or wait to be allowed something as the map is made (what a live process would say). */
export function writeParallel(base: string, now: number): { claude: string; live: Live } {
  const claude = join(base, "claude");
  const repo = join(base, "work", "seat-app");
  mkdirSync(join(repo, ".git"), { recursive: true });
  writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
  const api = worktree(repo, "cancel-api", "feat/cancel-api");
  const ui = worktree(repo, "cancel-ui", "feat/cancel-ui");
  const refund = worktree(repo, "refund", "feat/refund");
  const notify = worktree(repo, "notify", "feat/notify");
  const ago = (minutes: number) => now - minutes * MINUTE;
  const plan = join(repo, "docs", "PLAN.md");
  session(claude, "s-rule", repo, "취소 정책 정하기", [
    { at: ago(26 * 60), user: "예약 취소 정책을 정해줘. 기한, 환불, 알림, 좌석을 어떻게 할지." },
    { at: ago(26 * 60 - 2), say: "정리하면 이렇습니다.\n\n" + RULE_TEXT, end: true },
    { at: ago(25 * 60), user: "이 작업을 나눠서 docs/PLAN.md에 적어줘." },
    { at: ago(25 * 60 - 1), edit: { path: plan, lines: PLAN.split("\n").filter(Boolean).map((one) => "+" + one) } },
    { at: ago(25 * 60 - 2), say: "docs/PLAN.md에 네 갈래로 나눠 적었습니다.", end: true },
  ]);
  const model = (path: string, step: string) => ({ path, lines: ["-    pass", "+    # " + step, "+    reservation.status = 'cancelled'"] });
  session(claude, "s-api", api, "취소 API 만들기", [
    { at: ago(180), user: "아래 정책대로 예약 취소 API를 만들어줘.\n\n" + RULE_TEXT },
    { at: ago(179), read: plan },
    { at: ago(170), edit: model(join(api, "app", "reservations.py"), "취소 기한 확인") },
    { at: ago(169), say: "취소 기한을 확인하는 부분을 넣었습니다.", end: true },
    { at: ago(15), user: "취소된 예약의 상태도 바꿔줘." },
    { at: ago(12), edit: model(join(api, "app", "reservations.py"), "상태 바꾸기") },
  ]);
  session(claude, "s-ui", ui, "취소 화면 만들기", [
    { at: ago(150), user: "예약 목록에 취소 버튼과 확인 창을 만들어줘." },
    { at: ago(140), edit: { path: join(ui, "web", "CancelButton.tsx"), lines: ["+export function CancelButton() {", "+  return <button>예약 취소</button>;", "+}"] } },
    { at: ago(139), say: "취소 버튼과 확인 창을 만들었습니다. 환불 금액 안내는 아직 비워 두었습니다.", end: true },
  ]);
  session(claude, "s-refund", refund, "환불 처리", [
    { at: ago(100), user: "취소된 예약의 환불을 처리해줘. 결제 취소 요청을 보내고 상태를 기록해." },
    { at: ago(99), read: plan },
    { at: ago(20), edit: model(join(refund, "app", "reservations.py"), "환불 요청") },
    { at: ago(19), say: "결제 취소를 요청하려면 payments.py도 고쳐야 합니다. 고쳐도 될까요?" },
  ]);
  session(claude, "s-notify", notify, "알림 문구 쓰기", [
    { at: ago(90), user: "이 정책에 맞춰 취소 알림 문구를 써줘.\n\n" + RULE_TEXT },
    { at: ago(86), edit: { path: join(notify, "app", "messages.py"), lines: ["+CANCELLED = '예약이 취소되었습니다. 환불 금액은 정책에 따라 안내드립니다.'"] } },
    { at: ago(85), say: "취소 알림 문구를 넣었습니다.", end: true },
  ]);
  session(claude, "s-tests", repo, "예약 API 테스트 정리", [
    { at: ago(30 * 60), user: "예약 API 테스트를 파일별로 정리해줘." },
    { at: ago(30 * 60 - 3), say: "테스트를 예약, 조회, 좌석 셋으로 나눴습니다.", end: true },
  ]);
  session(claude, "s-logs", repo, "로그 형식 바꾸기", [
    { at: ago(3 * 24 * 60), user: "로그를 JSON 한 줄 형식으로 바꿔줘." },
    { at: ago(3 * 24 * 60 - 2), say: "로그 설정을 JSON 형식으로 바꿨습니다.", end: true },
  ]);
  // what the processes would say: the API session at work, the refund one waiting to be allowed an edit
  const claudeLive = new Map<string, ClaudeLive>([["s-api", { status: "busy", waitingFor: null, at: now }], ["s-refund", { status: "waiting", waitingFor: "permission to edit payments.py", at: now }]]);
  return { claude, live: { ...noLive, claude: claudeLive } };
}
