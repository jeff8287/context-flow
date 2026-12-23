// How it stands with each of the sessions one thing was said to, worked out from what the server says became of it.
// Nothing of the page in here, so that it can be tried without one; the card that shows it is batch.ts.
import type { Sent, SessionHead } from "../../core/src/model.ts";

/** One it goes to. far: its project, when that is not on the map. */
export interface One {
  session: SessionHead;
  project: string;
  /** What it is known by to the server: the turn, or the reservation. Not there while it is on its way. */
  id?: string;
  /** Why the server would not take it. */
  refused?: string;
  /** What was last heard of it. */
  last?: Sent;
}
export type Tone = "" | "go" | "ask" | "good" | "bad";
/** How it stands with one of them. again: it can be said again. over: nothing more is to come. */
export interface Standing { word: string; why?: string; tone: Tone; again?: true; over?: true }

const SAYS: Record<Sent["state"], Standing> = {
  waiting: { word: "예약함", tone: "" },
  running: { word: "답하는 중", tone: "go" },
  asks: { word: "허용 기다림", tone: "ask" },
  given: { word: "Orca에 전함", tone: "good", over: true },
  done: { word: "끝남", tone: "good", over: true },
  stopped: { word: "멈춤", tone: "", over: true },
  failed: { word: "답하지 못함", tone: "bad", over: true },
};

/** Take what the server says now for one of them. sent: null when the server says nothing of the kind. */
export function hear(one: One, sent: Sent[] | null): void {
  if (!one.id || !sent) return;
  const now = sent.find((other) => other.session === one.session.id);
  if (now?.id === one.id) one.last = now;
  // it is told of no more. What had ended had ended; what waited was taken back; and of a turn that was under way only
  // a server that was started again knows nothing
  else if (one.last?.state === "waiting") one.last = { ...one.last, state: "stopped", error: "예약을 취소했습니다" };
  else if (one.last && !SAYS[one.last.state].over) one.last = { ...one.last, state: "stopped", error: "서버가 다시 시작되어 결과를 모릅니다. 대화에서 확인해 주세요" };
}

export function standing(one: One, told: boolean): Standing {
  if (one.refused) return { word: "보내지 못함", why: one.refused, tone: "bad", again: true, over: true };
  if (!one.id) return { word: "보내는 중", tone: "go" };
  if (!one.last) return told ? { word: "보냄", tone: "go" } : { word: "보냄", tone: "good", over: true };
  const { state: at, error, unsaid, reserved } = one.last;
  return { ...SAYS[at], ...(at === "failed" && reserved ? { word: "보내지 못함" } : {}), ...(error ? { why: error } : {}), ...(at === "failed" && unsaid ? { again: true } : {}) };
}

/** How many of them stand how, in a line. */
export function summary(all: Standing[]): string {
  const count = new Map<string, number>();
  for (const one of all) count.set(one.word, (count.get(one.word) ?? 0) + 1);
  return [...count].map(([word, times]) => word + " " + times).join(" · ");
}
