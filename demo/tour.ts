// The first-run tour's own server. packages/core/src/tour.ts starts it each time the tour is started, with
// CONTEXT_FLOW_DEMO_HOME naming the folder for the tour's records:
//   node demo/tour.ts <web dir>
// It makes the records anew (tour-story.ts), points itself and the clients it starts at them, stands in for the
// clients with demo/agent.ts giving the answers the tour sets, and serves the screen on a port of its own. Once it
// listens it says {"ready": port} on a line. What the tour's screens are told of the records is in story.json beside them.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { serve } from "../packages/core/src/server.ts";
import { ANSWERS, makeTourRecords } from "./tour-story.ts";
import { HOME, useStandIns } from "./world.ts";

process.removeAllListeners("warning"); // node:sqlite still announces itself as experimental
const web = process.argv[2];
if (!web || !process.env.CONTEXT_FLOW_DEMO_HOME) {
  console.error("usage: CONTEXT_FLOW_DEMO_HOME=<folder for the tour's records> node demo/tour.ts <web dir>");
  process.exit(1);
}
const story = await makeTourRecords();
writeFileSync(join(HOME, "story.json"), JSON.stringify(story));
const answers = join(HOME, "answers.json");
writeFileSync(answers, JSON.stringify(ANSWERS));
process.env.CONTEXT_FLOW_DEMO_ANSWERS = answers;
useStandIns();
const served = serve(0, web);
console.log(JSON.stringify({ ready: await served.ready }));
