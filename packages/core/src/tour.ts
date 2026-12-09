// The first-run tour: a made-up project walked through step by step in the screen itself, before (or instead of) the
// person's own records. Its records, and stand-ins for the clients that answer as the tour has it, are made by
// demo/tour.ts in a process of its own: which records the tool reads is said by the environment, and a process has one.
// The browser that started the tour carries a cookie; while it does, everything its screens ask is handed to that
// process, but for what is asked of the tour itself (/api/tour...). The person's own records are neither read nor
// written for it.
//   <CONTEXT_FLOW_HOME>/tour.json   that the tour was walked through or skipped: until then the screen offers it first
//   <CONTEXT_FLOW_HOME>/tour/       the tour's records, made anew each time it starts
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request as ask, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { HOME } from "./home.ts";

const home = () => process.env.CONTEXT_FLOW_HOME ?? join(HOME, ".context-flow");
/** A tour nobody has looked at for this long is ended: its process stops, and the screen is on the person's records again. */
const IDLE = 30 * 60_000;
/** How long the tour's process may take to make its records and listen. */
const STARTING = 60_000;

export type TourEnd = "done" | "skipped";
/** How far each of the tour's three screens has got: the Claude-like one, the ChatGPT-like one, and this tool's. */
export interface TourProgress { claude: number; chatgpt: number; map: number }

/** Whether the tour was walked through or skipped, or null when neither yet. */
export function tourSeen(): TourEnd | null {
  try {
    const kept = JSON.parse(readFileSync(join(home(), "tour.json"), "utf8"));
    return kept?.seen === "done" || kept?.seen === "skipped" ? kept.seen : null;
  } catch {
    return null; // never ended
  }
}

export function markTour(how: TourEnd, at = Date.now()): void {
  mkdirSync(home(), { recursive: true });
  writeFileSync(join(home(), "tour.json"), JSON.stringify({ seen: how, at }));
}

export interface Tour {
  /** Whether this request is from a screen on the tour: "stale" when it carries the cookie of a tour that is over. */
  carries(request: IncomingMessage): boolean | "stale";
  /** Hands a request to the tour's process and its answer back, with the address the process listens on. */
  forward(request: IncomingMessage, response: ServerResponse): void;
  /** What the screen is told of the tour: whether it was seen, and, to a screen on it, how far it got and its story. */
  state(request: IncomingMessage): { offered: true; seen: TourEnd | null; on: boolean; progress?: TourProgress; story?: unknown };
  /** Makes the records anew and starts the tour's process (ending one there was). Returns the cookie to set. */
  start(): Promise<string>;
  /** Ends the tour the request's screen is on, if it is on one. Returns the cookie that takes it off. */
  end(request: IncomingMessage): string;
  /** How far a screen of the tour has got, kept while the tour lasts so that a page opened again goes on from there. */
  reach(request: IncomingMessage, app: unknown, value: unknown): TourProgress | null;
  stop(): void;
}

/** script: demo/tour.ts of the code this server runs. webDir: the screen, which the tour's process serves too.
 *  port: the port this server took; the cookie is named after it, as the browser keeps one cookie for every port. */
export function makeTour(script: string, webDir: string, port: () => number): Tour {
  let child: ChildProcess | null = null;
  let token = "";
  let listening = 0;
  let used = 0;
  let starting: Promise<string> | null = null;
  let progress: TourProgress = { claude: 0, chatgpt: 0, map: 0 };
  const records = () => join(home(), "tour");
  const name = () => "cf-tour-" + port();
  /** The cookie that puts a screen on the tour (kept until the browser is closed), or takes it off. */
  const cookie = (value: string, kept: boolean) => name() + "=" + value + "; Path=/; SameSite=Strict" + (kept ? "" : "; Max-Age=0");
  const carried = (request: IncomingMessage) => {
    const found = new RegExp("(?:^|;\\s*)" + name() + "=([^;]+)").exec(request.headers.cookie ?? "");
    return found ? found[1] : null;
  };
  const on = (request: IncomingMessage) => Boolean(token) && listening > 0 && carried(request) === token;

  function stop() {
    child?.kill();
    child = null;
    token = "";
    listening = 0;
  }
  process.on("exit", stop);
  const idle = setInterval(() => { if (child && Date.now() - used > IDLE) stop(); }, 60_000);
  idle.unref();

  async function begin(): Promise<string> {
    stop();
    const made = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", script, webDir], {
      env: { ...process.env, CONTEXT_FLOW_DEMO_HOME: records() },
      stdio: ["ignore", "pipe", "inherit"],
    });
    child = made;
    const port = await new Promise<number>((resolve, reject) => {
      const late = setTimeout(() => reject(new Error("둘러보기를 준비하지 못했습니다 (" + STARTING / 1000 + "초 안에 뜨지 않음)")), STARTING);
      made.stdout!.on("data", (chunk) => {
        const ready = /\{"ready":(\d+)\}/.exec(String(chunk));
        if (!ready) return;
        clearTimeout(late);
        resolve(Number(ready[1]));
      });
      made.on("exit", (code) => {
        clearTimeout(late);
        reject(new Error("둘러보기를 준비하지 못했습니다 (끝난 코드 " + code + "). 서버의 기록을 봐 주세요"));
      });
    }).catch((error) => {
      if (child === made) stop();
      throw error;
    });
    made.on("exit", () => { if (child === made) stop(); });
    token = randomUUID();
    listening = port;
    used = Date.now();
    progress = { claude: 0, chatgpt: 0, map: 0 };
    return cookie(token, true);
  }

  return {
    carries(request) {
      if (on(request)) return true;
      return carried(request) ? "stale" : false;
    },
    forward(request, response) {
      used = Date.now();
      const host = "127.0.0.1:" + listening;
      const headers = { ...request.headers, host, ...(request.headers.origin ? { origin: "http://" + host } : {}) };
      const passed = ask({ host: "127.0.0.1", port: listening, method: request.method, path: request.url, headers }, (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      });
      passed.on("error", () => {
        if (response.headersSent) return response.end();
        response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ error: "둘러보기의 서버에 닿지 않습니다" }));
      });
      response.on("close", () => passed.destroy()); // a screen that went away (a stream of events) is not listened for any longer
      request.pipe(passed);
    },
    state(request) {
      const seen = tourSeen();
      if (!on(request)) return { offered: true, seen, on: false };
      let story: unknown = null;
      const path = join(records(), "story.json");
      if (existsSync(path)) story = JSON.parse(readFileSync(path, "utf8"));
      return { offered: true, seen, on: true, progress, story };
    },
    start() {
      starting ??= begin().finally(() => { starting = null; });
      return starting;
    },
    end(request) {
      if (on(request)) stop();
      return cookie("", false);
    },
    reach(request, app, value) {
      if (!on(request) || (app !== "claude" && app !== "chatgpt" && app !== "map") || !Number.isInteger(value) || (value as number) < 0) return null;
      progress[app] = value as number;
      return progress;
    },
    stop,
  };
}
