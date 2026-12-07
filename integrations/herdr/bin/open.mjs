// Opens one of this plugin's panes from an action, since a key can be bound to an action and not to a pane: the map,
// split beside the focused pane, or the popup that asks for BizRouter's key.
import { focusedPane, herdr } from "../lib/herdr.mjs";

const entry = process.argv[2];
const args = ["plugin", "pane", "open", "--plugin", process.env.HERDR_PLUGIN_ID || "context-flow", "--entrypoint", entry];
const pane = focusedPane();
if (entry === "map" && pane) args.push("--target-pane", pane, "--direction", "right", "--focus");
herdr(args);
