// How it stands with each of the sessions one thing was said to, worked out from what the server says became of it.
// Nothing of the page in here, so that it can be tried without one; the card that shows it is batch.ts.
import type { Sent, SentNow, SessionHead } from "../../core/src/model.ts";

/** One it goes to. */
export interface One {
  session: SessionHead;
  project: string;
  /** What it is known by to the server: the turn, or the reservation. Not there while it is on its way. */
  id?: string;
  /** Why the server would not take it. */
  refused?: string;
  /** Its reservation that could not be sent, which is sent again instead of the words by themselves. */
  reserved?: Sent;
  /** That reservation is there no more: it went, or was taken back. */
  none?: true;
  /** When it refused; of a reservation that is sent again, since when what is heard is of this sending. */
  at?: number;
  /** What was last heard of it, and from which start of the server. */
  last?: Sent;
  server?: string;
  /** The server was started again while the session was at it: how that ended is not known. */
  lost?: true;
  /** The person has said something else to the session since it came to nothing. */
  past?: true;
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

/** Take what the server says now for one of them. now: null when the server says nothing of the kind. */
export function hear(one: One, now: SentNow | null): void {
  if (!now) return;
  // (that it was refused may be no more than an answer that never came: what became of the reservation says)
  const goes = one.refused && one.reserved ? now.sent.find((other) => other.id === one.reserved!.id && other.at > one.reserved!.at && other.state !== "failed" && other.state !== "stopped") : undefined;
  if (goes) Object.assign(one, { id: goes.id, refused: undefined, at: goes.at });
  if (one.id) {
    const last = now.sent.find((other) => other.id === one.id && other.at >= (one.at ?? 0));
    if (last) Object.assign(one, { last, server: now.server, lost: undefined });
    // It is told of no more. That says nothing of what became of it: what had ended had ended, and what waited still
    // does, until a server says otherwise. Only of a turn that was under way another server never will.
    else if (one.server !== now.server && (one.last?.state === "running" || one.last?.state === "asks")) one.lost = true;
  }
  const since = one.refused ? one.at : one.last?.state === "failed" ? one.last.at : undefined;
  if (since !== undefined && now.sent.some((other) => other.session === one.session.id && other.id !== one.id && other.said > since)) one.past = true;
  else if (since === undefined) one.past = undefined; // (it was sent again, from here or from another screen)
}

const PAST = "그 뒤에 이 세션에 다른 말을 보냈습니다";
export function standing(one: One, told: boolean): Standing {
  if (one.lost) return { word: "알 수 없음", why: "서버가 다시 시작되어 어떻게 끝났는지 모릅니다. 대화에서 확인해 주세요", tone: "bad", over: true };
  const failed = (word: string, why: string | undefined, again: boolean): Standing => (one.past
    ? { word, why: [why, PAST].filter(Boolean).join(" · "), tone: "", over: true }
    : { word, ...(why ? { why } : {}), tone: "bad", over: true, ...(again ? { again: true } : {}) });
  if (one.refused) return failed("보내지 못함", one.refused, !one.none);
  if (!one.id) return { word: "보내는 중", tone: "go" };
  if (!one.last) return told ? { word: "보냄", tone: "go" } : { word: "보냄", tone: "good", over: true };
  const { state: at, error, unsaid, reserved } = one.last;
  if (at === "failed") return failed(reserved ? "보내지 못함" : SAYS.failed.word, error, Boolean(unsaid));
  return { ...SAYS[at], ...(error ? { why: error } : {}) };
}

export interface SummaryPart { text: string; bad: boolean }

/** How many of them stand how, each state as its own piece, failures first. */
export function summaryParts(all: Standing[]): SummaryPart[] {
  const count = new Map<string, { n: number; bad: boolean }>();
  for (const one of all) {
    const entry = count.get(one.word) ?? { n: 0, bad: false };
    entry.n += 1;
    if (one.tone === "bad") entry.bad = true;
    count.set(one.word, entry);
  }
  const parts = [...count].map(([word, { n, bad }]): SummaryPart => ({ text: word + " " + n, bad }));
  return [...parts.filter((part) => part.bad), ...parts.filter((part) => !part.bad)];
}

/** How many of them stand how, in a line. */
export function summary(all: Standing[]): string {
  return summaryParts(all).map((part) => part.text).join(" · ");
}
