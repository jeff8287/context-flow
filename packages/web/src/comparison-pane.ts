import { attachComparisonPieces, closeChat, drawChat, refreshComparisonControls, standTalk, watchLooks } from "./chat.ts";
import { COMPARISON_QUERY, dockSlot, type ComparisonLink, type ComparisonPane, type ComparisonTarget, type ComparisonViewState, type ComparisonWindow } from "./comparison-bridge.ts";
import { stopDictation } from "./dictate.ts";
import { setCarryBridge, type Spec } from "./drag.ts";
import { act, buildGraph, el, shareBasket, state } from "./state.ts";
import { detachAllTerminals, disposeTerminalSession, focusTerminal, hasLiveTerminal } from "./terminal-pane.ts";

type TalkSelection = { item: string; start: number; text: string };
/** fresh: the talk was not read here before, and stands where a talk just opened does (chat.ts standTalk). */
type TalkPosition = Pick<ComparisonViewState, "scrollTop" | "atBottom"> & { selection?: TalkSelection; fresh?: boolean };
type SavedView = Pick<ComparisonViewState, "tab" | "attached"> & { talk: TalkPosition; contextTop: number };

function readSelection(talk: HTMLElement): TalkSelection | undefined {
  const selection = document.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const item = (common instanceof Element ? common : common.parentElement)?.closest<HTMLElement>("[data-item]");
  if (!item?.dataset.item || !talk.contains(item)) return;
  const prefix = document.createRange();
  prefix.selectNodeContents(item);
  prefix.setEnd(range.startContainer, range.startOffset);
  return { item: item.dataset.item, start: prefix.toString().length, text: range.toString() };
}

function restoreSelection(talk: HTMLElement, saved: TalkSelection) {
  const item = talk.querySelector<HTMLElement>('[data-item="' + CSS.escape(saved.item) + '"]');
  if (!item?.getClientRects().length) return;
  const range = document.createRange();
  const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
  const end = saved.start + saved.text.length;
  let at = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = at + (node as Text).length;
    if (!started && next > saved.start) {
      range.setStart(node, saved.start - at);
      started = true;
    }
    if (started && next >= end) {
      range.setEnd(node, end - at);
      if (range.toString() === saved.text) document.getSelection()?.addRange(range);
      return;
    }
    at = next;
  }
}

export function startComparisonPane(): boolean {
  if (window.parent === window || new URLSearchParams(location.search).get(COMPARISON_QUERY) !== "1") return false;
  const parent = window.parent as ComparisonWindow;
  let connect: ComparisonWindow["connectContextFlowPane"];
  try {
    connect = parent.connectContextFlowPane;
  } catch {
    return false; // a cross-origin WindowProxy does not expose the bridge
  }

  document.documentElement.classList.add("comparison-embedded");
  // in a window of its own over the map (apart.ts) the window names the session, and the chat keeps to the talk
  const asked = new URLSearchParams(location.search);
  if (asked.get("apart") === "1") document.documentElement.classList.add("apart-embedded");
  if (asked.get("theme") === "dark" || asked.get("theme") === "light") document.documentElement.dataset.theme = asked.get("theme")!; // before the first map comes
  state.embedded = true;
  watchLooks();
  const chat = el<HTMLElement>("chat");
  chat.tabIndex = -1;
  const part = (name: "talk" | "ctx") => chat.querySelector<HTMLElement>(":scope > ." + name);
  const views = new Map<string, SavedView>();
  const attachedInBasket = (ids: Iterable<string>) => [...ids].filter((id) => state.basket.some((piece) => piece.id === id));
  let link: ComparisonLink | undefined;
  let pending: ComparisonTarget | undefined;
  let pendingDrop: { id: string; specs: Spec[] } | undefined;
  let drawing: Promise<void> | undefined;
  let refreshOwed = false;
  let talkToRestore: TalkPosition | undefined;
  let contextToRestore: number | undefined;

  function remember(): SavedView | undefined {
    const id = state.open;
    if (!id) return;
    const saved = views.get(id) ?? { tab: state.tab, attached: [], talk: { scrollTop: 0, atBottom: true }, contextTop: 0 };
    saved.tab = state.tab;
    saved.attached = [...state.attached];
    const talk = part("talk");
    if (!talkToRestore && talk?.clientHeight) {
      saved.talk = {
        scrollTop: talk.scrollTop,
        atBottom: talk.scrollHeight - talk.scrollTop - talk.clientHeight <= 8,
        selection: readSelection(talk),
      };
    }
    const context = part("ctx");
    if (contextToRestore === undefined && context?.clientHeight) saved.contextTop = context.scrollTop;
    views.set(id, saved);
    return saved;
  }

  // A minimized frame or a tab hidden by chat CSS has no scroll viewport until it is shown again.
  function restoreViewports() {
    if (drawing || !state.open) return;
    const talk = part("talk");
    if (talkToRestore && talk?.clientHeight) {
      const { scrollTop, atBottom, selection, fresh } = talkToRestore;
      talkToRestore = undefined;
      if (selection && !readSelection(talk)) restoreSelection(talk, selection);
      if (fresh) standTalk(talk);
      else talk.scrollTop = atBottom && !selection ? talk.scrollHeight : scrollTop;
    }
    const context = part("ctx");
    if (contextToRestore !== undefined && context?.clientHeight) {
      context.scrollTop = contextToRestore;
      contextToRestore = undefined;
    }
  }
  const resize = new ResizeObserver(restoreViewports);

  function draw(target: ComparisonTarget, quiet: boolean) {
    const oldTalk = part("talk");
    const oldFirst = oldTalk?.firstChild;
    const oldContext = part("ctx");
    const previous = quiet ? remember() : undefined;
    const turn = drawChat(target.id, target.item, quiet, target.span, target.atTop);
    drawing = turn;
    if (part("talk") !== oldTalk) {
      resize.disconnect();
      for (const view of [part("talk"), part("ctx")]) if (view) resize.observe(view);
    }
    void turn.finally(() => {
      if (drawing !== turn) return;
      drawing = undefined;
      if (state.open !== target.id) return;
      // (a talk in view that was read again has kept its own place: chat.ts keepView. One that had no view then,
      // folded or behind another tab, is put back where it was once it has one.)
      if (previous && !oldTalk?.clientHeight && oldFirst !== part("talk")?.firstChild) talkToRestore ??= previous.talk;
      if (previous && oldContext?.clientHeight) contextToRestore ??= previous.contextTop;
      restoreViewports();
      if (refreshOwed) refreshView();
    });
  }

  function refreshView() {
    refreshOwed = false;
    const id = state.open;
    if (!id) return;
    if (!state.sessions.has(id)) {
      remember();
      closeChat();
      resize.disconnect();
    } else if (drawing) refreshOwed = true;
    else draw({ id }, true);
  }

  function show(target: ComparisonTarget) {
    if (pendingDrop?.id !== target.id) pendingDrop = undefined;
    if (!link || !state.sessions.has(target.id)) {
      pending = target;
      return;
    }
    pending = undefined;
    remember();
    const switching = state.open !== target.id;
    const saved = views.get(target.id);
    const jumping = Boolean(target.item || target.span);
    const tab = target.tab ?? (jumping ? "talk" : saved?.tab ?? "talk");
    const changed = switching || tab !== state.tab || jumping;
    if (switching) {
      state.open = target.id;
      state.attached = new Set(attachedInBasket(saved?.attached ?? []));
      talkToRestore = saved?.talk ?? { scrollTop: 0, atBottom: true, fresh: true };
      contextToRestore = saved?.contextTop;
    }
    if (jumping) talkToRestore = undefined;
    state.tab = tab;
    if (changed) draw(target, false);
    if (pendingDrop) {
      const { specs } = pendingDrop;
      pendingDrop = undefined;
      attachComparisonPieces(specs);
    }
  }

  const controller: ComparisonPane = {
    update(snapshot, projects, theme) {
      document.documentElement.dataset.theme = theme;
      const changed = state.snap !== snapshot || state.projects !== projects;
      state.projects = projects;
      if (state.snap !== snapshot) {
        state.snap = snapshot;
        state.sessions = new Map(snapshot.sessions.map((session) => [session.id, session]));
        state.graph = buildGraph(snapshot);
      }
      if (pending && state.sessions.has(pending.id)) show(pending);
      else if (changed && link) refreshView();
    },
    show,
    clear(forgetViews = false) {
      if (!forgetViews) remember();
      pending = undefined;
      pendingDrop = undefined;
      refreshOwed = false;
      talkToRestore = undefined;
      contextToRestore = undefined;
      drawing = undefined;
      resize.disconnect();
      detachAllTerminals();
      if (state.open) closeChat();
      if (forgetViews) views.clear();
    },
    focus() {
      if (chat.hidden) return;
      window.focus();
      if (state.tab === "terminal") focusTerminal(state.open);
      else if (!chat.contains(document.activeElement)) chat.focus({ preventScroll: true });
    },
    toggleTerminal() {
      if (!state.open) return;
      const tab = state.tab === "terminal" ? "talk" : "terminal";
      show({ id: state.open, tab });
      if (tab === "terminal") focusTerminal(state.open);
    },
    hasTerminal: hasLiveTerminal,
    disposeTerminal: disposeTerminalSession,
    view() {
      const saved = remember();
      if (!saved || !state.open) return;
      return { id: state.open, tab: saved.tab, scrollTop: saved.talk.scrollTop, atBottom: saved.talk.atBottom, attached: saved.attached };
    },
    basketChanged() {
      state.attached = new Set(attachedInBasket(state.attached));
      const context = part("ctx");
      const scrollTop = context?.scrollTop;
      refreshComparisonControls();
      if (context && scrollTop !== undefined) context.scrollTop = scrollTop;
    },
    attach(specs: Spec[]) {
      if (pending) pendingDrop = { id: pending.id, specs };
      else if (state.open) attachComparisonPieces(specs);
    },
    hush: stopDictation,
  };

  const connected = connect?.call(parent, window, controller);
  if (!connected) return true;
  link = connected;
  shareBasket(connected.basket);
  state.drafts = connected.drafts;
  state.untaken = connected.untaken;
  act.openChat = (id, item, span, atTop) => connected.open({ id, item, span, atTop });
  act.openEdge = (id) => connected.open({ id, tab: "context" });
  act.openElsewhere = (project, id, item, span) => connected.openElsewhere(project, { id, item, span });
  act.openNew = () => connected.openNew();
  act.openTrace = (piece, text) => connected.trace(piece, text);
  act.addProject = (project) => connected.addProject(project);
  act.refresh = () => connected.refresh();
  act.hover = (id) => connected.hover(id);
  act.render = () => {
    if (!state.on.size) return;
    const ids = [...state.on];
    state.on.clear();
    connected.turnOn(ids);
  };
  act.comparisonTarget = connected.otherSession;
  act.closeChat = () => connected.close();
  act.minimizeChat = () => connected.minimize();
  act.restoreChat = controller.focus;
  act.toggleTerminalTab = controller.toggleTerminal;
  setCarryBridge((specs) => connected.carry(specs));

  document.addEventListener("pointerdown", () => connected.focus(), true);
  document.addEventListener("focusin", () => connected.focus());
  chat.addEventListener("scroll", (event) => {
    if (event.target === part("talk") || event.target === part("ctx")) remember();
  }, { capture: true, passive: true });
  chat.addEventListener("click", remember, true); // save the talk before a tab hides it
  window.addEventListener("keydown", (event) => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing || !state.open) return;
    const slot = dockSlot(event);
    const key = event.key.toLowerCase();
    const action = slot !== undefined ? () => connected.dock(slot)
      : event.code === "KeyT" || key === "t" ? controller.toggleTerminal
      : event.code === "KeyN" || key === "n" ? () => connected.nextWaiting() : undefined;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation(); // xterm should not receive a dock or tab shortcut as input
    if (!event.repeat) action();
  }, true);
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 || !state.open || chat.hidden) return;
    if (event.target instanceof Element && event.target.closest(".xterm")) return;
    event.preventDefault();
    connected.minimize();
  });
  if (pending) show(pending);
  return true;
}
