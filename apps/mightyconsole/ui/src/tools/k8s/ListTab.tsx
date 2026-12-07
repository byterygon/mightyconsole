// `k8s.list { context, group, version, resource, kind, namespaced, namespace }` (DOC-21 §8.3,
// mockups l-pods, l-selectors): one kind's objects with the API server's printer columns (the
// Table API, as `kubectl get`), in one namespace or all, kept live by the watch. Find by name,
// a label selector, Wide for `-o wide`'s columns (Open question 72). A row opens the object.
// Rows can be picked for Delete… (Open question 79: one dialog for the selection, by namespace);
// Apply YAML… opens the Apply tab in this context and namespace.
// Lists are Tables, not the Arrow data grid (500 rows a page, as the NATS monitor, DOC-28 OQ 26).
import { useCallback, useEffect, useRef, useState } from "react";
import { useGateFor } from "@/app/access-ui";
import { useTranslation } from "react-i18next";
import { liveTimeout } from "@/app/client";
import { describeError } from "@/app/messages";
import { LinkButton, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, EmptyLine, ErrorState, LoadingRows } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { RelativeTime } from "@/components/ui/relative-time";
import { SearchInput } from "@/components/ui/search-input";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import * as api from "@/gen/api";
import { ArrowClockwise, Code } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { DescribedError, LinkEvent, TabProps } from "../types";
import { DeleteButton, DeleteDialog, type Target } from "./actions";
import { chooseNamespace, chosenNamespace, useContextConn } from "./contexts";
import { type Kind, type ListState, type WatchLine, applyWatch, cellText, shownColumns } from "./model";
import { namespaceOf } from "./profile";

/** The pause before a broken watch lists again and watches from there. */
export const WATCH_RETRY_MS = 3000;
/** The value of the namespace Select that means every namespace. */
const ALL = "*";

const text = (v: unknown) => (typeof v === "string" ? v : "");
const numeric = (type: string) => type === "integer" || type === "number";

/** The kind a list or object tab works on, from its params. */
export function kindOf(params: Record<string, unknown>): Kind {
  return { group: text(params["group"]), version: text(params["version"]) || "v1", resource: text(params["resource"]), kind: text(params["kind"]), namespaced: params["namespaced"] !== false };
}

export function ListTab({ tab, profile, connId: profileConn, client, active, useTabActions, onLive, note, openTab, go: goProp, navigate }: TabProps) {
  const { t } = useTranslation("k8s");
  const context = text(tab.params["context"]);
  const kind = kindOf(tab.params);
  const conn = useContextConn(client, profile.id, profileConn, context);
  const connId = conn.connId;
  // The tab's own namespace, else the one last chosen in this context, else the profile's or the context's.
  const chosen = typeof tab.params["namespace"] === "string" ? (tab.params["namespace"] as string) : profileConn !== null ? (chosenNamespace(profileConn, context) ?? null) : null;
  const namespace = kind.namespaced ? (chosen ?? namespaceOf(profile.fields, context, conn.namespace ?? "default")) : "";
  const [list, setList] = useState<ListState | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [live, setLive] = useState(false);
  const [find, setFind] = useState("");
  const [labels, setLabels] = useState(text(tab.params["labelSelector"]));
  const [appliedLabels, setAppliedLabels] = useState(labels);
  const [wide, setWide] = useState(false);
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [run, setRun] = useState(0);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const deleteRefusal = useGateFor("k8s.resources.delete", t(($) => $.actions.deleteWhat), profile, { namespace: namespace || undefined, context });

  // The namespaces for the Select (best effort: a role that may not list them types one instead).
  useEffect(() => {
    if (connId === null || !kind.namespaced) return;
    client.k8s.resources.list({ connId, gvr: { group: "", version: "v1", resource: "namespaces" }, namespace: null, labelSelector: null, fieldSelector: null, limit: null, continue: null }).then(
      (out) => setNamespaces(out.rows.map((r) => r.name)),
      () => setNamespaces([]),
    );
  }, [client, connId, kind.namespaced]);

  // List, then watch from the list's version; a broken watch lists again after a pause.
  const generation = useRef(0);
  useEffect(() => {
    if (connId === null || !active) return undefined;
    const mine = ++generation.current;
    let cancel: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const gvr = { group: kind.group, version: kind.version, resource: kind.resource };
    const scope = { namespace: namespace === "" ? null : namespace, labelSelector: appliedLabels.trim() || null, fieldSelector: null };
    const start = async () => {
      if (mine !== generation.current) return;
      setLoading(true);
      try {
        const out = await client.k8s.resources.list({ connId, gvr, ...scope, limit: null, continue: null });
        if (mine !== generation.current) return;
        setList({ columns: out.columns, rows: out.rows });
        setError(null);
        setLoading(false);
        const call = client.k8s.resources.watch({ connId, gvr, ...scope, resourceVersion: out.resourceVersion, streamId: crypto.randomUUID() }, liveTimeout(api.procedures.k8s.resources.watch));
        cancel = () => call.cancel();
        setLive(true);
        const decoder = new TextDecoder();
        for await (const chunk of call.chunks()) {
          if (mine !== generation.current) return;
          const lines = decoder
            .decode(chunk)
            .split("\n")
            .filter((l) => l !== "")
            .map((l) => JSON.parse(l) as WatchLine);
          setList((s) => lines.reduce(applyWatch, s ?? { columns: [], rows: [] }));
        }
        await call.result;
      } catch (e) {
        if (mine !== generation.current) return;
        setLoading(false);
        setLive(false);
        const described = describeError(e);
        // The handle is gone or the call was cancelled: the shell reconnects and gives a new one.
        if (described.code === "NotFound" || described.code === "Cancelled") return;
        setError(note(e));
        // Refused (RBAC) or invalid (a bad selector) stays shown; anything else lists again.
        if (described.kind !== "Forbidden" && described.kind !== "Invalid") timer = setTimeout(() => void start(), WATCH_RETRY_MS);
      }
    };
    void start();
    return () => {
      generation.current += 1;
      cancel?.();
      if (timer !== null) clearTimeout(timer);
      setLive(false);
    };
  }, [client, connId, active, kind.group, kind.version, kind.resource, namespace, appliedLabels, note, run]);

  useEffect(() => onLive(live ? { status: "live" } : null), [live, onLive]);
  useEffect(() => setPicked(new Set()), [connId, namespace, kind.group, kind.resource]);
  const refresh = useCallback(() => setRun((n) => n + 1), []);
  useTabActions({ refresh });

  if (profileConn === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  if (conn.error) return <div className="p-inset-lg"><ErrorState error={note(conn.error)} /></div>;

  const setNamespace = (value: string) => {
    const next = value === ALL ? "" : value;
    if (profileConn !== null) chooseNamespace(profileConn, context, next);
    navigate?.({ kind: tab.kind, params: { ...tab.params, namespace: next }, title: tab.title }, { replace: true });
  };
  const objectPlace = (name: string, ns?: string) => ({
    kind: "k8s.object",
    params: { context, ...kind, ...(ns ? { namespace: ns } : {}), name },
    title: name,
  });
  const open = (name: string, ns: string | undefined, event?: LinkEvent) => go(objectPlace(name, ns), event);
  const needle = find.trim().toLowerCase();
  const rows = (list?.rows ?? []).filter((r) => needle === "" || r.name.toLowerCase().includes(needle));
  const columns = list ? shownColumns(list.columns, wide) : [];
  const allNamespaces = kind.namespaced && namespace === "";
  const nameIndex = list?.columns.findIndex((c) => c.format === "name") ?? -1;
  const nsOptions = [...new Set([...(namespace ? [namespace] : []), ...namespaces])].sort();
  const keyOf = (r: { namespace?: string | null | undefined; name: string }) => `${r.namespace ?? ""}/${r.name}`;
  const targets: Target[] = (list?.rows ?? []).filter((r) => picked.has(keyOf(r))).map((r) => ({ namespace: r.namespace ?? undefined, name: r.name }));
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(keyOf(r)));
  const somePicked = rows.some((r) => picked.has(keyOf(r)));
  const pick = (keys: readonly string[], on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      for (const k of keys) {
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  const applyPlace = { kind: "k8s.apply", params: { context, ...(namespace ? { namespace } : {}) }, title: t(($) => $.apply.tabTitle, { context }) };

  return (
    <Page>
      <PageHeader
        title={kind.kind ? t(($) => $.list.title, { kind: kind.kind, context }) : kind.resource}
        subtitle={[profile.name, context, kind.namespaced ? (allNamespaces ? t(($) => $.list.allNamespaces) : namespace) : t(($) => $.list.clusterScoped), list ? t(($) => $.list.count, { count: rows.length }) : null].filter(Boolean).join(" · ")}
        actions={
          <>
            {targets.length > 0 ? <span className="text-body-1 text-fg-muted">{t(($) => $.actions.selected, { count: targets.length })}</span> : null}
            <DeleteButton refusal={deleteRefusal} disabled={targets.length === 0 || connId === null} onClick={() => setDeleting(true)}>
              {t(($) => $.actions.delete)}
            </DeleteButton>
            <Button appearance="subtle" onClick={(e) => go(applyPlace, e)}>
              <Icon icon={Code} /> {t(($) => $.apply.open)}
            </Button>
            <Button appearance="subtle" onClick={refresh} loading={loading}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
          </>
        }
      />
      <DeleteDialog
        client={client}
        connId={connId}
        note={note}
        gvr={{ group: kind.group, version: kind.version, resource: kind.resource }}
        kind={kind.kind}
        context={context}
        targets={targets}
        open={deleting}
        onOpenChange={setDeleting}
        onDone={(failed) => setPicked(new Set(failed.map((f) => `${f.namespace}/${f.name}`)))}
      />
      <PageRegion className="mt-stack-md">
        <div className="flex flex-wrap items-center gap-inline-sm px-inset-lg pb-stack-sm">
          {kind.namespaced ? (
            <Select<string> aria-label={t(($) => $.list.namespace)} className="w-auto min-w-panel-xs max-w-panel-sm" items={[{ value: ALL, label: t(($) => $.list.allNamespaces) }, ...nsOptions.map((n) => ({ value: n, label: n }))]} value={namespace === "" ? ALL : namespace} onValueChange={(v) => setNamespace(v ?? ALL)}>
              <SelectItem value={ALL}>{t(($) => $.list.allNamespaces)}</SelectItem>
              {nsOptions.map((n) => (
                <SelectItem key={n} value={n}>
                  {n}
                </SelectItem>
              ))}
            </Select>
          ) : null}
          <SearchInput aria-label={t(($) => $.list.find)} value={find} onValueChange={setFind} placeholder={t(($) => $.list.find)} className="max-w-panel-sm" />
          <Input
            aria-label={t(($) => $.list.labelSelector)}
            value={labels}
            onValueChange={setLabels}
            onKeyDown={(e) => {
              if (e.key === "Enter") setAppliedLabels(labels);
            }}
            onBlur={() => setAppliedLabels(labels)}
            placeholder={t(($) => $.list.labelSelectorPlaceholder)}
            className="max-w-panel-sm font-mono"
          />
          <span className="flex-1" />
          <label className="flex items-center gap-inline-sm text-body-1 text-fg-muted">
            <Switch checked={wide} onCheckedChange={setWide} /> {t(($) => $.list.wide)}
          </label>
        </div>
        {error ? (
          <div className="px-inset-lg">
            <ErrorState error={error} onRetry={refresh} />
          </div>
        ) : null}
        {list === null && loading ? <LoadingRows label={t(($) => $.list.loading, { kind: kind.kind })} /> : null}
        {list !== null && rows.length === 0 && !error ? <EmptyLine>{needle ? t(($) => $.list.noneFound, { find: find.trim() }) : t(($) => $.list.none, { kind: kind.kind })}</EmptyLine> : null}
        {list !== null && rows.length > 0 ? (
          <Table aria-label={kind.kind} className={cn("min-h-0 flex-1", gutterTable)}>
            <TableHeader>
              <TableRow>
                <TableHead className="w-control-md">
                  <Checkbox aria-label={t(($) => $.actions.pickAll)} checked={allPicked} indeterminate={!allPicked && somePicked} onCheckedChange={(c) => pick(rows.map(keyOf), c === true)} />
                </TableHead>
                {allNamespaces ? <TableHead>{t(($) => $.list.namespace)}</TableHead> : null}
                {columns.map(({ column, index }) => (
                  <TableHead key={index} {...(column.description ? { title: column.description } : {})} align={numeric(column.type) ? "end" : "start"}>
                    {column.name}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.uid || keyOf(r)} {...(picked.has(keyOf(r)) ? { "data-selected": "" } : {})}>
                  <TableCell>
                    <Checkbox aria-label={t(($) => $.actions.pick, { name: r.name })} checked={picked.has(keyOf(r))} onCheckedChange={(c) => pick([keyOf(r)], c === true)} />
                  </TableCell>
                  {allNamespaces ? <TableCell className="font-mono text-fg-muted">{r.namespace ?? ""}</TableCell> : null}
                  {columns.map(({ column, index }) => (
                    <TableCell key={index} align={numeric(column.type) ? "end" : "start"}>
                      {index === nameIndex || (nameIndex < 0 && index === 0) ? (
                        <LinkButton className="font-mono" place={objectPlace(r.name, r.namespace)} onOpen={(e) => open(r.name, r.namespace, e)}>
                          {r.name}
                        </LinkButton>
                      ) : column.type === "date" && typeof r.cells[index] === "string" && r.cells[index] !== "" ? (
                        <RelativeTime date={r.cells[index] as string} />
                      ) : (
                        <span className={numeric(column.type) ? "tabular-nums" : ""}>{cellText(r.cells[index])}</span>
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
      </PageRegion>
    </Page>
  );
}
