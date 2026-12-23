// `k8s.list { context, group, version, resource, kind, namespaced, namespace }` (DOC-21 §8.3,
// mockups l-pods, l-selectors): one kind's objects with the API server's printer columns (the
// Table API, as `kubectl get`), in one namespace or all, kept live by the watch. Find by name,
// a label selector, Wide for `-o wide`'s columns (Open question 72). A row opens the object.
// Rows can be picked for Delete… (Open question 79: one dialog for the selection, by namespace);
// Apply YAML… opens the Apply tab in this context and namespace.
// Lists are Tables, not the Arrow data grid (500 rows a page, as the NATS monitor, DOC-28 OQ 26).
import { useCallback, useEffect, useState } from "react";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { useGateFor } from "@/app/access-ui";
import { useTranslation } from "react-i18next";
import { LinkButton, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows, NoMatch } from "@/app/states";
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
import { ArrowClockwise, Code, Folder } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { TableRow as ObjectRow } from "@/gen/api";
import type { DescribedError, LinkEvent, TabProps } from "../types";
import { DeleteButton, DeleteDialog, type Target } from "./actions";
import { chooseNamespace, chosenNamespace, useContextConn } from "./contexts";
import { type Kind, type ListState, cellText, shownColumns, sortValue } from "./model";
import { namespaceOf } from "./profile";
import { watchList } from "./watch";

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

  const sort = useTableSort<ObjectRow>({ tab, navigate }, "list", {
    // A key no printer column has.
    "@namespace": (r) => r.namespace,
    ...Object.fromEntries((list?.columns ?? []).map((c, i) => [c.name, (r: ObjectRow) => sortValue(c, r, i)])),
  });

  // The namespaces for the Select (best effort: a role that may not list them types one instead).
  useEffect(() => {
    if (connId === null || !kind.namespaced) return;
    client.k8s.resources.list({ connId, gvr: { group: "", version: "v1", resource: "namespaces" }, namespace: null, labelSelector: null, fieldSelector: null, limit: null, continue: null }).then(
      (out) => setNamespaces(out.rows.map((r) => r.name)),
      () => setNamespaces([]),
    );
  }, [client, connId, kind.namespaced]);

  // List, then watch from the list's version; a broken watch lists again after a pause.
  useEffect(() => {
    if (connId === null || !active) return undefined;
    return watchList({
      client,
      connId,
      gvr: { group: kind.group, version: kind.version, resource: kind.resource },
      namespace: namespace === "" ? null : namespace,
      labelSelector: appliedLabels.trim() || null,
      note,
      onState: (update) => setList((s) => update(s)),
      onLoading: setLoading,
      onLive: setLive,
      onError: setError,
    });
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
  const rows = sort.rows((list?.rows ?? []).filter((r) => needle === "" || r.name.toLowerCase().includes(needle)));
  const columns = list ? shownColumns(list.columns, wide) : [];
  const allNamespaces = kind.namespaced && namespace === "";
  const nameIndex = list?.columns.findIndex((c) => c.format === "name") ?? -1;
  // The widths belong to the columns shown: the kind's, with or without Wide's and Namespace.
  const widths = `k8s.list.${kind.group}/${kind.resource}.${wide ? "wide" : ""}.${allNamespaces ? "ns" : ""}`;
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

  const clearFilters = () => {
    setFind("");
    setLabels("");
    setAppliedLabels("");
  };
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
        {list?.cut && sort.active ? <p className="px-inset-lg py-inset-xs text-body-1 text-warning-fg">{t(($) => $.table.sortedLoadedOnly, { ns: "common" })}</p> : null}
        {list === null && loading ? <LoadingRows label={t(($) => $.list.loading, { kind: kind.kind })} /> : null}
        {list !== null && rows.length === 0 && !error ? (
          needle ? (
            <NoMatch title={t(($) => $.list.noneFound, { find: find.trim() })} onClear={clearFilters} className="px-inset-lg" />
          ) : appliedLabels.trim() ? (
            <NoMatch title={t(($) => $.list.noneLabelled, { kind: kind.kind, labels: appliedLabels.trim() })} onClear={clearFilters} className="px-inset-lg" />
          ) : (
            <EmptyPart icon={Folder} title={t(($) => $.list.none, { kind: kind.kind })} className="px-inset-lg" />
          )
        ) : null}
        {list !== null && rows.length > 0 ? (
          <Table key={widths} {...columnWidths(widths)} aria-label={kind.kind} className={cn("min-h-0 flex-1", gutterTable)}>
            <TableHeader>
              <TableRow>
                <TableHead className="w-control-md" resizable={false}>
                  <Checkbox aria-label={t(($) => $.actions.pickAll)} checked={allPicked} indeterminate={!allPicked && somePicked} onCheckedChange={(c) => pick(rows.map(keyOf), c === true)} />
                </TableHead>
                {allNamespaces ? <TableHead {...sort.head("@namespace")}>{t(($) => $.list.namespace)}</TableHead> : null}
                {columns.map(({ column, index }) => (
                  <TableHead key={index} {...sort.head(column.name)} {...(column.description ? { title: column.description } : {})} align={numeric(column.type) ? "end" : "start"}>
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
