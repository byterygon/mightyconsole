// `nats.monitor {}` (DOC-28 §3.1, §3.2, mockup frames mon-streams, mon-tooltip, mon-problems,
// mon-critical, mon-controls, st-*): every stream of the connection with its consumers, live
// from `nats.monitor.watch`. The KPI strip (Warnings and Critical filter the grid), the grid
// (pinned first, then by status, then by name; a stream expands to its consumers, which the
// server then asks for every tick), status tooltips naming the rule and its numbers, sparklines
// of the last hour, a text filter, Problems only, the KV and Object Store switch, the interval
// and Pause. A hidden tab pauses its watch on the server (`nats.monitor.control`, DOC-28 OQ 22)
// and keeps the hour of history. The grid is a Table, not the data-grid package (DOC-28 OQ 26).
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { type SortTab, columnWidths, useTableSort } from "@/app/table-prefs";
import { linkTo } from "@/app/tab-view";
import { liveTimeout } from "@/app/client";
import { Page, PageBar, PageHeader, PageRegion, gutterTable, linkHandlers } from "@/app/page";
import { Gated, useGateFor } from "@/app/access-ui";
import { DisconnectedState, EmptyLine, ErrorState } from "@/app/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ChartSparkline } from "@/components/ui/chart";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, EmptyStateActions, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { InfoHint } from "@/components/ui/info-hint";
import { Progress } from "@/components/ui/progress";
import { SearchInput } from "@/components/ui/search-input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableVirtualBody } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import * as api from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { focusRing } from "@/lib/control";
import { Add, ArrowDownload, CheckmarkCircle, ChevronDown, ChevronRight, Clock, Database, ErrorCircle, Options, Pause, Pin, PinOff, Play, Warning } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { DescribedError, LinkEvent, TabProps } from "../../types";
import { parseLines } from "../../docker/format";
import { fixed, fmt, formatCount, formatDuration, formatSize } from "../format";
import { treeDataOf } from "../tree-data";
import { EventsView } from "./EventsView";
import { HealthRulesSheet } from "./HealthRulesSheet";
import { KpiSkeleton, LoadingGrid } from "./Loading";
import { type ConsumerRow, type Finding, type GridStream, type Level, type Line, type MonitorState, type StreamRow, EMPTY_STATE, Groups, RANK, applyGroup, capturesDeadLetters, gridRows, worse } from "./model";

/** The intervals offered (§3.2); never under 5 s. */
export const INTERVALS = [5_000, 10_000, 30_000, 60_000] as const;
export const DEFAULT_INTERVAL = 10_000;
/** Rows past which the grid renders only the rows in view. */
const VIRTUAL_FROM = 200;

/** The tab's title: "Monitor". */
export const monitorTitle = () => i18n.t(($) => $.monitor.title, { ns: "nats" });

/** Pinned streams, kept in this browser per profile (§3.2). */
export function usePinned(profileId: string): [ReadonlySet<string>, (stream: string) => void] {
  const key = `mightyconsole.natsMonitor.pinned.${profileId}`;
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => {
    try {
      const raw = localStorage.getItem(key);
      const list: unknown = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(list) ? list.filter((s): s is string => typeof s === "string") : []);
    } catch {
      return new Set();
    }
  });
  const toggle = useCallback(
    (stream: string) =>
      setPinned((prev) => {
        const next = new Set(prev);
        if (!next.delete(stream)) next.add(stream);
        try {
          localStorage.setItem(key, JSON.stringify([...next].sort()));
        } catch {
          // A private window or blocked storage: the pins last for this tab only.
        }
        return next;
      }),
    [key],
  );
  return [pinned, toggle];
}

/** The Streams / Events tab strip, loaded or not. */
const viewTabs = "gap-inline-xs px-inset-lg [&_[data-slot=tabs-item]:first-child]:-ms-inline-md [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md";

const sorted = (s: Iterable<string>) => [...s].sort();

export function MonitorTab({ tab, navigate, profile, connId, client, active, onLive, note, openTab, go: goProp, useTabActions, updateProfile }: TabProps) {
  const { t } = useTranslation("nats");
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const [state, setState] = useState<MonitorState>(EMPTY_STATE);
  const [error, setError] = useState<DescribedError | null>(null);
  const [restart, setRestart] = useState(0);
  const [intervalMs, setIntervalMs] = useState(DEFAULT_INTERVAL);
  const [paused, setPaused] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [pinned, togglePin] = usePinned(profile.id);
  const [text, setText] = useState("");
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [level, setLevel] = useState<"warning" | "critical" | null>(null);
  const [backing, setBacking] = useState(false);
  const [view, setView] = useState<"streams" | "events">("streams");
  const createGate = useGateFor("nats.js.streams.create", t(($) => $.refusal.createStream), profile);
  const [rulesFor, setRulesFor] = useState<string | null>(null);
  const [gridRef, narrow] = useNarrow();

  // What the server should do; a hidden tab pauses it (OQ 22) and keeps the history.
  const wanted = { intervalMs, paused: paused || !active, expanded: sorted(expanded), pinned: sorted(pinned) };
  const wantedKey = JSON.stringify(wanted);
  const latest = useRef(wanted);
  latest.current = wanted;
  const watch = useRef<{ streamId: string; sent: string } | null>(null);
  const [ready, setReady] = useState(0);

  useEffect(() => {
    if (connId === null) return undefined;
    const streamId = crypto.randomUUID();
    const first = latest.current;
    const call = client.nats.monitor.watch({ connId, streamId, ...first }, liveTimeout(api.procedures.nats.monitor.watch));
    const me = { streamId, sent: JSON.stringify(first) };
    let stopped = false;
    let registered = false;
    setState(EMPTY_STATE);
    setError(null);
    const groups = new Groups();
    const decoder = new TextDecoder();
    void (async () => {
      try {
        for await (const chunk of call.chunks()) {
          if (stopped) return;
          const done = groups.push(parseLines<Line>(chunk, decoder));
          if (done.length === 0) continue;
          setState((prev) => done.reduce(applyGroup, prev));
          // Control calls only after the first update: before it the server may not know the watch.
          if (!registered) {
            registered = true;
            watch.current = me;
            setReady((n) => n + 1);
          }
        }
        await call.result;
        if (!stopped) setError({ title: i18n.t(($) => $.monitor.stopped, { ns: "nats" }) });
      } catch (e) {
        if (stopped) return;
        const d = note(e);
        if (d.code !== "Cancelled") setError(d);
      }
    })();
    return () => {
      stopped = true;
      if (watch.current === me) watch.current = null;
      call.cancel();
    };
  }, [client, connId, note, restart]);

  useEffect(() => {
    const w = watch.current;
    if (!w || connId === null || w.sent === wantedKey) return;
    w.sent = wantedKey;
    client.nats.monitor.control({ connId, streamId: w.streamId, ...latest.current }).catch((e: unknown) => note(e));
  }, [client, connId, note, wantedKey, ready]);

  const h = state.header;
  // The rows are an earlier tick's (or there are none yet): ticks fail while the watch goes on.
  const stale = h !== null && h.goodMs !== h.tMs;
  const live = connId !== null && h !== null && error === null && !stale;
  useEffect(() => {
    onLive(live ? { status: paused ? "paused" : "live" } : null);
  }, [live, paused, onLive]);
  useEffect(() => () => onLive(null), [onLive]);
  useTabActions({
    pause: () => setPaused((p) => !p),
    refresh: () => {
      // A new watch would lose the last good numbers; this one goes on trying.
      if (!stale || h.goodMs === undefined) setRestart((n) => n + 1);
    },
  });

  const rows = useMemo(() => gridRows(state, { text, problemsOnly, level, backing, pinned }), [state, text, problemsOnly, level, backing, pinned]);
  const toggle = useCallback(
    (stream: string) =>
      setExpanded((prev) => {
        const next = new Set(prev);
        if (!next.delete(stream)) next.add(stream);
        return next;
      }),
    [],
  );
  // The tree's listing has the subjects the rows lack; a new capture stream shows once the tree reloads.
  const captures = new Set((connId ? (treeDataOf(connId).streams ?? []) : []).filter((s) => capturesDeadLetters(s.subjects)).map((s) => s.name));
  const openStream = useCallback((stream: string, e?: LinkEvent) => go({ kind: "nats.stream", params: { stream }, title: stream }, e), [go]);
  const openRules = useCallback((stream: string) => setRulesFor(stream), []);
  const openConsumer = useCallback((stream: string, consumer: string, e?: LinkEvent) => go({ kind: "nats.consumer", params: { stream, consumer }, title: consumer }, e), [go]);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  // The rows' own time: their ages do not grow while ticks fail.
  const now = h?.goodMs ?? 0;
  const good = h?.goodMs === undefined ? null : new Date(h.goodMs);
  // With its date once the ticks since are another day's.
  const goodAt = good && (good.toDateString() === new Date(h!.tMs).toDateString() ? fmt().time(good) : fmt().dateTime(good));
  const backingCount = [...state.streams.values()].filter((s) => s.backing).length;
  const clearFilters = () => {
    setText("");
    setProblemsOnly(false);
    setLevel(null);
    // With only KV and Object Store streams, the switch is what hides every row.
    if (backingCount === state.streams.size) setBacking(true);
  };

  return (
    <Page>
      <PageHeader
        title={t(($) => $.monitor.title)}
        adornment={
          h ? (
            <Badge appearance="tint" variant={error ? "danger" : paused ? "neutral" : stale ? "warning" : "success"}>
              {error
                ? t(($) => $.monitor.stoppedBadge)
                : paused
                  ? t(($) => $.monitor.paused)
                  : stale
                    ? t(($) => $.monitor.notCurrent)
                    : t(($) => $.monitor.liveEvery, { interval: formatDuration(h.intervalMs) })}
            </Badge>
          ) : null
        }
        subtitle={goodAt ? t(($) => $.monitor.updated, { profile: profile.name, time: goodAt }) : !error && !h ? `${profile.name} · ${t(($) => $.monitor.loading)}` : profile.name}
        actions={
          <>
            <span className="flex items-center gap-inline-xs text-body-1 text-fg-muted">
              {t(($) => $.monitor.source)} <b className="text-fg">{h?.source === "jsz" ? t(($) => $.monitor.sourceJsz) : t(($) => $.monitor.sourceJetStream)}</b>
              <InfoHint label={t(($) => $.monitor.sourceAbout)}>{t(($) => $.monitor.sourceHint)}</InfoHint>
            </span>
            {h && h.skipped > 0 ? (
              <Badge appearance="tint" variant="warning">
                {t(($) => $.monitor.slow, { count: h.skipped })}
              </Badge>
            ) : null}
            <IntervalMenu value={intervalMs} onChange={setIntervalMs} />
            <Button appearance="outline" onClick={() => setPaused((p) => !p)} aria-pressed={paused}>
              <Icon icon={paused ? Play : Pause} /> {paused ? t(($) => $.monitor.resume) : t(($) => $.monitor.pause)}
            </Button>
          </>
        }
      >
        {goodAt ? <Kpis state={state} level={level} onLevel={setLevel} /> : !error && !h ? <KpiSkeleton /> : null}
      </PageHeader>
      {h?.error && goodAt ? (
        <p role="status" className="px-inset-lg pt-stack-sm text-body-1 text-warning-fg">
          {stale ? t(($) => $.monitor.tickFailed, { time: goodAt, error: h.error }) : t(($) => $.monitor.accountFailed, { error: h.error })}
        </p>
      ) : null}
      {!error && !h ? (
        // Before the first snapshot (mockup st-loading): skeletons, no totals.
        <Tabs value="streams" className="mt-stack-md flex min-h-0 flex-1 flex-col">
          <TabsList aria-label={t(($) => $.monitor.views)} className={viewTabs}>
            <TabsTrigger value="streams">{t(($) => $.term.streamsTitle)}</TabsTrigger>
            <TabsTrigger value="events" disabled>
              {t(($) => $.monitor.events.title)}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="streams" className="flex min-h-0 flex-1 flex-col">
            <LoadingGrid profile={profile.name} />
          </TabsContent>
        </Tabs>
      ) : error || !h || !goodAt ? (
        <PageRegion className="pt-stack-md">
          {/* Ticks that all failed have no numbers to show (mockup st-error): zeros would read as real ones. */}
          <div className="px-inset-lg">
            <ErrorState
              // `Connect` is the kind that offers Retry.
              error={error ?? { kind: "Connect", title: t(($) => $.monitor.neverRead), description: t(($) => $.monitor.neverReadHint, { error: h?.error ?? "", interval: formatDuration(h?.intervalMs ?? intervalMs) }) }}
              onRetry={() => setRestart((n) => n + 1)}
            />
          </div>
        </PageRegion>
      ) : (
        <Tabs value={view} onValueChange={(v) => setView(v as "streams" | "events")} className="mt-stack-md flex min-h-0 flex-1 flex-col">
          <TabsList aria-label={t(($) => $.monitor.views)} className={viewTabs}>
            <TabsTrigger value="streams" count={state.streams.size - (backing ? 0 : backingCount)} showZero>
              {t(($) => $.term.streamsTitle)}
            </TabsTrigger>
            <TabsTrigger value="events" count={state.events.length} showZero>
              {t(($) => $.monitor.events.title)}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="streams" className="flex min-h-0 flex-1 flex-col">
            {state.streams.size === 0 ? null : (
              <PageBar aria-label={t(($) => $.monitor.filters)}>
                <SearchInput value={text} onValueChange={setText} placeholder={t(($) => $.monitor.filterPlaceholder)} aria-label={t(($) => $.monitor.filterPlaceholder)} className="w-panel-sm" />
                <label className="flex items-center gap-inline-xs text-body-1">
                  <Checkbox checked={problemsOnly} onCheckedChange={(v) => setProblemsOnly(v === true)} /> {t(($) => $.monitor.problemsOnly)}
                </label>
                <label className="flex items-center gap-inline-xs text-body-1">
                  <Switch checked={backing} onCheckedChange={setBacking} /> {t(($) => $.monitor.showBacking)}
                </label>
              </PageBar>
            )}
            {/* With no filter bar the tab strip's own line is the only one. */}
            <PageRegion className={state.streams.size === 0 ? "mt-0 border-t-0" : ""}>
              {state.streams.size === 0 ? (
                <EmptyState className="m-auto">
                  <EmptyStateIcon>
                    <Icon icon={Database} />
                  </EmptyStateIcon>
                  <EmptyStateTitle render={<p />}>{t(($) => $.monitor.noStreams, { profile: profile.name })}</EmptyStateTitle>
                  <EmptyStateDescription>{t(($) => $.monitor.noStreamsHint)}</EmptyStateDescription>
                  <EmptyStateActions>
                    <Gated refusal={createGate}>
                      <Button appearance="primary" onClick={() => openTab({ kind: "nats.streams", params: { create: true }, title: t(($) => $.term.streamsTitle) })}>
                        <Icon icon={Add} /> {t(($) => $.streamForm.newTitle)}
                      </Button>
                    </Gated>
                  </EmptyStateActions>
                </EmptyState>
              ) : rows.length === 0 ? (
                <div className="px-inset-sm">
                  <EmptyLine action={<Button appearance="secondary" onClick={clearFilters}>{t(($) => $.action.clearFilters)}</Button>}>{t(($) => $.monitor.noMatch)}</EmptyLine>
                </div>
              ) : (
                <div ref={gridRef} className="@container flex min-h-0 flex-1 flex-col">
                  <Grid place={{ tab, navigate }} narrow={narrow} partial={h.leftOut.streams + h.leftOut.consumers > 0} rows={rows} expanded={expanded} onToggle={toggle} onPin={togglePin} onRules={openRules} onOpenStream={openStream} onOpenConsumer={openConsumer} captures={captures} now={now} />
                </div>
              )}
            </PageRegion>
            <footer className="flex shrink-0 items-center gap-inline-md border-t border-border-subtle px-inset-lg py-stack-sm text-caption-1 text-fg-muted">
              <span>
                {problemsOnly
                  ? t(($) => $.monitor.problemRows, { rows: formatCount(h.warnings + h.criticals), total: formatCount(state.streams.size + state.consumers.size) })
                  : [t(($) => $.count.streams, { count: state.streams.size - (backing ? 0 : backingCount) }), t(($) => $.count.consumers, { count: state.consumers.size })].join(" · ")}
                {!problemsOnly && !backing && backingCount > 0 ? ` · ${t(($) => $.monitor.backingHidden, { count: backingCount })}` : ""}
                {h.leftOut.streams + h.leftOut.consumers > 0 ? ` · ${t(($) => $.monitor.leftOut, { streams: t(($) => $.count.streams, { count: h.leftOut.streams }), consumers: t(($) => $.count.consumers, { count: h.leftOut.consumers }) })}` : ""}
              </span>
              <span className="ms-auto">{t(($) => $.monitor.order)}</span>
            </footer>
          </TabsContent>
          <TabsContent value="events" className="flex min-h-0 flex-1 flex-col">
            <EventsView events={state.events} denied={h.eventsDenied} go={go} />
          </TabsContent>
        </Tabs>
      )}
      <HealthRulesSheet
        open={rulesFor !== null}
        onOpenChange={(open) => {
          if (!open) setRulesFor(null);
        }}
        stream={rulesFor ?? ""}
        consumers={rulesFor ? [...state.consumers.values()].filter((c) => c.stream === rulesFor).map((c) => c.name) : []}
        existing={new Set(state.streams.keys())}
        profile={profile}
        updateProfile={updateProfile}
        note={note}
      />
    </Page>
  );
}

function IntervalMenu({ value, onChange }: { value: number; onChange(ms: number): void }) {
  const { t } = useTranslation("nats");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button appearance="outline" />}>
        <Icon icon={Clock} /> {t(($) => $.monitor.every, { interval: formatDuration(value) })} <Icon icon={ChevronDown} size="xs" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t(($) => $.monitor.interval)}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(Number(v))}>
            {INTERVALS.map((ms) => (
              <DropdownMenuRadioItem key={ms} value={ms}>
                {t(($) => $.monitor.every, { interval: formatDuration(ms) })}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <p className="max-w-panel-xs px-inset-sm py-inset-xs text-caption-1 text-fg-muted">{t(($) => $.monitor.intervalHint)}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Kpis({ state, level, onLevel }: { state: MonitorState; level: "warning" | "critical" | null; onLevel(l: "warning" | "critical" | null): void }) {
  const { t } = useTranslation("nats");
  const h = state.header!;
  const a = h.account;
  let messages = 0;
  for (const s of state.streams.values()) messages += s.messages;
  // Five tiles in one row (no Streams and Consumers counts: Uy Son, 2026-12-03, DOC-28 OQ 27), quiet borders, notes cut with an ellipsis.
  const tile = "flex min-w-0 flex-col gap-stack-xs rounded-lg border border-border-subtle px-inset-md py-inset-sm text-start text-caption-1";
  const value = "truncate text-subtitle-2 font-semibold";
  const usage = (label: string, used: number, limit: number | undefined) => (
    <div className={tile}>
      <span className="truncate text-caption-1 text-fg-muted">{label}</span>
      <span className={cn(value, "text-fg")}>{formatSize(used)}</span>
      {limit !== undefined && limit > 0 ? (
        <>
          <Progress value={Math.min(100, (used / limit) * 100)} aria-label={label} />
          <span className="truncate text-caption-1 text-fg-muted">{t(($) => $.monitor.ofLimit, { limit: formatSize(limit) })}</span>
        </>
      ) : null}
    </div>
  );
  const press = (which: "warning" | "critical", count: number, icon: ReactNode, label: string) => (
    <button type="button" aria-pressed={level === which} onClick={() => onLevel(level === which ? null : which)} className={cn(tile, focusRing, "cursor-pointer hover:bg-layer-alt aria-pressed:border-accent aria-pressed:bg-accent-subtle")}>
      <span className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
        {icon} {label}
      </span>
      <span className={cn(value, count > 0 ? (which === "critical" ? "text-danger-fg" : "text-warning-fg") : "text-fg")}>{formatCount(count)}</span>
      <span className="text-caption-1 text-fg-muted">{t(($) => $.monitor.rows)}</span>
    </button>
  );
  return (
    <div role="group" aria-label={t(($) => $.monitor.kpis)} className="grid grid-cols-5 gap-inline-md">
      <div className={tile}>
        <span className="text-caption-1 text-fg-muted">{t(($) => $.term.messagesTitle)}</span>
        <span className={cn(value, "text-fg")}>{formatCount(messages)}</span>
      </div>
      {a ? usage(t(($) => $.field.storage), a.storage, a.limits.maxStorage) : null}
      {a ? usage(t(($) => $.field.memory), a.memory, a.limits.maxMemory) : null}
      {press("warning", h.warnings, <Icon icon={Warning} size="xs" className="text-warning-fg" />, t(($) => $.monitor.warnings))}
      {press("critical", h.criticals, <Icon icon={ErrorCircle} size="xs" className="text-danger-fg" />, t(($) => $.monitor.critical))}
    </div>
  );
}

// ---- The grid --------------------------------------------------------------------------------

type Item = { kind: "stream"; g: GridStream } | { kind: "head"; stream: string } | { kind: "consumer"; c: ConsumerRow; from: StreamRow["rulesFrom"] } | { kind: "hidden"; stream: string; n: number };

/** A grid narrower than this (the tool list and the resource panel open) leaves its Wide columns out. */
const NARROW_REM = 64;

function useNarrow(): [(element: HTMLDivElement | null) => void, boolean] {
  const [narrow, setNarrow] = useState(false);
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      // 0 is a hidden tab: it keeps what it showed.
      if (element.clientWidth > 0) setNarrow(element.clientWidth < NARROW_REM * Number.parseFloat(getComputedStyle(document.documentElement).fontSize || "16"));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, narrow];
}

const NarrowContext = createContext(false);

/**
 * A column left out while the grid is narrow: Bytes and Redelivered, Replicas and Waiting pulls,
 * the consumers' Last active. Not rendered rather than hidden, so a resized column's width stays
 * with its column. The tooltips still name what a finding measured.
 */
function Wide({ children }: { children: ReactNode }) {
  return useContext(NarrowContext) ? null : children;
}

const stream = {
  status: (g: GridStream) => RANK[worse(g.row.level, g.row.consumersLevel)],
  stream: (g: GridStream) => g.row.name,
  messages: (g: GridStream) => g.row.messages,
  bytes: (g: GridStream) => g.row.bytes,
  inflow: (g: GridStream) => g.row.inflow,
  limit: (g: GridStream) => g.row.limit?.percent,
  lastMessage: (g: GridStream) => g.row.lastMs,
  replicas: (g: GridStream) => g.row.replicas,
};

const consumer = {
  consumer: (c: ConsumerRow) => c.name,
  ackPending: (c: ConsumerRow) => c.ackPending,
  redelivered: (c: ConsumerRow) => c.redelivered,
  pending: (c: ConsumerRow) => c.pending,
  ackRate: (c: ConsumerRow) => c.ackRate,
  // How long until nothing is pending: none now, a time, or never at this rate.
  drain: (c: ConsumerRow) => (c.paused || c.drain.kind === "unknown" ? null : c.drain.kind === "ms" ? c.drain.ms : c.drain.kind === "never" ? Number.POSITIVE_INFINITY : 0),
  waiting: (c: ConsumerRow) => c.waiting,
  lastActive: (c: ConsumerRow) => c.lastActiveMs,
};

type ConsumerSort = ReturnType<typeof useTableSort<ConsumerRow>>;

interface GridProps {
  place: SortTab;
  narrow: boolean;
  /** The server left streams or consumers out beyond its limits. */
  partial: boolean;
  rows: GridStream[];
  expanded: ReadonlySet<string>;
  onToggle(stream: string): void;
  onPin(stream: string): void;
  onRules(stream: string): void;
  onOpenStream(stream: string, e?: LinkEvent): void;
  onOpenConsumer(stream: string, consumer: string, e?: LinkEvent): void;
  captures: ReadonlySet<string>;
  now: number;
}

function Grid({ place, narrow, partial, rows, expanded, onToggle, onPin, onRules, onOpenStream, onOpenConsumer, captures, now }: GridProps) {
  const { t } = useTranslation("nats");
  // A tree: the header sorts the streams (pinned ones stay on top), a consumers' header the
  // consumers inside each stream.
  const streams = useTableSort<GridStream>(place, "monitorStreams", stream);
  const consumers = useTableSort<ConsumerRow>(place, "monitorConsumers", consumer);
  const items = useMemo(() => {
    const out: Item[] = [];
    for (const g of [...streams.rows(rows.filter((g) => g.pinned)), ...streams.rows(rows.filter((g) => !g.pinned))]) {
      out.push({ kind: "stream", g });
      if (!expanded.has(g.row.name) || g.row.consumerCount === 0) continue;
      if (g.consumers.length > 0) out.push({ kind: "head", stream: g.row.name });
      for (const c of consumers.rows(g.consumers)) out.push({ kind: "consumer", c, from: g.row.rulesFrom });
      if (g.hidden > 0) out.push({ kind: "hidden", stream: g.row.name, n: g.hidden });
    }
    return out;
    // The sorts' `rows` are new each render; `order` says when they order differently.
  }, [rows, expanded, streams.order, consumers.order]);
  const widths = `nats.monitor.${narrow ? "narrow" : "wide"}`;
  const render = (item: Item) => {
    switch (item.kind) {
      case "stream":
        return <StreamLine key={`s:${item.g.row.name}`} row={item.g.row} pinned={item.g.pinned} expanded={expanded.has(item.g.row.name)} capture={captures.has(item.g.row.name)} onToggle={onToggle} onPin={onPin} onRules={onRules} onOpen={onOpenStream} now={now} />;
      case "head":
        return <ConsumerHead key={`h:${item.stream}`} stream={item.stream} sort={consumers} />;
      case "consumer":
        return <ConsumerLine key={`c:${item.c.stream}/${item.c.name}`} row={item.c} from={item.from} onRules={onRules} onOpen={onOpenConsumer} now={now} />;
      case "hidden":
        return (
          <TableRow key={`x:${item.stream}`}>
            <TableCell className={nested} />
            <TableCell colSpan={narrow ? 5 : 8} className={cn("text-caption-1 text-fg-muted", nested)}>
              <span className="ps-inset-lg">{t(($) => $.monitor.hiddenByFilter, { count: item.n })}</span>
            </TableCell>
          </TableRow>
        );
    }
  };
  return (
    <NarrowContext value={narrow}>
    {partial && (streams.active || consumers.active) ? <p className="px-inset-lg py-inset-xs text-body-1 text-warning-fg">{t(($) => $.table.sortedLoadedOnly, { ns: "common" })}</p> : null}
    <Table key={widths} {...columnWidths(widths)} size="small" aria-label={t(($) => $.monitor.gridLabel)} className={cn("min-h-0 flex-1", gutterTable)} tableClassName="[&_td]:px-inline-sm [&_th]:px-inline-sm">
      <TableHeader>
        <TableRow>
          <TableHead className={th} {...streams.head("status")}>{t(($) => $.monitor.col.status)}</TableHead>
          <TableHead className={th} {...streams.head("stream")}>{t(($) => $.term.streamTitle)}</TableHead>
          <TableHead align="end" className={th} {...streams.head("messages")}>{t(($) => $.term.messagesTitle)}</TableHead>
          <Wide><TableHead align="end" className={th} {...streams.head("bytes")}>{t(($) => $.term.bytesTitle)}</TableHead></Wide>
          <TableHead align="end" className={th} {...streams.head("inflow")}>{t(($) => $.monitor.col.inflow)}</TableHead>
          <TableHead className={th} {...streams.head("limit")}>{t(($) => $.monitor.col.highestLimit)}</TableHead>
          <TableHead className={th} {...streams.head("lastMessage")}>{t(($) => $.monitor.col.lastMessage)}</TableHead>
          <Wide><TableHead align="end" className={th} {...streams.head("replicas")}>{t(($) => $.monitor.col.replicas)}</TableHead></Wide>
          <Wide><TableHead resizable={false} /></Wide>
        </TableRow>
      </TableHeader>
      {items.length > VIRTUAL_FROM ? <TableVirtualBody count={items.length} renderRow={(i) => render(items[i]!)} /> : <TableBody>{items.map(render)}</TableBody>}
    </Table>
    </NarrowContext>
  );
}

/** The grid's header cells and the consumers' sub-header, as the mockup's: caption, muted, semibold. */
const th = "text-caption-1 font-semibold text-fg-muted";
/** Consumer rows sit on the alternate layer under their stream. */
const nested = "bg-layer-alt";

const LEVEL_ICON = { ok: CheckmarkCircle, warning: Warning, critical: ErrorCircle } as const;
const LEVEL_TEXT = { ok: "text-success-fg", warning: "text-warning-fg", critical: "text-danger-fg" } as const;
const LEVEL_DOT = { ok: "", warning: "bg-warning", critical: "bg-danger" } as const;

export function levelWord(level: Level): string {
  switch (level) {
    case "ok":
      return i18n.t(($) => $.monitor.level.ok, { ns: "nats" });
    case "warning":
      return i18n.t(($) => $.monitor.level.warning, { ns: "nats" });
    case "critical":
      return i18n.t(($) => $.monitor.level.critical, { ns: "nats" });
  }
}

/** A rule's name, as the tooltip and the Health rules sheet write it. */
export function ruleName(rule: Finding["rule"]): string {
  return i18n.t(($) => $.monitor.rule[rule], { ns: "nats" });
}

const pct = (n: number) => fixed(n, n >= 10 ? 0 : 1);

/** The numbers behind a finding, in words (the tooltip's lines, §3.2). */
export function findingText(f: Finding): string {
  const n = (v: number | undefined) => formatCount(Math.round(v ?? 0));
  switch (f.measure) {
    case "messages":
    case "bytes":
    case "age": {
      const show = f.measure === "bytes" ? formatSize : f.measure === "age" ? formatDuration : n;
      const percent = f.limit ? pct((f.value / f.limit) * 100) : "";
      return i18n.t(($) => $.monitor.finding.nearLimit, { ns: "nats", measure: measureWord(f.measure), used: show(f.value), limit: show(f.limit ?? 0), percent, threshold: n(f.threshold) });
    }
    case "sinceLastMs":
      return i18n.t(($) => $.monitor.finding.quiet, { ns: "nats", since: formatDuration(f.value), after: formatDuration(f.threshold ?? 0) });
    case "noLeader":
      return i18n.t(($) => $.monitor.finding.noLeader, { ns: "nats" });
    case "replica":
      return f.level === "critical" ? i18n.t(($) => $.monitor.finding.replicaOffline, { ns: "nats", name: f.name ?? "" }) : i18n.t(($) => $.monitor.finding.replicaBehind, { ns: "nats", name: f.name ?? "", lag: n(f.value), active: formatDuration(f.limit ?? 0) });
    case "lag":
      return i18n.t(($) => $.monitor.finding.sourceLag, { ns: "nats", name: f.name ?? "", lag: n(f.value), threshold: n(f.threshold) });
    case "activeMs":
      return i18n.t(($) => $.monitor.finding.sourceActive, { ns: "nats", name: f.name ?? "", active: formatDuration(f.value), threshold: formatDuration(f.threshold ?? 0) });
    case "pending":
      return i18n.t(($) => $.monitor.finding.backlog, { ns: "nats", samples: n(f.threshold), from: n(f.limit), to: n(f.value) });
    case "drainMs":
      return i18n.t(($) => $.monitor.finding.drain, { ns: "nats", drain: formatDuration(f.value), threshold: formatDuration(f.threshold ?? 0) });
    case "ackPending":
      return f.level === "critical" ? i18n.t(($) => $.monitor.finding.ackFull, { ns: "nats", value: n(f.value), max: n(f.limit) }) : i18n.t(($) => $.monitor.finding.ackHigh, { ns: "nats", value: n(f.value), max: n(f.limit), threshold: n(f.threshold) });
    case "redeliveryRate":
      return i18n.t(($) => $.monitor.finding.redeliveryRate, { ns: "nats", samples: n(f.threshold), from: fixed(f.limit ?? 0, 1), to: fixed(f.value, 1) });
    case "redelivered":
      return i18n.t(($) => $.monitor.finding.redelivered, { ns: "nats", count: Math.round(f.value), window: formatDuration(f.threshold ?? 0) });
    case "deadLetters":
      return i18n.t(($) => $.monitor.finding.deadLetters, { ns: "nats", count: Math.round(f.value) });
    case "idleMs":
      return i18n.t(($) => $.monitor.finding.idle, { ns: "nats", idle: formatDuration(f.value), after: formatDuration(f.threshold ?? 0) });
    default:
      return i18n.t(($) => $.monitor.finding.paused, { ns: "nats" });
  }
}

function measureWord(m: "messages" | "bytes" | "age" | string): string {
  return m === "bytes" ? i18n.t(($) => $.monitor.measure.bytes, { ns: "nats" }) : m === "age" ? i18n.t(($) => $.monitor.measure.age, { ns: "nats" }) : i18n.t(($) => $.monitor.measure.messages, { ns: "nats" });
}

function Status({ level, worst, findings, from, stream, onRules }: { level: Level; worst?: Level | undefined; findings: Finding[]; from: StreamRow["rulesFrom"] | null; stream: string; onRules?: (stream: string) => void }) {
  const { t } = useTranslation("nats");
  const word = (
    <span className={cn("inline-flex items-center gap-inline-xs whitespace-nowrap", level === "critical" && "font-semibold text-danger-fg")}>
      <Icon icon={LEVEL_ICON[level]} size="md" className={LEVEL_TEXT[level]} />
      {levelWord(level)}
      {worst && worst !== "ok" ? <span role="img" aria-label={t(($) => $.monitor.worstConsumer, { level: levelWord(worst) })} className={cn("ms-inline-xs size-2 rounded-full", LEVEL_DOT[worst])} /> : null}
    </span>
  );
  if (findings.length === 0 && from === null) return word;
  const [top, ...rest] = findings;
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className={cn("rounded-sm", focusRing)} />}>{word}</TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="max-w-panel-sm">
        <div className="flex max-w-panel-sm flex-col gap-stack-xs">
          {top ? (
            <>
              <b>{t(($) => $.monitor.tipStatus, { level: levelWord(level), rule: ruleName(top.rule) })}</b>
              <span>{findingText(top)}</span>
            </>
          ) : (
            <b>{t(($) => $.monitor.tipOk)}</b>
          )}
          {rest.map((f, i) => (
            <span key={i}>{t(($) => $.monitor.tipAlso, { rule: ruleName(f.rule), level: levelWord(f.level).toLowerCase(), text: findingText(f) })}</span>
          ))}
          {from ? (
            <span className="text-fg-muted">
              {from === "stream" ? t(($) => $.monitor.fromStream, { stream }) : t(($) => $.monitor.fromProfile)}
              {onRules ? (
                <>
                  {" · "}
                  {/* The row's Health rules button is the keyboard's way there; this one is for the pointer in the tooltip. */}
                  <button type="button" tabIndex={-1} className="text-fg-link hover:underline" onClick={() => onRules(stream)}>
                    {t(($) => $.monitor.rulesLink)}
                  </button>
                </>
              ) : null}
            </span>
          ) : null}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

/** "0 s", "22 min", "3 h", "2d": one unit, so the column stays narrow. */
export function shortDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return i18n.t(($) => $.time.s, { ns: "nats", n: s });
  if (s < 3600) return i18n.t(($) => $.time.min, { ns: "nats", n: Math.floor(s / 60) });
  if (s < 48 * 3600) return i18n.t(($) => $.time.h, { ns: "nats", n: Math.floor(s / 3600) });
  return i18n.t(($) => $.time.d, { ns: "nats", n: Math.floor(s / 86_400) });
}
const agoText = (ms: number | undefined, now: number) => (ms === undefined || ms <= 0 ? "—" : i18n.t(($) => $.time.ago, { ns: "nats", duration: shortDuration(Math.max(0, now - ms)) }));

/** The sparkline in the row's tone: the line and a light area, as the mockup's. */
const SPARK_TONE: Record<Level, string> = {
  ok: "",
  // The line is the last path, the area (when drawn) the first.
  warning: "[&_path:last-child]:stroke-warning [&_path:first-child:not(:last-child)]:fill-warning/15",
  critical: "[&_path:last-child]:stroke-danger [&_path:first-child:not(:last-child)]:fill-danger/15",
};
function Spark({ values, level, label, format }: { values: number[]; level: Level; label: string; format(v: number): string }) {
  return <ChartSparkline area className={cn("w-12", SPARK_TONE[level])} values={values} aria-label={label} valueFormat={format} />;
}

/** The highest limit: a short bar in the rule's tone, the percentage and what it measures. */
function LimitCell({ row }: { row: StreamRow }) {
  const { t } = useTranslation("nats");
  const l = row.limit;
  if (!l) return <span className="text-fg-muted">{t(($) => $.value.noLimit)}</span>;
  const tone = row.findings.find((f) => f.rule === "nearLimit")?.level ?? "ok";
  return (
    <span className="inline-flex items-center gap-inline-sm">
      <span role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(l.percent)} aria-label={t(($) => $.monitor.col.highestLimit)} className="inline-block h-track w-control-sm overflow-hidden rounded-full bg-inset">
        <span className={cn("block h-full rounded-full", tone === "critical" ? "bg-danger" : tone === "warning" ? "bg-warning" : "bg-chart-1")} style={{ width: `${Math.min(100, l.percent)}%` }} />
      </span>
      <span className="min-w-control-lg text-end tabular-nums">{pct(l.percent)} %</span>
      <span className="text-caption-1 text-fg-muted @max-5xl:hidden">{measureWord(l.measure)}</span>
      {row.discardNew ? <Badge size="sm">{t(($) => $.monitor.badge.discardNew)}</Badge> : null}
    </span>
  );
}
const rate = (v: number | undefined) => (v === undefined ? "—" : fixed(v, 1));

const StreamLine = memo(function StreamLine({ row, pinned, expanded, capture, onToggle, onPin, onRules, onOpen, now }: { row: StreamRow; pinned: boolean; expanded: boolean; capture: boolean; onToggle(s: string): void; onPin(s: string): void; onRules(s: string): void; onOpen(s: string, e?: LinkEvent): void; now: number }) {
  const { t } = useTranslation("nats");
  const mirror = row.sources.some((s) => s.mirror);
  return (
    <TableRow data-level={row.level} className="group">
      <TableCell>
        <Status level={row.level} worst={row.consumersLevel} findings={row.findings} from={row.rulesFrom} stream={row.name} onRules={onRules} />
      </TableCell>
      <TableCell className="relative">
        {/* Row actions over the cell's end, on hover or focus: they take no column of their own. */}
        <span className="invisible absolute inset-y-0 end-0 bg-surface group-focus-within:visible group-hover:visible">
          <span className="flex h-full items-center bg-hover px-inline-xs">
            <IconButton size="small" appearance="subtle" aria-pressed={pinned} aria-label={pinned ? t(($) => $.monitor.unpin, { stream: row.name }) : t(($) => $.monitor.pin, { stream: row.name })} onClick={() => onPin(row.name)}>
              <Icon icon={pinned ? PinOff : Pin} size="xs" />
            </IconButton>
            <IconButton size="small" appearance="subtle" aria-label={t(($) => $.monitor.rulesOf, { stream: row.name })} title={t(($) => $.monitor.rulesOf, { stream: row.name })} onClick={() => onRules(row.name)}>
              <Icon icon={Options} size="xs" />
            </IconButton>
          </span>
        </span>
        <span className="flex items-center gap-inline-sm whitespace-nowrap">
          {row.consumerCount > 0 ? (
            <button type="button" aria-expanded={expanded} aria-label={expanded ? t(($) => $.monitor.collapse, { stream: row.name }) : t(($) => $.monitor.expand, { stream: row.name })} onClick={() => onToggle(row.name)} className={cn("inline-flex shrink-0 rounded-sm text-fg-muted hover:text-fg", focusRing)}>
              <Icon icon={expanded ? ChevronDown : ChevronRight} size="md" />
            </button>
          ) : (
            <span className="inline-block w-icon-md shrink-0" />
          )}
          {pinned ? <Icon icon={Pin} size="sm" className="shrink-0 text-accent" aria-label={t(($) => $.monitor.pinned)} /> : null}
          <button type="button" title={row.name} className={cn("max-w-panel-xs truncate rounded-sm font-semibold text-fg hover:underline", focusRing)} {...linkHandlers((e) => onOpen(row.name, e))}>
            {row.name}
          </button>
          {mirror ? <Badge size="sm">{t(($) => $.monitor.badge.mirror)}</Badge> : null}
          {capture ? (
            <Badge size="sm" appearance="tint" variant="info">
              {t(($) => $.monitor.badge.deadLetterStream)}
            </Badge>
          ) : null}
          {row.backing ? <Badge size="sm">{row.name.startsWith("KV_") ? "KV" : t(($) => $.term.objectStore)}</Badge> : null}
        </span>
      </TableCell>
      <TableCell align="end" className="tabular-nums">
        {formatCount(row.messages)}
      </TableCell>
      <Wide>
        <TableCell align="end" className="tabular-nums">
          {formatSize(row.bytes)}
        </TableCell>
      </Wide>
      <TableCell align="end" className="tabular-nums">
        <span className="inline-flex items-center gap-inline-sm">
          {rate(row.inflow)}
          <Spark values={row.series.map((p) => p[1])} level={row.level} label={t(($) => $.monitor.inflowOf, { stream: row.name })} format={(v) => fixed(v, 1)} />
        </span>
      </TableCell>
      <TableCell>
        <LimitCell row={row} />
      </TableCell>
      <TableCell className="whitespace-nowrap">{agoText(row.lastMs, now)}</TableCell>
      <Wide>
        <TableCell align="end" className="tabular-nums">
          {row.replicas}
        </TableCell>
        <TableCell />
      </Wide>
    </TableRow>
  );
});

function ConsumerHead({ stream, sort }: { stream: string; sort: ConsumerSort }) {
  const { t } = useTranslation("nats");
  // Heads in the body: they sort, but neither stick nor resize.
  const head = (column: string) => ({ ...sort.head(column), resizable: false, className: cn("static h-control-sm py-0 in-data-scrolled:bg-layer-alt [&_button]:text-fg-muted", th, nested) });
  return (
    <TableRow aria-label={t(($) => $.monitor.consumersOf, { stream })}>
      <TableCell className={cn("py-0", nested)} />
      <TableHead {...head("consumer")}>
        <span className="ps-inset-lg">{t(($) => $.term.consumerTitle)}</span>
      </TableHead>
      <TableHead align="end" {...head("ackPending")}>
        {t(($) => $.term.ackPending)}
      </TableHead>
      <Wide>
        <TableHead align="end" {...head("redelivered")}>
          {t(($) => $.monitor.col.redelivered)}
        </TableHead>
      </Wide>
      <TableHead align="end" {...head("pending")}>
        {t(($) => $.monitor.col.pending)}
      </TableHead>
      <TableHead align="end" {...head("ackRate")}>
        {t(($) => $.monitor.col.ackRate)}
      </TableHead>
      <TableHead {...head("drain")}>{t(($) => $.monitor.col.drain)}</TableHead>
      <Wide>
        <TableHead align="end" {...head("waiting")}>
          {t(($) => $.monitor.col.waiting)}
        </TableHead>
        <TableHead {...head("lastActive")}>{t(($) => $.monitor.col.lastActive)}</TableHead>
      </Wide>
    </TableRow>
  );
}

export function drainText(row: Pick<ConsumerRow, "drain" | "paused">): string {
  if (row.paused) return i18n.t(($) => $.monitor.badge.paused, { ns: "nats" });
  switch (row.drain.kind) {
    case "empty":
      return "—";
    case "never":
      return i18n.t(($) => $.monitor.neverAtThisRate, { ns: "nats" });
    case "unknown":
      return "…";
    case "ms":
      return formatDuration(Math.round(row.drain.ms));
  }
}

const ConsumerLine = memo(function ConsumerLine({ row, from, onRules, onOpen, now }: { row: ConsumerRow; from: StreamRow["rulesFrom"]; onRules(stream: string): void; onOpen(stream: string, consumer: string, e?: LinkEvent): void; now: number }) {
  const { t } = useTranslation("nats");
  const full = row.maxAckPending > 0 && row.ackPending >= row.maxAckPending;
  return (
    <TableRow data-level={row.level}>
      <TableCell className={nested}>
        <Status level={row.level} findings={row.findings} from={from} stream={row.stream} onRules={onRules} />
      </TableCell>
      <TableCell className={nested}>
        <span className="flex items-center gap-inline-sm whitespace-nowrap ps-inset-lg">
          <Icon icon={ArrowDownload} size="sm" className="shrink-0 text-fg-muted" />
          <button type="button" title={row.name} className={cn("max-w-panel-xs truncate rounded-sm text-fg hover:underline", focusRing)} {...linkHandlers((e) => onOpen(row.stream, row.name, e))}>
            {row.name}
          </button>
          {row.deadLetters > 0 ? (
            <Badge size="sm" appearance="tint" variant="warning">
              {t(($) => $.monitor.badge.deadLetters, { count: row.deadLetters })}
            </Badge>
          ) : null}
          {row.paused ? <Badge size="sm">{t(($) => $.monitor.badge.paused)}</Badge> : null}
        </span>
      </TableCell>
      <TableCell align="end" className={cn("tabular-nums", nested, full && "font-semibold text-danger-fg")}>
        {formatCount(row.ackPending)}
        {row.maxAckPending > 0 ? <span className={full ? undefined : "text-caption-1 text-fg-muted"}> / {formatCount(row.maxAckPending)}</span> : null}
      </TableCell>
      <Wide>
        <TableCell align="end" className={cn("tabular-nums", nested)}>
          {formatCount(row.redelivered)}
        </TableCell>
      </Wide>
      <TableCell align="end" className={cn("tabular-nums", nested)}>
        <span className="inline-flex items-center gap-inline-sm">
          {formatCount(row.pending)}
          <Spark values={row.series.map((p) => p[1])} level={row.level} label={t(($) => $.monitor.pendingOf, { consumer: row.name })} format={(v) => formatCount(Math.round(v))} />
        </span>
      </TableCell>
      <TableCell align="end" className={cn("tabular-nums", nested)}>
        {rate(row.ackRate)}
      </TableCell>
      <TableCell className={cn("whitespace-nowrap", nested, row.drain.kind === "never" && !row.paused && "text-danger-fg")}>{drainText(row)}</TableCell>
      <Wide>
        <TableCell align="end" className={cn("tabular-nums", nested)}>
          {formatCount(row.waiting)}
        </TableCell>
        <TableCell className={nested}>{agoText(row.lastActiveMs, now)}</TableCell>
      </Wide>
    </TableRow>
  );
});
