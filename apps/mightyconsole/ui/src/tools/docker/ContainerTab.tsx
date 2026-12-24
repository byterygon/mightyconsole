// `docker.container { id, view }` (Mightyconsole spec §10.4, TSK-81 mockup frames docker-overview,
// docker-logs): one container. The header names it with its state and health, how long it has run, the
// host, the short id, the project and service, and the image; Start or Stop, Restart, and
// Remove behind More. Views: Overview (facts, command, networks, ports, mounts, the environment
// with values hidden until shown in the browser, labels folded; beside it the health check's last
// results and the container's recent events), Logs (LogsPanel), Stats (StatsPanel), Terminal
// (TerminalPanel, an exec), Files (FilesPanel, read only, batch 4c) and Inspect (the JsonViewer of
// `docker inspect`). The header follows the container's events, so a restart or a health change
// shows without a refresh; removed, here or elsewhere, the tab says so with the way back.
import { useContext, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { ReadingFrame } from "@/components/ui/reading-frame";
import { JsonView } from "@/app/json-view";
import { i18n } from "@/i18n/i18n";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyButton, LinkButton, NoticeContext, Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, EmptyPart, LoadingRows } from "@/app/states";
import type { ContainerOverview } from "@/gen/api";
import { ArrowClockwise, CheckmarkCircle, Delete, ErrorCircle, History, List, MoreHorizontal, Play, Stop } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { LinkEvent, TabPlace, TabProps } from "../types";
import { StateBadge } from "./ContainersTab";
import { type ContainerVerb, type DockerEvent, changesRows, clockText, commandLine, fmt, healthLabel, imageLabel, shortId, spanWords, verbDone } from "./format";
import { useDockerEvents } from "./live";
import { FilesPanel } from "./FilesPanel";
import { LogsPanel } from "./LogsPanel";
import { StatsPanel } from "./StatsPanel";
import { TerminalPanel } from "./TerminalPanel";
import { deniedItem, useGateFor } from "@/app/access-ui";
import { linkTo, useTabView } from "@/app/tab-view";
import { Gone, Section, isMissing, useReloadWhenShown } from "../nats/parts";
import { Facts, HiddenValues, Labels } from "./detail";
import { FailureAlert, FullText, ReadError, When, useDockerAction } from "./parts";
import { imagePlace, networkPlace, volumePlace } from "./places";
import { FactColumns } from "./ResourcePage";
import { RELOAD_DEBOUNCE_MS, useRead } from "./resources";

/** The container's views, the last word of its URL (DOC-21 §3.7). */
export const CONTAINER_VIEWS = ["overview", "logs", "stats", "terminal", "files", "inspect"] as const;
export type ContainerView = (typeof CONTAINER_VIEWS)[number];

/** Events kept for the Overview's "Recent events". */
const RECENT_EVENTS = 8;

/** `up 3 hours`, `exited (3) 2 minutes ago` for the subtitle. */
export function runningFor(o: ContainerOverview, now = Date.now()): string {
  if (o.running && o.startedAt) return i18n.t(($) => $.container.up, { ns: "docker", span: spanWords(now - Date.parse(o.startedAt)) });
  if (o.finishedAt) return i18n.t(($) => $.container.exitedAgo, { ns: "docker", code: o.exitCode ?? "?", span: spanWords(now - Date.parse(o.finishedAt)) });
  return o.state;
}

/** `2 CPUs · 1 GiB`, or `none`. */
export function limitsText(o: ContainerOverview): string {
  const parts: string[] = [];
  if (o.cpus !== undefined) parts.push(i18n.t(($) => $.cpus.n, { ns: "docker", count: o.cpus, n: fmt().number(o.cpus, { maximumFractionDigits: 2, useGrouping: false }) }));
  if (o.memoryLimit !== undefined) {
    const gib = o.memoryLimit / 1024 ** 3;
    parts.push(gib >= 1 ? `${fmt().number(gib, { maximumFractionDigits: 1, useGrouping: false })} GiB` : `${Math.round(o.memoryLimit / 1024 ** 2)} MiB`);
  }
  return parts.length > 0 ? parts.join(" · ") : i18n.t(($) => $.container.none, { ns: "docker" });
}

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-stack-xs">
      <dt className="text-caption-1 text-fg-muted">{term}</dt>
      <dd className="m-0 text-body-1 text-fg">{children}</dd>
    </div>
  );
}

const mono = "font-mono text-code";

/** Another container in the same tab starts afresh: no state, failure or answer of the last one stays. */
export function ContainerTab(props: TabProps) {
  return <ContainerPage key={String(props.tab.params["id"])} {...props} />;
}

function ContainerPage({ tab, profile, connId, client, note, onLive, useTabActions, navigate, openTab, go: goProp, active }: TabProps) {
  const { t } = useTranslation("docker");
  const removeGate = useGateFor("docker.containers.remove", t(($) => $.refusal.removeContainer), profile);
  const notify = useContext(NoticeContext);
  const id = typeof tab.params["id"] === "string" ? tab.params["id"] : "";
  const [view, setView] = useTabView({ tab, navigate }, CONTAINER_VIEWS, "overview");
  const read = useRead({ connId: id === "" ? null : connId, note, load: (conn) => client.docker.containers.inspect({ connId: conn, id }) });
  // The header's Start, Stop and Restart, and the Remove dialog's: a failure stays where it happened.
  const direct = useDockerAction(note);
  const confirmed = useDockerAction(note);
  const busy = direct.busy ?? confirmed.busy;
  const cancel = useRef<HTMLButtonElement>(null);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  // When it was last known to be gone: what was read before that is not shown again.
  const [goneAt, setGoneAt] = useState(0);
  const missing = isMissing(read.error, "container");
  const data = !missing && read.at !== null && read.at > goneAt ? read.data : null;
  const gone = missing || (read.at !== null && data === null && read.error === null);
  /** The ID of the container Remove… asks about: another one made under the same name closes the dialog. */
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeVolumes, setRemoveVolumes] = useState(true);
  const [force, setForce] = useState(false);
  const [recent, setRecent] = useState<DockerEvent[]>([]);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    // Not the time now: a read that finds it again may have begun already.
    if (missing) setGoneAt(read.at ?? 0);
  }, [missing, read.at]);
  useEffect(() => {
    if (!gone) return;
    setRemoving(null);
    setRecent([]);
  }, [gone]);
  useReloadWhenShown(gone, active, async () => read.reload());
  useEffect(() => () => void (reloadTimer.current && clearTimeout(reloadTimer.current)), []);
  useTabActions(!gone && (view === "logs" || view === "stats" || view === "files") ? {} : { refresh: read.reload });
  // The tag the container was made from, once Docker says it is still on the image the container runs.
  const [ran, setRan] = useState<{ imageId: string; tag: string } | null>(null);
  useEffect(() => {
    if (connId === null || !data) return undefined;
    const { image, imageId } = data.overview;
    let stale = false;
    const found = (tag: string | undefined) => !stale && setRan(tag === undefined ? null : { imageId, tag });
    client.docker.images.inspect({ connId, id: image }).then(
      ({ inspect }) => {
        const name = imageLabel(image);
        found(inspect["Id"] === imageId ? ((inspect["RepoTags"] ?? []) as string[]).find((tag) => tag === name || tag === `${name}:latest`) : undefined);
      },
      () => found(undefined),
    );
    return () => {
      stale = true;
    };
  }, [client, connId, data]);
  // The terminal stays mounted once shown: its exec lives while the tab does.
  const [terminalSeen, setTerminalSeen] = useState(view === "terminal");
  useEffect(() => {
    if (view === "terminal") setTerminalSeen(true);
  }, [view]);

  useDockerEvents({
    client,
    connId,
    container: id,
    active,
    types: ["container"],
    onEvent: (event) => {
      setRecent((r) => [event, ...r].slice(0, RECENT_EVENTS));
      if (!changesRows(event)) return;
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(read.reload, RELOAD_DEBOUNCE_MS);
    },
  });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const o = data?.overview;
  const image = imagePlace(o && ran?.imageId === o.imageId ? ran.tag : (o?.imageId ?? ""));

  const act = async (verb: ContainerVerb) => {
    if (!o) return;
    direct.clear();
    const out = await (verb === "remove" ? confirmed : direct).run(verb, [o], () => (verb === "remove" ? client.docker.containers.remove({ connId, ids: [o.id], force, volumes: removeVolumes }) : client.docker.containers[verb]({ connId, ids: [o.id], timeoutSec: null })));
    if (out && out.failed.length === 0) {
      notify({ title: verbDone(verb, o.name), type: "success" });
      if (verb === "remove") return setGoneAt(Date.now());
    }
    read.reload();
  };

  const error = read.error ? <ReadError error={read.error} title={t(($) => $.container.unreadable, { name: id })} host={profile.name} at={data ? read.at : null} onRetry={read.reload} /> : null;
  const stoppable = o !== undefined && (o.running || o.restarting || o.paused);
  const health = o?.health?.status;
  return (
    <Page>
      <PageHeader
        title={<FullText text={o?.name ?? id} />}
        adornment={
          o ? (
            <>
              <CopyButton value={o.id} what={t(($) => $.container.id)} />
              <StateBadge row={{ state: o.state, exitCode: o.exitCode, health }} className="shrink-0" />
              {health && health !== "none" ? (
                <Badge appearance="tint" size="sm" variant={health === "healthy" ? "success" : health === "unhealthy" ? "danger" : "warning"} className="shrink-0">
                  {healthLabel(health)}
                </Badge>
              ) : null}
            </>
          ) : null
        }
        subtitle={
          o ? (
            <FullText text={[runningFor(o), profile.name, shortId(o.id), o.project, o.service, o.image].filter(Boolean).join(" · ")} link {...(imageLabel(o.image) === o.image ? {} : { more: "focus" })}>
              {runningFor(o)} · {profile.name} · <span className={mono}>{shortId(o.id)}</span>
              {o.project ? (
                <>
                  {" · "}
                  <Trans
                    t={t}
                    i18nKey={o.service ? ($) => $.container.projectService : ($) => $.container.project}
                    values={{ project: o.project, service: o.service }}
                    components={{ b: <span className="text-body-1-strong text-fg" /> }}
                  />
                </>
              ) : null}
              {" · "}
              <LinkButton className={cn(mono, "inline")} place={image} onOpen={(e) => go(image, e)}>
                {imageLabel(o.image)}
              </LinkButton>
            </FullText>
          ) : (
            profile.name
          )
        }
        actions={
          o ? (
            <>
              {stoppable ? (
                <Button appearance="secondary" loading={busy === "stop"} disabled={busy !== null} onClick={() => void act("stop")}>
                  <Icon icon={Stop} /> {t(($) => $.action.stop, { ns: "common" })}
                </Button>
              ) : (
                <Button appearance="secondary" loading={busy === "start"} disabled={busy !== null} onClick={() => void act("start")}>
                  <Icon icon={Play} /> {t(($) => $.action.start, { ns: "common" })}
                </Button>
              )}
              <Button appearance="secondary" loading={busy === "restart"} disabled={busy !== null} onClick={() => void act("restart")}>
                <Icon icon={ArrowClockwise} /> {t(($) => $.action.restart, { ns: "common" })}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.action.more)} />}>
                  <Icon icon={MoreHorizontal} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={read.reload}>
                    <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    danger
                    {...deniedItem(removeGate)}
                    onClick={() => {
                      setForce(false);
                      setRemoveVolumes(true);
                      confirmed.clear();
                      setRemoving(o.id);
                    }}
                  >
                    <Icon icon={Delete} /> {t(($) => $.action.remove)}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          ) : null
        }
      />
      {direct.failure && !gone ? (
        <div className="px-inset-lg pt-stack-md">
          <FailureAlert failure={direct.failure} onClose={direct.clear} />
        </div>
      ) : null}
      {gone ? (
        <Gone name={id} back={t(($) => $.container.back)} onBack={(e) => go({ kind: "docker.containers", params: {}, title: t(($) => $.nav.containersOn, { profile: profile.name }) }, e)} />
      ) : data === null ? (
        <PageRegion>{error ?? <LoadingRows label={t(($) => $.container.loading)} />}</PageRegion>
      ) : null}
      {data && o ? (
        <Tabs value={view} onValueChange={(v) => setView(v as ContainerView)} className="mt-stack-md flex min-h-0 flex-1 flex-col gap-0">
          <TabsList aria-label={t(($) => $.container.views)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md [&_[data-slot=tabs-item]:first-child]:-ms-inline-md">
            <TabsTrigger value="overview">{t(($) => $.view.overview)}</TabsTrigger>
            <TabsTrigger value="logs">{t(($) => $.view.logs)}</TabsTrigger>
            <TabsTrigger value="stats">{t(($) => $.view.stats)}</TabsTrigger>
            <TabsTrigger value="terminal">{t(($) => $.view.terminal)}</TabsTrigger>
            <TabsTrigger value="files">{t(($) => $.view.files)}</TabsTrigger>
            <TabsTrigger value="inspect">{t(($) => $.view.inspect)}</TabsTrigger>
          </TabsList>
          {error}
          <TabsContent value="overview" className="flex min-h-0 flex-1 flex-col">
            <Overview o={o} networkIds={networkIds(data.inspect)} connId={connId} recent={recent} go={go} />
          </TabsContent>
          <TabsContent value="logs" className="flex min-h-0 flex-1 flex-col">
            {view === "logs" ? <LogsPanel active={active} client={client} connId={connId} note={note} onLive={onLive} useTabActions={useTabActions} container={o.name || o.id} running={o.running || o.restarting} /> : null}
          </TabsContent>
          <TabsContent value="stats" className="flex min-h-0 flex-1 flex-col">
            {view === "stats" ? <StatsPanel tab={tab} navigate={navigate} active={active} client={client} connId={connId} note={note} onLive={onLive} useTabActions={useTabActions} container={o.name || o.id} overview={o} /> : null}
          </TabsContent>
          {/* Kept mounted once opened, so switching views does not end the exec. */}
          <TabsContent value="terminal" keepMounted={terminalSeen} className="flex min-h-0 flex-1 flex-col">
            {terminalSeen ? <TerminalPanel active={active && view === "terminal"} client={client} connId={connId} note={note} container={o.name || o.id} running={o.running} defaultUser={o.user} defaultWorkdir={o.workingDir} /> : null}
          </TabsContent>
          <TabsContent value="files" className="flex min-h-0 flex-1 flex-col">
            {view === "files" ? <FilesPanel tab={tab} navigate={navigate} client={client} connId={connId} note={note} useTabActions={useTabActions} container={o.name || o.id} /> : null}
          </TabsContent>
          <TabsContent value="inspect" className="flex min-h-0 flex-1 flex-col border-t border-border-subtle">
            <div className="flex items-center gap-inline-sm px-inset-lg py-stack-sm text-body-1 text-fg-muted">
              <span className="flex-1">
                <Trans t={t} i18nKey={($) => $.container.envIncluded} values={{ name: o.name }} components={{ code: <span className={mono} /> }} />
              </span>
            </div>
            <JsonView modeKey="docker.container.inspect" value={data.inspect} aria-label={`docker inspect ${o.name}`} defaultExpandDepth={1} className="min-h-0 flex-1" />
          </TabsContent>
        </Tabs>
      ) : null}
      <AlertDialog
        open={removing !== null && removing === o?.id}
        onOpenChange={(open) => {
          if (open || busy !== null) return;
          confirmed.clear();
          setRemoving(null);
        }}
      >
        <AlertDialogContent initialFocus={cancel}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.containers.removeTitle, { what: o?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>
              <Trans t={t} i18nKey={($) => $.container.removeText} values={{ name: o?.name ?? "", host: profile.name }} components={{ code: <span className={mono} /> }} />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogBody className="flex flex-col gap-stack-sm">
            <label className="flex items-center gap-inline-sm text-body-1 text-fg">
              <Checkbox checked={removeVolumes} onCheckedChange={(c) => setRemoveVolumes(c === true)} /> {t(($) => $.container.removeVolumes)}
            </label>
            <label className={cn("flex items-center gap-inline-sm text-body-1", stoppable ? "text-fg" : "text-fg-disabled")}>
              <Checkbox checked={force} disabled={!stoppable} onCheckedChange={(c) => setForce(c === true)} /> {t(($) => $.container.force)}
              <span className="text-fg-muted">· {stoppable ? t(($) => $.container.isRunning) : t(($) => $.container.isNotRunning)}</span>
            </label>
            {stoppable && !force ? <p className="text-caption-1 text-fg-muted">{t(($) => $.containers.needsForce)}</p> : null}
          </AlertDialogBody>
          <FailureAlert failure={confirmed.failure} onClose={confirmed.clear} />
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancel} disabled={busy !== null}>{t(($) => $.action.cancel, { ns: "common" })}</AlertDialogCancel>
            <AlertDialogAction appearance="danger" loading={busy === "remove"} disabled={stoppable && !force} onClick={() => void act("remove")}>
              {t(($) => $.container.removeButton)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}

/** The ID of each network the container is on, by name. */
function networkIds(inspect: Record<string, unknown>): Record<string, string | undefined> {
  const { Networks } = (inspect["NetworkSettings"] ?? {}) as { Networks?: Record<string, { NetworkID?: string }> | null };
  return Object.fromEntries(Object.entries(Networks ?? {}).map(([name, n]) => [name, n.NetworkID]));
}

/** What stands on one line of a fact: each text is cut on its own. */
const line = "flex w-full min-w-0 items-center gap-inline-xs";

function Overview({ o, networkIds, connId, recent, go }: { o: ContainerOverview; networkIds: Record<string, string | undefined>; connId: string; recent: readonly DockerEvent[]; go(place: TabPlace, event?: LinkEvent): void }) {
  const health = o.health;
  const { t } = useTranslation("docker");
  const none = t(($) => $.container.none);
  const link = (name: string, place: TabPlace) => (
    <FullText text={name} link className="font-mono text-code">
      <LinkButton className={mono} place={place} onOpen={(e) => go(place, e)}>
        {name}
      </LinkButton>
    </FullText>
  );
  const lines = (rows: React.ReactNode[]) => (rows.length === 0 ? none : <div className="flex w-full min-w-0 flex-col">{rows}</div>);
  return (
    <div className="flex min-h-0 flex-1">
      <div className="@container min-w-0 flex-1 overflow-auto px-inset-lg py-inset-md">
        <ReadingFrame className="gap-stack-lg">
          <dl aria-label={t(($) => $.overview.facts)} className="m-0 flex flex-wrap gap-x-inline-xl gap-y-stack-sm">
            <Fact term={t(($) => $.overview.created)}>
              <When ms={Date.parse(o.created)} />
            </Fact>
            <Fact term={t(($) => $.overview.started)}>
              {o.startedAt ? <When ms={Date.parse(o.startedAt)} /> : t(($) => $.overview.never)} · {t(($) => $.overview.restarts, { count: o.restartCount })}
            </Fact>
            <Fact term={t(($) => $.overview.restartPolicy)}>{o.restartPolicy}</Fact>
            <Fact term={t(($) => $.overview.limits)}>{limitsText(o)}</Fact>
            <Fact term={t(($) => $.overview.user)}>{o.user ? <span className={mono}>{o.user}</span> : t(($) => $.overview.imageDefault)}</Fact>
          </dl>
          {o.error || o.oomKilled ? (
            <p className="text-body-1 text-danger-fg wrap-anywhere">
              {o.oomKilled ? `${t(($) => $.overview.oom)} ` : ""}
              {o.error ? <span lang="en">{o.error}</span> : null}
            </p>
          ) : null}
          <FactColumns className="@3xl:grid-cols-1 @5xl:grid-cols-2">
            <Facts
              label={t(($) => $.overview.process)}
              items={[
                { term: t(($) => $.overview.command), ...(o.command.length > 0 ? { value: commandLine(o.command), mono: true } : { value: t(($) => $.overview.imageDefault) }) },
                { term: t(($) => $.overview.entrypoint), ...(o.entrypoint.length > 0 ? { value: commandLine(o.entrypoint), mono: true } : { value: none }) },
                { term: t(($) => $.overview.workingDir), value: o.workingDir || "/", mono: true },
                { term: t(($) => $.overview.tty), value: o.tty ? t(($) => $.overview.yes) : t(($) => $.overview.no) },
              ]}
            />
            <Facts
              label={t(($) => $.overview.connections)}
              items={[
                {
                  term: t(($) => $.overview.networks),
                  value: lines(
                    o.networks.map((n) => (
                      <span key={n.name} className={line}>
                        {link(n.name, networkPlace({ name: n.name, id: networkIds[n.name] }))}
                        {n.ipAddress ? (
                          <>
                            <span className="shrink-0 text-fg-muted">· {n.ipAddress}</span>
                            <CopyButton value={n.ipAddress} what={t(($) => $.overview.ipAddress)} className="shrink-0" />
                          </>
                        ) : null}
                      </span>
                    )),
                  ),
                },
                {
                  term: t(($) => $.overview.ports),
                  value: lines(o.ports.map((p) => <FullText key={p.port} className={mono} text={p.published.length > 0 ? `${p.published.join(", ")} → ${p.port}` : t(($) => $.overview.notPublished, { port: p.port })} />)),
                },
                {
                  term: t(($) => $.overview.mounts),
                  value: lines(
                    o.mounts.map((m) => (
                      <span key={m.destination} className={line}>
                        {m.kind === "volume" && m.name ? link(m.name, volumePlace(m.name)) : <FullText text={m.name ?? m.source} className={mono} />}
                        <span className="shrink-0 text-fg-muted">→</span>
                        <FullText text={m.destination} className={cn(mono, "max-w-1/2 shrink-0 text-fg-muted")} />
                        <span className="shrink-0 text-fg-muted">
                          · {m.kind}, {m.readWrite ? "rw" : "ro"}
                        </span>
                      </span>
                    )),
                  ),
                },
              ]}
            />
          </FactColumns>
          <HiddenValues
            key={`${connId}/${o.id}`}
            title={t(($) => $.overview.environment)}
            label={t(($) => $.overview.envTable)}
            count={t(($) => $.overview.variables, { count: o.env.length })}
            values={o.env}
            empty={<EmptyPart icon={List} title={t(($) => $.overview.noEnv)} className="px-[var(--by-border-width-0)]" />}
          />
          <Labels labels={o.labels} />
        </ReadingFrame>
      </div>
      <aside aria-label={t(($) => $.overview.aside)} className="flex w-panel-sm shrink-0 flex-col gap-stack-md overflow-auto border-s border-border-subtle px-inset-md py-inset-md">
        <Section title={t(($) => $.overview.healthCheck)} note={health?.intervalSec ? t(($) => $.overview.every, { n: health.intervalSec }) : undefined}>
          {health ? (
            <>
              <p className={cn(mono, "break-all text-fg-muted")}>{health.test.filter((x) => x !== "CMD" && x !== "CMD-SHELL").join(" ") || t(($) => $.overview.imagesCheck)}</p>
              {health.log.length === 0 ? (
                <p className="text-body-1 text-fg-muted">{t(($) => $.overview.noResult)}</p>
              ) : (
                <ol className="flex flex-col gap-stack-xs">
                  {[...health.log].reverse().map((r) => (
                    <li key={r.start} className="flex items-center gap-inline-sm text-body-1">
                      <Icon icon={r.exitCode === 0 ? CheckmarkCircle : ErrorCircle} className={r.exitCode === 0 ? "text-success-fg" : "text-danger-fg"} />
                      <span className={mono}>{clockText(Date.parse(r.start))}</span>
                      <FullText className="text-fg-muted" text={[t(($) => $.event.exit, { code: r.exitCode }), r.output.trim()].filter(Boolean).join(" · ")} />
                    </li>
                  ))}
                </ol>
              )}
            </>
          ) : (
            <EmptyPart icon={CheckmarkCircle} title={t(($) => $.overview.noHealth)} className="px-[var(--by-border-width-0)]" />
          )}
        </Section>
        <Section title={t(($) => $.overview.recent)}>
          {recent.length === 0 ? (
            <EmptyPart icon={History} title={t(($) => $.event.none)} className="px-[var(--by-border-width-0)]" />
          ) : (
            <ol className="flex flex-col gap-stack-xs">
              {recent.map((e) => (
                <li key={`${e.timeMs}-${e.action}`} className="flex items-baseline gap-inline-sm text-body-1">
                  <span className={mono}>{clockText(e.timeMs)}</span>
                  <FullText text={e.action} />
                </li>
              ))}
            </ol>
          )}
        </Section>
      </aside>
    </div>
  );
}
