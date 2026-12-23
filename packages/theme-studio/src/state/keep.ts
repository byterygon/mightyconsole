// Keeping a theme in this browser without taking anything from another tab. The list is read again
// before every write, and a session replaces or removes only the entry it last read or wrote itself,
// exactly as it left it. An entry another tab made or changed since stays, and this theme takes a free
// name beside it.
import { type Library, type SavedTheme, readLibrary, savedLabel, themeName, withSaved, writeLibrary } from "./library.ts";
import { freshLabel, slugOf } from "./names.ts";
import type { StorageLike } from "./persist.ts";
import { type Session, isWorthKeeping } from "./session.ts";
import { sameValue } from "./theme-edit.ts";

/** The entry of the list that is `mine`, unchanged since this session read or wrote it. */
const own = (themes: readonly SavedTheme[], mine: SavedTheme | null) => (mine ? themes.find((entry) => sameValue(entry, mine)) : undefined);

/** True when what is edited is what the session last read from or wrote to this browser. */
export const isKept = ({ now, kept }: Session): boolean => kept !== null && savedLabel(kept) === now.label && sameValue(kept.theme, now.theme);

/** True when the theme would be lost if the session went away now. */
export const isLoose = (session: Session): boolean => isWorthKeeping(session) && !isKept(session);

export interface Kept {
  /** The session with the entry it has now, and with a free name when its own was taken. */
  readonly session: Session;
  /** The list as it is in this browser now. */
  readonly library: Library;
  /** False when the browser refused, so the session is still loose; undefined when there was nothing to write. */
  readonly written: boolean | undefined;
  /** The name that was taken by another entry. */
  readonly taken?: string;
}

export function keepSession(session: Session, storage: StorageLike | undefined): Kept {
  const library = readLibrary(storage);
  if (isKept(session)) return { session, library, written: undefined };
  const mine = own(library.themes, session.kept);
  const others = library.themes.filter((entry) => entry !== mine);
  if (!isWorthKeeping(session)) {
    // Every change was undone, so there is nothing of its own left to keep.
    if (!mine) return { session: { ...session, kept: null }, library, written: undefined };
    if (!writeLibrary(others, storage)) return { session, library, written: false };
    return { session: { ...session, kept: null }, library: readLibrary(storage), written: true };
  }
  const { start } = session;
  let { now } = session;
  let taken: string | undefined;
  if (others.some((entry) => themeName(entry.theme) === themeName(now.theme))) {
    taken = now.label;
    const label = freshLabel(now.label, others.flatMap((entry) => [savedLabel(entry), themeName(entry.theme)]));
    now = { ...now, label, theme: { ...now.theme, name: slugOf(label) } };
  }
  const entry = { theme: now.theme, label: now.label, start: start.preset ? { preset: start.preset } : { label: start.label, theme: start.theme } };
  if (!writeLibrary(withSaved(others, entry), storage)) return { session, library, written: false };
  const after = readLibrary(storage);
  // As it reads back, so that it is known again.
  const kept = after.themes.find((saved) => themeName(saved.theme) === themeName(now.theme)) ?? null;
  return { session: { ...session, now, kept }, library: after, written: true, ...(taken === undefined ? {} : { taken }) };
}
