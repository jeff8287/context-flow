// Which sessions are on the map and which are picked, kept for as long as the window is open: a page loaded again in
// it (the update button does that, and so does a person) comes back to them. A window opened anew starts with what is
// at work, as a map does. Worked out here without a page; main.ts keeps it and takes it up again.

/** projects: the ones that were on the map. on: the sessions that were shown. picked: the ones picked for what is
 *  chosen next. */
export interface Shown { projects: string[]; on: string[]; picked: string[] }

/** What was kept, read back. null: nothing was, or not in a way that can be read. */
export function readShown(kept: string | null): Shown | null {
  try {
    const { projects, on, picked } = JSON.parse(kept ?? "null") as Partial<Record<keyof Shown, unknown>>;
    const ids = (list: unknown): list is string[] => Array.isArray(list) && list.every((one) => typeof one === "string");
    return ids(projects) && ids(on) && ids(picked) ? { projects, on, picked } : null;
  } catch {
    return null;
  }
}

/** What is on the map as the page comes back to it. Of the projects that were on it: what was shown of them, which
 *  can be nothing. (Also one whose record is not there yet: a server just started may read it a little later.) Of a
 *  project that was not: what a map opened anew shows of it (fresh). */
export function shownAgain(was: Shown, fresh: string[], projectOf: (session: string) => string | undefined): string[] {
  return [...new Set([...was.on, ...fresh.filter((id) => !was.projects.includes(projectOf(id) ?? ""))])];
}
