// The title area's tab strip (DOC-21 §3.2.1, TSK-194): one flat strip in the order the person
// made, as a browser's. Each tab is its own tile with its tool's mark, its title and its status;
// the focused one is raised. Any tab moves anywhere (drag, Alt+Shift+Arrow); the tabs that do not
// fit go into "More tabs". A context menu on a tab closes it and the tabs around it.
import { useRef, useState } from "react";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Icon } from "@/components/ui/icon";
import { Spinner } from "@/components/ui/spinner";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toolById, toolIcon } from "@/tools/registry";
import type { LiveState, TabRecord, ToolModule } from "@/tools/types";
import type { ConnState, MissingLink } from "./store";
import { useTranslation } from "react-i18next";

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

  const target = menuFor ?? lastMenu.current;
  const menuTab = target ? tabs.find((t) => t.id === target) : undefined;
  const menuAt = menuTab ? tabs.indexOf(menuTab) : -1;

  return (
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
              icon={markOf(t.tool)}
              onClose={() => props.onClose(t.id)}
              onAuxClick={(e) => e.button === 1 && props.onClose(t.id)}
              onClick={() => t.id === activeTab && props.onRevealAgain()}
              closeLabel={ts(($) => $.strip.closeTab)}
              title={ts(($) => $.strip.tabTitle, { title: titleOf(t), profile: props.profileName(t.profileId) })}
              data-tool={t.tool}
              className={TILE}
            >
              <span className="flex min-w-0 items-center gap-inline-sm">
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
            <ContextMenuItem onClick={() => props.onClose(menuTab.id)}>
              {ts(($) => $.strip.close)} <ContextMenuShortcut>Alt+Shift+W</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuItem disabled={tabs.length < 2} onClick={() => props.onCloseMany(tabs.filter((t) => t.id !== menuTab.id).map((t) => t.id))}>
              {ts(($) => $.strip.closeOthers)}
            </ContextMenuItem>
            <ContextMenuItem disabled={menuAt === tabs.length - 1} onClick={() => props.onCloseMany(tabs.slice(menuAt + 1).map((t) => t.id))}>
              {ts(($) => $.strip.closeRight)}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => props.onCopyLink(menuTab.id)}>{ts(($) => $.strip.copyLink)}</ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
