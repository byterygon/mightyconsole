// A workflow's Relations view (DOC-21 §9.3 "Workflow: Relations", TSK-104): its parent, children,
// the signals and cancels between it and other workflows, and its runs, as a graph (GraphView, left
// to right) and as lists. Whole family draws every workflow under the root (RootWorkflowId); Direct
// only one level each way. Loaded when the view is first shown, again when the scope changes.
import type { LinkEvent } from "../types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Field, FieldLabel } from "@/components/ui/field";
import { GraphView, type GraphViewEdge, type GraphViewNode } from "@/components/ui/graph-view";
import { Icon } from "@/components/ui/icon";
import { Resizable, ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CopyButton, LinkButton } from "@/app/page";
import { ErrorState, LoadingRows } from "@/app/states";
import { List } from "@/lib/icons";
import type { RelationNode, RelationScope, RelationSignal, WorkflowRelations, WorkflowStatus } from "@/gen/api";
import type { MightyClient } from "@/app/client";
import type { DescribedError } from "../types";
import { STATUS_TONE, formatDuration, formatTime, statusLabel } from "./format";
import { spanText } from "./history";
import { workflowPlace } from "./places";

export interface RelationsPanelProps {
  client: MightyClient;
  connId: string | null;
  namespace: string;
  workflowId: string;
  runId: string;
  /** The view is shown: the first time loads it. */
  active: boolean;
  /** Grows with the history (its event count): the relations are read again. */
  version: number;
  now: number;
  note(error: unknown): DescribedError;
  onOpenWorkflow(workflowId: string, runId?: string, event?: LinkEvent): void;
  onListWorkflows(query: string): void;
}

/** "Running · OrderWorkflow", or "Not found" for a workflow the server no longer has. */
export function nodeDetail(n: RelationNode): string {
  if (n.missing) return i18n.t(($) => $.relations.notFound, { ns: "temporal" });
  return [relationStatus(n.status), n.workflowType].filter(Boolean).join(" · ");
}

/** A status as the relations say it: a child only initiated (or refused) has not started. */
function relationStatus(s: WorkflowStatus): string {
  return s === "Unspecified" ? i18n.t(($) => $.relations.notStarted, { ns: "temporal" }) : statusLabel(s);
}

/** The graph's boxes and arrows; without signals, the arrows of signals and cancels and the boxes only they bring. */
export function graphOf(r: WorkflowRelations, signals: boolean): { nodes: GraphViewNode[]; edges: GraphViewEdge[] } {
  const shown = r.nodes.filter((n) => signals || n.level !== undefined);
  const nodes = shown.map((n): GraphViewNode => ({ id: n.workflowId, label: n.workflowId, detail: nodeDetail(n), tone: n.missing ? "neutral" : STATUS_TONE[n.status], ...(n.current ? { emphasis: true } : {}) }));
  const edges = r.edges
    .filter((e) => signals || e.kind === "child")
    .map((e): GraphViewEdge => (e.kind === "child" ? { source: e.from, target: e.to } : { source: e.from, target: e.to, dashed: true, label: e.label ?? e.kind }));
  return { nodes, edges };
}

/** The bar's words: "Root checkout-9912 · 6 workflows in 3 levels". */
export function summaryOf(r: WorkflowRelations): string {
  const f = r.family;
  if (f.scope === "family") {
    const root = r.rootWorkflowId ?? r.workflow.workflowId;
    const workflows = i18n.t(($) => $.relations.workflows, { ns: "temporal", count: f.drawn });
    const levels = i18n.t(($) => $.relations.levels, { ns: "temporal", count: f.levels });
    if (f.notDrawn === 0) return i18n.t(($) => $.relations.family, { ns: "temporal", root, workflows, levels });
    const more = i18n.t(($) => $.relations.notDrawn, { ns: "temporal", count: f.notDrawn });
    return i18n.t(($) => $.relations.familyMore, { ns: "temporal", root, workflows, levels, more });
  }
  const children = i18n.t(($) => $.relations.children, { ns: "temporal", count: r.children.length });
  return r.parent ? i18n.t(($) => $.relations.direct, { ns: "temporal", children }) : i18n.t(($) => $.relations.noParent, { ns: "temporal", children });
}

const CLOSE_POLICY: Record<string, () => string> = {
  Terminate: () => i18n.t(($) => $.relations.policyTerminate, { ns: "temporal" }),
  Abandon: () => i18n.t(($) => $.relations.policyAbandon, { ns: "temporal" }),
  RequestCancel: () => i18n.t(($) => $.relations.policyCancel, { ns: "temporal" }),
};

function shortRun(runId: string): string {
  return runId.length > 13 ? `${runId.slice(0, 8)}…` : runId;
}

function StatusBadge({ status, missing }: { status: WorkflowStatus; missing?: boolean }) {
  return (
    <Badge appearance="tint" variant={missing ? "neutral" : STATUS_TONE[status]}>
      {missing ? i18n.t(($) => $.relations.notFound, { ns: "temporal" }) : relationStatus(status)}
    </Badge>
  );
}

function SideHead({ title, count }: { title: string; count?: number }) {
  return (
    <h3 className="flex items-center gap-inline-xs text-body-1-strong text-fg">
      {title}
      {count !== undefined ? <span className="text-body-1 text-fg-muted">{count}</span> : null}
    </h3>
  );
}

export function RelationsPanel({ client, connId, namespace, workflowId, runId, active, version, now, note, onOpenWorkflow, onListWorkflows }: RelationsPanelProps) {
  const { t, i18n: ui } = useTranslation("temporal");
  const [scope, setScope] = useState<RelationScope>("family");
  const [signals, setSignals] = useState(true);
  const [data, setData] = useState<WorkflowRelations | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [wanted, setWanted] = useState(false);

  useEffect(() => {
    if (active) setWanted(true);
  }, [active]);

  const load = useCallback(async () => {
    if (connId === null) return;
    setLoading(true);
    setError(null);
    try {
      const out = await client.temporal.workflows.relations({ connId, namespace, workflowId, runId: runId || null, scope });
      setData(out);
    } catch (e) {
      setError(note(e));
    } finally {
      setLoading(false);
    }
  }, [client, connId, namespace, workflowId, runId, scope, note]);

  // Again when the scope changes, and a moment after the history grows (a child started or closed,
  // a signal arrived).
  const loaded = useRef(false);
  useEffect(() => {
    if (!wanted) return undefined;
    if (!loaded.current) {
      loaded.current = true;
      void load();
      return undefined;
    }
    const timer = setTimeout(() => void load(), 1000);
    return () => clearTimeout(timer);
  }, [wanted, load, version]);

  // The boxes' words are in the UI's language.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const graph = useMemo(() => (data ? graphOf(data, signals) : { nodes: [], edges: [] }), [data, signals, ui.language]);
  const byId = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.workflowId, n])), [data]);
  const picked = selected ? byId.get(selected) : undefined;
  const open = (id: string, run?: string, event?: LinkEvent) => {
    if (id === workflowId && (!run || run === runId)) return;
    const target = run || byId.get(id)?.runId || undefined;
    if (event) onOpenWorkflow(id, target, event);
    else onOpenWorkflow(id, target);
  };

  if (error && !data) return <ErrorState error={error} onRetry={() => void load()} />;
  if (!data) return <LoadingRows label={t(($) => $.relations.loading)} />;

  const family = data.family;
  const effectiveScope = family.scope;
  const workflowLink = (id: string, run?: string) =>
    id === workflowId ? (
      <span className="truncate font-mono text-code">{id}</span>
    ) : (
      <LinkButton className="font-mono text-code" place={workflowPlace(namespace, id, run || byId.get(id)?.runId)} onOpen={(e) => open(id, run, e)}>
        {id}
      </LinkButton>
    );
  const runLink = (run: string) =>
    run === runId ? (
      <span className="font-mono text-code">{t(($) => $.relations.thisRun, { run: shortRun(run) })}</span>
    ) : (
      <LinkButton className="font-mono text-code" title={run} place={workflowPlace(namespace, workflowId, run)} onOpen={(e) => onOpenWorkflow(workflowId, run, e)}>
        {shortRun(run)}
      </LinkButton>
    );
  const childExtra = (c: WorkflowRelations["children"][number]): string => {
    if (c.failure) return c.failure;
    const n = byId.get(c.workflowId);
    if (c.status === "Running" && c.startTime) return t(($) => $.relations.runningFor, { span: spanText(now - Date.parse(c.startTime!)) });
    if (n?.durationMs !== undefined) return formatDuration(n.durationMs);
    return c.status === "Unspecified" ? t(($) => $.relations.notStartedYet) : "";
  };
  const signalText = (s: RelationSignal) => [s.kind === "cancel" ? t(($) => $.relations.cancel) : s.signalName ?? t(($) => $.relations.signal), t(($) => $.relations.event, { id: s.eventId }), s.outcome ?? ""].filter(Boolean).join(" · ");
  const received = data.signals.filter((s) => s.direction === "received");
  const sent = data.signals.filter((s) => s.direction === "sent");
  const parentNode = data.parent ? byId.get(data.parent.workflowId) : undefined;
  const runs = data.runs;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="group" aria-label={t(($) => $.relations.label)} className="flex shrink-0 flex-wrap items-center gap-inline-md border-b border-border-subtle px-inset-lg py-stack-sm">
        <ToggleGroup aria-label={t(($) => $.relations.scope)} size="small" value={[effectiveScope]} onValueChange={(v) => v[0] && setScope(v[0] as RelationScope)}>
          {family.supported ? (
            <ToggleGroupItem value="family">{t(($) => $.relations.wholeFamily)}</ToggleGroupItem>
          ) : (
            <Tooltip>
              <TooltipTrigger render={<ToggleGroupItem value="family" disabled />}>{t(($) => $.relations.wholeFamily)}</TooltipTrigger>
              <TooltipContent>{t(($) => $.relations.cannotList, { reason: family.reason ?? "no RootWorkflowId" })}</TooltipContent>
            </Tooltip>
          )}
          <ToggleGroupItem value="direct">{t(($) => $.relations.directOnly)}</ToggleGroupItem>
        </ToggleGroup>
        <Field orientation="horizontal" className="shrink-0">
          <Checkbox checked={signals} onCheckedChange={(v) => setSignals(v === true)} />
          <FieldLabel className="whitespace-nowrap">{t(($) => $.relations.signals)}</FieldLabel>
        </Field>
        <span className="flex-1" />
        <span className="text-body-1 text-fg-muted" aria-live="polite">
          {loading ? t(($) => $.relations.busy) : summaryOf(data)}
        </span>
        <Button size="small" appearance="subtle" disabled={!family.query} onClick={() => family.query && onListWorkflows(family.query)}>
          <Icon icon={List} /> {t(($) => $.relations.listThem)}
        </Button>
      </div>
      {error ? <ErrorState error={error} onRetry={() => void load()} /> : null}
      {!family.supported && family.reason ? <p className="shrink-0 px-inset-lg pt-stack-sm text-caption-1 text-fg-muted">{t(($) => $.relations.directReason, { reason: family.reason })}</p> : null}
      <Resizable orientation="horizontal" className="min-h-0 flex-1" aria-label={t(($) => $.relations.region)}>
        <ResizablePanel defaultSize={64} minSize={35} className="flex min-h-0 min-w-0 flex-col gap-stack-sm px-inset-lg py-inset-md">
          <GraphView
            nodes={graph.nodes}
            edges={graph.edges}
            direction="LR"
            selectedId={selected}
            onNodeSelect={(id) => setSelected(id === selected ? null : id)}
            onNodeOpen={(id) => open(id)}
            aria-label={t(($) => $.relations.graph, { workflow: workflowId })}
            className="min-h-panel-xs flex-1"
          />
          <p className="shrink-0 text-caption-1 text-fg-muted">{t(($) => $.relations.legend)}</p>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel defaultSize={36} minSize={22} className="flex min-h-0 min-w-0 flex-col">
        <aside aria-label={t(($) => $.relations.related)} className="flex min-h-0 min-w-0 flex-1 flex-col gap-stack-md overflow-y-auto px-inset-lg py-inset-md">
          {picked && !picked.current ? (
            <section aria-label={t(($) => $.relations.selected)} className="flex flex-col gap-stack-sm">
              <h3 className="flex items-center gap-inline-xs text-body-1-strong text-fg">
                <span className="truncate font-mono">{picked.workflowId}</span>
                <CopyButton value={picked.workflowId} what={t(($) => $.noun.workflowId)} />
                <StatusBadge status={picked.status} missing={picked.missing} />
              </h3>
              <DescriptionList layout="aligned">
                <Item term={t(($) => $.relations.type)}>{picked.workflowType || "—"}</Item>
                <Item term={t(($) => $.relations.started)}>{formatTime(picked.startTime) || "—"}</Item>
                {picked.closeTime ? <Item term={t(($) => $.relations.closed)}>{formatTime(picked.closeTime)}</Item> : null}
                {picked.durationMs !== undefined ? <Item term={t(($) => $.relations.duration)}>{formatDuration(picked.durationMs)}</Item> : null}
                {picked.failure ? <Item term={t(($) => $.relations.failure)}>{picked.failure}</Item> : null}
                {picked.runId ? <Item term={t(($) => $.relations.runId)}>{<span className="font-mono text-code">{picked.runId}</span>}</Item> : null}
              </DescriptionList>
              {!picked.missing ? (
                <Button size="small" appearance="secondary" className="self-start" onClick={(e) => open(picked.workflowId, picked.runId, e)}>
                  {t(($) => $.relations.open)}
                </Button>
              ) : null}
            </section>
          ) : null}
          <section aria-label={t(($) => $.relations.parent)} className="flex flex-col gap-stack-sm">
            <SideHead title={t(($) => $.relations.parent)} />
            {data.parent ? (
              <RelRow link={workflowLink(data.parent.workflowId, data.parent.runId)} status={parentNode?.status ?? "Unspecified"} missing={parentNode?.missing} extra={[parentNode?.workflowType, data.parent.parentClosePolicy ? CLOSE_POLICY[data.parent.parentClosePolicy]?.() ?? data.parent.parentClosePolicy : ""].filter(Boolean).join(" · ")} />
            ) : (
              <p className="text-body-1 text-fg-muted">{t(($) => $.relations.topLevel)}</p>
            )}
          </section>
          <section aria-label={t(($) => $.relations.childrenTitle)} className="flex flex-col gap-stack-sm">
            <SideHead title={t(($) => $.relations.childrenTitle)} count={data.children.length} />
            {data.children.length === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.relations.none)}</p> : null}
            {data.children.map((c) => (
              <RelRow key={c.initiatedEventId} link={workflowLink(c.workflowId, c.runId)} status={c.status} extra={[c.workflowType, childExtra(c)].filter(Boolean).join(" · ")} />
            ))}
          </section>
          <section aria-label={t(($) => $.relations.signalsTitle)} className="flex flex-col gap-stack-sm">
            <SideHead title={t(($) => $.relations.signalsTitle)} />
            <DescriptionList layout="aligned">
              <Item term={t(($) => $.relations.received)}>
                {received.length === 0 ? (
                  <span className="text-fg-muted">{t(($) => $.relations.noneReceived)}</span>
                ) : (
                  <ul className="flex flex-col gap-stack-xs">
                    {received.map((s) => (
                      <li key={s.eventId} className="flex min-w-0 flex-wrap items-center gap-x-inline-xs">
                        {workflowLink(s.workflowId, s.runId)}
                        <span className="text-fg-muted">· {signalText(s)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Item>
              <Item term={t(($) => $.relations.sent)}>
                {sent.length === 0 ? (
                  <span className="text-fg-muted">{t(($) => $.relations.none)}</span>
                ) : (
                  <ul className="flex flex-col gap-stack-xs">
                    {sent.map((s) => (
                      <li key={s.eventId} className="flex min-w-0 flex-wrap items-center gap-x-inline-xs">
                        {workflowLink(s.workflowId, s.runId)}
                        <span className="text-fg-muted">· {signalText(s)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Item>
            </DescriptionList>
          </section>
          <section aria-label={t(($) => $.relations.runs)} className="flex flex-col gap-stack-sm">
            <SideHead title={t(($) => $.relations.runs)} />
            <DescriptionList layout="aligned">
              <Item term={t(($) => $.relations.thisRunTerm)}>
                {runs.continuedFrom ? (
                  <span className="flex items-center gap-inline-xs">
                    {t(($) => $.relations.continuedFrom)} {runLink(runs.continuedFrom.runId)}
                    {runs.continuedFrom.initiator ? <span className="text-fg-muted">· {initiatorText(runs.continuedFrom.initiator)}</span> : null}
                  </span>
                ) : runs.resetFrom ? (
                  t(($) => $.relations.madeByReset)
                ) : (
                  t(($) => $.relations.first)
                )}
                {runs.continuedAs ? (
                  <span className="flex items-center gap-inline-xs">
                    {t(($) => $.relations.continuedAs)} {runLink(runs.continuedAs.runId)}
                    {runs.continuedAs.initiator ? <span className="text-fg-muted">· {initiatorText(runs.continuedAs.initiator)}</span> : null}
                  </span>
                ) : (
                  <span className="block text-fg-muted">{t(($) => $.relations.notContinued)}</span>
                )}
              </Item>
              {runs.firstRunId ? <Item term={t(($) => $.relations.firstRun)}>{runLink(runs.firstRunId)}</Item> : null}
              <Item term={t(($) => $.relations.resetFrom)}>{runs.resetFrom ? runLink(runs.resetFrom) : <span className="text-fg-muted">{t(($) => $.relations.none)}</span>}</Item>
              <Item term={t(($) => $.relations.resetTo)}>{runs.resetTo ? runLink(runs.resetTo) : <span className="text-fg-muted">{t(($) => $.relations.none)}</span>}</Item>
            </DescriptionList>
          </section>
        </aside>
        </ResizablePanel>
      </Resizable>
    </div>
  );
}

function initiatorText(initiator: string): string {
  return initiator === "Workflow" ? "continue-as-new" : initiator === "Retry" ? i18n.t(($) => $.relations.retry, { ns: "temporal" }) : initiator === "CronSchedule" ? "cron" : initiator;
}

function Item({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <DescriptionListItem>
      <DescriptionListTerm>{term}</DescriptionListTerm>
      <DescriptionListDetails className="min-w-0">{children}</DescriptionListDetails>
    </DescriptionListItem>
  );
}

function RelRow({ link, status, missing, extra }: { link: React.ReactNode; status: WorkflowStatus; missing?: boolean | undefined; extra: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-inline-sm">
      {link}
      <StatusBadge status={status} missing={missing ?? false} />
      {extra ? <span className="min-w-0 text-body-1 text-fg-muted">{extra}</span> : null}
    </div>
  );
}
