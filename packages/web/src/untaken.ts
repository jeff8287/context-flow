// The words that went from here to a session, for as long as it is not known that the session took them. They left the
// box when they were sent: should the session turn out not to have taken them, they are nowhere else. Nothing of the
// page in here, so that it can be tried without one; how they are put back is chat.ts.
import type { Sent } from "../../core/src/model.ts";

export interface Untaken {
  turn: string;
  text: string;
  /** The pieces of the basket that went with them. */
  pieces: string[];
  /** What is known by now. back: the session did not take them. doubt: it may have, or not. */
  now?: "back" | "doubt";
  /** They stand over the box, until the person puts them in it or lets them go: something else was being written. */
  shown?: true;
}
/** By session, those sent first first. The windows of one page share it: a talk may be moved to another one meanwhile. */
export type AllUntaken = Map<string, Untaken[]>;

export function wentOut(all: AllUntaken, session: string, one: Untaken): void {
  all.set(session, [...(all.get(session) ?? []), one]);
}

export function letGo(all: AllUntaken, session: string, turn: string): void {
  const rest = (all.get(session) ?? []).filter((one) => one.turn !== turn);
  if (rest.length) all.set(session, rest);
  else all.delete(session);
}

/** What became of the turn they went with. (Of one that the person stopped only the talk that followed it can tell
 *  whether the session had begun to answer.) */
export function hearUntaken(all: AllUntaken, sent: Sent[]): void {
  if (!all.size) return;
  for (const one of sent) {
    const was = all.get(one.session)?.find((other) => other.turn === one.id);
    if (!was) continue;
    if (one.state === "failed" && (one.unsaid || one.maybe)) was.now = one.unsaid ? "back" : "doubt";
    else if (one.state === "failed" || one.state === "done" || one.state === "given") letGo(all, one.session, one.id);
  }
}

/** What is to be done with those that did not go in. fill: this one goes into the box, which is free. The rest are
 *  shown over it. */
export function toOffer(all: AllUntaken, session: string, free: boolean): { fill?: Untaken; shown: Untaken[] } {
  const those = (all.get(session) ?? []).filter((one) => one.now);
  const fill = free && !those.some((one) => one.shown) ? those.find((one) => one.now === "back") : undefined;
  const shown = those.filter((one) => one !== fill);
  for (const one of shown) one.shown = true;
  return { ...(fill ? { fill } : {}), shown };
}
