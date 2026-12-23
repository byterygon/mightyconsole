// The store browser (spec §11.2, §11.2.1; laid out as the TSK-91 mockup's langgraph-store by
// TSK-96): the namespaces as a tree with item counts, the items of the selected namespace (key,
// value preview, updated, size) with a semantic query and a filter, the item in a side pane (Edit,
// Delete; Copy is the JSON view's toolbar), Put item in a sheet. "Store not available on this server" when it has none.
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { useEffect, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { JsonView } from "@/app/json-view";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { CodeEditor } from "@/components/ui/code-editor";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { RelativeTime } from "@/components/ui/relative-time";
import { Resizable, ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { SearchInput } from "@/components/ui/search-input";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths } from "@/app/table-prefs";
import { useToast } from "@/components/ui/toast";
import { Tree, type TreeNode } from "@/components/ui/tree";
import { CopyButton, PageHeader, gutterTable } from "@/app/page";
import { EmptyPart, ErrorState, LoadingRows, NoMatch } from "@/app/states";
import type * as api from "@/gen/api";
import { Add, ArrowClockwise, Code, DatabaseMultiple, Delete, Folder } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { sizeText } from "./cut-value";
import { JsonField, parseJson, preview, seenKeysSchema, useLoad } from "./shared";
import { Gated, useGateFor } from "@/app/access-ui";

/** "a.b" ↔ ["a", "b"]: the LangGraph store's own way of writing a namespace. */
export const splitNamespace = (s: string) => s.split(".").map((p) => p.trim()).filter(Boolean);
export const joinNamespace = (ns: readonly string[]) => ns.join(".");
/** "users › ana", as the screen writes a namespace. */
export const showNamespace = (ns: readonly string[]) => ns.join(" › ");

/** The tree's node for every namespace. */
const ALL = "*";
/** Items read for the tree's counts: past this, the counts say "+". */
const COUNT_PAGE = 100;

/**
 * The namespaces as a tree: a node per label, each with the items counted under it (those of
 * the counting page; `more` adds "+" when that page was full).
 */
export function namespaceTree(namespaces: readonly (readonly string[])[], counts: ReadonlyMap<string, number>, more: boolean): TreeNode[] {
  type Mutable = { id: string; label: string; children: Mutable[] };
  const root: Mutable[] = [];
  for (const ns of namespaces) {
    let level = root;
    ns.forEach((label, i) => {
      const id = joinNamespace(ns.slice(0, i + 1));
      let node = level.find((n) => n.id === id);
      if (!node) {
        node = { id, label, children: [] };
        level.push(node);
      }
      level = node.children;
    });
  }
  const toNode = (n: Mutable): TreeNode => {
    const count = [...counts].filter(([ns]) => ns === n.id || ns.startsWith(`${n.id}.`)).reduce((sum, [, c]) => sum + c, 0);
    return { id: n.id, label: n.label, icon: <Icon icon={Folder} />, ...(count > 0 ? { meta: `${count}${more ? "+" : ""}` } : {}), ...(n.children.length > 0 ? { children: n.children.map(toNode) } : {}) };
  };
  return root.map(toNode);
}

/** An item's size as compact JSON. */
const itemSize = (item: api.StoreItem) => new TextEncoder().encode(JSON.stringify(item.value) ?? "").length;

export function StoreTab({ tab, profile, connId, client, active, useTabActions, note }: TabProps) {
  const { t, i18n } = useTranslation("langgraph");
  const deleteGate = useGateFor("langgraph.store.delete", t(($) => $.refusal.deleteItem), profile);
  const toast = useToast();
  const namespaces = useLoad(connId ? () => client.langgraph.store.namespaces({ connId, prefix: null, maxDepth: null }) : null, [connId], note);
  // One page of every item, for the tree's counts.
  const counting = useLoad(connId ? () => client.langgraph.store.search({ connId, namespacePrefix: [], query: null, filter: null, limit: COUNT_PAGE, offset: null }) : null, [connId], note);
  const [prefix, setPrefix] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [filterText, setFilterText] = useState("");
  const [applied, setApplied] = useState<{ query: string | null; filter: api.JsonValue | null }>({ query: null, filter: null });
  const items = useLoad(connId ? () => client.langgraph.store.search({ connId, namespacePrefix: prefix, query: applied.query, filter: applied.filter, limit: 100, offset: null }) : null, [connId, prefix, applied], note);
  const [selected, setSelected] = useState<api.StoreItem | null>(null);
  const [putting, setPutting] = useState<{ namespace: string; key: string; value: string } | null>(null);
  const [deleting, setDeleting] = useState<api.StoreItem | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const filter = parseJson(filterText);
  // The value keys of the items listed, as suggestions for the filter (TSK-93).
  const filterSchema = useMemo(() => seenKeysSchema((items.data ?? []).map((i) => i.value)), [items.data]);
  const tree = useMemo(() => {
    const counts = new Map<string, number>();
    for (const i of counting.data ?? []) counts.set(joinNamespace(i.namespace), (counts.get(joinNamespace(i.namespace)) ?? 0) + 1);
    const all: TreeNode = { id: ALL, label: t(($) => $.store.all), icon: <Icon icon={Folder} /> };
    return [all, ...namespaceTree(namespaces.data ?? [], counts, (counting.data?.length ?? 0) >= COUNT_PAGE)];
  }, [namespaces.data, counting.data, i18n.language]);

  // Top-level namespaces open as they load; what the user folds stays folded.
  const [expanded, setExpanded] = useState<string[]>([]);
  useEffect(() => setExpanded((e) => [...new Set([...e, ...tree.map((n) => n.id)])]), [tree]);

  const reload = () => {
    void namespaces.reload();
    void counting.reload();
    void items.reload();
  };
  // As in Threads (TSK-94): the parse error shows once Search is asked for, not while typing.
  const [tried, setTried] = useState(false);
  const search = () => {
    setTried(!filter.ok);
    if (filter.ok) setApplied({ query: query.trim() || null, filter: (filter.value ?? null) as api.JsonValue | null });
  };
  const clearFilters = () => {
    setQuery("");
    setFilterText("");
    setTried(false);
    setApplied({ query: null, filter: null });
  };
  /** The filters the last search sent, as text; empty without one. */
  const filters = [applied.query ?? "", applied.filter !== null ? JSON.stringify(applied.filter) : ""].filter(Boolean).join(" · ");
  useTabActions({ refresh: reload, primary: search });
  const auto = useAutoRefresh({
    kind: tab.kind,
    defaultMs: 0,
    active,
    enabled: connId !== null && !items.loading && items.data !== null,
    data: items.data,
    run: async () => {
      await Promise.all([namespaces.refresh(), counting.refresh(), items.refresh()]);
    },
    note,
  });

  const put = async () => {
    if (!connId || !putting) return;
    const value = parseJson(putting.value);
    if (!value.ok) return;
    try {
      await client.langgraph.store.put({ connId, namespace: splitNamespace(putting.namespace), key: putting.key, value: (value.value ?? {}) as api.JsonValue });
      toast.add({ title: t(($) => $.store.saved, { key: putting.key }), type: "success" });
      setPutting(null);
      reload();
    } catch (e) {
      setError(note(e));
    }
  };
  const remove = async (item: api.StoreItem) => {
    setDeleting(null);
    if (!connId) return;
    try {
      await client.langgraph.store.delete({ connId, namespace: item.namespace, key: item.key });
      toast.add({ title: t(($) => $.store.deleted, { key: item.key }), type: "success" });
      if (selected?.key === item.key && joinNamespace(selected.namespace) === joinNamespace(item.namespace)) setSelected(null);
      reload();
    } catch (e) {
      setError(note(e));
    }
  };

  // A server without a store answers the namespaces call with an error: say so once.
  const unavailable = namespaces.error && (namespaces.error.kind === "NotFound" || namespaces.error.remoteCode === "404" || namespaces.error.remoteCode === "501");
  const putValue = putting ? parseJson(putting.value) : null;
  const putReady = putting !== null && splitNamespace(putting.namespace).length > 0 && putting.key.trim() !== "" && putValue?.ok === true && typeof putValue.value === "object" && putValue.value !== null && !Array.isArray(putValue.value);
  const count = items.data ? t(($) => $.count.item, { count: items.data.length, n: `${items.data.length}${items.data.length >= 100 ? "+" : ""}` }) : null;
  const putNew = () => setPutting({ namespace: joinNamespace(prefix), key: "", value: "{}" });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title={t(($) => $.nav.store)}
        subtitle={
          <>
            {prefix.length === 0 ? t(($) => $.store.allLower, { profile: profile.name }) : <Trans t={t} i18nKey={($) => $.store.namespace} values={{ profile: profile.name, namespace: showNamespace(prefix) }} components={{ b: <span className="text-body-1-strong text-fg" /> }} />}
            {count ? ` · ${count}` : null}
          </>
        }
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="subtle" loading={items.loading} onClick={reload}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
            </Button>
            <Button appearance="primary" onClick={putNew}>
              <Icon icon={Add} /> {t(($) => $.store.put)}
            </Button>
          </>
        }
      />
      {error ? <ErrorState error={error} onRetry={() => setError(null)} /> : null}
      {unavailable ? <EmptyPart icon={DatabaseMultiple} title={t(($) => $.store.unavailable)} className="px-inset-lg" /> : namespaces.error ? <ErrorState error={namespaces.error} onRetry={reload} onRefresh={reload} /> : null}
      <Resizable orientation="horizontal" className="mt-stack-md min-h-0 flex-1 border-t border-border-subtle">
        <ResizablePanel defaultSize={18} minSize={12}>
          <div className="flex h-full min-h-0 flex-col py-inset-sm ps-inset-sm pe-inset-xs">
            {namespaces.loading && !namespaces.data ? <LoadingRows label={t(($) => $.store.loadingNamespaces)} /> : null}
            <Tree aria-label={t(($) => $.store.namespaces)} nodes={tree} selected={prefix.length === 0 ? ALL : joinNamespace(prefix)} onSelectedChange={(id) => setPrefix(id === ALL ? [] : splitNamespace(id))} expanded={expanded} onExpandedChange={setExpanded} emptyText={t(($) => $.store.noNamespaces)} className="h-full" />
          </div>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel minSize={30}>
          <div className="flex h-full min-h-0 flex-col">
            <form
              className="flex flex-wrap items-center gap-inline-md px-inset-lg py-stack-md"
              onSubmit={(e) => {
                e.preventDefault();
                search();
              }}
            >
              <SearchInput aria-label={t(($) => $.store.query)} placeholder={t(($) => $.store.queryPlaceholder)} value={query} onValueChange={setQuery} className="min-w-panel-xs flex-1" />
              <CodeEditor
                singleLine
                language="json"
                aria-label={t(($) => $.store.filterLabel)}
                invalid={!filter.ok}
                placeholder={t(($) => $.store.filterPlaceholder, { example: '{"tier": "gold"}' })}
                value={filterText}
                onValueChange={(text) => {
                  setFilterText(text);
                  if (parseJson(text).ok) setTried(false);
                }}
                onSubmit={search}
                jsonSchema={filterSchema}
                className="min-w-panel-xs flex-1"
              />
              <Button appearance="secondary" type="submit">{t(($) => $.action.search)}</Button>
            </form>
            {tried && !filter.ok ? <p className="-mt-stack-sm px-inset-lg pb-stack-sm text-caption-1 text-danger-fg">{t(($) => $.store.filterInvalid, { message: filter.message })}</p> : null}
            {items.error && !unavailable ? <ErrorState error={items.error} onRetry={() => void items.reload()} /> : null}
            {items.loading && !items.data ? <LoadingRows label={t(($) => $.store.loadingItems)} /> : null}
            {items.data?.length === 0 ? (
              filters ? (
                <NoMatch title={t(($) => $.store.noMatch, { filter: filters })} onClear={clearFilters} className="px-inset-lg" />
              ) : (
                <EmptyPart icon={DatabaseMultiple} title={prefix.length > 0 ? t(($) => $.store.noItemsIn, { namespace: showNamespace(prefix) }) : t(($) => $.store.noItems)} className="px-inset-lg">
                  <Button appearance="secondary" size="small" onClick={putNew}>
                    {t(($) => $.store.put)}
                  </Button>
                </EmptyPart>
              )
            ) : null}
            {items.data && items.data.length > 0 ? (
              <div className="min-h-0 flex-1 overflow-auto border-t border-border-subtle">
                <Table key={prefix.length === 0 ? "all" : "namespace"} aria-label={t(($) => $.store.items)} className={gutterTable} {...columnWidths(prefix.length === 0 ? "langgraph.store.all" : "langgraph.store")}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t(($) => $.column.key)}</TableHead>
                      {prefix.length === 0 ? <TableHead>{t(($) => $.column.namespace)}</TableHead> : null}
                      <TableHead>{t(($) => $.column.value)}</TableHead>
                      <TableHead>{t(($) => $.column.updated)}</TableHead>
                      <TableHead className="text-end">{t(($) => $.column.size)}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.data.map((item) => (
                      <TableRow key={`${joinNamespace(item.namespace)}/${item.key}`} aria-selected={selected === item} data-selected={selected === item ? "" : undefined} onClick={() => setSelected(item)}>
                        <TableCell className="font-mono text-code">
                          <span className="flex items-center gap-inline-xs">
                            <button type="button" onClick={() => setSelected(item)}>
                              {item.key}
                            </button>
                            <CopyButton value={item.key} what={t(($) => $.copy.key)} />
                          </span>
                        </TableCell>
                        {prefix.length === 0 ? <TableCell className="font-mono text-code text-fg-muted">{showNamespace(item.namespace)}</TableCell> : null}
                        <TableCell className="max-w-panel-sm truncate font-mono text-code">{preview(item.value)}</TableCell>
                        <TableCell>{item.updatedAt ? <RelativeTime date={item.updatedAt} /> : null}</TableCell>
                        <TableCell className="text-end tabular-nums">{sizeText(itemSize(item))}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : null}
          </div>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel defaultSize={26} minSize={18}>
          <div className="flex h-full min-h-0 flex-col gap-stack-sm overflow-auto px-inset-lg py-inset-md">
            {selected ? (
              <section aria-label={t(($) => $.store.item, { key: selected.key })} className="flex flex-col gap-stack-sm">
                <h3 className="flex items-center gap-inline-sm text-body-1-strong text-fg">
                  <span className="font-mono">{selected.key}</span> <CopyButton value={selected.key} what={t(($) => $.copy.key)} />
                </h3>
                <p className="text-caption-1 text-fg-muted">
                  {showNamespace(selected.namespace)}
                  {selected.createdAt ? (
                    <>
                      {" "}
                      <Trans t={t} i18nKey={($) => $.store.created} components={{ when: <RelativeTime date={selected.createdAt} /> }} />
                    </>
                  ) : null}
                  {selected.updatedAt ? (
                    <>
                      {" "}
                      <Trans t={t} i18nKey={($) => $.store.updated} components={{ when: <RelativeTime date={selected.updatedAt} /> }} />
                    </>
                  ) : null}
                </p>
                <JsonView modeKey="langgraph.store.item" value={selected.value} defaultExpandDepth={2} aria-label={t(($) => $.store.valueOf, { key: selected.key })} className="max-h-panel-md" />
                <div className="flex flex-wrap gap-inline-sm">
                  <Button appearance="secondary" size="small" onClick={() => setPutting({ namespace: joinNamespace(selected.namespace), key: selected.key, value: JSON.stringify(selected.value, null, 2) })}>
                    <Icon icon={Code} /> {t(($) => $.action.edit)}
                  </Button>
                  <Gated refusal={deleteGate}>
                    <Button size="small" appearance="subtle" className="text-danger-fg" onClick={() => setDeleting(selected)}>
                      <Icon icon={Delete} /> {t(($) => $.action.delete)}
                    </Button>
                  </Gated>
                </div>
              </section>
            ) : (
              <p className="text-body-1 text-fg-muted">{t(($) => $.store.choose)}</p>
            )}
          </div>
        </ResizablePanel>
      </Resizable>
      <Sheet open={putting !== null} onOpenChange={(o) => !o && setPutting(null)}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>{t(($) => $.store.putTitle)}</SheetTitle>
            <SheetDescription>{t(($) => $.store.putText, { profile: profile.name })}</SheetDescription>
          </SheetHeader>
          {putting ? (
            <SheetBody className="flex flex-col gap-stack-md">
              <Field invalid={splitNamespace(putting.namespace).length === 0}>
                <FieldLabel>{t(($) => $.column.namespace)}</FieldLabel>
                <Input value={putting.namespace} onValueChange={(v) => setPutting({ ...putting, namespace: v })} placeholder="users.ana.memories" className="font-mono" />
                <FieldDescription>{t(($) => $.store.namespaceDescription)}</FieldDescription>
                {splitNamespace(putting.namespace).length === 0 ? <FieldError match>{t(($) => $.store.namespaceRequired)}</FieldError> : null}
              </Field>
              <Field>
                <FieldLabel>{t(($) => $.column.key)}</FieldLabel>
                <Input value={putting.key} onValueChange={(v) => setPutting({ ...putting, key: v })} />
              </Field>
              <JsonField label={t(($) => $.store.valueLabel)} value={putting.value} onChange={(v) => setPutting({ ...putting, value: v })} rows={8} />
            </SheetBody>
          ) : null}
          <SheetFooter>
            <span className="flex-1" />
            <Button appearance="secondary" onClick={() => setPutting(null)}>{t(($) => $.action.cancel)}</Button>
            <Button appearance="primary" disabled={!putReady} onClick={() => void put()}>
              {t(($) => $.action.save)}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
      <AlertDialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(($) => $.store.deleteTitle, { key: deleting?.key ?? "", namespace: deleting ? showNamespace(deleting.namespace) : "", profile: profile.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.store.deleteText)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.action.cancel)}</AlertDialogCancel>
            <AlertDialogAction appearance="danger" onClick={() => deleting && void remove(deleting)}>
              {t(($) => $.store.deleteItem)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
