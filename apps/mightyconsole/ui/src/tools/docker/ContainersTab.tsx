// `docker.containers {}` (Mightyconsole spec §10.4 "Containers", TSK-81 mockup frames
// docker-containers and docker-remove, docker-guidelines mockup): the host's containers in a table grouped by Compose
// project (the working dir beside it, containers outside a project last), live through
// `docker.events` with no polling (the footer names the last event); a filter box (name, image,
// label) and chips (All, Running, Stopped, Problems); multi-select Start, Stop, Restart and Remove
// in the page's header (actions that make no sense for the selection are off, and all of them above
// the server's limit); only rows the filter shows are ever selected; a project's menu stops or restarts all
// its containers and asks once (§10.5), and its name opens the project's tab (batch 4b). Remove names what goes, says named volumes stay, and offers
// the anonymous volumes and Force; what failed stays selected, with its reason on the page or in the dialog.
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Trans, useTranslation } from "react-i18next";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { SearchInput } from "@/components/ui/search-input";
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleButton } from "@/components/ui/toggle-button";
import { LinkButton, NoticeContext, Page, PageBar, PageFooter, PageHeader, PageRegion, chipClass } from "@/app/page";
import { DisconnectedState, EmptyPart, LoadingRows, NoMatch } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import type { ContainerRow } from "@/gen/api";
import { ArrowClockwise, ArrowDownload, ArrowUpload, BoxMultiple, ChevronDown, ChevronRight, Delete, MoreHorizontal, Play, Stack, Stop } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { DescribedError, LinkEvent, TabProps } from "../types";
import { type ContainerFilter, type StateFacts, type ContainerVerb, changesRows, countWord, countWords, fmt, formatPorts, groupByProject, healthLabel, imageLabel, matchesFilter, matchesSearch, stateLabel, stateParts, stateTone, verbDone } from "./format";
import { useDockerEvents } from "./live";
import { refreshTreeDown, setTreeContainers } from "./tree-data";
import { deniedItem, Gated, useGateFor } from "@/app/access-ui";
import { CleanupDialog, DownDialog, cleanupToast, downToast } from "./compose-actions";
import { notSshReason, requestUp, useTransport } from "./compose-up";
import { FailureAlert, FullText, ImageText, ListBody, MenuText, ReadError, When, cutCell, listTable, listWidths, isLong, Matched, useDockerAction } from "./parts";
import { containerPlace, projectPlace } from "./places";
import { PlaceRowButton } from "@/app/place-link";

/** How long after an event the list is loaded again (a project's restart sends a burst). */
const RELOAD_DEBOUNCE_MS = 300;

const WIDTH = listWidths({ check: [48, 48], image: [196, 400], state: [288, 320], ports: [104, 240], created: [130, 170] });

/** The most containers one action takes: MAX_IDS in the server's containers.rs. */
const MAX_ACTION = 200;

const FILTERS: readonly ContainerFilter[] = ["all", "running", "stopped", "problems"];

/** What a pending confirmation will do. */
type Confirm = { kind: "remove"; rows: ContainerRow[] } | { kind: "project"; verb: "stop" | "restart"; project: string; rows: ContainerRow[] };

/** The state as a coloured dot and its word. */
export function StateBadge({ row, className }: { row: StateFacts; className?: string }) {
  return (
    <Badge appearance="dot" size="sm" variant={stateTone(row)} {...(className ? { className } : {})}>
      {stateLabel(row.state)}
    </Badge>
  );
}

/** `Running · healthy · 3 hours`, `Exited (137) · 2 days ago`; Docker's own sentence is in the tooltip. */
function StateText({ row }: { row: ContainerRow }) {
  const { t } = useTranslation("docker");
  const { exitCode, health, time, words } = stateParts(row);
  const span = time ? countWord(time.unit, time.count) : null;
  return (
    <FullText text={row.status} more="hover" className="text-fg-muted">
      <StateBadge row={row} className="px-[var(--by-border-width-0)] align-bottom text-body-1" />
      {exitCode === undefined ? null : <span className={cn(row.state === "exited" && exitCode !== 0 && "text-danger-fg")}> ({exitCode})</span>}
      {health ? (
        <>
          {" · "}
          <span className={cn(health === "unhealthy" && "text-danger-fg")}>{healthLabel(health)}</span>
        </>
      ) : null}
      {span !== null ? <> · {time?.ago ? t(($) => $.span.ago, { span }) : span}</> : null}
      {words ? (
        <>
          {" · "}
          <span lang="en">{words}</span>
        </>
      ) : null}
    </FullText>
  );
}

/** Docker refuses to remove it without Force. */
const isUp = (r: ContainerRow) => r.state === "running" || r.state === "restarting" || r.state === "paused";

export interface ContainersTabProps extends TabProps {
  /** Only this Compose project's containers, without the page header (a project tab's Containers view). */
  project?: string | undefined;
  /** With `project`: where the actions on the selected rows go, in the project's header. */
  actionsSlot?: HTMLElement | null;
}

type Item = { key: string; group: { project: string | null; workingDir?: string | undefined; rows: ContainerRow[] }; row?: ContainerRow };

export function ContainersTab({ tab, navigate, profile, connId, client, useTabActions, note, openTab, go: goProp, project, actionsSlot, active }: ContainersTabProps) {
  const { t } = useTranslation("docker");
  const sort = useTableSort<ContainerRow>({ tab, navigate }, "containers", {
    name: (r) => r.name,
    image: (r) => imageLabel(r.image),
    state: (r) => stateLabel(r.state),
    created: (r) => r.created,
    ports: (r) => r.ports[0]?.publicPort ?? r.ports[0]?.privatePort,
  });
  const filterLabels: Record<ContainerFilter, string> = { all: t(($) => $.filter.all), running: t(($) => $.filter.running), stopped: t(($) => $.filter.stopped), problems: t(($) => $.filter.problems) };
  const removeGate = useGateFor("docker.containers.remove", t(($) => $.refusal.removeContainer), profile);
  const downGate = useGateFor("docker.compose.down", t(($) => $.refusal.composeDown), profile);
  const cleanupGate = useGateFor("docker.compose.cleanup", t(($) => $.refusal.composeCleanup), profile);
  const upGate = useGateFor("docker.compose.up", t(($) => $.refusal.composeUp), profile);
  const notSsh = notSshReason(useTransport(client, connId), profile.name);
  // Compose's Up… (it opens the project's tab, where Up runs), Down… and Clean up… from a project
  // row (TSK-245, TSK-246, mockup frame c-menu).
  const [compose, setCompose] = useState<{ kind: "down" | "cleanup"; project: string; rows: ContainerRow[] } | null>(null);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const notify = useContext(NoticeContext);
  const [rows, setRows] = useState<ContainerRow[] | null>(null);
  const [readAt, setReadAt] = useState<number | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ContainerFilter>("all");
  const [grouped, setGrouped] = useState(true);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  // The page's Start, Stop and Restart, and the dialog's: a failure stays where it happened.
  const direct = useDockerAction(note);
  const confirmed = useDockerAction(note);
  const busy = direct.busy ?? confirmed.busy;
  const cancel = useRef<HTMLButtonElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const selectAll = useRef<HTMLElement | null>(null);
  /** The open dialog removed what it named, so the button that opened it is gone. */
  const removed = useRef(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [removeVolumes, setRemoveVolumes] = useState(true);
  const [force, setForce] = useState(false);
  const generation = useRef(0);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    if (connId === null) return;
    const mine = ++generation.current;
    setLoading(true);
    try {
      const list = await client.docker.containers.list({ connId, all: true });
      if (mine !== generation.current) return;
      setRows(list);
      setReadAt(Date.now());
      setError(null);
      setTreeContainers(connId, list);
    } catch (e) {
      if (mine === generation.current) setError(note(e));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [client, connId, note]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => () => void (reloadTimer.current && clearTimeout(reloadTimer.current)), []);
  useTabActions({ refresh: () => void load() });

  const events = useDockerEvents({
    client,
    connId,
    active,
    types: ["container"],
    onEvent: (event) => {
      if (!changesRows(event)) return;
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => void load(), RELOAD_DEBOUNCE_MS);
    },
  });

  const all = useMemo(() => (rows ?? []).filter((r) => project === undefined || r.project === project), [rows, project]);
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((id) => [id, all.filter((r) => matchesFilter(r, id)).length])) as Record<ContainerFilter, number>, [all]);
  const shown = useMemo(() => all.filter((r) => matchesFilter(r, filter) && matchesSearch(r, search)), [all, filter, search]);
  const grouping = useMemo(() => (grouped ? groupByProject(shown) : [{ project: null, rows: groupByProject(shown).flatMap((g) => g.rows) }]), [grouped, shown]);
  const groups = grouping.map((g) => ({ ...g, rows: sort.rows(g.rows) }));
  // Only rows the filter shows are selected, in a folded group or out of view too: no action reaches a hidden one.
  const selection = shown.filter((r) => picked.has(r.id));
  // The rest leaves the selection for good, so a wider filter does not bring it back.
  useEffect(() => {
    const ids = new Set(shown.map((r) => r.id));
    if ([...picked].some((id) => !ids.has(id))) setPicked(new Set([...picked].filter((id) => ids.has(id))));
  }, [shown, picked]);

  const focusList = () => (selectAll.current ?? filterInput.current)?.focus();
  // The actions went away with the selection, and the focus with them.
  const had = useRef(false);
  const has = selection.length > 0;
  useEffect(() => {
    if (had.current && !has) {
      if (active && document.activeElement === document.body) focusList();
      // The open dialog has no Remove… to give the focus back to.
      if (confirm?.kind === "remove") removed.current = true;
    }
    had.current = has;
  }, [has, active, confirm]);
  const selectAllRef = useCallback((element: HTMLElement | null) => {
    selectAll.current = element;
    return () => {
      selectAll.current = null;
      // The last row went while it had the focus.
      if (element === document.activeElement) queueMicrotask(() => filterInput.current?.focus());
    };
  }, []);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const open = (row: ContainerRow, event?: LinkEvent) => go(containerPlace(row.name), event);
  const toggle = (ids: readonly string[], on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const ask = (next: Confirm) => {
    removed.current = false;
    setConfirm(next);
  };
  const closeConfirm = () => {
    confirmed.clear();
    setConfirm(null);
  };
  /** Runs a verb on rows, from the page or from the open dialog; what failed stays selected (and in the dialog). */
  const act = async (verb: ContainerVerb, targets: readonly ContainerRow[]) => {
    if (targets.length === 0) return;
    const ids = targets.map((r) => r.id);
    direct.clear();
    const out = await (confirm ? confirmed : direct).run(verb, targets, () => (verb === "remove" ? client.docker.containers.remove({ connId, ids, force, volumes: removeVolumes }) : client.docker.containers[verb]({ connId, ids, timeoutSec: null })));
    if (out) {
      const failed = targets.filter((r) => out.failed.some((f) => f.id === r.id));
      setPicked(new Set(failed.map((r) => r.id)));
      if (failed.length === 0) {
        notify({ title: verbDone(verb, t(($) => $.count.container, { count: targets.length })), type: "success" });
        removed.current = verb === "remove";
        setConfirm(null);
      } else setConfirm((c) => c && { ...c, rows: failed });
    }
    void load();
  };

  const canStart = selection.some((r) => r.state !== "running" && r.state !== "restarting");
  const canStop = selection.some(isUp);
  const limit = t(($) => $.containers.limit, { max: MAX_ACTION });
  const tooMany = selection.length > MAX_ACTION;
  const off = busy !== null || tooMany;
  const why = tooMany ? { title: limit } : {};
  const visibleIds = shown.map((r) => r.id);
  // As the list has them now: a container that started meanwhile needs Force.
  const removing = confirm?.kind === "remove" ? confirm.rows.map((r) => all.find((x) => x.id === r.id) ?? r) : [];
  const allPicked = visibleIds.length > 0 && visibleIds.every((id) => picked.has(id));
  const somePicked = visibleIds.some((id) => picked.has(id));
  const last = events.last;
  const filtered = search.trim() !== "" || filter !== "all";
  const unread = rows === null && error !== null;
  const items: Item[] = groups.flatMap((group) => {
    const key = group.project ?? "";
    const list = grouped && collapsed.has(key) ? [] : group.rows.map((row) => ({ key: row.id, group, row }));
    return grouped ? [{ key: `group:${key}`, group }, ...list] : list;
  });
  // By what the filter shows, not by what is unfolded: folding a group keeps the rows, and the focus on its button.
  const many = isLong(shown);

  // In the page's header, so the filter bar stays whole (guidelines §4.3).
  const actions =
    selection.length > 0 ? (
    <>
      <span className="whitespace-nowrap text-body-1 text-fg-muted">{t(($) => $.count.selected, { n: selection.length })}</span>
      <Button appearance="secondary" disabled={!canStart || off} {...why} loading={busy === "start"} onClick={() => void act("start", selection.filter((r) => r.state !== "running" && r.state !== "restarting"))}>
        <Icon icon={Play} /> {t(($) => $.action.start, { ns: "common" })}
      </Button>
      <Button appearance="secondary" disabled={!canStop || off} {...why} loading={busy === "stop"} onClick={() => void act("stop", selection.filter(isUp))}>
        <Icon icon={Stop} /> {t(($) => $.action.stop, { ns: "common" })}
      </Button>
      <Button appearance="secondary" disabled={off} {...why} loading={busy === "restart"} onClick={() => void act("restart", selection)}>
        <Icon icon={ArrowClockwise} /> {t(($) => $.action.restart, { ns: "common" })}
      </Button>
      <Gated refusal={removeGate}>
        <Button
          appearance="secondary"
          disabled={off}
            {...why}
          onClick={() => {
            setForce(false);
            setRemoveVolumes(true);
            ask({ kind: "remove", rows: selection });
          }}
        >
          <Icon icon={Delete} /> {t(($) => $.action.remove)}
        </Button>
      </Gated>
    </>
    ) : null;
  const clearFilters = () => {
    setSearch("");
    setFilter("all");
  };
  return (
    <Page>
      {project === undefined ? (
        <PageHeader
          title={t(($) => $.containers.title)}
          adornment={
            events.live && error === null ? (
              <Badge appearance="tint" variant="success">
                {t(($) => $.containers.live)}
              </Badge>
            ) : null
          }
          subtitle={[profile.name, rows ? countWords(all) : null].filter(Boolean).join(" · ")}
          actions={
            <>
              <Button appearance="subtle" onClick={() => void load()} loading={loading && rows !== null}>
                <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
              </Button>
              {actions}
            </>
          }
        />
      ) : actionsSlot && actions ? (
        createPortal(actions, actionsSlot)
      ) : null}
      {unread ? null : (
        <PageBar aria-label={t(($) => $.containers.bar)} className="flex-nowrap">
          <SearchInput ref={filterInput} aria-label={t(($) => $.containers.filterLabel)} value={search} onValueChange={setSearch} placeholder={t(($) => $.containers.filterPlaceholder)} className="w-panel-sm min-w-control-md shrink" />
          <span className="flex shrink-0 items-center gap-inline-xs">
            {FILTERS.map((id) => (
              <ToggleButton key={id} size="small" appearance="outline" pressed={filter === id} onPressedChange={(p) => p && setFilter(id)} className={chipClass}>
                {filterLabels[id]} <span className="tabular-nums">{fmt().count(counts[id])}</span>
              </ToggleButton>
            ))}
          </span>
          {project === undefined ? (
            <label className="flex shrink-0 items-center gap-inline-sm whitespace-nowrap text-body-1 text-fg">
              <Checkbox checked={grouped} onCheckedChange={(c) => setGrouped(c === true)} /> {t(($) => $.containers.group)}
            </label>
          ) : null}
        </PageBar>
      )}
      <PageRegion>
        {direct.failure ? (
          <div className="shrink-0 px-inset-lg pt-stack-md">
            <FailureAlert failure={direct.failure} onClose={direct.clear} />
          </div>
        ) : null}
        {error ? <ReadError error={error} title={t(($) => $.containers.unreadable)} host={profile.name} at={readAt} onRetry={() => void load()} /> : null}
        {tooMany ? (
          <p role="status" className="shrink-0 px-inset-lg py-stack-sm text-body-1 text-fg-muted">
            {limit} {t(($) => $.containers.limitAdvice)}
          </p>
        ) : null}
        {rows === null && loading ? <LoadingRows label={t(($) => $.containers.loading)} /> : null}
        {rows !== null && shown.length === 0 && !error ? (
          all.length === 0 ? (
            <EmptyPart icon={BoxMultiple} title={t(($) => $.containers.none)} className="px-inset-lg" />
          ) : (
            <NoMatch title={search.trim() ? t(($) => $.containers.noMatchFor, { filter: search.trim() }) : t(($) => $.containers.noMatch)} onClear={clearFilters} className="px-inset-lg" />
          )
        ) : null}
        {shown.length > 0 ? (
          <Table aria-label={t(($) => $.containers.title)} size="small" {...listTable} {...columnWidths("docker.containers.v2")}>
            <TableHeader>
              <TableRow>
                <TableHead {...WIDTH.check} className="overflow-visible pe-[var(--by-border-width-0)]" resizable={false}>
                  <Checkbox ref={selectAllRef} className="align-middle" aria-label={t(($) => $.containers.selectAll)} checked={allPicked} indeterminate={somePicked && !allPicked} onCheckedChange={(c) => toggle(visibleIds, c === true)} />
                </TableHead>
                <TableHead {...WIDTH.name} {...sort.head("name")}>{t(($) => $.column.name)}</TableHead>
                <TableHead {...WIDTH.image} {...sort.head("image")}>{t(($) => $.column.image)}</TableHead>
                <TableHead {...WIDTH.state} {...sort.head("state")}>{t(($) => $.column.state)}</TableHead>
                <TableHead {...WIDTH.ports} {...sort.head("ports")}>{t(($) => $.column.ports)}</TableHead>
                <TableHead {...WIDTH.created} {...sort.head("created")}>{t(($) => $.column.created)}</TableHead>
              </TableRow>
            </TableHeader>
            <ListBody
              rows={items}
              long={many}
              render={({ group, row }) => {
                if (row) {
                  return (
                    <TableRow key={row.id} selected={picked.has(row.id)}>
                      <TableCell className="overflow-visible pe-[var(--by-border-width-0)]">
                        <Checkbox className="align-middle" aria-label={t(($) => $.containers.select, { name: row.name })} checked={picked.has(row.id)} onCheckedChange={(c) => toggle([row.id], c === true)} />
                      </TableCell>
                      <TableCell className={cutCell}>
                        <span className="flex min-w-0 items-center gap-inline-xs">
                          <FullText text={row.name} link>
                            <LinkButton className="max-w-full truncate" place={containerPlace(row.name)} onOpen={(e) => open(row, e)}>{row.name}</LinkButton>
                          </FullText>
                          <PlaceRowButton place={containerPlace(row.name)} />
                        </span>
                      </TableCell>
                      <TableCell className={cn(cutCell, "font-mono text-code-sm text-fg-muted")}>
                        <ImageText image={row.image} />
                      </TableCell>
                      <TableCell className={cutCell}>
                        <StateText row={row} />
                      </TableCell>
                      <TableCell className={cn(cutCell, "text-fg-muted")}>{row.ports.length > 0 ? <FullText text={formatPorts(row.ports)} className="font-mono text-code-sm" /> : "—"}</TableCell>
                      <TableCell className="text-fg-muted">
                        <When ms={row.created * 1000} many={many} />
                      </TableCell>
                    </TableRow>
                  );
                }
                const key = group.project ?? "";
                const closed = collapsed.has(key);
                const groupIds = group.rows.map((r) => r.id);
                const starting = group.rows.filter((r) => r.state !== "running" && r.state !== "restarting");
                const stopping = group.rows.filter(isUp);
                // Compose takes the project down by its name, the rows the filter hides too: its dialog names them all.
                const wholeProject = all.filter((r) => r.project === group.project);
                const limitOf = (rows: readonly ContainerRow[]) => (rows.length > MAX_ACTION ? limit : null);
                return (
                  <TableRow key={`group:${key}`} className="bg-neutral-subtle hover:bg-neutral-subtle active:bg-neutral-subtle">
                    <TableCell className="overflow-visible pe-[var(--by-border-width-0)]">
                      <Checkbox className="align-middle" aria-label={group.project !== null ? t(($) => $.containers.selectProject, { project: group.project }) : t(($) => $.containers.selectLoose)} checked={groupIds.every((id) => picked.has(id))} indeterminate={groupIds.some((id) => picked.has(id)) && !groupIds.every((id) => picked.has(id))} onCheckedChange={(c) => toggle(groupIds, c === true)} />
                    </TableCell>
                    <TableCell colSpan={group.project === null ? 5 : 4}>
                      <span className="flex min-w-0 items-center gap-inline-md">
                        <IconButton
                          size="small"
                          appearance="subtle"
                          aria-label={closed ? t(($) => $.containers.showProject, { project: group.project ?? t(($) => $.containers.loose) }) : t(($) => $.containers.hideProject, { project: group.project ?? t(($) => $.containers.loose) })}
                          aria-expanded={!closed}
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
                        {group.project !== null ? <Icon icon={Stack} /> : null}
                        {group.project !== null ? (
                          <FullText text={group.project} link={project === undefined} className="max-w-panel-md shrink-0 text-body-1-strong text-fg">
                            {project === undefined ? (
                              <LinkButton className="max-w-full truncate text-body-1-strong" place={projectPlace(group.project)} onOpen={(event) => go(projectPlace(group.project!), event)}>
                                {group.project}
                              </LinkButton>
                            ) : (
                              group.project
                            )}
                          </FullText>
                        ) : (
                          <span className="text-body-1-strong text-fg">{t(($) => $.containers.noProject)}</span>
                        )}
                        <FullText text={[countWords(group.rows), group.workingDir].filter(Boolean).join(" · ")} className="text-body-1 text-fg-muted">
                          {countWords(group.rows)}
                          {group.workingDir ? (
                            <>
                              {" · "}
                              <span className="font-mono text-code">{group.workingDir}</span>
                            </>
                          ) : null}
                        </FullText>
                      </span>
                    </TableCell>
                    {group.project !== null ? (
                      // Kept at the end of the window when the table is wider than it.
                      <TableCell align="end" className="sticky end-[var(--by-border-width-0)] overflow-visible bg-neutral-subtle">
                        <DropdownMenu>
                          <DropdownMenuTrigger render={<IconButton size="small" appearance="subtle" aria-label={t(($) => $.containers.projectActions, { project: group.project })} />}>
                            <Icon icon={MoreHorizontal} />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem disabled={!group.rows.some((r) => r.state !== "running") || limitOf(starting) !== null} onClick={() => void act("start", starting)}>
                              <Icon icon={Play} /> <MenuText reason={limitOf(starting)}>{t(($) => $.containers.startAll)}</MenuText>
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={!group.rows.some((r) => r.state === "running" || r.state === "restarting") || limitOf(stopping) !== null} onClick={() => ask({ kind: "project", verb: "stop", project: group.project!, rows: stopping })}>
                              <Icon icon={Stop} /> <MenuText reason={limitOf(stopping)}>{t(($) => $.containers.stopAll)}</MenuText>
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={limitOf(group.rows) !== null} onClick={() => ask({ kind: "project", verb: "restart", project: group.project!, rows: group.rows })}>
                              <Icon icon={ArrowClockwise} /> <MenuText reason={limitOf(group.rows)}>{t(($) => $.containers.restartAll)}</MenuText>
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              {...(upGate !== null ? deniedItem(upGate) : notSsh !== null ? { disabled: true, title: notSsh } : {})}
                              onClick={() => {
                                if (connId === null) return;
                                requestUp(connId, group.project!);
                                go(projectPlace(group.project!));
                              }}
                            >
                              <Icon icon={ArrowUpload} /> {t(($) => $.compose.up.item)}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem danger {...deniedItem(downGate)} onClick={() => setCompose({ kind: "down", project: group.project!, rows: wholeProject })}>
                              <Icon icon={ArrowDownload} /> {t(($) => $.compose.downItem)}
                            </DropdownMenuItem>
                            <DropdownMenuItem danger {...deniedItem(cleanupGate)} onClick={() => setCompose({ kind: "cleanup", project: group.project!, rows: wholeProject })}>
                              <Icon icon={Delete} /> {t(($) => $.compose.cleanupItem)}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              }}
            />
          </Table>
        ) : null}
        {unread || (events.live && !last && !filtered) ? null : (
          <PageFooter>
            <span>
              {events.live ? (
                last ? <Trans t={t} i18nKey={($) => $.containers.updated} values={{ name: last.name ?? last.id.slice(0, 12), action: last.action.split(":")[0]! }} components={{ ago: <When ms={last.timeMs} /> }} /> : null
              ) : events.error ? (
                t(($) => $.containers.stopped, { error: events.error })
              ) : (
                t(($) => $.containers.notLive)
              )}
            </span>
            {filtered ? <Matched>{t(($) => $.containers.matched, { n: shown.length, all: all.length })}</Matched> : null}
          </PageFooter>
        )}
      </PageRegion>
      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && busy === null && closeConfirm()}>
        <AlertDialogContent initialFocus={cancel} finalFocus={() => (removed.current ? (selectAll.current ?? filterInput.current ?? true) : true)}>
          {confirm?.kind === "remove" ? (
            <RemoveBody rows={removing} host={profile.name} volumes={removeVolumes} onVolumes={setRemoveVolumes} force={force} onForce={setForce} />
          ) : confirm?.kind === "project" ? (
            <AlertDialogHeader>
              <AlertDialogTitle>
                {confirm.verb === "stop" ? t(($) => $.containers.stopProject, { project: confirm.project }) : t(($) => $.containers.restartProject, { project: confirm.project })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t(($) => $.containers.projectText, { containers: t(($) => $.count.container, { count: confirm.rows.length }), host: profile.name, names: confirm.rows.map((r) => r.name).join(", ") })}
              </AlertDialogDescription>
            </AlertDialogHeader>
          ) : null}
          <FailureAlert failure={confirmed.failure} onClose={confirmed.clear} />
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancel} disabled={busy !== null}>{t(($) => $.action.cancel, { ns: "common" })}</AlertDialogCancel>
            {confirm?.kind === "remove" ? (
              <AlertDialogAction appearance="danger" loading={busy === "remove"} disabled={!force && removing.every(isUp)} onClick={() => void act("remove", removing)}>
                {t(($) => $.containers.removeButton, { count: removing.length })}
              </AlertDialogAction>
            ) : confirm?.kind === "project" ? (
              <AlertDialogAction appearance="primary" loading={busy === confirm.verb} onClick={() => void act(confirm.verb, confirm.rows)}>
                {confirm.verb === "stop" ? t(($) => $.containers.stopButton, { count: confirm.rows.length }) : t(($) => $.containers.restartButton, { count: confirm.rows.length })}
              </AlertDialogAction>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {compose !== null && connId !== null ? (
        compose.kind === "down" ? (
          <DownDialog
            open
            onOpenChange={(o) => !o && setCompose(null)}
            project={compose.project}
            connId={connId}
            client={client}
            profile={profile}
            note={note}
            rows={compose.rows}
            onDone={(out) => {
              notify(downToast(compose.project, out));
              refreshTreeDown(client, connId);
              void load();
            }}
          />
        ) : (
          <CleanupDialog
            open
            onOpenChange={(o) => !o && setCompose(null)}
            project={compose.project}
            connId={connId}
            client={client}
            profile={profile}
            note={note}
            onDone={(out) => {
              notify(cleanupToast(compose.project, out));
              refreshTreeDown(client, connId);
              void load();
            }}
          />
        )
      ) : null}
    </Page>
  );
}

function RemoveBody({ rows, host, volumes, onVolumes, force, onForce }: { rows: readonly ContainerRow[]; host: string; volumes: boolean; onVolumes(v: boolean): void; force: boolean; onForce(v: boolean): void }) {
  const running = rows.filter(isUp).length;
  const n = rows.length;
  const { t } = useTranslation("docker");
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>
          {t(($) => $.containers.removeTitle, { what: n === 1 ? rows[0]!.name : t(($) => $.count.container, { count: n }) })}
        </AlertDialogTitle>
        <AlertDialogDescription>
          {rows.map((r, i) => (
            <span key={r.id}>
              {i > 0 ? ", " : null}
              <span className="font-mono text-code">{r.name}</span>
            </span>
          ))}{" "}
          {t(($) => $.containers.removeText, { count: n, host })}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogBody className="flex flex-col gap-stack-sm">
        <label className="flex items-center gap-inline-sm text-body-1 text-fg">
          <Checkbox checked={volumes} onCheckedChange={(c) => onVolumes(c === true)} /> {t(($) => $.containers.removeVolumes, { count: n })}
        </label>
        <label className={cn("flex items-center gap-inline-sm text-body-1", running === 0 ? "text-fg-disabled" : "text-fg")}>
          <Checkbox checked={force} disabled={running === 0} onCheckedChange={(c) => onForce(c === true)} /> {t(($) => $.containers.force)}
          <span className="text-fg-muted">· {running === 0 ? t(($) => $.containers.noneRunning) : t(($) => $.count.running, { n: running })}</span>
        </label>
        {running > 0 && !force ? <p className="text-caption-1 text-fg-muted">{running === n ? t(($) => $.containers.needsForce) : t(($) => $.containers.withoutForce)}</p> : null}
      </AlertDialogBody>
    </>
  );
}
