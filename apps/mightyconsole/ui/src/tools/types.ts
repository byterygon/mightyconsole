// The UI side of the tool contract (Mightyconsole spec §2.2, §4.4): a tool is one module,
// `src/tools/<tool>/index.ts`, exporting a ToolModule. The shell knows tools only through
// `src/tools/registry.ts`, so a later plugin system can supply the same object.
import type { TreeDrop } from "@/components/ui/tree";
import type { AnyRoute } from "@tanstack/react-router";
import type { ComponentType, ReactNode } from "react";
import type { IconDefinition } from "@/lib/icons";
import type { MightyClient } from "@/app/client";
import type { Notice } from "@/app/page";
import type { ProfileRecord } from "@/profiles/record";
import type { ErrorHop, HostKeyDetails, HostKeyFingerprint } from "@/gen/api";

/** Field errors by field name, as TanStack Form or a plain form shows them. */
export type FieldErrors = Record<string, string>;

/** A tool's versioned profile schema (spec §4.4). */
export interface ProfileSchema {
  /** The version the app writes. v0.1 ships version 1 everywhere. */
  readonly version: number;
  /** A new profile's fields, secrets and extras. */
  defaults(): Pick<ProfileRecord, "fields" | "secrets" | "extras">;
  /** Field errors of a record; empty when it is valid. `purpose` "test" checks it before Test, which may need less than Save. */
  validate(record: ProfileRecord, purpose?: "test" | "save"): FieldErrors;
  /**
   * What no further typing can make valid (guidelines §4.2: a letter in a number, a number above
   * its maximum, a character a name never holds), by field: the sheet shows it at once while typing
   * and drops it when fixed. Save checks it with `validate`, which waits for leaving a field or Save.
   */
  typing?(fields: Record<string, unknown>, secrets: Record<string, unknown>): FieldErrors;
  /** `migrations[n]` turns a version-n record into version n + 1. */
  readonly migrations: Readonly<Record<number, (record: ProfileRecord) => ProfileRecord>>;
  /**
   * Records from this version up to `version` are migrated by the server when they are imported
   * (a Docker profile of version 1 becomes an SSH host and a profile, DOC-23 (z)): the browser
   * keeps them as they are.
   */
  readonly serverMigratesFrom?: number;
}

/** Props of a tool's connection form: the tool's own fields; name and colour are the shell's. */
export interface ConnectionFormProps {
  fields: Record<string, unknown>;
  secrets: Record<string, unknown>;
  /** Which secrets the stored record holds, for "Set" / "Not set" (write-only display). */
  storedSecrets: ReadonlySet<string>;
  errors: FieldErrors;
  onFields(patch: Record<string, unknown>): void;
  onSecrets(patch: Record<string, unknown>): void;
  disabled?: boolean;
  /** The saved profile's id (none while it is being added): the Temporal codec endpoint's path names it. */
  profileId?: string;
  /** The server, for checks the form runs on its draft (Temporal's Test codec). */
  client?: MightyClient;
  /** The record as it would be saved now. */
  draft?: () => ProfileRecord;
  /** Who owns the profile (`personal`, `shared`, `workspace:<id>`): it names that owner's SSH hosts only (DOC-27 §3.4). */
  owner?: string;
  /** Where the form's Reached from starts (`null`: nothing chosen yet). */
  reachedFrom?: import("@/gen/api").Parent | null;
  /** What the sheet's last Test answered, for a tool whose form shows it (`formShowsTest`). */
  tested?: unknown;
}

/** A node under a connected profile in the sidebar (the tool's resource tree). */
export interface ResourceNode {
  id: string;
  label: string;
  /** More text the pane's filter matches, not shown (an endpoint's summary and operation id). */
  keywords?: string;
  icon?: ReactNode;
  meta?: ReactNode;
  /** A text meta that is cut before the label is (a column's long type). */
  metaShrinks?: boolean;
  /** The tab this node opens on Enter or double-click. */
  open?: { kind: string; params: Record<string, unknown>; title: string };
  children?: readonly ResourceNode[];
  /** Opens the first time the node shows (the person can close it after). */
  expanded?: boolean;
  /** Items of the tree's context menu for this node (a saved query's Rename and Delete). */
  actions?: readonly ResourceAction[];
  /** The menu holds only the place's items and `actions`: a thing with its own Duplicate and Delete must not show the connection's beside them. */
  ownMenu?: boolean;
  /** The node can open although its children are not loaded yet; the shell calls `load` when it opens (or is open). */
  hasChildren?: boolean;
  /** Loads the children (a table's columns); called often, so it loads once. */
  load?: () => void;
  loading?: boolean;
  /** Loading the children failed: the message, with Retry (which calls `retry`, else `load`). */
  error?: string;
  /** Loads the children again after `error` (`load` does not, so a failure is not asked again and again). */
  retry?: () => void;
  /** The tool's own id of the thing this row is, which can be chosen with others and dragged (`ToolModule.arrange`). */
  item?: string;
}

/** A connected profile, as the tree's hooks get it. */
export interface TreeContext {
  profile: ProfileRecord;
  connId: string;
}

/** What people do with several rows of the tree at once, and by dragging them. */
export interface TreeArrange {
  /** What the bar over the tree offers for the chosen items. */
  actions(context: TreeContext, items: readonly string[]): readonly (ResourceAction & { icon: IconDefinition })[];
  /** Where `items` would land on the row `on`, `y` (0 to 1) down it; null when they cannot. */
  dropAt(context: TreeContext, items: readonly string[], on: ResourceNode, y: number): TreeDrop["at"] | null;
  drop(context: TreeContext, items: readonly string[], on: ResourceNode, at: TreeDrop["at"]): Promise<void>;
}

/**
 * A context-menu item of a resource node. The shell asks first when the item says so (a name in a
 * dialog, or a confirmation), then calls `run` with the answer and ways to change the profile and to open a tab.
 */
export interface ResourceAction {
  label: string;
  danger?: boolean;
  icon?: IconDefinition;
  /** A line before the item. */
  separator?: boolean;
  /** A key that runs it on the selected row while the tree has the focus ("Mod+D"). */
  shortcut?: string;
  /** A dialog of the tool's own in place of `run` (Move, Import). */
  dialog?(context: { onClose(): void; openTab(open: NonNullable<ResourceNode["open"]>): void }): ReactNode;
  /** A dialog with one text field before `run` (Rename): `validate` returns the field's error. */
  prompt?: { title: string; label: string; value: string; submit: string; validate?: (value: string) => string | null };
  /** A confirmation before `run` (Delete). */
  confirm?: { title: string; description: string; submit: string };
  run(context: { value: string; updateProfile(change: (record: ProfileRecord) => ProfileRecord): Promise<void>; openTab(open: NonNullable<ResourceNode["open"]>): void; notify(notice: Notice): void }): Promise<void> | void;
}

/**
 * Data a tool's tree shows once a profile is connected (counts, the namespaces of a cluster): the
 * shell calls `load` for each connected profile, and draws the tree again when `version` changes.
 * `load` is called often; the tool loads once per connection.
 */
export interface SidebarData {
  load(context: { profile: ProfileRecord; connId: string; client: MightyClient }): void;
  subscribe(onChange: () => void): () => void;
  version(): number;
}

/** What a tab's component gets from the shell. */
export interface TabProps {
  tab: TabView;
  profile: ProfileRecord;
  /** The live handle, `null` while the profile is not connected (the Disconnected state). */
  connId: string | null;
  client: MightyClient;
  /** Whether this tab is the one shown. */
  active: boolean;
  /** Registers the handlers of the shell's tab actions (Mod+Enter, Shift+Escape, …). */
  useTabActions(handlers: TabActionHandlers): void;
  /** Reports the tab's live state for the tab strip and the status bar. */
  onLive(live: LiveState | null): void;
  /** Records an error in About's diagnostics and returns how to show it. */
  note(error: unknown): DescribedError;
  /** Opens (or focuses) another tab of this tool and profile, e.g. a thread from a list of threads. */
  openTab(open: { kind: string; params: Record<string, unknown>; title: string }): void;
  /** Opens the form of this tab's profile. */
  editProfile?: () => void;
  /** Opens the Settings tab at a section. */
  openSettings?: ((section: string) => void) | undefined;
  /**
   * Moves this tab to another place of its tool and profile (DOC-21 §3.7): a step in the tab's own
   * back and forward history, or with `replace` a change of the current step (a section shown).
   */
  navigate?: (place: TabPlace, options?: { replace?: boolean }) => void;
  /**
   * Follows a link inside the page (DOC-21 §3.7, TSK-105): a step in this tab, or another tab
   * (opened or focused) when the event asks for one, Mod+click or the middle button.
   */
  go?: (place: TabPlace, event?: LinkEvent) => void;
  /** Saves a change to this tab's profile (its extras: templates, saved filters). */
  updateProfile?: (change: (record: ProfileRecord) => ProfileRecord) => Promise<void>;
}

/** What a link's click says about where it opens (openIntent, DOC-21 §3.2.1): Ctrl or Cmd held, Shift, the middle button. */
export interface LinkEvent {
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  button?: number;
}

/** The shell's per-tab actions (spec §3.4). */
export interface TabActionHandlers {
  primary?: () => void;
  /** A query tab's plan, estimated or measured. */
  explain?: () => void;
  explainAnalyze?: () => void;
  stop?: () => void;
  /** There is something for Stop to end, on a tab that shows no live state. */
  stoppable?: boolean;
  pause?: () => void;
  clear?: () => void;
  refresh?: () => void;
  find?: () => void;
}

/** The tab's live view, for the status bar ("Live · 1,240 msg/s · 3 dropped"). */
export interface LiveState {
  status: "live" | "paused" | "ended";
  ratePerSec?: number;
  dropped?: number;
  buffered?: number;
  reason?: string;
}

/** An error as the UI shows it (spec §2.6). */
export interface DescribedError {
  title: string;
  description?: string;
  code?: string;
  correlationId?: string;
  kind?: string;
  /** For `NotFound`: what is missing (`stream`, `bucket`, …; `connection` when the handle is closed). */
  resource?: string;
  /** For `InvalidInput`: what is wrong, and the names it is about, one by one. */
  field?: string;
  names?: string[];
  remoteCode?: string;
  /** For `HostKey`: the key the host presented (spec §10.2), for the trust dialog. */
  hostKey?: HostKeyDetails;
  /** Through a route: the hop (or the target) that failed (DOC-23 §9). */
  hop?: ErrorHop;
  /** The target's error name, when the tool gives one (`StandaloneActivitiesUnsupported`). */
  remoteName?: string;
  /** For `PermissionDenied`: the permission, the target and the kind of reason the server named (DOC-25 §3.3.4). */
  denied?: { perm: string; target?: { kind: string; id: string }; reason: string };
}

/** Where a tab is: one of its tool's tab kinds with its params (DOC-21 §3.7). */
export interface TabPlace {
  kind: string;
  params: Record<string, unknown>;
  title: string;
}

/** A tab place's URL under `/<tool>/<profile name>/` (DOC-21 §3.7). */
export interface PlaceHref {
  /** Percent-encoded segments ending with a view word, e.g. `orders/workflows/order-1/history`. */
  path: string;
  /** Short identity values only: never a secret, a payload or a form value. */
  search?: Record<string, string>;
}

export interface TabKind {
  /** The tab's title from its params. */
  title(params: Record<string, unknown>): string;
  /**
   * The title the shell shows at render, in the UI's language, with the context the stored title
   * carries ("Ping · lab"): a language change re-titles the open tabs (DOC-26 §3.2). A kind
   * without it shows the title its tab was stored with.
   */
  renderTitle?(params: Record<string, unknown>, profile: string): string;
  Component: ComponentType<TabProps>;
  /**
   * The tab keeps its connection and its screen while the tool reconnects by itself, and says on its
   * own that its data is old (the NATS Monitor). Any other tab is covered and starts again after it.
   */
  staysWhileReconnecting?: boolean;
  /**
   * The URL of a place of this kind, matching a route of the tool's `routes` whose
   * `staticData.place` gives the params back. A kind without one keeps the URL at `/<tool>`.
   */
  href?(params: Record<string, unknown>): PlaceHref | null;
}

/**
 * A step of a tab's history: its place, and the tool and profile it shows. A tab steps across
 * tools and profiles as a browser tab across sites (DOC-21 §3.2.1, Open question 68 (e)). A step
 * made without them takes the tab's own; the store fills them on every tab it holds.
 */
export interface TabEntry extends TabPlace {
  tool?: string;
  profileId?: string;
}

/** A tab's own back and forward history (DOC-21 §3.7): at most 50 places. */
export interface TabHistory {
  entries: TabEntry[];
  index: number;
}

/**
 * A persisted tab (spec §3.2, §3.7): `tool`, `profileId`, `kind`, `params` and `title` are
 * `history.entries[history.index]`'s.
 */
export interface TabRecord {
  id: string;
  tool: string;
  profileId: string;
  /** One of the tool's tab kinds, e.g. `kafka.topic`. */
  kind: string;
  params: Record<string, unknown>;
  title: string;
  pinned: boolean;
  history: TabHistory;
}

/** A tab as its screen sees it: the history is the shell's. */
export type TabView = Omit<TabRecord, "history">;

/** An action a tool adds to the palette. */
export interface ToolAction {
  id: string;
  label: string;
  keywords?: readonly string[];
  /** Runs it on the selected profile's live handle. */
  run(context: { client: MightyClient; profile: ProfileRecord; connId: string; openTab(open: { kind: string; params: Record<string, unknown>; title: string }): void }): void | Promise<void>;
}

/**
 * The navigation's groups (DOC-21 Open question 45 (a)): what a tool is for. A tool without one
 * sits under "Other".
 */
export type ToolCategory = "Messaging" | "Databases" | "Infrastructure" | "Workflows and agents" | "APIs" | "Other";

/** Profiles of a tool that are not connections (a map source): their own form, and a group at the end of the tool's pane. */
export interface ToolSources {
  is(fields: Record<string, unknown>): boolean;
  /** The group's name. */
  readonly group: string;
  readonly icon: IconDefinition;
  /** The action, and the sheet's title. */
  readonly add: string;
  /** The sheet's line, and what a test that went well says. */
  readonly lead: string;
  readonly works: string;
  readonly profile: ProfileSchema;
  readonly ConnectionForm: ComponentType<ConnectionFormProps>;
}

export interface ToolModule {
  /** The server namespace: `echo`, `nats`, `kafka`, `k8s`, `temporal`, `docker`, `langgraph`. */
  readonly id: string;
  readonly label: string;
  /** A Fluent icon: the fallback when the tool has no `mark`, and its sign wherever a mark is not wanted. */
  readonly icon: IconDefinition;
  /**
   * The tool's own mark from `src/tools/marks.ts` (vendored, sha256-pinned, notices in
   * `marks/NOTICE.md`), drawn monochrome by the Icon component. Optional: `toolIcon` falls back to `icon`.
   */
  readonly mark?: IconDefinition;
  /** The navigation group; `toolCategory` gives "Other" when it is missing. */
  readonly category?: ToolCategory;
  /** Position in the navigation, lower first; tools without one follow in registry order. */
  readonly order?: number;
  /** One line on what the tool is. The "No Kafka connections added" empty state does not show it (guidelines §4.10). */
  readonly description: string;
  readonly profile: ProfileSchema;
  readonly ConnectionForm: ComponentType<ConnectionFormProps>;
  readonly sources?: ToolSources;
  /** The resource tree under a connected profile. */
  sidebarTree(context: { profile: ProfileRecord; connId: string }): readonly ResourceNode[];
  /** What the pane's New menu makes in a connected profile, above the tool's own "add a connection" item; without it New adds a connection at once. */
  readonly newMenu?: { readonly connection: string; items(context: { profile: ProfileRecord; connId: string }): readonly ResourceAction[] };
  /** Choosing several rows and dragging them; the rows with an `item`. */
  readonly arrange?: TreeArrange;
  /** The pane's filter also asks the tool, for what the rows do not show: `sidebarTree` then gives the found rows the query as a keyword. */
  readonly search?: { readonly hint: string; run(connIds: readonly string[], query: string): Promise<void> };
  /** What the tree loads after connecting; none when absent. */
  readonly sidebarData?: SidebarData;
  readonly tabKinds: Readonly<Record<string, TabKind>>;
  /**
   * The tree node of a place (DOC-21 §3.2.1, TSK-111), for the tree that follows the focused tab:
   * the resource node ids, as `sidebarTree` gives them, from the profile down to the node that opens
   * the place; `[]` is the profile itself. Required, for every tab kind of the tool. A place the
   * tree does not draw (one workflow) names its nearest drawn ancestor; a node of a list that is
   * still loading is named all the same: the shell selects its nearest ancestor until it shows.
   */
  nodeOfTab(place: Pick<TabPlace, "kind" | "params">, profile: ProfileRecord): readonly string[];
  /**
   * The tool's routes under `/<tool>/<profile name>` (DOC-21 §3.7), built with `createRoute` on the
   * given parent: each with `staticData.crumb`, the places with `staticData.place`. Optional: a
   * tool without routes keeps working, its tabs' URL staying at `/<tool>`.
   */
  routes?(profileRoute: AnyRoute): readonly AnyRoute[];
  readonly actions: readonly ToolAction[];
  /** Opens the live handle (`<tool>.connect { profileId }`: the server builds the connection from the stored profile and its secrets, DOC-25 §3.4.7). */
  connect(client: MightyClient, record: ProfileRecord): Promise<{ connId: string }>;
  /** Releases it (`<tool>.disconnect`). */
  disconnect(client: MightyClient, connId: string): Promise<void>;
  /**
   * For a tool that connects over SSH (spec §10.2): saves `key` as trusted where the login lives
   * (Docker: the profile's SSH host, DOC-23 §4.3). The shell calls it when the person trusts the
   * key a `HostKey` error named, then connects (or tests) again.
   */
  trustHostKey?(client: MightyClient, record: ProfileRecord, key: HostKeyFingerprint): Promise<void>;
  /** `host:port` of the record, for the trust dialog. */
  targetOf?(record: ProfileRecord): string;
  /**
   * Badges the profile's row in the connection list carries whatever its state, such as Docker's
   * Unencrypted (DOC-23 (u)). None when absent.
   */
  profileBadges?(record: ProfileRecord): readonly ProfileBadge[];
  /**
   * The form shows what Test found (the API client's discovery, DOC-30 §3.2): the sheet passes it
   * as `tested` and says nothing of its own when the Test answered.
   */
  readonly formShowsTest?: boolean;
  /**
   * More of the status bar for the focused tab's connected profile (Databases: the database, the
   * user and "read only"); none when absent.
   */
  statusText?(record: ProfileRecord, connId: string): string | null;
  /** A sentence the delete confirmation adds (how many people keep data on an API, DOC-30 OQ 61); null for none. */
  deleteNote?(client: MightyClient, record: ProfileRecord): Promise<string | null>;
}

/** A badge on a profile's row: a short label in a warning or neutral tint, with a longer hint. */
export interface ProfileBadge {
  label: string;
  tone: "warning" | "neutral";
  hint?: string;
}
