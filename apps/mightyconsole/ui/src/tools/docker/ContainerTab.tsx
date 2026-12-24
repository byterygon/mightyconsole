// `docker.container { id, view }` (Mightyconsole spec §10.4, TSK-81 mockup frames docker-overview,
// docker-logs): one container. The header names it with its state and health, the host, the short
// id, the project and service, the image and how long it has run; Start or Stop, Restart, and
// Remove behind More. Views: Overview (facts, command, networks, ports, mounts, the environment
// with values hidden until shown in the browser, labels folded; beside it the health check's last
// results and the container's recent events), Logs (LogsPanel), Stats (StatsPanel), Terminal
// (TerminalPanel, an exec), Files (FilesPanel, read only, batch 4c) and Inspect (the JsonViewer of
// `docker inspect`). The header follows the container's events, so a restart or a health change
// shows without a refresh; removed, here or elsewhere, the tab says so with the way back.
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { JsonView } from "@/app/json-view";
import { i18n } from "@/i18n/i18n";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyButton, NoticeContext, Page, PageHeader } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import type { ContainerInspectOutput, ContainerOverview } from "@/gen/api";
import { ArrowClockwise, CheckmarkCircle, ChevronDown, ChevronRight, Delete, ErrorCircle, Eye, EyeOff, List, MoreHorizontal, Play, Stop, WindowConsole } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { DescribedError, TabProps } from "../types";
import { StateBadge } from "./ContainersTab";
import { type ContainerVerb, type DockerEvent, changesRows, clockText, commandLine, fmt, imageLabel, shortId, spanWords, verbDone } from "./format";
import { useDockerEvents } from "./live";
import { FilesPanel } from "./FilesPanel";
import { LogsPanel } from "./LogsPanel";
import { StatsPanel } from "./StatsPanel";
import { TerminalPanel } from "./TerminalPanel";
import { deniedItem, useGateFor } from "@/app/access-ui";
import { linkTo, useTabView } from "@/app/tab-view";
import { Gone, isMissing, useReloadWhenShown } from "../nats/parts";
import { FailureAlert, FullText, When, useDockerAction } from "./parts";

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

function Pair({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <DescriptionListItem>
      <DescriptionListTerm>{term}</DescriptionListTerm>
      <DescriptionListDetails>{children}</DescriptionListDetails>
    </DescriptionListItem>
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
  const [data, setData] = useState<ContainerInspectOutput | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  // The header's Start, Stop and Restart, and the Remove dialog's: a failure stays where it happened.
  const direct = useDockerAction(note);
  const confirmed = useDockerAction(note);
  const busy = direct.busy ?? confirmed.busy;
  const cancel = useRef<HTMLButtonElement>(null);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const gone = isMissing(error, "container");
  const [removing, setRemoving] = useState(false);
  const [removeVolumes, setRemoveVolumes] = useState(true);
  const [force, setForce] = useState(false);
  const [recent, setRecent] = useState<DockerEvent[]>([]);
  const generation = useRef(0);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** The container is gone: nothing of it stays on, and an answer on its way is dropped. */
  const markGone = useCallback((missing: DescribedError) => {
    generation.current++;
    setLoading(false);
    setData(null);
    setRemoving(false);
    setRecent([]);
    setError(missing);
  }, []);

  const load = useCallback(async () => {
    if (connId === null || id === "") return;
    const mine = ++generation.current;
    setLoading(true);
    try {
      const out = await client.docker.containers.inspect({ connId, id });
      if (mine !== generation.current) return;
      setData(out);
      setError(null);
    } catch (e) {
      if (mine !== generation.current) return;
      const described = note(e);
      if (isMissing(described, "container")) markGone(described);
      else setError(described);
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [client, connId, id, note, markGone]);
  useReloadWhenShown(gone, active, load);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => () => void (reloadTimer.current && clearTimeout(reloadTimer.current)), []);
  useTabActions(!gone && (view === "logs" || view === "stats" || view === "files") ? {} : { refresh: () => void load() });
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
      reloadTimer.current = setTimeout(() => void load(), 300);
    },
  });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const o = data?.overview;

  const act = async (verb: ContainerVerb) => {
    if (!o) return;
    direct.clear();
    const out = await (verb === "remove" ? confirmed : direct).run(verb, [o], () => (verb === "remove" ? client.docker.containers.remove({ connId, ids: [o.id], force, volumes: removeVolumes }) : client.docker.containers[verb]({ connId, ids: [o.id], timeoutSec: null })));
    if (out && out.failed.length === 0) {
      notify({ title: verbDone(verb, o.name), type: "success" });
      if (verb === "remove") return markGone({ title: `No such container: ${id}`, kind: "NotFound", resource: "container" });
    }
    void load();
  };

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
              <StateBadge row={{ state: o.state, exitCode: o.exitCode, health }} />
              {health && health !== "none" ? (
                <Badge appearance="tint" size="sm" variant={health === "healthy" ? "success" : health === "unhealthy" ? "danger" : "warning"}>
                  {health}
                </Badge>
              ) : null}
            </>
          ) : null
        }
        subtitle={
          o ? (
            <>
              {profile.name} · <span className={mono}>{shortId(o.id)}</span>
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
              <span className={mono} title={o.image}>
                {imageLabel(o.image)}
              </span>{" "}
              · {runningFor(o)}
            </>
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
              <Button appearance="subtle" disabled={!o.running} onClick={() => setView("terminal")}>
                <Icon icon={WindowConsole} /> {t(($) => $.view.terminal)}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.action.more)} />}>
                  <Icon icon={MoreHorizontal} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => void load()}>
                    <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    danger
                    {...deniedItem(removeGate)}
                    onClick={() => {
                      setForce(false);
                      setRemoveVolumes(true);
                      setRemoving(true);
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
      ) : error ? (
        <div className="px-inset-lg pt-stack-md">
          <ErrorState error={error} onRetry={() => void load()} onRefresh={() => void load()} />
        </div>
      ) : null}
      {loading && data === null && !gone ? <LoadingRows label={t(($) => $.container.loading)} /> : null}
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
          <TabsContent value="overview" className="flex min-h-0 flex-1 flex-col border-t border-border-subtle">
            <Overview o={o} recent={recent} />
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
        open={removing}
        onOpenChange={(open) => {
          if (open || busy !== null) return;
          confirmed.clear();
          setRemoving(false);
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

function Overview({ o, recent }: { o: ContainerOverview; recent: readonly DockerEvent[] }) {
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [labelsOpen, setLabelsOpen] = useState(false);
  const allShown = o.env.length > 0 && o.env.every((e) => shown.has(e.name));
  const labels = Object.entries(o.labels).sort(([a], [b]) => a.localeCompare(b));
  const health = o.health;
  const { t } = useTranslation("docker");
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col gap-stack-lg overflow-auto px-inset-lg py-inset-md">
        <dl aria-label={t(($) => $.overview.facts)} className="m-0 flex flex-wrap gap-x-inline-xl gap-y-stack-sm">
          <Fact term={t(($) => $.overview.created)}>
            <When ms={Date.parse(o.created)} />
          </Fact>
          <Fact term={t(($) => $.overview.started)}>
            {o.startedAt ? <When ms={Date.parse(o.startedAt)} /> : t(($) => $.overview.never)} · {t(($) => $.overview.restarts, { count: o.restartCount })}
          </Fact>
          <Fact term={t(($) => $.overview.restartPolicy)}>{o.restartPolicy}</Fact>
          <Fact term={t(($) => $.overview.health)}>{health ? (health.intervalSec ? t(($) => $.overview.every, { status: health.status, n: health.intervalSec }) : health.status) : t(($) => $.overview.noCheck)}</Fact>
          <Fact term={t(($) => $.overview.limits)}>{limitsText(o)}</Fact>
          <Fact term={t(($) => $.overview.user)}>{o.user ? <span className={mono}>{o.user}</span> : t(($) => $.overview.imageDefault)}</Fact>
        </dl>
        {o.error || o.oomKilled ? (
          <p className="text-body-1 text-danger-fg">
            {o.oomKilled ? `${t(($) => $.overview.oom)} ` : ""}
            {o.error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-inline-xl">
          <DescriptionList aria-label={t(($) => $.overview.process)} className="min-w-0 flex-1">
            <Pair term={t(($) => $.overview.command)}>{o.command.length > 0 ? <span className={cn(mono, "break-words")}>{commandLine(o.command)}</span> : t(($) => $.overview.imageDefault)}</Pair>
            <Pair term={t(($) => $.overview.entrypoint)}>{o.entrypoint.length > 0 ? <span className={cn(mono, "break-words")}>{commandLine(o.entrypoint)}</span> : t(($) => $.container.none)}</Pair>
            <Pair term={t(($) => $.overview.workingDir)}>{o.workingDir ? <span className={mono}>{o.workingDir}</span> : "/"}</Pair>
            <Pair term={t(($) => $.overview.tty)}>{o.tty ? t(($) => $.overview.yes) : t(($) => $.overview.no)}</Pair>
          </DescriptionList>
          <DescriptionList aria-label={t(($) => $.overview.connections)} className="min-w-0 flex-1">
            <Pair term={t(($) => $.overview.networks)}>
              {o.networks.length === 0
                ? t(($) => $.container.none)
                : o.networks.map((n) => (
                    <span key={n.name} className="flex items-center gap-inline-xs">
                      <span className={mono}>{n.name}</span>
                      {n.ipAddress ? (
                        <>
                          {" · "}
                          {n.ipAddress}
                          <CopyButton value={n.ipAddress} what={t(($) => $.overview.ipAddress)} />
                        </>
                      ) : null}
                    </span>
                  ))}
            </Pair>
            <Pair term={t(($) => $.overview.ports)}>
              {o.ports.length === 0
                ? t(($) => $.container.none)
                : o.ports.map((p) => (
                    <span key={p.port} className={cn(mono, "block")}>
                      {p.published.length > 0 ? `${p.published.join(", ")} → ${p.port}` : t(($) => $.overview.notPublished, { port: p.port })}
                    </span>
                  ))}
            </Pair>
            <Pair term={t(($) => $.overview.mounts)}>
              {o.mounts.length === 0
                ? t(($) => $.container.none)
                : o.mounts.map((m) => (
                    <span key={m.destination} className="block">
                      <span className={mono}>{m.name ?? m.source}</span> → <span className={mono}>{m.destination}</span>{" "}
                      <span className="text-fg-muted">
                        {m.kind}, {m.readWrite ? "rw" : "ro"}
                      </span>
                    </span>
                  ))}
            </Pair>
          </DescriptionList>
        </div>
        <section aria-label={t(($) => $.overview.environment)} className="flex flex-col gap-stack-sm">
          <h3 className="flex items-center gap-inline-sm text-body-1-strong text-fg">
            {t(($) => $.overview.environment)}
            <span className="text-body-1 text-fg-muted">
              {t(($) => $.overview.variables, { count: o.env.length })}
            </span>
            <span className="flex-1" />
            {o.env.length > 0 ? (
              <Button appearance="subtle" size="small" onClick={() => setShown(allShown ? new Set() : new Set(o.env.map((e) => e.name)))}>
                <Icon icon={allShown ? EyeOff : Eye} /> {allShown ? t(($) => $.overview.hideAll) : t(($) => $.overview.showAll)}
              </Button>
            ) : null}
          </h3>
          {o.env.length === 0 ? (
            <EmptyPart icon={List} title={t(($) => $.overview.noEnv)} />
          ) : (
            <Table aria-label={t(($) => $.overview.envTable)} size="small">
              <TableBody>
                {o.env.map((e) => {
                  const visible = shown.has(e.name);
                  return (
                    <TableRow key={e.name}>
                      <TableCell className={cn(mono, "w-panel-xs")}>{e.name}</TableCell>
                      <TableCell className={cn(mono, "break-all", visible ? "text-fg" : "text-fg-muted")} wrap>
                        {visible ? e.value || <span className="text-fg-muted">{t(($) => $.overview.empty)}</span> : "••••••••••••"}
                      </TableCell>
                      <TableCell align="end" className="w-control-lg">
                        <span className="flex items-center justify-end gap-inline-xs">
                          <IconButton
                            size="small"
                            appearance="subtle"
                            aria-label={visible ? t(($) => $.overview.hide, { name: e.name }) : t(($) => $.overview.show, { name: e.name })}
                            aria-pressed={visible}
                            onClick={() =>
                              setShown((s) => {
                                const next = new Set(s);
                                if (visible) next.delete(e.name);
                                else next.add(e.name);
                                return next;
                              })
                            }
                          >
                            <Icon icon={visible ? EyeOff : Eye} />
                          </IconButton>
                          <CopyButton value={e.value} what={t(($) => $.overview.valueOf, { name: e.name })} />
                        </span>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </section>
        <section aria-label={t(($) => $.overview.labels)} className="flex flex-col gap-stack-sm">
          <button type="button" className="flex items-center gap-inline-sm text-start text-body-1-strong text-fg" aria-expanded={labelsOpen} onClick={() => setLabelsOpen((v) => !v)}>
            <Icon icon={labelsOpen ? ChevronDown : ChevronRight} /> {t(($) => $.overview.labels)} <span className="text-body-1 text-fg-muted">{labels.length}</span>
          </button>
          {labelsOpen ? (
            <Table aria-label={t(($) => $.overview.labels)} size="small">
              <TableBody>
                {labels.map(([k, v]) => (
                  <TableRow key={k}>
                    <TableCell className={cn(mono, "w-panel-sm")} wrap>
                      {k}
                    </TableCell>
                    <TableCell className={cn(mono, "break-all")} wrap>
                      {v}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
        </section>
      </div>
      <aside aria-label={t(($) => $.overview.aside)} className="flex w-panel-sm shrink-0 flex-col gap-stack-md overflow-auto border-s border-border-subtle px-inset-md py-inset-md">
        <section className="flex flex-col gap-stack-sm">
          <h3 className="text-body-1-strong text-fg">{t(($) => $.overview.healthCheck)}</h3>
          {health ? (
            <>
              <p className={cn(mono, "break-all text-fg-muted")}>{health.test.filter((x) => x !== "CMD" && x !== "CMD-SHELL").join(" ") || t(($) => $.overview.imagesCheck)}</p>
              {health.log.length === 0 ? (
                <p className="text-body-1 text-fg-muted">{t(($) => $.overview.noResult)}</p>
              ) : (
                <ol className="flex flex-col gap-stack-xs">
                  {[...health.log].reverse().map((r) => (
                    <li key={r.start} className="flex items-start gap-inline-sm text-body-1">
                      <Icon icon={r.exitCode === 0 ? CheckmarkCircle : ErrorCircle} className={r.exitCode === 0 ? "text-success-fg" : "text-danger-fg"} />
                      <span className={mono}>{clockText(Date.parse(r.start))}</span>
                      <span className="min-w-0 truncate text-fg-muted" title={r.output}>
                        {t(($) => $.event.exit, { code: r.exitCode })}
                        {r.output.trim() ? ` · ${r.output.trim()}` : ""}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </>
          ) : (
            <p className="text-body-1 text-fg-muted">{t(($) => $.overview.noHealth)}</p>
          )}
        </section>
        <section className="flex flex-col gap-stack-sm">
          <h3 className="text-body-1-strong text-fg">{t(($) => $.overview.recent)}</h3>
          {recent.length === 0 ? (
            <p className="text-body-1 text-fg-muted">{t(($) => $.event.none)}</p>
          ) : (
            <ol className="flex flex-col gap-stack-xs">
              {recent.map((e) => (
                <li key={`${e.timeMs}-${e.action}`} className="flex items-baseline gap-inline-sm text-body-1">
                  <span className={mono}>{clockText(e.timeMs)}</span>
                  <span className="min-w-0 truncate">{e.action}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </aside>
    </div>
  );
}
