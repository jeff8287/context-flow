// Gives the Orca and the Herdr plugin and the VS Code / Cursor extension, each in its own folder, the code they share,
// so that each folder is a plugin by itself and can be moved to a repository of its own. Run it after changing a file
// it copies:
//   node integrations/sync.mjs
// npm test fails while a copy differs from what this script makes of its source (integrations/test/integrations.test.mjs).
// Two kinds of file are copied. The files in shared/ are plain JavaScript, copied as they are. The screen's modules
// that work out the time drawer and the way of a piece without a page are TypeScript, written with nothing but types
// over JavaScript (erasableSyntaxOnly): each plugin gets them with the types taken out (node's stripTypeScriptTypes,
// no build tool), their imports pointing at the copies beside them, so that a panel or a pane draws from the very
// code the screen draws from.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
/** Each shared file, and where each plugin keeps its copy. */
export const COPIES = {
  "bizrouter.mjs": ["orca/worker/bizrouter.mjs", "herdr/lib/bizrouter.mjs", "vscode/lib/bizrouter.mjs"],
  "context-flow.mjs": ["orca/worker/context-flow.mjs", "herdr/lib/context-flow.mjs", "vscode/lib/context-flow.mjs"],
  // the 2D graph and the time flow of the Orca panel, drawn by the VS Code / Cursor graph tab as well
  "graph.js": ["orca/panel/graph.js", "vscode/panel/graph.js"],
  "time.js": ["orca/panel/time.js", "vscode/panel/time.js"],
};
/** The screen's modules the plugins draw with, from the repository's root. */
export const SCREEN = [
  "packages/web/src/axis.ts",
  "packages/web/src/digest.ts",
  "packages/web/src/turns.ts",
  "packages/web/src/playhead.ts",
  "packages/web/src/words.ts",
  "packages/web/src/way.ts",
  "packages/web/src/lanework.ts",
  "packages/core/src/session-colours.ts",
];
/** Where each plugin keeps them, and the ending its loader wants: the Orca panel's frame loads .js, Herdr's node .mjs. */
export const SCREEN_PLACES = { "orca/panel/web": ".js", "herdr/lib/web": ".mjs", "vscode/panel/web": ".js" };

/** A module of the screen as a plugin keeps it: its types taken out, and its imports pointing at the copies beside it.
 *  Only imports of types reach outside these modules, and they go with the types. */
export function asScript(source, ending) {
  const script = stripTypeScriptTypes(readFileSync(join(root, source), "utf8"), { mode: "strip" });
  const pointed = script.replace(/(from\s+["'])\.{1,2}\/(?:[^"']*\/)?([\w-]+)\.ts(["'])/g, "$1./$2" + ending + "$3");
  return "// Made from " + source + " by integrations/sync.mjs, with its types taken out. Change that file and run the script, not this copy.\n" + pointed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, places] of Object.entries(COPIES)) {
    for (const place of places) {
      mkdirSync(dirname(join(here, place)), { recursive: true });
      copyFileSync(join(here, "shared", name), join(here, place));
    }
  }
  for (const [place, ending] of Object.entries(SCREEN_PLACES)) {
    mkdirSync(join(here, place), { recursive: true });
    for (const source of SCREEN) writeFileSync(join(here, place, basename(source, ".ts") + ending), asScript(source, ending));
  }
  console.log("copied: " + Object.values(COPIES).flat().join(", ") + "; " + Object.keys(SCREEN_PLACES).map((place) => place + "/ (" + SCREEN.length + ")").join(", "));
}
