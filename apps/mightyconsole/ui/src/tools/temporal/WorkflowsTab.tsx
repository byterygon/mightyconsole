// `temporal.workflows { namespace, query }` (Mightyconsole spec §9.3, laid out by TSK-91): the workflow
// list. A header with the context and the count, one row with the namespace, the Status menu (it
// rewrites the query's ExecutionStatus clause, Open question 45 (f)), the visibility query and Run;
// the table on the layer with copy buttons on the IDs, paged by token (Previous, Next). An invalid
// query shows the server's message under the row, not in place of the list.
//
// The query is a one-line Monaco editor in the temporal-visibility language (TSK-93, Open question
// 45 (m)): highlighting, suggestions from the namespace's search attributes, the operators of
// their types, values seen in the rows and recent and saved queries (Ctrl+Space), Enter or
// Mod+Enter runs, and the server's error marked on the part it names.
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { CodeEditor } from "@/components/ui/code-editor";
import { Select, SelectItem } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { CopyButton, NoticeContext, Page, PageFooter, PageHeader, PageRegion, Pager, gutterTable, LinkButton } from "@/app/page";
import { DisconnectedState, EmptyLine, ErrorState, LoadingRows } from "@/app/states";
import { cn } from "@/lib/cn";
import type { NamespaceSummary, SearchAttribute, WorkflowRow, WorkflowStatus } from "@/gen/api";
import { Add, ArrowClockwise, Copy, Filter, Folder, Play, Window } from "@/lib/icons";
import type { DescribedError, LinkEvent, TabProps } from "../types";
import { linkTo } from "@/app/tab-view";
import { formatCount, formatDuration, formatShortTime, formatTime, statusLabel } from "./format";
import { namespaceOf, pageSizeOf, savedQueriesOf } from "./profile";
import { STATUS_CHIPS, statusOf, withStatus } from "./query";
import { useSheetRequest } from "./sheet-parts";
import { ColumnsButton, SaveQueryButton, WORKFLOW_COLUMNS, shownColumns, useColumnChoice, useListPlace, withSaved, type WorkflowColumn } from "./list-parts";
import { StartWorkflowSheet } from "./StartWorkflowSheet";
import { VISIBILITY_LANGUAGE, collectValues, queryErrorMarker, recentQueries, registerVisibilityLanguage, rememberQuery, visibilityCompletion } from "./visibility";
import { taskQueuePlace } from "./places";
import { PlaceRowButton, PlaceMenuItems, usePlaceLinks } from "@/app/place-link";

registerVisibilityLanguage();

const STATUS_VARIANT: Record<WorkflowStatus, "neutral" | "accent" | "danger" | "warning" | "success" | "info"> = {
  Running: "info",
  Completed: "success",
  Failed: "danger",
  Canceled: "neutral",
  Terminated: "danger",
  ContinuedAsNew: "info",
  TimedOut: "warning",
  Paused: "neutral",
  Unspecified: "neutral",
};

/** The Status menu's "any" entry. */
const ANY = "any";

export { statusLabel };

/** The namespace Select's value: the mockup's folder, then the name. */
function FolderLabel({ name }: { name: string }) {
  return (
    <span className="flex min-w-0 items-center gap-inline-sm">
      <Icon icon={Folder} className="text-fg-muted" />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** The footer's choices of rows per page (the mockup's). */
const PAGE_SIZES = [25, 50, 100, 200] as const;

export function WorkflowsTab(props: TabProps) {
  const { tab, profile, connId, client, active, useTabActions, note, openTab, updateProfile } = props;
  const { t } = useTranslation("temporal");
  const go = linkTo(props);
  const notify = useContext(NoticeContext);
  const [choice, setChoice] = useColumnChoice("temporal.workflows");
  const [menuRow, setMenuRow] = useState<WorkflowRow | null>(null);
  const links = usePlaceLinks();
  const { namespace, query, draft, setDraft, show } = useListPlace(props, (ns, q) => `${(ns === namespaceOf(profile) ? savedQueriesOf(profile.extras).find((s) => s.query === q)?.name : undefined) ?? i18n.t(($) => $.list.title, { ns: "temporal" })} · ${ns}`);
  const [namespaces, setNamespaces] = useState<NamespaceSummary[]>([]);
  const [rows, setRows] = useState<WorkflowRow[]>([]);
  const [count, setCount] = useState<number | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const tokens = useRef<(string | null)[]>([null]);
  const [error, setError] = useState<DescribedError | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [attributes, setAttributes] = useState<readonly SearchAttribute[]>([]);
  // Values of the rows loaded so far in this tab, per attribute, for the query's suggestions.
  const seen = useRef(new Map<string, Set<string>>());
  // A response that arrives after a newer request started is dropped.
  const generation = useRef(0);
  // Rows per page: the profile's setting, changed for this tab from the footer.
  const [pageSize, setPageSize] = useState(() => pageSizeOf(profile));
  const [starting, setStarting] = useState(false);
  // "Start workflow" from the palette opens this tab and asks it for the sheet.
  const request = useSheetRequest(profile.id, "startWorkflow");
  useEffect(() => {
    if (request.waiting && active && connId !== null) {
      request.take();
      setStarting(true);
    }
  }, [request, active, connId]);

  const load = useCallback(
    async (ns: string, q: string) => {
      if (connId === null) return;
      const mine = ++generation.current;
      setLoading(true);
      setError(null);
      setInvalid(null);
      try {
        const [page, total] = await Promise.all([
          client.temporal.workflows.list({ connId, namespace: ns, query: q, pageSize, nextPageToken: null }),
          client.temporal.workflows.count({ connId, namespace: ns, query: q }).then((c) => c.count, () => null),
        ]);
        if (mine !== generation.current) return;
        setRows(page.executions);
        collectValues(page.executions, seen.current);
        rememberQuery(profile.id, ns, q);
        setNext(page.nextPageToken ?? null);
        tokens.current = page.nextPageToken ? [null, page.nextPageToken] : [null];
        setPage(1);
        setCount(total);
      } catch (e) {
        if (mine !== generation.current) return;
        const described = note(e);
        setRows([]);
        setNext(null);
        setCount(null);
        if (described.kind === "Invalid") setInvalid(described.title);
        else setError(described);
      } finally {
        if (mine === generation.current) setLoading(false);
      }
    },
    [client, connId, note, pageSize, profile.id],
  );

  // Paging by token (Open question 45 (i)): tokens[i] fetches page i + 1; Previous reuses the
  // tokens already seen, and there is no jump to page n, which the visibility API cannot do.
  const goPage = async (target: number) => {
    const token = tokens.current[target - 1];
    if (connId === null || target < 1 || token === undefined) return;
    const mine = generation.current;
    setLoading(true);
    try {
      const result = await client.temporal.workflows.list({ connId, namespace, query, pageSize, nextPageToken: token });
      if (mine !== generation.current) return;
      setRows(result.executions);
      collectValues(result.executions, seen.current);
      setNext(result.nextPageToken ?? null);
      if (result.nextPageToken) tokens.current[target] = result.nextPageToken;
      setPage(target);
    } catch (e) {
      if (mine === generation.current) setError(note(e));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  };

  // Load when the connection, the namespace or the shown query changes.
  useEffect(() => {
    void load(namespace, query);
  }, [load, namespace, query]);

  // The namespaces of the cluster, for the picker.
  useEffect(() => {
    if (connId === null) return;
    let live = true;
    client.temporal.namespaces.list({ connId }).then(
      (list) => live && setNamespaces(list),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, connId]);

  // The namespace's search attributes, for the query's suggestions (the built-in ones when the
  // server does not list them; nothing when the call fails, and the editor still works).
  useEffect(() => {
    if (connId === null) return;
    let live = true;
    setAttributes([]);
    client.temporal.namespaces.searchAttributes({ connId, namespace }).then(
      (out) => live && setAttributes(out.attributes),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, connId, namespace]);

  const sources = useRef({ attributes, namespace, extras: profile.extras });
  sources.current = { attributes, namespace, extras: profile.extras };
  const completion = useMemo(
    () =>
      visibilityCompletion(() => ({
        attributes: sources.current.attributes,
        values: seen.current,
        recent: recentQueries(profile.id, sources.current.namespace),
        saved: savedQueriesOf(sources.current.extras),
      })),
    [profile.id],
  );

  const run = () => {
    const q = draft.trim();
    if (q === query) void load(namespace, q);
    else show(namespace, q);
  };
  const refresh = () => void load(namespace, query);
  useTabActions({ primary: run, refresh });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const chip = statusOf(draft);
  // The server's error belongs to the query that ran; it is marked while the text is still that query.
  // The edges and the marker go once the text is no longer the query that failed (TSK-94).
  const stillInvalid = invalid !== null && draft.trim() === query;
  const marker = stillInvalid ? queryErrorMarker(invalid, draft) : null;
  const markers = marker ? [marker] : undefined;
  const names = namespaces.length > 0 ? namespaces.map((n) => n.name) : [namespace];
  if (!names.includes(namespace)) names.push(namespace);
  const first = (page - 1) * pageSize + 1;
  const running = rows.filter((w) => w.status === "Running").length;
  const pickStatus = (picked: WorkflowStatus | null) => {
    const q = withStatus(draft, picked);
    setDraft(q);
    if (q === query) void load(namespace, q);
    else show(namespace, q);
  };

  const columns = shownColumns(choice);
  const workflowPlace = (w: WorkflowRow) => ({ kind: "temporal.workflow", params: { namespace, workflowId: w.workflowId, runId: w.runId }, title: w.workflowId });
  /** A workflow in this tab (DOC-21 §3.7), or another with Mod or the middle button. */
  const openWorkflow = (w: WorkflowRow, event?: LinkEvent) => go(workflowPlace(w), event);
  const copy = async (value: string, what: string) => {
    try {
      await navigator.clipboard.writeText(value);
      notify({ title: i18n.t(($) => $.copy.copied, { ns: "shell", what }), description: value.length > 64 ? `${value.slice(0, 61)}…` : value, type: "success" });
    } catch {
      notify({ title: i18n.t(($) => $.copy.failed, { ns: "shell", what }), description: i18n.t(($) => $.copy.failedDetail, { ns: "shell" }), type: "warning" });
    }
  };
  /** Ctrl+C on a focused row copies its workflow ID; Enter opens it. */
  const onRowKey = (e: KeyboardEvent<HTMLTableRowElement>, w: WorkflowRow) => {
    if (e.target !== e.currentTarget) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
      void copy(w.workflowId, t(($) => $.noun.workflowId));
      e.preventDefault();
    } else if (e.key === "Enter") {
      openWorkflow(w, e);
      e.preventDefault();
    }
  };
  const cell = (c: WorkflowColumn, w: WorkflowRow): ReactNode => {
    switch (c) {
      case "status":
        return (
          <TableCell key={c}>
            <Badge appearance="tint" variant={STATUS_VARIANT[w.status]}>{statusLabel(w.status)}</Badge>
          </TableCell>
        );
      case "type":
        return <TableCell key={c}>{w.workflowType}</TableCell>;
      case "start":
        return (
          <TableCell key={c} className="whitespace-nowrap" title={formatTime(w.startTime)}>
            {formatShortTime(w.startTime)}
          </TableCell>
        );
      case "close":
        return (
          <TableCell key={c} className="whitespace-nowrap" title={w.closeTime ? formatTime(w.closeTime) : undefined}>
            {w.closeTime ? formatShortTime(w.closeTime) : <span className="text-fg-muted">—</span>}
          </TableCell>
        );
      case "duration":
        return (
          <TableCell key={c} align="end">
            {w.durationMs === undefined ? "" : formatDuration(w.durationMs)}
          </TableCell>
        );
      case "taskQueue":
        return (
          <TableCell key={c}>
            <LinkButton place={taskQueuePlace(namespace, w.taskQueue)} onOpen={(e) => go(taskQueuePlace(namespace, w.taskQueue), e)}>
              {w.taskQueue}
            </LinkButton>
          </TableCell>
        );
      case "history":
        return (
          <TableCell key={c} align="end">
            {formatCount(w.historyLength)}
          </TableCell>
        );
      case "runId":
        return (
          <TableCell key={c}>
            <span className="flex items-center gap-inline-xs">
              <span className="font-mono text-code text-fg-muted" title={w.runId}>
                {w.runId.slice(0, 8)}
              </span>
              <CopyButton value={w.runId} what={t(($) => $.noun.runId)} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />
            </span>
          </TableCell>
        );
    }
  };

  return (
    <Page>
      <PageHeader
        title={t(($) => $.list.title)}
        subtitle={
          <>
            <Trans t={t} i18nKey={($) => $.list.subtitle} values={{ profile: profile.name, namespace }} components={{ ns: <span className="text-body-1-strong text-fg" /> }} />
            {count !== null ? (
              <span role="status">
                {" "}
                · {t(($) => $.list.count, { count })}
              </span>
            ) : null}
            {running > 0 ? ` · ${t(($) => $.list.running, { count: running })}` : ""}
          </>
        }
        actions={
          <>
            <Button appearance="subtle" onClick={refresh} aria-label={t(($) => $.list.refresh)} loading={loading && rows.length > 0}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.list.refresh)}
            </Button>
            <SaveQueryButton
              query={query}
              saved={savedQueriesOf(profile.extras)}
              disabled={updateProfile === undefined}
              onSave={(name) => (updateProfile ? updateProfile((r) => ({ ...r, extras: { ...r.extras, savedQueries: withSaved(savedQueriesOf(r.extras), name, query) } })) : Promise.resolve())}
              onRemove={(name) => (updateProfile ? updateProfile((r) => ({ ...r, extras: { ...r.extras, savedQueries: savedQueriesOf(r.extras).filter((q) => q.name !== name) } })) : Promise.resolve())}
            />
            <Button appearance="primary" onClick={() => setStarting(true)}>
              <Icon icon={Add} /> {t(($) => $.action.startWorkflow)}
            </Button>
          </>
        }
      />
      <StartWorkflowSheet
        open={starting}
        onOpenChange={setStarting}
        client={client}
        connId={connId}
        profile={profile}
        namespace={namespace}
        suggestions={{ types: [...new Set(rows.map((w) => w.workflowType))], queues: [...new Set(rows.map((w) => w.taskQueue))] }}
        note={note}
        onStarted={refresh}
        onOpenWorkflow={(workflowId, runId) => go({ kind: "temporal.workflow", params: { namespace, workflowId, runId }, title: workflowId })}
      />
      <form
        className="flex shrink-0 flex-col gap-stack-xs px-inset-lg pt-stack-md"
        aria-label={t(($) => $.list.queryForm)}
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        {/* Only the query is invalid: the Field is not, or the Selects would take danger edges too (TSK-94). */}
        <Field>
          {/* The Selects take their content's width (no size role is near the mockup's 168 and 176 px; Open question 45), so the query keeps the rest. */}
          <div className="flex items-center gap-inline-md">
            <Select
              aria-label={t(($) => $.list.namespace)}
              value={namespace}
              onValueChange={(v) => show(String(v), query)}
              items={Object.fromEntries(names.map((n) => [n, <FolderLabel key={n} name={n} />]))}
              className="w-auto max-w-panel-xs shrink-0"
            >
              {names.map((n) => (
                <SelectItem key={n} value={n}>
                  {n}
                </SelectItem>
              ))}
            </Select>
            <Select
              aria-label={t(($) => $.list.status)}
              value={chip ?? ANY}
              onValueChange={(v) => pickStatus(v === ANY ? null : (v as WorkflowStatus))}
              items={{ [ANY]: t(($) => $.list.statusAny), ...Object.fromEntries(STATUS_CHIPS.map((s) => [s, t(($) => $.list.statusIs, { status: statusLabel(s) })])) }}
              className="w-auto max-w-panel-xs shrink-0"
            >
              <SelectItem value={ANY}>{t(($) => $.list.anyStatus)}</SelectItem>
              {STATUS_CHIPS.map((s) => (
                <SelectItem key={s} value={s}>
                  {statusLabel(s)}
                </SelectItem>
              ))}
            </Select>
            <div className="relative flex min-w-0 flex-1">
              <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 start-0 z-1 flex items-center ps-inset-xs text-fg-muted">
                <Icon icon={Filter} className="size-icon-md" />
              </span>
              <CodeEditor
                singleLine
                language={VISIBILITY_LANGUAGE}
                aria-label={t(($) => $.list.visibilityQuery)}
                value={draft}
                onValueChange={setDraft}
                onSubmit={run}
                completion={completion}
                invalid={stillInvalid}
                markers={markers}
                placeholder='WorkflowType = "Order" AND StartTime > "2026-01-01T00:00:00Z"'
                className="min-w-0 flex-1 ps-inset-xl"
              />
            </div>
            <ColumnsButton choice={choice} onChange={setChoice} />
            <Button type="submit" appearance="primary" loading={loading}>
              <Icon icon={Play} /> {t(($) => $.list.run)}
            </Button>
          </div>
          {invalid ? (
            <FieldError match>
              <Badge appearance="tint" variant="danger">{t(($) => $.list.invalid)}</Badge> {invalid}
            </FieldError>
          ) : null}
        </Field>
      </form>
      <PageRegion>
        {error ? <ErrorState error={error} onRetry={refresh} /> : null}
        {loading && rows.length === 0 ? (
          <LoadingRows label={t(($) => $.list.loading)} />
        ) : rows.length === 0 && !error && !invalid ? (
          <EmptyLine>{query === "" ? t(($) => $.list.empty, { namespace }) : t(($) => $.list.noMatch)}</EmptyLine>
        ) : rows.length > 0 ? (
          <>
            <ContextMenu>
              <ContextMenuTrigger
                render={<div className="contents" />}
                onContextMenu={(e) => {
                  // This row menu holds the place items; the tab's place menu stays shut.
                  e.stopPropagation();
                  const key = (e.target as HTMLElement).closest("tr[data-key]")?.getAttribute("data-key");
                  setMenuRow(rows.find((w) => `${w.workflowId}/${w.runId}` === key) ?? null);
                }}
              >
                <Table aria-label={t(($) => $.list.title)} className={cn("min-h-0 flex-1", gutterTable)}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t(($) => $.column.workflowId)}</TableHead>
                      {columns.map((c) => (
                        <TableHead key={c} align={c === "duration" || c === "history" ? "end" : "start"}>
                          {WORKFLOW_COLUMNS.find((x) => x.id === c)!.label}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((w) => (
                      <TableRow key={`${w.workflowId}/${w.runId}`} data-key={`${w.workflowId}/${w.runId}`} tabIndex={0} onKeyDown={(e) => onRowKey(e, w)} className="group">
                        <TableCell>
                          <span className="flex items-center gap-inline-xs">
                            <LinkButton place={workflowPlace(w)} onOpen={(e) => openWorkflow(w, e)}>
                              {w.workflowId}
                            </LinkButton>
                            <PlaceRowButton place={workflowPlace(w)} />
                            <CopyButton value={w.workflowId} what={t(($) => $.noun.workflowId)} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />
                          </span>
                        </TableCell>
                        {columns.map((c) => cell(c, w))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ContextMenuTrigger>
              <ContextMenuContent>
                {menuRow ? (
                  <>
                    {links ? (
                      <PlaceMenuItems links={links} place={workflowPlace(menuRow)} />
                    ) : (
                      <ContextMenuItem onClick={() => openTab(workflowPlace(menuRow))}>
                        <Icon icon={Window} /> {t(($) => $.list.openNewTab)}
                      </ContextMenuItem>
                    )}
                    <ContextMenuSeparator />
                    <ContextMenuItem onClick={() => void copy(menuRow.workflowId, t(($) => $.noun.workflowId))}>
                      <Icon icon={Copy} /> {t(($) => $.list.copyWorkflowId)}
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => void copy(menuRow.runId, t(($) => $.noun.runId))}>
                      <Icon icon={Copy} /> {t(($) => $.list.copyRunId)}
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => void copy(JSON.stringify(menuRow, null, 2), t(($) => $.noun.rowJson))}>
                      <Icon icon={Copy} /> {t(($) => $.list.copyJson)}
                    </ContextMenuItem>
                  </>
                ) : null}
              </ContextMenuContent>
            </ContextMenu>
            <PageFooter>
              <span className="whitespace-nowrap">{t(($) => $.list.rowsPerPage)}</span>
              <Select aria-label={t(($) => $.list.rowsPerPage)} size="small" className="w-auto shrink-0" value={String(pageSize)} onValueChange={(v) => setPageSize(Number(v))} items={Object.fromEntries(PAGE_SIZES.map((n) => [String(n), String(n)]))}>
                {PAGE_SIZES.map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n}
                  </SelectItem>
                ))}
              </Select>
              <Pager
                range={
                  count !== null
                    ? t(($) => $.list.rangeOf, { from: formatCount(first), to: formatCount(first + rows.length - 1), total: formatCount(count) })
                    : t(($) => $.list.range, { from: formatCount(first), to: formatCount(first + rows.length - 1) })
                }
                page={page}
                hasPrev={page > 1}
                hasNext={next !== null}
                busy={loading}
                onFirst={() => void goPage(1)}
                onPrev={() => void goPage(page - 1)}
                onNext={() => void goPage(page + 1)}
              />
            </PageFooter>
          </>
        ) : null}
      </PageRegion>
    </Page>
  );
}
