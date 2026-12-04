import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Link } from "../../core/src/model.ts";
import { paint } from "../../core/src/session-colours.ts";
import { receivedBands } from "../src/received.ts";
import type { Flow } from "../src/state.ts";

test("received pieces are grouped by sender in arrival order, keeping recorded and inferred lengths", () => {
  const link = (kind: Link["kind"], at: number): Link => ({
    kind, id: kind + at, grade: kind === "paste" ? "paste" : "recorded",
    from: { sessionId: "child", at: 0 }, to: { sessionId: "to", at },
  });
  const flow = (from: string, links: Link[]): Flow => ({ from, to: "to", links, waiting: [], at: links[0].to.at });
  const bands = receivedBands([
    flow("first", [link("transfer", 9), link("paste", 1), link("transfer", 7)]),
    flow("later", [link("transfer", 6), link("fork", 0)]),
    flow("paste", [link("paste", 5)]),
    flow("fork-only", [link("fork", 0)]),
  ]).get("to");
  assert.deepEqual(bands, [
    { from: "first", at: 1, recorded: 2, inferred: 1 },
    { from: "paste", at: 5, recorded: 0, inferred: 1 },
    { from: "later", at: 6, recorded: 1, inferred: 0 },
  ]);
});

const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
const mix = (a: number[], b: number[], part: number) => a.map((c, i) => c * part + b[i] * (1 - part));
const light = (rgb: number[]) => rgb.reduce((sum, s, i) => sum + (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: number[], b: number[]) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);

for (const theme of ["light", "dark"] as const) {
  test(theme + " session paint meets text and mark contrast in every hue and step", () => {
    const rule = css.split(theme === "dark" ? ':root[data-theme="dark"] {' : ":root {")[1].split("}")[0];
    const read = (key: string): number[] => {
      const value = rule.match(new RegExp("--" + key + ": (#[0-9a-fA-F]{6}|var\\(--[a-z-]+\\))"))?.[1];
      assert.ok(value, key);
      return value.startsWith("#") ? channels(value) : read(value.slice(6, -1));
    };
    const board = read("board");
    const surface = read("surface");
    const onFill = read("on-session");
    for (let hue = 0; hue < 360; hue += 1) for (const step of [0, 1] as const) {
      const c = channels(paint(theme, hue, step));
      const waiting = mix(c, surface, 0.07);
      const tests: [string, number[], number[], number][] = [
        ["filled title, status, picker, joined turn count", onFill, c, 4.5],
        ["running request and change counts", mix(onFill, c, 0.92), c, 4.5],
        ["running branch count and picker hover", onFill, mix(onFill, c, 0.07), 4.5],
        ["waiting status and waiting turn number", c, waiting, 4.5],
        ["idle turn number and live chat status", c, surface, 4.5],
        ["map line and arrow", c, board, 3],
        ["stripe outline and fill", c, surface, 3],
        ["list mark", c, read("press"), 3],
        ["list check and running turn dot", onFill, c, 3],
        ["timeline work bar", mix(c, surface, 0.8), surface, 3],
      ];
      for (const [label, a, b, need] of tests) assert.ok(contrast(a, b) >= need, label + " at hue " + hue + ", step " + step);
    }
  });
}
