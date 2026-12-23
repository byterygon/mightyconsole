// One editing session: the theme as it is now, what it started from (Reset), and every step back and
// forward. Pure functions, so undo is tested without a browser. A drag on a slider or fast typing is
// one step, not fifty: edits with the same key within a moment, or during one press of the pointer,
// are merged into the step before.
import type { SavedTheme } from "./library.ts";
import { type ThemeDoc, sameContent } from "./theme-edit.ts";
import { type View, schemeOf, spacingOf } from "./view.ts";

/** What undo and redo bring back. */
export interface Moment {
  readonly theme: ThemeDoc;
  /** The name as typed; `theme.name` is made from it (names.ts). */
  readonly label: string;
  /** The main colour as entered, when the theme shows another one. */
  readonly typed: string | null;
}

/** What Reset goes back to. */
export interface Start {
  readonly label: string;
  /** The built-in look's name, or null for a theme that was opened. */
  readonly preset: string | null;
  readonly theme: ThemeDoc;
}

interface Step {
  readonly moment: Moment;
  readonly view: View;
  /** What the step changed: "Corners". */
  readonly what: string;
}

export interface Session {
  readonly now: Moment;
  readonly view: View;
  readonly start: Start;
  readonly past: readonly Step[];
  readonly future: readonly Step[];
  /** The entry of this browser's list as this session last read or wrote it (keep.ts), or null. */
  readonly kept: SavedTheme | null;
  /** Worth keeping even when nothing was changed: opened from a file or link, or kept before. */
  readonly keep: boolean;
  /** The name it was opened with: another one is a reason to keep it. */
  readonly first: string;
  /** The last edit, for merging the next one into it. */
  readonly last: { readonly key: string; readonly at: number; readonly press: number } | null;
}

export interface OpenOptions {
  readonly theme: ThemeDoc;
  readonly label: string;
  readonly start: Start;
  readonly view: View;
  readonly typed?: string | null;
  readonly kept?: SavedTheme | null;
  readonly keep?: boolean;
}

export const openSession = ({ theme, label, start, view, typed = null, kept = null, keep = false }: OpenOptions): Session => ({ now: { theme, label, typed }, view, start, past: [], future: [], kept, keep, first: label, last: null });

/** Edits with one key closer together than this are one step. */
export const MERGE_MS = 800;
/** Steps kept; the oldest go first. */
const LIMIT = 200;

export interface EditInfo {
  /** Names the step in the tooltips of Undo and Redo. */
  readonly what: string;
  /** Edits with the same key may be merged; none means a step of its own. */
  readonly key?: string | undefined;
  readonly at?: number;
  /** The number of the press of the pointer the edit was made in; 0 outside one. */
  readonly press?: number;
}

/** The view a changed theme is shown in: its own scheme and spacing, when the edit changed them. */
function follow(view: View, from: ThemeDoc, to: ThemeDoc): View {
  const mode = schemeOf(from) === schemeOf(to) ? view.mode : schemeOf(to);
  const density = spacingOf(from) === spacingOf(to) ? view.density : spacingOf(to);
  return mode === view.mode && density === view.density ? view : { mode, density };
}

const sameMoment = (a: Moment, b: Moment) => a.label === b.label && a.typed === b.typed && a.theme["name"] === b.theme["name"] && sameContent(a.theme, b.theme);

export function edit(session: Session, change: Partial<Moment>, { what, key, at = Date.now(), press = 0 }: EditInfo): Session {
  const now = { ...session.now, ...change };
  if (sameMoment(now, session.now)) return session;
  const { last } = session;
  const merged = key !== undefined && last !== null && last.key === key && session.past.length > 0 && ((press !== 0 && press === last.press) || at - last.at < MERGE_MS);
  return {
    ...session,
    now,
    view: follow(session.view, session.now.theme, now.theme),
    past: merged ? session.past : [...session.past, { moment: session.now, view: session.view, what }].slice(-LIMIT),
    future: [],
    last: key === undefined ? null : { key, at, press },
  };
}

function step(session: Session, from: "past" | "future", to: "past" | "future"): Session {
  const last = session[from].at(-1);
  if (!last) return session;
  // Light or dark above the preview is not a step, so it stays unless the step changed the theme's own.
  const changed = follow(session.view, session.now.theme, last.moment.theme) !== session.view;
  return {
    ...session,
    now: last.moment,
    view: changed ? last.view : session.view,
    [from]: session[from].slice(0, -1),
    [to]: [...session[to], { moment: session.now, view: session.view, what: last.what }],
    last: null,
  };
}

export const undo = (session: Session): Session => step(session, "past", "future");
export const redo = (session: Session): Session => step(session, "future", "past");

/** Back to the look or the file it started from; the name stays. One step, so Undo brings the edits back. */
export function reset(session: Session): Session {
  return edit(session, { theme: { ...structuredClone(session.start.theme), name: session.now.theme["name"] }, typed: null }, { what: "Reset" });
}

/** True when the theme differs from what it started from. */
export const isChanged = (session: Session): boolean => !sameContent(session.now.theme, session.start.theme);
/** True when this browser should keep the theme: it was changed, renamed or opened from somewhere. */
export const isWorthKeeping = (session: Session): boolean => session.keep || isChanged(session) || session.now.label !== session.first;
