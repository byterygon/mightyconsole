import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Badge } from "@/components/badge/badge";
import { Icon } from "@/components/icon/icon";
import { Sidebar, SidebarContent, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider } from "@/components/sidebar/sidebar";
import { StatusBar, StatusBarItem } from "@/components/status-bar/status-bar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/tabs/tabs";
import { cn } from "@/lib/cn";
import { Cube, Database, Document, Settings, Table, WindowConsole, type IconDefinition } from "@/lib/icons";
import { PopupContainer } from "@/lib/theme-scope";

// What the blocks share: the frame a block fills, and the shell of the sample app around a page
// (navigation, open tabs, status bar). A project that copies a block replaces the shell with its own.

/** An 80-character name with no spaces: the stress content of the guidelines' section 6. */
export const LONG_NAME = "orders-eu-west-1-production-replica-with-a-name-that-is-eighty-characters-long-1";

export type ServiceStatus = "Running" | "Degraded" | "Failed" | "Stopped";

/** The status colour of each word; colour never stands without the word. */
export const statusVariant = { Running: "success", Degraded: "warning", Failed: "danger", Stopped: "neutral" } as const satisfies Record<ServiceStatus, string>;

export interface BlockProps {
  /** Swaps in 80-character names, to see how the layout holds. Used only by the default sample data. */
  long?: boolean | undefined;
  /** Keeps menus, sheets and dialogs inside the block's own box and theme, for a preview in a larger page. */
  contained?: boolean | undefined;
  /** Extra classes on the block's root; it fills its container by default. */
  className?: string | undefined;
}

/** Below breakpoint.md (768 px) of its own width, whatever the window's, a block uses its narrow layout. */
const NARROW = 768;

const NarrowContext = createContext(false);

/** True while the block is narrow: the navigation is an icon rail and tables drop their least needed columns. */
export const useNarrow = () => useContext(NarrowContext);

/** The root of a block: fills its container, measures its own width, and holds its popups when `contained`. */
export function BlockFrame({ contained = false, className, children }: Omit<BlockProps, "long"> & { children: ReactNode }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (!root || typeof ResizeObserver === "undefined") return undefined;
    // The layout width: a preview scaled with a transform keeps the layout of its own size.
    const observer = new ResizeObserver(() => setNarrow(root.offsetWidth > 0 && root.offsetWidth < NARROW));
    observer.observe(root);
    return () => observer.disconnect();
  }, [root]);
  const frame = (
    <div ref={setRoot} data-slot="block" className={cn("relative h-full min-h-0 w-full min-w-0 overflow-hidden bg-canvas font-sans text-body-1 text-fg", contained && "isolate contain-layout", className)}>
      <NarrowContext value={narrow}>{children}</NarrowContext>
    </div>
  );
  return contained ? <PopupContainer value={root}>{frame}</PopupContainer> : frame;
}

const pages: { id: string; label: string; icon: IconDefinition }[] = [
  { id: "services", label: "Services", icon: Cube },
  { id: "orders", label: "Orders", icon: Table },
  { id: "databases", label: "Databases", icon: Database },
  { id: "logs", label: "Logs", icon: WindowConsole },
  { id: "reports", label: "Reports", icon: Document },
  { id: "settings", label: "Settings", icon: Settings },
];

export interface BlockShellProps {
  /** The page marked in the navigation: services, orders, databases, logs, reports or settings. */
  page: string;
  /** The open tabs, by title; the first one is shown. */
  tabs: readonly string[];
  /** Called with the id of the chosen page. */
  onNavigate?: ((page: string) => void) | undefined;
  /** Called with the title of the chosen tab. */
  onTabChange?: ((tab: string) => void) | undefined;
  /** Called with the title of the tab to close. */
  onTabClose?: ((tab: string) => void) | undefined;
  /** The content of the shown tab. */
  children: ReactNode;
}

/** The sample app around a page: navigation on the left, open tabs above, the status bar below. */
export function BlockShell({ page, tabs, onNavigate, onTabChange, onTabClose, children }: BlockShellProps) {
  const narrow = useNarrow();
  const current = tabs[0] ?? "";
  return (
    <SidebarProvider open={!narrow} hotkey={false}>
      <Sidebar aria-label="Sample app" collapsible="icon">
        <SidebarHeader>
          <div className={cn("flex h-control-md items-center gap-inline-sm", narrow ? "justify-center" : "px-inset-xs")}>
            <span aria-hidden="true" className="size-icon-lg shrink-0 rounded-sm bg-accent-solid" />
            {narrow ? null : <span className="truncate text-body-1-strong">Sample app</span>}
          </div>
        </SidebarHeader>
        <SidebarContent>
          <SidebarMenu>
            {pages.map(({ id, label, icon }) => (
              <SidebarMenuItem key={id}>
                <SidebarMenuButton icon={<Icon icon={icon} />} active={id === page} data-part={id === page ? "nav-active" : undefined} onClick={() => onNavigate?.(id)}>
                  {label}
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarContent>
      </Sidebar>
      <SidebarInset>
        <Tabs appearance="enclosed" size="small" value={current} onValueChange={(tab) => onTabChange?.(String(tab))} className="flex min-h-0 flex-1 flex-col">
          <TabsList aria-label="Open tabs">
            {tabs.map((tab, index) => (
              <TabsTrigger key={tab} value={tab} {...(index === 0 ? { onClose: () => onTabClose?.(tab) } : {})}>
                {tab}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value={current} className="flex min-h-0 flex-1 flex-col bg-layer">
            {children}
          </TabsContent>
        </Tabs>
        <StatusBar aria-label="Status">
          <StatusBarItem>
            <Badge appearance="dot" variant="success">
              Connected
            </Badge>
          </StatusBarItem>
          <StatusBarItem>eu-west-1</StatusBarItem>
        </StatusBar>
      </SidebarInset>
    </SidebarProvider>
  );
}
