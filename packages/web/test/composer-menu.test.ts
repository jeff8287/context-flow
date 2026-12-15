import assert from "node:assert/strict";
import { test } from "node:test";
import { composerMenu } from "../src/composer-menu.ts";

class ElementStub extends EventTarget {
  id = "";
  hidden = false;
  children: ElementStub[] = [];
  attributes = new Map<string, string>();

  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  replaceChildren(...children: ElementStub[]) { this.children = children; }
  append(...children: (ElementStub | string)[]) {
    for (const child of children) if (typeof child !== "string") this.children.push(child);
  }
}

class TextareaStub extends ElementStub {
  value = "";
  selectionStart = 0;
  selectionEnd = 0;
  form = null;
  ownerDocument = { activeElement: this, createElement: () => new ElementStub() };

  edit(value: string, caret = value.length) {
    this.value = value;
    this.selectionStart = this.selectionEnd = caret;
    this.dispatchEvent(new Event("input"));
  }

  setRangeText(text: string, start: number, end: number, mode: string) {
    assert.equal(mode, "end");
    this.value = this.value.slice(0, start) + text + this.value.slice(end);
    this.selectionStart = this.selectionEnd = start + text.length;
  }
}

function setup(options: Parameters<typeof composerMenu>[2]) {
  const box = new TextareaStub();
  const popup = new ElementStub();
  composerMenu(box as unknown as HTMLTextAreaElement, popup as unknown as HTMLElement, options);
  return { box, popup };
}

function enter(box: TextareaStub, init: KeyboardEventInit = {}) {
  const event = Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter", ...init });
  return box.dispatchEvent(event);
}

test("file completion searches to the caret and replaces the whole token", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const queries: string[] = [];
  const { box, popup } = setup({
    files: async (query) => { queries.push(query); return ["notes/meeting agenda.md"]; },
    commands: () => [],
  });
  const prefix = "Read @me";
  box.edit(prefix + "eting, then reply", prefix.length);
  t.mock.timers.tick(1_000);
  await Promise.resolve();
  assert.deepEqual(queries, ["me"]);

  const drafts: string[] = [];
  box.addEventListener("input", () => drafts.push(box.value));
  assert.equal(enter(box), false);
  const reference = 'Read @"notes/meeting agenda.md"';
  assert.equal(box.value, reference + ", then reply");
  assert.equal(box.selectionStart, reference.length);
  assert.equal(box.selectionEnd, reference.length);
  assert.deepEqual(drafts, [box.value]);
  assert.equal(popup.hidden, true);
});

test("Enter is consumed during debounce and lookup, then passes through on an empty result", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let resolve!: (paths: string[]) => void;
  const lookup = new Promise<string[]>((done) => { resolve = done; });
  const { box } = setup({ files: () => lookup, commands: () => [] });
  box.edit("Read @miss");
  assert.equal(enter(box), false);
  assert.equal(enter(box, { shiftKey: true }), true);
  t.mock.timers.tick(1_000);
  assert.equal(enter(box), false);
  assert.equal(box.value, "Read @miss");
  resolve([]);
  await lookup;
  assert.equal(enter(box, { repeat: true }), false);
  assert.equal(enter(box), true);
});

test("IME Enter reaches neither command selection nor the textarea send handler", () => {
  const sent: string[] = [];
  const calls: string[] = [];
  const { box } = setup({
    files: async () => [],
    commands: () => [{ name: "/run", label: "Run", run: () => calls.push(box.value) }],
  });
  box.addEventListener("keydown", (event) => { if (!event.defaultPrevented) sent.push(box.value); });
  box.edit("/run");
  box.dispatchEvent(new Event("compositionstart"));
  assert.equal(enter(box), true);
  box.dispatchEvent(new Event("compositionend"));
  assert.equal(enter(box, { isComposing: true }), true);
  assert.equal(enter(box, { keyCode: 229 }), true);
  assert.deepEqual(calls, []);
  assert.deepEqual(sent, []);
  assert.equal(box.value, "/run");
  assert.equal(enter(box), false);
  assert.deepEqual(calls, [""]);
  assert.deepEqual(sent, []);
});

test("paths with closing brackets or parentheses are quoted when inserted", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { box } = setup({
    files: async () => ["app/(auth)/[id]/page.tsx"],
    commands: () => [],
  });
  box.edit("Check @page");
  t.mock.timers.tick(1_000);
  await Promise.resolve();
  assert.equal(enter(box), false);
  assert.equal(box.value, 'Check @"app/(auth)/[id]/page.tsx" ');
});
