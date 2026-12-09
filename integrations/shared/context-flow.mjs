// The Context Flow server as a plugin reaches it. This file is the one the Orca and the Herdr plugin both use:
// integrations/sync.mjs copies it into each plugin, so that each plugin's folder stands alone.
// The server listens on 127.0.0.1 only. A plugin reads with plain GETs, and writes with the key only this user can
// read (<home>/api-token, which the server makes), shown in X-Context-Flow-Token in place of the screen's origin.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Where Context Flow keeps what it writes itself. */
export const flowHome = () => process.env.CONTEXT_FLOW_HOME ?? join(homedir(), ".context-flow");
/** The server's address: the one given, CONTEXT_FLOW_URL, or the one "npm run serve" and the service use. */
export const flowUrl = (url = process.env.CONTEXT_FLOW_URL) => (url || "http://127.0.0.1:8801").replace(/\/+$/, "");
/** How long a request waits for the server's answer. The server makes the map (for pieces set to wait and pieces sent
 *  too) from every record of the project: the first one after it starts takes a few seconds in a big project, and up to
 *  twice that while the screens of the project ask for it together. The Orca panel waits for its worker 20 seconds. */
const WAIT = 15_000;

/** GET a path of the API and its answer. Throws with the server's own reason when it says no. */
export async function ask(path, { base = flowUrl(), timeoutMs = WAIT } = {}) {
  return answerOf(await reach(() => fetch(base + path, { signal: AbortSignal.timeout(timeoutMs) }), base));
}

/** POST to a path of the API, with the key, and its answer. */
export async function tell(path, payload, { base = flowUrl(), timeoutMs = WAIT } = {}) {
  let key;
  try {
    key = readFileSync(join(flowHome(), "api-token"), "utf8").trim();
  } catch {
    throw new Error("Context Flow 서버의 키(" + join(flowHome(), "api-token") + ")가 없습니다. 서버를 한 번 띄워 주세요");
  }
  const headers = { "content-type": "application/json", "x-context-flow-token": key };
  return answerOf(await reach(() => fetch(base + path, { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs) }), base));
}

async function reach(go, base) {
  try {
    return await go();
  } catch (error) {
    throw new Unanswered(error?.name === "TimeoutError" ? "Context Flow 서버가 답하지 않습니다" : "Context Flow 서버(" + base + ")에 닿지 못했습니다. 서버가 떠 있는지 봐 주세요");
  }
}

/** What is thrown when the server did not answer: it is away, did not answer in time, or went away as it answered.
 *  One that answered with a reason of its own throws a plain Error. */
export class Unanswered extends Error {}

async function answerOf(response) {
  let body = {};
  try {
    body = await response.json();
  } catch {
    // Every answer of the API is JSON. One that does not read whole was cut off: the server went away as it answered.
    if (response.ok) throw new Unanswered("Context Flow 서버의 답이 중간에 끊겼습니다");
  }
  if (!response.ok) throw new Error(body?.error ?? "Context Flow 서버가 " + response.status + "로 답했습니다");
  return body;
}

/** The Context Flow project a folder is in, as its sessions are put on the map: { id, name }, or null when no
 *  project holds the folder. */
export async function projectOf(folder, options) {
  const found = await ask("/api/folders?path=" + encodeURIComponent(folder), options);
  return found.of ?? null;
}

/** The full map of a project in a browser. */
export const mapUrl = (project, base = flowUrl()) => base + "/?project=" + encodeURIComponent(project);
