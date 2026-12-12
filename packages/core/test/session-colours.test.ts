import assert from "node:assert/strict";
import { test } from "node:test";
import { makeBundle, readBundle } from "../src/bundle.ts";
import type { ItemHead, Link, Origin, Session, Snapshot } from "../src/model.ts";
import { forgetPastes, pasteLinks } from "../src/paste.ts";
import { assignColours, colourHistory, paint, sessionOwner } from "../src/session-colours.ts";

const DAY = 86_400_000;
const session = (id: string, startedAt: number, origin: Origin = "user", parentId: string | null = null): Session => ({
  id, client: "codex", projectId: "synthetic", cwd: "/work", title: id, model: null, origin, parentId,
  startedAt, updatedAt: startedAt, activity: "idle", nowFile: null, recordPath: null,
  counts: { prompts: 1, answers: 0, changes: 0 },
});
const prompt = (sessionId: string, at: number): ItemHead => ({
  sessionId, id: sessionId + ":" + at, at, kind: "prompt", turnId: null, size: 0, label: "",
});
const piece = (from: string, to: ItemHead, kind: "transfer" | "paste" = "transfer"): Link => ({
  id: "piece:" + from + ">" + to.id, kind, grade: kind === "transfer" ? "recorded" : "paste",
  from: { sessionId: from, at: 3 }, to: { sessionId: to.sessionId, at: to.at, itemId: to.id },
});
const record = (sessions: Session[]): Snapshot => ({
  version: 1, madeAt: 100, project: { id: "synthetic", roots: [], name: "Synthetic" },
  sessions, items: sessions.map((one) => prompt(one.id, one.startedAt)), links: [], waiting: [], notes: [], overlaps: [],
  hooks: { codex: "absent", claude: "absent", gemini: "absent", antigravity: "absent", agy: "absent", orca: "absent" },
});
const colours = (snap: Snapshot) => assignColours(colourHistory(snap));
const hues = (snap: Snapshot) => [...colours(snap).values()].map((one) => one.hue);

test("roots use the reference distances and ties, and later starts see only the previous day and their first request", () => {
  const base = Array.from({ length: 9 }, (_, i) => session("root-" + i, i + 1));
  const start = DAY + 9;
  const snap = record([...base, session("new", start)]);
  const earlierHues = [262, 82, 172, 352, 37, 127, 217, 307, 14];
  assert.deepEqual(hues(snap), [...earlierHues, 149]); // day boundary includes the ninth root
  const second = prompt("new", start + 1);
  snap.items.push(second, prompt("root-2", start + 2)); // a later turn cannot make its session active at the earlier birth
  snap.links.push(piece("root-2", second));
  assert.deepEqual(hues(snap), [...earlierHues, 149]);
  for (const kind of ["transfer", "paste"] as const) {
    snap.links = [piece("root-2", prompt("new", start), kind)];
    assert.deepEqual(hues(snap), [...earlierHues, 284]);
  }
});

test("forks take the six reference places with alternating steps, and grandchildren go outwards at half the distance", () => {
  const base = session("parent", 1);
  const forks = Array.from({ length: 6 }, (_, i) => session("fork-" + i, i + 2, "fork", base.id));
  const snap = record([base, ...forks, session("grandchild", 8, "fork", forks[1].id), session("copy", 9, "imported", "grandchild")]);
  const actual = colours(snap);
  assert.deepEqual([...actual.values()].map(({ hue, step, root }) => [hue, step, root]), [
    [262, 0, 0], [282, 1, 0], [242, 1, 0], [302, 0, 0], [222, 0, 0], [322, 1, 0], [202, 1, 0], [232, 0, 0], [232, 0, 0],
  ]);

  const otherRoots = Array.from({ length: 9 }, (_, i) => session("root-" + i, i + 1));
  const crowded = record([...otherRoots, session("fork", 10, "fork", "root-8")]);
  assert.deepEqual(colours(crowded).get("fork"), { hue: 54, step: 0, root: 8 });
});

test("forks skip positions near active strangers and positions occupied by quiet strangers on the same step", () => {
  // 12° is too close to the active fork at 17°, so 332° is used.
  const active = record([
    ...Array.from({ length: 5 }, (_, i) => session("r" + i, i + 1)),
    session("f1", 6, "fork", "r4"), session("f2", 7, "fork", "r4"), session("f3", 8, "fork", "r3"),
  ]);
  assert.deepEqual(colours(active).get("f3"), { hue: 332, step: 1, root: 3 });

  // The inactive 242° fork still occupies that hue on step 1. The other side at 202° is free.
  const quiet = record([
    session("a", 1), session("b", 2, "fork", "a"), session("c", 3, "fork", "a"),
    session("d", 4, "fork", "b"), session("e", DAY + 5), session("f", DAY + 6),
    session("g", DAY * 2 + 7), session("h", DAY * 2 + 8), session("i", DAY * 2 + 9, "fork", "f"),
  ]);
  assert.deepEqual(colours(quiet).get("i"), { hue: 202, step: 1, root: 5 });
});

test("record prefixes and shuffled input give the same colours, including copies and nested attached talks", () => {
  const snap = record([
    session("b-parent", 1), session("a-fork", 1, "fork", "b-parent"), session("root", 2),
    session("sub", 3, "subagent", "a-fork"), session("side", 4, "side", "sub"),
    { ...session("copy", 1, "imported", "side"), importedAt: 5 }, session("last", DAY + 2),
  ]);
  snap.items.push(prompt("root", DAY + 3));
  snap.links.push(piece("side", prompt("last", DAY + 2)));
  const actual = colours(snap);
  assert.deepEqual(colours({ ...snap, sessions: snap.sessions.toReversed(), items: snap.items.toReversed(), links: snap.links.toReversed() }), actual);
  assert.deepEqual(actual.get("copy"), actual.get("a-fork"));
  assert.equal(actual.has("sub"), false);
  assert.equal(actual.has("side"), false);
  const byId = new Map(snap.sessions.map((one) => [one.id, one]));
  assert.equal(sessionOwner(byId, "side")?.id, "a-fork");
  const began = (one: Session) => one.importedAt ?? one.startedAt;
  for (const at of [1, 2, 4, 5, DAY + 2]) {
    const prefix = colours({ ...snap,
      sessions: snap.sessions.filter((one) => began(one) <= at),
      items: snap.items.filter((one) => one.at <= at),
      links: snap.links.filter((one) => one.to.at <= at),
    });
    assert.deepEqual(prefix, new Map([...actual].filter(([id]) => began(byId.get(id)!) <= at)));
  }
});

test("a selected bundle replays the full map's colours without the omitted sessions' ids or text", () => {
  const snap = record([session("hidden-parent", 1), session("independent", 2), session("fork", 3, "fork", "hidden-parent"), session("afterward", 4)]);
  const exported = JSON.stringify(makeBundle(snap, new Map(), { sessions: ["fork"] }));
  const bundle = readBundle(JSON.parse(exported));
  assert.deepEqual(bundle.snapshot.sessions.map((one) => one.id), ["fork"]);
  assert.equal(bundle.colourHistory?.starts.length, 3);
  assert.doesNotMatch(JSON.stringify(bundle.colourHistory), /hidden-parent|independent|afterward|#[0-9a-f]{6}/);
  assert.deepEqual(assignColours(bundle.colourHistory!).get("fork"), colours(snap).get("fork"));
  assert.ok(!makeBundle(snap, new Map()).colourHistory);
});

test("an old paste keeps its origin when the same text becomes common in later answers", () => {
  const text = "이 테스트의 긴 문장은 여러 요청에서 복사된 문장과 어느 시각에 같은 글이 되었는지 확인하기 위해 만들었습니다. 앞서 보낸 것만 맥락으로 이어지고 뒤에 기록된 동일한 답들은 관련이 없습니다.";
  const sessions = Array.from({ length: 7 }, (_, i) => session("s" + i, i + 1));
  const said = (i: number, kind: "answer" | "prompt", at: number) => ({ ...prompt("s" + i, at), kind, text });
  const early = [said(0, "answer", 1), said(1, "prompt", 2)];
  const later = [...early, ...sessions.slice(2).map((_, i) => said(i + 2, "answer", i + 3)), said(1, "prompt", 12)];
  forgetPastes();
  const links = pasteLinks(early, sessions.slice(0, 2));
  assert.equal(links.length, 1);
  forgetPastes();
  assert.deepEqual(pasteLinks(later, sessions), links);
});

test("both themes match the reference's gamut-limited sRGB colours", () => {
  const pairs = [[0, 0], [180, 0], [262, 0], [282, 1], [275.5, 1]] as const;
  assert.deepEqual(pairs.map(([hue, step]) => paint("light", hue, step)), ["#a93b65", "#007a6b", "#3664be", "#4941a1", "#3e45a3"]);
  assert.deepEqual(pairs.map(([hue, step]) => paint("dark", hue, step)), ["#e183a1", "#2fbda7", "#7ba4f0", "#b3b6ff", "#abb9ff"]);
});
