// `docker.host {}` (Mightyconsole spec §10.4 "Host", TSK-81 mockup frame docker-host): the
// engine's `/info` and `/version` with the connection's SSH facts. The title is the host's name;
// the subtitle says who is logged in where, with which trusted key, on which socket, and the
// round trip; the facts row counts containers and images; two lists give the system and the
// engine. Batch 4 (DOC-21 Open question 45 q): disk usage per kind from `docker.host.df`, with what
// a prune could free (prune stays "Later"), and beside it the host's events from `docker.events`,
// newest first, kept while the tab is open. Container events that change the counts load the facts
// again; the disk usage only on Refresh, because Docker sizes every volume for it.
import { useCallback, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Code } from "@/components/ui/code";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CopyButton, Page, PageHeader, PageRegion } from "@/app/page";
import { i18n } from "@/i18n/i18n";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { keyTypeLabel } from "@/app/dialogs/HostKeyDialog";
import type { DiskUsage, DiskUsageKind, HostInfo } from "@/gen/api";
import { ArrowClockwise, Warning } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { type DockerEvent, changesRows, clockText, eventText, fixed, fmt, formatBytes } from "./format";
import { useDockerEvents } from "./live";
import { acceptanceOf } from "./profile";
import { RELOAD_DEBOUNCE_MS } from "./resources";

/** Events the page keeps, newest first. */
export const HOST_EVENTS_KEPT = 200;

/** The rows of the disk usage table, as `docker system df` orders them. */
export const DISK_KINDS = ["images", "containers", "volumes", "buildCache"] as const satisfies readonly (keyof DiskUsage)[];

/** `1.2 GB (38 %)`; a size of 0 has no share. */
export function reclaimableText(kind: DiskUsageKind): string {
  if (kind.size === 0) return formatBytes(kind.reclaimable);
  return `${formatBytes(kind.reclaimable)} (${Math.round((kind.reclaimable / kind.size) * 100)} %)`;
}

/** "31.3 GiB" (binary units, as `docker info` prints memory). */
export function formatMemory(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : fixed(value, 1)} ${units[unit]}`;
}

/** "11 · 7 running · 3 stopped" (paused only when there are some). */
export function containerCounts(host: HostInfo): string {
  const count = fmt().count;
  const parts = [count(host.containers), i18n.t(($) => $.count.running, { ns: "docker", n: count(host.containersRunning) })];
  if (host.containersPaused > 0) parts.push(i18n.t(($) => $.count.paused, { ns: "docker", n: count(host.containersPaused) }));
  parts.push(i18n.t(($) => $.count.stopped, { ns: "docker", n: count(host.containersStopped) }));
  return parts.join(" · ");
}

/**
 * The subtitle: `deploy@build-host.lan:22 · ED25519 key · socket /var/run/docker.sock · 3 ms` over SSH,
 * `local socket /var/run/docker.sock · ping 1 ms`, `tcp://docker.prod:2376 · TLS · ping 4 ms` or `tcp://… · no TLS`.
 */
export function hostSubtitle(host: HostInfo): string {
  const ssh = host.ssh;
  if (ssh) {
    const how = ssh.auth === "password" ? i18n.t(($) => $.host.password, { ns: "docker" }) : ssh.auth === "agent" ? i18n.t(($) => $.host.sshAgent, { ns: "docker" }) : i18n.t(($) => $.host.privateKey, { ns: "docker" });
    return i18n.t(($) => $.host.sshLine, { ns: "docker", target: ssh.target, how, keyType: keyTypeLabel(ssh.hostKey.algorithm), socket: ssh.socketPath, ms: host.pingMs });
  }
  if (host.transport === "socket") return i18n.t(($) => $.host.localLine, { ns: "docker", endpoint: host.endpoint, ms: host.pingMs });
  return host.tls ? i18n.t(($) => $.host.tlsLine, { ns: "docker", endpoint: host.endpoint, ms: host.pingMs }) : i18n.t(($) => $.host.plainLine, { ns: "docker", endpoint: host.endpoint, ms: host.pingMs });
}

/**
 * The banner of an unencrypted profile (DOC-23 (u), mockup frame routes-docker-host-plain): what it
 * means and how to remove it. It has no Dismiss: it stays while the profile is unencrypted.
 */
export function UnencryptedBanner({ endpoint, acceptedAt }: { endpoint: string; acceptedAt: string | null }) {
  const { t } = useTranslation("docker");
  return (
    <Alert intent="warning" data-testid="unencrypted-banner">
      <AlertTitle>{t(($) => $.host.plainTitle)}</AlertTitle>
      <AlertDescription>
        {acceptedAt ? t(($) => $.host.plainTextAccepted, { endpoint, date: acceptedAt.slice(0, 10) }) : t(($) => $.host.plainText, { endpoint })}
      </AlertDescription>
    </Alert>
  );
}

/** A fact of the header row, as the Workflow tab's. */
function HeaderFact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-stack-xs">
      <dt className="text-caption-1 text-fg-muted">{label}</dt>
      <dd className="m-0 text-body-1 text-fg">{children}</dd>
    </div>
  );
}

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <DescriptionListItem>
      <DescriptionListTerm>{term}</DescriptionListTerm>
      <DescriptionListDetails>{children}</DescriptionListDetails>
    </DescriptionListItem>
  );
}

/** The disk usage table: a row per kind with its items, size (a bar against the largest) and reclaimable. */
function DiskUsageTable({ usage }: { usage: DiskUsage }) {
  const largest = Math.max(1, ...DISK_KINDS.map((key) => usage[key].size));
  const { t } = useTranslation("docker");
  const labels = { images: t(($) => $.host.images), containers: t(($) => $.host.containers), volumes: t(($) => $.host.volumes), buildCache: t(($) => $.host.buildCache) };
  return (
    <Table aria-label={t(($) => $.host.disk)} size="small">
      <TableHeader>
        <TableRow>
          <TableHead>{t(($) => $.column.kind)}</TableHead>
          <TableHead>{t(($) => $.column.items)}</TableHead>
          <TableHead align="end">{t(($) => $.column.size)}</TableHead>
          <TableHead>
            <span className="sr-only">{t(($) => $.column.share)}</span>
          </TableHead>
          <TableHead align="end">{t(($) => $.column.reclaimable)}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {DISK_KINDS.map((key) => {
          const kind = usage[key];
          return (
            <TableRow key={key}>
              <TableCell>{labels[key]}</TableCell>
              <TableCell className="whitespace-nowrap text-fg-muted tabular-nums">
                {fmt().count(kind.count)} · {key === "containers" ? t(($) => $.count.running, { n: fmt().count(kind.active) }) : t(($) => $.host.inUse, { n: fmt().count(kind.active) })}
              </TableCell>
              <TableCell align="end" className="whitespace-nowrap tabular-nums">
                {formatBytes(kind.size)}
              </TableCell>
              <TableCell className="w-full">
                {/* Decorative: the size is in the cell before. */}
                <span aria-hidden="true" className="block h-track overflow-hidden rounded-full bg-inset">
                  <span className="block h-full rounded-full bg-accent-compound" style={{ width: `${(kind.size / largest) * 100}%` }} />
                </span>
              </TableCell>
              <TableCell align="end" className="whitespace-nowrap text-fg-muted tabular-nums">
                {reclaimableText(kind)}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

export function HostTab({ profile, connId, client, useTabActions, note, active }: TabProps) {
  const [host, setHost] = useState<HostInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [usage, setUsage] = useState<DiskUsage | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<DescribedError | null>(null);
  const [events, setEvents] = useState<DockerEvent[]>([]);
  const generation = useRef(0);
  const usageGeneration = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { t } = useTranslation("docker");

  const loadInfo = useCallback(async () => {
    if (connId === null) return;
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const info = await client.docker.host.info({ connId });
      if (mine === generation.current) setHost(info);
    } catch (e) {
      if (mine === generation.current) setError(note(e));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [client, connId, note]);

  const loadUsage = useCallback(async () => {
    if (connId === null) return;
    const mine = ++usageGeneration.current;
    setUsageLoading(true);
    setUsageError(null);
    try {
      const df = await client.docker.host.df({ connId });
      if (mine === usageGeneration.current) setUsage(df);
    } catch (e) {
      if (mine === usageGeneration.current) setUsageError(note(e));
    } finally {
      if (mine === usageGeneration.current) setUsageLoading(false);
    }
  }, [client, connId, note]);

  const load = useCallback(() => {
    void loadInfo();
    void loadUsage();
  }, [loadInfo, loadUsage]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  useTabActions({ refresh: load });

  const live = useDockerEvents({
    client,
    connId,
    active,
    onEvent: (event) => {
      setEvents((list) => [event, ...list].slice(0, HOST_EVENTS_KEPT));
      if (!changesRows(event)) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void loadInfo(), RELOAD_DEBOUNCE_MS);
    },
  });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const cgroups = host ? [host.cgroupVersion ? `v${host.cgroupVersion}` : "", host.cgroupDriver ?? ""].filter(Boolean).join(", ") : "";
  return (
    <Page>
      <PageHeader
        title={host?.name || profile.name}
        adornment={
          host ? (
            <>
              <CopyButton value={host.name} what={t(($) => $.host.hostName)} />
              <Badge appearance="tint" variant="success">
                {t(($) => $.host.connected)}
              </Badge>
              {host.unencrypted ? (
                <Badge appearance="tint" variant="warning">
                  <Icon icon={Warning} /> {t(($) => $.tool.unencrypted)}
                </Badge>
              ) : null}
            </>
          ) : null
        }
        subtitle={host ? hostSubtitle(host) : profile.name}
        actions={
          <Button appearance="subtle" onClick={load} loading={(loading && host !== null) || (usageLoading && usage !== null)}>
            <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
          </Button>
        }
      >
        {host ? (
          <dl aria-label={t(($) => $.host.counts)} className="m-0 flex flex-wrap gap-x-inline-xl gap-y-stack-sm">
            <HeaderFact label={t(($) => $.host.containers)}>{containerCounts(host)}</HeaderFact>
            <HeaderFact label={t(($) => $.host.images)}>{fmt().count(host.images)}</HeaderFact>
            <HeaderFact label={t(($) => $.host.cpus)}>{fmt().count(host.cpus)}</HeaderFact>
            <HeaderFact label={t(($) => $.host.memory)}>{formatMemory(host.memoryBytes)}</HeaderFact>
          </dl>
        ) : null}
      </PageHeader>
      <PageRegion className="flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
          {error ? <ErrorState error={error} onRetry={() => void loadInfo()} /> : null}
          {loading && host === null ? <LoadingRows label={t(($) => $.host.loading)} /> : null}
          {host ? (
            <div className="flex flex-col gap-stack-lg px-inset-lg py-inset-md">
              {host.unencrypted ? <UnencryptedBanner endpoint={host.endpoint} acceptedAt={acceptanceOf(profile.fields)?.at ?? null} /> : null}
              {host.warnings.length > 0 ? (
                <Alert intent="warning">
                  <AlertTitle>{t(($) => $.host.warnings, { count: host.warnings.length })}</AlertTitle>
                  <AlertDescription>
                    <ul className="list-disc ps-inset-md">
                      {host.warnings.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              ) : null}
              <div className="flex flex-wrap gap-x-inline-xl gap-y-stack-lg">
                <DescriptionList aria-label={t(($) => $.host.system)} className="min-w-panel-sm flex-1">
                  <Fact term={t(($) => $.host.name)}>{host.name}</Fact>
                  <Fact term={t(($) => $.host.os)}>{host.operatingSystem}</Fact>
                  <Fact term={t(($) => $.host.kernel)}>
                    <Code>{host.kernelVersion}</Code>
                  </Fact>
                  <Fact term={t(($) => $.host.architecture)}>{host.architecture}</Fact>
                  {cgroups ? <Fact term={t(($) => $.host.cgroups)}>{cgroups}</Fact> : null}
                  {host.securityOptions.length > 0 ? <Fact term={t(($) => $.host.security)}>{host.securityOptions.join(", ")}</Fact> : null}
                </DescriptionList>
                <DescriptionList aria-label={t(($) => $.host.engine)} className="min-w-panel-sm flex-1">
                  <Fact term={"Docker"}>{[host.serverVersion, host.containerdVersion ? `containerd ${host.containerdVersion}` : ""].filter(Boolean).join(" · ")}</Fact>
                  <Fact term={t(($) => $.host.api)}>
                    {host.serverApiVersion !== host.apiVersion ? t(($) => $.host.apiHost, { version: host.apiVersion, server: host.serverApiVersion }) : t(($) => $.host.apiNegotiated, { version: host.apiVersion })}
                  </Fact>
                  <Fact term={t(($) => $.host.storageDriver)}>{host.storageBackingFilesystem ? t(($) => $.host.storageOn, { driver: host.storageDriver, filesystem: host.storageBackingFilesystem }) : host.storageDriver}</Fact>
                  <Fact term={t(($) => $.host.loggingDriver)}>{host.loggingDriver}</Fact>
                  <Fact term={t(($) => $.host.rootDir)}>
                    <Code>{host.dockerRootDir}</Code>
                  </Fact>
                  <Fact term={t(($) => $.host.rootless)}>{host.rootless ? t(($) => $.host.yes) : t(($) => $.host.no)}</Fact>
                </DescriptionList>
              </div>
              {host.ssh ? (
                <DescriptionList aria-label={t(($) => $.host.connection)}>
                  <Fact term={t(($) => $.host.hostKey)}>
                    <span className="flex min-w-0 items-center gap-inline-xs">
                      <Code className="break-all">
                        {keyTypeLabel(host.ssh.hostKey.algorithm)} · {host.ssh.hostKey.fingerprintSha256}
                      </Code>
                      <CopyButton value={host.ssh.hostKey.fingerprintSha256} what={t(($) => $.host.fingerprint)} />
                    </span>
                  </Fact>
                </DescriptionList>
              ) : null}
            </div>
          ) : null}
          <section aria-label={t(($) => $.host.disk)} className="flex max-w-panel-xl flex-col gap-stack-sm px-inset-lg pb-inset-lg">
            <h3 className="text-body-1-strong text-fg">
              {t(($) => $.host.disk)} <span className="text-caption-1 text-fg-muted">{t(($) => $.host.diskNote)}</span>
            </h3>
            {usageError ? <ErrorState error={usageError} onRetry={() => void loadUsage()} /> : null}
            {usageLoading && usage === null ? <LoadingRows label={t(($) => $.host.diskLoading)} /> : null}
            {usage ? <DiskUsageTable usage={usage} /> : null}
          </section>
        </div>
        <aside aria-label={t(($) => $.host.events)} className="flex w-panel-sm max-w-1/2 min-w-0 shrink-0 flex-col gap-stack-sm overflow-auto border-s border-border-subtle py-inset-md">
          <div className="flex flex-col gap-stack-xs px-inset-md">
            <h3 className="flex items-center gap-inline-sm text-body-1-strong text-fg">
              {t(($) => $.host.events)}
              {live.live ? (
                <Badge appearance="tint" variant="success">
                  {t(($) => $.host.live)}
                </Badge>
              ) : null}
            </h3>
            <p className="text-caption-1 text-fg-muted">
              <Trans t={t} i18nKey={($) => $.host.eventsFrom} components={{ code: <span className="font-mono" /> }} />
              {live.error ? ` · ${t(($) => $.host.retrying, { error: live.error })}` : ""}
            </p>
          </div>
          {events.length === 0 ? (
            <p className="px-inset-md text-body-1 text-fg-muted">{t(($) => $.host.noneYet)}</p>
          ) : (
            <ol aria-label={t(($) => $.host.events)} className="flex flex-col">
              {events.map((e, i) => {
                const { action, detail } = eventText(e);
                return (
                  <li key={`${e.timeMs}-${e.kind}-${e.action}-${e.id}-${i}`} className="flex items-baseline gap-inline-md border-b border-border-subtle px-inset-md py-stack-xs text-body-1">
                    <span className="shrink-0 font-mono text-code text-fg-muted">{clockText(e.timeMs)}</span>
                    <span className="flex min-w-0 flex-col">
                      <span>
                        {e.kind} <span className="text-body-1-strong">{action}</span>
                      </span>
                      <span className="truncate text-fg-muted" title={detail}>
                        {detail}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </aside>
      </PageRegion>
    </Page>
  );
}
