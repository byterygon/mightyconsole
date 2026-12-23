// The performance view of a connection (DOC-19 §6, DOC-33 §4; mockup databases-v02, 13-perf.js):
// what PostgreSQL's statistics say; a session can be cancelled or terminated (SignalDialog.tsx). One auto refresh for the tab (Off at first, DOC-33
// OQ 49) drives the samples behind the overview (perf-samples.ts) and the list on the screen. The
// SQL text of other sessions is shown and kept in this component's state only: never in the tab's
// params, the browser's storage or the diagnostics (DOC-33 §6).
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { Page, PageFooter, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState } from "@/app/states";
import { Chart, type ChartSeries } from "@/components/ui/chart";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Skeleton } from "@/components/ui/skeleton";
import { Stat, StatDescription, StatLabel, StatValue } from "@/components/ui/stat";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { DbPerfActivity, DbPerfIndexes, DbPerfLocks, DbPerfProgress, DbPerfReplication, DbPerfSample, DbPerfStatements, DbPerfTables } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { ArrowClockwise } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { hitRatio, NO_HISTORY, type PerfHistory, type PerfParams, type PerfPoint, type PerfView, perfPlace, readPerf, sizeText } from "./perf";
import { useSamples } from "./perf-samples";
import { Activity, PerfLoading, Relations, Running, Statements } from "./PerfLists";
import { serverOf } from "./state";

/** Off until the person picks an interval (DOC-33 OQ 49). */
const DEFAULT_REFRESH_MS = 0;

/** What each list is read from. */
interface Answers {
  activity: DbPerfActivity;
  locks: DbPerfLocks;
  statements: DbPerfStatements;
  tables: DbPerfTables;
  indexes: DbPerfIndexes;
  running: { replication: DbPerfReplication; progress: DbPerfProgress };
}
type Answer = { [K in keyof Answers]?: { data: Answers[K]; at: number } };

/** The list a place shows; the overview has the samples. */
const listOf = (p: PerfParams): keyof Answers | null => {
  switch (p.view) {
    case "overview":
      return null;
    case "activity":
      return p.activity === "locks" ? "locks" : "activity";
    case "tables":
      return p.relations;
    case "replication":
      return "running";
    default:
      return p.view;
  }
};

const statGrid = "grid grid-cols-2 gap-x-inline-xl gap-y-stack-lg @3xl:grid-cols-3 @7xl:grid-cols-6";
const chartGrid = "grid grid-cols-1 gap-stack-lg @3xl:grid-cols-2";

function Cards({ sample, tps }: { sample: DbPerfSample; tps: number | null }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const since = sample.resetMs !== undefined ? t(($) => $.perf.since, { time: f.date(new Date(sample.resetMs)) }) : t(($) => $.perf.sinceStart);
  const hit = hitRatio(sample.blocksHit, sample.blocksRead);
  const ended = sample.commits + sample.rollbacks;
  const states = [t(($) => $.perf.activeN, { n: f.count(sample.active) }), t(($) => $.perf.idleInTransactionN, { n: f.count(sample.idleInTransaction) }), ...(sample.hidden > 0 ? [t(($) => $.perf.hiddenN, { n: f.count(sample.hidden) })] : [])];
  const cards: { label: string; value: ReactNode; more: string; warn?: boolean }[] = [
    { label: t(($) => $.perf.size), value: sample.sizeBytes === undefined ? "—" : sizeText(f, sample.sizeBytes), more: sample.sizeBytes === undefined ? t(($) => $.perf.sizeUnknown, { name: sample.database }) : sample.database },
    { label: t(($) => $.perf.connections), value: t(($) => $.perf.ofMax, { n: f.count(sample.connections), max: f.count(sample.maxConnections) }), more: states.join(" · ") },
    { label: t(($) => $.perf.transactions), value: tps === null ? "—" : f.number(tps, { maximumFractionDigits: 1 }), more: ended > 0 ? t(($) => $.perf.committed, { share: f.percent(sample.commits / ended, 1) }) : since },
    { label: t(($) => $.perf.hitRatio), value: hit === null ? "—" : f.percent(hit, 1), more: since },
    { label: t(($) => $.perf.deadlocks), value: f.count(sample.deadlocks), more: since, warn: sample.deadlocks > 0 },
    { label: t(($) => $.perf.tempFiles), value: sizeText(f, sample.tempBytes), more: t(($) => $.perf.files, { count: sample.tempFiles, n: f.count(sample.tempFiles) }) },
  ];
  return (
    <div className={statGrid} data-testid="perf-cards">
      {cards.map((c) => (
        <Stat key={c.label} size="sm">
          <StatLabel title={c.label}>{c.label}</StatLabel>
          <StatValue className={c.warn ? "text-warning-fg" : ""}>{c.value}</StatValue>
          <StatDescription>{c.more}</StatDescription>
        </Stat>
      ))}
    </div>
  );
}

function Overview({ history, everyMs, paused }: { history: PerfHistory; everyMs: number; paused: boolean }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const { last, points } = history;
  const time = useCallback((v: unknown) => f.time(new Date(Number(v))), [f]);
  // A share in per cent, so that the axis has round ticks.
  const data = useMemo(() => points.map((p) => ({ ...p, hit: p.hit === null ? null : p.hit * 100 })), [points]);
  const hidden = points.some((p) => (p.hidden ?? 0) > 0);
  const series = useMemo(() => {
    const one = (key: keyof PerfPoint, label: string): ChartSeries => ({ key, label });
    return {
      transactions: [one("transactions", t(($) => $.perf.transactions))],
      connections: [one("active", t(($) => $.perf.active)), one("idle", t(($) => $.perf.idle)), one("idleInTransaction", t(($) => $.perf.idleInTransaction)), ...(hidden ? [one("hidden", t(($) => $.perf.hidden))] : [])],
      hit: [one("hit", t(($) => $.perf.hitRatio))],
      rows: [one("returned", t(($) => $.perf.returned)), one("fetched", t(($) => $.perf.fetched))],
    };
  }, [t, hidden]);
  if (!last)
    return (
      <PerfLoading>
        <div className="flex flex-col gap-stack-xl p-inset-lg">
          <div className={statGrid}>
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-control-lg" />
            ))}
          </div>
          <div className={chartGrid}>
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-panel-xs" />
            ))}
          </div>
        </div>
      </PerfLoading>
    );
  const drawn = points.length > 1;
  const number = (v: number) => f.number(v, { maximumFractionDigits: 1 });
  const compact = (v: number) => f.number(v, { notation: "compact", maximumFractionDigits: 1 });
  const chart = (title: string, unit: string, of: readonly ChartSeries[], format: (v: number) => string, type: "line" | "area" = "line") => (
    <section aria-label={title} className="flex min-w-0 flex-col gap-stack-xs">
      <h3 className="text-body-1-strong text-fg">
        {title} <span className="text-caption-1 text-fg-muted">{unit}</span>
      </h3>
      {drawn ? (
        <Chart type={type} aria-label={t(($) => $.perf.chartName, { title })} data={data} x="t" xFormat={time} series={of} valueFormat={format} tickFormat={type === "area" ? compact : format} />
      ) : (
        <p className="flex h-panel-xs items-center justify-center text-center text-body-1 text-fg-muted">{everyMs === 0 ? t(($) => $.perf.off) : t(($) => $.perf.collecting)}</p>
      )}
    </section>
  );
  return (
    <>
      <div className="@container flex min-h-0 flex-1 flex-col gap-stack-xl overflow-y-auto p-inset-lg" tabIndex={0} role="region" aria-label={t(($) => $.perf.overview)}>
        <Cards sample={last} tps={points.at(-1)?.transactions ?? null} />
        <div className={chartGrid}>
          {chart(t(($) => $.perf.transactions), t(($) => $.perf.last15), series.transactions, number)}
          {chart(t(($) => $.perf.byState), t(($) => $.perf.last15), series.connections, number)}
          {chart(t(($) => $.perf.hitRatio), t(($) => $.perf.last15), series.hit, (v) => f.percent(v / 100, 1))}
          {chart(t(($) => $.perf.rows), t(($) => $.perf.rowsUnit), series.rows, number, "area")}
        </div>
      </div>
      <PageFooter>
        <span className="flex-1">{t(($) => $.perf.kept)}</span>
        {everyMs > 0 && !paused ? <span>{t(($) => $.perf.sampled, { interval: f.duration(everyMs) })}</span> : null}
      </PageFooter>
    </>
  );
}

export function PerfTab(props: TabProps) {
  // The charts go on after a reconnect, with a gap; another server's start again.
  const { host, port, database } = props.profile.fields;
  return <PerfOf key={JSON.stringify([host, port, database])} {...props} />;
}

function PerfOf(props: TabProps) {
  const { connId, profile } = props;
  const kept = useRef<PerfHistory>(NO_HISTORY);
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  return <Performance key={connId} {...props} connId={connId} kept={kept} />;
}

function Performance({ tab, profile, connId, client, active, useTabActions, note, navigate, kept }: TabProps & { connId: string; kept: RefObject<PerfHistory> }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  // The tab's place, and what was chosen here since (a screen without the shell keeps only that).
  const placeKey = JSON.stringify(tab.params);
  const [chosen, setChosen] = useState({ placeKey, params: readPerf(tab.params) });
  const params = chosen.placeKey === placeKey ? chosen.params : readPerf(tab.params);
  const set = (patch: Partial<PerfParams>) => {
    setChosen({ placeKey, params: { ...params, ...patch } });
    navigate?.({ ...perfPlace(), params: { ...tab.params, ...patch } }, { replace: true });
  };

  // ---- The list on the screen ----
  const list = listOf(params);
  const { order } = params;
  const [answers, setAnswers] = useState<Answer>({});
  const [failure, setFailure] = useState<{ list: keyof Answers; error: DescribedError } | null>(null);
  const [asking, setAsking] = useState(0);
  const newest = useRef<Partial<Record<keyof Answers, number>>>({});
  const calls = useRef(0);
  const read = useCallback(
    async (which: keyof Answers) => {
      const mine = (calls.current += 1);
      newest.current[which] = mine;
      const input = { connId };
      const perf = client.db.perf;
      const readers: { [K in keyof Answers]: () => Promise<Answers[K]> } = {
        activity: () => perf.activity(input),
        locks: () => perf.locks(input),
        statements: () => perf.statements({ connId, sort: order }),
        tables: () => perf.tables(input),
        indexes: () => perf.indexes(input),
        running: async () => ({ replication: await perf.replication(input), progress: await perf.progress(input) }),
      };
      const data = await readers[which]();
      // A later question (another order) has been asked since: its answer is the one to show.
      if (newest.current[which] !== mine) return;
      setAnswers((a) => ({ ...a, [which]: { data, at: Date.now() } }));
      setFailure((x) => (x?.list === which ? null : x));
    },
    [client, connId, order],
  );
  const latest = useRef({ note, read });
  latest.current = { note, read };
  const load = useCallback(async (which: keyof Answers) => {
    setAsking((n) => n + 1);
    try {
      await latest.current.read(which);
    } catch (e) {
      setFailure({ list: which, error: latest.current.note(e) });
    } finally {
      setAsking((n) => n - 1);
    }
  }, []);
  // A list is read when it is opened, not each time the tab comes back.
  const wanted = list === null ? null : list === "statements" ? `${list} ${order}` : list;
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!active || opened.current === wanted) return;
    opened.current = wanted;
    if (list !== null) void load(list);
  }, [active, wanted, list, load]);

  // ---- Auto refresh and the samples ----
  const [asked, setAsked] = useState(0);
  const answer = list === null ? undefined : answers[list];
  const auto = useAutoRefresh({
    kind: "db.perf",
    defaultMs: DEFAULT_REFRESH_MS,
    active,
    enabled: list !== null,
    data: answer?.data ?? null,
    run: () => (list === null ? Promise.resolve() : read(list)),
    note,
  });
  const everyMs = auto.paused ? 0 : auto.ms;
  const samples = useSamples({ client, connId, active, everyMs, asked, kept, note });
  const at = list === null ? samples.at : (answer?.at ?? null);
  const refresh = () => (list === null ? setAsked((n) => n + 1) : void load(list));
  useTabActions({ refresh });

  const last = samples.history.last;
  const error = list === null ? (last ? null : samples.error) : failure?.list === list ? failure.error : null;
  const subtitle = [profile.name, serverOf(connId), ...(last ? [t(($) => $.perf.database, { name: last.database }), t(($) => $.perf.up, { time: f.duration(Math.max(0, last.atMs - last.startedMs)) })] : [])].filter(Boolean).join(" · ");
  const user = typeof profile.fields["user"] === "string" ? profile.fields["user"] : "";
  const place = { tab, navigate };
  const views: Record<PerfView, string> = {
    overview: t(($) => $.perf.overview),
    activity: t(($) => $.perf.activity),
    statements: t(($) => $.perf.statements),
    tables: t(($) => $.perf.tables),
    replication: t(($) => $.perf.replication),
  };
  const lists = { params, set, place, user };
  return (
    <Page className="@container">
      <PageHeader
        title={t(($) => $.perf.title)}
        subtitle={subtitle}
        wrapActions
        actions={
          <>
            <AutoRefreshControl auto={{ ...auto, updatedAt: at, failure: list === null ? (last ? samples.error : null) : auto.failure }} />
            <IconButton appearance="subtle" aria-label={t(($) => $.perf.refresh)} title={t(($) => $.perf.refresh)} loading={asking > 0} onClick={refresh}>
              <Icon icon={ArrowClockwise} />
            </IconButton>
          </>
        }
      />
      <Tabs value={params.view} onValueChange={(v) => set({ view: v as PerfView })} className="mt-stack-md flex min-h-0 flex-1 flex-col">
        <TabsList aria-label={t(($) => $.perf.views)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-item]:first-child]:-ms-inline-md [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md">
          {(Object.keys(views) as PerfView[]).map((v) => (
            <TabsTrigger key={v} value={v} {...(v === "activity" && answers.activity ? { count: answers.activity.data.total } : {})}>
              {views[v]}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={params.view} className="flex min-h-0 flex-1 flex-col">
          {error ? <ErrorState error={error} onRetry={refresh} onRefresh={refresh} /> : null}
          {params.view === "overview" ? (
            last || !error ? (
              <Overview history={samples.history} everyMs={auto.ms} paused={auto.paused} />
            ) : null
          ) : params.view === "activity" ? (
            <Activity {...lists} activity={answers.activity?.data} locks={answers.locks?.data} failed={error !== null} target={{ client, connId, profile }} onSignalled={() => void load("activity")} />
          ) : params.view === "statements" ? (
            <Statements {...lists} data={answers.statements?.data} failed={error !== null} />
          ) : params.view === "tables" ? (
            <Relations {...lists} tables={answers.tables?.data} indexes={answers.indexes?.data} failed={error !== null} />
          ) : (
            <PageRegion className="mt-0 border-t-0">
              <Running data={answers.running?.data} user={user} failed={error !== null} />
            </PageRegion>
          )}
        </TabsContent>
      </Tabs>
    </Page>
  );
}
