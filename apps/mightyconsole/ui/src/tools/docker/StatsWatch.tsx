// Stats of every running container, for the host (`docker.stats {}`, a tree node under the host)
// and for one Compose project (its tab's third view), TSK-244 to the approved mockup
// docs/mockups/mightyconsole/docker-compose (frames s-host, s-flat, s-project, st-*, r-none, u-none;
// DOC-21 Open question 114). Numbers now, no history: one frame every 2 s from
// `docker.stats.watch`, CPU as `docker stats` reads it (100 % is one CPU, so the sums add up). Tiles
// with the totals, a table grouped by project with each group's sums and a total row, any column
// sorts. Over the server's cap (50, the busiest) a banner says so and the name filter goes to the
// server to pick others; otherwise it filters here. A stream that fails keeps the last numbers,
// greyed, and starts again after 5 s.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AccessPage, useGateFor } from "@/app/access-ui";
import { liveTimeout } from "@/app/client";
import { columnWidths } from "@/app/table-prefs";
import { LinkButton, Page, PageBar, PageFooter, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { useActiveGate } from "@/app/while-active";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState, EmptyStateActions, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { SearchInput } from "@/components/ui/search-input";
import { Skeleton } from "@/components/ui/skeleton";
import { Stat, StatDescription, StatLabel, StatValue } from "@/components/ui/stat";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow, type TableSort, type TableSortValue, sortRows, tableSortProps } from "@/components/ui/table";
import * as api from "@/gen/api";
import { ArrowClockwise, BoxMultiple, ChevronDown, ChevronRight, Pause, Play, Stack, TableSimple } from "@/lib/icons";
import { cn } from "@/lib/cn";
import { UsageMeter } from "../k8s/TopTab";
import type { DescribedError, LinkEvent, TabProps } from "../types";
import { type StatsFrame, type StatsNow, type StatsRow, clockText, fixed, formatMiB, formatRate, parseLines, stateLabel } from "./format";
import { FullText } from "./parts";
import { containerPlace, projectPlace } from "./places";

/** The server's cap: past it, the busiest only (DOC-21 Open question 114). */
/** A total, drawn as the mockup's tile: a card with a subtle border. */
const tile = "rounded-lg border border-border-subtle px-inset-md py-inset-sm";

export const STATS_CAP = 50;

/** The pause before a failed stream starts again. */
export const STATS_RETRY_MS = 5000;

/** How long typing waits before a filter goes to the server (over the cap only). */
const FILTER_DEBOUNCE_MS = 300;

type Column = "name" | "second" | "cpu" | "memory" | "limit" | "network" | "block" | "pids";

/** `61.4 %`. */
export const percentText = (v: number) => `${fixed(v, 1)} %`;

/** The sums of rows with a sample. */
export function totals(rows: readonly StatsRow[]) {
  const sum = (pick: (s: StatsNow) => number) => rows.reduce((a, r) => a + (r.sample ? pick(r.sample) : 0), 0);
  return {
    sampled: rows.filter((r) => r.sample).length,
    cpu: sum((s) => s.cpuPercent),
    memory: sum((s) => s.memoryUsed),
    rx: sum((s) => s.rxRate),
    tx: sum((s) => s.txRate),
    read: sum((s) => s.readRate),
    write: sum((s) => s.writeRate),
    pids: sum((s) => s.pids),
  };
}

const sortValue = (column: Column, project: boolean) => (r: StatsRow): TableSortValue => {
  const s = r.sample;
  switch (column) {
    case "name":
      return r.name;
    case "second":
      return project ? r.service : r.project;
    case "cpu":
      return s?.cpuPercent;
    case "memory":
      return s?.memoryUsed;
    case "limit":
      return s?.memoryLimit ? s.memoryUsed / s.memoryLimit : null;
    case "network":
      return s ? s.rxRate + s.txRate : null;
    case "block":
      return s ? s.readRate + s.writeRate : null;
    case "pids":
      return s?.pids;
  }
};

/** Runs `docker.stats.watch` while connected and not paused; a failed stream starts again after a pause. */
function useStatsWatch({ client, connId, note, project, name, paused, active, restart }: Pick<TabProps, "client" | "connId" | "note" | "active"> & { project: string | undefined; name: string; paused: boolean; restart: number }) {
  const [frame, setFrame] = useState<StatsFrame | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [running, setRunning] = useState(false);
  const gate = useActiveGate(active);

  useEffect(() => {
    if (connId === null || paused) return undefined;
    let stopped = false;
    let cancel: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const decoder = new TextDecoder();
    const run = async () => {
      if (stopped) return;
      const call = client.docker.stats.watch({ connId, streamId: crypto.randomUUID(), project: project ?? null, name: name || null }, liveTimeout(api.procedures.docker.stats.watch));
      cancel = () => call.cancel();
      setRunning(true);
      try {
        for await (const chunk of call.chunks()) {
          // Hidden (TSK-107): the frame waits in the stream's credits, and the server reads nothing meanwhile.
          await gate.idle();
          if (stopped) return;
          const frames = parseLines<StatsFrame>(chunk, decoder);
          const last = frames[frames.length - 1];
          if (last) {
            setFrame(last);
            setError(null);
          }
        }
        await call.result;
      } catch (e) {
        if (stopped) return;
        const d = note(e);
        setRunning(false);
        // The handle is gone: the shell connects again and gives a new connId.
        if (d.code === "Cancelled" || d.code === "NotFound") return;
        setError(d);
        timer = setTimeout(() => void run(), STATS_RETRY_MS);
      }
    };
    void run();
    return () => {
      stopped = true;
      cancel?.();
      if (timer !== null) clearTimeout(timer);
      setRunning(false);
    };
  }, [client, connId, note, project, name, paused, restart, gate]);

  return { frame, error, running };
}

export interface StatsViewProps extends Pick<TabProps, "client" | "connId" | "note" | "active" | "profile" | "useTabActions" | "openTab" | "go" | "onLive"> {
  /** One Compose project (its tab's Stats view, under the project's own header); the host when absent. */
  project?: string | undefined;
}

/** The host's Stats tab (`docker.stats {}`). */
export function StatsTab(props: TabProps) {
  return <StatsView {...props} />;
}

export function StatsView({ client, connId, note, active, profile, useTabActions, openTab, go: goProp, onLive, project }: StatsViewProps) {
  const { t } = useTranslation("docker");
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const refusal = useGateFor("docker.stats.watch", t(($) => $.watch.what), profile);
  const [paused, setPaused] = useState(false);
  const [restart, setRestart] = useState(0);
  const [search, setSearch] = useState("");
  const [serverName, setServerName] = useState("");
  const [grouped, setGrouped] = useState(true);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [sort, setSort] = useState<TableSort<Column> | undefined>({ column: "cpu", direction: "descending" });
  // Refused: no stream at all (the page says what it needs).
  const watch = useStatsWatch({ client, connId, note, project, name: serverName, paused: paused || refusal !== null, active, restart });
  const frame = watch.frame;
  const capped = frame !== null && frame.running > STATS_CAP;

  // Over the cap the filter picks containers on the server; under it, here.
  const searchRef = useRef(search);
  searchRef.current = search;
  useEffect(() => {
    if (!capped) {
      setServerName("");
      return undefined;
    }
    const timer = setTimeout(() => setServerName(searchRef.current.trim()), FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [capped, search]);

  useTabActions({ refresh: () => setRestart((n) => n + 1) });
  const live = !paused && watch.running && watch.error === null;
  // The tab's dot (only the host's tab: a project tab's Logs reports its own).
  useEffect(() => {
    if (project !== undefined) return undefined;
    onLive(paused ? { status: "paused" } : live ? { status: "live" } : null);
    return () => onLive(null);
  }, [onLive, project, paused, live]);

  const needle = search.trim().toLowerCase();
  const rows = useMemo(() => (frame?.containers ?? []).filter((r) => capped || !needle || r.name.toLowerCase().includes(needle)), [frame, capped, needle]);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  if (refusal) return <AccessPage refusal={refusal} title={t(($) => $.watch.mayNot, { host: profile.name })} />;

  const waiting = frame === null && !paused && watch.error === null;
  const stale = watch.error !== null && frame !== null;
  const empty = frame !== null && frame.running === 0 && frame.containers.length === 0;
  const loading = frame !== null && frame.containers.every((r) => !r.sample) && !stale;

  const header =
    project === undefined ? (
      <PageHeader
        title={t(($) => $.watch.title)}
        adornment={
          empty ? null : (
            <Badge appearance="tint" variant={paused ? "warning" : live ? "success" : "neutral"}>
              {paused ? t(($) => $.watch.paused) : live ? t(($) => $.watch.live) : t(($) => $.watch.stopped)}
            </Badge>
          )
        }
        subtitle={[profile.name, t(($) => $.watch.noHistory), empty ? null : t(($) => $.watch.oneCpu)].filter(Boolean).join(" · ")}
        actions={
          empty ? null : (
            <>
              <Button appearance="subtle" onClick={() => setPaused((p) => !p)}>
                <Icon icon={paused ? Play : Pause} /> {paused ? t(($) => $.action.resume, { ns: "common" }) : t(($) => $.action.pause, { ns: "common" })}
              </Button>
              <Button appearance="subtle" onClick={() => setRestart((n) => n + 1)}>
                <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
              </Button>
            </>
          )
        }
      />
    ) : null;

  if (empty) {
    return (
      <Page>
        {header}
        <PageRegion>
          <EmptyState>
            <EmptyStateIcon>
              <Icon icon={TableSimple} />
            </EmptyStateIcon>
            <EmptyStateTitle>{project === undefined ? t(($) => $.watch.emptyTitle, { host: profile.name }) : t(($) => $.watch.emptyProjectTitle, { project })}</EmptyStateTitle>
            <EmptyStateDescription>{project === undefined ? t(($) => $.watch.emptyText, { count: frame.notRunning, host: profile.name }) : t(($) => $.watch.emptyProjectText, { count: frame.notRunning, project })}</EmptyStateDescription>
            {project === undefined ? (
              <EmptyStateActions>
                <Button appearance="secondary" onClick={(e) => go({ kind: "docker.containers", params: {}, title: t(($) => $.nav.containersOn, { profile: profile.name }) }, e)}>
                  <Icon icon={BoxMultiple} /> {t(($) => $.watch.openContainers)}
                </Button>
              </EmptyStateActions>
            ) : null}
          </EmptyState>
        </PageRegion>
      </Page>
    );
  }

  const host = project === undefined;
  const withProjects = host && (frame?.containers ?? []).some((r) => r.project);
  const byGroup = host && withProjects && grouped;
  const second: "project" | "service" | null = !host ? "service" : withProjects && !byGroup ? "project" : null;
  const sorted = sort ? sortRows(rows, sortValue(sort.column, !host), sort.direction) : rows;
  const groups = byGroup
    ? [...new Set(sorted.map((r) => r.project ?? null))].sort((a, b) => Number(a === null) - Number(b === null)).map((g) => ({ project: g, rows: sorted.filter((r) => (r.project ?? null) === g) }))
    : [{ project: null as string | null, rows: sorted }];
  const all = totals(rows);
  const cpus = frame?.cpus ?? 0;
  const restarting = (frame?.containers ?? []).filter((r) => r.state === "restarting").length;
  const time = frame ? clockText(frame.timeMs) : "";
  const head = (column: Column, label: string, align: "start" | "end" = "start") => (
    <TableHead align={align} {...tableSortProps(sort, column, setSort)}>
      {label}
    </TableHead>
  );
  const cols = second ? 8 : 7;
  const cells = (s: { cpu: number; memory: number; rx: number; tx: number; read: number; write: number; pids: number }, limit: ReactNode) => (
    <>
      <TableCell align="end">{percentText(s.cpu)}</TableCell>
      <TableCell align="end">{formatMiB(s.memory)}</TableCell>
      <TableCell>{limit}</TableCell>
      <TableCell align="end">
        {formatRate(s.rx)} <span className="text-fg-muted">/</span> {formatRate(s.tx)}
      </TableCell>
      <TableCell align="end">
        {formatRate(s.read)} <span className="text-fg-muted">/</span> {formatRate(s.write)}
      </TableCell>
      <TableCell align="end">{s.pids}</TableCell>
    </>
  );
  /** CPU to PIDs before a sample; the third is the bar of its limit. */
  const blanks = Array.from({ length: 6 }, (_, i) => (
    <TableCell key={i} align={i === 2 ? "start" : "end"}>
      <Skeleton variant="text" className={i === 2 ? "w-field" : "ms-auto w-inline-xl"} />
    </TableCell>
  ));
  const row = (r: StatsRow) => {
    const s = r.sample;
    const open = (e?: LinkEvent) => go(containerPlace(r.name), e);
    return (
      <TableRow key={r.id} className={cn(stale && "opacity-55")}>
        <TableCell className={cn(byGroup && "ps-inset-xl")}>
          <span className="flex min-w-0 items-center gap-inline-sm">
            <FullText text={r.name} link className="font-mono">
              <LinkButton className="max-w-full truncate font-mono" place={containerPlace(r.name)} onOpen={open}>
                {r.name}
              </LinkButton>
            </FullText>
            {r.state !== "running" ? (
              <Badge appearance="dot" size="sm" variant={r.state === "restarting" ? "warning" : "neutral"}>
                {stateLabel(r.state)}
              </Badge>
            ) : null}
          </span>
        </TableCell>
        {second ? <TableCell className="text-fg-muted">{(second === "service" ? r.service : r.project) ?? "—"}</TableCell> : null}
        {r.state === "restarting" ? (
          <TableCell colSpan={6} className="text-fg-muted">
            {t(($) => $.watch.restartingRow)}
          </TableCell>
        ) : !s ? (
          blanks
        ) : (
          cells({ cpu: s.cpuPercent, memory: s.memoryUsed, rx: s.rxRate, tx: s.txRate, read: s.readRate, write: s.writeRate, pids: s.pids }, s.memoryLimit ? <UsageMeter pct={Math.round((s.memoryUsed / s.memoryLimit) * 100)} label={t(($) => $.watch.ofLimitOf, { name: r.name })} /> : <span className="text-fg-muted">{t(($) => $.stats.noLimit)}</span>)
        )}
      </TableRow>
    );
  };

  return (
    <Page>
      {header}
      <PageBar aria-label={t(($) => $.watch.options)}>
        <SearchInput aria-label={t(($) => $.watch.filter)} value={search} onValueChange={setSearch} placeholder={t(($) => $.watch.filter)} className="w-panel-xs" />
        {withProjects ? (
          <label className="flex items-center gap-inline-sm whitespace-nowrap text-body-1 text-fg">
            <Checkbox checked={grouped} onCheckedChange={(c) => setGrouped(c === true)} /> {t(($) => $.watch.group)}
          </label>
        ) : null}
        <span className="flex-1" />
        <span className="whitespace-nowrap text-body-1 text-fg-muted">
          {frame === null ? (waiting ? t(($) => $.stats.waiting) : null) : stale ? t(($) => $.watch.lastAt, { time }) : loading ? t(($) => $.watch.waiting, { count: frame.containers.length }) : paused ? t(($) => $.watch.lastAt, { time }) : t(($) => $.watch.sampledAt, { time, n: 2 })}
        </span>
      </PageBar>
      {watch.error ? (
        <Alert intent="danger" className="mx-inset-lg mt-stack-sm">
          <AlertTitle>{t(($) => $.watch.stoppedTitle, { reason: watch.error.title })}</AlertTitle>
          <AlertDescription>{[watch.error.description, t(($) => $.watch.retrying, { seconds: STATS_RETRY_MS / 1000 })].filter(Boolean).join(" ")}</AlertDescription>
          <AlertActions>
            <Button size="small" appearance="secondary" onClick={() => setRestart((n) => n + 1)}>
              {t(($) => $.watch.retryNow)}
            </Button>
          </AlertActions>
        </Alert>
      ) : null}
      {capped ? (
        <Alert intent="warning" className="mx-inset-lg mt-stack-sm">
          <AlertTitle>{t(($) => $.watch.cappedTitle, { shown: frame.containers.filter((r) => r.state !== "restarting").length, matched: frame.matched })}</AlertTitle>
          <AlertDescription>{t(($) => $.watch.cappedText, { cap: STATS_CAP })}</AlertDescription>
        </Alert>
      ) : null}
      <PageRegion>
        {frame === null && !waiting ? null : (
          <>
            {frame === null || capped ? null : (
              <div role="group" aria-label={t(($) => $.watch.totals)} className="grid grid-cols-2 gap-inline-md px-inset-lg py-stack-md md:grid-cols-3 xl:grid-cols-5">
                <Stat size="sm" className={tile}>
                  <StatLabel>{t(($) => $.column.cpu)}</StatLabel>
                  <StatValue>{loading ? "—" : percentText(all.cpu)}</StatValue>
                  <StatDescription>{loading || cpus === 0 ? null : t(($) => $.watch.ofCpus, { percent: percentText(all.cpu / cpus), count: cpus })}</StatDescription>
                </Stat>
                <Stat size="sm" className={tile}>
                  <StatLabel>{t(($) => $.stats.memory)}</StatLabel>
                  <StatValue>{loading ? "—" : formatMiB(all.memory)}</StatValue>
                  <StatDescription>{loading || frame.memoryTotal === 0 ? null : t(($) => $.watch.ofMemory, { percent: percentText((all.memory / frame.memoryTotal) * 100), memory: formatMiB(frame.memoryTotal) })}</StatDescription>
                </Stat>
                <Stat size="sm" className={tile}>
                  <StatLabel>{t(($) => $.stats.netIn)}</StatLabel>
                  <StatValue>{loading ? "—" : formatRate(all.rx)}</StatValue>
                  <StatDescription>{loading ? null : t(($) => $.stats.netOut, { rate: formatRate(all.tx) })}</StatDescription>
                </Stat>
                <Stat size="sm" className={tile}>
                  <StatLabel>{t(($) => $.stats.blockIo)}</StatLabel>
                  <StatValue>{loading ? "—" : t(($) => $.stats.readTotal, { bytes: formatRate(all.read) })}</StatValue>
                  <StatDescription>{loading ? null : t(($) => $.watch.written, { rate: formatRate(all.write) })}</StatDescription>
                </Stat>
                <Stat size="sm" className={tile}>
                  <StatLabel>{t(($) => $.nav.containers)}</StatLabel>
                  <StatValue>{t(($) => $.count.running, { n: frame.running })}</StatValue>
                  <StatDescription>{host ? t(($) => $.watch.restartingNotRunning, { restarting, notRunning: frame.notRunning }) : t(($) => $.count.restarting, { n: restarting })}</StatDescription>
                </Stat>
              </div>
            )}
            <Table key={second ?? "plain"} aria-label={t(($) => $.watch.title)} aria-busy={waiting} size="small" className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths(`docker.stats.${second ?? "plain"}`)}>
              <TableHeader>
                <TableRow>
                  {head("name", t(($) => $.watch.container))}
                  {second ? head("second", second === "service" ? t(($) => $.column.service) : t(($) => $.nav.project)) : null}
                  {head("cpu", t(($) => $.column.cpuPercent), "end")}
                  {head("memory", t(($) => $.column.memory), "end")}
                  {head("limit", t(($) => $.watch.ofLimit))}
                  {head("network", t(($) => $.watch.network), "end")}
                  {head("block", t(($) => $.watch.block), "end")}
                  {head("pids", t(($) => $.column.pids), "end")}
                </TableRow>
              </TableHeader>
              <TableBody>
                {waiting
                  ? [0, 1, 2].map((i) => (
                      <TableRow key={i}>
                        <TableCell>
                          <Skeleton variant="text" className="w-field" />
                        </TableCell>
                        {second ? (
                          <TableCell>
                            <Skeleton variant="text" className="w-inline-xl" />
                          </TableCell>
                        ) : null}
                        {blanks}
                      </TableRow>
                    ))
                  : null}
                {rows.length === 0 && !waiting ? (
                  <TableRow>
                    <TableCell colSpan={cols} className="text-fg-muted">
                      {t(($) => $.watch.noMatch, { filter: search.trim() })}
                    </TableCell>
                  </TableRow>
                ) : null}
                {groups.flatMap((g) => {
                  if (!byGroup) return g.rows.map(row);
                  const key = g.project ?? "";
                  const closed = collapsed.has(key);
                  const sums = totals(g.rows);
                  const label = g.project ?? t(($) => $.containers.noProject);
                  return [
                    <TableRow key={`group:${key}`} className="bg-neutral-subtle text-body-1-strong">
                      <TableCell>
                        <span className="flex items-center gap-inline-sm">
                          <IconButton
                            size="small"
                            appearance="subtle"
                            aria-expanded={!closed}
                            aria-label={closed ? t(($) => $.containers.showProject, { project: label }) : t(($) => $.containers.hideProject, { project: label })}
                            onClick={() =>
                              setCollapsed((c) => {
                                const next = new Set(c);
                                if (closed) next.delete(key);
                                else next.add(key);
                                return next;
                              })
                            }
                          >
                            <Icon icon={closed ? ChevronRight : ChevronDown} />
                          </IconButton>
                          {g.project !== null ? (
                            <>
                              <Icon icon={Stack} />
                              <LinkButton className="text-body-1-strong" place={projectPlace(g.project)} onOpen={(e) => go(projectPlace(g.project!), e)}>
                                {g.project}
                              </LinkButton>
                            </>
                          ) : (
                            <span className="text-body-1-strong text-fg">{label}</span>
                          )}
                          <span className="text-fg-muted">{t(($) => $.count.container, { count: g.rows.length })}</span>
                        </span>
                      </TableCell>
                      {loading ? <TableCell colSpan={6} /> : <>{cells(sums, null)}</>}
                    </TableRow>,
                    ...(closed ? [] : g.rows.map(row)),
                  ];
                })}
              </TableBody>
              {capped || loading || rows.length === 0 ? null : (
                <TableFooter>
                  <TableRow className="text-body-1-strong">
                    <TableCell colSpan={second ? 2 : 1}>
                      {t(($) => $.watch.total)} <span className="font-normal text-fg-muted">{t(($) => $.watch.sampled, { n: all.sampled })}</span>
                    </TableCell>
                    {cells(all, null)}
                  </TableRow>
                </TableFooter>
              )}
            </Table>
          </>
        )}
        <PageFooter>
          <span>
            {frame === null
              ? null
              : capped
                ? t(($) => $.watch.cappedTotal, { n: all.sampled, cpu: percentText(all.cpu), percent: percentText(cpus ? all.cpu / cpus : 0), count: cpus, memory: formatMiB(all.memory) })
                : frame.notRunning > 0
                  ? t(($) => $.watch.footer, { n: frame.running, stopped: frame.notRunning, names: frame.notRunningNames.join(", ") + (frame.notRunning > frame.notRunningNames.length ? ", …" : "") })
                  : t(($) => $.watch.footerAll, { n: frame.running })}
          </span>
        </PageFooter>
      </PageRegion>
    </Page>
  );
}
