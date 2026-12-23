// The additional session runs the same chat in a same-origin frame. The main page owns navigation and
// snapshot refreshes. Each chat owns its viewport, terminal and turn stream.
import type { Piece, Project, Snapshot } from "../../core/src/model.ts";
import type { Spec } from "./drag.ts";
import type { Held, Span } from "./state.ts";
import type { AllUntaken } from "./untaken.ts";

export type ChatTab = "talk" | "terminal" | "context";
export type ComparisonTarget = { id: string; tab?: ChatTab; item?: string; span?: Span; atTop?: boolean };
export type ComparisonViewState = { id: string; tab: ChatTab; scrollTop: number; atBottom: boolean; attached: string[] };
export type SharedBasket = { get(): Held[]; set(pieces: Held[]): void; keep(): void };

export interface ComparisonCarry {
  to(x: number, y: number): void;
  drop(x: number, y: number): void;
  cancel(): void;
}

export interface ComparisonPane {
  update(snapshot: Snapshot, projects: Project[], theme: "light" | "dark"): void;
  show(target: ComparisonTarget): void;
  clear(forgetViews?: boolean): void;
  attach(pieces: Spec[]): void;
  focus(): void;
  toggleTerminal(): void;
  hasTerminal(id: string): boolean;
  disposeTerminal(id: string): void;
  view(): ComparisonViewState | undefined;
  basketChanged(): void;
  /** The chat is folded out of sight: what was being spoken into its box is listened to no longer. */
  hush(): void;
}

export interface ComparisonLink {
  basket: SharedBasket;
  drafts: Map<string, string>;
  untaken: AllUntaken;
  otherSession(): string | null;
  focus(): void;
  minimize(): void;
  close(): void;
  open(target: ComparisonTarget): void;
  openElsewhere(project: string, target: ComparisonTarget): void;
  openNew(): void;
  addProject(project: string): Promise<boolean>;
  refresh(): Promise<void>;
  hover(id: string | null): void;
  turnOn(ids: string[]): void;
  carry(pieces: Spec[]): ComparisonCarry;
  dock(slot: number): void;
  nextWaiting(): void;
  trace(piece: Piece, text: string): void;
}

export const COMPARISON_QUERY = "session-pane";
export type ComparisonWindow = Window & {
  connectContextFlowPane?: (frame: Window, pane: ComparisonPane) => ComparisonLink | undefined;
};

/** Use the physical key on macOS, where Option with a number can produce a symbol. */
export function dockSlot(event: KeyboardEvent): number | undefined {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return undefined;
  const match = /^Digit([1-6])$/.exec(event.code)?.[1] ?? (/^[1-6]$/.test(event.key) ? event.key : undefined);
  return match ? Number(match) - 1 : undefined;
}
