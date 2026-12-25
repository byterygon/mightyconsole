// The sidebar (Mightyconsole spec §3.1): the selected tool's connection list, each profile a Tree
// root with a status glyph (disconnected, connecting, connected, reconnecting, failed) and, under
// a connected profile, the tool's resource tree. A filter box, a context menu (Connect,
// Disconnect, Open, Edit, Duplicate, Export, Delete, Copy id; a resource's own items, as a saved
// query's Rename and Delete, TSK-95) and the "No profile" state.
import { Fragment, type ReactNode, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ServicesContext } from "@/app/client";
import { Gated, type Refusal, deniedItem } from "@/app/access-ui";
import { NoticeContext } from "@/app/page";
import { pane } from "@/app/sharing";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger } from "@/components/ui/context-menu";
import { IconButton } from "@/components/ui/icon-button";
import { EmptyState, EmptyStateActions, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipShortcut, TooltipTrigger } from "@/components/ui/tooltip";
import { Tree, type TreeActionDetails, type TreeNode, type TreeSelectDetails } from "@/components/ui/tree";
import { Add, ArrowImport, Checkmark, CheckmarkCircle, Circle, Clock, ErrorCircle, Folder as FolderIcon, FolderOpen, Info, Person, Settings, Warning } from "@/lib/icons";
import type { Folder } from "@/gen/api";
import type { RecordState } from "@/profiles/migrate";
import type { ProfileRecord } from "@/profiles/record";
import { sourcesOf, toolIcon } from "@/tools/registry";
import type { ResourceAction, ResourceNode, ToolModule } from "@/tools/types";
import { useAccess } from "@/app/access-ui";
import { OwnerIcon } from "../workspaces/OwnerChoice";
import { MAX_FOLDERS, MAX_FOLDER_NAME, addFolder, fileProfile, folderNameProblem, paneSections, removeFolder, renameFolder, saveFolders, seedFolders, useFolders } from "../workspaces/folders";
import { type OwnerKey, creatableOwners, ownerKey, ownerLabel, workspaceNames, workspaceOf } from "../workspaces/owners";
import { isTenantAdmin, openWorkspaceSettings } from "../workspaces/WorkspaceSettingsDialog";
import { COLOR_CLASS } from "../dialogs/ProfileDialogs";
import { actionLabel, ariaBindingOf, bindingOf } from "../shortcuts";
import { describeError } from "../messages";
import { LoadingRows } from "../states";
import type { ConnState, Reveal, TreeExpanded } from "../store";
import { type Chosen, useArrange } from "./arrange";
import { ResourceActionDialog, useResourceActions } from "./ResourceActionDialog";
import { useTranslation } from "react-i18next";
import { browserTabsOn, type OpenIntent, openIntent } from "../open-intent";
import { OpenInNewTabButton, PlaceMenuItems } from "../place-link";
import { displayBinding, isMac, matchesBinding } from "../shortcuts";
import { connStatusText } from "../conn-status";

const GLYPH = {
  connected: { icon: CheckmarkCircle, filled: true, tone: "success" },
  failed: { icon: ErrorCircle, filled: true, tone: "danger" },
  reconnecting: { icon: Clock, filled: true, tone: "warning" },
  disconnected: { icon: Circle, filled: false, tone: "muted" },
} as const;

/** A profile's tool icon with its status glyph; the row also says the status in text. */
export function ProfileIcon({ tool, status, color }: { tool: ToolModule; status: ConnState["status"]; color?: string | undefined }) {
  const glyph = status === "connecting" ? null : GLYPH[status];
  const colorClass = color ? COLOR_CLASS[color] : undefined;
  // A tool's own mark is never recoloured (its owners' guidelines, marks/NOTICE.md): the profile
  // colour becomes a dot on its corner. A Fluent icon still takes the colour itself.
  return (
    <span data-status={status} className="relative me-inline-xs inline-flex">
      <Icon icon={toolIcon(tool)} {...(colorClass && !tool.mark ? { className: colorClass } : {})} />
      {colorClass && tool.mark ? <span aria-hidden="true" data-profile-color={color} className={`absolute inset-s-0 top-0 size-icon-xs -translate-x-1/3 -translate-y-1/3 rounded-full border-2 border-surface bg-current ${colorClass}`} /> : null}
      {glyph ? (
        <span className="absolute inset-e-0 bottom-0 flex translate-x-1/3 translate-y-1/3 rounded-full bg-surface">
          <Icon icon={glyph.icon} filled={glyph.filled} tone={glyph.tone} className="size-icon-xs!" />
        </span>
      ) : null}
    </span>
  );
}

/** Node ids: `p:<profileId>` for a profile, `p:<profileId>/<resource id>` below it. */
export const profileNodeId = (id: string) => `p:${id}`;

export function parseNode(id: string): { profileId: string; resource: string | null } | null {
  if (!id.startsWith("p:")) return null;
  const slash = id.indexOf("/");
  return slash < 0 ? { profileId: id.slice(2), resource: null } : { profileId: id.slice(2, slash), resource: id.slice(slash + 1) };
}

/** The tree nodes of a profile's resources; a node that opens a place gets the Open in new tab button. */
function resourceNodes(profileId: string, nodes: readonly ResourceNode[], rowButton?: (n: ResourceNode) => ReactNode, chosen?: Chosen | null): TreeNode[] {
  return nodes.map((n) => {
    const out: TreeNode = { id: `p:${profileId}/${n.id}`, label: n.label };
    if (n.icon !== undefined) out.icon = n.icon;
    if (n.meta !== undefined) out.meta = n.meta;
    if (n.metaShrinks) out.metaShrinks = true;
    if (n.keywords !== undefined) out.keywords = n.keywords;
    if (n.hasChildren) out.hasChildren = true;
    if (n.loading) out.loading = true;
    if (n.error !== undefined) out.error = n.error;
    if (n.open && rowButton) out.action = rowButton(n);
    if (n.item && chosen?.profileId === profileId) out.checked = chosen.items.has(n.item);
    if (n.children) out.children = resourceNodes(profileId, n.children, rowButton, chosen);
    return out;
  });
}

/** The tree ids of the resource nodes that open the first time they show. */
function openedIds(profileId: string, nodes: readonly ResourceNode[]): string[] {
  return nodes.flatMap((n) => [...(n.expanded ? [`p:${profileId}/${n.id}`] : []), ...(n.children ? openedIds(profileId, n.children) : [])]);
}

const NO_SUBSCRIBE = () => () => undefined;
const NO_VERSION = () => 0;

/** Finds the resource node a tree id names. */
export function findResource(nodes: readonly ResourceNode[], id: string): ResourceNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const inner = n.children ? findResource(n.children, id) : undefined;
    if (inner) return inner;
  }
  return undefined;
}

export interface ConnectionListProps {
  tool: ToolModule;
  profiles: readonly ProfileRecord[] | null;
  recordStates: Record<string, RecordState>;
  conns: Record<string, ConnState>;
  selected: string | null;
  onSelect: (nodeId: string) => void;
  onConnect: (profileId: string) => Promise<boolean>;
  onDisconnect: (profileId: string) => void;
  /**
   * Opens a resource (DOC-21 §3.2.1, Open question 68 (e)): a click, Space, Enter or a double click
   * in the tab one is in, as a browser does; Ctrl/Cmd + click in a new tab (behind, or in front with
   * Shift), Shift + click in a new browser tab (openIntent).
   */
  onOpenResource: (profileId: string, node: ResourceNode, intent?: OpenIntent) => void;
  /** Copies the link of a resource's place. */
  onCopyLink?: (profileId: string, node: ResourceNode) => void;
  onAdd: () => void;
  /** Adds one of the tool's sources (a map source). */
  onAddSource?: () => void;
  onImport: () => void;
  /** Why the person cannot create a profile (TSK-173): Add connection, Import and Duplicate stay, off, and say why. */
  addRefusal?: Refusal | null;
  importRefusal?: Refusal | null;
  duplicateRefusal?: Refusal | null;
  onEdit: (profileId: string) => void;
  onDuplicate: (profileId: string) => void;
  onExport: (profileId: string) => void;
  onDelete: (profileId: string) => void;
  /** Changes a profile (a resource's menu item, as a saved query's Rename). */
  onUpdateProfile: (profileId: string, change: (record: ProfileRecord) => ProfileRecord) => Promise<void>;
  /** The expanded nodes per profile: the store's (DOC-21 §3.2.1). */
  expanded?: TreeExpanded;
  onExpandedChange?: (profileId: string, ids: string[]) => void;
  /** The focused tab's node to show (DOC-21 §3.2.1), and where the tree reports what it selected. */
  reveal?: Reveal | null;
  onRevealed?: (seq: number, nodeId: string, done: boolean) => void;
  /** Move to…: the connection changes owner (DOC-27 §3.4). */
  onMoveOwner?: (profileId: string) => void;
  /** Add connection to a section's owner (a workspace's menu, mockup sb-folder-menu). */
  onAddTo?: (owner: OwnerKey) => void;
}

/** The node of the tool's sources (its map sources), the last of the pane. */
const SOURCES = "sources";
/** A section's node id: `s:<owner key>`. */
export const sectionNodeId = (key: OwnerKey) => `s:${key}`;
/** A folder's node id: `f:<section>|<name>` (names are unique in a tool's section). */
export const folderNodeId = (f: Folder) => `f:${f.section}|${f.name}`;

/** The node a drag is over: a connection (`p:`), a folder (`f:`) or a section (`s:`). */
function dragNode(el: Element | null): string | null {
  const row = el?.closest?.("[role=treeitem]");
  if (!row) return null;
  const profile = row.querySelector("[data-profile-id]")?.getAttribute("data-profile-id");
  if (profile) return profileNodeId(profile);
  return row.querySelector("[data-folder-node]")?.getAttribute("data-folder-node") ?? row.querySelector("[data-section-node]")?.getAttribute("data-section-node") ?? null;
}

/**
 * A section header's end (mockup sb-sections): how many connections, the gear for a workspace's
 * admins (an info button for people with only an assignment), and New folder. Pointer only: the
 * section's context menu has the same items for the keyboard.
 */
function SectionMeta({ section, count, names, onNewFolder }: { section: OwnerKey; count: number; names: ReadonlyMap<string, string>; onNewFolder: () => void }) {
  const { t } = useTranslation("workspaces");
  const { me } = useAccess();
  const ws = workspaceOf(section);
  const runs = ws !== null && (me?.workspaces.some((w) => w.id === ws && w.admin) === true || isTenantAdmin(me));
  const name = ownerLabel(section, names);
  return (
    <span className="flex items-center gap-inline-xs" data-section-node={sectionNodeId(section)}>
      <span className="text-caption-1 text-fg-muted">{count}</span>
      {ws ? (
        <IconButton
          tabIndex={-1}
          size="small"
          appearance="subtle"
          aria-label={runs ? t(($) => $.sidebar.settingsOf, { name }) : t(($) => $.sidebar.aboutOf, { name })}
          title={runs ? t(($) => $.sidebar.settings) : t(($) => $.sidebar.readOnly)}
          onClick={(e) => {
            e.stopPropagation();
            openWorkspaceSettings(ws);
          }}
        >
          <Icon icon={runs ? Settings : Info} />
        </IconButton>
      ) : null}
      <IconButton
        tabIndex={-1}
        size="small"
        appearance="subtle"
        aria-label={t(($) => $.folders.newIn, { section: name })}
        title={t(($) => $.folders.newHint)}
        onClick={(e) => {
          e.stopPropagation();
          onNewFolder();
        }}
      >
        <Icon icon={FolderIcon} />
      </IconButton>
    </span>
  );
}

/** The ids from a top node down to `id`, or null when the tree does not draw it. */
function pathTo(nodes: readonly TreeNode[], id: string): string[] | null {
  for (const n of nodes) {
    if (n.id === id) return [n.id];
    const inner = n.children ? pathTo(n.children, id) : null;
    if (inner) return [n.id, ...inner];
  }
  return null;
}

export function ConnectionList(props: ConnectionListProps) {
  const { t: ts } = useTranslation("shell");
  const { tool, profiles, conns, selected } = props;
  const [filter, setFilter] = useState("");
  // The expanded nodes of this tool's profiles live in the store, per profile (DOC-21 §3.2.1).
  // Without a store (a test of the list alone) the list keeps them itself.
  const [own, setOwn] = useState<TreeExpanded>({});
  const store = props.expanded ?? own;
  const onExpandedChange = props.onExpandedChange ?? ((id: string, ids: string[]) => setOwn((o) => ({ ...o, [id]: ids })));
  // Sections (Personal, each workspace, Shared) and the person's folders (DOC-27 §3.7). With one
  // section and no folder the pane stays a flat list, as before.
  const { me } = useAccess();
  const folders = useFolders();
  useEffect(() => {
    if (me) seedFolders(me.user, me.folders);
  }, [me]);
  const names = useMemo(() => workspaceNames(me), [me]);
  const visible = useMemo(() => pane(profiles ?? []).filter((p) => !sourcesOf(tool, p)), [profiles, tool]);
  const sources = useMemo(() => pane(profiles ?? []).filter((p) => sourcesOf(tool, p)), [profiles, tool]);
  const sections = useMemo(() => paneSections(visible, folders, tool.id, (key) => ownerLabel(key, names)), [visible, folders, tool.id, names]);
  const grouped = sections.length > 1 || sections.some((s) => workspaceOf(s.key) !== null || s.folders.length > 0);
  const hasSources = sources.length > 0;
  const groupIds = useMemo(
    () => [...(grouped ? sections.flatMap((s) => [sectionNodeId(s.key), ...s.folders.map((f) => folderNodeId(f.folder))]) : []), ...(hasSources ? [SOURCES] : [])],
    [grouped, sections, hasSources],
  );
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const { t } = useTranslation("workspaces");
  const services = useContext(ServicesContext);
  const notify = useContext(NoticeContext);
  // A folder change the server refused, or a drop it would refuse: said under the filter.
  const [notice, setNotice] = useState<string | null>(null);
  const [folderAsk, setFolderAsk] = useState<ResourceAction | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const dragged = useRef<string | null>(null);
  const saveList = (next: readonly Folder[]) => saveFolders(services?.client ?? null, next);
  const problemText = (problem: ReturnType<typeof folderNameProblem>): string | null => {
    switch (problem) {
      case "empty":
        return t(($) => $.folders.nameEmpty);
      case "long":
        return t(($) => $.folders.nameLong, { max: MAX_FOLDER_NAME });
      case "taken":
        return t(($) => $.folders.nameTaken);
      case "full":
        return t(($) => $.folders.full, { max: MAX_FOLDERS });
      default:
        return null;
    }
  };
  /** New folder in `section` (with a connection filed in it at once, from its menu). */
  const askFolder = (section: OwnerKey, profileId?: string) =>
    setFolderAsk({
      label: t(($) => $.folders.new),
      prompt: { title: t(($) => $.folders.newIn, { section: ownerLabel(section, names) }), label: t(($) => $.folders.name), value: "", submit: t(($) => $.folders.create), validate: (v) => problemText(folderNameProblem(folders, tool.id, section, v)) },
      run: ({ value }) => saveList(addFolder(folders, tool.id, section, value, profileId ? [profileId] : [])),
    });
  /** Files a connection in a folder (or out of every folder); a folder of another section refuses (mockup decision 12). */
  const file = (profileId: string, folder: Folder | null) => {
    setNotice(null);
    const p = visible.find((x) => x.id === profileId);
    if (folder && p && ownerKey(p.owner) !== folder.section) return setNotice(t(($) => $.folders.otherSection, { name: p.name, folder: folder.name }));
    void saveList(fileProfile(folders, profileId, folder)).catch(() => setNotice(t(($) => $.folders.notSaved)));
  };
  const expanded = useMemo(() => [...groupIds.filter((id) => !collapsed.has(id)), ...(profiles ?? []).flatMap((p) => store[p.id] ?? [])], [groupIds, collapsed, profiles, store]);
  const latest = useRef({ expanded, profiles, onExpandedChange, groupIds });
  latest.current = { expanded, profiles, onExpandedChange, groupIds };
  const setExpanded = (next: string[] | ((current: string[]) => string[])) => {
    const now = latest.current;
    const ids = typeof next === "function" ? next(now.expanded) : next;
    // Two changes in one commit (a node's first showing and the profile a double click opened) build
    // on each other, as a state updater's would: the next one starts from this one, not the render's.
    now.expanded = ids;
    const open = new Set(ids);
    if (now.groupIds.some((id) => open.has(id) === collapsed.has(id))) setCollapsed(new Set(now.groupIds.filter((id) => !open.has(id))));
    for (const p of now.profiles ?? []) now.onExpandedChange(p.id, ids.filter((id) => parseNode(id)?.profileId === p.id));
  };
  // The tool's tree data (counts, namespaces), loaded for each connected profile; a change redraws the tree.
  const dataVersion = useSyncExternalStore(tool.sidebarData?.subscribe ?? NO_SUBSCRIBE, tool.sidebarData?.version ?? NO_VERSION);
  useEffect(() => {
    if (!tool.sidebarData || !services) return;
    for (const p of profiles ?? []) {
      const c = conns[p.id];
      if (c?.status === "connected" && c.connId) tool.sidebarData.load({ profile: p, connId: c.connId, client: services.client });
    }
  }, [tool, profiles, conns, services]);
  const openRef = useRef(props.onOpenResource);
  openRef.current = props.onOpenResource;
  const addSource = useRef(props.onAddSource);
  addSource.current = props.onAddSource;
  /** The resource a tree id names, under its connected profile. */
  const contextOf = (profileId: string) => {
    const p = profiles?.find((x) => x.id === profileId);
    const connId = p ? conns[p.id]?.connId : null;
    return p && connId ? { profile: p, connId } : undefined;
  };
  const rowOf = (id: string) => {
    const parsed = parseNode(id);
    const context = parsed?.resource ? contextOf(parsed.profileId) : undefined;
    const node = context ? findResource(tool.sidebarTree(context), parsed!.resource!) : undefined;
    return context && node ? { ...context, node } : undefined;
  };
  const { pick: pickFor, asked } = useResourceActions(props);
  const arrange = useArrange({ tool, contextOf, rowOf, pick: pickFor });
  const chosen = arrange.chosen;
  const chosenKey = chosen ? [chosen.profileId, ...chosen.items].join(" ") : "";
  /** How the last row was selected: a double click comes after two clicks. */
  const pressed = useRef<TreeSelectDetails["reason"] | null>(null);
  // The tool looks inside things for what is typed (a request's body), a moment after the typing.
  const { search } = tool;
  const connIds = search ? (profiles ?? []).flatMap((p) => conns[p.id]?.connId ?? []).join(" ") : "";
  useEffect(() => {
    if (!search || connIds === "") return;
    const timer = setTimeout(() => {
      search.run(connIds.split(" "), filter).catch((e: unknown) => setNotice(ts(($) => $.sidebar.notSearched, { why: describeError(e).title })));
    }, filter === "" ? 0 : 250);
    return () => clearTimeout(timer);
  }, [search, connIds, filter, ts]);
  // What a search says beside a name takes the row's button's place.
  const roomy = !(search && filter !== "");
  const nodes = useMemo<TreeNode[]>(() => {
    const profileNode = (p: ProfileRecord): TreeNode => {
        const conn = conns[p.id] ?? { status: "disconnected" as const, connId: null };
        const state = props.recordStates[p.id];
        const node: TreeNode = {
          id: profileNodeId(p.id),
          label: p.name,
          icon: <ProfileIcon tool={tool} status={conn.status} color={p.color} />,
          meta: (
            // The stored profile's id (the Temporal codec endpoint's path names it).
            <span className="flex items-center gap-inline-sm" data-profile-id={p.id}>
              <span className="sr-only">{connStatusText(ts, conn.status)}</span>
              {grouped ? null : p.owner?.kind === "shared" ? (
                <Badge appearance="tint" variant="neutral" size="sm" title={ts(($) => $.connections.sharedTitle)}>
                  {ts(($) => $.connections.shared)}
                </Badge>
              ) : (
                <span title={ts(($) => $.connections.personalTitle)} data-owner="personal">
                  <Icon icon={Person} label={ts(($) => $.connections.personal)} className="text-fg-muted" />
                </span>
              )}
              {conn.status === "connecting" ? <Spinner size="sm" label={ts(($) => $.strip.connecting)} /> : null}
              {(tool.profileBadges?.(p) ?? []).map((badge) => (
                <Badge key={badge.label} appearance="tint" variant={badge.tone} size="sm" {...(badge.hint ? { title: badge.hint } : {})}>
                  {badge.label}
                </Badge>
              ))}
              {state?.kind === "newer" ? (
                <span className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
                  <Icon icon={Warning} tone="warning" /> {ts(($) => $.connections.newer)}
                </span>
              ) : null}
            </span>
          ),
          hasChildren: true,
        };
        if (conn.status === "connected" && conn.connId) {
          // The button reads the latest handler through a ref, so the nodes do not change with it.
          const rowButton = (n: ResourceNode) => <OpenInNewTabButton title={n.label} className="opacity-100" onOpen={(intent) => openRef.current(p.id, n, intent)} />;
          node.children = resourceNodes(p.id, tool.sidebarTree({ profile: p, connId: conn.connId }), roomy ? rowButton : undefined, chosen);
        }
        if (conn.status === "failed" && conn.error) node.error = conn.error.title;
        return node;
    };
    // A source is not a connection: no status, nothing under it, and it opens as its form.
    const sourceNode = (p: ProfileRecord): TreeNode => ({
      id: profileNodeId(p.id),
      label: p.name,
      icon: <Icon icon={tool.sources!.icon} {...(p.color ? { className: COLOR_CLASS[p.color] } : {})} />,
      meta: (
        <span className="flex items-center gap-inline-sm">
          <span className="text-caption-1 text-fg-muted">{ownerLabel(ownerKey(p.owner), names)}</span>
          {(tool.profileBadges?.(p) ?? []).map((badge) => (
            <Badge key={badge.label} appearance="tint" variant={badge.tone} size="sm" {...(badge.hint ? { title: badge.hint } : {})}>
              {badge.label}
            </Badge>
          ))}
        </span>
      ),
    });
    const last: TreeNode[] = tool.sources && (hasSources || props.onAddSource)
      ? [
          {
            id: SOURCES,
            label: tool.sources.group,
            icon: <Icon icon={tool.sources.icon} tone="muted" />,
            meta: (
              <span className="flex items-center gap-inline-xs">
                <span className="text-caption-1 text-fg-muted">{sources.length}</span>
                {props.addRefusal ? null : (
                  // Pointer only: the group's context menu has it for the keyboard.
                  <IconButton
                    tabIndex={-1}
                    size="small"
                    appearance="subtle"
                    aria-label={tool.sources.add}
                    title={tool.sources.add}
                    onClick={(e) => {
                      e.stopPropagation();
                      addSource.current?.();
                    }}
                  >
                    <Icon icon={Add} />
                  </IconButton>
                )}
              </span>
            ),
            ...(hasSources ? { hasChildren: true, children: sources.map(sourceNode) } : {}),
          },
        ]
      : [];
    if (!grouped) return [...visible.map(profileNode), ...last];
    return [...sections.map((s): TreeNode => {
      const count = s.loose.length + s.folders.reduce((n, f) => n + f.profiles.length, 0);
      return {
        id: sectionNodeId(s.key),
        label: ownerLabel(s.key, names),
        icon: <OwnerIcon owner={s.key} />,
        meta: <SectionMeta section={s.key} count={count} names={names} onNewFolder={() => askFolder(s.key)} />,
        hasChildren: true,
        children: [
          ...s.folders.map(({ folder, profiles: inside }): TreeNode => {
            const id = folderNodeId(folder);
            return {
              id,
              label: folder.name,
              icon: <Icon icon={collapsed.has(id) ? FolderIcon : FolderOpen} tone="muted" />,
              meta: (
                <span className="text-caption-1 text-fg-muted" data-folder-node={id}>
                  {dropTarget === id ? t(($) => $.folders.dropHere) : inside.length}
                </span>
              ),
              hasChildren: true,
              children: inside.map(profileNode),
            };
          }),
          ...s.loose.map(profileNode),
        ],
      };
    }), ...last];
    // dataVersion: the tool's tree data changed; ts: the language (the tree's words and labels).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- askFolder is rebuilt each render and reads only state
  }, [visible, sources, sections, grouped, collapsed, dropTarget, names, conns, tool, props.recordStates, props.addRefusal, dataVersion, chosenKey, roomy, ts, t]);
  // Nodes that open the first time they show (the namespace a Temporal profile names).
  const opened = useRef(new Set<string>());
  useEffect(() => {
    const fresh: string[] = [];
    for (const p of profiles ?? []) {
      const c = conns[p.id];
      if (c?.status !== "connected" || !c.connId) continue;
      for (const id of openedIds(p.id, tool.sidebarTree({ profile: p, connId: c.connId }))) if (!opened.current.has(id)) fresh.push(id);
    }
    if (fresh.length === 0) return;
    for (const id of fresh) opened.current.add(id);
    setExpanded((e) => [...new Set([...e, ...fresh])]);
  }, [nodes, profiles, conns, tool]);
  const selectedProfile = selected ? parseNode(selected) : null;
  const profile = selectedProfile ? profiles?.find((p) => p.id === selectedProfile.profileId) : undefined;
  const isSource = sourcesOf(tool, profile) !== undefined;
  const status = profile ? (conns[profile.id]?.status ?? "disconnected") : undefined;
  // A section's or a folder's own menu (mockup sb-folder-menu).
  const allFolders = sections.flatMap((s) => s.folders.map((f) => f.folder));
  const folderById = (id: string) => allFolders.find((f) => folderNodeId(f) === id);
  const selectedSection = grouped && selected?.startsWith("s:") ? selected.slice(2) : null;
  const selectedWorkspace = selectedSection ? workspaceOf(selectedSection) : null;
  const selectedFolder = selected?.startsWith("f:") ? folderById(selected) : undefined;
  const creatable = creatableOwners(me);
  // Move to folder: the folders of the connection's own section.
  const profileFolders = profile ? (sections.find((s) => s.key === ownerKey(profile.owner))?.folders.map((f) => f.folder) ?? []) : [];
  const profileFolder = profile ? profileFolders.find((f) => f.profiles.includes(profile.id)) : undefined;
  // The selected resource's own menu items, and the one asking its question.
  const selectedConn = profile ? conns[profile.id] : undefined;
  const selectedResource = profile && selectedProfile?.resource && selectedConn?.status === "connected" && selectedConn.connId ? findResource(tool.sidebarTree({ profile, connId: selectedConn.connId }), selectedProfile.resource) : undefined;
  const placeNode = selectedResource?.open ? selectedResource : undefined;
  // On a chosen row the menu is about all the chosen ones.
  const forChosen = selectedResource?.item !== undefined && arrange.chosen?.profileId === profile?.id && arrange.chosen?.items.has(selectedResource.item) === true;
  const resourceActions = forChosen ? arrange.actions : (selectedResource?.actions ?? []);
  const ownMenu = selectedResource?.ownMenu === true;
  const pick = (item: ResourceAction) => profile && pickFor(profile.id, item);

  const expandProfile = (id: string) => setExpanded((e) => (e.includes(id) ? e : [...e, id]));
  // Profiles the person opened while they were not connected: they open once connected, also when
  // the connect that did it came later (after trusting a host key, a Retry).
  const wanted = useRef(new Set<string>());
  useEffect(() => {
    for (const id of wanted.current) {
      const parsed = parseNode(id);
      const status = parsed ? conns[parsed.profileId]?.status : undefined;
      if (status === "connected") {
        wanted.current.delete(id);
        expandProfile(id);
      } else if (status === undefined || status === "disconnected") wanted.current.delete(id);
    }
  }, [conns]);
  const expand = (next: string[], node: TreeNode, isExpanded: boolean) => {
    setExpanded(next);
    const parsed = parseNode(node.id);
    if (!isExpanded || !parsed || parsed.resource !== null) return;
    if ((conns[parsed.profileId]?.status ?? "disconnected") === "disconnected") void props.onConnect(parsed.profileId);
  };
  // A resource whose children load when it opens (a table's columns), open now or from before.
  useEffect(() => {
    for (const p of profiles ?? []) {
      const connId = conns[p.id]?.connId;
      const open = expanded.flatMap((id) => (parseNode(id)?.profileId === p.id ? [parseNode(id)!.resource] : [])).filter((r) => r !== null);
      if (!connId || open.length === 0) continue;
      const tree = tool.sidebarTree({ profile: p, connId });
      for (const r of open) findResource(tree, r)?.load?.();
    }
  }, [expanded, profiles, conns, tool, dataVersion]);
  const action = (node: TreeNode, details?: TreeActionDetails) => {
    const parsed = parseNode(node.id);
    if (!parsed) return;
    const p = profiles?.find((x) => x.id === parsed.profileId);
    if (!p) return;
    if (sourcesOf(tool, p)) return props.onEdit(p.id);
    if (parsed.resource === null) {
      if ((conns[p.id]?.status ?? "disconnected") === "connected") expandProfile(node.id);
      else {
        wanted.current.add(node.id);
        void props.onConnect(p.id).then((ok) => ok && expandProfile(node.id));
      }
      return;
    }
    const conn = conns[p.id];
    if (!conn?.connId) return;
    const resource = findResource(tool.sidebarTree({ profile: p, connId: conn.connId }), parsed.resource);
    // While rows are chosen a double click is two ticks; Enter still opens.
    if (resource?.item && arrange.chosen && pressed.current === "click") return;
    if (resource?.open) props.onOpenResource(p.id, resource, openIntent(details?.modifiers));
  };

  // The focused tab's node (DOC-21 §3.2.1): its deepest node the tree draws is selected and scrolled
  // to, without focus; the tab's own node once it shows (a list still loading).
  const [scrollTo, setScrollTo] = useState<{ id: string; seq: number } | null>(null);
  const reveal = props.reveal ?? null;
  useEffect(() => {
    if (!reveal || !profiles?.some((p) => p.id === reveal.profileId)) return;
    const target = reveal.path[reveal.path.length - 1]!;
    const found = pathTo(nodes, target);
    if (found) {
      const missing = found.slice(0, -1).filter((id) => !expanded.includes(id));
      if (missing.length > 0) setExpanded((e) => [...e, ...missing]);
      setScrollTo({ id: target, seq: reveal.seq * 2 + 1 });
      props.onRevealed?.(reveal.seq, target, true);
      return;
    }
    const nearest = [...reveal.path].reverse().find((id) => pathTo(nodes, id) !== null);
    if (!nearest || nearest === selected) return;
    setScrollTo({ id: nearest, seq: reveal.seq * 2 });
    props.onRevealed?.(reveal.seq, nearest, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs for a new reveal and when the tree's nodes change
  }, [reveal, nodes]);

  // A click or Space on a resource opens it in the tab one is in; Ctrl or Cmd + click in a new tab.
  const open = (id: string, details: TreeSelectDetails) => {
    if (details.reason !== "click" && details.reason !== "space") return;
    const parsed = parseNode(id);
    if (!parsed || parsed.resource === null) return;
    const p = profiles?.find((x) => x.id === parsed.profileId);
    const conn = p ? conns[p.id] : undefined;
    if (!p || !conn?.connId) return;
    const resource = findResource(tool.sidebarTree({ profile: p, connId: conn.connId }), parsed.resource);
    if (!resource?.open) return;
    props.onOpenResource(p.id, resource, openIntent(details.modifiers));
  };

  if (profiles === null) return <LoadingRows label={ts(($) => $.connections.loading)} />;
  if (profiles.length === 0) {
    return (
      <EmptyState className="px-inset-md py-inset-xl">
        <EmptyStateIcon>
          <Icon icon={toolIcon(tool)} />
        </EmptyStateIcon>
        <EmptyStateTitle render={<p />} className="text-body-1-strong">
          {ts(($) => $.connections.none, { tool: tool.label })}
        </EmptyStateTitle>
        <EmptyStateDescription className="text-caption-1">
          {ts(($) => $.connections.kept)}
        </EmptyStateDescription>
        <EmptyStateActions>
          {/* No key hint drawn by the button (DOC-21 §3.4): the binding is in its tooltip and the palette. */}
          {props.addRefusal ? (
            <Gated refusal={props.addRefusal}>
              <Button appearance="primary">
                <Icon icon={Add} /> {actionLabel("addConnection")}
              </Button>
            </Gated>
          ) : (
            <Tooltip>
              <TooltipTrigger render={<Button appearance="primary" onClick={props.onAdd} aria-keyshortcuts={ariaBindingOf("addConnection")} />}>
                <Icon icon={Add} /> {actionLabel("addConnection")}
              </TooltipTrigger>
              <TooltipContent>
                {ts(($) => $.start.add, { tool: tool.label })} <TooltipShortcut>{bindingOf("addConnection")}</TooltipShortcut>
              </TooltipContent>
            </Tooltip>
          )}
          <Gated refusal={props.importRefusal ?? null}>
            <Button appearance="secondary" onClick={props.onImport}>
              <Icon icon={ArrowImport} /> {actionLabel("importProfiles")}
            </Button>
          </Gated>
        </EmptyStateActions>
      </EmptyState>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="px-inset-md pb-stack-sm">
        {arrange.bar ?? <SearchInput aria-label={tool.search?.hint ?? ts(($) => $.connections.filterLabel)} placeholder={tool.search?.hint ?? ts(($) => $.connections.filter)} value={filter} onValueChange={setFilter} />}
        {notice ? (
          <p role="status" className="pt-stack-xs text-caption-1 text-warning-fg" data-testid="folder-notice">
            {notice}
          </p>
        ) : null}
      </div>
      <ContextMenu>
        <ContextMenuTrigger
          className="min-h-0 flex-1"
          data-pane="sidebar"
          onKeyDown={(e) => {
            if (e.key === "Escape" && arrange.chosen) return arrange.clear();
            const item = (e.target as Element).closest?.("[role=tree]") ? resourceActions.find((a) => a.shortcut && matchesBinding(e.nativeEvent, a.shortcut)) : undefined;
            if (!item) return;
            e.preventDefault();
            pick(item);
          }}
          // Dragging a connection onto a folder files it there (mockup sb-folder-drag); the row is
          // made draggable as the pointer goes down on it. The menu's Move to folder does the same
          // from the keyboard.
          onPointerDownCapture={(e) => {
            const row = (e.target as Element).closest?.("[role=treeitem]");
            if (grouped && row?.querySelector("[data-profile-id]")) row.setAttribute("draggable", "true");
            arrange.drag.down(e);
          }}
          onDragStart={(e) => {
            if (arrange.drag.start(e)) return;
            const id = dragNode(e.target as Element);
            if (!id?.startsWith("p:")) return;
            dragged.current = id.slice(2);
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", id.slice(2));
          }}
          onDragOver={(e) => {
            if (arrange.drag.over(e)) return;
            const id = dragNode(e.target as Element);
            if (!dragged.current || !id || id.startsWith("p:")) return setDropTarget(null);
            e.preventDefault();
            setDropTarget(id);
          }}
          onDrop={(e) => {
            if (arrange.drag.drop(e)) return;
            const id = dragNode(e.target as Element);
            const profileId = dragged.current;
            dragged.current = null;
            setDropTarget(null);
            if (!profileId || !id) return;
            e.preventDefault();
            if (id.startsWith("s:")) {
              const p = visible.find((x) => x.id === profileId);
              if (p && sectionNodeId(ownerKey(p.owner)) !== id) return setNotice(t(($) => $.folders.otherSection, { name: p.name, folder: ownerLabel(id.slice(2), names) }));
              return file(profileId, null);
            }
            const target = folderById(id);
            if (target) file(profileId, target);
          }}
          onDragEnd={(e) => {
            arrange.drag.end();
            dragged.current = null;
            setDropTarget(null);
            (e.target as Element).closest?.("[role=treeitem]")?.removeAttribute("draggable");
          }}
        >
          <Tree
            aria-label={ts(($) => $.sidebar.label, { tool: tool.label })}
            size="medium"
            className="h-full"
            nodes={nodes}
            expanded={expanded}
            onExpandedChange={expand}
            selected={selected}
            onSelectedChange={(id, _node, details) => {
              props.onSelect(id);
              pressed.current = details.reason;
              if (!arrange.select(id, details, nodes, expanded, filter)) open(id, details);
            }}
            onAction={action}
            onRetry={(node) => {
              const parsed = parseNode(node.id);
              if (parsed?.resource) {
                const r = rowOf(node.id)?.node;
                (r?.retry ?? r?.load)?.();
              }
              else if (parsed) void props.onConnect(parsed.profileId);
            }}
            filter={filter}
            scrollTo={scrollTo}
            drop={arrange.drop}
            emptyText={ts(($) => $.connections.noMatch)}
          />
        </ContextMenuTrigger>
        <ContextMenuContent>
          {selected === SOURCES && tool.sources ? (
            <ContextMenuItem onClick={() => props.onAddSource?.()} {...deniedItem(props.addRefusal ?? null)}>
              {tool.sources.add}
            </ContextMenuItem>
          ) : selectedSection !== null ? (
            <>
              <ContextMenuItem title={t(($) => $.folders.yoursOnly)} onClick={() => askFolder(selectedSection)}>
                {t(($) => $.folders.new)}
              </ContextMenuItem>
              {selectedWorkspace ? <ContextMenuItem onClick={() => openWorkspaceSettings(selectedWorkspace)}>{t(($) => $.sidebar.settings)}</ContextMenuItem> : null}
              {props.onAddTo && creatable.includes(selectedSection) ? <ContextMenuItem onClick={() => props.onAddTo?.(selectedSection)}>{t(($) => $.sidebar.addTo, { section: ownerLabel(selectedSection, names) })}</ContextMenuItem> : null}
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => setExpanded((e) => (e.includes(selected!) ? e.filter((id) => id !== selected) : [...e, selected!]))}>
                {expanded.includes(selected!) ? t(($) => $.sidebar.collapse) : t(($) => $.sidebar.expand)}
              </ContextMenuItem>
            </>
          ) : selectedFolder ? (
            <>
              <ContextMenuItem
                onClick={() =>
                  setFolderAsk({
                    label: t(($) => $.folders.rename),
                    prompt: { title: t(($) => $.folders.renameTitle, { name: selectedFolder.name }), label: t(($) => $.folders.name), value: selectedFolder.name, submit: t(($) => $.folders.rename), validate: (v) => problemText(folderNameProblem(folders, tool.id, selectedFolder.section, v, selectedFolder)) },
                    run: ({ value }) => saveList(renameFolder(folders, selectedFolder, value)),
                  })
                }
              >
                {t(($) => $.folders.renameMore)}
              </ContextMenuItem>
              <ContextMenuItem
                danger
                onClick={() =>
                  setFolderAsk({
                    label: t(($) => $.folders.delete),
                    danger: true,
                    confirm: { title: t(($) => $.folders.deleteTitle, { name: selectedFolder.name }), description: t(($) => $.folders.deleteLine), submit: t(($) => $.folders.delete) },
                    run: () => saveList(removeFolder(folders, selectedFolder)),
                  })
                }
              >
                {t(($) => $.folders.delete)}
              </ContextMenuItem>
            </>
          ) : (
          <>
          {profile && placeNode && !forChosen ? (
            <>
              {/* The place items first (Open question 68 (l)), then the node's own. */}
              <PlaceMenuItems
                links={{
                  href: () => "",
                  open: (_place, intent) => props.onOpenResource(profile.id, placeNode, intent),
                  copy: () => props.onCopyLink?.(profile.id, placeNode),
                  browser: browserTabsOn(),
                }}
                place={{ kind: placeNode.open!.kind, params: placeNode.open!.params, title: placeNode.open!.title }}
              />
              {ownMenu ? null : <ContextMenuSeparator />}
            </>
          ) : null}
          {isSource || ownMenu ? null : (
          <>
          <ContextMenuItem disabled={!profile || status === "connected" || status === "connecting" || status === "reconnecting"} onClick={() => profile && void props.onConnect(profile.id)}>
            {ts(($) => $.action.connect, { ns: "common" })}
          </ContextMenuItem>
          <ContextMenuItem disabled={!profile || status === "disconnected"} onClick={() => profile && props.onDisconnect(profile.id)}>
            {ts(($) => $.connections.disconnect)}
          </ContextMenuItem>
          {placeNode ? null : (
            <ContextMenuItem disabled={!selected} onClick={() => selected && action({ id: selected, label: "" })}>
              {ts(($) => $.connections.open)}
            </ContextMenuItem>
          )}
          </>
          )}
          {resourceActions.length > 0 ? (
            <>
              {forChosen ? null : <ContextMenuSeparator />}
              {tool.arrange && selectedResource?.item && selected ? (
                <ContextMenuItem onClick={() => arrange.toggle(selected)}>
                  <Icon icon={Checkmark} /> {forChosen ? ts(($) => $.sidebar.deselect) : ts(($) => $.sidebar.select)} <ContextMenuShortcut>{displayBinding("Space")}</ContextMenuShortcut>
                </ContextMenuItem>
              ) : null}
              {resourceActions.map((item) => (
                <Fragment key={item.label}>
                  {item.separator ? <ContextMenuSeparator /> : null}
                  <ContextMenuItem danger={item.danger === true} onClick={() => pick(item)}>
                    {item.icon ? <Icon icon={item.icon} /> : null} {item.label} {item.shortcut ? <ContextMenuShortcut>{displayBinding(item.shortcut)}</ContextMenuShortcut> : null}
                  </ContextMenuItem>
                </Fragment>
              ))}
            </>
          ) : null}
          {ownMenu ? null : (
          <>
          {isSource ? null : <ContextMenuSeparator />}
          <ContextMenuItem disabled={!profile} onClick={() => profile && props.onEdit(profile.id)}>
            {ts(($) => $.connections.edit)}
          </ContextMenuItem>
          <ContextMenuItem disabled={!profile} onClick={() => profile && props.onDuplicate(profile.id)} {...deniedItem(props.duplicateRefusal ?? null)}>
            {ts(($) => $.connections.duplicate)}
          </ContextMenuItem>
          <ContextMenuItem disabled={!profile} onClick={() => profile && props.onExport(profile.id)}>
            {ts(($) => $.connections.export)}
          </ContextMenuItem>
          <ContextMenuItem disabled={!profile} onClick={() => profile && void navigator.clipboard?.writeText(profile.id)}>
            {ts(($) => $.connections.copyId)}
          </ContextMenuItem>
          {profile && selectedProfile?.resource === null ? (
            <>
              <ContextMenuSeparator />
              {isSource ? null : (
              <ContextMenuSub>
                <ContextMenuSubTrigger>{t(($) => $.folders.moveTo)}</ContextMenuSubTrigger>
                <ContextMenuSubContent>
                  {profileFolders.map((f) => (
                    <ContextMenuItem key={f.name} disabled={f === profileFolder} onClick={() => file(profile.id, f)}>
                      {f.name}
                    </ContextMenuItem>
                  ))}
                  {profileFolder ? <ContextMenuItem onClick={() => file(profile.id, null)}>{t(($) => $.folders.takeOut, { folder: profileFolder.name })}</ContextMenuItem> : null}
                  {profileFolders.length > 0 || profileFolder ? <ContextMenuSeparator /> : null}
                  <ContextMenuItem onClick={() => askFolder(ownerKey(profile.owner), profile.id)}>{t(($) => $.folders.newMore)}</ContextMenuItem>
                </ContextMenuSubContent>
              </ContextMenuSub>
              )}
              {props.onMoveOwner ? (
                <ContextMenuItem onClick={() => props.onMoveOwner?.(profile.id)}>
                  {t(($) => $.sidebar.moveOwner)} <ContextMenuShortcut>{t(($) => $.sidebar.owner)}</ContextMenuShortcut>
                </ContextMenuItem>
              ) : null}
            </>
          ) : null}
          <ContextMenuSeparator />
          <ContextMenuItem danger disabled={!profile} onClick={() => profile && props.onDelete(profile.id)}>
            {ts(($) => $.connections.delete)} <ContextMenuShortcut />
          </ContextMenuItem>
          </>
          )}
          </>
          )}
        </ContextMenuContent>
      </ContextMenu>
      {asked}
      <ResourceActionDialog action={folderAsk} onClose={() => setFolderAsk(null)} onRun={(item, value) => Promise.resolve(item.run({ value, updateProfile: async () => undefined, openTab: () => undefined, notify }))} />
    </div>
  );
}
