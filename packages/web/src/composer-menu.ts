export type ComposerCommand = { name: string; label: string; run: () => void; disabled?: string };

type Trigger = { kind: "file" | "command"; start: number; end: number; query: string };
type Choice = { path: string } | { command: ComposerCommand };
const FILE_TOKEN = /(^|[\s([{])@(?:"((?:\\.|[^"\\\n])*)"|[^\s)\]}]*)/g;
const FILE_DELAY = 150;
let nextMenu = 0;

function commandQuery(value: string): string | null {
  return /^\/[^\s/]*$/.test(value) ? value.toLowerCase() : null;
}

function triggerAt(box: HTMLTextAreaElement): Trigger | null {
  const { value, selectionStart: caret, selectionEnd } = box;
  if (box.disabled || box.readOnly || caret !== selectionEnd) return null;
  const command = commandQuery(value);
  if (command !== null) return { kind: "command", start: 0, end: value.length, query: command };

  for (const match of value.matchAll(FILE_TOKEN)) {
    const start = match.index + match[1].length;
    if (caret <= start) break;
    let end = match.index + match[0].length;
    if (caret > end) continue;
    // Search up to the caret, but replace the whole token when editing it in the middle.
    if (match[2] !== undefined) {
      const query = value.slice(start + 2, Math.min(caret, end - 1)).replace(/\\(["\\])/g, "$1");
      return { kind: "file", start, end, query };
    }
    end = caret + value.slice(caret, end).replace(/[.,;:!?]+$/, "").length;
    return { kind: "file", start, end, query: value.slice(start + 1, caret) };
  }
  return null;
}

function sameTrigger(a: Trigger | null, b: Trigger | null): boolean {
  return a === b || Boolean(a && b && a.kind === b.kind && a.start === b.start && a.end === b.end && a.query === b.query);
}

export function composerMenu(box: HTMLTextAreaElement, popup: HTMLElement, options: {
  files(query: string, signal: AbortSignal): Promise<string[]>;
  commands(): ComposerCommand[];
}): void {
  const doc = box.ownerDocument;
  const list = doc.createElement("div");
  list.id = `composer-menu-list-${++nextMenu}`;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "입력 제안");
  const status = doc.createElement("div");
  status.className = "composer-menu-status";
  status.setAttribute("role", "status");
  popup.replaceChildren(list, status);
  box.setAttribute("aria-controls", list.id);
  box.setAttribute("aria-autocomplete", "list");
  box.setAttribute("aria-haspopup", "listbox");

  let last: Trigger | null = null;
  let composing = false;
  let consumedKey: "Enter" | "Escape" | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | undefined;
  let choices: Choice[] = [];
  let rows: HTMLElement[] = [];
  let active = -1;

  function select(index: number) {
    rows[active]?.setAttribute("aria-selected", "false");
    active = index;
    rows[active].setAttribute("aria-selected", "true");
    box.setAttribute("aria-activedescendant", rows[active].id);
  }

  function textPart(text: string) {
    const part = doc.createElement("span");
    part.textContent = text;
    return part;
  }

  function render(items: Choice[], message = "", first = 0) {
    choices = items;
    rows = items.map((choice, index) => {
      const row = doc.createElement("div");
      row.className = "composer-option";
      row.id = `${list.id}-${index}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", "false");
      if ("command" in choice) {
        const { name, label, disabled } = choice.command;
        row.append(textPart(name), " ", textPart(label));
        if (disabled !== undefined) {
          row.setAttribute("aria-disabled", "true");
          row.append(" ", textPart(disabled));
        }
      } else {
        row.append(textPart(choice.path));
      }
      row.title = row.textContent ?? "";
      // Keep the caret in the textarea while a mouse or touch click selects the row.
      row.addEventListener("pointerdown", (event) => {
        if (event.button === 0) event.preventDefault();
      });
      row.addEventListener("click", () => {
        if (rows[index] === row) accept(index);
      });
      return row;
    });
    list.replaceChildren(...rows);
    list.hidden = rows.length === 0;
    status.textContent = message;
    status.hidden = message === "";
    popup.hidden = list.hidden && status.hidden;
    active = -1;
    box.removeAttribute("aria-activedescendant");
    if (rows.length) select(first);
  }

  function close() {
    clearTimeout(timer);
    timer = undefined;
    request?.abort();
    request = undefined;
    render([]);
  }

  function showCommands(query: string, preferred = query) {
    const commands = options.commands().filter(({ name }) => name.toLowerCase().startsWith(query));
    const first = commands.findIndex(({ name }) => name.toLowerCase() === preferred);
    render(commands.map((command) => ({ command })), "", Math.max(0, first));
  }

  function current(trigger: Trigger | null): trigger is Trigger {
    return !composing && !popup.hidden && doc.activeElement === box && trigger !== null && sameTrigger(trigger, last);
  }

  function update() {
    if (composing || doc.activeElement !== box) return;
    const trigger = triggerAt(box);
    if (sameTrigger(trigger, last)) return;
    last = trigger;
    close();
    if (!trigger) return;
    if (trigger.kind === "command") {
      showCommands(trigger.query);
      return;
    }

    const controller = new AbortController();
    request = controller;
    render([], "파일을 찾는 중…");
    const searching = () => !controller.signal.aborted && current(trigger) && sameTrigger(trigger, triggerAt(box));
    timer = setTimeout(async () => {
      timer = undefined;
      try {
        if (!searching()) return;
        const paths = await options.files(trigger.query, controller.signal);
        const empty = trigger.query ? "일치하는 파일이 없습니다." : "파일 이름을 입력하세요.";
        if (searching()) render(paths.map((path) => ({ path })), paths.length ? "" : empty);
      } catch {
        if (searching()) render([], "파일을 찾지 못했습니다.");
      } finally {
        if (request === controller) request = undefined;
      }
    }, FILE_DELAY);
  }

  function replace(trigger: Trigger, text: string) {
    close();
    box.setRangeText(text, trigger.start, trigger.end, "end");
    last = triggerAt(box);
    box.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  }

  function accept(index: number) {
    const trigger = triggerAt(box);
    if (!current(trigger)) return;
    const choice = choices[index];
    if ("path" in choice) {
      const { path } = choice;
      const reference = /[\s")\]}]/.test(path) ? `@"${path.replace(/["\\]/g, "\\$&")}"` : `@${path}`;
      replace(trigger, reference + (trigger.end === box.value.length ? " " : ""));
      return;
    }

    const command = options.commands().find(({ name }) => name === choice.command.name);
    if (!command || command.disabled !== undefined) {
      showCommands(trigger.query, choice.command.name.toLowerCase());
      return;
    }
    replace(trigger, "");
    command.run();
  }

  function disabledQuery(): string | null {
    const query = commandQuery(box.value);
    return query !== null && options.commands().some(({ name, disabled }) => name.toLowerCase() === query && disabled !== undefined)
      ? query : null;
  }

  function showDisabled(query: string) {
    const trigger = triggerAt(box);
    if (trigger?.kind !== "command") return;
    close();
    last = trigger;
    showCommands(query);
  }

  function guardSubmit(event: Event) {
    if (event.target !== box.form || box.disabled || box.readOnly) return;
    const query = disabledQuery();
    if (query === null) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    box.focus();
    showDisabled(query);
  }

  let form: HTMLFormElement | null = null;
  function watchForm() {
    if (form === box.form) return;
    form?.removeEventListener("submit", guardSubmit, true);
    form = box.form;
    form?.addEventListener("submit", guardSubmit, true);
  }

  box.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return;
    const { key } = event;
    if (composing || event.isComposing || event.keyCode === 229) {
      // Leave the browser's IME default intact without passing the key to chat or the floating window.
      if (key === "Enter" || key === "Escape") {
        consumedKey = key;
        event.stopImmediatePropagation();
      }
      return;
    }
    if (key === consumedKey) {
      if (event.repeat) {
        event.preventDefault();
        if (key === "Escape") event.stopPropagation();
        return;
      }
      consumedKey = null;
    }
    if (key === "Escape" && !popup.hidden) {
      consumedKey = key;
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (key !== "Enter" && key !== "ArrowUp" && key !== "ArrowDown") return;

    if (current(triggerAt(box))) {
      if (key === "Enter" && (active >= 0 || request)) {
        consumedKey = key;
        event.preventDefault();
        if (active >= 0) accept(active);
        return;
      }
      if (key !== "Enter" && active >= 0) {
        event.preventDefault();
        const offset = key === "ArrowUp" ? -1 : 1;
        select((active + offset + rows.length) % rows.length);
        rows[active].scrollIntoView({ block: "nearest" });
      }
    }
    if (key === "Enter") {
      const query = disabledQuery();
      if (query !== null) {
        consumedKey = key;
        event.preventDefault();
        showDisabled(query);
      }
    }
  }, true);

  box.addEventListener("input", (event) => {
    if ((event as InputEvent).isComposing) {
      last = null;
      close();
    } else update();
  });
  box.addEventListener("selectionchange", update);
  box.addEventListener("focus", () => { watchForm(); update(); });
  box.addEventListener("blur", () => { last = null; close(); });
  box.addEventListener("compositionstart", () => { composing = true; last = null; close(); });
  box.addEventListener("compositionend", () => { composing = false; update(); });
  render([]);
  watchForm();
  update();
}
