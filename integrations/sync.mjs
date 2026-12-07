// Copies the files the Orca and the Herdr plugin share (shared/) into each plugin's own folder, so that each folder
// is a plugin by itself and can be moved to a repository of its own. Run it after changing a file in shared/:
//   node integrations/sync.mjs
// npm test fails while a copy differs from its source (integrations/test/integrations.test.ts).
import { copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
/** Each shared file, and where each plugin keeps its copy. */
export const COPIES = {
  "bizrouter.mjs": ["orca/worker/bizrouter.mjs", "herdr/lib/bizrouter.mjs"],
  "context-flow.mjs": ["orca/worker/context-flow.mjs", "herdr/lib/context-flow.mjs"],
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, places] of Object.entries(COPIES)) for (const place of places) copyFileSync(join(here, "shared", name), join(here, place));
  console.log("copied: " + Object.values(COPIES).flat().join(", "));
}
