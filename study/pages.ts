// The two pages of the evaluation (#132) that are not the map: the session list a client shows (the condition the map
// is compared with), and the page that runs a person through the questions and keeps what they answered.
import type { Bundle } from "../packages/core/src/bundle.ts";
import { mainSession } from "../packages/core/src/session-colours.ts";
import type { Task } from "./tasks.ts";

/** Text safe inside a page's <script type="application/json">. */
const embedded = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/** The condition without the map: the sessions in a list, the one at work last first, with when each was last at work,
 *  as a client's sidebar has them; one pressed shows its talk, what was asked and answered and the files changed, and
 *  the files its turns read after another session changed them (a client shows its tool calls). Whether a session is
 *  at work, or waits to be allowed something, is said at the end of its talk, where a client says it. */
export function listPage(bundle: Bundle, name: string): string {
  const snap = bundle.snapshot;
  const sessions = snap.sessions.filter(mainSession).sort((one, other) => other.updatedAt - one.updatedAt)
    .map((session) => ({ id: session.id, title: session.title, client: session.client, cwd: session.cwd, branch: session.worktree?.branch ?? null, updatedAt: session.updatedAt, activity: session.activity, needs: session.needs ?? null }));
  const reads = snap.links.filter((link) => link.kind === "read").map((link) => ({ sessionId: link.to.sessionId, at: link.to.at, path: link.path }));
  const items = bundle.items.map((item) => ({ sessionId: item.sessionId, kind: item.kind, at: item.at, text: item.text, path: item.path ?? null }));
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>' + name + "</title><style>" + LIST_STYLE + '</style></head><body><aside id="list"></aside><main id="talk"><p class="hint">왼쪽에서 세션을 고르면 대화가 열립니다.</p></main>' +
    '<script id="data" type="application/json">' + embedded({ madeAt: bundle.madeAt, sessions, reads, items }) + "</script><script>" + LIST_SCRIPT + "</script></body></html>\n";
}

const LIST_STYLE = "body{margin:0;display:flex;height:100vh;font:14px/1.55 -apple-system,'Apple SD Gothic Neo',sans-serif;color:#111827}" +
  "aside{width:280px;flex:none;overflow:auto;border-right:1px solid #e5e7eb;background:#f9fafb;padding:8px}aside button{display:flex;justify-content:space-between;gap:8px;width:100%;padding:8px 10px;border:0;border-radius:8px;background:none;text-align:left;font:inherit;cursor:pointer}" +
  "aside button:hover,aside button.on{background:#e5e7eb}aside small{flex:none;color:#6b7280}.live{color:#2563eb}main{flex:1;overflow:auto;padding:16px 22px}.hint{color:#6b7280}h2{margin:0 0 2px;font-size:16px}.where{margin:0 0 14px;color:#6b7280;font-size:12px}" +
  ".msg{margin:10px 0;padding:8px 12px;border-radius:10px;white-space:pre-wrap;word-break:break-word}.prompt{background:#eef2ff;margin-left:15%}.answer{background:#fff;border:1px solid #e5e7eb}.change,.read{font:12px/1.5 ui-monospace,Menlo,monospace;color:#374151;background:#f3f4f6}.state{margin-top:14px;color:#b45309;font-weight:600}";

/** What runs in the list page. */
const LIST_SCRIPT = String.raw`
const data = JSON.parse(document.getElementById("data").textContent);
const ago = (at) => { const minutes = Math.max(0, Math.round((data.madeAt - at) / 60000)); return minutes < 60 ? minutes + "분 전" : minutes < 1440 ? Math.round(minutes / 60) + "시간 전" : Math.round(minutes / 1440) + "일 전"; };
const list = document.getElementById("list");
const talk = document.getElementById("talk");
for (const session of data.sessions) {
  const button = document.createElement("button");
  const name = document.createElement("span");
  name.textContent = session.title;
  const when = document.createElement("small");
  when.textContent = session.activity === "running" ? "작업 중" : ago(session.updatedAt);
  if (session.activity === "running") when.className = "live";
  button.append(name, when);
  button.onclick = () => { list.querySelectorAll(".on").forEach((one) => one.classList.remove("on")); button.classList.add("on"); show(session); };
  list.append(button);
}
function show(session) {
  talk.textContent = "";
  const title = document.createElement("h2");
  title.textContent = session.title;
  const where = document.createElement("p");
  where.className = "where";
  where.textContent = session.client + " · " + session.cwd + (session.branch ? " · " + session.branch : "");
  talk.append(title, where);
  const rows = [...data.items.filter((one) => one.sessionId === session.id), ...data.reads.filter((one) => one.sessionId === session.id).map((one) => ({ kind: "read", at: one.at, text: "", path: one.path }))].sort((one, other) => one.at - other.at);
  for (const row of rows) {
    const box = document.createElement("div");
    box.className = "msg " + row.kind;
    box.textContent = row.kind === "change" ? "파일 고침 " + row.path + "\n" + row.text : row.kind === "read" ? "파일 읽음 " + row.path : row.text;
    talk.append(box);
  }
  const state = session.needs === "approval" ? "허락을 기다리는 중" : session.needs === "input" ? "대답을 기다리는 중" : session.activity === "running" ? "작업 중" : "";
  if (state) {
    const line = document.createElement("p");
    line.className = "state";
    line.textContent = state;
    talk.append(line);
  }
}
`;

/** A record shown in the evaluation: its two pages (the map, the list), its sessions to choose from, its questions. */
export interface Stimulus { key: string; name: string; map: string; list: string; sessions: { id: string; title: string }[]; tasks: Task[] }

/** The page that runs a person through the evaluation. The person's number (?p=N) says which condition comes first and
 *  which record goes with which condition, so that both orders and both pairings come round as often. Each block:
 *  the condition's page beside the questions; a question is timed from when it is shown until it is answered, and is
 *  followed by how sure the person is (1 to 7); the block ends with NASA-TLX's six scales (0 to 100). What is given is
 *  kept in the browser as it is given, and exported as a file at the end. */
export function runPage(stimuli: Stimulus[]): string {
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>맥락 흐름 평가</title><style>' + RUN_STYLE + '</style></head><body><div id="app"></div>' +
    '<script id="data" type="application/json">' + embedded({ stimuli }) + "</script><script>" + RUN_SCRIPT + "</script></body></html>\n";
}

const RUN_STYLE = "body{margin:0;height:100vh;font:15px/1.6 -apple-system,'Apple SD Gothic Neo',sans-serif;color:#111827}#app{height:100%}.page{max-width:720px;margin:0 auto;padding:40px 24px}" +
  ".work{display:flex;height:100%}.work iframe{flex:1;border:0;border-right:1px solid #e5e7eb}.ask{width:340px;flex:none;overflow:auto;padding:18px}.ask h3{margin:0 0 4px;font-size:13px;color:#6b7280;font-weight:600}.question{margin:0 0 12px;font-weight:600}" +
  ".options label{display:block;padding:5px 6px;border-radius:6px;cursor:pointer}.options label:hover{background:#f3f4f6}.scale{display:flex;gap:6px;margin:8px 0}.scale label{flex:1;text-align:center;padding:6px 0;border:1px solid #d1d5db;border-radius:6px;cursor:pointer}" +
  "button{margin-top:12px;padding:8px 14px;border:0;border-radius:8px;background:#111827;color:#fff;font:inherit;cursor:pointer}button:disabled{background:#9ca3af;cursor:default}.tlx label{display:block;margin:14px 0 2px;font-weight:600}.tlx small{display:block;color:#6b7280;font-weight:400}.tlx input{width:100%}.ends{display:flex;justify-content:space-between;color:#6b7280;font-size:12px}";

const RUN_SCRIPT = String.raw`
const data = JSON.parse(document.getElementById("data").textContent);
const app = document.getElementById("app");
const CONDITION = { map: "맥락 흐름 지도", list: "세션 목록" };
// condition first, and the record each condition shows: the four ways, one after another by the person's number
const ORDERS = [[["map", 0], ["list", 1]], [["list", 0], ["map", 1]], [["map", 1], ["list", 0]], [["list", 1], ["map", 0]]];
const TLX = [["mental", "정신적 요구", "생각하고 기억하고 찾는 데 머리를 얼마나 썼나요?", "매우 낮음", "매우 높음"], ["physical", "신체적 요구", "누르고 넘기고 움직이는 일이 얼마나 많았나요?", "매우 낮음", "매우 높음"], ["temporal", "시간 압박", "서둘러야 한다고 얼마나 느꼈나요?", "매우 낮음", "매우 높음"], ["performance", "수행", "맡은 일을 얼마나 잘 해냈나요?", "완벽함", "실패함"], ["effort", "노력", "그만큼 해내려고 얼마나 애썼나요?", "매우 낮음", "매우 높음"], ["frustration", "좌절", "얼마나 불안하고 짜증 나고 스트레스를 받았나요?", "매우 낮음", "매우 높음"]];
const number = Number(new URLSearchParams(location.search).get("p"));
const element = (tag, text, className) => { const made = document.createElement(tag); if (text !== undefined) made.textContent = text; if (className) made.className = className; return made; };
function page(...nodes) { app.textContent = ""; const box = element("div", undefined, "page"); box.append(...nodes); app.append(box); return box; }
if (!number) {
  const input = element("input");
  input.type = "number";
  input.min = "1";
  const go = element("button", "시작");
  go.onclick = () => { if (Number(input.value) > 0) location.search = "?p=" + Number(input.value); };
  page(element("h2", "참가자 번호"), element("p", "진행자가 알려 준 번호를 넣으세요."), input, go);
} else {
  const store = "study:p" + number;
  const kept = JSON.parse(localStorage.getItem(store) || "null") || { participant: number, order: ORDERS[(number - 1) % 4].map(([condition, at]) => ({ condition, stimulus: data.stimuli[at].key })), startedAt: Date.now(), answers: [], tlx: {} };
  const save = () => localStorage.setItem(store, JSON.stringify(kept));
  const steps = [{ t: "consent" }, ...kept.order.flatMap((block, at) => [{ t: "block", at }, ...data.stimuli.find((one) => one.key === block.stimulus).tasks.map((task, n) => ({ t: "task", at, n })), { t: "tlx", at }]), { t: "end" }];
  let step = kept.step || 0; // where the person is: a page opened again goes on from there
  let frame = null;
  const next = () => { step += 1; kept.step = step; save(); draw(); };
  function draw() {
    const now = steps[Math.min(step, steps.length - 1)];
    if (now.t === "consent") {
      const box = element("label");
      const check = element("input");
      check.type = "checkbox";
      box.append(check, " 평가의 목적과 방법을 듣고, 참여에 동의합니다.");
      const go = element("button", "시작");
      go.disabled = true;
      check.onchange = () => { go.disabled = !check.checked; };
      go.onclick = () => { kept.consented = Date.now(); next(); };
      page(element("h2", "맥락 흐름 평가 · 참가자 " + number), element("p", "두 가지 화면으로 같은 종류의 질문에 답합니다. 질문마다 걸린 시간을 재지만, 서두르기보다 정확히 답해 주세요. 답을 낸 뒤에는 고칠 수 없습니다."), box, go);
      return;
    }
    if (now.t === "block") {
      frame = null;
      const block = kept.order[now.at];
      const go = element("button", "이 화면으로 시작");
      go.onclick = next;
      page(element("h2", (now.at + 1) + "번째 화면: " + CONDITION[block.condition]), element("p", block.condition === "map" ? "세션 사이에서 맥락이 움직인 길을 그린 지도입니다. 지도, 대화창, 시간 흐름을 마음껏 써도 됩니다." : "세션 목록과 대화입니다. 세션을 눌러 대화를 읽으며 답합니다."), go);
      return;
    }
    if (now.t === "task") {
      const block = kept.order[now.at];
      const stimulus = data.stimuli.find((one) => one.key === block.stimulus);
      const task = stimulus.tasks[now.n];
      if (!frame) {
        app.textContent = "";
        const work = element("div", undefined, "work");
        frame = element("iframe");
        frame.src = block.condition === "map" ? stimulus.map : stimulus.list;
        const ask = element("div", undefined, "ask");
        work.append(frame, ask);
        app.append(work);
      }
      const ask = app.querySelector(".ask");
      ask.textContent = "";
      const shown = Date.now();
      const options = element("div", undefined, "options");
      for (const session of [...stimulus.sessions].sort((one, other) => one.title.localeCompare(other.title, "ko"))) {
        const label = element("label");
        const input = element("input");
        input.type = task.many ? "checkbox" : "radio";
        input.name = "answer";
        input.value = session.id;
        label.append(input, " " + session.title);
        options.append(label);
      }
      const give = element("button", "답 내기");
      give.onclick = () => {
        const chosen = [...options.querySelectorAll("input:checked")].map((one) => one.value);
        if (!chosen.length) return;
        const took = Date.now() - shown;
        const right = new Set(task.answer);
        const hits = chosen.filter((id) => right.has(id)).length;
        const answer = { block: now.at, condition: block.condition, stimulus: block.stimulus, kind: task.kind, chosen, answer: task.answer, correct: hits === right.size && chosen.length === right.size, overlap: hits / new Set([...chosen, ...task.answer]).size, ms: took };
        options.querySelectorAll("input").forEach((one) => { one.disabled = true; });
        give.remove();
        const scale = element("div", undefined, "scale");
        for (let value = 1; value <= 7; value += 1) {
          const label = element("label");
          const input = element("input");
          input.type = "radio";
          input.name = "sure";
          input.onchange = () => { answer.confidence = value; done.disabled = false; };
          label.append(input, " " + value);
          scale.append(label);
        }
        const done = element("button", "다음");
        done.disabled = true;
        done.onclick = () => { kept.answers.push(answer); next(); };
        const ends = element("div", undefined, "ends");
        ends.append(element("span", "전혀 확신 없음"), element("span", "매우 확신함"));
        ask.append(element("p", "이 답을 얼마나 확신하나요?"), scale, ends, done);
      };
      ask.append(element("h3", "질문 " + (now.n + 1) + " / " + stimulus.tasks.length + (task.many ? " · 모두 고르기" : " · 하나 고르기")), element("p", task.question, "question"), options, give);
      return;
    }
    if (now.t === "tlx") {
      frame = null;
      const block = kept.order[now.at];
      const box = element("div", undefined, "tlx");
      const scores = {};
      for (const [key, title, about, low, high] of TLX) {
        const label = element("label", title);
        label.append(element("small", about));
        const input = element("input");
        input.type = "range";
        input.min = "0";
        input.max = "100";
        input.step = "5";
        input.value = "50";
        input.oninput = () => { scores[key] = Number(input.value); };
        const ends = element("div", undefined, "ends");
        ends.append(element("span", low), element("span", high));
        box.append(label, input, ends);
      }
      const go = element("button", "다음");
      go.onclick = () => {
        if (Object.keys(scores).length < TLX.length) { alert("여섯 칸을 모두 움직여 답해 주세요."); return; }
        kept.tlx[block.condition] = scores;
        next();
      };
      page(element("h2", CONDITION[block.condition] + " 화면으로 답한 일에 대해"), box, go);
      return;
    }
    const file = element("button", "결과 내보내기");
    file.onclick = () => {
      kept.endedAt = kept.endedAt || Date.now();
      save();
      const link = element("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(kept, null, 1)], { type: "application/json" }));
      link.download = "study-p" + number + ".json";
      link.click();
    };
    page(element("h2", "끝났습니다. 고맙습니다."), element("p", "진행자가 결과 파일을 받아 갑니다. 이어서 짧은 인터뷰를 합니다."), file);
  }
  draw();
}
`;
