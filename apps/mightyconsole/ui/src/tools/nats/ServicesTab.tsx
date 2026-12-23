// `nats.services {}` (§6.3 "Services"): the services that answer the NATS service API within 2 s:
// `$SRV.INFO` (name, id, version, description, endpoints with their subjects and queue groups),
// `$SRV.PING` (latency) and `$SRV.STATS` (requests, errors, processing time and the last error per
// endpoint), asked together. The selected instance shows its endpoints with their counters.
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DescriptionList } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { CopyButton, Page, PageHeader, gutterTable } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import type * as api from "@/gen/api";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import { ArrowClockwise, PlugConnected } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { Fact, FirstUse } from "./parts";
import { fixed, fmt, formatCount } from "./format";
import { useTranslation } from "react-i18next";

/** How long the screen waits for answers (§6.3). */
export const DISCOVER_MS = 2000;

/** A handler time in nanoseconds: "850 µs", "12.4 ms", "1.2 s". */
export function formatNanos(ns: number): string {
  if (ns < 1000) return `${ns} ns`;
  const upTo = (n: number, digits: number) => fmt().number(n, { maximumFractionDigits: digits, useGrouping: false });
  if (ns < 1_000_000) return `${upTo(ns / 1000, ns < 10_000 ? 1 : 0)} µs`;
  if (ns < 1_000_000_000) return `${upTo(ns / 1_000_000, ns < 10_000_000 ? 2 : 1)} ms`;
  return `${upTo(ns / 1_000_000_000, 2)} s`;
}

const key = (s: { name: string; id: string }) => `${s.name}/${s.id}`;

interface Found {
  services: api.NatsServiceInfo[];
  stats: Map<string, api.NatsServiceStats>;
  pings: Map<string, api.NatsServicePing>;
  /** Why STATS or PING could not be asked, when INFO answered. */
  partial: string | null;
}

function EndpointsPane({ service, stats, ping }: { service: api.NatsServiceInfo; stats: api.NatsServiceStats | undefined; ping: api.NatsServicePing | undefined }) {
  const { t } = useTranslation("nats");
  const counters = new Map((stats?.endpoints ?? []).map((e) => [`${e.name}:${e.subject}`, e]));
  const metadata = Object.entries(service.metadata);
  return (
    <section aria-label={t(($) => $.services.instanceLabel, { name: service.name, id: service.id })} className="flex flex-col gap-stack-sm border-t border-border-subtle px-inset-lg py-inset-md">
      <div className="flex items-center gap-inline-sm">
        <h3 className="text-body-1-strong text-fg">
          {service.name} <span className="font-mono text-fg-muted">{service.id}</span>
        </h3>
        <CopyButton value={service.id} what={t(($) => $.copy.serviceId)} />
      </div>
      <DescriptionList aria-label={t(($) => $.services.instance)}>
        <Fact term={t(($) => $.field.version)}>{service.version}</Fact>
        {service.description ? <Fact term={t(($) => $.field.description)}>{service.description}</Fact> : null}
        <Fact term="PING">{ping ? t(($) => $.time.ms, { n: fixed(ping.rttMs, 1) }) : t(($) => $.services.noAnswer)}</Fact>
        {stats?.started ? <Fact term={t(($) => $.services.started)}>{new Date(stats.started).toLocaleString(fmt().locale)}</Fact> : null}
        {metadata.length > 0 ? <Fact term={t(($) => $.field.metadata)}>{metadata.map(([k, v]) => `${k}=${v}`).join(", ")}</Fact> : null}
      </DescriptionList>
      <Table aria-label={t(($) => $.term.endpointsTitle)} size="small" {...columnWidths("nats.endpoints")}>
        <TableHeader>
          <TableRow>
            <TableHead>{t(($) => $.term.endpointTitle)}</TableHead>
            <TableHead>{t(($) => $.term.subjectTitle)}</TableHead>
            <TableHead>{t(($) => $.term.queueGroup)}</TableHead>
            <TableHead align="end">{t(($) => $.services.requests)}</TableHead>
            <TableHead align="end">{t(($) => $.services.errors)}</TableHead>
            <TableHead align="end">{t(($) => $.services.average)}</TableHead>
            <TableHead align="end">{t(($) => $.services.totalTime)}</TableHead>
            <TableHead>{t(($) => $.services.lastError)}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {service.endpoints.map((e) => {
            const c = counters.get(`${e.name}:${e.subject}`);
            return (
              <TableRow key={`${e.name}:${e.subject}`}>
                <TableCell>{e.name}</TableCell>
                <TableCell className="font-mono">{e.subject}</TableCell>
                <TableCell className="font-mono text-fg-muted">{e.queueGroup ?? ""}</TableCell>
                <TableCell align="end" className="tabular-nums">
                  {c ? formatCount(c.requests) : ""}
                </TableCell>
                <TableCell align="end" className="tabular-nums">
                  {c ? (
                    c.errors > 0 ? (
                      <Badge appearance="tint" variant="danger">
                        {formatCount(c.errors)}
                      </Badge>
                    ) : (
                      "0"
                    )
                  ) : (
                    ""
                  )}
                </TableCell>
                <TableCell align="end" className="tabular-nums">
                  {c ? formatNanos(c.averageProcessingTimeNs) : ""}
                </TableCell>
                <TableCell align="end" className="tabular-nums">
                  {c ? formatNanos(c.processingTimeNs) : ""}
                </TableCell>
                <TableCell lang="en" className="max-w-panel-xs truncate text-danger-fg">{c?.lastError ?? ""}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {!stats ? <p className="text-caption-1 text-fg-muted">{t(($) => $.services.noStats)}</p> : null}
    </section>
  );
}

export function ServicesTab({ tab, navigate, profile, connId, client, active, useTabActions, note }: TabProps) {
  const { t } = useTranslation("nats");
  const [found, setFound] = useState<Found | null>(null);
  const sort = useTableSort<api.NatsServiceInfo>({ tab, navigate }, "services", {
    name: (s) => s.name,
    id: (s) => s.id,
    version: (s) => s.version,
    description: (s) => s.description,
    endpoints: (s) => s.endpoints.length,
    ping: (s) => found?.pings.get(key(s))?.rttMs,
  });
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const generation = useRef(0);
  // `quiet`: the auto refresh (no skeleton, the services stay on failure, which is thrown).
  const load = useCallback(async (quiet = false) => {
    if (connId === null) return;
    const mine = quiet ? generation.current : ++generation.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    const input = { connId, timeoutMs: DISCOVER_MS };
    const [info, stats, ping] = await Promise.allSettled([client.nats.services.discover(input), client.nats.services.stats(input), client.nats.services.ping(input)]);
    if (mine !== generation.current) return;
    if (!quiet) setLoading(false);
    if (info.status === "rejected") {
      if (quiet) throw info.reason;
      setError(note(info.reason));
      return;
    }
    const failed = [stats, ping].find((r) => r.status === "rejected");
    const next: Found = {
      services: info.value,
      stats: new Map(stats.status === "fulfilled" ? stats.value.map((s) => [key(s), s]) : []),
      pings: new Map(ping.status === "fulfilled" ? ping.value.map((p) => [key(p), p]) : []),
      partial: failed && failed.status === "rejected" ? note(failed.reason).title : null,
    };
    setFound(next);
    setSelected((s) => (s !== null && next.services.some((x) => key(x) === s) ? s : next.services[0] ? key(next.services[0]) : null));
  }, [client, connId, note]);
  useEffect(() => {
    void load();
  }, [load]);
  useTabActions({ refresh: () => void load() });
  const auto = useAutoRefresh({ kind: "nats.services", defaultMs: 0, active, enabled: connId !== null && !loading && found !== null, data: found, run: () => load(true), note });
  const current = useMemo(() => found?.services.find((s) => key(s) === selected) ?? null, [found, selected]);
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const count = found?.services.length ?? 0;
  const names = new Set(found?.services.map((s) => s.name) ?? []);
  return (
    <Page>
      <PageHeader
        title={t(($) => $.term.servicesTitle)}
        subtitle={[profile.name, found ? t(($) => $.services.answered, { services: t(($) => $.count.services, { count: names.size }), instances: t(($) => $.count.instances, { count }) }) : null].filter(Boolean).join(" · ")}
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="subtle" onClick={() => void load()} loading={loading}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
          </>
        }
      />
      {error ? (
        <div className="px-inset-lg py-inset-md">
          <ErrorState error={error} onRetry={() => void load()} />
        </div>
      ) : null}
      {found === null && loading ? <LoadingRows label={t(($) => $.services.asking)} /> : null}
      {found?.partial ? <p className="px-inset-lg py-inset-xs text-body-1 text-warning-fg">{t(($) => $.services.partial, { reason: found.partial })}</p> : null}
      {found !== null && count === 0 && !error ? (
        <FirstUse icon={PlugConnected} title={t(($) => $.services.none)}>
          <Button appearance="secondary" onClick={() => void load()}>
            {t(($) => $.services.askAgain)}
          </Button>
        </FirstUse>
      ) : null}
      {found !== null && count > 0 ? (
        <div className="mt-stack-md flex min-h-0 flex-1 flex-col overflow-auto">
          {/* The server reads at most 1,000 replies (`services.rs` MAX_REPLIES). */}
          {count >= 1000 && sort.active ? <p className="px-inset-lg py-inset-xs text-body-1 text-warning-fg">{t(($) => $.table.sortedLoadedOnly, { ns: "common" })}</p> : null}
          <Table aria-label={t(($) => $.term.servicesTitle)} size="small" className={gutterTable} {...columnWidths("nats.services")}>
            <TableHeader>
              <TableRow>
                <TableHead {...sort.head("name")}>{t(($) => $.term.serviceTitle)}</TableHead>
                <TableHead {...sort.head("id")}>ID</TableHead>
                <TableHead {...sort.head("version")}>{t(($) => $.field.version)}</TableHead>
                <TableHead {...sort.head("description")}>{t(($) => $.field.description)}</TableHead>
                <TableHead align="end" {...sort.head("endpoints")}>{t(($) => $.term.endpointsTitle)}</TableHead>
                <TableHead align="end" {...sort.head("ping")}>PING</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sort.rows(found.services).map((s) => {
                const ping = found.pings.get(key(s));
                return (
                  <TableRow key={key(s)} selected={key(s) === selected}>
                    <TableCell>
                      <button type="button" onClick={() => setSelected(key(s))} title={s.name} className={cn("max-w-full cursor-pointer truncate rounded-sm text-start text-fg-link hover:underline", focusRing)}>
                        {s.name}
                      </button>
                    </TableCell>
                    <TableCell className="font-mono text-fg-muted">{s.id}</TableCell>
                    <TableCell>{s.version}</TableCell>
                    <TableCell className="max-w-panel-sm truncate text-fg-muted">{s.description ?? ""}</TableCell>
                    <TableCell align="end" className="tabular-nums">
                      {s.endpoints.length}
                    </TableCell>
                    <TableCell align="end" className="tabular-nums">
                      {ping ? t(($) => $.time.ms, { n: fixed(ping.rttMs, 1) }) : t(($) => $.services.noAnswer)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {current ? <EndpointsPane service={current} stats={found.stats.get(key(current))} ping={found.pings.get(key(current))} /> : null}
        </div>
      ) : null}
    </Page>
  );
}
