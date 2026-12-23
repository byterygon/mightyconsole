// The Theme Studio as a part of a page: a start screen, a panel of settings beside a preview, and the
// dialogs that take a theme in and out. The whole state is a session (state/session.ts): a theme file,
// its name, the view, and the steps back and forward. The engine derives everything shown from the
// theme file; the theme reaches the samples through scoped CSS, so the Studio keeps its own look and
// a theme that is hard to read never hides its own fix.
//
// `App` (app.tsx) is the Studio with a page of its own: the address, the last state, <html>.
import type { Diagnostic } from "@byterygon/design-tokens";
import { fixAll } from "@byterygon/design-tokens";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/alert/alert";
import { Button } from "@/components/button/button";
import { Icon } from "@/components/icon/icon";
import { IconButton } from "@/components/icon-button/icon-button";
import { Input } from "@/components/input/input";
import { ScrollArea } from "@/components/scroll-area/scroll-area";
import { Switch } from "@/components/switch/switch";
import { Toast, createToastManager } from "@/components/toast/toast";
import { ArrowRedo, ArrowUndo, Checkmark, CheckmarkCircle, ChevronLeft, ErrorCircle, Warning } from "@/lib/icons";
import { usePopupContainer } from "@/lib/theme-scope";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Check, checkOf } from "./check.ts";
import { type Derived, derive } from "./engine.ts";
import { AdvancedPanel, type AdvancedTab } from "./panels/advanced-panel.tsx";
import { BasicPanel } from "./panels/basic-panel.tsx";
import { ChecksDialog } from "./panels/checks-dialog.tsx";
import type { EditProps } from "./panels/edit-props.ts";
import { OpenDialog, type Opened } from "./panels/open-dialog.tsx";
import { Stage } from "./panels/stage.tsx";
import { Start } from "./panels/start.tsx";
import { UseDialog, downloadThemeFile } from "./panels/use-dialog.tsx";
import { type Notify, NotifyContext } from "./parts.tsx";
import { type Library, readLibrary, savedLabel, themeName, withSaved, withoutSaved, writeLibrary } from "./state/library.ts";
import { isLoose, keepSession } from "./state/keep.ts";
import { freshLabel, slugOf } from "./state/names.ts";
import { safeStorage } from "./state/persist.ts";
import { type Origin, givenOut, openKept, resume, startPreset } from "./state/resume.ts";
import { type EditInfo, type Moment, type Session, edit, isWorthKeeping, redo, reset, undo } from "./state/session.ts";
import { type ThemeDoc, sameValue } from "./state/theme-edit.ts";
import { type View, viewOf } from "./state/view.ts";

export interface StudioState {
  readonly theme: ThemeDoc;
  readonly view: View;
}

export interface StudioProps {
  /** A part of a page: it fills its parent and leaves `<html>`, the address and the title alone. */
  readonly embedded?: boolean;
  /** The theme to edit; a new value replaces the one being edited. Without one, the start screen shows. */
  readonly theme?: ThemeDoc | undefined;
  /** Light or dark, and the spacing, the theme is shown in; its own when left out. */
  readonly view?: View | undefined;
  /** Every edit, a moment after it is made, and every theme a person opens in the Studio. */
  readonly onThemeChange?: ((state: StudioState) => void) | undefined;
  /** Where `theme` comes from: a link's is kept in this browser, the surrounding page's only once it is changed. */
  readonly origin?: Origin | undefined;
  /** What happened while the theme was read (a newer version, a damaged part). */
  readonly notices?: readonly Diagnostic[] | undefined;
  /** The theme being edited was deleted: there is nothing to come back to. */
  readonly onClosed?: (() => void) | undefined;
}

/** How long after the last edit it is kept and reported. */
const SETTLE_MS = 150;
const ADVANCED_KEY = "byterygon.theme-studio.advanced";
const TEXT_FIELD = "textarea, select, input:not([type=range], [type=checkbox], [type=radio], [type=file]), [contenteditable=true]";

function storedAdvanced(): boolean {
  try {
    return safeStorage()?.getItem(ADVANCED_KEY) === "true";
  } catch {
    return false;
  }
}

/** False when this browser refuses to keep anything (a private window, no room left). */
function canStore(): boolean {
  const storage = safeStorage();
  if (!storage) return false;
  try {
    storage.setItem(`${ADVANCED_KEY}.probe`, "1");
    (storage as Storage).removeItem?.(`${ADVANCED_KEY}.probe`);
    return true;
  } catch {
    return false;
  }
}

const sameState = (a: StudioState, b: StudioState) => sameValue([a.theme, a.view.mode, a.view.density], [b.theme, b.view.mode, b.view.density]);

export function Studio({ embedded = false, theme, view, onThemeChange, origin = "host", notices: givenNotices, onClosed }: StudioProps) {
  const [library, setLibrary] = useState<Library>(() => readLibrary(safeStorage()));
  const [stores, setStores] = useState(canStore);
  const [session, setSession] = useState<Session | null>(() => (theme ? resume(theme, view ?? viewOf(theme), origin, library) : null));
  const [onStart, setOnStart] = useState(!theme);
  const [notices, setNotices] = useState<readonly Diagnostic[]>(givenNotices ?? []);
  const [advanced, setAdvanced] = useState(storedAdvanced);
  const [tab, setTab] = useState<AdvancedTab>("colours");
  const [token, setToken] = useState<string>();
  const [dialog, setDialog] = useState<"use" | "open" | "checks">();
  const [toasts] = useState(() => createToastManager());
  const contained = usePopupContainer() !== undefined;
  const root = useRef<HTMLDivElement>(null);

  const latest = useRef({ session, onThemeChange, stores });
  latest.current = { session, onThemeChange, stores };

  const notify = useCallback<Notify>(
    (title, { undo: back, type = "success" } = {}) => {
      const id: string = toasts.add({ title, type, timeout: 10_000, ...(back ? { actionProps: { children: "Undo", onClick: () => (back(), toasts.close(id)) } } : {}) });
    },
    [toasts],
  );

  // Keeping and reporting --------------------------------------------------------------------------

  // What the page around the Studio has: its own value, or the last one it was told.
  const told = useRef<StudioState | null>(theme ? { theme, view: view ?? viewOf(theme) } : null);
  // The page's own value and what the Studio shows of it: until that changes the page is told nothing,
  // and undoing every change gives the page exactly its value again.
  const received = useRef(session && told.current ? { moment: session.now, view: session.view, state: told.current } : null);
  const pending = useRef(false);

  /** Keeps the theme in this browser and, unless the page has a newer one, tells the page, now. */
  const settle = useCallback(
    (tellPage = true) => {
      const { session: before, onThemeChange: tell } = latest.current;
      if (!pending.current || !before) return;
      pending.current = false;
      const own = received.current;
      const asReceived = own !== null && before.now === own.moment && before.view === own.view;
      const { session: now, library: list, written, taken } = keepSession(before, safeStorage());
      if (written !== undefined) setStores(written);
      setLibrary(list);
      if (now !== before) {
        // At once for a second call before the next render; edits made meanwhile stay.
        latest.current = { ...latest.current, session: now };
        setSession((s) => s && { ...s, kept: now.kept, now: s.now === before.now ? now.now : s.now });
      }
      if (taken !== undefined) notify(`${taken} is in use, so this theme is ${now.now.label}`, { type: "info" });
      const state = asReceived ? own.state : { theme: givenOut(now), view: now.view };
      if (!tellPage || (told.current && sameState(told.current, state))) return;
      told.current = state;
      tell?.(state);
    },
    [notify],
  );

  const moment = session?.now;
  const shownIn = session?.view;
  const start = session?.start;
  useEffect(() => {
    if (!moment) return undefined;
    pending.current = true;
    const timer = setTimeout(() => settle(), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [moment, shownIn, start, settle]);
  useEffect(() => {
    const onHide = () => settle();
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      settle();
    };
  }, [settle]);

  // Themes this browser refused to keep and that another one took the place of, with their steps. They
  // are on the start screen as long as the page is open.
  const [loose, setLoose] = useState<readonly Session[]>([]);

  /** Another theme takes the place of the one being edited, which is kept first. */
  const open = useCallback(
    (next: Session, notes: readonly Diagnostic[] = [], tellPage = true) => {
      settle(tellPage);
      const left = latest.current.session;
      setLoose((list) => [...(left && left !== next && isLoose(left) ? [left] : []), ...list.filter((item) => item !== next && item !== left)]);
      setSession(next);
      setOnStart(false);
      setToken(undefined);
      setNotices(notes);
    },
    [settle],
  );

  // A new `theme` from the page replaces the edited one; its echo of what it was told does not.
  const first = useRef(true);
  const viewMode = view?.mode;
  const viewDensity = view?.density;
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!theme) return;
    const own = viewOf(theme);
    const next: StudioState = { theme, view: { mode: viewMode ?? own.mode, density: viewDensity ?? own.density } };
    if (told.current && sameState(told.current, next)) return;
    // The page's value wins over an edit it has not heard of; that edit is kept here.
    settle(false);
    const resumed = resume(next.theme, next.view, origin, readLibrary(safeStorage()));
    told.current = next;
    received.current = { moment: resumed.now, view: resumed.view, state: next };
    open(resumed, givenNotices ?? [], false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, viewMode, viewDensity]);

  // Edits --------------------------------------------------------------------------------------------

  // Every edit made in one press of the pointer is one step (a drag on a slider or in the colour field).
  const press = useRef({ count: 0, down: false });
  const change = useCallback((next: Partial<Moment>, info: EditInfo) => setSession((s) => s && edit(s, next, { ...info, press: press.current.down ? press.current.count : 0 })), []);
  const onEdit = useCallback<EditProps["onEdit"]>((next, what, options = {}) => change({ theme: next, ...("typed" in options ? { typed: options.typed ?? null } : {}) }, { what, key: options.key }), [change]);
  const back = useCallback(() => setSession((s) => s && undo(s)), []);
  const again = useCallback(() => setSession((s) => s && redo(s)), []);
  const onReset = useCallback(() => {
    const now = latest.current.session;
    if (!now) return;
    setSession(reset(now));
    notify(`Reset to ${now.start.label}`, { undo: back });
  }, [back, notify]);
  const onReadable = useCallback(() => {
    const now = latest.current.session;
    if (!now) return;
    const { theme: fixed } = fixAll(now.now.theme);
    const check = checkOf(derive(fixed));
    change({ theme: fixed }, { what: "Make readable" });
    setDialog((shown) => (shown === "use" ? "use" : undefined));
    notify(check.title, { undo: back, type: check.ok ? "success" : "warning" });
  }, [back, change, notify]);

  const rename = (text: string) => {
    const label = text.trim();
    const now = latest.current.session;
    if (!now || label === "" || label === now.now.label) return;
    const mine = now.kept && themeName(now.kept.theme);
    const others = readLibrary(safeStorage()).themes.filter((saved) => themeName(saved.theme) !== mine).map(savedLabel);
    const free = freshLabel(label, others);
    change({ label: free, theme: { ...now.now.theme, name: slugOf(free) } }, { what: "Name" });
    if (free !== label) notify(`${label} is in use, so this theme is ${free}`, { type: "info" });
  };

  const undoKeys = (event: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; target: EventTarget | null; defaultPrevented: boolean; preventDefault(): void }) => {
    if (onStart || event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "z") return;
    // A text field takes its own typing back; so does a field of a sample screen.
    if (event.target instanceof Element && event.target.closest(TEXT_FIELD)) return;
    event.preventDefault();
    if (event.shiftKey) again();
    else back();
  };
  const keys = useRef(undoKeys);
  keys.current = undoKeys;
  useEffect(() => {
    // Nothing has the keyboard: the page itself.
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.target === document.body || event.target === document.documentElement) keys.current(event);
    };
    window.addEventListener("keydown", onKey);
    const up = () => {
      press.current.down = false;
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);

  // The start screen ----------------------------------------------------------------------------------

  const toStart = () => {
    settle();
    setLibrary(readLibrary(safeStorage()));
    setOnStart(true);
    setNotices([]);
  };
  const writeList = (themes: Library["themes"]) => {
    const written = writeLibrary(themes, safeStorage());
    setStores(written);
    if (written) setLibrary(readLibrary(safeStorage()));
    return written;
  };
  const onOpened = ({ theme: opened, view: seen, notes }: Opened) => {
    settle();
    const next = resume(opened, seen, "link", readLibrary(safeStorage()));
    open(next, notes);
    // A theme that breaks a rule opens on the checks; outside Advanced the line in the panel says it.
    if (derive(next.now.theme).errors > 0) setTab("checks");
  };
  const latestLibrary = () => readLibrary(safeStorage()).themes;
  // Shown before the kept ones; a kept entry it is the newer version of waits behind it.
  const unkept = [...(session && isLoose(session) ? [session] : []), ...loose];
  const looseCards = unkept.map((item) => ({ session: item, saved: { theme: item.now.theme, label: item.now.label, savedAt: "" } }));
  const keptCards = library.themes.filter((saved) => !unkept.some((item) => item.kept && themeName(item.kept.theme) === themeName(saved.theme)));
  /** The names a new theme may not take. */
  const named = (): Library => {
    const list = readLibrary(safeStorage());
    return { ...list, themes: [...looseCards.map(({ saved }) => saved), ...list.themes] };
  };

  const derived = useMemo(() => (moment ? derive(moment.theme) : undefined), [moment]);
  const check = useMemo(() => derived && checkOf(derived), [derived]);
  const showAdvanced = (on: boolean) => {
    setAdvanced(on);
    try {
      safeStorage()?.setItem(ADVANCED_KEY, String(on));
    } catch {
      // It lasts as long as the page.
    }
  };

  const editing = !onStart && session && derived && check ? { session, derived, onEdit, onReset } : undefined;
  return (
    <NotifyContext value={notify}>
      <div
        ref={root}
        data-theme-studio={embedded ? "embedded" : "page"}
        className={`flex min-w-0 flex-col bg-canvas font-sans text-body-1 text-fg ${embedded ? "h-full min-h-0" : "h-dvh"}`}
        onKeyDown={(event: KeyboardEvent) => undoKeys(event)}
        onPointerDownCapture={() => {
          press.current = { count: press.current.count + 1, down: true };
        }}
      >
        {/* Kept in a part of a page, a dialog covers only that part and does not close it off by itself. */}
        <div className="flex min-h-0 flex-1 flex-col" inert={contained && dialog !== undefined}>
          {editing ? (
            <Header {...editing} stores={stores} advanced={advanced} onAdvanced={showAdvanced} onStart={toStart} onName={rename} onUndo={back} onRedo={again} onUse={() => setDialog("use")} heading={embedded ? "h2" : "h1"} />
          ) : (
            <header className="flex shrink-0 items-center justify-between gap-inline-md border-b border-border bg-surface px-inset-md py-inset-xs">
              <Heading as={embedded ? "h2" : "h1"} className="text-subtitle-1 text-fg">
                Theme Studio
              </Heading>
              <Button appearance="secondary" onClick={() => setDialog("open")}>
                Open a theme file or link…
              </Button>
            </header>
          )}
          {stores ? null : (
            <Alert intent="warning" layout="banner" className="shrink-0">
              <AlertTitle>This browser cannot keep themes</AlertTitle>
              <AlertDescription>{editing ? "Download the theme file before closing the page." : "A theme made here is lost when the page closes, unless its file is downloaded."}</AlertDescription>
              {editing ? (
                <AlertActions>
                  <Button appearance="secondary" size="small" onClick={() => void downloadThemeFile(editing.session.now.theme).then((name) => notify(`${name} downloaded`))}>
                    Download theme file
                  </Button>
                </AlertActions>
              ) : null}
            </Alert>
          )}
          {notices.length > 0 ? (
            <Alert intent="warning" layout="banner" className="shrink-0" onDismiss={() => setNotices([])}>
              <AlertTitle>Opened with changes</AlertTitle>
              <AlertDescription className="max-h-control-lg overflow-y-auto">{advanced ? notices.map((d) => d.message).join(". ") : "Some parts of this theme could not be used exactly as they were. Turn on Advanced to read which."}</AlertDescription>
            </Alert>
          ) : null}
          {editing ? (
            <div className="flex min-h-0 flex-1">
              <aside aria-label="Theme settings" className={`flex shrink-0 flex-col border-e border-border bg-surface ${advanced ? "w-panel-pane" : "w-panel-sm"}`}>
                {advanced ? (
                  <AdvancedPanel
                    {...editing}
                    tab={tab}
                    onTab={(next) => {
                      setTab(next);
                      setToken(undefined);
                    }}
                    token={token}
                    onToken={(path) => {
                      setToken(path);
                      if (path) setTab("tokens");
                    }}
                  />
                ) : (
                  <ScrollArea className="min-h-0 flex-1" aria-label="Theme settings">
                    <div className="w-0 min-w-full px-inset-md py-inset-sm">
                      <BasicPanel {...editing} />
                    </div>
                  </ScrollArea>
                )}
                <Foot check={check!} onReadable={onReadable} onShow={() => (check!.parts.length === 0 ? (showAdvanced(true), setTab("checks")) : setDialog("checks"))} />
              </aside>
              <Stage session={editing.session} derived={editing.derived} advanced={advanced} onMode={(mode) => setSession((s) => s && { ...s, view: { ...s.view, mode } })} />
            </div>
          ) : (
            <Start
              kept={keptCards}
              loose={looseCards.map(({ saved }) => saved)}
              onLoose={(saved) => {
                const card = looseCards.find((item) => item.saved === saved);
                if (card) open(card.session);
              }}
              onDropLoose={(saved) => {
                const card = looseCards.find((item) => item.saved === saved);
                if (!card) return;
                setLoose((list) => list.filter((item) => item !== card.session));
                if (card.session === session) {
                  pending.current = false;
                  setSession(null);
                  onClosed?.();
                }
                notify(`${savedLabel(saved)} deleted`, { undo: () => setLoose((list) => [card.session, ...list]) });
              }}
              onPreset={(preset) => open(startPreset(preset, named()))}
              onKept={(saved) => open(openKept(saved))}
              onDuplicate={(saved) => {
                const list = latestLibrary();
                const label = freshLabel(`${savedLabel(saved)} copy`, named().themes.map(savedLabel));
                if (writeList(withSaved(list, { ...saved, label, theme: { ...saved.theme, name: slugOf(label) } }))) notify(`${label} made`);
                else notify("Unable to keep another theme in this browser", { type: "danger" });
              }}
              onDownload={(saved) => void downloadThemeFile(saved.theme).then((name) => notify(`${name} downloaded`))}
              onDelete={(saved) => {
                const list = latestLibrary();
                const name = themeName(saved.theme);
                const at = list.findIndex((item) => themeName(item.theme) === name);
                // As it is now: another tab may have changed it since this list was drawn.
                const gone = list[at] ?? saved;
                writeList(withoutSaved(list, name));
                if (session?.kept && themeName(session.kept.theme) === name) {
                  pending.current = false;
                  setSession(null);
                  onClosed?.();
                }
                notify(`${savedLabel(saved)} deleted`, {
                  undo: () => {
                    const now = [...latestLibrary()];
                    const label = freshLabel(savedLabel(gone), now.map(savedLabel));
                    now.splice(Math.max(0, at), 0, { ...gone, label, theme: { ...gone.theme, name: slugOf(label) } });
                    writeList(now);
                  },
                });
              }}
            />
          )}
        </div>
        {editing ? (
          <>
            <UseDialog open={dialog === "use"} onOpenChange={(next) => setDialog(next ? "use" : undefined)} theme={editing.session.now.theme} label={editing.session.now.label} view={editing.session.view} check={check!} advanced={advanced} onReadable={onReadable} />
            <ChecksDialog open={dialog === "checks"} onOpenChange={(next) => setDialog(next ? "checks" : undefined)} theme={editing.session.now.theme} derived={editing.derived} check={check!} onReadable={onReadable} />
          </>
        ) : null}
        <OpenDialog open={dialog === "open"} onOpenChange={(next) => setDialog(next ? "open" : undefined)} advanced={advanced} onOpened={onOpened} />
        <Toast toastManager={toasts} />
      </div>
    </NotifyContext>
  );
}

const Heading = ({ as: Tag, ...props }: { as: "h1" | "h2"; className?: string; children: React.ReactNode }) => <Tag {...props} />;

interface HeaderProps {
  readonly session: Session;
  readonly derived: Derived;
  readonly stores: boolean;
  readonly advanced: boolean;
  readonly heading: "h1" | "h2";
  readonly onAdvanced: (on: boolean) => void;
  readonly onStart: () => void;
  readonly onName: (text: string) => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onUse: () => void;
}

function Header({ session, stores, advanced, heading, onAdvanced, onStart, onName, onUndo, onRedo, onUse }: HeaderProps) {
  const [undoWhat, redoWhat] = [session.past.at(-1)?.what, session.future.at(-1)?.what];
  return (
    <header className="flex shrink-0 items-center gap-inline-md border-b border-border bg-surface px-inset-sm py-inset-xs">
      <Heading as={heading} className="sr-only">
        Theme Studio
      </Heading>
      <Button appearance="subtle" onClick={onStart}>
        <Icon icon={ChevronLeft} />
        Themes
      </Button>
      <NameField label={session.now.label} onName={onName} />
      <span className="flex shrink-0 items-center gap-inline-xs text-caption-1 text-fg-muted" aria-live="polite">
        {!stores ? (
          <>
            <Icon icon={Warning} filled tone="warning" />
            Not kept
          </>
        ) : isWorthKeeping(session) ? (
          <>
            <Icon icon={Checkmark} />
            Kept in this browser
          </>
        ) : null}
      </span>
      <div className="ms-auto flex shrink-0 items-center gap-inline-xs">
        <IconButton aria-label="Undo" aria-keyshortcuts="Control+Z Meta+Z" title={`Undo${undoWhat ? `: ${undoWhat}` : ""} (Ctrl+Z)`} disabled={!undoWhat} onClick={onUndo}>
          <Icon icon={ArrowUndo} />
        </IconButton>
        <IconButton aria-label="Redo" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z" title={`Redo${redoWhat ? `: ${redoWhat}` : ""} (Ctrl+Shift+Z)`} disabled={!redoWhat} onClick={onRedo}>
          <Icon icon={ArrowRedo} />
        </IconButton>
      </div>
      <label className="flex shrink-0 items-center gap-inline-sm text-body-1 text-fg">
        Advanced
        <Switch checked={advanced} onCheckedChange={onAdvanced} />
      </label>
      <Button appearance="primary" onClick={onUse}>
        Use this theme…
      </Button>
    </header>
  );
}

/** The theme's name, taken when a person leaves the field or presses Enter. */
function NameField({ label, onName }: { label: string; onName: (text: string) => void }) {
  const [draft, setDraft] = useState<string>();
  useEffect(() => setDraft(undefined), [label]);
  const take = () => {
    if (draft !== undefined) onName(draft);
    setDraft(undefined);
  };
  return (
    <Input
      aria-label="Theme name"
      title={label}
      className="min-w-0 shrink text-ellipsis"
      style={{ width: 232 }}
      value={draft ?? label}
      onValueChange={(text: string) => setDraft(text)}
      onBlur={take}
      onKeyDown={(event) => {
        if (event.key === "Enter") take();
        if (event.key === "Escape") setDraft(undefined);
      }}
    />
  );
}

/** The one check: can people read this theme? */
function Foot({ check, onReadable, onShow }: { check: Check; onReadable: () => void; onShow: () => void }) {
  return (
    <div data-check={check.ok ? "ok" : "fail"} className="flex shrink-0 flex-col gap-stack-sm border-t border-border px-inset-md py-inset-xs">
      <div role="status" className="flex items-start gap-inline-sm">
        <Icon icon={check.ok ? CheckmarkCircle : ErrorCircle} filled size="lg" tone={check.ok ? "success" : "danger"} />
        <span className="flex min-w-0 flex-col">
          <span className="text-body-1-strong text-fg">{check.title}</span>
          <span className="text-caption-1 text-fg-muted">{check.where}</span>
        </span>
      </div>
      {check.ok ? null : (
        <div className="flex gap-inline-sm">
          <Button appearance="secondary" size="small" onClick={onReadable}>
            Make readable
          </Button>
          <Button appearance="subtle" size="small" onClick={onShow}>
            Show
          </Button>
        </div>
      )}
    </div>
  );
}
