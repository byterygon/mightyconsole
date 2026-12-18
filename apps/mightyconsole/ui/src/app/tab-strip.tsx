// The title area's tab strip (DOC-21 §3.2.1, TSK-194): one flat strip in the order the person
// made, as a browser's. Each tab is its own tile with its tool's mark, its title and its status;
// the focused one is raised. Any tab moves anywhere (drag, Alt+Shift+Arrow); the tabs that do not
// fit go into "More tabs". Pinned tabs lead the strip and show only their mark (Open question 68
// (y)). A tab's menu (68 (o)): Duplicate, Pin, Reload, Copy link; Close, Close others, Close tabs to
// the right, Close tabs of its connection (pinned tabs stay); Reopen closed tab.
import { useRef, useState } from "react";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Spinner } from "@/components/ui/spinner";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { IconButton } from "@/components/ui/icon-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ArrowClockwise, ArrowCounterclockwise, Dismiss, Link, Pin, PinOff, Settings as SettingsIcon, TabAdd, TabDesktop, TabDesktopCopy, WindowNew } from "@/lib/icons";
import { toolById, toolIcon } from "@/tools/registry";
import type { LiveState, TabRecord, ToolModule } from "@/tools/types";
import { bindingOf } from "./shortcuts";
import { isNewTab, isSettingsTab, isShellTab } from "./tab-history";
import type { ConnState, MissingLink } from "./store";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";

export interface TabStripProps {
  tools: readonly ToolModule[];
  tabs: readonly TabRecord[];
  activeTab: string | null;
  live: Readonly<Record<string, LiveState | null>>;
  conns: Readonly<Record<string, ConnState>>;
  profileName: (profileId: string) => string;
  /** A tab's title at render, in the UI's language (the stored one by default). */
  titleOf?: (tab: TabRecord) => string;
  /** The missing-profile page's tab (DOC-21 §3.7), after the tabs. */
  missingLink: MissingLink | null;
  linkTab: string;
  onCloseLink: () => void;
  onClose: (id: string) => void;
  /** Closes several tabs; a tab holding state asks first (§3.2). */
  onCloseMany: (ids: string[]) => void;
  /** A tab moved to `index` in the strip. */
  onMoveTab: (id: string, index: number) => void;
  onCopyLink: (id: string) => void;
  /** Opens the tab's place in a new browser tab or window; none while windows share one tab set. */
  onOpenBrowserTab?: ((id: string) => void) | undefined;
  onDuplicate: (id: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onReload: (id: string) => void;
  /** Reopens the last closed tab; `null` when none is closed. */
  onReopen: (() => void) | null;
  /** The recently closed tabs, newest first, for the More tabs menu (Open question 68 (o)). */
  closed: readonly { id: string; title: string }[];
  /** Reopens a closed tab where it was. */
  onReopenTab: (id: string) => void;
  /** The + button: a New tab page at the end (Open question 68 (n)). */
  onNewTab: () => void;
  /** The focused tab clicked again: the tree shows its node again (DOC-21 §3.2.1). */
  onRevealAgain: () => void;
}

/**
 * A tab is a tile (Uy Son, 2026-11-30: tabs that read clearly): the others on the neutral fill, the
 * focused one raised on the surface with a border, a shadow and the accent bar.
 */
const TILE = "me-inline-xs rounded-md border border-transparent bg-neutral-subtle ps-inline-md text-fg data-active:border-border data-active:bg-surface data-active:shadow-raised";

export function TabStrip(props: TabStripProps) {
  const { tools, tabs, activeTab, live, conns } = props;
  const { t: ts } = useTranslation("shell");
  const titleOf = props.titleOf ?? ((t: TabRecord) => t.title);
  const background = ts(($) => $.strip.background);
  // The tab the context menu is for.
  const [menuFor, setMenuFor] = useState<string | null>(null);
  // The menu keeps its items while it closes.
  const lastMenu = useRef<string | null>(null);

  const tabState = (t: TabRecord) => {
    const conn = conns[t.profileId];
    const state = live[t.id];
    if (conn?.status === "connecting") return <Spinner size="sm" label={ts(($) => $.strip.connecting)} />;
    if (conn?.status === "failed") return <span role="img" aria-label={ts(($) => $.strip.error)} className="size-inline-md shrink-0 rounded-full bg-danger" />;
    // A tab that is not the active one holds its live view (DOC-21 §3.2, TSK-107): the dot stays and says so.
    if (state?.status === "live") return <span role="img" aria-label={t.id === activeTab ? ts(($) => $.strip.live) : background} title={t.id === activeTab ? ts(($) => $.strip.liveTitle) : background} className="size-inline-md shrink-0 rounded-full bg-success" />;
    return null;
  };
  // A tab's profile shows only where two tabs would read the same.
  const ambiguous = (t: TabRecord) => tabs.some((o) => o !== t && o.tool === t.tool && titleOf(o) === titleOf(t) && o.profileId !== t.profileId);
  const markOf = (toolId: string) => {
    const tool = toolById(tools, toolId);
    return tool ? <Icon icon={toolIcon(tool)} /> : undefined;
  };
  const tabMark = (t: TabRecord) => (isNewTab(t) ? <Icon icon={TabDesktop} /> : isSettingsTab(t) ? <Icon icon={SettingsIcon} /> : markOf(t.tool));

  const target = menuFor ?? lastMenu.current;
  const menuTab = target ? tabs.find((t) => t.id === target) : undefined;
  const menuAt = menuTab ? tabs.indexOf(menuTab) : -1;
  // Close others, to the right and of the connection leave pinned tabs (68 (y)).
  const others = menuTab ? tabs.filter((t) => t !== menuTab && !t.pinned) : [];
  const right = menuTab ? tabs.slice(menuAt + 1).filter((t) => !t.pinned) : [];
  // A New tab page or Settings names no connection, and Settings is one tab: no Duplicate, Copy link or Close tabs of it.
  const placeless = menuTab ? isShellTab(menuTab) : false;
  const sameConn = menuTab && !placeless ? tabs.filter((t) => !t.pinned && t.tool === menuTab.tool && t.profileId === menuTab.profileId) : [];

  return (
    <span className="flex min-w-0 items-center">
    <ContextMenu onOpenChange={(open) => !open && setMenuFor(null)}>
      <ContextMenuTrigger
        className="flex min-w-0"
        onContextMenuCapture={(e) => {
          const item = (e.target as HTMLElement).closest<HTMLElement>('[data-slot="tabs-item"]');
          const value = item?.dataset["value"] ?? null;
          if (!value || value === props.linkTab) {
            // Not on a tab: no menu.
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          lastMenu.current = value;
          setMenuFor(value);
        }}
      >
        <TabsList
          aria-label={ts(($) => $.strip.label)}
          moreLabel={ts(($) => $.strip.more)}
          moreFooter={
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>{ts(($) => $.strip.recentlyClosed)}</DropdownMenuLabel>
                {props.closed.length > 0 ? (
                  props.closed.slice(0, 5).map((c) => (
                    <DropdownMenuItem key={c.id} onClick={() => props.onReopenTab(c.id)}>
                      {c.title}
                    </DropdownMenuItem>
                  ))
                ) : (
                  <DropdownMenuItem disabled>{ts(($) => $.strip.noneClosed)}</DropdownMenuItem>
                )}
              </DropdownMenuGroup>
            </>
          }
          onReorder={(value, index) => {
            // The link tab, if any, comes last and does not move.
            if (tabs.some((t) => t.id === value)) props.onMoveTab(String(value), Math.min(index, tabs.length - 1));
          }}
          className="min-w-0 border-b-0"
        >
          {tabs.map((t) => (
            <TabsTrigger
              key={t.id}
              value={t.id}
              icon={tabMark(t)}
              // A pinned tab has no close button (68 (y)); its menu and Alt+Shift+W still close it.
              {...(t.pinned ? {} : { onClose: () => props.onClose(t.id) })}
              // More tabs never hides a pinned tab (68 (y)).
              keepVisible={t.pinned}
              onAuxClick={(e) => e.button === 1 && !t.pinned && props.onClose(t.id)}
              onClick={() => t.id === activeTab && props.onRevealAgain()}
              closeLabel={ts(($) => $.strip.closeTab)}
              title={t.profileId ? ts(($) => $.strip.tabTitle, { title: titleOf(t), profile: props.profileName(t.profileId) }) : titleOf(t)}
              data-tool={t.tool}
              data-pinned={t.pinned ? "" : undefined}
              className={cn(TILE, t.pinned && "pe-inline-md")}
            >
              <span className={cn("flex min-w-0 items-center gap-inline-sm", t.pinned && "sr-only")}>
                <span className="truncate">
                  {titleOf(t)}
                  {ambiguous(t) ? <span className="text-fg-subtle"> · {props.profileName(t.profileId)}</span> : null}
                </span>
                {tabState(t)}
              </span>
            </TabsTrigger>
          ))}
          {props.missingLink ? (
            <TabsTrigger value={props.linkTab} icon={markOf(props.missingLink.tool)} onClose={props.onCloseLink} closeLabel={ts(($) => $.strip.closeTab)} className={TILE}>
              <span className="truncate">{props.missingLink.title}</span>
            </TabsTrigger>
          ) : null}
        </TabsList>
      </ContextMenuTrigger>
      <ContextMenuContent aria-label={menuTab ? titleOf(menuTab) : ts(($) => $.strip.label)}>
        {menuTab ? (
          <>
            <ContextMenuItem disabled={placeless} onClick={() => props.onDuplicate(menuTab.id)}>
              <Icon icon={TabDesktopCopy} />
              {ts(($) => $.strip.duplicate)}
            </ContextMenuItem>
            <ContextMenuItem onClick={() => props.onPin(menuTab.id, !menuTab.pinned)}>
              <Icon icon={menuTab.pinned ? PinOff : Pin} />
              {menuTab.pinned ? ts(($) => $.strip.unpin) : ts(($) => $.strip.pin)}
            </ContextMenuItem>
            <ContextMenuItem onClick={() => props.onReload(menuTab.id)}>
              <Icon icon={ArrowClockwise} />
              {ts(($) => $.strip.reload)}
            </ContextMenuItem>
            <ContextMenuItem disabled={placeless} onClick={() => props.onCopyLink(menuTab.id)}>
              <Icon icon={Link} />
              {ts(($) => $.strip.copyLink)}
            </ContextMenuItem>
            {props.onOpenBrowserTab ? (
              <ContextMenuItem disabled={placeless} onClick={() => props.onOpenBrowserTab?.(menuTab.id)}>
                <Icon icon={WindowNew} />
                {ts(($) => $.strip.openBrowserTab)}
              </ContextMenuItem>
            ) : null}
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => props.onClose(menuTab.id)}>
              <Icon icon={Dismiss} />
              {ts(($) => $.strip.close)} <ContextMenuShortcut>{bindingOf("closeTab")}</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuItem disabled={others.length === 0} onClick={() => props.onCloseMany(others.map((t) => t.id))}>
              {ts(($) => $.strip.closeOthers)}
            </ContextMenuItem>
            <ContextMenuItem disabled={right.length === 0} onClick={() => props.onCloseMany(right.map((t) => t.id))}>
              {ts(($) => $.strip.closeRight)}
            </ContextMenuItem>
            <ContextMenuItem disabled={sameConn.length === 0} onClick={() => props.onCloseMany(sameConn.map((t) => t.id))}>
              {placeless ? ts(($) => $.strip.closeConnectionNone) : ts(($) => $.strip.closeConnection, { profile: props.profileName(menuTab.profileId), count: sameConn.length })}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem disabled={!props.onReopen} onClick={() => props.onReopen?.()}>
              <Icon icon={ArrowCounterclockwise} />
              {ts(($) => $.strip.reopen)}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
    <Tooltip>
      <TooltipTrigger render={<IconButton size="small" appearance="subtle" aria-label={ts(($) => $.strip.newTab)} aria-keyshortcuts={bindingOf("newTab")} onClick={props.onNewTab} className="shrink-0" />}>
        <Icon icon={TabAdd} />
      </TooltipTrigger>
      <TooltipContent>{ts(($) => $.withKey, { action: ts(($) => $.strip.newTab), key: bindingOf("newTab") })}</TooltipContent>
    </Tooltip>
    </span>
  );
}
