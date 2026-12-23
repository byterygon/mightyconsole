// `temporal.schedule { namespace, scheduleId }` (DOC-21 §9.3 "Schedule", TSK-104): one schedule.
// The header: Trigger now, Pause… or Unpause… with a note, Edit (the schedule sheet), and in the
// menu Backfill…, Copy as JSON, Copy as CLI command and Delete…. The facts: the spec in words, the
// next run, the policies and the counts. Tabs: Runs (the workflows it started and the times it did
// not run, paged by token), Upcoming (the next 20 times from the server), Spec and action, JSON. The
// side: the next five times, the action and the note.
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { linkTo } from "@/app/tab-view";
import { recall, remember } from "@/app/step-memory";
import type { LinkEvent } from "../types";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { JsonView } from "@/app/json-view";
import { Resizable, ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths } from "@/app/table-prefs";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyButton, LinkButton, NoticeContext, Page, PageFooter, PageHeader, Pager, gutterTable } from "@/app/page";
import { EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { cn } from "@/lib/cn";
import type { ScheduleDetail, ScheduleOverlap, ScheduleRun, ScheduleRunsOutput } from "@/gen/api";
import { ArrowClockwise, CalendarClock, Clock, Code, Copy, Delete, Edit, History, MoreHorizontal, Pause, Play } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { BackfillDialog, DeleteScheduleDialog, PauseDialog, TriggerDialog, useAction } from "./ActionDialogs";
import { scheduleCommand } from "./cli";
import { STATUS_TONE, formatCount, formatDuration, formatShortTime, formatTime, statusLabel } from "./format";
import { Trans, useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { spanText } from "./history";
import { addressOf, tlsOf } from "./profile";
import { formatRun } from "./schedule-preview";
import { ScheduleSheet } from "./ScheduleSheet";
import { workflowPlace } from "./places";
import { deniedItem, useGateFor } from "@/app/access-ui";

const text = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const num = (value: unknown): number => Number(text(value) || 0) || 0;

/** How often, and for how long, the tab follows a Trigger now, Pause or Unpause until the server shows its effect (TSK-132). */
export const FOLLOW_EVERY_MS = 1500;
export const FOLLOW_FOR_MS = 30_000;

/** What moves when the server takes an action or skips one: the actions taken plus those skipped. */
const progress = (info: Record<string, unknown>): number => num(info["actionCount"]) + num(info["overlapSkipped"]);

/** Temporal rate limits a query on a schedule's workflow that has not run its first task yet ("consistent query buffer is full"); the same call works a moment later, so a call asks again this many times. */
export const BUSY_RETRIES = 4;

/** `call`, asked again a moment later while Temporal answers ResourceExhausted (what the user would do with Retry); stops asking once `stale()`. */
async function whenBusy<T>(call: () => Promise<T>, note: TabProps["note"], stale: () => boolean): Promise<T> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await call();
    } catch (e) {
      if (tries >= BUSY_RETRIES || stale() || note(e).remoteCode !== "ResourceExhausted") throw e;
      await new Promise((r) => setTimeout(r, FOLLOW_EVERY_MS));
    }
  }
}

/** Runs per page of the Runs tab. */
export const RUNS_PAGE = 20;
const UPCOMING = 20;

type View = "runs" | "upcoming" | "spec" | "json";
type Dialog = "pause" | "unpause" | "trigger" | "delete" | "edit" | "backfill" | null;

/** "48 · 1 skipped · 0 missed", from the schedule's info. */
export function actionsWords(info: Record<string, unknown>): string {
  const dropped = num(info["bufferDropped"]);
  return [
    formatCount(num(info["actionCount"])),
    i18n.t(($) => $.scheduleTab.skipped, { ns: "temporal", n: formatCount(num(info["overlapSkipped"])) }),
    i18n.t(($) => $.scheduleTab.missed, { ns: "temporal", n: formatCount(num(info["missedCatchupWindow"])) }),
    dropped > 0 ? i18n.t(($) => $.scheduleTab.dropped, { ns: "temporal", n: formatCount(dropped) }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-stack-xs">
      <dt className="text-caption-1 text-fg-muted">{label}</dt>
      <dd className="m-0 flex items-center gap-inline-xs text-body-1 text-fg">{children}</dd>
    </div>
  );
}

function Item({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <DescriptionListItem>
      <DescriptionListTerm>{term}</DescriptionListTerm>
      <DescriptionListDetails className="min-w-0">{children}</DescriptionListDetails>
    </DescriptionListItem>
  );
}

/** The Runs tab's pages: tokens kept as they come, Previous goes back through them. */
type KeptRuns = { runPage: number; runTokens: (string | null)[] };

function useRuns(client: TabProps["client"], connId: string | null, namespace: string, scheduleId: string, tab: TabProps["tab"], note: TabProps["note"]) {
  // The page of runs the tab's step was left on (TSK-220): a run's workflow opened, then Back.
  const step = useRef(tab);
  step.current = tab;
  const [tokens, setTokens] = useState<(string | null)[]>(() => recall<KeptRuns>(tab).runTokens ?? [null]);
  const [page, setPage] = useState(() => recall<KeptRuns>(tab).runPage ?? 0);
  const [out, setOut] = useState<ScheduleRunsOutput | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const generation = useRef(0);
  const load = useCallback(
    // `quiet`: the auto refresh of the page shown (no spinner, the runs stay on failure, which is thrown).
    async (at: number, token: string | null, restoring = false, quiet = false): Promise<void> => {
      if (connId === null) return;
      const mine = quiet ? generation.current : ++generation.current;
      if (!quiet) {
        setLoading(true);
        setError(null);
      }
      try {
        const o = await whenBusy(() => client.temporal.schedules.runs({ connId, namespace, scheduleId, pageSize: RUNS_PAGE, nextPageToken: token }), note, () => mine !== generation.current);
        if (mine !== generation.current) return;
        setOut(o);
        setPage(at);
        setTokens((t) => {
          const next = t.slice(0, at + 1);
          next[at] = token;
          if (o.nextPageToken) next[at + 1] = o.nextPageToken;
          return next;
        });
      } catch (e) {
        if (mine !== generation.current) return;
        // A remembered token the server no longer takes.
        if (restoring && at > 0) return load(0, null);
        if (quiet) throw e;
        setError(note(e));
      } finally {
        if (!quiet && mine === generation.current) setLoading(false);
      }
    },
    [client, connId, namespace, scheduleId, note],
  );
  useEffect(() => {
    if (out) remember(step.current, { runPage: page, runTokens: tokens });
  }, [out, page, tokens]);
  useEffect(() => {
    const kept = recall<KeptRuns>(step.current);
    const at = kept.runPage ?? 0;
    void load(at, kept.runTokens?.[at] ?? null, true);
  }, [load]);
  return {
    out,
    page,
    loading,
    error,
    hasPrev: page > 0,
    hasNext: Boolean(out?.nextPageToken),
    prev: () => void load(page - 1, tokens[page - 1] ?? null),
    next: () => out?.nextPageToken && void load(page + 1, out.nextPageToken),
    first: () => void load(0, null),
    reload: () => void load(page, tokens[page] ?? null),
    reloadQuiet: () => load(page, tokens[page] ?? null, false, true),
  };
}

export function ScheduleTab({ tab, profile, connId, client, active, useTabActions, note, openTab, go: goProp }: TabProps) {
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });

  const namespace = text(tab.params["namespace"]) || "default";
  const { t } = useTranslation("temporal");
  const overlapWords: Record<ScheduleOverlap, string> = {
    skip: t(($) => $.overlap.skipShort),
    bufferOne: t(($) => $.overlap.bufferOne),
    bufferAll: t(($) => $.overlap.bufferAll),
    cancelOther: t(($) => $.overlap.cancelOther),
    terminateOther: t(($) => $.overlap.terminateOther),
    allowAll: t(($) => $.overlap.allowAll),
  };
  const deleteGate = useGateFor("temporal.schedules.delete", t(($) => $.scheduleTab.deleting), profile, { namespace });
  const scheduleId = text(tab.params["scheduleId"]);
  const notify = useContext(NoticeContext);
  const [detail, setDetail] = useState<ScheduleDetail | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [deleted, setDeleted] = useState(false);
  const [view, setView] = useState<View>("runs");
  const [upcoming, setUpcoming] = useState<string[] | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // After Trigger now, Pause or Unpause: what the schedule shows once the server has taken it.
  const [following, setFollowing] = useState<{ taken: (d: ScheduleDetail) => boolean } | null>(null);
  const action = useAction(note);
  const generation = useRef(0);
  const runs = useRuns(client, connId, namespace, scheduleId, tab, note);

  // `quiet`: the auto refresh (no skeleton, the detail stays on failure, which is thrown).
  const load = useCallback(async (quiet = false) => {
    if (connId === null) return;
    const mine = quiet ? generation.current : ++generation.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const d = await whenBusy(() => client.temporal.schedules.describe({ connId, namespace, scheduleId }), note, () => mine !== generation.current);
      if (mine !== generation.current) return;
      setDetail(d);
      setNow(Date.now());
      // The next times from the server; the describe's own list is the fallback.
      client.temporal.schedules.matchingTimes({ connId, namespace, scheduleId, startTime: new Date().toISOString(), endTime: null, limit: UPCOMING }).then(
        (t) => {
          if (mine === generation.current) setUpcoming(t.times);
        },
        () => {
          if (mine === generation.current) setUpcoming(null);
        },
      );
    } catch (e) {
      if (mine !== generation.current) return;
      if (quiet) throw e;
      setError(note(e));
    } finally {
      if (!quiet && mine === generation.current) setLoading(false);
    }
  }, [client, connId, namespace, scheduleId, note]);

  useEffect(() => {
    void load();
  }, [load]);
  const refresh = () => {
    void load();
    runs.reload();
  };
  useTabActions({ refresh });
  // The detail and the page of runs shown, again; not while Trigger now, Pause or Unpause is being followed.
  const auto = useAutoRefresh({
    kind: tab.kind,
    defaultMs: 0,
    active,
    enabled: connId !== null && !deleted && following === null && !loading && !runs.loading,
    data: detail,
    run: async () => {
      await Promise.all([load(true), runs.reloadQuiet()]);
    },
    note,
  });
  // Temporal takes a trigger, a pause or an unpause as a signal to the schedule's workflow, which
  // counts the run or flips the state a moment later (and the run reaches visibility later still),
  // so one reload right after the action can show nothing new. Describe again until the schedule
  // shows it, then reload Runs once; give up after FOLLOW_FOR_MS.
  const runsReload = runs.reload;
  useEffect(() => {
    if (following === null) return;
    const timer = setInterval(() => void load(), FOLLOW_EVERY_MS);
    const stop = setTimeout(() => setFollowing(null), FOLLOW_FOR_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [following, load]);
  useEffect(() => {
    if (following === null || detail === null || !following.taken(detail)) return;
    setFollowing(null);
    runsReload();
  }, [following, detail, runsReload]);

  const close = () => {
    setDialog(null);
    action.clear();
  };
  const done = () => {
    close();
    refresh();
  };
  const ref = { connId: connId ?? "", namespace, scheduleId };
  const copy = async (value: string, done: string, failed: string) => {
    try {
      await navigator.clipboard.writeText(value);
      notify({ title: done, description: value.length > 64 ? `${value.slice(0, 61)}…` : value, type: "success" });
    } catch {
      notify({ title: failed, description: t(($) => $.sheet.clipboardRefused), type: "warning" });
    }
  };
  const openWorkflow = (workflowId: string, runId?: string, event?: LinkEvent) => go(workflowPlace(namespace, workflowId, runId), event);

  if (deleted) return <EmptyPart icon={CalendarClock} title={t(($) => $.scheduleTab.deleted, { id: scheduleId })} className="px-inset-lg" />;
  const s = detail?.summary;
  const form = detail?.form;
  const tz = form?.spec.timezone || "UTC";
  const next = upcoming ?? s?.nextRuns ?? [];
  const nextAt = next[0] ? Date.parse(next[0]) : null;
  const created = detail ? text(detail.info["createTime"]) : "";
  const updated = detail ? text(detail.info["updateTime"]) : "";
  const definition = detail ? { spec: detail.spec, action: detail.action, policies: detail.policies, state: detail.state } : {};
  const target = { address: addressOf(profile), namespace, tls: tlsOf(profile.fields).enabled };
  const args = form?.action.args ?? [];

  return (
    <Page>
      <PageHeader
        title={scheduleId}
        adornment={
          <>
            <CopyButton value={scheduleId} what={t(($) => $.noun.scheduleId)} />
            {s ? <Badge appearance="tint" variant={s.paused ? "warning" : "success"}>{s.paused ? t(($) => $.scheduleTab.paused) : t(($) => $.scheduleTab.active)}</Badge> : null}
          </>
        }
        subtitle={
          s && form ? (
            <>
              <Trans
                t={t}
                i18nKey={($) => $.scheduleTab.subtitle}
                values={{ namespace, type: s.workflowType || "—", queue: form.action.taskQueue || "—" }}
                components={{ ns: <span className="text-body-1-strong text-fg" />, type: <span className="text-body-1-strong text-fg" />, queue: <span className="text-body-1-strong text-fg" /> }}
              />
              {created ? ` · ${t(($) => $.scheduleTab.createdAt, { time: formatShortTime(created) })}` : ""}
              {updated ? `, ${t(($) => $.scheduleTab.updatedAt, { time: formatShortTime(updated) })}` : ""}
            </>
          ) : (
            `${namespace} · ${profile.name}`
          )
        }
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="secondary" disabled={s === undefined} onClick={() => setDialog("trigger")}>
              <Icon icon={Play} /> {t(($) => $.scheduleTab.triggerNow)}
            </Button>
            {s?.paused ? (
              <Button appearance="secondary" onClick={() => setDialog("unpause")}>
                <Icon icon={Play} /> {t(($) => $.scheduleTab.unpause)}
              </Button>
            ) : (
              <Button appearance="secondary" disabled={s === undefined} onClick={() => setDialog("pause")}>
                <Icon icon={Pause} /> {t(($) => $.scheduleTab.pause)}
              </Button>
            )}
            <Button appearance="secondary" disabled={detail === null} onClick={() => setDialog("edit")}>
              <Icon icon={Edit} /> {t(($) => $.scheduleTab.edit)}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.scheduleTab.more)} disabled={detail === null} />}>
                <Icon icon={MoreHorizontal} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={refresh}>
                  <Icon icon={ArrowClockwise} /> {t(($) => $.scheduleTab.refresh)}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setDialog("backfill")}>
                  <Icon icon={History} /> {t(($) => $.scheduleTab.backfill)}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => void copy(JSON.stringify(definition, null, 2), t(($) => $.scheduleTab.copiedJson), t(($) => $.scheduleTab.copyJsonFailed))}>
                  <Icon icon={Copy} /> {t(($) => $.scheduleTab.copyJson)}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!form} onClick={() => form && void copy(scheduleCommand("create", scheduleId, form, target), t(($) => $.sheet.copiedCli), t(($) => $.sheet.copyCliFailed))}>
                  <Icon icon={Code} /> {t(($) => $.sheet.copyCli)}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setDialog("delete")} {...deniedItem(deleteGate)}>
                  <Icon icon={Delete} /> {t(($) => $.scheduleTab.delete)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      >
        {s && form && detail ? (
          <dl className="m-0 flex flex-wrap gap-x-inset-xl gap-y-stack-sm">
            <Fact label={t(($) => $.scheduleTab.runs)}>
              {s.spec} · {tz}
            </Fact>
            <Fact label={t(($) => $.scheduleTab.nextRun)}>{nextAt !== null ? t(($) => $.scheduleTab.nextIn, { time: formatShortTime(next[0]), span: spanText(Math.max(0, nextAt - now)) }) : s.paused ? t(($) => $.scheduleTab.nonePaused) : t(($) => $.scheduleTab.none)}</Fact>
            <Fact label={t(($) => $.scheduleTab.overlap)}>{overlapWords[form.policies.overlap ?? "skip"]}</Fact>
            <Fact label={t(($) => $.scheduleTab.catchup)}>{form.policies.catchupWindow || t(($) => $.scheduleTab.catchupDefault)}</Fact>
            <Fact label={t(($) => $.scheduleTab.pauseOnFailure)}>{form.policies.pauseOnFailure ? t(($) => $.scheduleTab.yes) : t(($) => $.scheduleTab.no)}</Fact>
            <Fact label={t(($) => $.scheduleTab.actionsTaken)}>{actionsWords(detail.info)}</Fact>
          </dl>
        ) : null}
      </PageHeader>
      {error ? <ErrorState error={error} onRetry={() => void load()} onRefresh={() => void load()} /> : null}
      {loading && detail === null ? <LoadingRows label={t(($) => $.scheduleTab.loading)} /> : null}
      {detail && s && form ? (
        <Tabs value={view} onValueChange={(v) => setView(v as View)} className="mt-stack-md flex min-h-0 flex-1 flex-col gap-0">
          <TabsList aria-label={t(($) => $.scheduleTab.views)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md [&_[data-slot=tabs-item]:first-child]:-ms-inline-md">
            <TabsTrigger value="runs" count={num(detail.info["actionCount"])} countLabel={[t(($) => $.tabCount.run, { count: 1 }), t(($) => $.tabCount.run, { count: 2 })]}>
              {t(($) => $.scheduleTab.runs)}
            </TabsTrigger>
            <TabsTrigger value="upcoming">{t(($) => $.scheduleTab.upcoming)}</TabsTrigger>
            <TabsTrigger value="spec">{t(($) => $.scheduleTab.specAndAction)}</TabsTrigger>
            <TabsTrigger value="json">{t(($) => $.scheduleTab.json)}</TabsTrigger>
          </TabsList>
          <Resizable orientation="horizontal" className="min-h-0 flex-1 border-t border-border-subtle" aria-label={t(($) => $.scheduleTab.region)}>
            <ResizablePanel defaultSize={66} minSize={40} className="flex min-h-0 min-w-0 flex-col">
              <TabsContent value="runs" className="flex min-h-0 flex-1 flex-col">
                <RunsTable runs={runs} nextAt={runs.page === 0 && !s.paused ? nextAt : null} now={now} namespace={namespace} onOpenWorkflow={openWorkflow} />
              </TabsContent>
              <TabsContent value="upcoming" className="min-h-0 flex-1 overflow-auto">
                {next.length === 0 ? (
                  <EmptyPart icon={CalendarClock} title={s.paused ? t(($) => $.scheduleTab.pausedNoRun) : t(($) => $.scheduleTab.noRun)} className="px-inset-lg" />
                ) : (
                  <Table aria-label={t(($) => $.scheduleTab.upcomingTable)} className={gutterTable} {...columnWidths("temporal.upcomingRuns")}>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t(($) => $.scheduleTab.time, { zone: tz })}</TableHead>
                        <TableHead>{t(($) => $.scheduleTab.yourTime)}</TableHead>
                        <TableHead className="text-end">{t(($) => $.scheduleTab.in)}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {next.map((t) => (
                        <TableRow key={t}>
                          <TableCell className="font-mono text-code">{formatRun(new Date(t), tz)}</TableCell>
                          <TableCell>{formatTime(t)}</TableCell>
                          <TableCell className="text-end">{spanText(Math.max(0, Date.parse(t) - now))}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </TabsContent>
              <TabsContent value="spec" className="min-h-0 flex-1 overflow-auto px-inset-lg py-inset-md">
                <JsonView modeKey="temporal.schedule.definition" value={definition} defaultExpandDepth={2} aria-label={t(($) => $.scheduleTab.definition)} />
              </TabsContent>
              <TabsContent value="json" className="min-h-0 flex-1 overflow-auto px-inset-lg py-inset-md">
                <JsonView modeKey="temporal.schedule.json" value={{ scheduleId, ...definition, info: detail.info }} defaultExpandDepth={1} aria-label={t(($) => $.scheduleTab.asJson)} />
              </TabsContent>
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel defaultSize={34} minSize={22} className="flex min-h-0 min-w-0 flex-col">
            <aside aria-label={t(($) => $.scheduleTab.specAndAction)} className="flex min-h-0 min-w-0 flex-1 flex-col gap-stack-md overflow-y-auto px-inset-lg py-inset-md">
              <section className="flex flex-col gap-stack-sm">
                <div className="flex flex-col gap-stack-xs">
                  <h3 className="text-body-1-strong text-fg">{t(($) => $.scheduleTab.upcoming)}</h3>
                  <p className="text-caption-1 text-fg-muted">{t(($) => $.scheduleTab.computedByServer)}</p>
                </div>
                {next.length === 0 ? (
                  <p className="text-body-1 text-fg-muted">{s.paused ? t(($) => $.scheduleTab.pausedNoRun) : t(($) => $.scheduleTab.noRun)}</p>
                ) : (
                  <ul aria-label={t(($) => $.scheduleTab.upcomingRuns)} className="flex flex-col gap-stack-xs text-body-1 text-fg">
                    {next.slice(0, 5).map((t) => (
                      <li key={t} data-at={t} className="font-mono text-code">
                        {formatRun(new Date(t), tz)}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section className="flex flex-col gap-stack-sm">
                <h3 className="text-body-1-strong text-fg">{t(($) => $.scheduleTab.action)}</h3>
                <DescriptionList layout="aligned">
                  <Item term={t(($) => $.scheduleTab.workflow)}>{form.action.workflowType || "—"}</Item>
                  <Item term={t(($) => $.sheet.taskQueue)}>{form.action.taskQueue || "—"}</Item>
                  <Item term={t(($) => $.sheet.workflowId)}>
                    <span className="font-mono text-code">{t(($) => $.scheduleTab.timedId, { id: form.action.workflowId })}</span>
                  </Item>
                  {form.action.executionTimeout ? <Item term={t(($) => $.start.executionTimeout)}>{form.action.executionTimeout}</Item> : null}
                  {form.action.runTimeout ? <Item term={t(($) => $.start.runTimeout)}>{form.action.runTimeout}</Item> : null}
                </DescriptionList>
                {args.length > 0 ? <JsonView modeKey="temporal.schedule.input" defaultMode="text" value={(args.length === 1 ? args[0] : args) as unknown} aria-label={t(($) => $.scheduleTab.input)} className="max-h-panel-md" /> : <p className="text-body-1 text-fg-muted">{t(($) => $.scheduleTab.noInput)}</p>}
              </section>
              <section className="flex flex-col gap-stack-xs">
                <h3 className="text-body-1-strong text-fg">{t(($) => $.scheduleTab.note)}</h3>
                <p className={cn("text-body-1", s.notes ? "text-fg" : "text-fg-muted")}>{s.notes || t(($) => $.scheduleTab.none)}</p>
              </section>
            </aside>
            </ResizablePanel>
          </Resizable>
        </Tabs>
      ) : null}
      {detail ? (
        <ScheduleSheet
          open={dialog === "edit"}
          onOpenChange={(o) => !o && close()}
          client={client}
          connId={connId}
          profile={profile}
          namespace={namespace}
          mode={{ kind: "edit", scheduleId, form: detail.form, conflictToken: detail.conflictToken }}
          note={note}
          onSaved={() => void load()}
          onReload={async () => {
            if (connId === null) return null;
            const fresh = await client.temporal.schedules.describe({ connId, namespace, scheduleId });
            setDetail(fresh);
            return { form: fresh.form, conflictToken: fresh.conflictToken };
          }}
        />
      ) : null}
      <PauseDialog
        open={dialog === "pause" || dialog === "unpause"}
        onOpenChange={(o) => !o && close()}
        scheduleId={scheduleId}
        pausing={dialog !== "unpause"}
        busy={action.busy}
        error={action.error}
        onConfirm={(n) => {
          const pausing = dialog !== "unpause";
          void action.run(
            () => (pausing ? client.temporal.schedules.pause({ ...ref, note: n || null, overlap: null }) : client.temporal.schedules.unpause({ ...ref, note: n || null, overlap: null })).then(() => undefined),
            () => {
              setFollowing({ taken: (d) => d.summary.paused === pausing });
              done();
            },
          );
        }}
      />
      <TriggerDialog
        open={dialog === "trigger"}
        onOpenChange={(o) => !o && close()}
        scheduleId={scheduleId}
        busy={action.busy}
        error={action.error}
        onConfirm={(overlap) =>
          void action.run(
            () => client.temporal.schedules.trigger({ ...ref, note: null, overlap }).then(() => undefined),
            () => {
              if (detail) {
                const before = progress(detail.info);
                setFollowing({ taken: (d) => progress(d.info) > before });
              }
              done();
            },
          )
        }
      />
      <BackfillDialog
        open={dialog === "backfill"}
        onOpenChange={(o) => !o && close()}
        scheduleId={scheduleId}
        busy={action.busy}
        error={action.error}
        countRuns={async (startTime, endTime) => {
          const t = await client.temporal.schedules.matchingTimes({ ...ref, startTime, endTime, limit: 1000 });
          return { count: t.times.length, truncated: t.truncated };
        }}
        onBackfill={(startTime, endTime, overlap) =>
          void action.run(
            () => client.temporal.schedules.backfill({ ...ref, startTime, endTime, overlap }).then(() => undefined),
            () => {
              done();
              notify({ title: t(($) => $.scheduleTab.backfillSent, { id: scheduleId }), description: t(($) => $.scheduleTab.backfillDetail), type: "success" });
            },
          )
        }
      />
      <DeleteScheduleDialog
        open={dialog === "delete"}
        onOpenChange={(o) => !o && close()}
        scheduleId={scheduleId}
        busy={action.busy}
        error={action.error}
        onDelete={() =>
          void action.run(
            () => client.temporal.schedules.delete({ connId: connId ?? "", namespace, scheduleId }).then(() => undefined),
            () => {
              close();
              setDeleted(true);
            },
          )
        }
      />
    </Page>
  );
}

function RunsTable({ runs, nextAt, now, namespace, onOpenWorkflow }: { runs: ReturnType<typeof useRuns>; namespace: string; nextAt: number | null; now: number; onOpenWorkflow(workflowId: string, runId?: string, event?: LinkEvent): void }) {
  const out = runs.out;
  const { t } = useTranslation("temporal");
  if (runs.error && !out) return <ErrorState error={runs.error} onRetry={runs.reload} />;
  if (!out) return <LoadingRows label={t(($) => $.scheduleTab.loadingRuns)} />;
  const rows: ScheduleRun[] = out.runs;
  return (
    <>
      <div className="min-h-0 flex-1 overflow-auto">
        {rows.length === 0 && nextAt === null ? (
          <EmptyPart icon={CalendarClock} title={t(($) => $.scheduleTab.notRun)} className="px-inset-lg" />
        ) : (
          <Table aria-label={t(($) => $.scheduleTab.runsTable)} className={cn(gutterTable, "[&_td]:whitespace-nowrap [&_th]:whitespace-nowrap")} {...columnWidths("temporal.scheduleRuns")}>
            <TableHeader>
              <TableRow>
                <TableHead>{t(($) => $.scheduleTab.scheduledFor)}</TableHead>
                <TableHead>{t(($) => $.scheduleTab.started)}</TableHead>
                <TableHead>{t(($) => $.sheet.workflowId)}</TableHead>
                <TableHead>{t(($) => $.scheduleTab.status)}</TableHead>
                <TableHead className="text-end">{t(($) => $.scheduleTab.duration)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {nextAt !== null ? (
                <TableRow>
                  <TableCell>{formatShortTime(new Date(nextAt).toISOString())}</TableCell>
                  <TableCell colSpan={4} className="text-fg-muted">
                    <span className="flex items-center gap-inline-xs">
                      <Icon icon={Clock} /> {t(($) => $.scheduleTab.nextRunIn, { span: spanText(Math.max(0, nextAt - now)) })}
                    </span>
                  </TableCell>
                </TableRow>
              ) : null}
              {rows.map((r, i) => (
                <TableRow key={r.runId ?? `skip-${r.scheduledTime ?? i}`}>
                  <TableCell title={formatTime(r.scheduledTime)}>{formatShortTime(r.scheduledTime) || "—"}</TableCell>
                  <TableCell className="font-mono text-code text-fg-muted" title={formatTime(r.startTime)}>
                    {r.startTime ? clock(r.startTime) : "—"}
                  </TableCell>
                  <TableCell className="w-full max-w-0">
                    {r.workflowId ? (
                      <LinkButton className="block font-mono text-code" title={r.workflowId} place={workflowPlace(namespace, r.workflowId, r.runId)} onOpen={(e) => onOpenWorkflow(r.workflowId!, r.runId, e)}>
                        {r.workflowId}
                      </LinkButton>
                    ) : (
                      <span className="block truncate text-fg-muted" title={r.skipped}>
                        {r.skipped}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    {r.status ? (
                      <Badge appearance="tint" variant={STATUS_TONE[r.status]}>
                        {statusLabel(r.status)}
                      </Badge>
                    ) : (
                      <Badge appearance="tint" variant="neutral">
                        {r.skipped?.startsWith("Skipped") ? t(($) => $.scheduleTab.wasSkipped) : t(($) => $.scheduleTab.didNotRun)}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-end">{r.durationMs !== undefined ? formatDuration(r.durationMs) : r.status === "Running" && r.startTime ? spanText(now - Date.parse(r.startTime)) : "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      <PageFooter>
        <span className="min-w-0 flex-1 truncate" title={t(($) => $.scheduleTab.from, { query: out.query }).replace(/<\/?query>/g, "")}>
          <Trans t={t} i18nKey={($) => $.scheduleTab.from} values={{ query: out.query }} components={{ query: <span className="font-mono text-code" /> }} />
        </span>
        <div className="flex shrink-0 items-center gap-inline-md whitespace-nowrap">
          <Pager range={t(($) => $.scheduleTab.rows, { count: rows.length })} page={runs.page + 1} hasPrev={runs.hasPrev} hasNext={runs.hasNext} onPrev={runs.prev} onNext={runs.next} busy={runs.loading} />
        </div>
      </PageFooter>
    </>
  );
}

/** "02:00:00.412": the time of day with milliseconds. */
function clock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}
