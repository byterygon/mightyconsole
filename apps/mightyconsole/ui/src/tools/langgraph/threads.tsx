// Threads: search by status and metadata, create, delete; a row opens the thread (spec §11.2). Laid
// out by TSK-91: a header with the context and New thread, the filters in one row, the table on the
// layer with copy buttons, paged by offset (Previous, Next; the API has no count). TSK-95: sort,
// order and rows per page behind Advanced, as the mockup's langgraph-threads frame.
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import type { LinkEvent } from "../types";
import { linkTo } from "@/app/tab-view";
import { recall, remember, useStepScroll } from "@/app/step-memory";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { CodeEditor } from "@/components/ui/code-editor";
import { RelativeTime } from "@/components/ui/relative-time";
import { Select, SelectItem } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { useToast } from "@/components/ui/toast";
import { CopyButton, Page, PageFooter, PageHeader, PageRegion, Pager, gutterTable } from "@/app/page";
import { PlaceRowButton, placeButton, usePlaceLinks } from "@/app/place-link";
import { EmptyPart, ErrorState, LoadingRows, NoMatch } from "@/app/states";
import { cn } from "@/lib/cn";
import type * as api from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { Add, ArrowClockwise, Braces, ChevronDown, Delete, History, Options, Search } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { StatusBadge, parseJson, preview, seenKeysSchema, shortId, useLoad } from "./shared";
import { Gated, useGateFor } from "@/app/access-ui";

/** Threads per page (spec §11.2 lists the latest 50) and the other choices of Advanced. */
const PAGE = 50;
export const PAGE_SIZES = [25, 50, 100, 200] as const;

const statuses = () => ({
  any: i18n.t(($) => $.threads.any, { ns: "langgraph" }),
  idle: i18n.t(($) => $.threads.status.idle, { ns: "langgraph" }),
  busy: i18n.t(($) => $.threads.status.busy, { ns: "langgraph" }),
  interrupted: i18n.t(($) => $.threads.status.interrupted, { ns: "langgraph" }),
  error: i18n.t(($) => $.threads.status.error, { ns: "langgraph" }),
});
type Status = keyof ReturnType<typeof statuses>;
/** The Status Select's value, as the mockup's "Status: Any". */
const statusValues = () => Object.fromEntries(Object.entries(statuses()).map(([k, v]) => [k, k === "any" ? i18n.t(($) => $.threads.anyValue, { ns: "langgraph" }) : i18n.t(($) => $.threads.statusValue, { ns: "langgraph", status: v })]));

/** What the threads search sorts by (the server's `sortBy`). */
export const sorts = () => ({ updated_at: i18n.t(($) => $.column.updated, { ns: "langgraph" }), created_at: i18n.t(($) => $.column.created, { ns: "langgraph" }), thread_id: i18n.t(($) => $.column.threadId, { ns: "langgraph" }), status: i18n.t(($) => $.column.status, { ns: "langgraph" }) });
const byTime = () => ({ desc: i18n.t(($) => $.threads.newest, { ns: "langgraph" }), asc: i18n.t(($) => $.threads.oldest, { ns: "langgraph" }) });
const byValue = () => ({ desc: i18n.t(($) => $.threads.descending, { ns: "langgraph" }), asc: i18n.t(($) => $.threads.ascending, { ns: "langgraph" }) });

/** The filters the last search sent. */
type Applied = { status: string | null; metadata: api.JsonValue | null };

export interface ThreadsOrder {
  sortBy: keyof ReturnType<typeof sorts>;
  sortOrder: "asc" | "desc";
  limit: number;
}
export const DEFAULT_ORDER: ThreadsOrder = { sortBy: "updated_at", sortOrder: "desc", limit: PAGE };

/** The Advanced button's label: "Advanced" while the default holds, else what differs. */
export function orderSummary(o: ThreadsOrder): string {
  const timed = o.sortBy === "updated_at" || o.sortBy === "created_at";
  const sorted = o.sortBy !== DEFAULT_ORDER.sortBy || o.sortOrder !== DEFAULT_ORDER.sortOrder ? `${sorts()[o.sortBy]}, ${(timed ? byTime : byValue)()[o.sortOrder].toLowerCase()}` : null;
  const parts = [sorted, o.limit !== PAGE ? i18n.t(($) => $.count.row, { ns: "langgraph", count: o.limit }) : null].filter(Boolean);
  return parts.length > 0 ? i18n.t(($) => $.threads.advancedWith, { ns: "langgraph", changes: parts.join(" · ") }) : i18n.t(($) => $.threads.advanced, { ns: "langgraph" });
}

/** Sort, order and rows per page, behind the Advanced button. */
function AdvancedButton({ order, onChange }: { order: ThreadsOrder; onChange(next: ThreadsOrder): void }) {
  const { t } = useTranslation("langgraph");
  const sortLabels = sorts();
  const orders = order.sortBy === "updated_at" || order.sortBy === "created_at" ? byTime() : byValue();
  const isDefault = order.sortBy === DEFAULT_ORDER.sortBy && order.sortOrder === DEFAULT_ORDER.sortOrder && order.limit === DEFAULT_ORDER.limit;
  return (
    <Popover>
      <PopoverTrigger render={<Button appearance="subtle" />}>
        <Icon icon={Options} /> {orderSummary(order)} <Icon icon={ChevronDown} className="size-icon-md" />
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={t(($) => $.threads.advanced)}>
        <PopoverTitle>{t(($) => $.threads.sortAndRows)}</PopoverTitle>
        <div className="flex flex-col gap-stack-sm">
          <Field>
            <FieldLabel>{t(($) => $.threads.sortBy)}</FieldLabel>
            <Select value={order.sortBy} onValueChange={(v) => onChange({ ...order, sortBy: v as ThreadsOrder["sortBy"] })} items={sortLabels}>
              {Object.entries(sortLabels).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.threads.order)}</FieldLabel>
            <Select value={order.sortOrder} onValueChange={(v) => onChange({ ...order, sortOrder: v as ThreadsOrder["sortOrder"] })} items={orders}>
              {Object.entries(orders).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.threads.rowsPerPage)}</FieldLabel>
            <Select value={String(order.limit)} onValueChange={(v) => onChange({ ...order, limit: Number(v) })} items={Object.fromEntries(PAGE_SIZES.map((n) => [String(n), String(n)]))}>
              {PAGE_SIZES.map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Button size="small" appearance="subtle" className="self-start" disabled={isDefault} onClick={() => onChange(DEFAULT_ORDER)}>
            {t(($) => $.threads.reset)}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function ThreadsTab({ tab, navigate, profile, connId, client, useTabActions, note, openTab, go: goProp, active }: TabProps) {
  const { t } = useTranslation("langgraph");
  const statusNames = statuses();
  const deleteGate = useGateFor("langgraph.threads.delete", t(($) => $.refusal.deleteThread), profile);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });

  // What the list showed when this step was left (TSK-220): a thread opened here, then Back.
  const [kept] = useState(() => recall<{ status: Status; metadataText: string; applied: Applied; page: number; limit: number }>(tab));
  const [status, setStatus] = useState<Status>(kept.status ?? "any");
  const [metadataText, setMetadataText] = useState(kept.metadataText ?? "");
  const [applied, setApplied] = useState<Applied>(kept.applied ?? { status: null, metadata: null });
  const [deleting, setDeleting] = useState<api.Thread | null>(null);
  const [actionError, setActionError] = useState<DescribedError | null>(null);
  const [page, setPage] = useState(kept.page ?? 1);
  const [limit, setLimit] = useState(kept.limit ?? PAGE);
  useEffect(() => remember(tab, { status, metadataText, applied, page, limit }));
  // The server sorts: the column and direction are kept in the tab, as other tables' sorts are.
  const sorted = useTableSort<api.Thread>({ tab, navigate }, "threads", {});
  const chosen = sorted.sort && Object.hasOwn(sorts(), sorted.sort.column) ? sorted.sort : undefined;
  const order: ThreadsOrder = chosen ? { sortBy: chosen.column as ThreadsOrder["sortBy"], sortOrder: chosen.direction === "ascending" ? "asc" : "desc", limit } : { ...DEFAULT_ORDER, limit };
  const toast = useToast();
  const metadata = parseJson(metadataText);
  // The parse error shows only once Search is asked for with text that does not parse, so the
  // table does not move while typing (TSK-94); the field's danger edge shows at once.
  const [tried, setTried] = useState(false);
  const { data, error, loading, reload, refresh } = useLoad(connId ? () => client.langgraph.threads.search({ connId, metadata: applied.metadata, status: applied.status, limit: order.limit, offset: page === 1 ? null : (page - 1) * order.limit, sortBy: order.sortBy, sortOrder: order.sortOrder }) : null, [connId, applied, page, order.sortBy, order.sortOrder, limit], note);
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: 0, active, enabled: connId !== null && !loading && data !== null, data, run: refresh, note });
  // The metadata keys and values of the threads listed, as suggestions for the filter (TSK-93).
  const metadataSchema = useMemo(() => seenKeysSchema((data ?? []).map((th) => th.metadata)), [data]);

  const table = useStepScroll(tab, data);
  /** Another page, search or order starts at the top. */
  const turn = (to: number) => {
    remember(tab, { scrollTop: 0 });
    setPage(to);
  };
  const reorder = (next: ThreadsOrder) => {
    setLimit(next.limit);
    const usual = next.sortBy === DEFAULT_ORDER.sortBy && next.sortOrder === DEFAULT_ORDER.sortOrder;
    sorted.set(usual ? undefined : { column: next.sortBy, direction: next.sortOrder === "asc" ? "ascending" : "descending" });
    turn(1);
  };
  /** A head sorts by its column, then the other way: the server always sorts by something. */
  const head = (column: ThreadsOrder["sortBy"]) => ({
    sort: order.sortBy !== column ? ("none" as const) : order.sortOrder === "asc" ? ("ascending" as const) : ("descending" as const),
    onSort: () => reorder({ ...order, sortBy: column, sortOrder: order.sortBy === column && order.sortOrder === "asc" ? "desc" : "asc" }),
  });

  const search = () => {
    setTried(!metadata.ok);
    if (!metadata.ok) return;
    setApplied({ status: status === "any" ? null : status, metadata: (metadata.value ?? null) as api.JsonValue | null });
    turn(1);
  };
  const clearFilters = () => {
    setStatus("any");
    setMetadataText("");
    setTried(false);
    setApplied({ status: null, metadata: null });
    turn(1);
  };
  /** The filters the last search sent, as text; empty without one. */
  const filters = [applied.status ? statusNames[applied.status as Status] : "", applied.metadata !== null ? JSON.stringify(applied.metadata) : ""].filter(Boolean).join(" · ");
  const links = usePlaceLinks();
  const threadPlace = (th: api.Thread) => ({ kind: "langgraph.thread", params: { threadId: th.threadId }, title: t(($) => $.nav.threadOn, { id: shortId(th.threadId), profile: profile.name }) });
  const open = (th: api.Thread, event?: LinkEvent) => go(threadPlace(th), event);
  const create = async () => {
    if (!connId) return;
    setActionError(null);
    try {
      const th = await client.langgraph.threads.create({ connId, metadata: null });
      toast.add({ title: t(($) => $.threads.created, { id: shortId(th.threadId) }), type: "success" });
      void reload();
      open(th);
    } catch (e) {
      setActionError(note(e));
    }
  };
  const remove = async (th: api.Thread) => {
    if (!connId) return;
    setDeleting(null);
    try {
      await client.langgraph.threads.delete({ connId, threadId: th.threadId });
      toast.add({ title: t(($) => $.threads.deleted, { id: shortId(th.threadId) }), type: "success" });
      void reload();
    } catch (e) {
      setActionError(note(e));
    }
  };
  useTabActions({ refresh: () => void reload(), primary: search });

  const first = (page - 1) * order.limit + 1;
  const subtitle = [profile.name, data ? (page > 1 || data.length === order.limit ? t(($) => $.threads.page, { page }) : t(($) => $.count.thread, { count: data.length })) : null, applied.status ? statusNames[applied.status as Status] : null].filter(Boolean).join(" · ");
  return (
    <Page>
      <PageHeader
        title={t(($) => $.nav.threads)}
        subtitle={subtitle}
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="subtle" loading={loading} onClick={() => void reload()}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
            </Button>
            <Button appearance="primary" onClick={() => void create()}>
              <Icon icon={Add} /> {t(($) => $.action.newThread)}
            </Button>
          </>
        }
      />
      <form
        aria-label={t(($) => $.threads.search, { title: tab.title })}
        className="flex shrink-0 flex-col gap-stack-xs px-inset-lg pt-stack-md"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <div className="flex items-center gap-inline-md">
          <Select aria-label={t(($) => $.column.status)} value={status} onValueChange={(v) => setStatus(v as Status)} items={statusValues()} className="w-auto max-w-panel-xs shrink-0">
            {Object.entries(statusNames).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </Select>
          <div className="relative flex min-w-0 flex-1">
            <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 start-0 z-1 flex items-center ps-inset-xs text-fg-muted">
              <Icon icon={Braces} className="size-icon-md" />
            </span>
            <CodeEditor
              singleLine
              language="json"
              aria-label={t(($) => $.threads.metadataLabel)}
              invalid={!metadata.ok}
              placeholder={t(($) => $.threads.metadataPlaceholder, { example: '{"user": "ana"}' })}
              value={metadataText}
              onValueChange={(text) => {
                setMetadataText(text);
                if (parseJson(text).ok) setTried(false);
              }}
              onSubmit={search}
              jsonSchema={metadataSchema}
              className="min-w-0 flex-1 ps-inset-xl"
            />
          </div>
          <Button type="submit" appearance="secondary">
            <Icon icon={Search} /> {t(($) => $.action.search)}
          </Button>
          <AdvancedButton
            order={order}
            onChange={reorder}
          />
        </div>
        {tried && !metadata.ok ? <p className="text-caption-1 text-danger-fg">{t(($) => $.threads.metadataInvalid, { message: metadata.message })}</p> : null}
      </form>
      <PageRegion>
        {actionError ? <ErrorState error={actionError} onRetry={() => setActionError(null)} /> : null}
        {error ? <ErrorState error={error} onRetry={() => void reload()} onRefresh={() => void reload()} /> : null}
        {loading && data === null ? <LoadingRows label={t(($) => $.threads.loading)} /> : null}
        {data !== null && data.length === 0 ? (
          page === 1 && filters ? (
            <NoMatch title={t(($) => $.threads.noMatch, { filter: filters })} onClear={clearFilters} className="px-inset-lg" />
          ) : (
            <EmptyPart icon={History} title={page > 1 ? t(($) => $.threads.noMore) : t(($) => $.threads.none)} className="px-inset-lg">
              <Button appearance="secondary" size="small" onClick={() => void create()}>
                {t(($) => $.action.newThread)}
              </Button>
            </EmptyPart>
          )
        ) : null}
        {data && data.length > 0 ? (
          <Table ref={table} aria-label={t(($) => $.nav.threads)} className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths("langgraph.threads")}>
            <TableHeader>
              <TableRow>
                <TableHead {...head("thread_id")}>{t(($) => $.column.thread)}</TableHead>
                <TableHead {...head("status")}>{t(($) => $.column.status)}</TableHead>
                <TableHead {...head("created_at")}>{t(($) => $.column.created)}</TableHead>
                <TableHead {...head("updated_at")}>{t(($) => $.column.updated)}</TableHead>
                <TableHead>{t(($) => $.term.metadata)}</TableHead>
                <TableHead resizable={false}>
                  <span className="sr-only">{t(($) => $.column.actions)}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((th) => (
                <TableRow key={th.threadId} onDoubleClick={(e) => open(th, e)} className="group">
                  <TableCell>
                    <span className="flex items-center gap-inline-xs">
                      <Button appearance="transparent" size="small" className="font-mono text-fg-link" {...placeButton(links, threadPlace(th), (e) => open(th, e))} title={th.threadId}>
                        {shortId(th.threadId)}
                      </Button>
                      <PlaceRowButton place={threadPlace(th)} />
                      <CopyButton value={th.threadId} what={t(($) => $.copy.threadId)} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />
                    </span>
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={th.status} />
                  </TableCell>
                  <TableCell>{th.createdAt ? <RelativeTime date={th.createdAt} /> : null}</TableCell>
                  <TableCell>{th.updatedAt ? <RelativeTime date={th.updatedAt} /> : null}</TableCell>
                  <TableCell className="max-w-panel-sm truncate font-mono text-code text-fg-muted" title={preview(th.metadata, 2000)}>
                    {preview(th.metadata)}
                  </TableCell>
                  <TableCell align="end">
                    <Gated refusal={deleteGate}>
                      <IconButton aria-label={t(($) => $.threads.delete, { id: shortId(th.threadId) })} size="small" onClick={() => setDeleting(th)}>
                        <Icon icon={Delete} />
                      </IconButton>
                    </Gated>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
        {data && (page > 1 || data.length === order.limit) ? (
          <PageFooter>
            <Pager range={`${first}–${first + Math.max(data.length, 1) - 1}`} page={page} hasPrev={page > 1} hasNext={data.length === order.limit} busy={loading} onPrev={() => turn(page - 1)} onNext={() => turn(page + 1)} />
          </PageFooter>
        ) : null}
      </PageRegion>
      <AlertDialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(($) => $.threads.deleteTitle, { id: deleting ? shortId(deleting.threadId) : "", profile: profile.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.threads.deleteText)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.action.cancel)}</AlertDialogCancel>
            <AlertDialogAction appearance="danger" onClick={() => deleting && void remove(deleting)}>
              {t(($) => $.action.deleteThread)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}
