// The open API's tree (DOC-30 §3.14, §3.17.4; mockup t-tree): my environment, the spec's version
// with Sync now, the spec's tags with their endpoints, my requests under their endpoint (the first
// is its default), my folders, and my requests the spec no longer has. Favourites, Recent and
// Samples are row F (TSK-269).
import type { ReactNode } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Badge } from "@/components/ui/badge";
import { RelativeTime } from "@/components/ui/relative-time";
import type { ApiEndpoint, ApiItemSummary } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { ArrowClockwise, BoxMultiple, ChevronDown, Clock, Document, Folder, Info, Shield, Star, Warning } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { ResourceAction, ResourceNode } from "../types";
import { treeMarks } from "./changes";
import { ENV_TEXT, environmentsOf, envColor } from "./profile";
import { chooseEnvironment, clientOf, reloadItems, stateOf, syncNow, toggleFavourite } from "./state";

const t = i18n.t;
const METHOD_TEXT: Record<string, string> = { GET: "text-success-fg", POST: "text-info-fg", PUT: "text-warning-fg", PATCH: "text-warning-fg", DELETE: "text-danger-fg" };

/** An HTTP method in its colour, in the row's icon place. */
export function Method({ method }: { method: string }) {
  return <span className={`min-w-control-sm font-mono text-caption-1-strong ${METHOD_TEXT[method] ?? "text-fg-muted"}`}>{method}</span>;
}

/** The node ids under a profile; the tabs map back to them (`nodeOfTab`). */
export const node = {
  env: (p: string) => `${p}/env`,
  spec: (p: string) => `${p}/overview`,
  tag: (p: string, tag: string) => `${p}/tag/${tag}`,
  endpoint: (p: string, key: string) => `${p}/ep/${key}`,
  request: (p: string, id: string) => `${p}/rq/${id}`,
  folders: (p: string) => `${p}/folders`,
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

/** A request's tab: its saved copy, or a new one filled from the endpoint (§3.5). */
export function openRequest(item: ApiItemSummary): NonNullable<ResourceNode["open"]> {
  return { kind: "api.request", params: { request: item.id, name: item.name }, title: item.name };
}
export function openEndpoint(e: ApiEndpoint): NonNullable<ResourceNode["open"]> {
  return { kind: "api.request", params: { endpoint: e.key, name: `${e.method} ${e.path}` }, title: `${e.method} ${e.path}` };
}

function envNode(p: ProfileRecord, connId: string): ResourceNode {
  const envs = environmentsOf(p.fields);
  const active = envs.find((e) => e.id === stateOf(connId).prefs?.activeEnvironment);
  const choose = (id: string) => {
    const client = clientOf(connId);
    if (client) void chooseEnvironment(client, connId, id);
  };
  const label = active ? active.name : t(($) => $.tree.pickEnvironment, { ns: "api" });
  const meta: ReactNode = (
    <span className="flex items-center gap-inline-xs">
      {active?.protected ? <Icon icon={Shield} size="sm" aria-label={t(($) => $.env.protected, { ns: "api" })} /> : null}
      <DropdownMenu>
        <DropdownMenuTrigger render={<IconButton tabIndex={-1} size="small" appearance="subtle" aria-label={t(($) => $.tree.chooseEnvironment, { ns: "api" })} onClick={(e) => e.stopPropagation()} />}>
          <Icon icon={ChevronDown} />
        </DropdownMenuTrigger>
        <DropdownMenuContent aria-label={t(($) => $.tree.chooseEnvironment, { ns: "api" })}>
          <DropdownMenuRadioGroup value={active?.id ?? ""} onValueChange={(v) => choose(String(v))}>
            {envs.map((e) => (
              <DropdownMenuRadioItem key={e.id} value={e.id}>
                <span aria-hidden="true" className={ENV_TEXT[envColor(e)]}>
                  ●
                </span>{" "}
                {e.name}
                {e.protected ? <Icon icon={Shield} size="sm" /> : null}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
  return {
    id: node.env(p.id),
    label,
    icon: active ? <span className={ENV_TEXT[envColor(active)]}>●</span> : <Icon icon={Warning} />,
    meta,
    open: { kind: "api.overview", params: {}, title: t(($) => $.tree.overview, { ns: "api" }) },
    // The keyboard's way to the same choice: the row's context menu.
    actions: envs.map((e) => ({ label: t(($) => $.tree.useEnvironment, { ns: "api", name: e.name }), run: () => choose(e.id) })),
  };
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
      <span className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
        {current ? <RelativeTime date={current.fetchedAt} /> : null}
        <IconButton tabIndex={-1} size="small" appearance="subtle" aria-label={t(($) => $.spec.syncNow, { ns: "api" })} disabled={syncing} onClick={(e) => (e.stopPropagation(), sync())}>
          <Icon icon={ArrowClockwise} />
        </IconButton>
      </span>
    ),
    open: { kind: "api.overview", params: {}, title: t(($) => $.tree.overview, { ns: "api" }) },
    actions: [{ label: t(($) => $.spec.syncNow, { ns: "api" }), run: sync }],
  };
}

/** A folder's or a request's context menu: Rename and Delete; a folder also New folder inside. */
function itemActions(connId: string, item: ApiItemSummary): ResourceAction[] {
  const client = () => clientOf(connId);
  const rename = async (name: string) => {
    const c = client();
    if (!c) return;
    const { request } = await c.api.requests.get({ connId, id: item.id });
    const { basis: _b, createdAt: _c, updatedAt: _u, etag, ...draft } = request;
    await c.api.requests.save({ connId, request: { ...draft, name }, etag });
    await reloadItems(c, connId);
  };
  const remove = async () => {
    const c = client();
    if (!c) return;
    await c.api.requests.delete({ connId, id: item.id });
    await reloadItems(c, connId);
  };
  const named = (v: string) => (v.trim() === "" ? t(($) => $.tree.nameRequired, { ns: "api" }) : null);
  return [
    ...(item.kind === "request" ? [favouriteAction(connId, item.id)] : []),
    ...(item.kind === "folder" ? [newFolder(connId, item.id)] : []),
    { label: t(($) => $.tree.rename, { ns: "api" }), prompt: { title: t(($) => $.tree.renameTitle, { ns: "api", name: item.name }), label: t(($) => $.tree.name, { ns: "api" }), value: item.name, submit: t(($) => $.tree.rename, { ns: "api" }), validate: named }, run: ({ value }) => rename(value.trim()) },
    {
      label: t(($) => $.tree.delete, { ns: "api" }),
      danger: true,
      confirm: { title: t(($) => $.tree.deleteTitle, { ns: "api", name: item.name }), description: item.kind === "folder" ? t(($) => $.tree.deleteFolderLine, { ns: "api" }) : t(($) => $.tree.deleteLine, { ns: "api" }), submit: t(($) => $.tree.delete, { ns: "api" }) },
      run: remove,
    },
  ];
}

/** Pin or unpin an endpoint (its key) or one of my requests (its id), per person (§3.17.4). */
function favouriteAction(connId: string, id: string): ResourceAction {
  const pinned = stateOf(connId).prefs?.favourites.includes(id) === true;
  return {
    label: pinned ? t(($) => $.tree.unpin, { ns: "api" }) : t(($) => $.tree.pin, { ns: "api" }),
    run: async () => {
      const c = clientOf(connId);
      if (c) await toggleFavourite(c, connId, id);
    },
  };
}

/** New folder, at the top or inside a folder (§3.16). */
function newFolder(connId: string, parent: string | null): ResourceAction {
  return {
    label: t(($) => $.tree.newFolder, { ns: "api" }),
    prompt: { title: t(($) => $.tree.newFolder, { ns: "api" }), label: t(($) => $.tree.name, { ns: "api" }), value: "", submit: t(($) => $.tree.create, { ns: "api" }), validate: (v) => (v.trim() === "" ? t(($) => $.tree.nameRequired, { ns: "api" }) : null) },
    run: async ({ value }) => {
      const c = clientOf(connId);
      if (!c) return;
      await c.api.requests.save({ connId, request: { kind: "folder", name: value.trim(), parent, params: [], headers: [], auth: { kind: "inherit" }, variables: {}, after: [] }, etag: null });
      await reloadItems(c, connId);
    },
  };
}

const requestNode = (p: string, item: ApiItemSummary, connId: string, id: string = node.request(p, item.id)): ResourceNode => ({
  id,
  label: item.name,
  keywords: [item.method, item.path].filter(Boolean).join(" "),
  icon: item.endpoint || !item.method ? <Icon icon={Document} /> : <Method method={item.method} />,
  ...(item.fit.marks.length > 0 ? { meta: <Icon icon={Warning} size="sm" className="text-warning-fg" aria-label={t(($) => $.tree.marks, { ns: "api", count: item.fit.marks.length })} /> } : {}),
  open: openRequest(item),
  actions: itemActions(connId, item),
});

/** The whole tree under a connected API. */
export function apiTree(p: ProfileRecord, connId: string): ResourceNode[] {
  const { index, items, samples, prefs, changes } = stateOf(connId);
  const marks = treeMarks(changes);
  const rows: ResourceNode[] = [envNode(p, connId), specNode(p, connId)];
  if (!index) return rows;
  const requests = items.filter((i) => i.kind === "request");
  const listed = (group: "fav" | "recent", ids: readonly string[]): ResourceNode[] =>
    ids.flatMap((id): ResourceNode[] => {
      const item = requests.find((r) => r.id === id);
      if (item) return [requestNode(p.id, item, connId, node.listed(p.id, group, id))];
      const e = index.endpoints.find((x) => x.key === id);
      return e ? [{ id: node.listed(p.id, group, id), label: e.path, keywords: [e.method, e.summary, e.operationId].filter(Boolean).join(" "), icon: <Method method={e.method} />, open: openEndpoint(e), actions: [favouriteAction(connId, e.key)] }] : [];
    });
  const pinned = listed("fav", prefs?.favourites ?? []);
  const lately = listed("recent", prefs?.recent ?? []);
  if (pinned.length > 0) rows.push({ id: node.favourites(p.id), label: t(($) => $.tree.favourites, { ns: "api" }), icon: <Icon icon={Star} />, meta: <span className="text-caption-1 text-fg-muted">{pinned.length}</span>, children: pinned });
  if (lately.length > 0) rows.push({ id: node.recent(p.id), label: t(($) => $.tree.recent, { ns: "api" }), icon: <Icon icon={Clock} />, meta: <span className="text-caption-1 text-fg-muted">{lately.length}</span>, children: lately });
  const mine = new Map<string, ApiItemSummary[]>();
  // A moved request (the same operationId at another path) sits under the endpoint it is attached to now.
  for (const r of requests) {
    const at = r.fit.match.key ?? r.endpoint;
    if (!r.parent && at && r.fit.match.state !== "notInSpec") mine.set(at, [...(mine.get(at) ?? []), r]);
  }
  const tags = new Map<string, ApiEndpoint[]>();
  for (const e of index.endpoints) tags.set(tagOf(e), [...(tags.get(tagOf(e)) ?? []), e]);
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
          ...own.map((r) => requestNode(p.id, r, connId)),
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
  const folders = items.filter((i) => i.kind === "folder");
  const inFolder = (parent: string | undefined): ResourceNode[] => [
    ...folders.filter((f) => f.parent === parent).map((f) => ({ id: node.folder(p.id, f.id), label: f.name, icon: <Icon icon={Folder} />, open: { kind: "api.folder", params: { folder: f.id, name: f.name }, title: f.name }, actions: itemActions(connId, f), children: inFolder(f.id) })),
    ...(parent ? requests.filter((r) => r.parent === parent).map((r) => requestNode(p.id, r, connId)) : []),
  ];
  rows.push({ id: node.folders(p.id), label: t(($) => $.tree.folders, { ns: "api" }), icon: <Icon icon={Folder} />, actions: [newFolder(connId, null)], children: inFolder(undefined) });
  const outside = requests.filter((r) => !r.parent && (!r.endpoint || r.fit.match.state === "notInSpec"));
  if (outside.length > 0)
    rows.push({
      id: node.notInSpec(p.id),
      label: t(($) => $.tree.notInSpec, { ns: "api" }),
      icon: <Icon icon={Warning} />,
      meta: <span className="text-caption-1 text-fg-muted">{outside.length}</span>,
      children: outside.map((r) => requestNode(p.id, r, connId)),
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
