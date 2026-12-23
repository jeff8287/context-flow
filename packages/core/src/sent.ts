// What became of what was said to the sessions from this tool. A screen shows a turn only in the talk it has open,
// and reads only the sessions of its map: what fails anywhere else would pass unseen, or look like a turn that ended.
// So the server keeps what was said last to every session, and tells every screen when it comes to something else.
// While a session is still at one thing the next may be reserved for it: each is kept by its own id, and goes its way.
// Little of it is written down: after the server starts again only the messages that still wait are known, and the
// turns it broke off when it ended (store.ts).
import { randomUUID } from "node:crypto";
import type { Place, Sent, SentNow } from "./model.ts";
import type { Turn } from "./talk.ts";

/** The session something is said to, said in full: it may be told of where it is not on the map. */
export interface Hearer extends Place { session: string }

/** How long what is over, and needs nobody any more, is still told of: for a screen that was closed, or away, meanwhile. */
const KEPT = 10 * 60_000;
const MOST = 300;
const past = (one: Sent) => one.state === "done" || one.state === "given" || one.state === "stopped" || Boolean(one.seen);

export type SentLog = ReturnType<typeof sentLog>;
/** tell: called once for all that changed at a time, with everything there is to tell. */
export function sentLog(tell: (now: SentNow) => void) {
  const all = new Map<string, Sent>(); // by id; the one that changed last stands last
  const stopped = new Set<string>(); // the turns the person stopped: that is no failure
  const theirs = new Set<string>(); // what Orca took, and nothing was heard of since: its turn goes on without this server
  const server = randomUUID(); // a screen tells by it that another server speaks, which knows nothing of the turns of the one before
  let at = Date.now(); // rises with every change, also over a new start of the server: a screen drops what comes late
  let owed = false;
  const now = (): SentNow => ({ at, server, sent: [...all.values()] });
  const changed = () => {
    at = Math.max(at + 1, Date.now());
    if (owed) return;
    owed = true;
    queueMicrotask(() => { owed = false; tell(now()); });
  };
  const set = (one: Sent) => {
    all.delete(one.id);
    all.set(one.id, one);
    for (const [id, old] of all) if ((past(old) && one.at - old.at > KEPT) || all.size > MOST) all.delete(id);
    changed();
  };
  /** What came to nothing is not marked any more. (Words that are kept to be sent again are, until they are sent or
   *  taken back.) It is still told of a while: the record looks as if that turn had ended well. */
  const see = (which: (one: Sent) => boolean): boolean => {
    const those = [...all.values()].filter((one) => one.state === "failed" && !one.reserved && !one.seen && which(one));
    for (const one of those) all.set(one.id, { ...one, seen: true });
    if (those.length) changed();
    return those.length > 0;
  };
  /** Something else is said to a session: how the things before it ended is no longer what the person has to look at.
   *  (What failed only after this was said they do not know of: this was reserved before, and goes by itself.) */
  const next = (session: string, id: string, said: number) => see((one) => one.session === session && one.id !== id && one.at <= said);
  return {
    now,
    one: (id: string): Sent | undefined => all.get(id),
    /** It waits for the session's turn to end. said: when the person said it, if that was before now. */
    waits(who: Hearer, id: string, said = Date.now()) {
      next(who.session, id, said);
      set({ ...who, id, said, at: Date.now(), state: "waiting" });
    },
    /** A reserved message could not be delivered: its words are kept in the reservation. maybe: they may have gone in. */
    kept(who: Hearer, id: string, error: string, maybe = false, said = Date.now()) {
      const { from, said: first = said } = all.get(id) ?? {};
      set({ ...who, id, said: first, ...(from ? { from } : {}), at: Date.now(), state: "failed", error, ...(maybe ? { maybe: true } : { unsaid: true }), reserved: true });
    },
    /** A reservation is no longer to be sent from here. (No turn of the session ended with that.) */
    ends(id: string, why: string) {
      const one = all.get(id);
      if (!one) return;
      const { unsaid: _, maybe: __, from: ___, ...rest } = one;
      set({ ...rest, at: Date.now(), state: "stopped", error: why, reserved: true });
    },
    /** The turns that are under way, and that end when this server does. */
    under: () => [...all.values()].filter((one) => (one.state === "running" || one.state === "asks") && !theirs.has(one.id)),
    /** The server before this one ended while the session was at it, and the turn with it. */
    broke(one: Sent) { set({ ...one, state: "failed", error: "답하는 중에 서버가 다시 시작되어 멈췄습니다. 어디까지 했는지 대화에서 확인해 주세요" }); },
    /** A turn was begun with it. id: the reservation's, when it was one. */
    goes(who: Hearer, turn: Turn, id: string = turn.id) {
      const asks = new Set<string>();
      let taken = false;
      const from = Date.now();
      const said = all.get(id)?.said ?? from;
      const to = (state: Sent["state"], more: Pick<Sent, "error" | "unsaid" | "maybe"> = {}) => {
        if (all.get(id)?.state !== state) set({ ...who, id, said, from, at: Date.now(), state, ...more });
      };
      const hear = (event: Turn["events"][number]) => {
        if (event.t === "prompt") return;
        if (event.t !== "done") taken = true;
        if (event.t === "step" && event.kind === "orca") theirs.add(id);
        else if (event.t === "text") theirs.delete(id); // (what it answered was heard here after all)
        else if (event.t === "ask") asks.add(event.id);
        else if (event.t === "answered") asks.delete(event.id);
        if (event.t !== "done") return to(asks.size ? "asks" : "running");
        const orca = theirs.delete(id);
        const byHand = stopped.delete(turn.id);
        if (event.ok || (byHand && orca)) return to(orca ? "given" : "done"); // (only the waiting for Orca was stopped)
        if (byHand) return to("stopped");
        to("failed", { error: event.error ?? "답을 마치지 못했습니다", ...(taken ? {} : event.maybe ? { maybe: true } : { unsaid: true }) });
      };
      next(who.session, id, said);
      set({ ...who, id, said, from, at: from, state: "running" });
      for (const event of [...turn.events]) hear(event); // (one that is known only now may have come some way)
      if (!turn.done) turn.listen(hear);
    },
    /** The person stops a turn. */
    stops(turn: Turn) { if (!turn.done) stopped.add(turn.id); },
    /** The person has seen how this one ended, or has gone on with the session since. */
    seen: (session: string, id: string): boolean => see((one) => one.session === session && one.id === id),
  };
}
