// Frames round sessions given the same request, never enclosing a session that did not get it.
// Nothing of the page in here, so that it can be tried without one (map.test.ts).
import { GX, GY, H, W, type Frame, type Spot } from "./place.ts";

export interface SameBox extends Frame {
  /** Member session ids inside this box. */
  ids: string[];
}

function boxOf(ids: string[], spots: Map<string, Spot>, pad: number): Frame {
  const corners = ids.map((id) => spots.get(id)!);
  const x = Math.min(...corners.map((spot) => spot.x)) - pad;
  const y = Math.min(...corners.map((spot) => spot.y)) - pad;
  return {
    x,
    y,
    w: Math.max(...corners.map((spot) => spot.x)) + W + pad - x,
    h: Math.max(...corners.map((spot) => spot.y)) + H + pad - y,
  };
}

function overlaps(frame: Frame, spot: Spot): boolean {
  return frame.x < spot.x + W && frame.x + frame.w > spot.x && frame.y < spot.y + H && frame.y + frame.h > spot.y;
}

function clean(frame: Frame, others: Spot[]): boolean {
  return !others.some((spot) => overlaps(frame, spot));
}

function edgeGap(a: Frame, b: Frame): { dx: number; dy: number } {
  const dx = Math.max(0, b.x - (a.x + a.w), a.x - (b.x + b.w));
  const dy = Math.max(0, b.y - (a.y + a.h), a.y - (b.y + b.h));
  return { dx, dy };
}

/** Frame the member tiles that stand on the map without enclosing any non-member tile.
 *  When one box around all of them encloses no other tile, that single box is returned as before.
 *  Otherwise neighbouring members whose merged box stays clear of non-members are grouped together. */
export function sameBoxes(memberIds: string[], spots: Map<string, Spot>, pad: number): SameBox[] {
  const present = memberIds.filter((id) => spots.has(id));
  if (!present.length) return [];
  const memberSet = new Set(present);
  const others = [...spots.entries()].filter(([id]) => !memberSet.has(id)).map(([, spot]) => spot);
  const whole = boxOf(present, spots, pad);
  if (present.length === 1 || clean(whole, others)) return [{ ids: present, ...whole }];

  const groups: SameBox[] = present.map((id) => ({ ids: [id], ...boxOf([id], spots, pad) }));
  const maxX = GX + pad * 2;
  const maxY = GY + pad * 2;
  for (;;) {
    let best: { i: number; j: number; dist: number; merged: Frame } | null = null;
    for (let i = 0; i < groups.length; i += 1) {
      for (let j = i + 1; j < groups.length; j += 1) {
        const { dx, dy } = edgeGap(groups[i], groups[j]);
        if (dx > maxX || dy > maxY) continue;
        const merged = boxOf([...groups[i].ids, ...groups[j].ids], spots, pad);
        if (!clean(merged, others)) continue;
        const dist = dx + dy;
        if (!best || dist < best.dist) best = { i, j, dist, merged };
      }
    }
    if (!best) break;
    groups[best.i] = { ids: [...groups[best.i].ids, ...groups[best.j].ids], ...best.merged };
    groups.splice(best.j, 1);
  }
  return groups.sort((a, b) => a.y - b.y || a.x - b.x);
}
