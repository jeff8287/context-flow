// Incoming pieces are shown on the tile even when their line is hidden with its sender.
import type { Flow } from "./state.ts";

export interface ReceivedBand {
  from: string;
  at: number;
  recorded: number;
  inferred: number;
}

export function receivedBands(flows: Flow[]): Map<string, ReceivedBand[]> {
  const received = new Map<string, ReceivedBand[]>();
  for (const flow of flows) {
    const band = { from: flow.from, at: Infinity, recorded: 0, inferred: 0 };
    for (const link of flow.links) {
      if (link.kind !== "transfer" && link.kind !== "paste") continue;
      band.at = Math.min(band.at, link.to.at);
      if (link.kind === "transfer") band.recorded += 1;
      else band.inferred += 1;
    }
    if (band.recorded || band.inferred) {
      const there = received.get(flow.to);
      if (there) there.push(band);
      else received.set(flow.to, [band]);
    }
  }
  for (const bands of received.values()) bands.sort((a, b) => a.at - b.at || (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  return received;
}
