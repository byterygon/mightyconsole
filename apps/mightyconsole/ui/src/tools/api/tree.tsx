// The open API's tree (DOC-30 §3.14, §3.17.4; mockup t-tree): the spec's version
// with Sync now, my folders with my requests outside the spec, the spec's tags with their
// endpoints, my requests under their endpoint (the first is its default), and my requests the spec no longer has. The environment is chosen in a request's URL (OQ 43). Favourites, Recent and
// Samples are row F (TSK-269).
import type { ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Badge } from "@/components/ui/badge";
import type { ApiEndpoint, ApiItemSummary } from "@/gen/api";
import type { MightyClient } from "@/app/client";
import { i18n } from "@/i18n/i18n";
import { ArrowClockwise, ArrowDown, ArrowImport, ArrowSort, ArrowUp, BookOpen, BoxMultiple, Clock, Code, Copy, Document, Edit, Folder, FolderOpen, Info, Search, Send, Star, Warning } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { ResourceAction, ResourceNode } from "../types";
import { FOLDERS, deleteAction, moveBeside, neighbour, neverInSpec, requestsAmong, runAction } from "./arrange";
import { treeMarks } from "./changes";
import { ImportDialog } from "./ImportExport";
import { Method, badgeOf } from "./method";
import { MoveDialog } from "./MoveDialog";
import { environmentsOf } from "./profile";
import { ReplaceDialog } from "./ReplaceDialog";
import { shapeOf, snippet } from "./snippets";
import { clientOf, reloadItems, stateOf, syncNow, toggleFavourite } from "./state";
import { WsdlImport } from "./WsdlImport";

export { Method };
const t = i18n.t;
/** The node ids under a profile; the tabs map back to them (`nodeOfTab`). */
export const node = {
  spec: (p: string) => `${p}/overview`,
  graphql: (p: string) => `${p}/graphql`,
  tag: (p: string, tag: string) => `${p}/tag/${tag}`,
  endpoint: (p: string, key: string) => `${p}/ep/${key}`,
  request: (p: string, id: string) => `${p}/rq/${id}`,
  folders: FOLDERS,
  folder: (p: string, id: string) => `${p}/fd/${id}`,
  notInSpec: (p: string) => `${p}/notin`,
  samples: (p: string, key: string) => `${p}/smp/${key}`,
  favourites: (p: string) => `${p}/favourites`,
  recent: (p: string) => `${p}/recent`,
  /** A row of Favourites or Recent: its own id, so a place may show twice in the tree. */
  listed: (p: string, group: "fav" | "recent", id: string) => `${p}/${group}/${id}`,
};

/** "new", "changed" or "moved" after a sync (mockup c-banner). */
const markBadge = (mark: "new" | "changed" | "moved"): ReactNode => (
  <Badge variant={mark === "new" ? "success" : "warning"} appearance="tint">
    {mark === "new" ? t(($) => $.tree.markNew, { ns: "api" }) : mark === "changed" ? t(($) => $.tree.markChanged, { ns: "api" }) : t(($) => $.tree.markMoved, { ns: "api" })}
  </Badge>
);

/** The tag an endpoint is drawn under: its first, or the group of endpoints without one. */
export const tagOf = (e: Pick<ApiEndpoint, "tags">): string => e.tags[0] ?? "";


/** The kinds of request with a page of their own. */
type NewKind = "graphql" | "websocket";
const newTitle = (of?: NewKind) => (of === "websocket" ? t(($) => $.websocket.newRequest, { ns: "api" }) : of === "graphql" ? t(($) => $.graphql.newRequest, { ns: "api" }) : t(($) => $.folder.newRequest, { ns: "api" }));

/** A request's tab: its saved copy, or a new one filled from the endpoint (§3.5). */
export function openRequest(item: Pick<ApiItemSummary, "id" | "name">): NonNullable<ResourceNode["open"]> {
  return { kind: "api.request", params: { request: item.id, name: item.name }, title: item.name };
}
/** A new request outside the spec, in the folder `parent` or in none. */
export function openNew(parent: string | null, of?: NewKind): NonNullable<ResourceNode["open"]> {
  const title = newTitle(of);
  return { kind: "api.request", params: { new: parent ?? "", name: title, ...(of ? { [of]: true } : {}) }, title };
}
export function openFolder(item: Pick<ApiItemSummary, "id" | "name">): NonNullable<ResourceNode["open"]> {
  return { kind: "api.folder", params: { folder: item.id, name: item.name }, title: item.name };
}
export function openEndpoint(e: Pick<ApiEndpoint, "key" | "method" | "path">): NonNullable<ResourceNode["open"]> {
  return { kind: "api.request", params: { endpoint: e.key, name: `${e.method} ${e.path}` }, title: `${e.method} ${e.path}` };
}

function specNode(p: ProfileRecord, connId: string): ResourceNode {
  const { versions, loading, syncing } = stateOf(connId);
  const current = versions?.versions.find((v) => v.version === versions.current);
  const label = current
    ? t(($) => $.spec.version, { ns: "api", version: current.version })
    : syncing
      ? t(($) => $.tree.reading, { ns: "api" })
      : loading
        ? t(($) => $.spec.loading, { ns: "api" })
        : t(($) => $.spec.none, { ns: "api" });
  const sync = () => {
    const client = clientOf(connId);
    if (client) void syncNow(client, connId);
  };
  return {
    id: node.spec(p.id),
    label,
    icon: <Icon icon={syncing ? ArrowClockwise : Info} />,
    meta: (
      <IconButton tabIndex={-1} size="small" appearance="subtle" aria-label={t(($) => $.spec.syncNow, { ns: "api" })} disabled={syncing} onClick={(e) => (e.stopPropagation(), sync())}>
        <Icon icon={ArrowClockwise} />
      </IconButton>
    ),
    open: { kind: "api.overview", params: {}, title: t(($) => $.tree.overview, { ns: "api" }) },
    actions: [{ label: t(($) => $.spec.syncNow, { ns: "api" }), run: sync }],
  };
}

/** The schema's own row: only for an API that has GraphQL (mockup g-schema). */
function graphqlNode(p: ProfileRecord, connId: string): ResourceNode[] {
  const { versions } = stateOf(connId).graphql;
  if (versions?.current === undefined && !environmentsOf(p.fields).some((e) => e.graphqlUrl)) return [];
  const title = t(($) => $.graphql.page, { ns: "api" });
  return [{ id: node.graphql(p.id), label: title, icon: <Icon icon={BookOpen} />, ...(versions?.current === undefined ? {} : { meta: <span className="text-caption-1 text-fg-muted">{`v${versions.current}`}</span> }), open: { kind: "api.graphql", params: {}, title } }];
}

const named = (v: string) => (v.trim() === "" ? t(($) => $.tree.nameRequired, { ns: "api" }) : null);

/** A folder's or a request's context menu (mockup t-row, t-delete). */
function itemActions(p: ProfileRecord, connId: string, item: ApiItemSummary): ResourceAction[] {
  const folder = item.kind === "folder";
  /** Runs `work` with the client, then reads my requests again. */
  const change = async <T,>(work: (c: MightyClient) => Promise<T>): Promise<T | undefined> => {
    const c = clientOf(connId);
    if (!c) return undefined;
    try {
      return await work(c);
    } finally {
      await reloadItems(c, connId);
    }
  };
  const rename = (name: string) =>
    change(async (c) => {
      const { request } = await c.api.requests.get({ connId, id: item.id });
      const { basis: _b, createdAt: _c, updatedAt: _u, etag, ...draft } = request;
      await c.api.requests.save({ connId, request: { ...draft, name }, etag });
    });
  return [
    ...(folder ? [...(requestsAmong(stateOf(connId).items, [item.id]) > 0 ? [runAction({ profile: p, connId }, item.name, [item.id], item.id)] : []), newRequest(item.id), newRequest(item.id, "graphql"), newRequest(item.id, "websocket"), newFolder(connId, item.id), findAndReplace(connId, item.id)] : []),
    {
      label: t(($) => $.tree.rename, { ns: "api" }),
      icon: Edit,
      separator: folder,
      prompt: { title: t(($) => $.tree.renameTitle, { ns: "api", name: item.name }), label: t(($) => $.tree.name, { ns: "api" }), value: item.name, submit: t(($) => $.tree.rename, { ns: "api" }), validate: named },
      run: ({ value }) => rename(value.trim()),
    },
    {
      label: t(($) => $.tree.duplicate, { ns: "api" }),
      icon: Copy,
      shortcut: "Mod+D",
      run: async ({ openTab }) => {
        const name = t(($) => $.saveAs.copyName, { ns: "api", name: item.name });
        const copy = await change((c) => c.api.requests.duplicate({ connId, id: item.id, name }));
        // After the reload, so the tree has the row to show for the new tab.
        if (copy) openTab(folder ? openFolder({ id: copy.id, name }) : openRequest({ id: copy.id, name }));
      },
    },
    {
      label: t(($) => $.tree.moveMore, { ns: "api" }),
      icon: FolderOpen,
      dialog: ({ onClose }) => {
        const c = clientOf(connId);
        return c ? <MoveDialog client={c} connId={connId} moved={[item]} onClose={onClose} /> : null;
      },
      run: () => undefined,
    },
    ...([-1, 1] as const).flatMap((by): ResourceAction[] => {
      const next = neighbour(stateOf(connId).items, item, by);
      if (!next) return [];
      return [{ label: by < 0 ? t(($) => $.tree.moveUp, { ns: "api" }) : t(($) => $.tree.moveDown, { ns: "api" }), icon: by < 0 ? ArrowUp : ArrowDown, shortcut: by < 0 ? "Alt+Up" : "Alt+Down", run: () => moveBeside(connId, [item.id], next, by < 0 ? "before" : "after") }];
    }),
    ...(folder
      ? [
          {
            label: t(($) => $.tree.sortByName, { ns: "api" }),
            icon: ArrowSort,
            run: async () => {
              const held = stateOf(connId).items.filter((i) => i.parent === item.id);
              const order = held.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((i) => i.id);
              if (order.length > 0) await change((c) => c.api.requests.move({ connId, ids: order, parent: item.id, order }));
            },
          },
        ]
      : [
          favouriteAction(connId, item.id),
          {
            label: item.protocol === "websocket" ? t(($) => $.websocket.copy, { ns: "api" }) : t(($) => $.tree.copyCurl, { ns: "api" }),
            icon: Code,
            separator: true,
            run: async ({ notify }) => {
              const c = clientOf(connId);
              if (!c) return;
              const { request, inherited } = await c.api.requests.get({ connId, id: item.id });
              const env = environmentsOf(p.fields).find((e) => e.id === stateOf(connId).prefs?.activeEnvironment);
              await navigator.clipboard.writeText(snippet(item.protocol === "websocket" ? "websocat" : "curl", shapeOf(request, env?.baseUrl ?? "", inherited.headers ?? [], request.body?.graphql ? env?.graphqlUrl || undefined : undefined)));
              notify({ type: "success", title: item.protocol === "websocket" ? t(($) => $.websocket.copied, { ns: "api", name: item.name }) : t(($) => $.tree.curlCopied, { ns: "api", name: item.name }) });
            },
          } satisfies ResourceAction,
        ]),
    // A request comes back with Undo, so only a folder, which may hold many, asks.
    deleteAction(
      connId,
      [item.id],
      { name: item.name },
      folder ? { title: t(($) => $.tree.deleteTitle, { ns: "api", name: item.name }), description: t(($) => $.tree.deleteFolderLine, { ns: "api", requests: requestsAmong(stateOf(connId).items, [item.id]) }), submit: t(($) => $.tree.delete, { ns: "api" }) } : undefined,
    ),
  ];
}

/** Pin or unpin an endpoint (its key) or one of my requests (its id), per person (§3.17.4). */
function favouriteAction(connId: string, id: string): ResourceAction {
  const pinned = stateOf(connId).prefs?.favourites.includes(id) === true;
  return {
    label: pinned ? t(($) => $.tree.unpin, { ns: "api" }) : t(($) => $.tree.pin, { ns: "api" }),
    icon: Star,
    run: async () => {
      const c = clientOf(connId);
      if (c) await toggleFavourite(c, connId, id);
    },
  };
}

/** A new request outside the spec, in `parent` or in no folder. */
export function newRequest(parent: string | null, of?: NewKind): ResourceAction {
  return {
    label: newTitle(of),
    icon: Send,
    run: ({ openTab }) => openTab(openNew(parent, of)),
  };
}

/** New folder, at the top or inside a folder (§3.16). */
function newFolder(connId: string, parent: string | null): ResourceAction {
  return {
    label: t(($) => $.tree.newFolder, { ns: "api" }),
    icon: Folder,
    prompt: { title: t(($) => $.tree.newFolder, { ns: "api" }), label: t(($) => $.tree.name, { ns: "api" }), value: "", submit: t(($) => $.tree.create, { ns: "api" }), validate: named },
    run: async ({ value }) => {
      const c = clientOf(connId);
      if (!c) return;
      await c.api.requests.save({ connId, request: { kind: "folder", name: value.trim(), parent, params: [], headers: [], auth: { kind: "inherit" }, variables: {}, after: [] }, etag: null });
      await reloadItems(c, connId);
    },
  };
}

/** Find and replace… in all my requests, or in a folder's (mockup t-replace). */
function findAndReplace(connId: string, folder?: string): ResourceAction {
  return {
    label: t(($) => $.replace.menu, { ns: "api" }),
    icon: Search,
    dialog: ({ onClose }) => {
      const c = clientOf(connId);
      return c ? <ReplaceDialog client={c} connId={connId} {...(folder ? { folder } : {})} onClose={onClose} /> : null;
    },
    run: () => undefined,
  };
}

/** The New menu's items (mockup t-new): one place for all of them. */
export function newItems(p: ProfileRecord, connId: string): ResourceAction[] {
  return [
    newRequest(null),
    newRequest(null, "graphql"),
    newRequest(null, "websocket"),
    newFolder(connId, null),
    {
      label: t(($) => $.wsdl.menu, { ns: "api" }),
      icon: ArrowImport,
      dialog: ({ onClose }) => {
        const c = clientOf(connId);
        return c ? <WsdlImport client={c} connId={connId} profile={p} onClose={onClose} /> : null;
      },
      run: () => undefined,
    },
    {
      label: t(($) => $.import.menu, { ns: "api" }),
      icon: ArrowImport,
      dialog: ({ onClose }) => {
        const c = clientOf(connId);
        return c ? <ImportDialog open onOpenChange={(open) => !open && onClose()} client={c} connId={connId} envs={environmentsOf(p.fields)} active={stateOf(connId).prefs?.activeEnvironment} /> : null;
      },
      run: () => undefined,
    },
  ];
}

/** What a search found in the item: its query as a keyword, so the row stays while it is typed, and where. */
function foundIn(connId: string, item: ApiItemSummary): { keywords?: string; meta?: ReactNode } {
  const { found } = stateOf(connId);
  const at = found?.places.get(item.id);
  if (!found || !at) return {};
  // A word in the name shows there; one in the path is told, for the row does not show it.
  return { keywords: found.query, ...(at.place === "name" ? {} : { meta: <span className="text-caption-1 text-fg-muted" title={at.excerpt}>{placeName(at.place)}</span> }) };
}

/** A search place ("body.form.2") as the request's screen names that part. */
export function placeName(place: string): string {
  switch (place.split(".")[0]) {
    case "name":
      return t(($) => $.tree.name, { ns: "api" });
    case "path":
      return t(($) => $.tree.inUrl, { ns: "api" });
    case "params":
      return t(($) => $.request.params, { ns: "api" });
    case "headers":
      return t(($) => $.request.headers, { ns: "api" });
    case "variables":
      return t(($) => $.request.variables, { ns: "api" });
    case "scripts":
      return t(($) => $.scripts.title, { ns: "api" });
    case "body":
      return t(($) => $.request.body, { ns: "api" });
    case "websocket":
      return t(($) => $.live.messages, { ns: "api" });
    default:
      return t(($) => $.request.docs, { ns: "api" });
  }
}

/** `listed`: its row among the favourites or the recent ones, which stands for the request but is not where it lives. */
const requestNode = (p: ProfileRecord, item: ApiItemSummary, connId: string, listed?: string): ResourceNode => {
  // Among the favourites and the recent ones it would be the same find twice.
  const found = listed ? {} : foundIn(connId, item);
  const misfit = stateOf(connId).graphql.misfits?.requests.some((m) => m.request === item.id && m.places.length > 0);
  return {
    id: listed ?? node.request(p.id, item.id),
    label: item.name,
    icon: item.protocol === "graphql" || item.protocol === "websocket" ? <Method method={badgeOf(item)!} /> : item.endpoint || !item.method ? <Icon icon={Document} /> : <Method method={item.method} />,
    ...(item.fit.marks.length > 0 ? { meta: <Icon icon={Warning} size="sm" className="text-warning-fg" aria-label={t(($) => $.tree.marks, { ns: "api", count: item.fit.marks.length })} /> } : {}),
    ...(misfit ? { meta: <Icon icon={Warning} size="sm" className="text-warning-fg" aria-label={t(($) => $.graphql.misfitTitle, { ns: "api" })} /> } : {}),
    ...found,
    keywords: [item.method, item.path, found.keywords].filter(Boolean).join(" "),
    open: openRequest(item),
    actions: itemActions(p, connId, item),
    ownMenu: true,
    ...(listed ? {} : { item: item.id }),
  };
};

/** The whole tree under a connected API. */
export function apiTree(p: ProfileRecord, connId: string): ResourceNode[] {
  const { index, items, samples, prefs, changes, loading, error } = stateOf(connId);
  const marks = treeMarks(changes);
  const rows: ResourceNode[] = [specNode(p, connId), ...graphqlNode(p, connId)];
  if (!index && (loading || error)) return rows;
  // An API without a spec has my folders and requests all the same.
  const every = index?.endpoints ?? [];
  const requests = items.filter((i) => i.kind === "request");
  const listed = (group: "fav" | "recent", ids: readonly string[]): ResourceNode[] =>
    ids.flatMap((id): ResourceNode[] => {
      const item = requests.find((r) => r.id === id);
      if (item) return [requestNode(p, item, connId, node.listed(p.id, group, id))];
      const e = every.find((x) => x.key === id);
      return e ? [{ id: node.listed(p.id, group, id), label: e.path, keywords: [e.method, e.summary, e.operationId].filter(Boolean).join(" "), icon: <Method method={e.method} />, open: openEndpoint(e), actions: [favouriteAction(connId, e.key)] }] : [];
    });
  const pinned = listed("fav", prefs?.favourites ?? []);
  const lately = listed("recent", prefs?.recent ?? []);
  if (pinned.length > 0) rows.push({ id: node.favourites(p.id), label: t(($) => $.tree.favourites, { ns: "api" }), icon: <Icon icon={Star} />, meta: <span className="text-caption-1 text-fg-muted">{pinned.length}</span>, children: pinned });
  if (lately.length > 0) rows.push({ id: node.recent(p.id), label: t(($) => $.tree.recent, { ns: "api" }), icon: <Icon icon={Clock} />, meta: <span className="text-caption-1 text-fg-muted">{lately.length}</span>, children: lately });
  // My folders come before the spec's tags (mockup t-many).
  const folders = items.filter((i) => i.kind === "folder");
  const inFolder = (parent: string | undefined): ResourceNode[] => [
    ...folders.filter((f) => f.parent === parent).map((f) => ({ id: node.folder(p.id, f.id), label: f.name, icon: <Icon icon={Folder} />, ...foundIn(connId, f), open: openFolder(f), actions: itemActions(p, connId, f), ownMenu: true, item: f.id, children: inFolder(f.id) })),
    // One that was never in the spec and has no folder stands beside the folders.
    ...requests.filter((r) => (parent ? r.parent === parent : !r.parent && neverInSpec(r))).map((r) => requestNode(p, r, connId)),
  ];
  rows.push({ id: node.folders(p.id), label: t(($) => $.tree.folders, { ns: "api" }), icon: <Icon icon={Folder} />, actions: [newRequest(null), newRequest(null, "graphql"), newRequest(null, "websocket"), newFolder(connId, null), findAndReplace(connId)], children: inFolder(undefined) });
  const mine = new Map<string, ApiItemSummary[]>();
  // A moved request (the same operationId at another path) sits under the endpoint it is attached to now.
  for (const r of requests) {
    const at = r.fit.match.key ?? r.endpoint;
    if (!r.parent && at && r.fit.match.state !== "notInSpec") mine.set(at, [...(mine.get(at) ?? []), r]);
  }
  const tags = new Map<string, ApiEndpoint[]>();
  for (const e of every) tags.set(tagOf(e), [...(tags.get(tagOf(e)) ?? []), e]);
  for (const [tag, endpoints] of tags) {
    rows.push({
      id: node.tag(p.id, tag),
      label: tag || t(($) => $.tree.untagged, { ns: "api" }),
      icon: <Icon icon={Folder} />,
      meta: <span className="text-caption-1 text-fg-muted">{endpoints.length}</span>,
      children: endpoints.map((e) => {
        const own = mine.get(e.key) ?? [];
        const shared = samples.filter((x) => x.endpoint === e.key).length;
        const children: ResourceNode[] = [
          ...own.map((r) => requestNode(p, r, connId)),
          ...(shared > 0
            ? [
                {
                  id: node.samples(p.id, e.key),
                  label: t(($) => $.tree.samples, { ns: "api" }),
                  icon: <Icon icon={BoxMultiple} />,
                  meta: <span className="text-caption-1 text-fg-muted">{shared}</span>,
                  open: { kind: "api.samples", params: { endpoint: e.key, name: `${e.method} ${e.path}` }, title: `${e.method} ${e.path}` },
                  // Each sample is a row of its own, so the tree's search finds it by name (mockup t-search).
                  children: samples
                    .filter((x) => x.endpoint === e.key)
                    .map((x) => ({
                      id: `${node.samples(p.id, e.key)}/${x.id}`,
                      label: x.name,
                      icon: <Icon icon={BoxMultiple} />,
                      meta: <span className="text-caption-1 text-fg-muted">{x.authorName || x.author}</span>,
                      open: { kind: "api.sample", params: { sample: x.id, name: x.name }, title: x.name },
                    })),
                },
              ]
            : []),
        ];
        return {
          id: node.endpoint(p.id, e.key),
          label: e.path,
          keywords: [e.method, e.summary, e.operationId].filter(Boolean).join(" "),
          icon: <Method method={e.method} />,
          actions: [favouriteAction(connId, e.key)],
          ...(marks.has(e.key)
            ? { meta: markBadge(marks.get(e.key)!) }
            : e.deprecated
              ? { meta: <span className="text-caption-1 text-fg-muted line-through">{t(($) => $.tree.deprecated, { ns: "api" })}</span> }
              : {}),
          open: own[0] ? openRequest(own[0]) : openEndpoint(e),
          ...(children.length > 0 ? { children } : {}),
        };
      }),
    });
  }
  const outside = requests.filter((r) => !r.parent && r.endpoint && r.fit.match.state === "notInSpec");
  if (outside.length > 0)
    rows.push({
      id: node.notInSpec(p.id),
      label: t(($) => $.tree.notInSpec, { ns: "api" }),
      icon: <Icon icon={Warning} />,
      meta: <span className="text-caption-1 text-fg-muted">{outside.length}</span>,
      children: outside.map((r) => requestNode(p, r, connId)),
    });
  return rows;
}

/** The node lineage of a request or folder tab, from under the profile down (`nodeOfTab`). */
export function lineageOf(p: ProfileRecord, connId: string, params: Record<string, unknown>): string[] {
  const { index, items } = stateOf(connId);
  const folderLine = (id: string | undefined): string[] => {
    const up: string[] = [];
    for (let f = items.find((i) => i.id === id); f; f = f.parent ? items.find((i) => i.id === f!.parent) : undefined) up.unshift(node.folder(p.id, f.id));
    return [node.folders(p.id), ...up];
  };
  if (typeof params["folder"] === "string") return folderLine(params["folder"]);
  if (typeof params["new"] === "string") return params["new"] ? folderLine(params["new"]) : [node.folders(p.id)];
  const byKey = (key: unknown) => index?.endpoints.find((e) => e.key === key);
  if (typeof params["request"] === "string") {
    const item = items.find((i) => i.id === params["request"]);
    if (!item) return [];
    if (item.parent) return [...folderLine(item.parent), node.request(p.id, item.id)];
    const e = item.fit.match.state === "notInSpec" ? undefined : byKey(item.fit.match.key ?? item.endpoint);
    if (neverInSpec(item)) return [node.folders(p.id), node.request(p.id, item.id)];
    return e ? [node.tag(p.id, tagOf(e)), node.endpoint(p.id, e.key), node.request(p.id, item.id)] : [node.notInSpec(p.id), node.request(p.id, item.id)];
  }
  const e = byKey(params["endpoint"]);
  return e ? [node.tag(p.id, tagOf(e)), node.endpoint(p.id, e.key)] : [];
}

/** The lineage of a samples tab: under its endpoint (`nodeOfTab`). */
export function samplesLineage(p: ProfileRecord, connId: string, params: Record<string, unknown>): string[] {
  const e = stateOf(connId).index?.endpoints.find((x) => x.key === params["endpoint"]);
  return e ? [node.tag(p.id, tagOf(e)), node.endpoint(p.id, e.key), node.samples(p.id, e.key)] : [];
}
