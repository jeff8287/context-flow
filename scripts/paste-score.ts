// The arithmetic of #131: how far two people's verdicts on the found pastes agree, how many of them were copied, and
// which pastes a log of the clipboard says happened. Nothing here reads records or writes files: scripts/paste-eval.ts
// does, and hands what it read to these.
import type { Item, Link } from "../packages/core/src/model.ts";
import { flat } from "../packages/core/src/paste.ts";

/** What a person judged a found paste to be: copied from the other session and pasted (copied), the same words both
 *  took from one file or one source of their own (quoted), or the same by chance (chance). */
export type Verdict = "copied" | "quoted" | "chance";
export const VERDICTS: readonly Verdict[] = ["copied", "quoted", "chance"];

/** One person's verdicts on the cases of a sample, as the sheet exports them. */
export interface Judged { annotator: string; sample: string; verdicts: Record<string, Verdict> }

/** Cohen's kappa of two lists of verdicts on the same cases: how much more they agree than two people who each gave
 *  their verdicts at random, in the shares they did. NaN with no case; 1 when both gave one and the same verdict throughout. */
export function kappa<T extends string>(one: T[], other: T[], kinds: readonly T[]): number {
  const n = one.length;
  if (!n) return NaN;
  const agree = one.filter((verdict, at) => verdict === other[at]).length / n;
  const share = (list: T[], kind: T) => list.filter((verdict) => verdict === kind).length / n;
  const chance = kinds.reduce((sum, kind) => sum + share(one, kind) * share(other, kind), 0);
  return chance === 1 ? 1 : (agree - chance) / (1 - chance);
}

/** Two people's verdicts set side by side, on the cases both judged. precision: the share each called copied.
 *  bothCopied, eitherCopied: the share both, and at least one, called copied (the precision lies between them where
 *  they disagree). kappa over the three verdicts, and over copied or not. */
export function compare(one: Judged, other: Judged) {
  const cases = Object.keys(one.verdicts).filter((id) => id in other.verdicts).sort();
  const a = cases.map((id) => one.verdicts[id]);
  const b = cases.map((id) => other.verdicts[id]);
  const of = (list: Verdict[]) => ({
    counts: Object.fromEntries(VERDICTS.map((kind) => [kind, list.filter((verdict) => verdict === kind).length])) as Record<Verdict, number>,
    precision: list.filter((verdict) => verdict === "copied").length / list.length,
  });
  const copied = (list: Verdict[]) => list.map((verdict) => (verdict === "copied" ? "copied" : "not"));
  return {
    sample: one.sample,
    cases: cases.length,
    each: [{ annotator: one.annotator, ...of(a) }, { annotator: other.annotator, ...of(b) }],
    agreement: a.filter((verdict, at) => verdict === b[at]).length / cases.length,
    kappa: kappa(a, b, VERDICTS),
    kappaCopied: kappa(copied(a), copied(b), ["copied", "not"]),
    bothCopied: a.filter((verdict, at) => verdict === "copied" && b[at] === "copied").length / cases.length,
    eitherCopied: a.filter((verdict, at) => verdict === "copied" || b[at] === "copied").length / cases.length,
    disagreed: cases.filter((id) => one.verdicts[id] !== other.verdicts[id]),
  };
}

/** The verdict two people agree on, case by case: the cases they differ on are left out. */
export function agreed(one: Judged, other: Judged): Map<string, Verdict> {
  return new Map(Object.keys(one.verdicts).filter((id) => other.verdicts[id] === one.verdicts[id]).map((id) => [id, one.verdicts[id]]));
}

/** A paste as it is compared across rules: the request it went into and the session it came from. Another rule may
 *  put it down to another item of that session, but it is the same paste. */
export const pasteKey = (link: Pick<Link, "from" | "to">, topOf: (id: string) => string) => link.to.itemId + " " + topOf(link.from.sessionId);

/** What the clipboard held, and when (scripts/clipboard-log.ts). */
export interface Copy { at: number; text: string }

/** The pastes a log of the clipboard says happened: text copied after an item of one session said it, and found in a
 *  request typed into another session after it was copied. Text no session had said is from elsewhere (a file, a web
 *  page), and is no paste from a session. Both are compared flattened, as the screen shows them; a copy shorter than
 *  least letters is left out. Keys as pasteKey makes them. */
export function copiedPastes(copies: Copy[], items: Item[], topOf: (id: string) => string, least = 40): Set<string> {
  const flatOf = new Map(items.map((item) => [item.id, flat(item.text, item.kind).text]));
  const found = new Set<string>();
  for (const copy of copies) {
    const text = flat(copy.text, "answer").text;
    if (text.length < least) continue;
    const from = new Set(items.filter((item) => item.kind !== "prompt" && item.at <= copy.at && flatOf.get(item.id)!.includes(text)).map((item) => topOf(item.sessionId)));
    for (const prompt of items.filter((item) => item.kind === "prompt" && item.at >= copy.at && flatOf.get(item.id)!.includes(text))) {
      for (const session of from) if (session !== topOf(prompt.sessionId)) found.add(prompt.id + " " + session);
    }
  }
  return found;
}

/** The same numbers in the same order from the same seed: a sample can be drawn again. */
export function shuffled<T>(list: T[], seed: number): T[] {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...list];
  for (let at = out.length - 1; at > 0; at -= 1) {
    const other = Math.floor(next() * (at + 1));
    [out[at], out[other]] = [out[other], out[at]];
  }
  return out;
}
