// What became of the last thing said to each session from this tool. A screen shows a turn only in the talk it has open,
// and reads only the sessions of its map: what fails anywhere else would pass unseen, or look like a turn that ended.
// So the server keeps the last thing said to every session, and tells every screen when it comes to something else.
// Nothing of it is written down: after the server starts again only the messages that still wait are known (store.ts).
import type { Place, Sent, SentNow } from "./model.ts";
import type { Turn } from "./talk.ts";

/** The session something is said to, said in full: it may be told of where it is not on the map. */
export interface Hearer extends Place { session: string }

/** How long what came to a good end is still told of: for a screen that was closed, or away, meanwhile. */
const KEPT = 10 * 60_000;
const MOST = 300;
const over = (one: Sent) => one.state === "done" || one.state === "given" || one.state === "stopped";

export type SentLog = ReturnType<typeof sentLog>;
/** tell: called once for all that changed at a time, with everything there is to tell. */
export function sentLog(tell: (now: SentNow) => void) {
  const last = new Map<string, Sent>();
  const stopped = new Set<string>(); // the turns the person stopped: that is no failure
  let at = Date.now(); // rises with every change, also over a new start of the server: a screen drops what comes late
  let owed = false;
  const now = (): SentNow => ({ at, sent: [...last.values()] });
  const changed = () => {
    at = Math.max(at + 1, Date.now());
    if (owed) return;
    owed = true;
    queueMicrotask(() => { owed = false; tell(now()); });
  };
  const set = (one: Sent) => {
    last.delete(one.session); // (the one that changed last stands last)
    last.set(one.session, one);
    for (const [session, old] of last) if ((over(old) && one.at - old.at > KEPT) || last.size > MOST) last.delete(session);
    changed();
  };
  return {
    now,
    of: (session: string): Sent | undefined => last.get(session),
    /** It waits for the session's turn to end. */
    waits(who: Hearer, id: string) { set({ ...who, id, at: Date.now(), state: "waiting" }); },
    /** A reserved message could not be delivered: its words are kept in the reservation. maybe: they may have gone in. */
    kept(who: Hearer, id: string, error: string, maybe = false) { set({ ...who, id, at: Date.now(), state: "failed", error, ...(maybe ? {} : { unsaid: true }), reserved: true }); },
    /** A turn was begun with it. id: the reservation's, when it was one. */
    goes(who: Hearer, turn: Turn, id: string = turn.id) {
      const asks = new Set<string>();
      let taken = false;
      let orca = false;
      const to = (state: Sent["state"], more: Pick<Sent, "error" | "unsaid"> = {}) => {
        const one = last.get(who.session);
        if (one && one.id !== id) return; // something else was said to it since
        if (one?.state !== state) set({ ...who, id, at: Date.now(), state, ...more });
      };
      const hear = (event: Turn["events"][number]) => {
        if (event.t === "prompt") return;
        if (event.t !== "done") taken = true;
        if (event.t === "step" && event.kind === "orca") orca = true;
        else if (event.t === "ask") asks.add(event.id);
        else if (event.t === "answered") asks.delete(event.id);
        if (event.t !== "done") return to(asks.size ? "asks" : "running");
        if (event.ok) return to(orca ? "given" : "done");
        if (stopped.delete(turn.id)) return to("stopped");
        to("failed", { error: event.error ?? "답을 마치지 못했습니다", ...(taken || event.maybe ? {} : { unsaid: true }) });
      };
      set({ ...who, id, at: Date.now(), state: "running" });
      for (const event of [...turn.events]) hear(event); // (one that is known only now may have come some way)
      if (!turn.done) turn.listen(hear);
    },
    /** The person stops a turn. */
    stops(turn: Turn) { if (!turn.done) stopped.add(turn.id); },
    /** The person has seen how it ended, or took it back: it is told of no more. id: the one that is meant. */
    drop(session: string, id?: string): boolean {
      const one = last.get(session);
      if (!one || (id !== undefined && one.id !== id)) return false;
      last.delete(session);
      changed();
      return true;
    },
  };
}
