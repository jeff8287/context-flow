// The questions of the evaluation (#132) and their answers, read from the record shown: a record made anew has its
// answers made anew with it, and an answer is what the record holds, never what someone remembers of it.
import { basename } from "node:path";
import type { Bundle } from "../packages/core/src/bundle.ts";
import type { Session } from "../packages/core/src/model.ts";
import { mainSession, sessionOwner } from "../packages/core/src/session-colours.ts";
import { flat } from "../packages/core/src/paste.ts";
import { tracePiece } from "../packages/core/src/trace.ts";
import { oneLine } from "../packages/core/src/util.ts";

/** The five questions: the three of the talk (who waits for the person, where a conclusion came from, who has not had
 *  it), and two of sessions run side by side (who changed one file at once, who wrote what one of them read). */
export type TaskKind = "waiting" | "origin" | "missed" | "sameFile" | "readFrom";
export const KINDS: readonly TaskKind[] = ["waiting", "origin", "missed", "sameFile", "readFrom"];

/** A question, and the sessions that answer it. many: more than one may be chosen (all that answer it are to be). */
export interface Task { kind: TaskKind; question: string; many: boolean; answer: string[] }

/** The questions a record answers, in the order of KINDS. A question it holds nothing for is left out: build.ts says so. */
export function tasksOf(bundle: Bundle): Task[] {
  const snap = bundle.snapshot;
  const bodies = new Map(bundle.items.map((item) => [item.id, item]));
  const byId = new Map(snap.sessions.map((session) => [session.id, session]));
  const top = (id: string) => sessionOwner(byId, id)?.id ?? id;
  const main = snap.sessions.filter(mainSession);
  const title = (id: string) => byId.get(id)?.title ?? id;
  const tasks: Task[] = [];
  // who waits for the person: its turn is over and it waits for what is said next, or it waits to be allowed or answered
  const waiting = main.filter((session: Session) => session.activity === "waiting" || Boolean(session.needs));
  if (waiting.length) tasks.push({ kind: "waiting", many: true, question: "지금 사람을 기다리는 세션을 모두 고르세요. 답을 마치고 다음 말을 기다리는 세션과, 허락이나 대답을 기다리는 세션입니다.", answer: waiting.map((session) => session.id) });
  // a conclusion: the answer said first that went on to the most other sessions (followed as the screen follows a piece)
  const spread = bundle.items
    .filter((item) => item.kind === "answer" && main.some((session) => session.id === item.sessionId))
    .map((item) => {
      const steps = tracePiece({ sessionId: item.sessionId, itemId: item.id, start: 0, end: item.text.length }, snap.links, bodies, snap.sessions);
      const reached = new Set(steps.filter((step) => step.dir === "onward").map((step) => top(step.link.to.sessionId)).filter((id) => id !== item.sessionId));
      return { item, reached, first: !steps.some((step) => step.dir === "back") };
    })
    .filter((one) => one.first && one.reached.size)
    .sort((one, other) => other.reached.size - one.reached.size || one.item.at - other.item.at)[0];
  if (spread) {
    const { item, reached } = spread;
    const shown = flat(item.text, "answer").text; // as the screen shows it: no Markdown marks
    tasks.push({ kind: "origin", many: false, question: "다음 결론이 처음 나온 세션은 어느 것인가요? ‘" + oneLine(shown, 140) + "’", answer: [item.sessionId] });
    // those at work after it was said that it did not reach
    const missed = main.filter((session) => session.id !== item.sessionId && session.updatedAt > item.at && !reached.has(session.id));
    if (missed.length) tasks.push({ kind: "missed", many: true, question: "‘" + oneLine(shown, 60) + "’ 결론이 나온 뒤에도 일한 세션 가운데, 이 결론을 받지 못한 세션을 모두 고르세요.", answer: missed.map((session) => session.id) });
  }
  // who changed one file within half an hour of each other
  const together = new Set(snap.overlaps.flatMap((overlap) => (overlap.close ?? []).flatMap((stretch) => [top(stretch.a), top(stretch.b)])));
  if (together.size) tasks.push({ kind: "sameFile", many: true, question: "같은 파일을 30분 안에 서로 이어 고친 세션을 모두 고르세요.", answer: [...together] });
  // who wrote what a session read: the one that changed the file last before it was read (the line the map draws)
  const read = snap.links.filter((link) => link.kind === "read" && link.path).sort((one, other) => one.to.at - other.to.at)[0];
  if (read?.path) tasks.push({ kind: "readFrom", many: false, question: "‘" + title(top(read.to.sessionId)) + "’ 세션이 " + basename(read.path) + " 파일을 읽었습니다. 읽기 전에 그 파일을 마지막으로 고친 세션은 어느 것인가요?", answer: [top(read.from.sessionId)] });
  return tasks;
}
