// Says on each agent's row of the sidebar ($cf) how many pieces wait for its session. Run when Herdr starts, when it
// finds an agent or one changes state (a prompt typed there takes what waited), and after this plugin sets or sends
// pieces.
import { agents, reportWaiting } from "../lib/herdr.mjs";

for (const agent of agents()) {
  try {
    reportWaiting(agent);
  } catch (error) {
    console.error(agent.pane_id + ": " + error.message);
  }
}
