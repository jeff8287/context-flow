import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { searchSessionFiles } from "../src/file-search.ts";
import { folderName } from "../src/claude.ts";
import { forgetProjects } from "../src/projects.ts";
import { serve } from "../src/server.ts";
import { apiToken } from "../src/store.ts";

function fixture(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "cf-file-search-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(dir: string, path: string, content = ""): void {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function git(cwd: string, ...args: string[]): void {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  execFileSync("git", [
    "-c", "user.name=Context Flow", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd, env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }, stdio: "pipe" });
}

test("Git lookup keeps tracked and unignored files that still exist", async (t) => {
  const base = fixture(t);
  const repo = join(base, "repo");
  write(repo, ".gitignore", "ignored-*.ts\n");
  git(repo, "init", "-q", "--template=");
  write(repo, ".git/info/exclude", "local-*.ts\n");
  write(repo, "find-tracked.ts");
  write(repo, "ignored-find-tracked.ts");
  write(repo, "find-deleted.ts");
  write(repo, "find-directory.ts");
  write(repo, "old-dir/find-escaped.ts");
  write(repo, "nested/find-old-entry.ts");
  git(repo, "add", "-f", "find-tracked.ts", "ignored-find-tracked.ts", "find-deleted.ts", "find-directory.ts",
    "old-dir/find-escaped.ts", "nested/find-old-entry.ts");
  rmSync(join(repo, "find-deleted.ts"));
  rmSync(join(repo, "find-directory.ts"));
  mkdirSync(join(repo, "find-directory.ts"));
  rmSync(join(repo, "old-dir"), { recursive: true });
  write(base, "outside/find-escaped.ts");
  symlinkSync(join(base, "outside"), join(repo, "old-dir"));
  symlinkSync(join(base, "outside", "find-escaped.ts"), join(repo, "find-link.ts"));
  git(join(repo, "nested"), "init", "-q", "--template=");
  write(repo, "nested/find-nested.ts");
  mkdirSync(join(repo, "bare"));
  git(join(repo, "bare"), "init", "-q", "--bare", "--template=");
  write(repo, "bare/find-metadata");
  write(repo, "src/find new.ts");
  write(repo, "src/.gitignore", "excluded-*.ts\n");
  write(repo, "src/excluded-find.ts");
  write(repo, "ignored-find.ts");
  write(repo, "local-find.ts");
  write(repo, "find\nnewline.ts");
  write(repo, ".git/find-metadata");

  const results = await searchSessionFiles({ cwd: repo }, { roots: [repo] }, "FIND");
  assert.deepEqual(results.sort(), ["find-tracked.ts", "ignored-find-tracked.ts", "src/find new.ts"]);
});

test("Git paths use the closest project root and are relative to the session subfolder", async (t) => {
  const repo = fixture(t);
  git(repo, "init", "-q", "--template=");
  const cwd = join(repo, "packages", "app");
  const other = join(cwd, "separate");
  const sibling = join(repo, "packages", "app-extra");
  write(cwd, "src/find.ts");
  write(cwd, "config/setup.ts");
  write(cwd, "separate/find.ts");
  write(cwd, "separate-extra/find.ts");
  write(sibling, "find.ts");
  write(repo, "find-at-root.ts");
  const project = { roots: [cwd, sibling], not: [other] };
  const nested = { cwd: join(cwd, "src") };

  assert.deepEqual(await searchSessionFiles({ cwd }, project, "find"), ["src/find.ts", "separate-extra/find.ts"]);
  assert.deepEqual(await searchSessionFiles(nested, { ...project, roots: [repo, ...project.roots] }, "find"),
    ["find.ts", "../separate-extra/find.ts"]);
  assert.deepEqual(await searchSessionFiles(nested, project, "../conf/set"), ["../config/setup.ts"]);
  assert.deepEqual(await searchSessionFiles(nested, project, ""), ["find.ts", "../config/setup.ts", "../separate-extra/find.ts"]);
  assert.deepEqual(await searchSessionFiles({ cwd: other }, project, "find"), []);
  assert.deepEqual(await searchSessionFiles({ cwd: repo }, project, "find"), []);
});

test("a linked worktree uses its own files and the corresponding main-checkout boundaries", async (t) => {
  const base = fixture(t);
  const repo = join(base, "repo");
  const tree = join(base, "worktrees", "linked");
  write(repo, "packages/app/find-shared.ts");
  write(repo, "packages/app/find-main.ts");
  git(repo, "init", "-q", "--template=");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "fixture");
  git(repo, "worktree", "add", "-q", "--detach", tree);
  const cwd = join(tree, "packages", "app");
  rmSync(join(cwd, "find-main.ts"));
  write(cwd, "find-linked.ts");
  write(cwd, "separate/find-private.ts");
  write(tree, "packages/another/find-other.ts");
  write(base, "find-outside-worktree.ts");
  const session = { cwd, worktree: { name: "linked", branch: null } };
  const project = { roots: [join(repo, "packages", "app")], not: [join(repo, "packages", "app", "separate")] };

  assert.deepEqual(await searchSessionFiles(session, project, "find"), ["find-linked.ts", "find-shared.ts"]);
  assert.deepEqual(await searchSessionFiles({ cwd }, { roots: [cwd], not: [join(cwd, "separate")] }, "find"),
    ["find-linked.ts", "find-shared.ts"]);
  assert.deepEqual(await searchSessionFiles(session, { roots: [base], not: project.not }, "find"),
    ["find-linked.ts", "find-shared.ts", "../another/find-other.ts"]);
  assert.deepEqual(await searchSessionFiles(session, { roots: [dirname(tree)] }, "find"), []);
  assert.deepEqual(await searchSessionFiles({ ...session, cwd: join(cwd, "separate") }, project, "find"), []);

  const copied = join(base, "copied");
  write(copied, "packages/app/find-unregistered.ts");
  copyFileSync(join(tree, ".git"), join(copied, ".git"));
  assert.deepEqual(await searchSessionFiles({ cwd: join(copied, "packages", "app") }, project, "find"), []);

  rmSync(tree, { recursive: true });
  assert.deepEqual(await searchSessionFiles(session, project, "find"), []);
  write(cwd, "find-reused.ts");
  assert.deepEqual(await searchSessionFiles(session, { roots: [cwd] }, "find"), []);
});

test("a non-Git walk stays in the project and skips metadata, outputs, and nested repositories", async (t) => {
  const base = fixture(t);
  const cwd = join(base, "notes");
  const other = join(cwd, "separate");
  write(cwd, "notes/find-me.md");
  write(base, "find-sibling.md");
  write(cwd, "separate/find-other.md");
  write(cwd, ".hidden/find-metadata.md");
  write(cwd, "node_modules/find-dependency.js");
  write(cwd, "dist/find-output.js");
  write(cwd, "nested/find-repository.md");
  git(join(cwd, "nested"), "init", "-q", "--template=");
  symlinkSync(join(cwd, "notes"), join(cwd, "alias"));
  symlinkSync(base, join(cwd, "outside"));
  symlinkSync(join(cwd, "notes", "find-me.md"), join(cwd, "find-link.md"));

  const project = { roots: [base], not: [other] };
  assert.deepEqual(await searchSessionFiles({ cwd }, project, "find"), ["notes/find-me.md", "../find-sibling.md"]);
  assert.deepEqual(await searchSessionFiles({ cwd }, project, " "), ["notes/find-me.md", "../find-sibling.md"]);
  for (const query of ["../../find", "/find", "C:\\find", "notes/../find", "x".repeat(257)]) {
    assert.deepEqual(await searchSessionFiles({ cwd }, project, query), []);
  }

  write(cwd, ".git", "invalid");
  assert.deepEqual(await searchSessionFiles({ cwd }, project, "find"), []);
});

test("lookup ranks exact, prefix, and fuzzy matches and caps suggestions", async (t) => {
  const cwd = fixture(t);
  const session = { cwd };
  const project = { roots: [cwd] };
  write(cwd, "server");
  write(cwd, "src/server.ts");
  write(cwd, "tools/file-search.ts");
  write(cwd, "src/한글.ts");
  for (let i = 0; i < 20; i += 1) write(cwd, `server-test-${i}.ts`);

  const results = await searchSessionFiles(session, project, "server");
  assert.equal(results.length, 15);
  assert.equal((await searchSessionFiles(session, project, "")).length, 15);
  assert.equal(new Set(results).size, 15);
  assert.deepEqual(results.slice(0, 2), ["server", "src/server.ts"]);
  assert.deepEqual(await searchSessionFiles(session, project, "fsea"), ["tools/file-search.ts"]);
  assert.deepEqual(await searchSessionFiles(session, project, "src/srv"), ["src/server.ts"]);
  const unicode = await searchSessionFiles(session, project, "한글".normalize("NFD"));
  assert.deepEqual(unicode.map((path) => path.normalize("NFC")), ["src/한글.ts"]);
});

test("Git lookup handles names whose on-disk Unicode spelling differs from Git's", async (t) => {
  const repo = fixture(t);
  git(repo, "init", "-q", "--template=");
  git(repo, "config", "core.precomposeUnicode", "true");
  const cwd = join(repo, "한글".normalize("NFD"));
  write(cwd, "문서.ts".normalize("NFD"));
  git(repo, "add", ".");

  const project = { roots: [repo] };
  const results = await searchSessionFiles({ cwd }, project, "문서");
  assert.deepEqual(results.map((path) => path.normalize("NFC")), ["문서.ts"]);
  assert.deepEqual(await searchSessionFiles({ cwd }, project, "../"), []);
});

test("/api/session/files honors project.not exclusions and requires same-origin or token", async (t) => {
  const base = fixture(t);
  const parent = join(base, "parent");
  const child = join(parent, "child");
  write(parent, "keep.txt", "parent");
  write(child, "secret.txt", "child");

  const claude = join(base, "claude");
  const codex = join(base, "codex");
  const flow = join(base, "flow");
  const web = join(base, "web");
  for (const dir of [codex, flow, web]) mkdirSync(dir, { recursive: true });
  const writeSession = (id: string, cwd: string) => {
    const dir = join(claude, "projects", folderName(cwd));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, id + ".jsonl"),
      JSON.stringify({ type: "user", uuid: id + "-u", cwd, timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: id } }) + "\n" +
      JSON.stringify({ type: "assistant", uuid: id + "-a", cwd, timestamp: "2026-01-01T00:00:01Z", message: { role: "assistant", model: "m", stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] } }) + "\n");
  };
  writeSession("parent-sess", parent);
  writeSession("child-sess", child);

  const prev = {
    CONTEXT_FLOW_CLAUDE_HOME: process.env.CONTEXT_FLOW_CLAUDE_HOME,
    CONTEXT_FLOW_CODEX_HOME: process.env.CONTEXT_FLOW_CODEX_HOME,
    CONTEXT_FLOW_GEMINI_HOME: process.env.CONTEXT_FLOW_GEMINI_HOME,
    CONTEXT_FLOW_HOME: process.env.CONTEXT_FLOW_HOME,
    CONTEXT_FLOW_PROJECTS: process.env.CONTEXT_FLOW_PROJECTS,
    CONTEXT_FLOW_ORCA: process.env.CONTEXT_FLOW_ORCA,
  };
  Object.assign(process.env, {
    CONTEXT_FLOW_CLAUDE_HOME: claude,
    CONTEXT_FLOW_CODEX_HOME: codex,
    CONTEXT_FLOW_GEMINI_HOME: join(base, "gemini"),
    CONTEXT_FLOW_HOME: flow,
    CONTEXT_FLOW_PROJECTS: "folders",
    CONTEXT_FLOW_ORCA: "off",
  });
  forgetProjects();
  const served = serve(0, web);
  t.after(async () => {
    await served.close();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    forgetProjects();
  });
  const port = await served.ready;
  const projectsRes = await fetch(`http://127.0.0.1:${port}/api/projects`);
  const { projects } = await projectsRes.json() as { projects: { id: string; name: string }[] };
  const parentProject = projects.find((p) => p.name === "parent");
  assert.ok(parentProject, "parent folder discovered as project");

  const query = `http://127.0.0.1:${port}/api/session/files?project=${encodeURIComponent(parentProject.id)}&session=parent-sess&q=`;
  const forbidden = await fetch(query);
  assert.equal(forbidden.status, 403);

  const allowed = await fetch(query, { headers: { "x-context-flow-token": apiToken() } });
  assert.equal(allowed.status, 200);
  const { paths } = await allowed.json() as { paths: string[] };
  assert.deepEqual(paths, ["keep.txt"]);
});
