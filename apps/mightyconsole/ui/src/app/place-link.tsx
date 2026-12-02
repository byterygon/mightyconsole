// Links to places inside a tab (DOC-21 §3.2.1, Open question 68 (l)): a link to a place is a real
// `<a href>` with the place's URL, marked `data-place`, so the browser's own gestures keep working
// and a right-click finds it. The shell gives each tab a PlaceLinkContext (its URL scheme, where
// a place opens, Copy link) and one place menu over the tab's content; a link opens through
// openIntent like every other place.
import { type MouseEvent as ReactMouseEvent, type ReactNode, createContext, useContext, useState } from "react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { ContextMenuItem, ContextMenuShortcut } from "@/components/ui/context-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Link, Open, WindowNew } from "@/lib/icons";
import { MenuScopeContext, menuClasses, menuPopupStyle } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { useThemeScope } from "@/lib/theme-scope";
import { useTranslation } from "react-i18next";
import type { LinkEvent, TabPlace } from "@/tools/types";
import { type OpenIntent, openIntent } from "./open-intent";
import { isMac } from "./shortcuts";

/** What a tab's links need from the shell. */
export interface PlaceLinks {
  /** The place's URL, for an `<a href>`. */
  href(place: TabPlace): string;
  /** Opens the place where `intent` says. */
  open(place: TabPlace, intent: OpenIntent): void;
  /** Copies the place's link and says so. */
  copy(place: TabPlace): void;
  /** Whether Open in new browser tab is offered (not in memory mode, not before batch 4). */
  browser: boolean;
}

export const PlaceLinkContext = createContext<PlaceLinks | null>(null);

export const usePlaceLinks = (): PlaceLinks | null => useContext(PlaceLinkContext);

/** A place as a link's `data-place` holds it. */
export const placeData = (place: TabPlace & { tool?: string; profileId?: string }): string =>
  JSON.stringify({ kind: place.kind, params: place.params, title: place.title, ...(place.tool ? { tool: place.tool } : {}), ...(place.profileId ? { profileId: place.profileId } : {}) });

function placeOfElement(element: Element | null): TabPlace | null {
  const raw = element?.closest<HTMLElement>("[data-place]")?.dataset["place"];
  if (!raw) return null;
  try {
    const place = JSON.parse(raw) as Partial<TabPlace>;
    return typeof place.kind === "string" && typeof place.title === "string" && typeof place.params === "object" && place.params !== null ? (place as TabPlace) : null;
  } catch {
    return null;
  }
}

/**
 * The handlers of an element that opens `place` (a link, a row's name): a click opens it where
 * openIntent says, the middle button behind (never the browser's autoscroll or its own new tab).
 * Shift + click is left to the browser only when it may open a new browser tab.
 */
export function placeHandlers(links: PlaceLinks, place: TabPlace): Record<"onClick" | "onAuxClick" | "onMouseDown", (e: ReactMouseEvent) => void> {
  return {
    onClick: (e: ReactMouseEvent) => {
      const intent = openIntent(e);
      if (intent === "browser" && links.browser) return;
      e.preventDefault();
      links.open(place, intent);
    },
    onAuxClick: (e: ReactMouseEvent) => {
      if (e.button !== 1) return;
      e.preventDefault();
      links.open(place, "background");
    },
    onMouseDown: (e: ReactMouseEvent) => {
      if (e.button === 1) e.preventDefault();
    },
  };
}

/**
 * The props that make a Button a link to `place` (Workflows, Schedules, a row's name drawn as a
 * button): it renders an `<a href>` marked `data-place` and opens through openIntent. Outside the
 * shell (no PlaceLinkContext) it stays a button that calls `onOpen`.
 */
export function placeButton(links: PlaceLinks | null, place: TabPlace, onOpen: (event: LinkEvent) => void) {
  if (!links) {
    return {
      onClick: (e: ReactMouseEvent) => onOpen(e),
      onAuxClick: (e: ReactMouseEvent) => {
        if (e.button !== 1) return;
        e.preventDefault();
        onOpen(e);
      },
      onMouseDown: (e: ReactMouseEvent) => {
        if (e.button === 1) e.preventDefault();
      },
    };
  }
  // Base UI gives a non-native button role="button"; this one is a link.
  return { render: <a href={links.href(place)} data-place={placeData(place)} />, nativeButton: false, role: "link", ...placeHandlers(links, place) };
}

/**
 * The place menu over a tab's content: a right-click (or the menu key) on a link to a place offers
 * Open, Open in new tab, Open in new browser tab and Copy link. Anywhere else the browser's own
 * menu shows, so the content is not a ContextMenuTrigger (Base UI's trigger shuts the browser's
 * menu over its whole area): the menu opens by hand at the pointer, or under the link when the
 * menu key opened it. A menu of its own deeper in (a Workflows row's) takes the event first.
 */
export function PlaceMenu({ children, className }: { children: ReactNode; className?: string }) {
  const links = usePlaceLinks();
  const { t } = useTranslation("shell");
  const [menu, setMenu] = useState<{ place: TabPlace; x: number; y: number } | null>(null);
  const { ref: scopeRef, anchor, scope } = useThemeScope<Element>();
  if (!links) return <div className={className}>{children}</div>;
  const at = menu;
  const point = at ? { getBoundingClientRect: () => DOMRect.fromRect({ x: at.x, y: at.y, width: 0, height: 0 }) } : undefined;
  return (
    <div
      className={className}
      onContextMenu={(e) => {
        if (e.defaultPrevented) return;
        // On a link, or (the menu key) on a focused row: the row's first link.
        const target = e.target as Element;
        const element = target.closest?.("[data-place]") ?? (target instanceof HTMLTableRowElement ? target.querySelector("[data-place]") : null);
        const place = placeOfElement(element);
        // Not on a place: the browser's own menu, untouched.
        if (!element || !place) return;
        e.preventDefault();
        let { clientX: x, clientY: y } = e;
        if (x === 0 && y === 0) {
          const box = element.getBoundingClientRect();
          x = box.left;
          y = box.bottom;
        }
        scopeRef(element);
        setMenu({ place, x, y });
      }}
    >
      {children}
      <MenuScopeContext value={{ anchorRef: scopeRef, anchor, scope }}>
        <MenuPrimitive.Root open={menu !== null} onOpenChange={(open) => !open && setMenu(null)}>
          <MenuPrimitive.Portal>
            <MenuPrimitive.Positioner {...scope} anchor={point} side="bottom" align="start" data-slot="context-menu-positioner" className={cn(menuClasses.positioner)}>
              <MenuPrimitive.Popup data-slot="context-menu-content" aria-label={menu?.place.title ?? t(($) => $.place.menu)} style={menuPopupStyle} className={cn(menuClasses.popup)}>
                {menu ? <PlaceMenuItems links={links} place={menu.place} /> : null}
              </MenuPrimitive.Popup>
            </MenuPrimitive.Positioner>
          </MenuPrimitive.Portal>
        </MenuPrimitive.Root>
      </MenuScopeContext>
    </div>
  );
}

/**
 * The place items of a menu: Open, Open in new tab, Open in new browser tab and Copy link. The
 * place menu shows them; a menu of its own over a row (Workflows) starts with them.
 */
export function PlaceMenuItems({ links, place }: { links: PlaceLinks; place: TabPlace }) {
  const { t } = useTranslation("shell");
  const mod = isMac() ? "⌘" : "Ctrl";
  return (
    <>
      <ContextMenuItem onClick={() => links.open(place, "here")}>
        <span aria-hidden="true" className="size-icon-md shrink-0" />
        {t(($) => $.place.open)}
      </ContextMenuItem>
      <ContextMenuItem onClick={() => links.open(place, "background")}>
        <Icon icon={Open} />
        {t(($) => $.place.openNewTab)} <ContextMenuShortcut>{t(($) => $.place.modClick, { mod })}</ContextMenuShortcut>
      </ContextMenuItem>
      {links.browser ? (
        <ContextMenuItem onClick={() => links.open(place, "browser")}>
          <Icon icon={WindowNew} />
          {t(($) => $.place.openBrowserTab)} <ContextMenuShortcut>{t(($) => $.place.shiftClick)}</ContextMenuShortcut>
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem onClick={() => links.copy(place)}>
        <Icon icon={Link} />
        {t(($) => $.place.copyLink)}
      </ContextMenuItem>
    </>
  );
}

/**
 * The Open in new tab button at a row's end (Open question 68 (m)): shown while the pointer is on
 * the row, for the pointer only (tabIndex -1; the keyboard has Ctrl or Cmd + Enter and the menu
 * key on the row). A click opens the place in a new tab behind, with Shift in front.
 */
export function OpenInNewTabButton({ title, onOpen, className }: { title: string; onOpen: (intent: OpenIntent) => void; className?: string }) {
  const { t } = useTranslation("shell");
  const mod = isMac() ? "⌘" : "Ctrl";
  return (
    <IconButton
      size="small"
      appearance="subtle"
      tabIndex={-1}
      aria-label={t(($) => $.place.openNewTabOf, { title })}
      title={t(($) => $.place.openNewTabHint, { keys: t(($) => $.place.modClick, { mod }) })}
      className={cn("opacity-0 focus-visible:opacity-100 in-[tr:hover]:opacity-100 in-[[role=treeitem]:hover]:opacity-100", className)}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(e.shiftKey ? "front" : "background");
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <Icon icon={Open} />
    </IconButton>
  );
}

/** The row button for a place inside a tab: Open in new tab through the tab's links. */
export function PlaceRowButton({ place, className }: { place: TabPlace; className?: string }) {
  const links = usePlaceLinks();
  if (!links) return null;
  return <OpenInNewTabButton title={place.title} onOpen={(intent) => links.open(place, intent)} {...(className ? { className } : {})} />;
}
