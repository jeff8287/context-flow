// The demo is the first thing a person runs, so it is tried like any other part: its records give the story the
// walk-through tells, and a piece set to wait reaches a session of either client through the plugin's own hook.
// Everything is written to a folder of its own beside the demo's, so a demo that is running at the time is not
// disturbed. (Not to the system's temporary folder: the tool takes files there for scratch notes, not shared work.)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Snapshot } from "../packages/core/src/model.ts";

const home = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), "home-test-"));
process.env.CONTEXT_FLOW_DEMO_HOME = home; // read by world.ts when it is loaded, and by the agent this starts
const { make, unfit } = await import("./make.ts");
const { AGY_SESSION, FLOW, GEMINI_APP_SESSION, GEMINI_SESSION, MODEL, ORCA, OUTSIDE, OUTSIDE_SESSION, PROJECTS, ROOT, SESSIONS, rolloutPath, transcriptPath, useDemoHomes, useStandIns } = await import("./world.ts");
const { serve } = await import("../packages/core/src/server.ts");
const { pieceBlock } = await import("../packages/core/src/links.ts");
const { noLive } = await import("../packages/core/src/live.ts");
const { forgetPastes } = await import("../packages/core/src/paste.ts");
const { buildSnapshot, readCodexProjects } = await import("../packages/core/src/snapshot.ts");
const { queuePieces, readPending, readTransfers, writeConclusions } = await import("../packages/core/src/store.ts");

after(() => rmSync(home, { recursive: true, force: true }));
// with the repository itself under a temporary folder there is nowhere fit to write the records
const skip = unfit() ? "the repository is under a temporary folder" : false;

/** The demo's records, read the way the screen's server reads them. */
async function read() {
  forgetPastes();
  const { projects, assigned } = readCodexProjects();
  return buildSnapshot(projects, assigned, Date.now(), readTransfers(), readPending(), noLive);
}
/** Something typed in a session's own window, as "npm run demo:say" does it. */
function say(session: string, text: string): string {
  const run = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(ROOT, "demo", "agent.ts"), "say", session, text], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}

test("the demo's records tell its story: two forks from different turns of one session, a pasted finding, pieces sent from a session, a subagent and another project, two files changed by two sessions, one request given to two clients", { skip }, async () => {
  useDemoHomes();
  const made = await make();
  assert.deepEqual(made.links, { fork: 2, subagent: 1, transfer: 12, read: 1, paste: 1 });
  const { snapshot } = await read();
  const paste = snapshot.links.find((link) => link.kind === "paste");
  assert.equal(paste?.from.sessionId, SESSIONS.cause.id);
  assert.equal(paste?.to.sessionId, SESSIONS.tests.id);
  // the batch at work read the file the session that wrote the tests changed last
  const reading = snapshot.links.find((link) => link.kind === "read");
  assert.deepEqual([reading?.from.sessionId, reading?.to.sessionId, reading?.path], [SESSIONS.tests.id, SESSIONS.batch.id, join(PROJECTS.api.root, "app", "reserve.py")]);
  assert.deepEqual(snapshot.overlaps.map((one) => one.path).sort(), ["app/cleanup.py", "app/reserve.py", "src/ReserveForm.tsx"]);
  // the two sessions at work changed one of them within half an hour of each other: at once, the one waiting for approval last
  const cleanup = snapshot.overlaps.find((one) => one.path === "app/cleanup.py");
  assert.deepEqual(cleanup?.close?.map((stretch) => [stretch.a, stretch.b, stretch.by]), [[...[SESSIONS.batch.id, SESSIONS.dedupe.id].sort(), SESSIONS.dedupe.id]]);
  // one request, given to Codex and then to Claude Code a minute later
  assert.deepEqual(snapshot.sameRequests?.map((one) => one.members.map((member) => member.sessionId)), [[SESSIONS.slow.id, SESSIONS.slowToo.id]]);
  const gemini = snapshot.sessions.find((session) => session.id === GEMINI_SESSION.id);
  assert.deepEqual([gemini?.client, gemini?.projectId, gemini?.counts], ["gemini", PROJECTS.web.id, { prompts: 1, answers: 1, changes: 1 }]);
  assert.equal(snapshot.items.find((item) => item.sessionId === GEMINI_SESSION.id && item.kind === "change")?.operation, "create");
  const app = snapshot.sessions.find((session) => session.id === GEMINI_APP_SESSION.id);
  assert.deepEqual([app?.client, app?.projectId, app?.counts], ["antigravity", PROJECTS.web.id, { prompts: 1, answers: 1, changes: 1 }]);
  assert.equal(snapshot.items.find((item) => item.sessionId === GEMINI_APP_SESSION.id && item.kind === "change")?.operation, "create");
  // the agy CLI's list names the app's conversation too: it is read once, where its steps are
  assert.equal(snapshot.sessions.filter((session) => session.id === GEMINI_APP_SESSION.id).length, 1);
  const agy = snapshot.sessions.find((session) => session.id === AGY_SESSION.id);
  assert.deepEqual([agy?.client, agy?.projectId, agy?.counts, agy?.model, agy?.activity], ["agy", PROJECTS.web.id, { prompts: 1, answers: 1, changes: 1 }, MODEL.agy, "idle"]);
  assert.deepEqual(snapshot.hooks, { codex: "ready", claude: "ready", gemini: "ready", antigravity: "ready", agy: "ready", orca: "absent" });
});

test("a conclusion corrected later: the sessions that took in the first have an old one until the new one reaches them", { skip }, async () => {
  useDemoHomes();
  const before = await read();
  const answerOf = (words: string) => [...before.bodies.values()].find((item) => item.sessionId === SESSIONS.cause.id && item.kind === "answer" && item.text.includes(words))!;
  const first = answerOf("유일 제약을 걸면 막을 수 있습니다");
  const second = answerOf("유일 제약을 권합니다");
  const firstText = first.text.slice(first.text.indexOf("좌석 행을"), first.text.indexOf("막을 수 있습니다.") + "막을 수 있습니다.".length);
  const mark = (id: string, item: typeof first, text: string, replaces: string | null) => ({ id, at: item.at, sessionId: item.sessionId, itemId: item.id, start: item.text.indexOf(text), end: item.text.indexOf(text) + text.length, text, replaces });
  const corrected = mark("cc-second", second, second.text, "cc-first");
  writeConclusions([mark("cc-first", first, firstText, null), corrected]);
  const marked = (await read()).snapshot.conclusions!.find((one) => one.id === "cc-second")!;
  // the forks made after the first answer hold it, the tests were written from it pasted in by hand, and the tests'
  // answer went on to the web project's message (the way of a piece, trace.ts)
  assert.deepEqual(marked.old.sort(), [SESSIONS.fix.id, SESSIONS.repro.id, SESSIONS.tests.id, SESSIONS.message.id].sort());
  assert.deepEqual(marked.got, []);
  assert.ok([SESSIONS.batch.id, SESSIONS.docs.id].every((id) => marked.none.includes(id)) && !marked.none.includes(SESSIONS.cause.id));
  // the new one set to wait for the tests, and something said there: it has reached them
  queuePieces([{ id: "cfconclude01", at: Date.now(), from: { sessionId: second.sessionId, itemId: second.id, start: corrected.start, end: corrected.end }, to: { sessionId: SESSIONS.tests.id }, text: second.text,
    block: pieceBlock({ id: "cfconclude01", from: "‘" + SESSIONS.cause.title + "’ (Codex)", kind: "답변", text: second.text }) }]);
  assert.match(say("tests", "고친 결론대로 테스트를 맞춰줘"), /조각 1개/);
  const after = (await read()).snapshot.conclusions!.find((one) => one.id === "cc-second")!;
  assert.deepEqual([after.got, after.old.includes(SESSIONS.tests.id)], [[SESSIONS.tests.id], false]);
  writeConclusions([]);
});

test("a piece set to wait goes with the next thing typed in the session's own window, for a session of any client, and is then a line", { skip }, async () => {
  useDemoHomes();
  const before = await read();
  const sentence = "화면 쪽에서 알아야 할 것";
  const answer = [...before.bodies.values()].find((item) => item.sessionId === SESSIONS.tests.id && item.kind === "answer" && item.text.includes(sentence));
  assert.ok(answer, "the answer the walk-through takes a piece from");
  const start = answer.text.indexOf(sentence);
  const text = answer.text.slice(start, start + 60);
  const wait = (to: string, id: string) => ({ id, at: Date.now(), from: { sessionId: answer.sessionId, itemId: answer.id, start, end: start + text.length }, to: { sessionId: to }, text,
    block: pieceBlock({ id, from: "‘" + SESSIONS.tests.title + "’ (Claude Code)", kind: "답변", text }) });
  const to = [[SESSIONS.ci.id, "cftestcodex01", "ci"], [SESSIONS.batch.id, "cftestclaude1", "batch"], [GEMINI_SESSION.id, "cftestgemini1", "gemini"], [GEMINI_APP_SESSION.id, "cftestgemapp1", "gemini-app"], [AGY_SESSION.id, "cftestagycli1", "agy"]];
  queuePieces(to.map(([session, id]) => wait(session, id)));
  assert.equal((await read()).snapshot.waiting.length, 5);

  for (const [, , name] of to) assert.match(say(name, "이어서 해줘"), /조각 1개/);
  const { snapshot, bodies } = await read();
  assert.equal(snapshot.waiting.length, 0);
  for (const [session, id] of to) {
    const link = snapshot.links.find((one) => one.id === "transfer:" + id);
    assert.equal(link?.from.sessionId, SESSIONS.tests.id);
    assert.equal(link?.to.sessionId, session);
    const said = [...bodies.values()].filter((item) => item.sessionId === session && item.kind === "answer").at(-1);
    assert.match(said?.text ?? "", /함께 받은 조각 1개/);
  }
  // nothing waits for it any more: the next thing typed goes alone
  assert.match(say("ci", "하나 더"), /걸려 있던 조각은 없었습니다/);
});
test("a screen that asked to be told hears of it when a session of its project is spoken to in its own window", { skip }, async () => {
  useDemoHomes();
  const served = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await served.ready);
  const answers = async () => ((await (await fetch(at + "/api/snapshot?project=" + PROJECTS.api.id)).json()) as Snapshot).sessions.find((one) => one.id === SESSIONS.docs.id)?.counts.answers ?? -1;
  try {
    const before = await answers();
    const reader = (await fetch(at + "/api/events?project=" + PROJECTS.api.id)).body!.getReader();
    let heard = "";
    const until = async (wanted: string, within: number) => {
      const end = Date.now() + within;
      while (!heard.includes(wanted) && Date.now() < end) {
        const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.max(1, end - Date.now())));
        const got = await Promise.race([reader.read(), late]);
        if (!got || got.done) break;
        heard += Buffer.from(got.value).toString("utf8");
      }
      return heard.includes(wanted);
    };
    assert.ok(await until('"t":"hello","watching":true', 3000), "the server watches the records: " + heard);
    await new Promise((resolve) => setTimeout(resolve, 400)); // the watch has a moment to begin
    say("docs", "하나 더 물을게");
    assert.ok(await until('"t":"changed"', 8000), "told that the records changed: " + heard);
    assert.equal(await answers(), before + 1);
    // Codex does not write as the demo's stand-in does: it keeps the record open and adds to it, and of that the
    // system tells nothing until the file is closed. The server finds it by looking.
    await new Promise((resolve) => setTimeout(resolve, 1300)); // what was told of above has been looked at once
    heard = "";
    const fd = openSync(rolloutPath(SESSIONS.docs.id), "a");
    try {
      writeSync(fd, JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload: { type: "token_count" } }) + "\n");
      assert.ok(await until('"t":"changed"', 6000), "told of a record that grew while it was held open: " + heard);
    } finally {
      closeSync(fd);
    }
  } finally {
    await served.close();
  }
});
test("a message from the screen takes pictures, other files and another model along, for a session of either client", { skip }, async () => {
  useDemoHomes();
  useStandIns();
  const served = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await served.ready);
  const post = async (path: string, payload: unknown) => {
    const got = await fetch(at + path, { method: "POST", headers: { "content-type": "application/json", origin: at }, body: JSON.stringify(payload) });
    return { status: got.status, body: (await got.json()) as Record<string, any> };
  };
  const dot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="; // a picture of one dot
  const files = [{ name: "dot.png", type: "image/png", data: dot }, { name: "../odd name;.log", type: "text/plain", data: Buffer.from("line one\nline two\n").toString("base64") }];
  try {
    assert.deepEqual((await (await fetch(at + "/api/models?client=codex")).json()).models.map((one: { id: string }) => one.id), ["demo-codex-1", "demo-codex-mini"]);
    for (const [name, model] of [["docs", "demo-codex-mini"], ["form", "haiku"]] as const) {
      const session = SESSIONS[name];
      const project = PROJECTS[session.project].id;
      // pictures and files go with words that say what is wanted of them
      assert.equal((await post("/api/send", { project, session: session.id, text: "", files })).status, 400);
      const sent = await post("/api/send", { project, session: session.id, text: "이 그림과 로그를 봐줘", files, model });
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      let made: Awaited<ReturnType<typeof read>> | null = null;
      for (let tries = 0; tries < 40; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        if ((await (await fetch(at + "/api/turn/active?session=" + session.id)).json()).turn) continue;
        made = await read();
        break;
      }
      assert.ok(made, "the turn ended");
      const said = [...made.bodies.values()].filter((item) => item.sessionId === session.id);
      const asked = said.findLast((item) => item.kind === "prompt")!;
      const answered = said.findLast((item) => item.kind === "answer")!;
      assert.equal(asked.images, 1);
      assert.match(asked.text, /odd name_\.log/); // the name cannot lead out of the folder it was kept in
      assert.doesNotMatch(asked.text, /\.\.\//);
      assert.match(answered.text, /함께 받은 그림 1개: image\/png/);
      assert.match(answered.text, /함께 받은 파일 1개: odd name_\.log \(18바이트, 읽을 수 있습니다\)/);
      assert.match(answered.text, new RegExp("이번 답의 모델: " + model));
      // What went with the request can be had again, to be shown and to be sent once more: the picture out of the
      // client's record, the file out of the tool's own folder. (The server reads the records again first.)
      await fetch(at + "/api/snapshot?project=" + project);
      const picture = await fetch(at + "/api/picture?item=" + encodeURIComponent(asked.id) + "&n=0");
      assert.deepEqual([picture.status, picture.headers.get("content-type")], [200, "image/png"]);
      assert.ok(Buffer.from(await picture.arrayBuffer()).equals(Buffer.from(dot, "base64")));
      assert.equal((await fetch(at + "/api/picture?item=" + encodeURIComponent(asked.id) + "&n=1")).status, 404); // there was one
      assert.equal((await fetch(at + "/api/picture?item=" + encodeURIComponent(answered.id) + "&n=0")).status, 404); // an answer has none
      const file = await fetch(at + "/api/attached?item=" + encodeURIComponent(asked.id) + "&n=0");
      assert.equal(file.status, 200);
      assert.equal(await file.text(), "line one\nline two\n");
      assert.equal((await fetch(at + "/api/attached?item=" + encodeURIComponent(asked.id) + "&n=1")).status, 404);
      // the session is named after what was typed, and goes on with the model that was asked for
      const now = made.snapshot.sessions.find((one) => one.id === session.id)!;
      assert.equal(now.model, model);
      assert.equal(made.snapshot.items.find((item) => item.id === asked.id)?.label, "이 그림과 로그를 봐줘");
    }
  } finally {
    await served.close();
  }
});

test("an agy CLI session is carried on over ACP: with its own model, a picture, and an approval asked on the screen; one is begun from here, with a piece and a model chosen; it is not forked nor summed up from here", { skip }, async () => {
  useDemoHomes();
  useStandIns();
  const served = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await served.ready);
  const post = async (path: string, payload: unknown) => {
    const got = await fetch(at + path, { method: "POST", headers: { "content-type": "application/json", origin: at }, body: JSON.stringify(payload) });
    return { status: got.status, body: (await got.json()) as Record<string, any> };
  };
  /** The events of a turn as the screen hears them, answering each request for approval as it comes (after a look
   *  at whatever is to be seen while it waits). */
  const hear = async (turn: string, allow: boolean, whileAsked?: () => Promise<void>) => {
    const heard: Record<string, any>[] = [];
    const stream = await fetch(at + "/api/turn/stream?turn=" + turn);
    let rest = "";
    for await (const chunk of stream.body!) {
      rest += Buffer.from(chunk).toString("utf8");
      for (let end = rest.indexOf("\n\n"); end !== -1; end = rest.indexOf("\n\n")) {
        const event = JSON.parse(rest.slice(0, end).replace(/^data: /, ""));
        rest = rest.slice(end + 2);
        heard.push(event);
        if (event.t === "ask") {
          await whileAsked?.();
          assert.equal((await post("/api/turn/answer", { turn, id: event.id, allow })).body.ok, true);
        }
      }
    }
    return heard;
  };
  const said = (heard: Record<string, any>[]) => heard.filter((event) => event.t === "text").map((event) => event.d).join("");
  const dot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const project = PROJECTS.web.id;
  try {
    assert.deepEqual((await (await fetch(at + "/api/models?client=agy")).json()).models.map((one: { id: string }) => one.id), ["demo-agy-default", MODEL.agy, "demo-agy-mini"]);
    const before = (await read()).snapshot.sessions.find((one) => one.id === AGY_SESSION.id)!.counts;
    const sent = await post("/api/send", { project, session: AGY_SESSION.id, text: "메일 문구를 고쳐줘", files: [{ name: "dot.png", type: "image/png", data: dot }] });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    // While it waits to be allowed, its record alone says so, as the real CLI's does: read with nothing known of this
    // server's turns, as a session waiting in a terminal is read, it is at work and waits for approval.
    const state = async () => {
      const one = (await read()).snapshot.sessions.find((session) => session.id === AGY_SESSION.id)!;
      return [one.activity, one.needs];
    };
    let whileAsked: unknown;
    const heard = await hear(sent.body.turn, true, async () => { whileAsked = await state(); });
    assert.deepEqual(whileAsked, ["running", "approval"]);
    assert.deepEqual(await state(), ["waiting", undefined]); // allowed: the step is done, and the list says the turn ended
    const ask = heard.find((event) => event.t === "ask");
    assert.equal(ask?.title, "파일을 고쳐도 될까요?");
    assert.match(ask?.detail ?? "", /^NOTES\.md\n {2}[^\n]+\n\+ - 메일 문구를 고쳐줘$/); // the line it is put after, and the line put
    assert.ok(heard.some((event) => event.t === "step" && event.kind === "change" && event.label === "NOTES.md"));
    assert.deepEqual(heard.at(-1), { t: "done", ok: true });
    assert.match(said(heard), /함께 받은 그림 1개: image\/png/);
    assert.doesNotMatch(said(heard), /이번 답의 모델/); // it went on with the model it ran on, though it was loaded with the CLI's own
    assert.match(said(heard), /NOTES\.md에 한 줄을 적었습니다/);
    assert.match(readFileSync(join(PROJECTS.web.root, "NOTES.md"), "utf8"), /- 메일 문구를 고쳐줘/);
    let { snapshot, bodies } = await read();
    assert.equal([...bodies.values()].filter((item) => item.sessionId === AGY_SESSION.id && item.kind === "prompt").at(-1)?.text, "메일 문구를 고쳐줘");
    assert.deepEqual(snapshot.sessions.find((one) => one.id === AGY_SESSION.id)?.counts, { prompts: before.prompts + 1, answers: before.answers + 1, changes: before.changes + 1 });
    // refused, it changes nothing and no change is read; the model asked for is the session's from then on
    const refused = await post("/api/send", { project, session: AGY_SESSION.id, text: "다시 고쳐줘", model: "demo-agy-mini" });
    assert.equal(refused.status, 200, JSON.stringify(refused.body));
    const heardAgain = await hear(refused.body.turn, false);
    assert.ok(heardAgain.some((event) => event.t === "answered" && event.allow === false));
    assert.match(said(heardAgain), /허락을 받지 못해 NOTES\.md는 고치지 않았습니다/);
    assert.match(said(heardAgain), /이번 답의 모델: demo-agy-mini/);
    ({ snapshot, bodies } = await read());
    const now = snapshot.sessions.find((one) => one.id === AGY_SESSION.id)!;
    assert.deepEqual([now.counts.changes, now.model, now.activity === "running"], [before.changes + 1, "demo-agy-mini", false]);
    // an agy CLI session is not forked from here
    const first = [...bodies.values()].find((one) => one.sessionId === AGY_SESSION.id && one.kind === "prompt")!;
    assert.equal((await post("/api/fork", { project, session: AGY_SESSION.id, item: first.id, text: "고쳐 보내기" })).status, 400);
    // A conversation of the agy CLI is begun from here: the CLI opens it and gives it its id, the model chosen is asked
    // for, and the piece attached goes with its first request. It runs like no session: its client's own way.
    assert.deepEqual((await (await fetch(at + "/api/projects")).json()).clients, { codex: true, claude: true, gemini: true, agy: true });
    const answer = [...bodies.values()].find((item) => item.sessionId === SESSIONS.message.id && item.kind === "answer")!;
    const piece = { sessionId: answer.sessionId, itemId: answer.id, start: 0, end: Math.min(40, answer.text.length) };
    const begun = await post("/api/new", { project, client: "agy", text: "이 안내를 확인 메일에도 넣을지 봐줘", pieces: [piece], model: "demo-agy-mini" });
    assert.equal(begun.status, 200, JSON.stringify(begun.body));
    assert.deepEqual([begun.body.client, begun.body.cwd, begun.body.model, begun.body.session === AGY_SESSION.id], ["agy", PROJECTS.web.root, "demo-agy-mini", false]);
    const heardNew = await hear(begun.body.turn, true);
    assert.deepEqual(heardNew.at(-1), { t: "done", ok: true });
    assert.match(said(heardNew), /요청: “이 안내를 확인 메일에도 넣을지 봐줘”/);
    assert.match(said(heardNew), /함께 받은 조각 1개/);
    assert.match(said(heardNew), /이번 답의 모델: demo-agy-mini/);
    // it is read as a session of the agy CLI in the project its folder is in, with the line of the piece it was given
    ({ snapshot, bodies } = await read());
    const fresh = snapshot.sessions.find((one) => one.id === begun.body.session);
    assert.deepEqual([fresh?.client, fresh?.projectId, fresh?.cwd, fresh?.model, fresh?.title, fresh?.counts], ["agy", project, PROJECTS.web.root, "demo-agy-mini", "이 안내를 확인 메일에도 넣을지 봐줘", { prompts: 1, answers: 1, changes: 0 }]);
    assert.ok(snapshot.links.some((link) => link.kind === "transfer" && link.from.itemId === answer.id && link.to.sessionId === begun.body.session));
    // and is carried on like the other, with the model it was begun with; it is neither forked nor summed up
    const more = await post("/api/send", { project, session: begun.body.session, text: "한 줄로 줄여줘" });
    assert.equal(more.status, 200, JSON.stringify(more.body));
    const heardMore = await hear(more.body.turn, true);
    assert.deepEqual(heardMore.at(-1), { t: "done", ok: true });
    assert.match(said(heardMore), /이번 답의 모델: demo-agy-mini/);
    ({ snapshot, bodies } = await read());
    assert.equal(snapshot.sessions.find((one) => one.id === begun.body.session)?.counts.prompts, 2);
    assert.equal((await post("/api/summary", { project, session: begun.body.session })).status, 400);
    // with no model chosen it is begun with the CLI's own
    const plain = await post("/api/new", { project, client: "agy", text: "기본 모델로 시작" });
    assert.equal(plain.status, 200, JSON.stringify(plain.body));
    assert.equal(plain.body.model, null);
    assert.match(said(await hear(plain.body.turn, true)), /이번 답의 모델: demo-agy-default/);
    // a session of the agy CLI is nothing to run like
    assert.equal((await post("/api/new", { project, client: "agy", text: "x", like: AGY_SESSION.id })).status, 400);
  } finally {
    await served.close();
  }
});


test("a Gemini CLI session is carried on and begun over ACP like one of the agy CLI: it answers with the model the CLI is set to unless one is chosen, asks on the screen before it changes a file, and is not forked nor summed up", { skip }, async () => {
  useDemoHomes();
  useStandIns();
  const served = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await served.ready);
  const post = async (path: string, payload: unknown) => {
    const got = await fetch(at + path, { method: "POST", headers: { "content-type": "application/json", origin: at }, body: JSON.stringify(payload) });
    return { status: got.status, body: (await got.json()) as Record<string, any> };
  };
  /** The events of a turn as the screen hears them, answering each request for approval as it comes. */
  const hear = async (turn: string, allow: boolean) => {
    const heard: Record<string, any>[] = [];
    const stream = await fetch(at + "/api/turn/stream?turn=" + turn);
    let rest = "";
    for await (const chunk of stream.body!) {
      rest += Buffer.from(chunk).toString("utf8");
      for (let end = rest.indexOf("\n\n"); end !== -1; end = rest.indexOf("\n\n")) {
        const event = JSON.parse(rest.slice(0, end).replace(/^data: /, ""));
        rest = rest.slice(end + 2);
        heard.push(event);
        if (event.t === "ask") assert.equal((await post("/api/turn/answer", { turn, id: event.id, allow })).body.ok, true);
      }
    }
    return heard;
  };
  const said = (heard: Record<string, any>[]) => heard.filter((event) => event.t === "text").map((event) => event.d).join("");
  const dot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const project = PROJECTS.web.id;
  const of = (snapshot: Snapshot, id: string) => snapshot.sessions.find((one) => one.id === id)!;
  try {
    assert.deepEqual((await (await fetch(at + "/api/models?client=gemini")).json()).models.map((one: { id: string }) => one.id), ["auto", MODEL.gemini, "gemini-2.5-pro"]);
    const before = of((await read()).snapshot, GEMINI_SESSION.id).counts;
    // Carried on: the session is loaded and goes on with the model the CLI is set to (the one its last turn ran on is
    // not asked for again), a picture goes along, and what it asks to be allowed is answered here.
    const sent = await post("/api/send", { project, session: GEMINI_SESSION.id, text: "안내 문구를 고쳐줘", files: [{ name: "dot.png", type: "image/png", data: dot }] });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const heard = await hear(sent.body.turn, true);
    const ask = heard.find((event) => event.t === "ask");
    assert.equal(ask?.title, "파일을 고쳐도 될까요?");
    assert.match(ask?.detail ?? "", /^NOTES\.md\n {2}[^\n]+\n\+ - 안내 문구를 고쳐줘$/);
    assert.ok(heard.some((event) => event.t === "step" && event.kind === "change" && event.label === "NOTES.md"));
    assert.deepEqual(heard.at(-1), { t: "done", ok: true });
    assert.match(said(heard), /함께 받은 그림 1개: image\/png/);
    assert.doesNotMatch(said(heard), /이번 답의 모델/);
    assert.match(said(heard), /NOTES\.md에 한 줄을 적었습니다/);
    let { snapshot, bodies } = await read();
    assert.equal([...bodies.values()].filter((item) => item.sessionId === GEMINI_SESSION.id && item.kind === "prompt").at(-1)?.text, "안내 문구를 고쳐줘");
    assert.deepEqual([of(snapshot, GEMINI_SESSION.id).counts, of(snapshot, GEMINI_SESSION.id).model], [{ prompts: before.prompts + 1, answers: before.answers + 1, changes: before.changes + 1 }, MODEL.gemini]);
    // refused, it changes nothing and no change is read; a model chosen is asked for
    const refused = await post("/api/send", { project, session: GEMINI_SESSION.id, text: "다시 고쳐줘", model: "gemini-2.5-pro" });
    assert.equal(refused.status, 200, JSON.stringify(refused.body));
    const heardAgain = await hear(refused.body.turn, false);
    assert.ok(heardAgain.some((event) => event.t === "answered" && event.allow === false));
    assert.match(said(heardAgain), /허락을 받지 못해 NOTES\.md는 고치지 않았습니다/);
    assert.match(said(heardAgain), /이번 답의 모델: gemini-2\.5-pro/);
    ({ snapshot, bodies } = await read());
    assert.deepEqual([of(snapshot, GEMINI_SESSION.id).counts.changes, of(snapshot, GEMINI_SESSION.id).model, of(snapshot, GEMINI_SESSION.id).activity === "running"], [before.changes + 1, "gemini-2.5-pro", false]);
    // what is said next goes with what the CLI is set to again: the model of the last turn is not the session's own
    const next = await post("/api/send", { project, session: GEMINI_SESSION.id, text: "한 줄로 줄여줘" });
    assert.equal(next.status, 200, JSON.stringify(next.body));
    assert.doesNotMatch(said(await hear(next.body.turn, true)), /이번 답의 모델/);
    // a Gemini CLI session is not forked from here
    const first = [...bodies.values()].find((one) => one.sessionId === GEMINI_SESSION.id && one.kind === "prompt")!;
    assert.equal((await post("/api/fork", { project, session: GEMINI_SESSION.id, item: first.id, text: "고쳐 보내기" })).status, 400);
    // Begun from here: the CLI opens the session and gives it its id, the model chosen is asked for, and the piece
    // attached goes with its first request. It runs like no session: the CLI's own way.
    const answer = [...bodies.values()].find((item) => item.sessionId === SESSIONS.message.id && item.kind === "answer")!;
    const piece = { sessionId: answer.sessionId, itemId: answer.id, start: 0, end: Math.min(40, answer.text.length) };
    const begun = await post("/api/new", { project, client: "gemini", text: "이 안내가 도움말과 맞는지 봐줘", pieces: [piece], model: "gemini-2.5-pro" });
    assert.equal(begun.status, 200, JSON.stringify(begun.body));
    assert.deepEqual([begun.body.client, begun.body.cwd, begun.body.model, begun.body.session === GEMINI_SESSION.id], ["gemini", PROJECTS.web.root, "gemini-2.5-pro", false]);
    const heardNew = await hear(begun.body.turn, true);
    assert.deepEqual(heardNew.at(-1), { t: "done", ok: true });
    assert.match(said(heardNew), /요청: “이 안내가 도움말과 맞는지 봐줘”/);
    assert.match(said(heardNew), /함께 받은 조각 1개/);
    assert.match(said(heardNew), /이번 답의 모델: gemini-2\.5-pro/);
    // it is read as a session of Gemini CLI in the project its folder is in, with the line of the piece it was given
    ({ snapshot, bodies } = await read());
    const fresh = of(snapshot, begun.body.session);
    assert.deepEqual([fresh.client, fresh.projectId, fresh.cwd, fresh.model, fresh.title, fresh.counts], ["gemini", project, PROJECTS.web.root, "gemini-2.5-pro", "이 안내가 도움말과 맞는지 봐줘", { prompts: 1, answers: 1, changes: 0 }]);
    assert.ok(snapshot.links.some((link) => link.kind === "transfer" && link.from.itemId === answer.id && link.to.sessionId === begun.body.session));
    // and is carried on like the other; it is neither forked nor summed up, and no session is one to run like
    const more = await post("/api/send", { project, session: begun.body.session, text: "한 줄로 줄여줘" });
    assert.equal(more.status, 200, JSON.stringify(more.body));
    assert.deepEqual((await hear(more.body.turn, true)).at(-1), { t: "done", ok: true });
    ({ snapshot, bodies } = await read());
    assert.equal(of(snapshot, begun.body.session).counts.prompts, 2);
    assert.equal((await post("/api/summary", { project, session: begun.body.session })).status, 400);
    assert.equal((await post("/api/new", { project, client: "gemini", text: "x", like: GEMINI_SESSION.id })).status, 400);
    // with no model chosen it is begun with what the CLI is set to
    const plain = await post("/api/new", { project, client: "gemini", text: "설정대로 시작" });
    assert.equal(plain.status, 200, JSON.stringify(plain.body));
    assert.equal(plain.body.model, null);
    assert.doesNotMatch(said(await hear(plain.body.turn, true)), /이번 답의 모델/);
    // typed in its own terminal (demo:say), a session begun here is found by the beginning of its id
    assert.match(say(begun.body.session.slice(0, 8), "터미널에서 이어서 물어볼게"), /세션의 창에서 말을 쳤습니다/);
    assert.equal(of((await read()).snapshot, begun.body.session).counts.prompts, 3);
  } finally {
    await served.close();
  }
});


test("a request said again begins a fork of the session as it stood before that request, for a session of either client; the session itself stays as it was", { skip }, async () => {
  useDemoHomes();
  useStandIns();
  const served = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await served.ready);
  const post = async (path: string, payload: unknown) => {
    const got = await fetch(at + path, { method: "POST", headers: { "content-type": "application/json", origin: at }, body: JSON.stringify(payload) });
    return { status: got.status, body: (await got.json()) as Record<string, any> };
  };
  /** The records, once the turn begun in a session has ended. */
  const ended = async (session: string) => {
    for (let tries = 0; tries < 40; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (!(await (await fetch(at + "/api/turn/active?session=" + session)).json()).turn) return read();
    }
    throw new Error("the turn did not end");
  };
  const nth = (item: { id: string }) => Number(item.id.slice(item.id.lastIndexOf(":") + 1));
  const of = (made: Awaited<ReturnType<typeof read>>, session: string) => [...made.bodies.values()].filter((item) => item.sessionId === session).sort((one, other) => nth(one) - nth(other));
  try {
    for (const name of ["docs", "form"] as const) {
      const session = SESSIONS[name];
      const project = PROJECTS[session.project].id;
      say(name, "먼저 이것부터 봐줘");
      say(name, "그다음은 이것");
      const before = of(await read(), session.id);
      const prompts = before.filter((item) => item.kind === "prompt");
      const last = prompts.at(-1)!;
      // the last request, in other words: the fork knows every request before it, and not that one
      const forked = await post("/api/fork", { project, session: session.id, item: last.id, text: "그다음은 저것으로 하자" });
      assert.equal(forked.status, 200, JSON.stringify(forked.body));
      assert.equal(forked.body.from, session.id);
      const made = await ended(forked.body.session);
      const fork = made.snapshot.sessions.find((one) => one.id === forked.body.session)!;
      assert.deepEqual([fork.origin, fork.parentId, fork.title, fork.cwd], ["fork", session.id, "그다음은 저것으로 하자", PROJECTS[session.project].root]);
      assert.ok(made.snapshot.links.some((link) => link.kind === "fork" && link.from.sessionId === session.id && link.to.sessionId === fork.id));
      // the fork's line says where it was made: before the request that was said again
      const line = made.snapshot.links.find((link) => link.kind === "fork" && link.to.sessionId === fork.id)!;
      assert.equal(line.from.itemId, last.id);
      const said = of(made, fork.id);
      assert.deepEqual(said.map((item) => item.kind), ["prompt", "answer"]); // what it was given is the other session's, not its own
      assert.match(said[1].text, new RegExp("요청 " + (prompts.length - 1) + "개와 그 답까지를 물려받았"));
      assert.deepEqual(of(made, session.id).map((item) => item.id), before.map((item) => item.id)); // nothing was taken out of the session, or added to it
      // The fork's own request said again: the session forked is as it stood where the fork was made. A Codex
      // fork keeps its history in the thread it came from, so that thread is the one forked again; Claude Code
      // forks the fork, whose record begins with the copies.
      const again = await post("/api/fork", { project, session: fork.id, item: said[0].id, text: "아니, 이것으로" });
      assert.equal(again.status, 200, JSON.stringify(again.body));
      assert.equal(again.body.from, session.client === "codex" ? session.id : fork.id);
      const later = await ended(again.body.session);
      const second = later.snapshot.sessions.find((one) => one.id === again.body.session)!;
      assert.deepEqual([second.origin, second.parentId], ["fork", again.body.from]);
      // Said again, the fork's own request is another way on from the same place. Codex forks the thread the fork came
      // from, before the same request; Claude Code forks the fork, before its first request.
      assert.equal(later.snapshot.links.find((link) => link.kind === "fork" && link.to.sessionId === second.id)!.from.itemId, session.client === "codex" ? last.id : said[0].id);
      assert.match(of(later, second.id)[1].text, new RegExp("요청 " + (prompts.length - 1) + "개와 그 답까지를 물려받았"));
      // an earlier request: only what came before it is kept
      const early = await post("/api/fork", { project, session: session.id, item: prompts.at(-2)!.id, text: "먼저 저것부터" });
      assert.equal(early.status, 200, JSON.stringify(early.body));
      assert.match(of(await ended(early.body.session), early.body.session)[1].text, new RegExp("요청 " + (prompts.length - 2) + "개와 그 답까지를 물려받았"));
    }
    // A session's first request said again keeps nothing: what begins is a session that runs like it, and no fork.
    const docs = SESSIONS.docs;
    const first = of(await read(), docs.id).find((item) => item.kind === "prompt")!;
    const anew = await post("/api/fork", { project: PROJECTS.api.id, session: docs.id, item: first.id, text: "처음부터 다시 물을게" });
    assert.equal(anew.status, 200, JSON.stringify(anew.body));
    assert.equal(anew.body.from, null);
    const began = (await ended(anew.body.session)).snapshot.sessions.find((one) => one.id === anew.body.session)!;
    assert.deepEqual([began.origin, began.parentId, began.client], ["user", null, "codex"]);
    // what is not a request of the session, and words that are not there
    assert.equal((await post("/api/fork", { project: PROJECTS.api.id, session: docs.id, item: SESSIONS.ci.id + ":0", text: "x" })).status, 404);
    assert.equal((await post("/api/fork", { project: PROJECTS.api.id, session: docs.id, item: first.id, text: " " })).status, 400);
  } finally {
    await served.close();
  }
});

test("a talk that went one way and then another is given with what was left behind, and is carried on like any other", { skip }, async () => {
  useDemoHomes();
  useStandIns();
  const served = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await served.ready);
  const post = async (path: string, payload: unknown) => {
    const got = await fetch(at + path, { method: "POST", headers: { "content-type": "application/json", origin: at }, body: JSON.stringify(payload) });
    return { status: got.status, body: (await got.json()) as Record<string, any> };
  };
  type Talk = { items: { id: string; kind: string; text: string }[]; gone: { before: string | null; items: { id: string; kind: string; text: string }[] }[] };
  const talk = async (session: string): Promise<Talk> => {
    await fetch(at + "/api/snapshot?project=" + PROJECTS.web.id); // the records are read again first
    return (await (await fetch(at + "/api/talk?session=" + session)).json()) as Talk;
  };
  try {
    // Codex: the second request was said again in the app. Claude Code: the talk was taken back after its first turn.
    for (const [name, kinds, word] of [["map", "prompt change answer", /바로 예약되게/], ["form", "prompt answer", /탭 순서를/]] as const) {
      const session = SESSIONS[name];
      const before = await talk(session.id);
      const prompts = before.items.filter((item) => item.kind === "prompt");
      assert.ok(prompts.length >= 2, name);
      assert.equal(before.gone.length, 1, name);
      const [behind] = before.gone;
      assert.equal(behind.items.map((item) => item.kind).join(" "), kinds);
      assert.match(behind.items[0].text, word);
      // it is shown before the request that was made in its stead: the second the talk stands on
      assert.equal(behind.before, prompts[1].id);
      // it is of the talk no more: not among its items, nor anything the snapshot counts or ties
      assert.ok(!before.items.some((item) => behind.items.some((one) => one.id === item.id)));
      const snapshot = (await (await fetch(at + "/api/snapshot?project=" + PROJECTS.web.id)).json()) as Snapshot;
      assert.ok(!snapshot.items.some((item) => behind.items.some((one) => one.id === item.id)));
      // and its words can still be read whole
      assert.equal(((await (await fetch(at + "/api/item?id=" + encodeURIComponent(behind.items[0].id))).json()) as { text: string }).text, behind.items[0].text);
      // The session is spoken to in its own window: what is said is added to the talk, not to what was left behind.
      say(name, "하나만 더 봐줘");
      const after = await talk(session.id);
      assert.equal(after.items.filter((item) => item.kind === "prompt").length, prompts.length + 1, name);
      assert.deepEqual(after.gone.map((one) => [one.before, one.items.map((item) => item.id)]), before.gone.map((one) => [one.before, one.items.map((item) => item.id)]));
      // The request made in its stead, said again: the fork is given the first request and its answer, and neither
      // what was left behind nor what came after.
      const forked = await post("/api/fork", { project: PROJECTS.web.id, session: session.id, item: prompts[1].id, text: "이번에는 이렇게 해줘" });
      assert.equal(forked.status, 200, JSON.stringify(forked.body));
      let said: Talk["items"] = [];
      for (let tries = 0; tries < 40 && said.length < 2; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        if ((await (await fetch(at + "/api/turn/active?session=" + forked.body.session)).json()).turn) continue;
        said = (await talk(forked.body.session)).items;
      }
      assert.match(said[1]?.text ?? "", /요청 1개와 그 답까지를 물려받았/, name);
    }
    // A piece is cut from what was left behind as from anything else that was said, and is sent on: to another
    // session, and to the very session that left it behind, which has it no more.
    const map = SESSIONS.map;
    const behind = (await talk(map.id)).gone[0].items.find((item) => item.kind === "answer")!;
    const piece = { sessionId: map.id, itemId: behind.id, start: 0, end: behind.text.length };
    for (const to of [SESSIONS.form.id, map.id]) {
      const sent = await post("/api/send", { project: PROJECTS.web.id, session: to, text: "고치기 전의 답도 참고해줘", pieces: [piece] });
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      for (let tries = 0; tries < 40; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        if (!(await (await fetch(at + "/api/turn/active?session=" + to)).json()).turn) break;
      }
      const said = (await talk(to)).items;
      assert.match(said.at(-1)?.text ?? "", /함께 받은 조각 1개/); // the stand-in says back what it was given
    }
    // each arrived, and is a line from where it was cut; the session's own is in the talk it was sent back into
    const snap = (await (await fetch(at + "/api/snapshot?project=" + PROJECTS.web.id)).json()) as Snapshot;
    const lines = snap.links.filter((link) => link.kind === "transfer" && link.from.itemId === behind.id);
    assert.deepEqual(lines.map((link) => link.to.sessionId).sort(), [map.id, SESSIONS.form.id].sort());
    assert.ok(!snap.items.some((item) => item.id === behind.id)); // it is still of no talk
    // followed from where it was cut, it went to those two; followed back from where it arrived, it came from there
    const way = async (item: string) => (await (await fetch(at + "/api/trace?project=" + PROJECTS.web.id + "&item=" + encodeURIComponent(item))).json()) as { steps: { dir: string; link: { id: string } }[]; left: Record<string, { kind: string; at: number }> };
    const from = await way(behind.id);
    assert.deepEqual(from.steps.filter((step) => step.dir === "onward").map((step) => step.link.id).sort(), lines.map((link) => link.id).sort());
    assert.deepEqual(from.left, { [behind.id]: { kind: "answer", at: from.left[behind.id]?.at } });
    const arrived = lines.find((link) => link.to.sessionId === SESSIONS.form.id)!;
    const back = await way(arrived.to.itemId!);
    assert.deepEqual(back.steps.filter((step) => step.dir === "back").map((step) => step.link.id), [arrived.id]);
    assert.equal(back.left[behind.id]?.kind, "answer");
  } finally {
    await served.close();
  }
});

test("with no project to begin it in, a first session is begun in a folder the person chose, and that folder is then a project", { skip }, async () => {
  useDemoHomes();
  useStandIns();
  process.env.CONTEXT_FLOW_PROJECTS = "folders"; // as where the Codex app has no projects: the folders the sessions worked in are
  const served = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await served.ready);
  const get = async (path: string) => (await (await fetch(at + path)).json()) as Record<string, any>;
  const post = async (path: string, payload: unknown) => {
    const got = await fetch(at + path, { method: "POST", headers: { "content-type": "application/json", origin: at }, body: JSON.stringify(payload) });
    return { status: got.status, body: (await got.json()) as Record<string, any> };
  };
  const folder = join(home, "work", "first-try");
  mkdirSync(join(folder, ".git"), { recursive: true });
  mkdirSync(join(folder, "src"), { recursive: true });
  try {
    // the folder as the window shows it: what is in it, whether it is a git work tree, and which folder is the
    // project of a session begun there (the work tree it lies in)
    const top = await get("/api/folders?path=" + encodeURIComponent(folder));
    assert.deepEqual([top.git, top.folders.map((one: { path: string; git: boolean }) => [basename(one.path), one.git])], [true, [["src", false]]]);
    const inner = await get("/api/folders?path=" + encodeURIComponent(join(folder, "src")));
    assert.deepEqual([inner.git, inner.up, inner.project], [false, folder, top.shown]);
    assert.equal((await fetch(at + "/api/folders?path=" + encodeURIComponent(join(folder, "nowhere")))).status, 400);
    // the top folder, a folder that is not there, and pieces (there is no session yet to cut them from) are refused
    for (const [cwd, pieces] of [["/", []], [join(folder, "nowhere"), []], [folder, [{ sessionId: SESSIONS.tests.id, itemId: "x", start: 0, end: 1 }]]] as const) {
      assert.equal((await post("/api/new", { client: "claude", text: "x", cwd, pieces })).status, 400);
    }
    // each with a model chosen in the window, for a session of any client one is begun with
    for (const [client, cwd, model] of [["claude", folder, "haiku"], ["codex", join(folder, "src"), "demo-codex-mini"], ["agy", folder, "demo-agy-mini"], ["gemini", join(folder, "src"), "gemini-2.5-pro"]] as const) {
      const begun = await post("/api/new", { client, text: "첫 세션 시험", cwd, model });
      assert.equal(begun.status, 200, JSON.stringify(begun.body));
      assert.deepEqual([begun.body.cwd, begun.body.model], [cwd, model]);
      for (let tries = 0; tries < 40 && (await get("/api/turn/active?session=" + begun.body.session)).turn; tries += 1) await new Promise((resolve) => setTimeout(resolve, 250));
      // the work tree is a project of its own, and the session is in it
      const project = (await get("/api/projects")).projects.find((one: { roots: string[] }) => one.roots.join() === folder);
      assert.ok(project, "the folder is a project");
      const session = (await get("/api/snapshot?project=" + encodeURIComponent(project.id))).sessions.find((one: { id: string }) => one.id === begun.body.session);
      assert.deepEqual([session?.client, session?.cwd, session?.model], [client, cwd, model]);
    }
  } finally {
    delete process.env.CONTEXT_FLOW_PROJECTS;
    await served.close();
  }
});

test("from a map, a session is begun in a folder outside its projects, chosen from the disk: of the project that folder is in, or of a project of its own from then on; any project can be taken off the list, and a folder put on it", { skip }, async () => {
  useDemoHomes();
  useStandIns();
  const served = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await served.ready);
  const get = async (path: string) => (await (await fetch(at + path)).json()) as Record<string, any>;
  const post = async (path: string, payload: unknown) => {
    const got = await fetch(at + path, { method: "POST", headers: { "content-type": "application/json", origin: at }, body: JSON.stringify(payload) });
    return { status: got.status, body: (await got.json()) as Record<string, any> };
  };
  const done = async (session: string) => {
    for (let tries = 0; tries < 40 && (await get("/api/turn/active?session=" + session)).turn; tries += 1) await new Promise((resolve) => setTimeout(resolve, 250));
  };
  const made = join(home, "work", "new-repo"); // a repository just made, in no project of the sidebar
  mkdirSync(join(made, ".git"), { recursive: true });
  mkdirSync(join(made, "src"), { recursive: true });
  try {
    // the window is told which project there is already that a folder is of, and of none for the new repository
    assert.deepEqual((await get("/api/folders?path=" + encodeURIComponent(PROJECTS.web.root))).of, { id: PROJECTS.web.id, name: PROJECTS.web.name });
    const top = await get("/api/folders?path=" + encodeURIComponent(made) + "&near=1");
    assert.deepEqual([top.of, top.git, Array.isArray(top.near)], [undefined, true, true]);
    // the top folder, and a folder that is not there, are refused
    for (const cwd of ["/", join(made, "nowhere")]) assert.equal((await post("/api/new", { project: PROJECTS.api.id, client: "claude", text: "x", cwd })).status, 400);
    // a folder of another project of the sidebar: the session is that project's, and nothing is kept. It runs like the
    // nearest Codex session, but with a model chosen apart from that session's
    const there = await post("/api/new", { project: PROJECTS.api.id, client: "codex", text: "다른 프로젝트 폴더에서", cwd: PROJECTS.web.root, model: "demo-codex-mini" });
    assert.equal(there.status, 200, JSON.stringify(there.body));
    assert.deepEqual([there.body.project?.id, there.body.model], [PROJECTS.web.id, "demo-codex-mini"]);
    await done(there.body.session);
    const web = await get("/api/snapshot?project=" + PROJECTS.web.id);
    assert.equal(web.sessions.find((one: { id: string }) => one.id === there.body.session)?.model, "demo-codex-mini");
    // the new repository, with a piece of this map along: the session is of a project of its own, its work tree
    const snap = await get("/api/snapshot?project=" + PROJECTS.api.id);
    const answer = (snap.items as { id: string; sessionId: string; kind: string; size: number }[]).find((item) => item.sessionId === SESSIONS.tests.id && item.kind === "answer")!;
    const piece = { sessionId: answer.sessionId, itemId: answer.id, start: 0, end: Math.min(40, answer.size) };
    const begun = await post("/api/new", { project: PROJECTS.api.id, client: "claude", text: "새 저장소에서 시작", cwd: join(made, "src"), pieces: [piece] });
    assert.equal(begun.status, 200, JSON.stringify(begun.body));
    assert.deepEqual([begun.body.cwd, begun.body.project?.roots, /^dir-/.test(begun.body.project?.id)], [join(made, "src"), [made], true]);
    await done(begun.body.session);
    // it is kept, and is a project beside the sidebar's from then on
    assert.deepEqual((JSON.parse(readFileSync(join(FLOW, "folders.json"), "utf8")) as { root: string }[]).map((one) => one.root), [made]);
    const listed = await get("/api/projects");
    // (the ones found from the folders come after those: told apart here, since the tests before this one left
    // sessions of their own in folders the sidebar does not have)
    const arranged = (projects: { id: string; found?: boolean }[]) => projects.filter((one) => !one.found).map((one) => one.id);
    assert.deepEqual([listed.from, arranged(listed.projects)], ["sidebar", [PROJECTS.api.id, PROJECTS.web.id, begun.body.project.id]]);
    // The folder of the demo that the sidebar does not have is on the list for the session that worked there: found
    // from the folders, after the others, and on a map like any project, which says where it was found.
    const found = listed.projects.filter((one: { found?: boolean }) => one.found) as { id: string; name: string; roots: string[]; kept?: boolean }[];
    assert.deepEqual(listed.projects.slice(-found.length), found);
    const outside = found.find((one) => one.name === OUTSIDE.name);
    assert.deepEqual([outside?.roots, outside?.kept], [[OUTSIDE.root], undefined]);
    const ops = await get("/api/snapshot?project=" + outside!.id);
    assert.deepEqual(ops.sessions.map((one: { id: string; client: string }) => [one.id, one.client]), [[OUTSIDE_SESSION.id, "claude"]]);
    assert.ok(ops.notes.some((note: string) => note.startsWith("Codex 앱의 사이드바에 없는 폴더에서 찾은 프로젝트입니다(‘" + OUTSIDE.name + "’)")));
    assert.ok(!(await get("/api/snapshot?project=" + PROJECTS.api.id)).notes.some((note: string) => note.includes("사이드바에 없는 폴더")));
    // put on the map beside the one it was begun from, the session is in it, with the line of the piece it was given
    const both = await get("/api/snapshot?project=" + PROJECTS.api.id + "," + begun.body.project.id);
    const session = both.sessions.find((one: { id: string }) => one.id === begun.body.session);
    assert.deepEqual([session?.projectId, session?.cwd], [begun.body.project.id, join(made, "src")]);
    assert.ok(both.links.some((link: { kind: string; from: { itemId: string }; to: { sessionId: string } }) => link.kind === "transfer" && link.from.itemId === answer.id && link.to.sessionId === begun.body.session));
    // The screen may take any of them off its list. A project of the sidebar is set apart (hidden.json), and is read
    // as before; it is put back on the list as it was.
    assert.deepEqual(listed.projects.filter((one: { found?: boolean }) => !one.found).map((one: { kept?: boolean }) => Boolean(one.kept)), [false, false, true]);
    const apart = await post("/api/projects/forget", { project: PROJECTS.api.id });
    assert.equal(apart.status, 200, JSON.stringify(apart.body));
    assert.deepEqual([apart.body.gone, apart.body.projects.filter((one: { found?: boolean }) => !one.found).map((one: { id: string; hidden?: boolean }) => one.id + (one.hidden ? " hidden" : ""))], [undefined, [PROJECTS.api.id + " hidden", PROJECTS.web.id, begun.body.project.id]]);
    assert.deepEqual(JSON.parse(readFileSync(join(FLOW, "hidden.json"), "utf8")), [PROJECTS.api.id]);
    assert.equal((await get("/api/snapshot?project=" + PROJECTS.api.id)).project.id, PROJECTS.api.id);
    const unhidden = await post("/api/projects/unhide", { project: PROJECTS.api.id });
    assert.ok(unhidden.body.projects.every((one: { hidden?: boolean }) => !one.hidden));
    assert.equal((await post("/api/projects/unhide", { project: "dir-000000000000" })).status, 404);
    assert.equal((await post("/api/projects/forget", { project: "dir-000000000000" })).status, 404);
    // One found from the folders is set apart the same way, and put back.
    const aside = await post("/api/projects/forget", { project: outside!.id });
    assert.deepEqual([aside.status, aside.body.gone, aside.body.projects.find((one: { id: string }) => one.id === outside!.id)?.hidden], [200, undefined, true]);
    assert.ok(!(await post("/api/projects/unhide", { project: outside!.id })).body.projects.some((one: { hidden?: boolean }) => one.hidden));
    // The one the screen put there goes: only the note of it, the session's own record stays where its client wrote
    // it. A session worked in its folder, so the folder is on the list for that still, found from the folders: taken
    // off the list, it is set apart there.
    const forgot = await post("/api/projects/forget", { project: begun.body.project.id });
    assert.equal(forgot.status, 200, JSON.stringify(forgot.body));
    assert.deepEqual(arranged(forgot.body.projects), [PROJECTS.api.id, PROJECTS.web.id]);
    const left = forgot.body.projects.find((one: { id: string }) => one.id === begun.body.project.id);
    assert.deepEqual([left?.found, left?.hidden, left?.kept], [true, true, undefined]);
    assert.deepEqual(JSON.parse(readFileSync(join(FLOW, "folders.json"), "utf8")), []);
    assert.ok(session.recordPath && existsSync(session.recordPath), "the session's record is still there");
    // What was let go is said, and can be put back as it was: the same project, kept at the same time, and on the list
    assert.deepEqual(forgot.body.gone.map((one: { root: string }) => one.root), [made]);
    const back = await post("/api/projects/keep", { folders: forgot.body.gone });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.deepEqual(back.body.projects.filter((one: { found?: boolean }) => !one.found).map((one: { id: string; kept?: boolean; hidden?: boolean }) => one.id + (one.kept ? " kept" : "") + (one.hidden ? " hidden" : "")), [PROJECTS.api.id, PROJECTS.web.id, begun.body.project.id + " kept"]);
    assert.deepEqual(JSON.parse(readFileSync(join(FLOW, "folders.json"), "utf8")), forgot.body.gone);
    // nothing to put back, the top folder, and a folder that is not there, are refused
    for (const folders of [[], [{ root: "/", at: 1 }], [{ root: join(made, "nowhere"), at: 1 }]]) assert.equal((await post("/api/projects/keep", { folders })).status, 400);
    // A folder put on the list from the screen. One of a project of the sidebar is that project, put back on the list
    // if it was set apart, and nothing is kept for it. One in no project is a project of its own, its work tree, kept
    // as the newest of the screen's.
    await post("/api/projects/forget", { project: PROJECTS.web.id });
    const known = await post("/api/projects/add", { folder: PROJECTS.web.root });
    assert.deepEqual([known.status, known.body.known, known.body.project.id, known.body.projects.some((one: { hidden?: boolean }) => one.hidden)], [200, true, PROJECTS.web.id, false]);
    assert.deepEqual(JSON.parse(readFileSync(join(FLOW, "folders.json"), "utf8")), forgot.body.gone);
    const other = join(home, "work", "other-repo");
    mkdirSync(join(other, ".git"), { recursive: true });
    mkdirSync(join(other, "docs"), { recursive: true });
    const added = await post("/api/projects/add", { folder: join(other, "docs") });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    assert.deepEqual([added.body.known, added.body.project.roots, added.body.project.kept], [false, [other], true]);
    assert.deepEqual(arranged(added.body.projects), [PROJECTS.api.id, PROJECTS.web.id, added.body.project.id, begun.body.project.id]);
    // the top folder, and a folder that is not there, are refused
    for (const folder of ["/", join(made, "nowhere")]) assert.equal((await post("/api/projects/add", { folder })).status, 400);
  } finally {
    rmSync(join(FLOW, "folders.json"), { force: true });
    rmSync(join(FLOW, "hidden.json"), { force: true });
    await served.close();
  }
});

test("a Codex or a Claude Code session is summed up apart, on a copy that is not kept and has nothing to act with; the summary goes like a piece, and its line says it was one; a Gemini session is not summed up", { skip }, async () => {
  useDemoHomes();
  useStandIns();
  const served = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await served.ready);
  const post = async (path: string, payload: unknown) => {
    const got = await fetch(at + path, { method: "POST", headers: { "content-type": "application/json", origin: at }, body: JSON.stringify(payload) });
    return { status: got.status, body: (await got.json()) as Record<string, any> };
  };
  const ended = async (session: string) => {
    for (let tries = 0; tries < 40; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (!(await (await fetch(at + "/api/turn/active?session=" + session)).json()).turn) return read();
    }
    throw new Error("the turn did not end");
  };
  const project = PROJECTS.web.id;
  try {
    const before = await read();
    const records = { codex: readFileSync(rolloutPath(SESSIONS.map.id)), claude: readFileSync(transcriptPath(PROJECTS.web.root, SESSIONS.form.id)) };
    // Codex: an ephemeral fork in a read-only sandbox that asks nobody, with no hooks, apps, MCP servers or plugins
    const codex = await post("/api/summary", { project, session: SESSIONS.map.id });
    assert.equal(codex.status, 200, JSON.stringify(codex.body));
    assert.match(codex.body.summary.text, /^1\. 목표: /);
    assert.match(codex.body.summary.text, /\(기록 남기지 않음 · 샌드박스 read-only\/readOnly · 승인 never\/never · 훅 꺼짐 · 앱 꺼짐 · MCP 서버 1개 꺼짐 · 플러그인 1개 꺼짐\)$/);
    // Claude Code: a fork that is not saved, with no tools, MCP servers, plugins, commands or hooks, in plan mode, asking nobody
    const claude = await post("/api/summary", { project, session: SESSIONS.form.id });
    assert.equal(claude.status, 200, JSON.stringify(claude.body));
    assert.match(claude.body.summary.text, /\(기록 남기지 않음 · 도구 없음 · 모드 plan · 물음 none · MCP 없음 · 플러그인 6개 꺼짐 · 명령 없음 · 훅 꺼짐\)$/);
    // neither session was touched, and no session was added
    assert.deepEqual(readFileSync(rolloutPath(SESSIONS.map.id)), records.codex);
    assert.deepEqual(readFileSync(transcriptPath(PROJECTS.web.root, SESSIONS.form.id)), records.claude);
    let { snapshot, bodies } = await read();
    assert.deepEqual(snapshot.sessions.map((one) => one.id).sort(), before.snapshot.sessions.map((one) => one.id).sort());
    // it is of the talk up to its last item
    const last = (session: string) => [...bodies.values()].filter((one) => one.sessionId === session).sort((one, other) => one.at - other.at).at(-1)!.id;
    assert.equal(codex.body.summary.itemId, last(SESSIONS.map.id));
    const piece = (made: Record<string, any>) => ({ sessionId: made.summary.sessionId, itemId: made.summary.itemId, start: 0, end: 0, summary: made.summary.id });
    // a summary that is not kept here goes nowhere
    assert.equal((await post("/api/send", { project, session: SESSIONS.message.id, text: "이어서 해줘", pieces: [{ ...piece(codex.body), summary: "smnotkept" }] })).status, 400);
    // sent with a message, it goes as a piece of the kind 요약 and is a line from the item it is of
    const sent = await post("/api/send", { project, session: SESSIONS.message.id, text: "이 요약을 보고 이어서 해줘", pieces: [piece(codex.body)] });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    ({ snapshot, bodies } = await ended(SESSIONS.message.id));
    const asked = [...bodies.values()].filter((one) => one.sessionId === SESSIONS.message.id && one.kind === "prompt").at(-1)!;
    assert.match(asked.text, /kind="요약">\n1\. 목표: /);
    const line = snapshot.links.find((link) => link.kind === "transfer" && link.from.sessionId === SESSIONS.map.id && link.to.sessionId === SESSIONS.message.id);
    assert.deepEqual([line?.summary, line?.from.itemId, line?.from.start, line?.excerpt?.startsWith("1. 목표: ")], [true, codex.body.summary.itemId, undefined, true]);
    // set to wait for a Gemini app session, it goes through the hook with what is typed there, and is a line of a summary too
    const queued = await post("/api/queue", { project, session: GEMINI_APP_SESSION.id, pieces: [piece(claude.body)] });
    assert.equal(queued.status, 200, JSON.stringify(queued.body));
    assert.match(say("gemini-app", "요약을 보고 이어서 해줘"), /조각 1개/);
    ({ snapshot } = await read());
    assert.equal(snapshot.links.find((link) => link.kind === "transfer" && link.from.sessionId === SESSIONS.form.id && link.to.sessionId === GEMINI_APP_SESSION.id)?.summary, true);
    // a Gemini CLI, Gemini app or agy CLI session is not summed up here
    for (const session of [GEMINI_SESSION.id, GEMINI_APP_SESSION.id, AGY_SESSION.id]) assert.equal((await post("/api/summary", { project, session })).status, 400);
  } finally {
    await served.close();
  }
});

test("a plugin writes through the API with this user's key in place of the screen's origin; the pieces it takes go in a prompt it sends itself, the session's hook adds them to that prompt no second time, and they are a line", { skip }, async () => {
  useDemoHomes();
  const served = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await served.ready);
  const post = async (path: string, payload: unknown, headers: Record<string, string>) => {
    const got = await fetch(at + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(payload) });
    return { status: got.status, body: (await got.json()) as Record<string, any> };
  };
  const project = PROJECTS.api.id;
  try {
    const key = readFileSync(join(process.env.CONTEXT_FLOW_HOME!, "api-token"), "utf8").trim();
    assert.match(key, /^[0-9a-f]{64}$/);
    const before = await read();
    const answer = [...before.bodies.values()].find((item) => item.sessionId === SESSIONS.tests.id && item.kind === "answer")!;
    const piece = { sessionId: answer.sessionId, itemId: answer.id, start: 0, end: Math.min(40, answer.text.length) };
    // neither another page's origin nor a wrong key is taken
    assert.equal((await post("/api/queue", { project, session: SESSIONS.ci.id, pieces: [piece] }, { origin: "https://example.com" })).status, 403);
    assert.equal((await post("/api/queue", { project, session: SESSIONS.ci.id, pieces: [piece] }, { "x-context-flow-token": "0".repeat(64) })).status, 403);
    const keyed = { "x-context-flow-token": key };
    const queued = await post("/api/queue", { project, session: SESSIONS.ci.id, pieces: [piece] }, keyed);
    assert.equal(queued.status, 200, JSON.stringify(queued.body));
    // taken for a prompt that did not go, the piece waits again
    const first = await post("/api/take", { project, session: SESSIONS.ci.id, via: "herdr" }, keyed);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal((await read()).snapshot.waiting.length, 0);
    assert.equal((await post("/api/take/end", { take: first.body.take, sent: false }, keyed)).status, 200);
    assert.deepEqual((await read()).snapshot.waiting.map((one) => one.id), queued.body.queued);
    // taken again with another piece picked, and the waiting one picked once more, and sent in the plugin's own
    // prompt: the waiting piece goes once, and the hook finds nothing to add
    const second = { ...piece, start: 0, end: Math.min(20, answer.text.length) };
    const taken = await post("/api/take", { project, session: SESSIONS.ci.id, via: "herdr", pieces: [piece, second] }, keyed);
    assert.equal(taken.body.pieces.length, 2);
    assert.match(taken.body.context, new RegExp('<context-piece id="' + queued.body.queued[0] + '"'));
    assert.match(say("ci", "이어서 해줘\n\n" + taken.body.context), /걸려 있던 조각은 없었습니다/);
    assert.equal((await post("/api/take/end", { take: taken.body.take, sent: true }, keyed)).status, 200);
    assert.equal((await post("/api/take/end", { take: taken.body.take, sent: true }, keyed)).status, 404);
    const { snapshot } = await read();
    for (const id of taken.body.pieces) {
      const link = snapshot.links.find((one) => one.id === "transfer:" + id);
      assert.deepEqual([link?.from.sessionId, link?.to.sessionId], [SESSIONS.tests.id, SESSIONS.ci.id]);
      assert.equal(readTransfers().find((one) => one.id === id)?.via, "herdr");
    }
    assert.equal(snapshot.waiting.length, 0);
    // with nothing waiting and nothing picked there is nothing to take
    assert.deepEqual((await post("/api/take", { project, session: SESSIONS.ci.id, via: "orca" }, keyed)).body, { take: null, context: "", pieces: [] });
  } finally {
    await served.close();
  }
});

test("a picture an answer names in its project's folder is served from there, and nothing else is", { skip }, async () => {
  useDemoHomes();
  const root = PROJECTS.api.root;
  const dot = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"); // a picture of one dot
  mkdirSync(join(root, "plots"), { recursive: true });
  writeFileSync(join(root, "plots", "dot.png"), dot);
  writeFileSync(join(root, "plots", "notes.txt"), "no picture\n");
  symlinkSync(join(root, "plots", "notes.txt"), join(root, "plots", "notes.png")); // a link named like a picture, to a file in the project
  writeFileSync(join(home, "outside.png"), dot);
  symlinkSync(join(home, "outside.png"), join(root, "plots", "outside.png")); // a link out of the project
  const served = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await served.ready);
  const picture = (path: string) => fetch(at + "/api/local-picture?project=" + encodeURIComponent(PROJECTS.api.id) + "&path=" + encodeURIComponent(path));
  try {
    const got = await picture("plots/dot.png");
    assert.equal(got.status, 200);
    assert.equal(got.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), dot);
    assert.equal((await picture(join(root, "plots", "dot.png"))).status, 200); // named by its whole path
    for (const path of ["plots/notes.txt", "plots/notes.png", "plots/outside.png", join(home, "outside.png"), "../../outside.png", "plots/missing.png"]) {
      assert.equal((await picture(path)).status, 404, path);
    }
  } finally {
    await served.close();
  }
});

test("a talk comes with how many steps each turn took, which are given for the turn asked for; those of a session at work, wherever it was opened, are told while it works; one that Orca holds is spoken to by way of Orca unless it is asked for apart", { skip }, async () => {
  useDemoHomes();
  await make(); // (as the story begins)
  useStandIns();
  const session = SESSIONS.tests; // a Claude Code session at rest
  const project = PROJECTS[session.project].id;
  // a stand-in for Orca, which holds that session as a chat
  mkdirSync(ORCA, { recursive: true });
  const calls = join(ORCA, "calls");
  const program = join(ORCA, "orca.cjs");
  const db = new DatabaseSync(join(ORCA, "agent-session-domain.db"));
  db.exec("CREATE TABLE IF NOT EXISTS agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL, adopted_native_id TEXT)");
  db.prepare("INSERT INTO agent_session_records VALUES ('chat-tests', '{}', ?)").run(session.id);
  db.close();
  writeFileSync(program, "#!" + process.execPath + "\nrequire('node:fs').appendFileSync(" + JSON.stringify(calls) + ", JSON.stringify(process.argv.slice(2)) + '\\n'); console.log(JSON.stringify({ ok: true, result: { places: [{ kind: 'chat' }] } }));\n");
  chmodSync(program, 0o755);
  const before = process.env.CONTEXT_FLOW_ORCA;
  process.env.CONTEXT_FLOW_ORCA = program;
  const served = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await served.ready);
  const get = async (path: string, more: Record<string, string> = {}) => {
    const got = await fetch(at + path, { headers: { "sec-fetch-site": "same-origin", ...more } });
    return { status: got.status, body: (await got.json()) as any };
  };
  const post = async (path: string, payload: unknown) => {
    const got = await fetch(at + path, { method: "POST", headers: { "content-type": "application/json", origin: at }, body: JSON.stringify(payload) });
    return { status: got.status, body: (await got.json()) as Record<string, any> };
  };
  const agentCalls = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").map((one) => JSON.parse(one) as string[]) : []).filter((one) => one[0] === "agent");
  const settled = async () => {
    for (let tries = 0; tries < 60; tries += 1) {
      if (!(await get("/api/turn/active?session=" + session.id)).body.turn) return;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.fail("the turn did not end");
  };
  try {
    const shown = (await get("/api/snapshot?project=" + project)).body as Snapshot;
    assert.deepEqual(shown.sessions.filter((one) => one.inOrca).map((one) => one.id), [session.id]);
    // what each turn took, and what the steps of one were
    const talk = (await get("/api/talk?session=" + session.id)).body as { items: { id: string; kind: string; turnId: string }[]; steps: Record<string, [number, number]> };
    const [turn, [count, failed]] = Object.entries(talk.steps)[0];
    assert.ok(talk.items.some((item) => item.turnId === turn));
    const { steps } = (await get("/api/steps?session=" + session.id + "&turn=" + turn)).body as { steps: { name: string; state: string }[] };
    assert.deepEqual([steps.length, steps.filter((step) => step.state === "failed").length], [count, failed]);
    assert.ok(count > 0 && steps.every((step) => step.name && step.state !== "running"));
    assert.deepEqual((await get("/api/steps?session=" + session.id + "&turn=none")).body, { steps: [] });
    assert.equal((await get("/api/steps?session=none&turn=" + turn)).status, 404);
    assert.equal((await get("/api/steps?session=" + session.id + "&turn=" + turn, { "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await get("/api/doing?session=" + session.id)).body.doing, null); // it rests

    // one at work in a window of its own, which Orca does not run
    const path = transcriptPath(PROJECTS[session.project].root, session.id);
    const last = readFileSync(path, "utf8").trim().split("\n").map((one) => JSON.parse(one)).findLast((one) => one.type === "assistant");
    const now = new Date().toISOString();
    appendFileSync(path, [
      { ...last, type: "user", uuid: "step-ask", parentUuid: last.uuid, timestamp: now, message: { role: "user", content: "한 번 더 돌려줘" } },
      { ...last, uuid: "step-use", parentUuid: "step-ask", timestamp: now, message: { ...last.message, id: "m-use", stop_reason: "tool_use", content: [{ type: "tool_use", id: "use-1", name: "Bash", input: { command: "pytest -q", description: "테스트 돌리기" } }] } },
    ].map((one) => JSON.stringify(one) + "\n").join(""));
    await get("/api/snapshot?project=" + project);
    const { doing } = (await get("/api/doing?session=" + session.id)).body as { doing: { count: number; steps: { what: string; state: string }[] } | null };
    assert.deepEqual([doing?.count, doing?.steps.map((step) => [step.what, step.state])], [1, [["테스트 돌리기", "running"]]]);
    assert.ok(!("step-ask" in (await get("/api/talk?session=" + session.id)).body.steps)); // (told as it goes, not as a turn that is over)
    appendFileSync(path, [
      { ...last, type: "user", uuid: "step-came", parentUuid: "step-use", timestamp: now, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "use-1", content: "3 passed" }] } },
      { ...last, uuid: "step-said", parentUuid: "step-came", timestamp: now },
    ].map((one) => JSON.stringify(one) + "\n").join(""));
    await get("/api/snapshot?project=" + project);
    assert.deepEqual((await get("/api/talk?session=" + session.id)).body.steps["step-ask"], [1, 0]);

    // said to it from the screen: by way of Orca, files named in the words, and nothing is started here
    const lines = () => readFileSync(path, "utf8").trim().split("\n").length;
    const were = lines();
    const files = [{ name: "dot.png", type: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" }];
    const sent = await post("/api/send", { project, session: session.id, text: "Orca로 가는 말", files });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    await settled();
    const [show, send] = agentCalls();
    assert.deepEqual([show, send.slice(0, 3)], [["agent", "show", "chat-tests", "--json"], ["agent", "send", "chat-tests"]]);
    assert.match(send[3], /^--text=Orca로 가는 말[^]*dot\.png/);
    assert.equal(lines(), were);
    // asked for apart: the client is started here, and Orca is told nothing
    assert.equal((await post("/api/send", { project, session: session.id, text: "여기서 따로 하는 말", via: "own" })).status, 200);
    await settled();
    assert.equal(agentCalls().length, 2);
    assert.ok(readFileSync(path, "utf8").includes("여기서 따로 하는 말"));
  } finally {
    await served.close();
    if (before === undefined) delete process.env.CONTEXT_FLOW_ORCA;
    else process.env.CONTEXT_FLOW_ORCA = before;
    rmSync(ORCA, { recursive: true, force: true });
  }
});

test("a session is marked for every screen: named, kept at the top whether or not its project is read, left out; its record stays as it is", { skip }, async () => {
  useDemoHomes();
  await make();
  const server = serve(0, join(ROOT, "packages", "web", "dist"));
  const at = "http://127.0.0.1:" + (await server.ready);
  const get = async (path: string) => (await fetch(at + path)).json();
  const post = async (path: string, body: unknown) => { const got = await fetch(at + path, { method: "POST", headers: { "content-type": "application/json", origin: at }, body: JSON.stringify(body) }); return { status: got.status, body: await got.json() }; };
  const { cause, slow } = SESSIONS;
  const titled = async (project: string, id: string) => (await get("/api/snapshot?project=" + project)).sessions.find((one: { id: string }) => one.id === id);
  try {
    const record = rolloutPath(cause.id);
    const before = readFileSync(record, "utf8");
    const was = (await titled(PROJECTS.api.id, cause.id)).title;
    assert.deepEqual((await get("/api/projects")).pins, []);
    for (const [body, status] of [[{ sessions: [], pin: true }, 400], [{ sessions: [cause.id] }, 400], [{ sessions: ["no-such-session"], pin: true }, 404], [{ sessions: ["no-such-session"], pin: false }, 404]] as const) {
      assert.equal((await post("/api/sessions/mark", body)).status, status, JSON.stringify(body));
    }
    // one of each of two projects at once
    const both = await post("/api/sessions/mark", { sessions: [cause.id, slow.id], pin: true });
    assert.equal(both.status, 200, JSON.stringify(both.body));
    assert.deepEqual(both.body.pins.map((one: { id: string; projectId: string }) => [one.id, one.projectId]).sort(), [[cause.id, PROJECTS.api.id], [slow.id, PROJECTS.web.id]].sort());
    await post("/api/sessions/mark", { sessions: [cause.id], name: "중복 예약의 뿌리" });
    const named = await titled(PROJECTS.api.id, cause.id);
    assert.deepEqual([named.title, named.given, typeof named.pinned], ["중복 예약의 뿌리", was, "number"]);
    assert.equal((await get("/api/sessions?project=" + PROJECTS.api.id)).sessions.find((one: { id: string }) => one.id === cause.id).title, "중복 예약의 뿌리");
    assert.equal((await get("/api/projects")).pins.find((one: { id: string }) => one.id === cause.id).title, "중복 예약의 뿌리");
    // another screen that is open is told what was marked, also of a session of a project that is not on its map
    const screen = (await fetch(at + "/api/events?project=" + PROJECTS.web.id)).body!.getReader();
    await screen.read(); // the greeting
    let heard = "";
    // left out of the list it is at the top of it no more, and is told of still
    await post("/api/sessions/mark", { sessions: [cause.id], hide: true });
    const hidden = await titled(PROJECTS.api.id, cause.id);
    assert.deepEqual([hidden.hidden, hidden.pinned], [true, undefined]);
    assert.deepEqual((await get("/api/projects")).pins.map((one: { id: string }) => one.id), [slow.id]);
    const late = setTimeout(() => void screen.cancel(), 3000);
    while (!heard.includes('"t":"marked"')) {
      const got = await screen.read();
      if (got.done) break;
      heard += Buffer.from(got.value).toString("utf8");
    }
    clearTimeout(late);
    await screen.cancel();
    const told = JSON.parse(heard.split("\n").find((line) => line.includes('"t":"marked"'))!.slice("data:".length));
    assert.deepEqual([told.sessions.map((one: { id: string; hidden?: boolean }) => [one.id, one.hidden]), told.pins.length], [[[cause.id, true]], 1]);
    // what is exported has the name, and nothing of how the list is kept
    const exported = await (await fetch(at + "/api/export?project=" + PROJECTS.api.id + "&as=json")).json();
    const there = exported.snapshot.sessions.find((one: { id: string }) => one.id === cause.id);
    assert.deepEqual([there.title, there.given, there.pinned, there.hidden], ["중복 예약의 뿌리", undefined, undefined, undefined]);
    // all taken back: nothing is kept, and the client's record was never written to
    await post("/api/sessions/mark", { sessions: [cause.id, slow.id], name: "", pin: false, hide: false });
    assert.deepEqual([(await titled(PROJECTS.api.id, cause.id)).title, JSON.parse(readFileSync(join(FLOW, "marks.json"), "utf8"))], [was, {}]);
    assert.equal(readFileSync(record, "utf8"), before);
  } finally {
    await server.close();
  }
});
