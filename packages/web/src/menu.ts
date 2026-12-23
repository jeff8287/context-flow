// The menu a right press opens where the pointer is. What stands in it is said by whoever opens it (menus.ts); here
// is how it is drawn, kept inside the window, gone through with the keys, and shut. While it is open a veil lies
// over the page: a press beside the menu shuts it and does nothing else, and a right press beside it opens the menu
// of what lies there instead.
import { h, MAC } from "./state.ts";

/** One thing to choose. key: how the same is done without the menu. why: it cannot be done now, and why not. */
export interface Choice { label: string; run: () => void; key?: string; why?: string; tone?: "drop" }
/** Things that belong together: a line is drawn between one group and the next. An empty group is left out. */
export type Group = (Choice | null | false | undefined)[];

let shown: { menu: HTMLElement; veil: HTMLElement; before: HTMLElement | null; closed?: () => void } | null = null;
export const menuOpen = () => shown !== null;

/** Shut the menu. back: the keys go back to what had them. Says whether one was open. */
export function closeMenu(back = true): boolean {
  if (!shown) return false;
  const { menu, veil, before, closed } = shown;
  shown = null;
  menu.remove();
  veil.remove();
  if (back && before?.isConnected) before.focus({ preventScroll: true });
  closed?.();
  return true;
}

/** Open a menu at a place of the window. title: what it is of. closed: called once it is shut, whether or not
 *  something was chosen. Nothing is opened when there is nothing to choose. */
export function openMenu(at: { x: number; y: number }, title: string, groups: Group[], closed?: () => void) {
  closeMenu(false);
  const parts = groups.map((group) => group.filter((one): one is Choice => Boolean(one))).filter((group) => group.length);
  if (!parts.length) { closed?.(); return; }
  const before = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  const veil = h("div");
  veil.id = "menu-veil";
  const menu = h("div");
  menu.id = "menu";
  menu.tabIndex = -1;
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", title);
  if (title) menu.append(h("div", "menu-title", title));
  const rows: HTMLButtonElement[] = [];
  parts.forEach((group, nth) => {
    if (nth) {
      const line = h("div", "menu-line");
      line.setAttribute("role", "separator");
      menu.append(line);
    }
    for (const one of group) {
      const row = h("button", "menu-row" + (one.tone ? " " + one.tone : ""));
      row.type = "button";
      row.tabIndex = -1;
      row.setAttribute("role", "menuitem");
      row.append(h("span", "menu-label", one.label));
      if (one.key) row.append(h("kbd", "", one.key));
      if (one.why) {
        row.setAttribute("aria-disabled", "true");
        row.title = one.why;
        row.append(h("small", "", one.why));
      }
      row.onpointermove = () => { if (document.activeElement !== row) row.focus({ preventScroll: true }); };
      row.onclick = (event) => {
        event.stopPropagation();
        if (one.why) return;
        closeMenu();
        one.run();
      };
      rows.push(row);
      menu.append(row);
    }
  });
  menu.onkeydown = (event) => {
    const now = rows.indexOf(document.activeElement as HTMLButtonElement);
    const go = (to: number) => rows[(to + rows.length) % rows.length].focus();
    if (event.key === "ArrowDown") go(now + 1);
    else if (event.key === "ArrowUp") go(now < 0 ? rows.length - 1 : now - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(rows.length - 1);
    else if (event.key === "Escape" || event.key === "Tab") closeMenu();
    else if (event.key === "Enter" || event.key === " ") { if (now >= 0) return; } // (the button's own press)
    else return;
    event.preventDefault();
    event.stopPropagation(); // the talk and what is picked stay as they are
  };
  menu.oncontextmenu = (event) => event.preventDefault();
  veil.onpointerdown = (event) => { if (event.button === 0 && !event.ctrlKey) { event.preventDefault(); closeMenu(); } };
  veil.onwheel = () => { closeMenu(); };
  veil.oncontextmenu = (event) => {
    event.preventDefault();
    closeMenu(false);
    const under = document.elementFromPoint(event.clientX, event.clientY);
    under?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY, button: 2 }));
  };
  document.body.append(veil, menu);
  shown = { menu, veil, before, closed };
  // kept inside the window: to the left of the pointer, or above it, where there is no room to the right or below
  const box = menu.getBoundingClientRect();
  const x = at.x + box.width + 6 > window.innerWidth ? at.x - box.width : at.x;
  const y = at.y + box.height + 6 > window.innerHeight ? Math.min(at.y, window.innerHeight - 6) - box.height : at.y;
  menu.style.left = Math.max(6, Math.min(x, window.innerWidth - box.width - 6)) + "px";
  menu.style.top = Math.max(6, Math.min(y, window.innerHeight - box.height - 6)) + "px";
  menu.focus({ preventScroll: true });
}

/** Where a menu asked for is to open: at the pointer, or, asked for from the keys, at the corner of what has them. */
export function placeOfMenu(event: MouseEvent): { x: number; y: number } {
  if (event.clientX || event.clientY) return { x: event.clientX, y: event.clientY };
  const box = (event.target as Element).getBoundingClientRect();
  return { x: box.left + 12, y: box.top + Math.min(box.height, 24) };
}

/** The press before this one was on text that was chosen already. Asked then: on a Mac the browser chooses the word
 *  under a right press by itself, and by the time the menu is asked for that cannot be told from one the person chose. */
let onChosen = false;
window.addEventListener("pointerdown", (event) => {
  const chosen = window.getSelection();
  onChosen = Boolean(chosen && !chosen.isCollapsed && chosen.rangeCount && [...chosen.getRangeAt(0).getClientRects()].some((box) => event.clientX >= box.left - 1 && event.clientX <= box.right + 1 && event.clientY >= box.top - 1 && event.clientY <= box.bottom + 1));
}, true);

/** Whether a right press is left to the browser: on what is typed in, on a link or a picture, and (text) on text that
 *  was chosen, its own menu copies, pastes and opens. */
export function browsersOwn(event: MouseEvent, text = false): boolean {
  const target = event.target as Element | null;
  if (!target?.closest) return true;
  if (target.closest("input, textarea, select, [contenteditable], a[href], img, .xterm")) return true;
  if (text && onChosen) return true;
  window.getSelection()?.removeAllRanges(); // (the word the browser chose by itself)
  return false;
}

/** Whether a press is the one that opens a menu: the right button, or, on a Mac, the left one with Ctrl held. */
export const menuPress = (event: MouseEvent) => event.button === 2 || (MAC && event.button === 0 && event.ctrlKey);

/** Put words on the clipboard. */
export async function copyText(text: string): Promise<void> {
  if (!navigator.clipboard) throw new Error("이 브라우저에서는 복사할 수 없습니다");
  await navigator.clipboard.writeText(text);
}

// the window was made another size, or another window (or a pane that is a page of its own) has the keys now
window.addEventListener("resize", () => closeMenu());
window.addEventListener("blur", () => closeMenu(false));
