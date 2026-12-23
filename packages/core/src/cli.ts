#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// node packages/core/src/cli.ts scan [project]     what the records hold for one project, in numbers
// node packages/core/src/cli.ts serve [--port N]    the local API and the screen
// node packages/core/src/cli.ts export <project> --out FILE [--sessions ID,ID,…] [--mask] [--mask-words WORD,WORD,…]
//                                                   some sessions of a project in one file, for an experiment: a
//                                                   bundle (FILE.json), or the screen with the bundle in it (FILE.html).
//                                                   <project> may be several, with commas between: one map of them all.
//                                                   --mask covers the name of this machine's user wherever it stands
//                                                   (and the words given besides) with as many marks as it has letters
// node packages/core/src/cli.ts service install|uninstall|restart|status [--port N]
//                                                   keep the server up by itself (macOS, launchd): it then outlives
//                                                   the app or the terminal it was started from, and a login
// node packages/core/src/cli.ts context <session> [--port N]
//                                                   one session's context, as JSON, for another program: what came into
//                                                   it and went out of it, the pieces set to wait, the sessions that
//                                                   changed the same files. <session>: its id, its record's path, or the
//                                                   folder it worked in. --port: of the server the address to open it is of
import { spawn, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeBundle, maskBundle } from "./bundle.ts";
import { contextOf, findSession } from "./context.ts";
import { HOME } from "./home.ts";
import { calledMap } from "./marks.ts";
import { askOrca } from "./orca.ts";
import { serve } from "./server.ts";
import { installService, plistPath, restartService, serviceStatus, uninstallService } from "./service.ts";
import { standalonePage } from "./standalone.ts";
import { foldersNote, readProjects } from "./projects.ts";
import { buildSnapshot, findProject, findProjects } from "./snapshot.ts";

process.removeAllListeners("warning"); // node:sqlite still announces itself as experimental on every start

const rawArgs = process.argv.slice(2);
if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
  console.log([
    "맥락 흐름 (context-flow) — 멀티 프로젝트 에이전트 세션 2D 지도·플로팅 채팅·터미널 허브",
    "",
    "사용법:",
    "  context-flow [--port 8801] [--open]     로컬 허브 서버 띄우기 (--open: 브라우저 바로 열기)",
    "  context-flow serve [--port 8801] [--open]",
    "  context-flow service install|uninstall|restart|status [--port N]",
    "  context-flow scan [project]",
    "  context-flow context <session id | record path | folder> [--port N]",
    "  context-flow export <project[,project]> --out FILE.html|FILE.json [--sessions ID,ID] [--mask]",
  ].join("\n"));
  process.exit(0);
}
const command = rawArgs[0] && !rawArgs[0].startsWith("-") ? rawArgs[0] : "serve";
const rest = rawArgs[0] === command ? rawArgs.slice(1) : rawArgs;
const flag = (name: string) => {
  const at = rest.indexOf(name);
  return at >= 0 && at + 1 < rest.length ? rest[at + 1] : undefined;
};

if (command === "scan") {
  const { projects, assigned, from } = readProjects();
  const wanted = rest.find((value) => !value.startsWith("--")) ?? process.cwd();
  const project = findProject(wanted, projects);
  if (!project) {
    console.error("프로젝트를 찾지 못했습니다: " + wanted + "\n있는 것" + (from === "folders" ? " (세션이 일한 폴더에서 찾음)" : "") + ": " + (projects.map((item) => item.name).join(", ") || "없음. Codex나 Claude Code로 세션을 한 번 돌린 뒤 다시 해 주세요"));
    process.exit(1);
  }
  const began = Date.now();
  const { snapshot } = await buildSnapshot(project, assigned);
  const note = foldersNote(from, [project]);
  if (note) snapshot.notes.push(note);
  const count = <T>(list: T[], key: (item: T) => string) => Object.fromEntries([...Map.groupBy(list, key)].map(([name, group]) => [name, group.length]));
  console.log(JSON.stringify({
    project: project.name,
    roots: project.roots,
    sessions: snapshot.sessions.length,
    byClient: count(snapshot.sessions, (session) => session.client),
    byOrigin: count(snapshot.sessions, (session) => session.origin),
    byActivity: count(snapshot.sessions, (session) => session.activity),
    items: count(snapshot.items, (item) => item.kind),
    links: count(snapshot.links, (link) => link.kind),
    overlaps: snapshot.overlaps.length,
    topOverlaps: snapshot.overlaps.slice(0, 5).map((overlap) => overlap.path + " (" + new Set(overlap.touches.map((touch) => touch.sessionId)).size + ")"),
    sameRequests: (snapshot.sameRequests ?? []).map((same) => same.members.length),
    notes: snapshot.notes,
    ms: Date.now() - began,
  }, null, 1));
} else if (command === "export") {
  const { projects, assigned } = readProjects();
  const taken = new Set(["--out", "--sessions", "--mask-words"].map((name) => flag(name)));
  const wanted = rest.find((value) => !value.startsWith("--") && !taken.has(value)) ?? process.cwd();
  const chosen = findProjects(wanted, projects);
  const out = flag("--out");
  if (!chosen.length || !out) {
    console.error(chosen.length ? "어디에 쓸지 --out FILE.html 또는 FILE.json 으로 알려 주세요" : "프로젝트를 찾지 못했습니다: " + wanted);
    process.exit(1);
  }
  const { snapshot, bodies } = await buildSnapshot(chosen.length === 1 ? chosen[0] : chosen, assigned);
  // a session can be named by the beginning of its id
  const named = (flag("--sessions") ?? "").split(",").filter(Boolean);
  const ids = named.map((name) => snapshot.sessions.filter((session) => session.id.startsWith(name)));
  const unclear = named.filter((_, at) => ids[at].length !== 1);
  if (unclear.length) {
    console.error("세션을 하나로 정하지 못했습니다: " + unclear.join(", "));
    process.exit(1);
  }
  const whole = makeBundle(calledMap(snapshot), bodies, { sessions: named.length ? ids.map((found) => found[0].id) : undefined });
  const masked = rest.includes("--mask") || flag("--mask-words") ? maskBundle(whole, [...(rest.includes("--mask") ? [basename(HOME), userInfo().username] : []), ...(flag("--mask-words") ?? "").split(",")]) : null;
  const bundle = masked?.bundle ?? whole;
  const here = dirname(fileURLToPath(import.meta.url));
  const text = out.endsWith(".html") ? standalonePage(join(here, "..", "..", "web", "dist"), bundle) : JSON.stringify(bundle);
  writeFileSync(out, text);
  const kinds = Object.fromEntries([...Map.groupBy(bundle.snapshot.links, (link) => link.kind)].map(([kind, group]) => [kind, group.length]));
  console.log(JSON.stringify({ out, bytes: Buffer.byteLength(text), ...(masked ? { covered: masked.covered } : {}), sessions: bundle.snapshot.sessions.length, items: bundle.items.length, chars: bundle.items.reduce((sum, item) => sum + item.text.length, 0), links: kinds, titles: bundle.snapshot.sessions.filter((session) => session.origin !== "subagent" && session.origin !== "side").map((session) => session.title) }, null, 1));
} else if (command === "serve") {
  const here = dirname(fileURLToPath(import.meta.url));
  const webDist = join(here, "..", "..", "web", "dist");
  const root = join(here, "..", "..", "..");
  if (!existsSync(join(webDist, "index.html")) && existsSync(join(root, "packages", "web", "src"))) {
    console.log("맥락 흐름 화면을 빌드하는 중입니다…");
    spawnSync("npm", ["run", "build"], { cwd: root, stdio: "inherit" });
  }
  const checkout = existsSync(join(root, ".git")) ? root : undefined;
  const served = serve(Number(flag("--port") ?? 8801), webDist, checkout);
  const bound = await served.ready;
  const hubUrl = "http://127.0.0.1:" + bound + "/?projects=active";
  console.log("맥락 흐름: http://127.0.0.1:" + bound + " (멀티 프로젝트 허브: " + hubUrl + ")");
  if (rest.includes("--open")) {
    const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
    const openArgs = process.platform === "win32" ? ["/c", "start", "", hubUrl] : [hubUrl];
    spawn(opener, openArgs, { detached: true, stdio: "ignore" }).unref();
  }
} else if (command === "service") {
  const port = Number(flag("--port") ?? 8801);
  const up = async () => {
    // the server answers once it has read what it needs: give it a few seconds
    for (let tries = 0; tries < 24; tries += 1) {
      try {
        if ((await fetch("http://127.0.0.1:" + port + "/api/projects")).ok) return true;
      } catch { /* not listening yet */ }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return false;
  };
  const what = rest[0];
  if (what === "install" || what === "restart") {
    const done = what === "install" ? installService(fileURLToPath(import.meta.url), port) : restartService();
    if (!done.ok) {
      console.error(done.message);
      process.exit(1);
    }
    const answers = await up();
    console.log(JSON.stringify({ ...serviceStatus(), plist: plistPath(), url: "http://127.0.0.1:" + port, answers, log: "~/.context-flow/server.log" }, null, 1));
    if (!answers) process.exit(1);
  } else if (what === "uninstall") {
    console.log(uninstallService().message);
  } else if (what === "status") {
    let answers = false;
    try {
      answers = (await fetch("http://127.0.0.1:" + port + "/api/projects")).ok;
    } catch { /* nothing listens there */ }
    console.log(JSON.stringify({ ...serviceStatus(), plist: plistPath(), url: "http://127.0.0.1:" + port, answers }, null, 1));
  } else {
    console.error("usage: context-flow service install|uninstall|restart|status [--port N]");
    process.exit(1);
  }
} else if (command === "context") {
  const wanted = rest.find((value) => !value.startsWith("--") && value !== flag("--port")) ?? "";
  await askOrca(); // what Orca knows of the worktree it worked in, if Orca is there to say
  const read = async (project: string) => {
    const { projects, assigned } = readProjects();
    const chosen = findProjects(project, projects);
    return chosen.length ? buildSnapshot(chosen.length === 1 ? chosen[0] : chosen, assigned) : null;
  };
  const found = await findSession(wanted, read);
  if (!found) {
    console.error(JSON.stringify({ error: wanted ? "그런 세션을 찾지 못했습니다: " + wanted : "usage: context-flow context <session id | record path | folder> [--port N]" }));
    process.exit(1);
  }
  console.log(JSON.stringify(contextOf(found.made, found.session, "http://127.0.0.1:" + (flag("--port") ?? 8801)), null, 1));
} else {
  console.error("usage: context-flow scan [project] | serve [--port N] [--open] | export <project[,project]> --out FILE.html|FILE.json [--sessions ID,ID] [--mask] [--mask-words W,W] | service install|uninstall|restart|status | context <session> [--port N]");
  process.exit(1);
}
