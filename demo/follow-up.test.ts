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
        if (event.t === "sent") heard.push({ at: event.at, server: event.server, sent: event.sent });
      }
    }
  })().catch(() => {});
  const states = (id: string) => heard.map((now) => now.sent.find((one) => one.id === id)?.state).filter(Boolean).filter((state, at, all) => state !== all[at - 1]);
  // (of the thing said to it that changed last)
  const until = async (session: string, state: Sent["state"], seen = false, ms = 8_000): Promise<Sent> => {
    for (const end = Date.now() + ms; Date.now() < end; await delay(50)) {
      const one = heard.at(-1)?.sent.findLast((other) => other.session === session);
      if (one?.state === state && Boolean(one.seen) === seen) return one;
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
  const failed = (await until(target.session, "failed"));
  assert.deepEqual([failed.id, failed.unsaid, failed.reserved, failed.project], [turn, undefined, undefined, project]);
  assert.match(failed.error!, /한도에 닿았습니다/);
  assert.deepEqual(states(turn), ["running", "failed"]);
  // the record reads as if the turn had ended: only what the server says of it tells otherwise
  const map = await snapshot();
  assert.equal(map.sessions.find((one) => one.id === target.session)?.activity, "waiting");
  assert.equal(map.sent?.sent.find((one) => one.session === target.session)?.state, "failed");

  // seen, it is marked no more, and it is still known that the turn did not end well; what is seen must be the very one
  assert.deepEqual(ok(await post("/api/sent/seen", { session: target.session, id: "another" })), { ok: false });
  assert.deepEqual(ok(await post("/api/sent/seen", { session: target.session, id: failed.id })), { ok: true });
  await until(target.session, "failed", true);

  // one that failed before a word was answered can be said again; and it is let go once the talk has gone on elsewhere
  ok(await post("/api/send", { ...target, text: "바로 실패해 주세요" }));
  assert.equal((await until(target.session, "failed")).unsaid, true);
  await delay(20);
  appendFileSync(rolloutPath(target.session), [
    { type: "event_msg", payload: { type: "task_started", turn_id: "typed-elsewhere" } },
    { type: "event_msg", payload: { type: "item_completed", turn_id: "typed-elsewhere", completed_at_ms: Date.now() + 5, item: { type: "UserMessage", content: [{ type: "text", text: "앱에서 이어서 합니다" }] } } },
  ].map((row) => line({ timestamp: iso(Date.now() + 5), ...row })).join(""));
  await get("/api/snapshot?project=" + project);
  await until(target.session, "failed", true);
});

test("what is reserved while a turn is at work leaves what is told of that turn as it was", options, async (t) => {
  const { finishTurn, origin, post } = await startDemo(t);
  const { heard, until } = await listening(t, origin);
  const target = { project, session: SESSIONS.docs.id };
  const { turn } = ok(await post<{ turn: string }>("/api/send", { ...target, text: "Edit NOTES.md first." }));
  await finishTurn(turn, async () => {
    const { followUp } = ok(await post<{ followUp: FollowUp }>("/api/follow-up", { ...target, text: "Then this." }));
    await until(target.session, "waiting");
    assert.deepEqual(heard.at(-1)!.sent.filter((one) => one.session === target.session).map((one) => [one.id, one.state]), [[turn, "asks"], [followUp.id, "waiting"]]);
    assert.deepEqual(ok(await post("/api/follow-up/cancel", { session: target.session, id: followUp.id })), { ok: true });
    assert.equal((await until(target.session, "stopped")).error, "예약을 취소했습니다");
  });
  assert.equal((await until(target.session, "done")).id, turn);
});

test("a reserved message whose turn the person stops before its first word is no failure, and nothing is left in the way", options, async (t) => {
  const { active, origin, post, waitForTurn } = await startDemo(t);
  const { until } = await listening(t, origin);
  const target = { project, session: SESSIONS.docs.id };
  ok(await post("/api/follow-up", { ...target, text: "한참 생각해 주세요" })); // (the session is at rest: it goes at the next look)
  const turn = await waitForTurn(target.session);
  ok(await post("/api/turn/stop", { turn }));
  await until(target.session, "stopped");
  assert.deepEqual([(await active(target.session)).followUp, readdirSync(join(FLOW, "follow-ups"))], [null, []]);
});

test("a reservation taken back while it is looked into whether it can go stays taken back", options, async (t) => {
  const { active, origin, post } = await startDemo(t);
  process.env.CONTEXT_FLOW_DEMO_LOGGED_OUT = "900";
  t.after(() => { delete process.env.CONTEXT_FLOW_DEMO_LOGGED_OUT; });
  const { heard, until } = await listening(t, origin);
  const target = { project, session: SESSIONS.dedupe.id };
  const { followUp } = ok(await post<{ followUp: FollowUp }>("/api/follow-up", { ...target, text: "취소할 말" }));
  await delay(1_900); // (the server looks every 1.5 s, and is then told that Claude Code is not signed in 0.9 s later)
  assert.equal((await active(target.session)).followUp?.status, "waiting");
  assert.deepEqual(ok(await post("/api/follow-up/cancel", { session: target.session, id: followUp.id })), { ok: true });
  await until(target.session, "stopped");
  await delay(1_200);
  assert.equal(heard.at(-1)!.sent.findLast((one) => one.session === target.session)?.state, "stopped");
  assert.deepEqual([(await active(target.session)).followUp, readdirSync(join(FLOW, "follow-ups"))], [null, []]);
});

test("a server that was held up does not send what another one has sent meanwhile", options, async (t) => {
  const { active, finishTurn, origin, post, snapshot } = await startDemo(t);
  const { until } = await listening(t, origin);
  const target = { project, session: SESSIONS.docs.id };
  const { turn } = ok(await post<{ turn: string }>("/api/send", { ...target, text: "Edit NOTES.md first." }));
  await finishTurn(turn, async () => {
    ok(await post("/api/follow-up", { ...target, text: "한 번만 가야 하는 말" }));
    rmSync(join(FLOW, "follow-ups", target.session + ".json")); // as the other one leaves it once it has sent it
  });
  assert.match((await until(target.session, "stopped")).error!, /다른 Context Flow 서버/);
  await delay(pollWindow);
  assert.deepEqual(await active(target.session), { turn: null, followUp: null });
  assert.equal((await snapshot()).items.filter((item) => item.sessionId === target.session && item.label.includes("한 번만")).length, 0);
});

test("a turn that ends with its server is told of by the next one as one that failed", options, async (t) => {
  const { finishTurn, post, server } = await startDemo(t);
  const target = { project, session: SESSIONS.docs.id };
  const { turn } = ok(await post<{ turn: string }>("/api/send", { ...target, text: "Edit NOTES.md first." }));
  await finishTurn(turn, async () => { await server.close(); }).catch(() => {});
  const next = await startServer(t);
  const [told] = (await next.snapshot()).sent?.sent ?? [];
  assert.deepEqual([told?.id, told?.state, told?.unsaid], [turn, "failed", undefined]);
  assert.match(told.error!, /서버가 다시 시작되어/);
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
  const failed = (await until(target.session, "failed"));
  assert.deepEqual([failed.id, failed.reserved, failed.unsaid], [id, true, true]);
  assert.deepEqual(states(id), ["waiting", "running", "failed"]);
  const kept = (await active(target.session)).followUp;
  assert.deepEqual([kept?.status, kept?.text], ["failed", "바로 실패해 주세요"]);
  // it is not tried again by itself, nothing else goes before it, and seeing it does not lose it
  assert.match((await post<{ error: string }>("/api/send", { ...target, text: "다른 말" })).body.error, /보내지 못한 메시지가/);
  assert.deepEqual(ok(await post("/api/sent/seen", { session: target.session, id })), { ok: false });
  // sent again it goes by the same id, in other words if they are given: and is kept should it fail again
  const words = () => JSON.parse(readFileSync(join(FLOW, "follow-ups", target.session + ".json"), "utf8")).message.text;
  assert.deepEqual(ok(await post("/api/follow-up/again", { session: target.session, id, text: "이번에도 바로 실패해 주세요" })), { ok: true });
  assert.deepEqual(ok(await post("/api/follow-up/again", { session: target.session, id })), { ok: false }); // (it waits already)
  await until(target.session, "running");
  assert.equal((await until(target.session, "failed")).id, id);
  assert.equal(words(), "이번에도 바로 실패해 주세요");
  assert.deepEqual(ok(await post("/api/follow-up/cancel", { session: target.session, id })), { ok: true });
  await until(target.session, "stopped");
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
  // that the turn before it was broken off stays told of, though the reservation goes by itself after it
  const broken = async () => (await next.snapshot()).sent?.sent.find((one) => one.id === turn);
  assert.deepEqual([(await broken())?.state, (await broken())?.seen], ["failed", undefined]);
  const again = await next.waitForTurn(target.session);
  assert.equal((await said.until(target.session, "asks")).id, id);
  assert.match(await next.finishTurn(again), /after the server is back/);
  await said.until(target.session, "done");
  assert.deepEqual(readdirSync(join(FLOW, "follow-ups")), []);
  const asked = (await next.snapshot()).items.filter((item) => item.sessionId === target.session && item.label.includes("after the server is back"));
  assert.equal(asked.length, 1);
  assert.deepEqual([(await broken())?.state, (await broken())?.seen], ["failed", undefined]);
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
