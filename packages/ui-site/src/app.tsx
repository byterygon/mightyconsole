// The site: one header, one search, one chosen theme, four parts. The address is the hash
// (`#/components/button/states`), so every page has a link that also works from a folder.
import { Button } from "@/components/button/button";
import { Icon } from "@/components/icon/icon";
import { Toast, createToastManager } from "@/components/toast/toast";
import { ChevronLeft } from "@/lib/icons";
import { PopupContainer } from "@/lib/theme-scope";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Header } from "./header.tsx";
import { BlockPage, BlocksPage } from "./pages/blocks.tsx";
import { ComponentPage } from "./pages/component.tsx";
import { ComponentsPage } from "./pages/components.tsx";
import { HomePage } from "./pages/home.tsx";
import { NotFoundPage } from "./pages/not-found.tsx";
import { RulesPage } from "./pages/rules.tsx";
import { SearchDialog } from "./search-dialog.tsx";
import type { Entry } from "./search.ts";
import { type Site, SiteContext, type SiteState, pathOf, replacePath, useHash } from "./site.ts";
import { Guard, STAGE_ATTRIBUTE } from "./stage.tsx";
import { Studio, type StudioState, isShareLink, readShareLink, safeStorage, stateHash } from "./studio-adapter.tsx";
import { type ChosenTheme, type Mode, choiceOf, densityOf, opensDark, pageCss, presetChoice, scopedCss } from "./theme.ts";

const STORAGE_KEY = "byterygon.ui-site.theme";
const FRAME_KEY = "byterygon.ui-site.frame";
const FRAME_ATTRIBUTE = "data-site-frame";

/** A `<style>` of the site in the head, written before the browser paints. */
function useHeadStyle(name: string, css: string) {
  useLayoutEffect(() => {
    let style = document.head.querySelector<HTMLStyleElement>(`style[data-site-style="${name}"]`);
    if (!style) {
      style = document.createElement("style");
      style.dataset["siteStyle"] = name;
      document.head.append(style);
    }
    style.textContent = css;
  }, [name, css]);
}

/** The theme of the last visit; the default one when nothing is kept or it cannot be read. */
export async function storedTheme(): Promise<StudioState | undefined> {
  try {
    const kept = safeStorage()?.getItem(STORAGE_KEY);
    return kept ? await readShareLink(kept) : undefined;
  } catch {
    return undefined;
  }
}

/** Light or dark of the frame at the last visit. */
function storedFrame(): Mode {
  try {
    return safeStorage()?.getItem(FRAME_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export interface AppProps {
  /** The state of a share link or of the last visit. */
  readonly initial?: StudioState | undefined;
}

export function App({ initial }: AppProps) {
  const hash = useHash();
  const path = pathOf(hash);
  const [state, setState] = useState<Omit<SiteState, "path">>(() => {
    const chosen = initial ? choiceOf(initial.theme) : presetChoice("default");
    return { chosen, mode: initial?.view.mode ?? "light", density: initial?.view.density ?? "comfortable", chrome: storedFrame(), example: "realistic", blockWidth: 0, longNames: false, group: "", query: "" };
  });
  const set = useCallback((change: Partial<SiteState>) => setState((now) => ({ ...now, ...change })), []);
  const { chosen, mode, density, chrome } = state;
  const studio = path.split("/")[1] === "themes";
  const [searching, setSearching] = useState(false);
  const [back, setBack] = useState<{ path: string; title: string } | null>(null);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const [toasts] = useState(() => createToastManager());
  const main = useRef<HTMLElement>(null);

  // The chosen theme is the page's, because a popup of an example is drawn at the end of <body>. The
  // frame keeps the default look and each stage takes the chosen one, both by their own attribute.
  useHeadStyle("page", useMemo(() => pageCss(chosen.theme), [chosen.theme]));
  useHeadStyle("stage", useMemo(() => scopedCss(chosen.theme, STAGE_ATTRIBUTE), [chosen.theme]));
  useHeadStyle("frame", useMemo(() => scopedCss(presetChoice("default").theme, FRAME_ATTRIBUTE), []));
  useLayoutEffect(() => {
    document.documentElement.dataset["theme"] = mode;
    document.documentElement.dataset["density"] = density;
  }, [mode, density]);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      void stateHash(chosen.theme, { mode, density }).then((kept) => {
        if (!current) return;
        try {
          safeStorage()?.setItem(STORAGE_KEY, kept);
        } catch {
          // Storage full or refused: the theme lasts as long as the page.
        }
      });
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [chosen.theme, mode, density]);

  useEffect(() => {
    try {
      safeStorage()?.setItem(FRAME_KEY, chrome);
    } catch {
      // As above.
    }
  }, [chrome]);

  // A share link of the Studio opens the Studio with its theme, also when pasted while the site is open.
  useEffect(() => {
    if (!isShareLink(hash)) return;
    void readShareLink(hash).then((shared) => {
      if (shared) set({ chosen: choiceOf(shared.theme), ...shared.view });
      else toasts.add({ title: "Unable to read this theme link. Copy it again from the Studio.", type: "danger", timeout: 0 });
      replacePath("/themes");
    });
  }, [hash, set, toasts]);

  const choose = (next: ChosenTheme) => {
    // Another theme opens in its own light or dark, and spacing.
    set({ chosen: next, mode: opensDark(next.theme) ? "dark" : chrome, density: densityOf(next.theme) });
  };
  const editTheme = () => {
    if (!studio) setBack({ path, title: main.current?.querySelector("h1")?.textContent ?? "the page" });
    location.hash = "/themes";
  };
  const take = (entry: Entry) => {
    setSearching(false);
    if (entry.preset !== undefined) {
      choose(presetChoice(entry.preset));
      toasts.add({ title: `${entry.title} is the theme now`, type: "success", timeout: 10_000 });
    } else if (entry.href !== undefined) location.hash = entry.href;
  };

  // Ctrl+K is the site's, also over an example that has it (CommandPalette).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setSearching(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // A person who goes to another page is taken to its heading, with the keyboard; a link to a section
  // or a rule goes there, any other link to the top. Back and Forward within a page keep its place: an
  // address the browser comes back to has the mark left in its history entry.
  const shown = useRef<string | null>(null);
  const [, part = "", name = "", section = ""] = path.split("/");
  useEffect(() => {
    if (isShareLink(hash)) return;
    if (!studio) setBack(null);
    const first = shown.current === null;
    const moved = !first && shown.current !== path;
    shown.current = path;
    const returned = (history.state as { seen?: boolean } | null)?.seen === true;
    if (!returned) history.replaceState({ seen: true }, "");
    const page = main.current;
    const title = page?.querySelector("h1")?.textContent;
    document.title = `${studio ? "Themes" : (title ?? "Byterygon UI")} · Byterygon UI`;
    const anchor = part === "components" && section ? `s-${section}` : part === "rules" && name.includes(".") ? `r-${name}` : "";
    const target = anchor ? document.getElementById(anchor) : null;
    target?.scrollIntoView?.();
    const scroller = page?.querySelector(".s-scroll");
    if (moved && !anchor && !returned && scroller) scroller.scrollTop = 0;
    page?.querySelector(".s-side [aria-current]")?.scrollIntoView?.({ block: "nearest" });
    if (!moved) return;
    const heading = target?.querySelector<HTMLElement>("h1, h2, h3") ?? page?.querySelector("h1") ?? page;
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [hash, path, part, name, section, studio]);

  const site: Site = { ...state, path, set, openSearch: () => setSearching(true), toast: (title) => void toasts.add({ title, type: "success", timeout: 10_000 }) };
  const frame = { [FRAME_ATTRIBUTE]: "", "data-theme": chrome, "data-density": "comfortable" };
  const full = part === "blocks" && section === "full";
  return (
    <SiteContext value={site}>
      <div className="site">
        <a
          className="s-skip"
          href="#main"
          {...frame}
          onClick={(event) => {
            event.preventDefault();
            const heading = main.current?.querySelector<HTMLElement>("h1") ?? main.current;
            if (heading) heading.tabIndex = -1;
            heading?.focus();
          }}
        >
          Skip to the page
        </a>
        <PopupContainer value={layer}>
          <div {...frame} className="flex-none" inert={full}>
            {/* Light or dark in the header is for the whole site; the Studio's samples have a switch of their own. */}
            <Header onChoose={choose} onEditTheme={editTheme} onChrome={(next: Mode) => set(studio ? { chrome: next } : { chrome: next, mode: next })} />
          </div>
        </PopupContainer>
        {studio ? (
          <main ref={main} id="main" className="s-body s-col">
            {back ? (
              <div className="s-back" {...frame}>
                <Button appearance="subtle" size="small" nativeButton={false} render={<a href={`#${back.path}`} />}>
                  <Icon icon={ChevronLeft} />
                  Back to {back.title}
                </Button>
                <span className="min-w-0 truncate text-caption-1 text-fg-muted">Components and Blocks show this theme while it is changed</span>
              </div>
            ) : null}
            <div className="s-studio" {...frame}>
              <PopupContainer value={layer}>
                <Guard what="part">
                  <Studio embedded theme={chosen.theme} view={{ mode, density }} onThemeChange={({ theme, view }) => set({ chosen: choiceOf(theme), ...view })} />
                </Guard>
              </PopupContainer>
            </div>
          </main>
        ) : (
          // A new page starts at its top; a section of the same page keeps it.
          <main ref={main} key={`${part}/${part === "rules" ? name.split(".")[0] : name}/${full}`} id="main" className="s-body" {...frame}>
            <CurrentPage part={part} name={name} full={full} path={path} />
          </main>
        )}
        <div ref={setLayer} className="s-layer" {...frame}>
          <PopupContainer value={layer}>
            <SearchDialog open={searching} onOpenChange={setSearching} onTake={take} />
            <Toast toastManager={toasts} />
          </PopupContainer>
        </div>
      </div>
    </SiteContext>
  );
}

function CurrentPage({ part, name, full, path }: { part: string; name: string; full: boolean; path: string }) {
  if (part === "") return <HomePage />;
  if (part === "components") return name ? <ComponentPage name={name} /> : <ComponentsPage />;
  if (part === "blocks") return name ? <BlockPage name={name} full={full} /> : <BlocksPage />;
  if (part === "rules") return <RulesPage id={name || undefined} />;
  return <NotFoundPage path={path} />;
}
