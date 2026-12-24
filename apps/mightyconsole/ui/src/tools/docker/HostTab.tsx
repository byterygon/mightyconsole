// `docker.host { view }` (Mightyconsole spec §10.4 "Host", mockup docker-guidelines h-over, h-disk,
// h-events): the engine's `/info` and `/version` with the connection's facts. The title is the host's
// name; the subtitle says who is logged in where, on which socket. Under it, on every view, the
// warning of an unencrypted connection and four cards. Views: Overview (what the engine warns about
// and the facts), Disk usage per kind from `docker.host.df`, with what a prune could free, and Events,
// the host's `docker.events`, newest first, kept while the tab is open. Container events that change
// the counts read the facts again; the disk usage is read only when its view opens and on its
// Refresh, because Docker sizes every volume for it.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { InfoHint } from "@/components/ui/info-hint";
import { ReadingFrame } from "@/components/ui/reading-frame";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyButton, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { i18n } from "@/i18n/i18n";
import { DisconnectedState, LoadingRows } from "@/app/states";
import { keyTypeLabel } from "@/app/dialogs/HostKeyDialog";
import { linkTo, useTabView } from "@/app/tab-view";
import type { DiskUsage, DiskUsageKind, HostInfo } from "@/gen/api";
import { cn } from "@/lib/cn";
import { ArrowClockwise, History, Warning } from "@/lib/icons";
import { FirstUse, Section, SummaryCard } from "../nats/parts";
import type { TabPlace, TabProps } from "../types";
import { Facts } from "./detail";
import { type DockerEvent, changesRows, clockText, eventText, fixed, fmt, formatBytes } from "./format";
import { useDockerEvents } from "./live";
import { FullText, ReadError } from "./parts";
import { acceptanceOf } from "./profile";
import { FactColumns } from "./ResourcePage";
import { RELOAD_DEBOUNCE_MS, useRead } from "./resources";

/** The Host tab's views, the last word of its URL; Overview has none. */
export const HOST_VIEWS = ["overview", "disk-usage", "events"] as const;
type HostView = (typeof HOST_VIEWS)[number];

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

/** "7 running · 3 stopped" (paused only when there are some). */
export function containerStates(host: HostInfo): string {
  const parts: string[] = [i18n.t(($) => $.count.running, { ns: "docker", n: host.containersRunning })];
  if (host.containersPaused > 0) parts.push(i18n.t(($) => $.count.paused, { ns: "docker", n: host.containersPaused }));
  parts.push(i18n.t(($) => $.count.stopped, { ns: "docker", n: host.containersStopped }));
  return parts.join(" · ");
}

/**
 * The subtitle: `deploy@build-host.lan:22 · socket /var/run/docker.sock` over SSH,
 * `local socket /var/run/docker.sock`, `tcp://docker.prod:2376 · TLS` or `tcp://… · no TLS`.
 */
export function hostSubtitle(host: HostInfo): string {
  if (host.ssh) return i18n.t(($) => $.host.sshLine, { ns: "docker", target: host.ssh.target, socket: host.ssh.socketPath });
  if (host.transport === "socket") return i18n.t(($) => $.host.localLine, { ns: "docker", endpoint: host.endpoint });
  return host.tls ? i18n.t(($) => $.host.tlsLine, { ns: "docker", endpoint: host.endpoint }) : i18n.t(($) => $.host.plainLine, { ns: "docker", endpoint: host.endpoint });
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

/** The disk usage table: a row per kind with its items, size (a bar against the largest) and reclaimable. */
function DiskUsageTable({ usage }: { usage: DiskUsage }) {
  const largest = Math.max(1, ...DISK_KINDS.map((key) => usage[key].size));
  const { t } = useTranslation("docker");
  const labels = { images: t(($) => $.host.images), containers: t(($) => $.host.containers), volumes: t(($) => $.host.volumes), buildCache: t(($) => $.host.buildCache) };
  return (
    <Table aria-label={t(($) => $.host.disk)} className={cn("max-w-reading", gutterTable)}>
      <TableHeader>
        <TableRow>
          <TableHead>{t(($) => $.column.kind)}</TableHead>
          <TableHead>{t(($) => $.column.items)}</TableHead>
          <TableHead align="end">{t(($) => $.column.size)}</TableHead>
          <TableHead>
            <span className="sr-only">{t(($) => $.column.share)}</span>
          </TableHead>
          <TableHead align="end">
            <span className="inline-flex items-center gap-inline-xs">
              {t(($) => $.column.reclaimable)}
              <InfoHint label={t(($) => $.host.aboutReclaimable)}>{t(($) => $.host.reclaimableHint)}</InfoHint>
            </span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {DISK_KINDS.map((key) => {
          const kind = usage[key];
          return (
            <TableRow key={key}>
              <TableCell>{labels[key]}</TableCell>
              <TableCell className="whitespace-nowrap text-fg-muted tabular-nums">
                {fmt().count(kind.count)} · {key === "containers" ? t(($) => $.count.running, { n: kind.active }) : t(($) => $.host.inUse, { n: fmt().count(kind.active) })}
              </TableCell>
              <TableCell align="end" className="whitespace-nowrap tabular-nums">
                {formatBytes(kind.size)}
              </TableCell>
              <TableCell className="w-full">
                {/* It compares the kinds with each other: the size is in the cell before. */}
                <span aria-hidden="true" className="block h-track">
                  <span className="block h-full rounded-e-sm bg-chart-1" style={{ width: `${(kind.size / largest) * 100}%` }} />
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

/** What the engine warns about, and the facts. */
function HostOverview({ host }: { host: HostInfo }) {
  const { t } = useTranslation("docker");
  const { ssh } = host;
  const words = { system: t(($) => $.host.system), engine: t(($) => $.host.engine), connection: t(($) => $.host.connection) };
  return (
    <ReadingFrame className="@container gap-stack-lg">
      {host.warnings.length > 0 ? (
        <Alert intent="warning">
          <AlertTitle>{t(($) => $.host.warnings, { count: host.warnings.length })}</AlertTitle>
          <AlertDescription>
            <ul lang="en" className="wrap-anywhere">
              {host.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      <FactColumns className="gap-y-stack-lg">
        <Section title={words.system}>
          <Facts
            label={words.system}
            items={[
              { term: t(($) => $.host.os), value: host.operatingSystem },
              { term: t(($) => $.host.kernel), value: host.kernelVersion, mono: true },
              { term: t(($) => $.host.architecture), value: host.architecture },
              { term: t(($) => $.host.cgroups), value: [host.cgroupVersion ? `v${host.cgroupVersion}` : "", host.cgroupDriver].filter(Boolean).join(", ") },
              { term: t(($) => $.host.security), value: host.securityOptions.join(", ") },
            ]}
          />
        </Section>
        <Section title={words.engine}>
          <Facts
            label={words.engine}
            items={[
              { term: "Docker", value: [host.serverVersion, host.containerdVersion ? `containerd ${host.containerdVersion}` : ""].filter(Boolean).join(" · ") },
              { term: t(($) => $.host.api), value: host.serverApiVersion !== host.apiVersion ? t(($) => $.host.apiHost, { version: host.apiVersion, server: host.serverApiVersion }) : t(($) => $.host.apiNegotiated, { version: host.apiVersion }) },
              { term: t(($) => $.host.storageDriver), value: host.storageBackingFilesystem ? t(($) => $.host.storageOn, { driver: host.storageDriver, filesystem: host.storageBackingFilesystem }) : host.storageDriver },
              { term: t(($) => $.host.loggingDriver), value: host.loggingDriver },
              { term: t(($) => $.host.rootDir), value: host.dockerRootDir, mono: true, copy: t(($) => $.host.rootDir) },
              { term: t(($) => $.host.rootless), value: host.rootless ? t(($) => $.host.yes) : t(($) => $.host.no) },
            ]}
          />
        </Section>
        <Section title={words.connection}>
          <Facts
            label={words.connection}
            items={[
              ...(ssh
                ? [
                    { term: t(($) => $.host.signsIn), value: ssh.auth === "password" ? t(($) => $.host.password) : ssh.auth === "agent" ? t(($) => $.host.sshAgent) : t(($) => $.host.privateKey) },
                    {
                      term: t(($) => $.host.hostKey),
                      value: (
                        <>
                          <FullText text={`${keyTypeLabel(ssh.hostKey.algorithm)} · ${ssh.hostKey.fingerprintSha256}`} className="font-mono text-code" />
                          <CopyButton value={ssh.hostKey.fingerprintSha256} what={t(($) => $.host.fingerprint)} className="shrink-0" />
                        </>
                      ),
                    },
                  ]
                : []),
              { term: t(($) => $.host.ping), value: t(($) => $.host.pingMs, { ms: host.pingMs }) },
            ]}
          />
        </Section>
      </FactColumns>
    </ReadingFrame>
  );
}

/** Another connection in the same tab starts afresh: its warning and its facts are its own. */
export function HostTab(props: TabProps) {
  return <HostPage key={props.profile.id} {...props} />;
}

function HostPage({ tab, profile, connId, client, useTabActions, note, active, navigate, openTab, go: goProp }: TabProps) {
  const { t } = useTranslation("docker");
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const [view, setView] = useTabView({ tab, navigate }, HOST_VIEWS, "overview");
  const info = useRead({ connId, note, load: (id) => client.docker.host.info({ connId: id }) });
  const usage = useRead({ connId, note, load: (id) => client.docker.host.df({ connId: id }), when: view === "disk-usage" });
  const [events, setEvents] = useState<(DockerEvent & { n: number })[]>([]);
  const received = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = () => {
    info.reload();
    if (view === "disk-usage") usage.reload();
  };

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  useTabActions({ refresh });

  const live = useDockerEvents({
    client,
    connId,
    active,
    onEvent: (event) => {
      const n = ++received.current;
      setEvents((list) => [{ ...event, n }, ...list].slice(0, HOST_EVENTS_KEPT));
      if (!changesRows(event) && event.kind !== "image") return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(info.reload, RELOAD_DEBOUNCE_MS);
    },
  });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const host = info.data;
  const title = host?.name || profile.name;
  const list = (place: TabPlace, name: string) => ({ title: t(($) => $.host.open, { list: name }), run: (e: Parameters<typeof go>[1]) => go(place, e), place });
  const error = info.error ? <ReadError error={info.error} title={t(($) => $.host.unreadable)} host={profile.name} at={info.at} onRetry={info.reload} /> : null;
  return (
    <Page>
      <PageHeader
        title={<FullText text={title} />}
        adornment={
          host ? (
            <>
              <CopyButton value={host.name} what={t(($) => $.host.hostName)} />
              {info.error ? null : (
                <Badge appearance="tint" variant="success" className="shrink-0">
                  {t(($) => $.host.connected)}
                </Badge>
              )}
              {host.unencrypted ? (
                <Badge appearance="tint" variant="warning" className="shrink-0">
                  <Icon icon={Warning} /> {t(($) => $.tool.unencrypted)}
                </Badge>
              ) : null}
            </>
          ) : null
        }
        subtitle={host ? <FullText text={hostSubtitle(host)} /> : profile.name}
        actions={
          host ? (
            <Button appearance="subtle" onClick={refresh} loading={info.loading || (view === "disk-usage" && usage.loading && usage.data !== null)}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
            </Button>
          ) : null
        }
      >
        {host ? (
          <>
            {host.unencrypted ? <UnencryptedBanner endpoint={host.endpoint} acceptedAt={acceptanceOf(profile.fields)?.at ?? null} /> : null}
            <div className="@container max-w-reading">
              <div role="group" aria-label={t(($) => $.host.counts)} className="grid grid-cols-2 gap-inline-md @xl:grid-cols-4">
                <SummaryCard
                  label={t(($) => $.host.containers)}
                  value={fmt().count(host.containers)}
                  caption={containerStates(host)}
                  open={list({ kind: "docker.containers", params: {}, title: t(($) => $.nav.containersOn, { profile: profile.name }) }, t(($) => $.host.containers))}
                />
                <SummaryCard label={t(($) => $.host.images)} value={fmt().count(host.images)} open={list({ kind: "docker.images", params: {}, title: t(($) => $.nav.imagesOn, { profile: profile.name }) }, t(($) => $.host.images))} />
                <SummaryCard label={t(($) => $.host.cpus)} value={fmt().count(host.cpus)} />
                <SummaryCard label={t(($) => $.host.memory)} value={formatMemory(host.memoryBytes)} />
              </div>
            </div>
          </>
        ) : null}
      </PageHeader>
      {host === null ? (
        <PageRegion>{error ?? <LoadingRows label={t(($) => $.host.loading)} />}</PageRegion>
      ) : (
        <Tabs value={view} onValueChange={(v) => setView(v as HostView)} className="mt-stack-md flex min-h-0 flex-1 flex-col gap-0">
          <div className="relative">
            <TabsList aria-label={t(($) => $.host.views)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md [&_[data-slot=tabs-item]:first-child]:-ms-inline-md">
              <TabsTrigger value="overview">{t(($) => $.view.overview)}</TabsTrigger>
              <TabsTrigger value="disk-usage">{t(($) => $.host.disk)}</TabsTrigger>
              <TabsTrigger value="events">{t(($) => $.host.events)}</TabsTrigger>
            </TabsList>
            {view === "events" && live.live ? (
              <Badge appearance="tint" variant="success" className="absolute end-inset-lg top-1/2 -translate-y-1/2">
                {t(($) => $.host.live)}
              </Badge>
            ) : null}
          </div>
          {view === "disk-usage" && usage.error ? <ReadError error={usage.error} title={t(($) => $.host.diskUnreadable)} host={profile.name} at={usage.at} onRetry={usage.reload} /> : error}
          <TabsContent value="overview" className="min-h-0 flex-1 overflow-auto px-inset-lg py-inset-md">
            <HostOverview host={host} />
          </TabsContent>
          <TabsContent value="disk-usage" className="min-h-0 flex-1 overflow-auto">
            {usage.data ? (
              <DiskUsageTable usage={usage.data} />
            ) : usage.error ? null : (
              <div className="flex flex-col gap-stack-sm px-inset-lg py-stack-sm">
                <p className="text-body-1 text-fg-muted">{t(($) => $.host.diskLoading)}</p>
                <LoadingRows label={t(($) => $.host.diskLoading)} />
              </div>
            )}
          </TabsContent>
          <TabsContent value="events" className="flex min-h-0 flex-1 flex-col overflow-auto">
            {live.error ? <p className="px-inset-lg py-stack-sm text-body-1 text-fg-muted">{t(($) => $.host.retrying, { error: live.error })}</p> : null}
            {events.length === 0 ? (
              <FirstUse icon={History} title={t(($) => $.event.none)} />
            ) : (
              <ol aria-label={t(($) => $.host.events)}>
                {events.map((e) => {
                  const { action, detail } = eventText(e);
                  return (
                    <li key={e.n} className="flex min-h-control-sm items-center gap-inline-md border-b border-border-subtle px-inset-lg text-body-1">
                      <span className="shrink-0 font-mono text-code text-fg-muted">{clockText(e.timeMs)}</span> <FullText text={e.kind} className="w-[calc(var(--by-size-field)/2)] shrink-0 text-fg-muted" />{" "}
                      <FullText text={action} className="w-field shrink-0" />{" "}
                      <FullText text={detail} className="flex-1" />
                    </li>
                  );
                })}
              </ol>
            )}
          </TabsContent>
        </Tabs>
      )}
    </Page>
  );
}
