// Colour comes from the record, in the order the sessions began. The screen's selection and theme play no part.
import type { ItemHead, Session, Snapshot } from "./model.ts";

const DAY = 86_400_000;
const FIRST_HUE = 262;
const STEP = 20;
const PLACES = 6;
const CLEAR = 10;
const FAR_SHARE = 0.75;
const FAR_SLACK = 5;
const SAME = 3;
const HUES = Array.from({ length: 360 }, (_, hue) => hue);

type Step = 0 | 1;
export interface Colour { hue: number; step: Step; root: number }

/** The facts a colour depends on at a session's start. References are indexes into the preceding starts. */
export interface ColourStart {
  parent?: number;
  copy?: true;
  inUse: number[];
}

/** Bundles can replay a selection's colours using anonymous starts. Only exported sessions have their ids here. */
export interface ColourHistory {
  starts: ColourStart[];
  shown: [string, number][];
}

export const mainSession = (session: Session) => session.origin !== "subagent" && session.origin !== "side";
export const emptySession = (session: Session) => session.counts.prompts + session.counts.answers + session.counts.changes === 0;

export function sessionOwner(sessions: ReadonlyMap<string, Session>, id: string): Session | undefined {
  let current = sessions.get(id);
  const seen = new Set<string>();
  while (current && !mainSession(current) && current.parentId && !seen.has(current.id)) {
    seen.add(current.id);
    current = sessions.get(current.parentId);
  }
  return current;
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

const byTime = (a: ItemHead, b: ItemHead) => a.at - b.at || compare(a.id, b.id);

function lowerBound(times: number[], at: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (times[mid] < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function colourHistory(snapshot: Pick<Snapshot, "sessions" | "items" | "links">, selected?: ReadonlySet<string>): ColourHistory {
  const sessions = new Map(snapshot.sessions.map((session) => [session.id, session]));
  const turns = new Map<string, { times: number[]; first?: ItemHead; request?: ItemHead }>();
  for (const item of snapshot.items) {
    const seen = turns.get(item.sessionId) ?? { times: [] };
    if (!seen.first || byTime(item, seen.first) < 0) seen.first = item;
    if (item.kind === "prompt") {
      if (!seen.request || byTime(item, seen.request) < 0) seen.request = item;
      seen.times.push(item.at);
    }
    turns.set(item.sessionId, seen);
  }

  const ordered = snapshot.sessions.filter((session) => mainSession(session) && !emptySession(session)).map((session) => {
    const talk = turns.get(session.id);
    // A leading answer may open turn zero. A copy can contain turns from before the copy was made.
    const first = talk?.first;
    const at = session.origin === "imported" ? Math.max(first?.at ?? 0, session.importedAt ?? session.startedAt) : first?.at ?? session.startedAt;
    const times = talk?.times.filter((time) => time >= at) ?? [];
    if (first && first.kind !== "prompt" && first.at === at) times.push(at);
    times.sort((a, b) => a - b);
    const parent = (session.origin === "fork" || session.origin === "imported") && session.parentId
      ? sessionOwner(sessions, session.parentId)?.id : undefined;
    return { id: session.id, at, times, parent, copy: session.origin === "imported", request: talk?.request };
  }).sort((a, b) => a.at - b.at || compare(a.id, b.id));

  // Ties are by id, with a parent before its children at the same time.
  const byId = new Map(ordered.map((one) => [one.id, one]));
  const seen = new Set<string>();
  const order: typeof ordered = [];
  const visit = (one: typeof ordered[number]) => {
    if (seen.has(one.id)) return;
    seen.add(one.id);
    const parent = one.parent !== undefined ? byId.get(one.parent) : undefined;
    if (parent?.at === one.at) visit(parent);
    order.push(one);
  };
  ordered.forEach(visit);

  const senders = new Map<string, Set<string>>();
  for (const link of snapshot.links) {
    if (link.kind !== "transfer" && link.kind !== "paste") continue;
    const to = byId.get(link.to.sessionId);
    if (!to?.request || to.request.at !== to.at || link.to.at > to.at) continue;
    if (link.to.itemId ? link.to.itemId !== to.request.id : link.to.at !== to.at) continue;
    const owner = sessionOwner(sessions, link.from.sessionId);
    if (owner) senders.set(to.id, (senders.get(to.id) ?? new Set()).add(owner.id));
  }

  const last = selected ? order.findLastIndex((one) => selected.has(one.id)) : order.length - 1;
  const indexes = new Map<string, number>();
  const starts: ColourStart[] = [];
  const shown: ColourHistory["shown"] = [];
  for (let index = 0; index <= last; index += 1) {
    const one = order[index];
    const inUse = new Set<number>();
    for (const sender of senders.get(one.id) ?? []) {
      const earlier = indexes.get(sender);
      if (earlier !== undefined) inUse.add(earlier);
    }
    for (let earlier = 0; earlier < index; earlier += 1) {
      const { times } = order[earlier];
      const recent = lowerBound(times, one.at - DAY);
      if (recent < times.length && times[recent] <= one.at) inUse.add(earlier);
    }
    const parent = one.parent !== undefined ? indexes.get(one.parent) : undefined;
    starts.push({ ...(parent !== undefined ? { parent, ...(one.copy ? { copy: true as const } : {}) } : {}), inUse: [...inUse].sort((a, b) => a - b) });
    indexes.set(one.id, index);
    if (!selected || selected.has(one.id)) shown.push([one.id, index]);
  }
  return { starts, shown };
}

const gap = (a: number, b: number) => {
  const d = Math.abs(a - b);
  return Math.min(d, 360 - d);
};
const room = (hue: number, used: number[]) => used.reduce((nearest, other) => Math.min(nearest, gap(hue, other)), 360);

function newHue(used: number[], allRoom: number[]): number {
  // Walk around the hue circle once, checking the two neighbours of each candidate.
  const sorted = [...new Set(used)].sort((a, b) => a - b);
  let next = 0;
  const usedRoom = HUES.map((hue) => {
    if (!sorted.length) return 360;
    while (next < sorted.length && sorted[next] < hue) next += 1;
    const before = sorted[(next + sorted.length - 1) % sorted.length];
    const after = sorted[next % sorted.length];
    return Math.min(gap(hue, before), gap(hue, after));
  });
  const farthest = Math.max(...usedRoom);
  const slack = Math.min(Math.max(FAR_SLACK, farthest * (1 - FAR_SHARE)), Math.max(0, farthest - CLEAR));
  let pick = -1;
  for (const hue of HUES) {
    if (usedRoom[hue] >= farthest - slack && (pick === -1 || allRoom[hue] > allRoom[pick])) pick = hue;
  }
  return pick;
}

type Place = Colour & { side: number; depth: number };

function forkPlace(parent: Place, earlier: Place[], inUse: Place[]): Place {
  const depth = parent.depth + 1;
  const width = STEP / 2 ** (depth - 1);
  const family = earlier.filter((one) => one.root === parent.root);
  const others = earlier.filter((one) => one.root !== parent.root);
  const used = inUse.filter((one) => one.root !== parent.root).map((one) => one.hue);
  const places = Array.from({ length: PLACES }, (_, order) => {
    const ring = Math.floor(order / 2);
    const side = order % 2 === 0 ? parent.side : -parent.side;
    const raw = parent.hue + side * (ring + 1) * width;
    const hue = raw < 0 ? raw + 360 : raw >= 360 ? raw - 360 : raw;
    const step = (parent.step ^ (ring % 2 === 0 ? 1 : 0)) as Step;
    return { hue, step, side, depth, root: parent.root, room: room(hue, used) };
  });
  const empty = places.filter((place) => family.every((one) => gap(place.hue, one.hue) >= width / 2 - 1e-9));
  const free = empty.length ? empty : places;
  const clear = free.filter((place) => place.room >= CLEAR);
  const choices = clear.length ? clear : free;
  const unlike = choices.filter((place) => !others.some((one) => one.step === place.step && gap(one.hue, place.hue) < SAME));
  const candidates = unlike.length ? unlike : choices;
  return clear.length ? candidates[0] : candidates.reduce((best, place) => place.room > best.room ? place : best);
}

export function assignColours({ starts, shown }: ColourHistory): Map<string, Colour> {
  const places: Place[] = [];
  const allRoom = HUES.map(() => 360);
  for (const start of starts) {
    const inUse = start.inUse.map((index) => places[index]);
    const parent = start.parent === undefined ? undefined : places[start.parent];
    const place: Place = parent
      ? start.copy ? parent : forkPlace(parent, places, inUse)
      : { hue: places.length ? newHue(inUse.map((one) => one.hue), allRoom) : FIRST_HUE, step: 0, root: places.length, side: 1, depth: 0 };
    places.push(place);
    for (const hue of HUES) allRoom[hue] = Math.min(allRoom[hue], gap(hue, place.hue));
  }
  return new Map(shown.map(([id, index]) => {
    const { hue, step, root } = places[index];
    return [id, { hue, step, root }];
  }));
}

const THEMES = {
  light: { lightness: [0.52, 0.44], chroma: 0.15 },
  dark: { lightness: [0.72, 0.80], chroma: 0.12 },
};

function linearRgb(lightness: number, chroma: number, hue: number): number[] {
  const angle = hue * Math.PI / 180;
  const a = chroma * Math.cos(angle);
  const b = chroma * Math.sin(angle);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
}

export function paint(theme: keyof typeof THEMES, hue: number, step: Step): string {
  const { lightness, chroma } = THEMES[theme];
  const l = lightness[step];
  const fits = (c: number) => linearRgb(l, c, hue).every((channel) => channel >= -1e-4 && channel <= 1 + 1e-4);
  let high = chroma;
  let low = 0;
  if (fits(high)) low = high;
  else {
    for (let i = 0; i < 30; i += 1) {
      const middle = (low + high) / 2;
      if (fits(middle)) low = middle;
      else high = middle;
    }
  }
  const encode = (channel: number) => {
    const c = Math.min(1, Math.max(0, channel));
    return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)).toString(16).padStart(2, "0");
  };
  return "#" + linearRgb(l, low, hue).map(encode).join("");
}
