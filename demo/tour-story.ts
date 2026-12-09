// The first-run tour's made-up project: nobody's real work, written in the records' own formats of Claude Code and
// Codex. demo/tour.ts makes it each time the tour is started; the tour's screens walk through it.
//
// The story: a data-visualisation term project, done with Claude. Long jobs were handed to forks, and by the end the
// project has eight sessions that the Claude app lists under one and the same name.
//   topic       the project's topic is settled at its turn 3; at turn 4 the weeks are planned
//   data        forked after the topic's turn 3. Its conclusion of turn 3 was copied into draft C; at turn 4 it changes it
//   design      forked after the topic's turn 4. At its turn 3 four drafts are to be made apart
//   draftA..D   four forks after the design's turn 3. C was given the conclusion before it changed, A nothing; D is at work
//   chatgpt     the topic's paragraph pasted into ChatGPT, for the first slide. The tool does not read ChatGPT's records,
//               so this talk is written as a Codex thread: on the map it is a Codex session
// Two other projects have a session each, so that the tour begins by choosing the project.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { withoutPieces } from "../packages/core/src/links.ts";
import { noLive } from "../packages/core/src/live.ts";
import { forgetPastes } from "../packages/core/src/paste.ts";
import { buildSnapshot, readCodexProjects } from "../packages/core/src/snapshot.ts";
import { CLAUDE, CODEX, FLOW, GEMINI, HOME, MODEL, ROOT, THREADS, WORK, iso, line, rolloutPath, transcriptPath, useDemoHomes } from "./world.ts";

const MINUTE = 60_000;
const id = (n: number) => "0de07000-0000-4000-8000-" + String(n).padStart(12, "0");

export const PROJECT = "dataviz-final";
/** The tour's sessions by the names its steps use. title: what the Claude app calls the first one; a fork is named
 *  after the session it was forked from there, and after its own first request here. */
export const SESSIONS = {
  topic: { id: id(1), title: "프로젝트 주제 정하기" },
  data: { id: id(2) },
  design: { id: id(3) },
  draftA: { id: id(4) },
  draftB: { id: id(5) },
  draftC: { id: id(6) },
  draftD: { id: id(7) },
  chatgpt: { id: id(8), title: "발표 첫 장 문구" },
} as const;
export type Name = keyof typeof SESSIONS;

/** The topic as the topic session put it: the paragraph copied into ChatGPT. */
export const TOPIC = "주제: 여러 coding agent 세션 사이에서 맥락이 움직인 길을 지도로 그린다. 세션을 여러 개 띄워 일을 나누면 한 세션이 낸 결론을 다른 세션은 모르게 되는데, 이 지도는 어느 세션이 무엇을 받았고 무엇을 아직 모르는지를 한눈에 보여 준다.";
/** What the data session concluded at its turn 3: the paragraph copied into draft C. */
export const DATA_FINDING = "시각화에 쓸 수 있는 데이터는 세 가지입니다. 세션(누가 한 대화인지), 시각(언제 한 말인지), 연결(어느 세션에서 어느 세션으로 넘어갔는지)입니다. token 사용량과 비용은 client마다 남기는 방식이 달라 세 client를 같은 기준으로 견줄 수 없으므로, 이번 프로젝트에는 쓰지 않습니다.";
/** The conclusion as the data session changed it at turn 4: the paragraph the tour carries to draft A. */
export const DATA_UPDATE = "기준을 정했습니다. 쓸 데이터는 세션, 시각, 연결 세 가지 그대로이고, 세션은 다른 세션과 연결이 하나라도 있는 58개만 씁니다. 혼자 시작해 혼자 끝난 세션 84개는 지도에서 뺍니다. token 사용량과 비용은 쓰지 않습니다.";
/** Draft A as it was drawn again with that conclusion: the paragraph the tour carries to a new Codex session. */
export const FIXED_DRAFT = "연결이 있는 세션 58개만 올리고, 타일의 크기는 모두 같게 합니다. 색은 계보를 따라, 갈라져 나온 세션이 원래 세션과 비슷한 색을 받습니다. 타일 아래에는 상태와 client를 적고, 선은 맥락이 넘어간 길을 그립니다.";
/** What ChatGPT was asked, and its answer. */
export const CHATGPT = {
  title: SESSIONS.chatgpt.title,
  prompt: "아래 프로젝트 주제로 발표 첫 장의 제목과 한 줄 소개를 써줘.\n\n" + TOPIC,
  answer: "제목은 ‘맥락의 지도’, 부제는 ‘여러 AI 세션 사이에서 맥락은 어디로 갔나’를 권합니다.\n\n한 줄 소개는 이렇게 쓰면 됩니다.\n\n세션을 나눠 일할 때 흩어지는 결론을, 기록에 남은 흔적으로 지도에 그려 보여 줍니다.",
};
/** What a person copied and pasted: the Claude screen marks where it was copied from and where it went. */
export const PASTES: { from: Name; to: Name; text: string }[] = [
  { from: "data", to: "draftC", text: DATA_FINDING },
  { from: "topic", to: "chatgpt", text: TOPIC },
];
/** The requests the tour sends from this tool's screen, and what the stand-in clients answer to them at once. */
export const LIVE = {
  redraw: {
    prompt: "이 조건에 맞춰 시안을 다시 그려줘",
    answer: "받은 조건에 맞춰 다시 그렸습니다. 쓸 수 없는 token 사용량과 비용은 뺐습니다.\n\n" + FIXED_DRAFT,
  },
  fork: {
    prompt: "타일을 둥근 점으로 바꾼 변형도 그려줘",
    answer: "둥근 점 변형입니다. 세션을 점으로, 연결을 선으로 그립니다. 점이 작아서 세션 58개가 한 화면에 들어오지만, 세션 이름은 마우스를 올려야 보입니다.",
  },
  build: {
    prompt: "이 시안대로 화면 뼈대를 만들어줘",
    answer: "화면 뼈대를 만들었습니다.\n\n- index.html: 왼쪽 세션 목록, 가운데 지도, 오른쪽 대화\n- map.ts: 타일과 선을 그리는 자리\n\n받은 시안의 규칙(같은 크기의 타일, 계보를 따르는 색, 상태와 client 표시)을 그대로 옮겼습니다.",
  },
};
/** The answers set for those requests, as the stand-ins read them (demo/agent.ts). */
export const ANSWERS = Object.values(LIVE).map((one) => ({ when: one.prompt, say: one.answer }));

interface Said { at: number; user?: string; text?: string; edit?: { path: string; lines: string[] }; bash?: string; end?: boolean }
type Row = Record<string, unknown> & { uuid?: string };
/** A session written. ends: for each request of it, where in rows the turn it began ends. */
interface Written { id: string; rows: Row[]; way: { type: string; id: string; via: string }[]; ends: number[] }

/** The project's folders and the clients' homes, with no session in them yet. */
function makeEmpty(): { id: string; name: string; root: string } {
  rmSync(HOME, { recursive: true, force: true });
  useDemoHomes();
  const project = { id: "tour-" + PROJECT, name: PROJECT, root: join(WORK, PROJECT) };
  const others = ["algorithm-study", "personal-blog"].map((name) => ({ id: "tour-" + name, name, root: join(WORK, name) }));
  for (const one of [...others, project]) {
    mkdirSync(one.root, { recursive: true });
    writeFileSync(join(one.root, "NOTES.md"), "# " + one.name + "\n\n맥락 흐름 둘러보기가 만든 빈 작업 폴더입니다.\n");
  }
  mkdirSync(CODEX, { recursive: true });
  mkdirSync(FLOW, { recursive: true });
  // the Codex app's sidebar (the other two projects first), an empty list of threads, and the plugin in every client
  writeFileSync(join(CODEX, ".codex-global-state.json"), JSON.stringify({ "local-projects": Object.fromEntries([...others, project].map((one) => [one.id, { name: one.name, rootPaths: [one.root] }])), "thread-project-assignments": {} }));
  const db = new DatabaseSync(join(CODEX, "state_5.sqlite"));
  db.exec(THREADS);
  db.close();
  mkdirSync(join(CODEX, "plugins", "cache", "demo", "context-flow"), { recursive: true });
  writeFileSync(join(CODEX, "config.toml"), '[hooks.state."context-flow@demo:hooks/hooks.json:user_prompt_submit:0:0"]\ntrusted = true\n');
  mkdirSync(join(CLAUDE, "plugins"), { recursive: true });
  writeFileSync(join(CLAUDE, "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "context-flow@demo": [{ scope: "user" }] } }));
  mkdirSync(join(GEMINI, "extensions", "context-flow"), { recursive: true });
  writeFileSync(join(GEMINI, "extensions", "context-flow", ".gemini-extension-install.json"), JSON.stringify({ source: join(ROOT, "plugin"), type: "link" }));
  return project;
}

/** Writes the tour's records under the demo's home (CONTEXT_FLOW_DEMO_HOME), checks that the map reads them as the
 *  tour has it, and says what the tour's screens are to be told of them. */
export async function makeTourRecords(now = Date.now()) {
  const project = makeEmpty();
  forgetPastes();

  /** One Claude Code session. from: the session it was forked from (cut by upTo). As Claude Code does it, a fork's
   *  record begins with a line that says where it came from and the parent's records copied as they were, and it
   *  has no title of its own. */
  function claudeSession(session: { id: string; title?: string }, said: Said[], from?: Written, cwd = project.root): Written {
    const copied = (from?.rows ?? []).map((row) => ({ ...row, sessionId: session.id }));
    const way = from ? [...from.way, { type: "claude_code_session", id: from.id, via: "fork" }] : [];
    const own: Row[] = [];
    const ends: number[] = [];
    let before: string | null = copied.at(-1)?.uuid ?? null;
    said.forEach((row, n) => {
      if (row.user !== undefined && own.length) ends.push(copied.length + own.length);
      const more = { cwd, sessionId: session.id, timestamp: iso(row.at), uuid: session.id + "-" + n, parentUuid: before };
      before = more.uuid;
      if (row.user !== undefined) {
        own.push({ type: "user", ...more, message: { role: "user", content: row.user } });
        return;
      }
      const use = row.edit ? { type: "tool_use", id: "tool-" + n, name: "Edit", input: { file_path: row.edit.path } }
        : row.bash ? { type: "tool_use", id: "tool-" + n, name: "Bash", input: { command: row.bash } } : null;
      own.push({ type: "assistant", ...more, message: { role: "assistant", model: MODEL.claude, stop_reason: row.end ? "end_turn" : "tool_use", content: [...(row.text ? [{ type: "text", text: row.text }] : []), ...(use ? [use] : [])] } });
      if (row.edit) {
        const added = row.edit.lines.filter((one) => one.startsWith("+")).length;
        const removed = row.edit.lines.filter((one) => one.startsWith("-")).length;
        before = session.id + "-" + n + "r";
        own.push({ type: "user", ...more, uuid: before, parentUuid: more.uuid, timestamp: iso(row.at + 2000), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool-" + n, content: "ok" }] },
          toolUseResult: { filePath: row.edit.path, structuredPatch: [{ oldStart: 1, oldLines: removed + 1, newStart: 1, newLines: added + 1, lines: row.edit.lines }] } });
      }
    });
    ends.push(copied.length + own.length);
    const head = from
      ? line({ type: "derived-from", v: 1, sessionId: session.id, sessions: way }) + copied.map(line).join("")
      : line({ type: "summary", summary: session.title, leafUuid: session.id + "-0" });
    const path = transcriptPath(cwd, session.id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, head + own.map(line).join(""));
    return { id: session.id, rows: [...copied, ...own], way, ends };
  }
  /** A session up to its turn-th request and that request's answer: what a fork made after it takes along. */
  const upTo = (written: Written, turn: number): Written => ({ ...written, rows: written.rows.slice(0, written.ends[turn - 1]) });

  /** One Codex thread: its line in the list of threads, and its rollout file. */
  function codexThread(thread: { id: string; title: string; at: number }, prompt: string, answer: string): void {
    const turn = "turn-1";
    const item = (at: number, body: unknown) => line({ timestamp: iso(at), type: "event_msg", payload: { type: "item_completed", turn_id: turn, completed_at_ms: at, item: body } });
    const text = line({ timestamp: iso(thread.at), type: "session_meta", payload: { id: thread.id, cwd: project.root } })
      + line({ timestamp: iso(thread.at), type: "turn_context", payload: { cwd: project.root, model: MODEL.codex, approval_policy: "on-request", sandbox_policy: { type: "workspace-write" } } })
      + line({ timestamp: iso(thread.at), type: "event_msg", payload: { type: "task_started", turn_id: turn } })
      + item(thread.at, { type: "UserMessage", content: [{ type: "text", text: prompt }] })
      + item(thread.at + 40_000, { type: "AgentMessage", phase: "final_answer", content: [{ type: "Text", text: answer }] })
      + line({ timestamp: iso(thread.at + 45_000), type: "event_msg", payload: { type: "task_complete", turn_id: turn } });
    const path = rolloutPath(thread.id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    const db = new DatabaseSync(join(CODEX, "state_5.sqlite"));
    db.prepare("insert into threads (id, rollout_path, cwd, title, name, model, created_at_ms, updated_at_ms, thread_source, source, archived, first_user_message, attached_thread_parent_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(thread.id, path, project.root, thread.title, thread.title, MODEL.codex, thread.at, thread.at + 45_000, null, "cli", 0, prompt, null);
    db.close();
  }

  const S = SESSIONS;
  const file = (name: string) => join(project.root, name);
  const at = (minutesAgo: number) => now - minutesAgo * MINUTE;

  // the other projects' sessions
  claudeSession({ id: id(20), title: "DP 문제 풀이" }, [
    { at: at(2900), user: "백준 12865 평범한 배낭 문제를 DP로 푸는 법을 설명해줘." },
    { at: at(2899), text: "물건을 하나씩 보며 '이 무게까지 담을 때 얻는 가장 큰 가치'를 표에 채워 갑니다.", end: true },
  ], undefined, join(WORK, "algorithm-study"));
  claudeSession({ id: id(21), title: "블로그 글 다듬기" }, [
    { at: at(1500), user: "블로그 글의 맞춤법과 띄어쓰기를 봐줘." },
    { at: at(1499), text: "고칠 곳 일곱 군데를 찾았습니다. 대부분 띄어쓰기입니다.", end: true },
  ], undefined, join(WORK, "personal-blog"));

  // the topic: settled at turn 3 (the data session is forked there), the weeks planned at turn 4 (the design session is forked there)
  const topic = claudeSession(S.topic, [
    { at: at(330), user: "데이터 시각화 기말 프로젝트 주제를 정해야 해. 조건은 직접 모은 데이터, 인터랙티브 시각화, 3인 팀, 3주야. 후보를 몇 개 줘." },
    { at: at(329), text: "조건에 맞는 후보 네 가지입니다.\n\n1. 서울 지하철 시간대별 혼잡도: 공개 자료가 많지만 선행 작업도 많습니다.\n2. 공공자전거 대여소별 이용량: 지도 위에 그리기 좋고, 역시 흔한 주제입니다.\n3. 우리 팀의 메신저 대화 패턴: 직접 모은 데이터지만 개인정보를 가려야 합니다.\n4. 우리가 매일 쓰는 coding agent의 세션 기록: 직접 모은 데이터이고, 팀이 실제로 겪는 문제를 다룹니다.\n\n직접 모은 데이터라는 조건에는 3번과 4번이 맞습니다.", end: true },
    { at: at(322), user: "4번이 재밌겠다. 우리 팀은 Claude Code, Codex, Gemini CLI를 다 쓰는데, 세션 기록으로 뭘 보여 줄 수 있어?" },
    { at: at(321), text: "세션을 여러 개 띄워 일을 나누면, 한 세션이 낸 결론을 다른 세션은 모릅니다. 사람이 복사해 옮기거나 다시 설명해야 하고, 그러다 빠뜨린 것은 나중에야 드러납니다.\n\n세 client 모두 기록에 다음을 남깁니다.\n\n- 세션마다 주고받은 말과 그 시각\n- 어느 세션이 어느 세션에서 갈라졌는지\n- 다른 세션에서 받아 온 글\n\n이것을 그리면 맥락이 어디서 어디로 움직였고, 어느 세션이 무엇을 아직 모르는지 볼 수 있습니다.", end: true },
    { at: at(312), user: "좋아, 그걸로 하자. 주제를 한 문단으로 정리하고 할 일을 나눠줘." },
    { at: at(311), text: "정리했습니다.\n\n" + TOPIC + "\n\n할 일은 셋입니다.\n\n1. 데이터 준비: 세 client의 기록 형식을 조사하고, 하나로 읽는 parser를 만들어 팀 기록에 돌립니다. 기록 형식이 제각각이라 가장 오래 걸립니다.\n2. 화면 설계: 무엇을 보여 줄지 정하고 시안을 만들어 비교합니다.\n3. 발표 준비\n\n데이터 준비는 다른 일을 기다리지 않으니 지금 따로 시작하는 것을 권합니다.", end: true },
    { at: at(300), user: "일정도 짜줘. 중간 점검은 11월 26일, 최종 발표는 12월 7일이야." },
    { at: at(299), text: "3주 일정입니다.\n\n- 1주차 (~11/23): 데이터 준비. 기록 형식 조사와 parser\n- 2주차 (~11/30): 화면 설계와 시안 비교. 11/26 중간 점검에서 시안을 보입니다.\n- 3주차 (~12/6): 고른 시안 구현과 발표 준비\n\n화면 설계는 데이터 형식이 정해지기를 기다리지 않고 지금 시작해도 됩니다.", end: true },
  ]);

  claudeSession(S.data, [
    { at: at(305), user: "데이터 준비를 맡아줘. 세 client가 기록을 어디에 어떤 형식으로 남기는지부터 조사해줘." },
    { at: at(303), text: "세 client의 기록 폴더부터 보겠습니다.", bash: "ls ~/.codex/sessions ~/.claude/projects ~/.gemini/tmp" },
    { at: at(298), text: "형식은 셋 다 다릅니다.\n\n- Codex: ~/.codex/sessions의 rollout 파일(JSONL). thread 목록은 state_5.sqlite에 있습니다.\n- Claude Code: ~/.claude/projects/<폴더>/<세션>.jsonl. fork한 세션은 첫 줄에 어디서 왔는지를 적습니다.\n- Gemini CLI: ~/.gemini/tmp/<프로젝트>/chats의 JSON 파일 하나에 대화 전체가 들어 있습니다.\n\n세 형식 모두 말마다 시각이 있습니다.", end: true },
    { at: at(288), user: "세 형식을 하나로 읽는 parser를 만들어줘." },
    { at: at(282), edit: { path: file("data/parse.ts"), lines: ["+export function readCodex(path: string): Session[] { … }", "+export function readClaude(path: string): Session[] { … }", "+export function readGemini(path: string): Session[] { … }"] } },
    { at: at(276), edit: { path: file("data/schema.md"), lines: ["+sessions: id, client, title, started_at", "+messages: session, role, at, text", "+links: from_session, from_message, to_session, kind"] } },
    { at: at(275), text: "data/parse.ts를 만들었습니다. client마다 읽는 함수를 두고, 결과는 sessions, messages, links 세 표로 나눠 씁니다. 표의 형식은 data/schema.md에 적었습니다.", end: true },
    { at: at(268), user: "우리 팀 기록 2주치에 돌려보고, 시각화에 쓸 수 있는 것과 없는 것을 정리해줘." },
    { at: at(266), bash: "node data/parse.ts ~/team-logs --out data/" },
    { at: at(262), text: "2주치를 읽었습니다. 세션 142개, 말 3,870개, 세션 사이 연결 61개입니다.\n\n" + DATA_FINDING + "\n\n정리한 파일은 data/sessions.csv, data/messages.csv, data/links.csv입니다.", end: true },
    { at: at(220), user: "142개를 다 지도에 올릴 거야? 쓸 세션의 기준을 정해줘." },
    { at: at(218), bash: "node data/count-links.js data/links.csv" },
    { at: at(216), text: DATA_UPDATE + "\n\n기준에 맞춘 파일은 data/sessions-linked.csv입니다.", end: true },
  ], upTo(topic, 3));
  const design = claudeSession(S.design, [
    { at: at(294), user: "화면 설계를 맡아줘. 무엇을 보여 줘야 하는지부터 정리해줘." },
    { at: at(292), text: "주제의 핵심 질문에 답하려면 화면이 네 가지를 보여 줘야 합니다.\n\n1. 세션이 어디서 갈라졌는지\n2. 맥락이 어느 세션에서 어느 세션으로 넘어갔는지\n3. 지금 어느 세션이 일하고 있는지\n4. 그 일들이 언제 일어났는지", end: true },
    { at: at(284), user: "이걸 그리는 기법들을 비교해줘." },
    { at: at(282), text: "네 가지 기법을 견줘 봤습니다.\n\n- 지도(node-link): 갈라짐과 넘어간 맥락이 선으로 바로 보입니다. 세션이 많으면 선이 엉킵니다.\n- 시간축(timeline): 언제 일어났는지가 잘 보입니다. 어디서 갈라졌는지는 덜 보입니다.\n- 표(matrix): 세션이 많아도 칸이 정돈됩니다. 흐름을 따라가기 어렵습니다.\n- 원형(chord): 연결의 양이 한눈에 보입니다. 순서와 시각은 보이지 않습니다.", end: true },
    { at: at(240), user: "하나로 고르기 어렵네. 네 가지를 시안으로 따로 뽑아서 비교하자. 시안마다 볼 기준을 정해줘." },
    { at: at(238), text: "시안을 견줄 기준 네 가지입니다.\n\n1. 어디서 갈라졌는지가 보이는가\n2. 넘어간 맥락과 못 받은 세션이 구별되는가\n3. 세션이 많아도 읽히는가\n4. 시간 순서가 보이는가\n\n시안 넷은 서로를 기다릴 필요가 없으니, 각각 다른 세션에서 동시에 만들면 됩니다.", end: true },
  ], upTo(topic, 4));

  const drafts = upTo(design, 3);
  claudeSession(S.draftA, [
    { at: at(236), user: "시안 A를 지도 방식으로 그려줘. 세션은 타일, 연결은 선이야." },
    { at: at(233), edit: { path: file("drafts/a-map.md"), lines: ["+# 시안 A: 지도", "+타일 = 세션, 선 = 연결", "+타일 크기 = token 사용량, 타일 색 = 비용"] } },
    { at: at(232), text: "지도 시안입니다.\n\n- 세션 하나를 타일 하나로 그립니다.\n- 맥락이 넘어간 곳을 선으로 잇습니다.\n- 타일의 크기는 그 세션의 token 사용량에 비례합니다.\n- 타일의 색은 비용이 클수록 진하게 합니다.", end: true },
  ], drafts);
  claudeSession(S.draftB, [
    { at: at(235), user: "시안 B를 시간축 방식으로 그려줘. 가로축이 시간이고 세션마다 한 줄이야." },
    { at: at(231), text: "시간축 시안입니다.\n\n- 세션마다 가로줄 하나를 둡니다.\n- 말이 오간 때를 그 줄 위에 점으로 찍습니다.\n- 맥락이 넘어간 것은 두 줄 사이의 화살표로 그립니다.", end: true },
    { at: at(210), user: "세션이 많으면 어떻게 돼?" },
    { at: at(209), text: "줄이 화면을 넘칩니다. 세로로 스크롤해야 하고, 멀리 떨어진 두 줄 사이의 화살표는 따라가기 어렵습니다. 지도와 함께 아래에 펼치는 보조 화면으로 쓰는 편이 낫습니다.", end: true },
  ], drafts);
  claudeSession(S.draftC, [
    { at: at(228), user: "시안 C를 표 방식으로 그려줘. 쓸 수 있는 데이터는 아래와 같아.\n\n" + DATA_FINDING },
    { at: at(225), text: "표 시안입니다.\n\n- 행과 열 모두 세션입니다. 세션 142개를 모두 올립니다.\n- 한 세션에서 다른 세션으로 맥락이 넘어갔으면 그 칸에 표시합니다.\n- 받은 데이터 세 가지만 썼습니다.", end: true },
  ], drafts);
  claudeSession(S.draftD, [
    { at: at(233), user: "시안 D를 원형 방식으로 그려줘. 세션을 원 위에 놓고 연결을 호로 이어." },
    { at: at(229), text: "원형 시안입니다.\n\n- 세션을 시작한 차례대로 원 위에 놓습니다.\n- 맥락이 넘어간 두 세션을 호로 잇습니다.\n- 호의 굵기는 넘어간 글의 양입니다.", end: true },
    { at: at(10), user: "호가 너무 겹쳐. 겹침이 가장 적은 순서를 찾아줘." },
    { at: at(7), text: "가능한 순서를 차례로 바꿔 보며 겹침을 세겠습니다.", edit: { path: file("drafts/d-circle.md"), lines: ["+## 순서 찾기", "+시작 순서, 계보 순서, 연결 수 순서를 견줌"] } },
    { at: now - 40_000, text: "호가 겹치는 수를 세는 중입니다.", bash: "node drafts/count-crossings.js" },
  ], drafts);
  codexThread({ id: S.chatgpt.id, title: CHATGPT.title, at: at(200) }, CHATGPT.prompt, CHATGPT.answer);
  // Claude Code says what each of its live processes is at in a small file: the process that serves the tour stands in
  // for draft D's, so draft D is at work for as long as the tour lasts
  mkdirSync(join(CLAUDE, "sessions"), { recursive: true });
  writeFileSync(join(CLAUDE, "sessions", process.pid + ".json"), JSON.stringify({ pid: process.pid, sessionId: S.draftD.id, status: "busy", statusUpdatedAt: Date.now() }));

  // read once the way the screen reads it: the tour's steps count on these links being there
  forgetPastes();
  const { projects, assigned } = readCodexProjects();
  const whole = await buildSnapshot(projects.filter((one) => one.name === PROJECT), assigned, now, [], [], noLive);
  const { sessions, links } = whole.snapshot;
  const count = (kind: string) => links.filter((link) => link.kind === kind).length;
  if (count("fork") !== 6 || count("paste") !== 2 || sessions.length !== 8) throw new Error("둘러보기의 예시 기록이 예상과 다르게 읽힙니다: 세션 " + sessions.length + "개, fork " + count("fork") + "개, 붙여넣기 " + count("paste") + "개");
  const forkOf = (child: string) => links.find((link) => link.kind === "fork" && link.to.sessionId === child)?.from;
  const parents: [Name, Name][] = [["data", "topic"], ["design", "topic"], ["draftA", "design"], ["draftB", "design"], ["draftC", "design"], ["draftD", "design"]];
  for (const [child, parent] of parents) if (forkOf(S[child].id)?.sessionId !== S[parent].id) throw new Error("둘러보기의 fork가 다른 세션에서 갈라진 것으로 읽힙니다: " + child);
  if (forkOf(S.data.id)?.itemId === forkOf(S.design.id)?.itemId) throw new Error("데이터 준비와 화면 설계가 주제 세션의 같은 turn에서 갈라진 것으로 읽힙니다");
  const pasted = (to: Name) => links.find((link) => link.kind === "paste" && link.to.sessionId === S[to].id)?.from.sessionId;
  if (pasted("draftC") !== S.data.id || pasted("chatgpt") !== S.topic.id) throw new Error("둘러보기의 붙여넣기가 다른 세션에서 온 것으로 읽힙니다");

  const titles = Object.fromEntries((Object.keys(S) as Name[]).map((name) => [name, sessions.find((session) => session.id === S[name].id)?.title ?? ""]));
  return {
    project: PROJECT,
    ids: Object.fromEntries((Object.keys(S) as Name[]).map((name) => [name, S[name].id])) as Record<Name, string>,
    /** what each session is called on the map */
    titles: titles as Record<Name, string>,
    texts: { topic: TOPIC, finding: DATA_FINDING, update: DATA_UPDATE, fixed: FIXED_DRAFT },
    prompts: { redraw: LIVE.redraw.prompt, fork: LIVE.fork.prompt, build: LIVE.build.prompt },
    chatgpt: CHATGPT,
    claude: claudeView(project.root),
  };
}

// ---------- the Claude sessions as the Claude-like screen shows them ----------

interface Tool { name: string; target: string; added: number; removed: number }
interface Message {
  uuid: string;
  role: "user" | "assistant";
  at: number;
  text: string;
  tools: Tool[];
  /** taken along from the parent when the session was forked */
  inherited: boolean;
  /** an answer copied from: where it was pasted, and when */
  copied?: { to: Name; at: number };
  /** a request pasted into: the session the pasted text came from */
  pasted?: Name;
}
export interface ClaudeView { id: string; title: string; parent: string | null; running: boolean; messages: Message[] }

/** The project's Claude Code sessions, each with what was said in it and what it did, which of it came with the fork,
 *  and where a person copied and pasted. */
function claudeView(root: string): ClaudeView[] {
  const folder = join(CLAUDE, "projects", root.replace(/[^a-zA-Z0-9]/g, "-"));
  const read = (existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".jsonl")) : []).map((name) => readTalk(join(folder, name), root));
  const byId = new Map(read.map((session) => [session.id, session]));
  for (const session of read) {
    const parent = new Set(session.parent ? byId.get(session.parent)?.uuids ?? [] : []);
    for (const message of session.messages) message.inherited = parent.has(message.uuid);
  }
  const named = (name: Name) => byId.get(SESSIONS[name].id);
  for (const paste of PASTES) {
    const start = paste.text.slice(0, 40);
    const source = named(paste.from)?.messages.find((message) => !message.inherited && message.role === "assistant" && message.text.includes(start));
    const target = named(paste.to)?.messages.find((message) => !message.inherited && message.role === "user" && message.text.includes(start));
    if (target) target.pasted = paste.from;
    // pasted somewhere that is not a Claude session (ChatGPT): when is said by the time the Codex thread stands for
    if (source) source.copied = { to: paste.to, at: target?.at ?? source.at + 60_000 };
  }
  return read.map(({ uuids: _, ...session }) => session);
}

function readTalk(path: string, root: string): ClaudeView & { uuids: string[] } {
  const rows = readFileSync(path, "utf8").split("\n").filter(Boolean).map((row) => JSON.parse(row));
  const messages: Message[] = [];
  const tools = new Map<string, Tool>();
  for (const row of rows) {
    const content = row.message?.content;
    const base = { uuid: String(row.uuid ?? ""), at: Date.parse(row.timestamp ?? "") || 0, inherited: false, tools: [] as Tool[] };
    if (row.type === "user") {
      const blocks: any[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
      for (const block of blocks.filter((one) => one?.type === "tool_result")) {
        const tool = tools.get(block.tool_use_id);
        const lines: string[] = (row.toolUseResult?.structuredPatch ?? []).flatMap((hunk: any) => hunk.lines ?? []);
        if (tool) {
          tool.added = lines.filter((one) => one.startsWith("+")).length;
          tool.removed = lines.filter((one) => one.startsWith("-")).length;
        }
      }
      const raw = blocks.filter((one) => one?.type === "text").map((one) => String(one.text)).join("\n");
      if (raw) messages.push({ ...base, role: "user", text: withoutPieces(raw).trim() });
      continue;
    }
    if (row.type !== "assistant" || !Array.isArray(content)) continue;
    const used = content.filter((one: any) => one?.type === "tool_use").map((one: any) => {
      const tool = { name: String(one.name), target: String(one.input?.file_path ?? one.input?.command ?? "").replace(root + "/", ""), added: 0, removed: 0 };
      tools.set(one.id, tool);
      return tool;
    });
    messages.push({ ...base, role: "assistant", text: content.filter((one: any) => one?.type === "text").map((one: any) => one.text).join("\n\n"), tools: used });
  }
  const last = rows.findLast((row) => row.type === "user" || row.type === "assistant");
  return {
    id: path.split("/").pop()!.replace(".jsonl", ""),
    title: rows.find((row) => row.type === "summary")?.summary ?? messages.find((message) => message.role === "user")?.text.slice(0, 40) ?? "",
    parent: rows.find((row) => row.type === "derived-from")?.sessions?.at(-1)?.id ?? null,
    running: last?.type === "assistant" && last.message?.stop_reason === "tool_use",
    messages,
    uuids: rows.map((row) => String(row.uuid ?? "")).filter(Boolean),
  };
}
