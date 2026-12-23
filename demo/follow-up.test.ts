import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { FollowUp, Item, Sent, SentNow, Snapshot, TurnEvent } from "../packages/core/src/model.ts";

// Like demo.test.ts, keep the fixtures beside the demo so their work folders are usable by the server.
const home = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), "home-test-follow-up-"));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.CONTEXT_FLOW_DEMO_HOME = home;
process.env.CONTEXT_FLOW_ORCA = "off";
delete process.env.CONTEXT_FLOW_ORCA_HISTORY;
delete process.env.CONTEXT_FLOW_DEMO_ANSWERS;
delete process.env.CONTEXT_FLOW_PROJECTS;
const { FLOW, PROJECTS, ROOT, SESSIONS, iso, line, rolloutPath, useDemoHomes, useStandIns } = await import("./world.ts");
useDemoHomes();
const { make, unfit } = await import("./make.ts");
const { serve } = await import("../packages/core/src/server.ts");

const options = { skip: unfit() ? "the repository is under a temporary folder" : false, timeout: 25_000 };
const project = PROJECTS.api.id;
const browser = { "sec-fetch-site": "same-origin" };
const pollWindow = 1_750; // Allow at least one 1,500 ms server poll.

function ok<T>(response: { status: number; body: T }): T {
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

async function startDemo(t: TestContext) {
  await make();
  useStandIns();
  return startServer(t);
}

/** A server over the records as they are: the demo's are not made anew. */
async function startServer(t: TestContext) {
  const server = serve(0, join(ROOT, "packages", "web", "dist"));
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + (await server.ready);

  const request = async <T>(path: string, init: RequestInit) => {
    const response = await fetch(origin + path, { ...init, signal: AbortSignal.timeout(5_000) });
    return { status: response.status, body: (await response.json()) as T };
  };
  const get = async <T>(path: string, headers?: HeadersInit) => ok(await request<T>(path, { headers }));
  const post = <T = unknown>(path: string, body: unknown) => request<T>(path, {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const snapshot = () => get<Snapshot>("/api/snapshot?project=" + project);
  const active = (session: string, headers: HeadersInit = browser) => get<{ turn: string | null; followUp?: FollowUp | null }>(
    "/api/turn/active?session=" + session, headers,
  );

  async function waitForTurn(session: string) {
    const until = Date.now() + 8_000;
    while (Date.now() < until) {
      const { turn } = await active(session);
      if (turn) return turn;
      await delay(100);
    }
    assert.fail("the server did not start a turn for the follow-up");
  }

  // The stand-in asks permission for edits. Run the checks while the turn is held, then decline the edit.
  async function finishTurn(turn: string, whileWaiting?: () => Promise<void>) {
    const stream = await fetch(origin + "/api/turn/stream?turn=" + turn, { signal: AbortSignal.timeout(12_000) });
    assert.equal(stream.status, 200);
    assert.ok(stream.body);
    const decoder = new TextDecoder();
    let rest = "";
    let answer = "";
    let asked = false;
    let done: TurnEvent | undefined;
    for await (const chunk of stream.body) {
      rest += decoder.decode(chunk, { stream: true });
      for (let end = rest.indexOf("\n\n"); end !== -1; end = rest.indexOf("\n\n")) {
        const event = JSON.parse(rest.slice(0, end).replace(/^data: /, "")) as TurnEvent;
        rest = rest.slice(end + 2);
        if (event.t === "ask") {
          assert.equal(asked, false, "the synthetic edit asks for approval once");
          asked = true;
          await whileWaiting?.();
          assert.deepEqual(ok(await post("/api/turn/answer", { turn, id: event.id, allow: false })), { ok: true });
        }
        if (event.t === "text") answer += event.d;
        if (event.t === "done") done = event;
      }
    }
    assert.deepEqual(done, { t: "done", ok: true });
    assert.ok(asked, "the turn waited for approval");
    return answer;
  }

  return { active, finishTurn, get, origin, post, server, snapshot, waitForTurn };
}

test("a busy turn allows one follow-up across windows, with cancellation and one delivery of the replacement", options, async (t) => {
  const { active, finishTurn, get, post, snapshot, waitForTurn } = await startDemo(t);
  const session = SESSIONS.docs.id;
  const target = { project, session };
  const firstText = "Edit NOTES.md for the first turn.";
  const text = "Edit NOTES.md using the attached guidance.";
  const before = await snapshot();
  const source = before.items.find((item) => item.sessionId === SESSIONS.ci.id && item.kind === "answer");
  assert.ok(source, "the synthetic source answer exists");
  const { text: sourceText } = await get<Item>("/api/item?id=" + encodeURIComponent(source.id));
  const pieceText = sourceText.slice(0, 40);
  const piece = { sessionId: source.sessionId, itemId: source.id, start: 0, end: pieceText.length };
  const files = [{ name: "follow-up.txt", type: "text/plain", data: Buffer.from("synthetic note\n").toString("base64") }];
  const payload = { ...target, text, pieces: [piece], files };

  const { turn } = ok(await post<{ turn: string }>("/api/send", { ...target, text: firstText }));
  await finishTurn(turn, async () => {
    const { followUp: canceled } = ok(await post<{ followUp: FollowUp }>("/api/follow-up", { ...target, text: "Cancel this follow-up." }));
    const cancel = { session, id: canceled.id };
    assert.deepEqual(await active(session), { turn, followUp: canceled });
    assert.deepEqual(ok(await post("/api/follow-up/cancel", cancel)), { ok: true });
    assert.deepEqual(await active(session), { turn, followUp: null });

    const replies = await Promise.all([
      post<{ followUp?: FollowUp }>("/api/follow-up", payload),
      post<{ followUp?: FollowUp }>("/api/follow-up", payload),
    ]);
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409], JSON.stringify(replies));
    const queued = replies.find((reply) => reply.status === 200)?.body.followUp;
    assert.ok(queued?.id);
    assert.notEqual(queued.id, canceled.id);
    assert.deepEqual(queued, { id: queued.id, text, pieces: 1, files: 1, status: "waiting" });
    assert.deepEqual(ok(await post("/api/follow-up/cancel", cancel)), { ok: false });

    const token = readFileSync(join(FLOW, "api-token"), "utf8").trim();
    assert.deepEqual(await active(session, { "x-context-flow-token": token }), { turn, followUp: queued });
    assert.deepEqual(await active(session, {}), { turn });
    await delay(pollWindow);
    assert.deepEqual(await active(session), { turn, followUp: queued });
  });

  const next = await waitForTurn(session);
  assert.notEqual(next, turn);
  const answer = await finishTurn(next);
  assert.match(answer, /함께 받은 조각 1개:/);
  assert.ok(answer.includes(pieceText.replace(/\s+/g, " ").trim()), "the agent received the selected text");
  assert.match(answer, /함께 받은 파일 1개: follow-up\.txt \(\d+바이트, 읽을 수 있습니다\)/);

  await delay(pollWindow);
  assert.deepEqual(await active(session), { turn: null, followUp: null });
  const after = await snapshot();
  const prompts = (state: Snapshot) => state.items.filter((item) => item.sessionId === session && item.kind === "prompt");
  const delivered = prompts(after).slice(prompts(before).length);
  assert.deepEqual(delivered.map((item) => item.label), [firstText, text]);
  const transfers = after.links.filter((link) => link.kind === "transfer" && link.from.itemId === piece.itemId && link.to.sessionId === session);
  assert.deepEqual(transfers.map((link) => [link.excerpt, link.to.itemId]), [[pieceText, delivered[1].id]]);
});

test("the follow-up waits for a turn recorded by an external client", options, async (t) => {
  const { active, finishTurn, post, snapshot, waitForTurn } = await startDemo(t);
  const session = SESSIONS.ci.id;
  const text = "Edit NOTES.md after the external turn.";
  const payload = { project, session, text };
  const record = (type: "task_started" | "task_complete") => appendFileSync(rolloutPath(session), line({
    timestamp: iso(Date.now()), type: "event_msg", payload: { type, turn_id: "external-demo-turn" },
  }));

  record("task_started");
  assert.equal((await snapshot()).sessions.find((one) => one.id === session)?.activity, "running");
  assert.deepEqual(await active(session), { turn: null, followUp: null });
  assert.equal((await post("/api/send", payload)).status, 409);
  const { followUp } = ok(await post<{ followUp: FollowUp }>("/api/follow-up", payload));
  assert.equal(followUp.status, "waiting");
  await delay(pollWindow);
  assert.deepEqual(await active(session), { turn: null, followUp });

  record("task_complete");
  const answer = await finishTurn(await waitForTurn(session));
  assert.ok(answer.includes(text), "the stand-in received the queued message");
  assert.deepEqual(await active(session), { turn: null, followUp: null });
});

test("reserving a follow-up validates uploaded files upfront instead of deferring failure", options, async (t) => {
  const { post } = await startDemo(t);
  const session = SESSIONS.ci.id;
  const tooMany = Array.from({ length: 9 }, (_, i) => ({
    name: `file-${i}.txt`,
    type: "text/plain",
    data: Buffer.from("ok").toString("base64"),
  }));
  const rejected = await post("/api/follow-up", { project, session, text: "Too many files", files: tooMany });
  assert.equal(rejected.status, 400);
});

/** What a screen is told of what was said (the `sent` events), the newest last. */
async function listening(t: TestContext, origin: string) {
  const heard: SentNow[] = [];
  const line = new AbortController();
  t.after(() => line.abort());
  const stream = await fetch(origin + "/api/events?project=" + project, { signal: line.signal });
  void (async () => {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of stream.body!) {
      rest += decoder.decode(chunk, { stream: true });
      for (let end = rest.indexOf("\n\n"); end !== -1; end = rest.indexOf("\n\n")) {
        const text = rest.slice(0, end);
        rest = rest.slice(end + 2);
        if (!text.startsWith("data: ")) continue;
        const event = JSON.parse(text.slice(6));
        if (event.t === "sent") heard.push({ at: event.at, sent: event.sent });
      }
    }
  })().catch(() => {});
  const states = (session: string) => heard.map((now) => now.sent.find((one) => one.session === session)?.state).filter((state, at, all) => state !== all[at - 1]);
  const until = async (session: string, state: Sent["state"] | undefined, ms = 8_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await delay(50)) {
      const one = heard.at(-1)?.sent.find((other) => other.session === session);
      if (heard.length && one?.state === state) return one;
    }
    assert.fail("not told that " + session + " came to " + state + ": " + JSON.stringify(heard.at(-1)));
  };
  return { heard, states, until };
}

test("every screen is told what became of what was said, also when it fails after it went", options, async (t) => {
  const { get, origin, post, snapshot } = await startDemo(t);
  const { until, states } = await listening(t, origin);
  const target = { project, session: SESSIONS.docs.id };
  const { turn } = ok(await post<{ turn: string }>("/api/send", { ...target, text: "도중에 실패해 주세요" }));
  const failed = (await until(target.session, "failed"))!;
  assert.deepEqual([failed.id, failed.unsaid, failed.reserved, failed.project], [turn, undefined, undefined, project]);
  assert.match(failed.error!, /한도에 닿았습니다/);
  assert.deepEqual(states(target.session), ["running", "failed"]);
  // the record reads as if the turn had ended: only what the server says of it tells otherwise
  const map = await snapshot();
  assert.equal(map.sessions.find((one) => one.id === target.session)?.activity, "waiting");
  assert.equal(map.sent?.sent.find((one) => one.session === target.session)?.state, "failed");

  // seen, it is told of no more; what is seen must be the very one
  assert.deepEqual(ok(await post("/api/sent/seen", { session: target.session, id: "another" })), { ok: false });
  assert.deepEqual(ok(await post("/api/sent/seen", { session: target.session, id: failed.id })), { ok: true });
  await until(target.session, undefined);

  // one that failed before a word was answered can be said again; and it is let go once the talk has gone on elsewhere
  ok(await post("/api/send", { ...target, text: "바로 실패해 주세요" }));
  assert.equal((await until(target.session, "failed"))!.unsaid, true);
  await delay(20);
  appendFileSync(rolloutPath(target.session), [
    { type: "event_msg", payload: { type: "task_started", turn_id: "typed-elsewhere" } },
    { type: "event_msg", payload: { type: "item_completed", turn_id: "typed-elsewhere", completed_at_ms: Date.now() + 5, item: { type: "UserMessage", content: [{ type: "text", text: "앱에서 이어서 합니다" }] } } },
  ].map((row) => line({ timestamp: iso(Date.now() + 5), ...row })).join(""));
  await get("/api/snapshot?project=" + project);
  await until(target.session, undefined);
});

test("a reservation that could not be sent keeps its words, and goes when it is sent again", options, async (t) => {
  const { active, finishTurn, origin, post, waitForTurn } = await startDemo(t);
  const { until, states } = await listening(t, origin);
  const target = { project, session: SESSIONS.docs.id };
  const { turn } = ok(await post<{ turn: string }>("/api/send", { ...target, text: "Edit NOTES.md first." }));
  let id = "";
  await finishTurn(turn, async () => {
    id = ok(await post<{ followUp: FollowUp }>("/api/follow-up", { ...target, text: "바로 실패해 주세요" })).followUp.id;
  });
  const failed = (await until(target.session, "failed"))!;
  assert.deepEqual([failed.id, failed.reserved, failed.unsaid], [id, true, true]);
  assert.deepEqual(states(target.session).slice(-3), ["waiting", "running", "failed"]);
  const kept = (await active(target.session)).followUp;
  assert.deepEqual([kept?.status, kept?.text], ["failed", "바로 실패해 주세요"]);
  // it is not tried again by itself, nothing else goes before it, and seeing it does not lose it
  assert.match((await post<{ error: string }>("/api/send", { ...target, text: "다른 말" })).body.error, /보내지 못한 메시지가/);
  assert.deepEqual(ok(await post("/api/sent/seen", { session: target.session, id })), { ok: false });
  assert.deepEqual(ok(await post("/api/follow-up/again", { session: target.session, id })), { ok: true });
  await until(target.session, "running");
  await until(target.session, "failed");
  assert.deepEqual(ok(await post("/api/follow-up/cancel", { session: target.session, id })), { ok: true });
  await until(target.session, undefined);
  assert.deepEqual(readdirSync(join(FLOW, "follow-ups")), []);
  ok(await post("/api/send", { ...target, text: "Edit NOTES.md now." }));
  await finishTurn(await waitForTurn(target.session));
});

test("a reservation outlives the server: the next one sends it once, asks first when it is late, and never says twice what may have gone", options, async (t) => {
  const { finishTurn, post, server } = await startDemo(t);
  const target = { project, session: SESSIONS.docs.id };
  const path = join(FLOW, "follow-ups", target.session + ".json");
  const { turn } = ok(await post<{ turn: string }>("/api/send", { ...target, text: "Edit NOTES.md first." }));
  let id = "";
  await finishTurn(turn, async () => {
    id = ok(await post<{ followUp: FollowUp }>("/api/follow-up", { ...target, text: "Edit NOTES.md after the server is back." })).followUp.id;
    await server.close();
  }).catch(() => {}); // (the turn ends with the server)
  assert.equal(JSON.parse(readFileSync(path, "utf8")).keeper, "");
  // (the real client writes that its turn was broken off; the stand-in does not)
  appendFileSync(rolloutPath(target.session), line({ timestamp: iso(Date.now()), type: "event_msg", payload: { type: "task_complete", turn_id: "broken-off" } }));

  const next = await startServer(t);
  const said = await listening(t, next.origin);
  const again = await next.waitForTurn(target.session);
  assert.equal((await said.until(target.session, "asks"))?.id, id);
  assert.match(await next.finishTurn(again), /after the server is back/);
  await said.until(target.session, "done");
  assert.deepEqual(readdirSync(join(FLOW, "follow-ups")), []);
  const asked = (await next.snapshot()).items.filter((item) => item.sessionId === target.session && item.label.includes("after the server is back"));
  assert.equal(asked.length, 1);
  await next.server.close();

  // kept by a server that went long ago; and by one that went while it was handing it over
  const kept = { keeper: "gone", session: target.session, id: "r9", who: { session: target.session, project, projectName: "", title: "", client: "codex" }, message: { text: "Edit NOTES.md late.", pieces: [], more: { along: {}, note: "", all: "", count: 0 } } };
  const since = (minutes: number) => { const at = Date.now() / 1000 - minutes * 60; utimesSync(path, at, at); };
  writeFileSync(path, JSON.stringify(kept));
  since(30);
  const late = await startServer(t);
  assert.match((await late.active(target.session)).followUp?.error ?? "", /30분 동안 꺼져 있어서/);
  await late.server.close();
  writeFileSync(path, JSON.stringify({ ...kept, turn: "going" }));
  since(1);
  const unsure = await startServer(t);
  const { followUp } = await unsure.active(target.session);
  assert.deepEqual([followUp?.status, followUp?.text], ["failed", "Edit NOTES.md late."]);
  assert.match(followUp?.error ?? "", /이미 들어갔을 수도/);
  assert.equal((await unsure.snapshot()).sent?.sent[0].unsaid, undefined);
});
