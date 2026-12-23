// A container's Stats (Mightyconsole spec §10.4, TSK-81 mockup frame docker-stats): stat tiles
// (CPU, memory used and limit, network in and out, block I/O, PIDs) and charts of the last
// 5 minutes from `docker.containers.stats`, one sample a second kept in the tab. One axis per
// chart; two series get a legend and the chart palette's first two slots; the Chart's tooltip and
// keyboard read the values at a time; Table lists the samples. A stopped container says "Not
// running". The stream is push-only: the server drops samples a paused reader did not take, and
// the count shows in the status bar. Beside them, the container's Processes (`docker top`, batch 4).
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActiveGate } from "@/app/while-active";
import { i18n } from "@/i18n/i18n";
import { Chart } from "@/components/ui/chart";
import { Stat, StatDescription, StatLabel, StatValue } from "@/components/ui/stat";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleButton } from "@/components/ui/toggle-button";
import { liveTimeout } from "@/app/client";
import { PageBar, chipClass, gutterTable } from "@/app/page";
import { EmptyPart, ErrorState, LiveBadge } from "@/app/states";
import * as api from "@/gen/api";
import type { ContainerOverview } from "@/gen/api";
import { cn } from "@/lib/cn";
import type { DescribedError, LiveState, TabProps } from "../types";
import { type StatsPoint, type StatsSample, clockText, fixed, formatBytes, formatMiB, formatRate, parseLines, withRates } from "./format";
import { ProcessesPanel } from "./ProcessesPanel";
import { type SortTab, columnWidths } from "@/app/table-prefs";
import { BoxMultiple } from "@/lib/icons";

/** Samples kept: 5 minutes at one a second. */
export const STATS_WINDOW = 300;

/** Rows of the Table view: the last minute. */
const TABLE_ROWS = 60;

/** `38.2 %`, `0.42 %`, `0.031 %`: small shares keep enough digits to tell the ticks apart. */
export function formatPercent(v: number): string {
  const a = Math.abs(v);
  return `${a === 0 ? "0" : fixed(v, a >= 10 ? 1 : a >= 0.1 ? 2 : 3)} %`;
}

/** CPUs the percentage is read against: the limit when there is one, else the host's. */
export function cpuBase(overview: Pick<ContainerOverview, "cpus">, sample: Pick<StatsSample, "onlineCpus">): { cpus: number; limit: boolean } {
  return overview.cpus !== undefined ? { cpus: overview.cpus, limit: true } : { cpus: sample.onlineCpus, limit: false };
}

export interface StatsPanelProps extends Pick<TabProps, "client" | "connId" | "note" | "onLive" | "useTabActions" | "active">, SortTab {
  container: string;
  overview: ContainerOverview;
}

export function StatsPanel({ client, connId, note, onLive, useTabActions, container, overview, active, tab, navigate }: StatsPanelProps) {
  const { t } = useTranslation("docker");
  const gate = useActiveGate(active);
  const [points, setPoints] = useState<StatsPoint[]>([]);
  const [error, setError] = useState<DescribedError | null>(null);
  const [live, setLive] = useState<LiveState | null>(null);
  const [table, setTable] = useState(false);
  const [restart, setRestart] = useState(0);
  const running = overview.running;
  const last = useRef<StatsSample | undefined>(undefined);

  useEffect(() => {
    if (connId === null || !running) return undefined;
    setError(null);
    let stopped = false;
    const call = client.docker.containers.stats({ connId, id: container, streamId: crypto.randomUUID() }, liveTimeout(api.procedures.docker.containers.stats));
    const report = (next: LiveState | null) => {
      setLive(next);
      onLive(next);
    };
    report({ status: "live" });
    const decoder = new TextDecoder();
    void (async () => {
      try {
        for await (const chunk of call.chunks()) {
          // Hidden (TSK-107): the samples wait in the stream's credits; no chart state is set.
          await gate.idle();
          if (stopped) return;
          const samples = parseLines<StatsSample>(chunk, decoder);
          setPoints((list) => {
            const next = [...list];
            for (const s of samples) {
              next.push(withRates(last.current, s));
              last.current = s;
            }
            return next.slice(-STATS_WINDOW);
          });
        }
        const summary = await call.result;
        report({ status: "ended", reason: i18n.t(($) => $.logs.containerStopped, { ns: "docker" }), dropped: summary.dropped });
      } catch (e) {
        if (stopped) return;
        const d = note(e);
        if (d.code === "Cancelled") report({ status: "ended", reason: "stopped" });
        else {
          setError(d);
          report({ status: "ended", reason: d.title });
        }
      }
    })();
    return () => {
      stopped = true;
      call.cancel();
      onLive(null);
    };
  }, [client, connId, container, note, onLive, running, restart, gate]);

  useTabActions({ refresh: () => setRestart((n) => n + 1) });

  const now = points[points.length - 1];
  const data = useMemo(
    () =>
      points.map((p) => ({
        t: p.timeMs,
        cpu: p.cpuPercent ?? 0,
        mem: p.memoryUsed / 1024 ** 2,
        rx: p.rxRate,
        tx: p.txRate,
        read: p.readRate,
        write: p.writeRate,
      })),
    [points],
  );

  if (!running) {
    return (
      <EmptyPart icon={BoxMultiple} title={t(($) => $.stats.notRunning, { container, state: overview.state })} className="px-inset-lg" />
    );
  }
  const base = now ? cpuBase(overview, now) : null;
  const time = (v: unknown) => clockText(Number(v));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar aria-label={t(($) => $.stats.options)} className="pb-stack-sm">
        <span className="text-body-1 text-fg-muted">{t(($) => $.stats.intro)}</span>
        <span className="flex-1" />
        {live ? <LiveBadge live={live} unit={t(($) => $.stats.unit)} /> : null}
        <ToggleButton size="small" appearance="outline" pressed={table} onPressedChange={setTable} className={chipClass}>
          {t(($) => $.stats.table)}
        </ToggleButton>
      </PageBar>
      {error ? (
        <div className="px-inset-lg pb-stack-sm">
          <ErrorState error={error} onRetry={() => setRestart((n) => n + 1)} />
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 border-t border-border-subtle">
        {/* A container: the tiles and charts wrap by the room beside Processes, not by the window. */}
        <div className="@container flex min-h-0 min-w-0 flex-1 flex-col gap-stack-md overflow-auto px-inset-lg py-inset-md">
          {!now ? (
            <EmptyPart icon={BoxMultiple} title={t(($) => $.stats.waiting)} />
          ) : (
            <>
              <div role="group" aria-label={t(($) => $.stats.now)} className="grid grid-cols-2 gap-inline-lg @xl:grid-cols-3 @3xl:grid-cols-5">
                <Stat size="sm">
                  <StatLabel>{t(($) => $.column.cpu)}</StatLabel>
                  <StatValue>{now.cpuPercent === undefined ? "—" : `${fixed(now.cpuPercent, 1)} %`}</StatValue>
                  <StatDescription>
                    {base!.limit ? t(($) => $.stats.ofCpusLimit, { count: base!.cpus, n: base!.cpus }) : t(($) => $.stats.ofCpus, { count: base!.cpus, n: base!.cpus })}
                  </StatDescription>
                </Stat>
                <Stat size="sm">
                  <StatLabel>{t(($) => $.stats.memory)}</StatLabel>
                  <StatValue>{formatMiB(now.memoryUsed)}</StatValue>
                  <StatDescription>
                    {overview.memoryLimit
                      ? t(($) => $.stats.memoryOf, { limit: formatMiB(overview.memoryLimit), percent: Math.round((now.memoryUsed / overview.memoryLimit) * 100) })
                      : now.memoryLimit ? t(($) => $.stats.noLimitHost, { memory: formatMiB(now.memoryLimit) }) : t(($) => $.stats.noLimit)}
                  </StatDescription>
                </Stat>
                <Stat size="sm">
                  <StatLabel>{t(($) => $.stats.netIn)}</StatLabel>
                  <StatValue>{formatRate(now.rxRate)}</StatValue>
                  <StatDescription>{t(($) => $.stats.netOut, { rate: formatRate(now.txRate) })}</StatDescription>
                </Stat>
                <Stat size="sm">
                  <StatLabel>{t(($) => $.stats.blockIo)}</StatLabel>
                  <StatValue>{t(($) => $.stats.readTotal, { bytes: formatBytes(now.blockRead) })}</StatValue>
                  <StatDescription>{t(($) => $.stats.writtenTotal, { bytes: formatBytes(now.blockWrite) })}</StatDescription>
                </Stat>
                <Stat size="sm">
                  <StatLabel>{t(($) => $.column.pids)}</StatLabel>
                  <StatValue>{now.pids}</StatValue>
                  <StatDescription>{now.pidsLimit ? t(($) => $.stats.limit, { n: now.pidsLimit }) : t(($) => $.stats.limitNone)}</StatDescription>
                </Stat>
              </div>
              {table ? (
                <Table aria-label={t(($) => $.stats.samples)} size="small" className={cn("min-h-0", gutterTable)} {...columnWidths("docker.stats")}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t(($) => $.column.time)}</TableHead>
                      <TableHead align="end">{t(($) => $.column.cpu)}</TableHead>
                      <TableHead align="end">{t(($) => $.column.memory)}</TableHead>
                      <TableHead align="end">{t(($) => $.column.received)}</TableHead>
                      <TableHead align="end">{t(($) => $.column.sent)}</TableHead>
                      <TableHead align="end">{t(($) => $.column.read)}</TableHead>
                      <TableHead align="end">{t(($) => $.column.written)}</TableHead>
                      <TableHead align="end">{t(($) => $.column.pids)}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {[...points]
                      .slice(-TABLE_ROWS)
                      .reverse()
                      .map((p) => (
                        <TableRow key={p.timeMs}>
                          <TableCell className="font-mono text-code">{clockText(p.timeMs)}</TableCell>
                          <TableCell align="end" className="tabular-nums">
                            {p.cpuPercent === undefined ? "—" : `${fixed(p.cpuPercent, 1)} %`}
                          </TableCell>
                          <TableCell align="end" className="tabular-nums">
                            {formatMiB(p.memoryUsed)}
                          </TableCell>
                          <TableCell align="end" className="tabular-nums">
                            {formatRate(p.rxRate)}
                          </TableCell>
                          <TableCell align="end" className="tabular-nums">
                            {formatRate(p.txRate)}
                          </TableCell>
                          <TableCell align="end" className="tabular-nums">
                            {formatRate(p.readRate)}
                          </TableCell>
                          <TableCell align="end" className="tabular-nums">
                            {formatRate(p.writeRate)}
                          </TableCell>
                          <TableCell align="end" className="tabular-nums">
                            {p.pids}
                          </TableCell>
                        </TableRow>
                      ))}
                  </TableBody>
                </Table>
              ) : (
                <div className="grid grid-cols-1 gap-stack-lg @2xl:grid-cols-2">
                  <section aria-label={t(($) => $.stats.cpuChart)} className="flex flex-col gap-stack-xs">
                    <h3 className="text-body-1-strong text-fg">
                      {t(($) => $.column.cpu)} <span className="text-caption-1 text-fg-muted">{t(($) => $.stats.cpuAxis)}</span>
                    </h3>
                    <Chart type="line" aria-label={t(($) => $.stats.cpuLast)} data={data} x="t" xFormat={time} series={[{ key: "cpu", label: t(($) => $.column.cpu), color: 1 }]} valueFormat={formatPercent} grid />
                  </section>
                  <section aria-label={t(($) => $.stats.memoryChart)} className="flex flex-col gap-stack-xs">
                    <h3 className="text-body-1-strong text-fg">
                      {t(($) => $.stats.memory)} <span className="text-caption-1 text-fg-muted">{overview.memoryLimit ? t(($) => $.stats.memoryAxisOf, { limit: formatMiB(overview.memoryLimit) }) : t(($) => $.stats.memoryAxis)}</span>
                    </h3>
                    <Chart type="area" aria-label={t(($) => $.stats.memoryLast)} data={data} x="t" xFormat={time} series={[{ key: "mem", label: t(($) => $.stats.memory), color: 1 }]} valueFormat={(v) => `${fixed(v, 1)} MiB`} grid />
                  </section>
                  <section aria-label={t(($) => $.stats.networkChart)} className="flex flex-col gap-stack-xs">
                    <h3 className="text-body-1-strong text-fg">
                      {t(($) => $.stats.network)} <span className="text-caption-1 text-fg-muted">{t(($) => $.stats.perSecond)}</span>
                    </h3>
                    <Chart
                      type="line"
                      aria-label={t(($) => $.stats.networkLast)}
                      data={data}
                      x="t"
                      xFormat={time}
                      series={[
                        { key: "rx", label: t(($) => $.column.received), color: 1 },
                        { key: "tx", label: t(($) => $.column.sent), color: 2 },
                      ]}
                      valueFormat={formatRate}
                      grid
                    />
                  </section>
                  <section aria-label={t(($) => $.stats.blockChart)} className="flex flex-col gap-stack-xs">
                    <h3 className="text-body-1-strong text-fg">
                      {t(($) => $.stats.blockIo)} <span className="text-caption-1 text-fg-muted">{t(($) => $.stats.perSecond)}</span>
                    </h3>
                    <Chart
                      type="line"
                      aria-label={t(($) => $.stats.blockLast)}
                      data={data}
                      x="t"
                      xFormat={time}
                      series={[
                        { key: "read", label: t(($) => $.column.read), color: 1 },
                        { key: "write", label: t(($) => $.column.written), color: 2 },
                      ]}
                      valueFormat={formatRate}
                      grid
                    />
                  </section>
                </div>
              )}
            </>
          )}
        </div>
        <ProcessesPanel client={client} connId={connId} note={note} container={container} active={active} tab={tab} navigate={navigate} />
      </div>
    </div>
  );
}
