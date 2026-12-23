// `temporal.workers { namespace }` (Mightyconsole spec §9.3 "Workers", TSK-92): every worker
// polling the namespace's task queues, from the pollers of each queue seen in its latest
// workflows and of the queues typed here (`temporal.workers.list`). Auto refresh, every 10 seconds
// unless another interval is chosen. A worker whose last poll is over 2 minutes old is amber; the server
// forgets a poller after 5. Filters: task queue, what it polls for, text over identity and build.
import { linkTo } from "@/app/tab-view";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { IconButton } from "@/components/ui/icon-button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { Select, SelectItem } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { RelativeTime } from "@/components/ui/relative-time";
import { CopyButton, Page, PageBar, PageFooter, PageHeader, PageRegion, gutterTable, LinkButton } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows, NoMatch } from "@/app/states";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { cn } from "@/lib/cn";
import type { WorkerRow, WorkersListOutput } from "@/gen/api";
import { Add, ArrowClockwise, Server } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { namespaceOf } from "./profile";
import { Trans, useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { fmt, formatCount, formatDecimal } from "./format";
import { taskQueuePlace } from "./places";

/** How often the list refreshes while shown, and when a worker turns amber. */
export const REFRESH_MS = 10_000;
export const IDLE_MS = 2 * 60_000;

type Kind = "any" | "workflow" | "activity";
const ALL = "*";

/** What a worker polls for, in words. */
export function pollsFor(w: Pick<WorkerRow, "pollsWorkflows" | "pollsActivities">): string {
  if (w.pollsWorkflows && w.pollsActivities) return i18n.t(($) => $.workers.both, { ns: "temporal" });
  return w.pollsWorkflows ? i18n.t(($) => $.workers.workflow, { ns: "temporal" }) : i18n.t(($) => $.workers.activity, { ns: "temporal" });
}

/** Whether the worker's last poll is older than IDLE_MS at `now`. */
export function isIdle(w: Pick<WorkerRow, "lastAccessTime">, now: number): boolean {
  const t = w.lastAccessTime ? Date.parse(w.lastAccessTime) : Number.NaN;
  return Number.isNaN(t) || now - t > IDLE_MS;
}

/** The rows the filters keep. */
export function filterWorkers(rows: readonly WorkerRow[], queue: string, kind: Kind, text: string): WorkerRow[] {
  const needle = text.trim().toLowerCase();
  return rows.filter(
    (w) =>
      (queue === ALL || w.taskQueue === queue) &&
      (kind === "any" || (kind === "workflow" ? w.pollsWorkflows : w.pollsActivities)) &&
      (needle === "" || [w.identity, w.buildId ?? "", w.deploymentName ?? ""].some((v) => v.toLowerCase().includes(needle))),
  );
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** "2.4.0 · build 8c1e2a": the deployment, then the build; a long hash build is cut to 7 characters (the whole is in the title). */
export function versionText(deployment: string | undefined | null, build: string | undefined | null): string {
  const b = build ?? "";
  const short = /^[0-9a-f]{12,}$/i.test(b) ? i18n.t(($) => $.workers.build, { ns: "temporal", build: b.slice(0, 7) }) : b;
  return [deployment ?? "", short].filter(Boolean).join(" · ");
}

export function WorkersTab({ tab, navigate, profile, connId, client, useTabActions, note, openTab, active, go: goProp }: TabProps) {
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });

  const { t } = useTranslation("temporal");
  const namespace = text(tab.params["namespace"]) || namespaceOf(profile);
  const [out, setOut] = useState<WorkersListOutput | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [typed, setTyped] = useState<string[]>([]);
  const [adding, setAdding] = useState("");
  const [queue, setQueue] = useState(ALL);
  const [kind, setKind] = useState<Kind>("any");
  const [filter, setFilter] = useState("");
  const [grouped, setGrouped] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const generation = useRef(0);

  // `quiet`: the auto refresh (no spinner, the workers stay on failure, which is thrown).
  const load = useCallback(async (quiet = false) => {
    if (connId === null) return;
    const mine = quiet ? generation.current : ++generation.current;
    if (!quiet) setLoading(true);
    try {
      const o = await client.temporal.workers.list({ connId, namespace, taskQueues: typed.length > 0 ? typed : null });
      if (mine === generation.current) {
        setOut(o);
        setError(null);
        setNow(Date.now());
      }
    } catch (e) {
      if (mine !== generation.current) return;
      if (quiet) throw e;
      setError(note(e));
    } finally {
      if (!quiet && mine === generation.current) setLoading(false);
    }
  }, [client, connId, namespace, typed, note]);

  useEffect(() => {
    void load();
  }, [load]);
  // Every REFRESH_MS unless the user chose another; a hidden tab stops asking (TSK-107, TSK-223).
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: REFRESH_MS, active, enabled: connId !== null && !loading, data: out, run: () => load(true), note });
  useTabActions({ refresh: () => void load() });

  const filtered = useMemo(() => filterWorkers(out?.workers ?? [], queue, kind, filter), [out, queue, kind, filter]);
  const sort = useTableSort<WorkerRow>({ tab, navigate }, "workers", {
    identity: (w) => w.identity,
    taskQueue: (w) => w.taskQueue,
    polls: pollsFor,
    version: (w) => versionText(w.deploymentName, w.buildId),
    lastPoll: (w) => Date.parse(w.lastAccessTime ?? ""),
    rate: (w) => (w.ratePerSecond > 0 ? w.ratePerSecond : undefined),
  });
  // Grouped: by task queue, in name order, each queue's workers together in the person's order.
  const rows = useMemo(() => {
    const ordered = sort.rows(filtered);
    return grouped ? [...ordered].sort((a, b) => fmt().compare(a.taskQueue, b.taskQueue)) : ordered;
  }, [filtered, grouped, sort.order]);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const workers = out?.workers ?? [];
  const queues = out?.taskQueues ?? [];
  const idle = workers.filter((w) => isIdle(w, now)).length;
  const polled = new Set(workers.map((w) => w.taskQueue)).size;
  const failed = queues.filter((q) => q.error !== undefined);
  const add = () => {
    const name = adding.trim();
    if (name !== "" && !typed.includes(name)) setTyped([...typed, name]);
    setAdding("");
  };

  const clearFilters = () => {
    setQueue(ALL);
    setKind("any");
    setFilter("");
  };

  return (
    <Page>
      <PageHeader
        title={t(($) => $.workers.title)}
        subtitle={
          <>
            <Trans t={t} i18nKey={($) => $.workers.namespace} values={{ profile: profile.name, namespace }} components={{ ns: <span className="text-body-1-strong text-fg" /> }} />
            {out ? ` · ${t(($) => $.workers.polling, { count: workers.length })} ${t(($) => $.workers.ofQueues, { count: queues.length, polled: formatCount(polled) })}` : ""}
            {idle > 0 ? ` · ${t(($) => $.workers.idleCount, { n: formatCount(idle) })}` : ""}
          </>
        }
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="subtle" onClick={() => void load()} loading={loading && out !== null}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.workers.refresh)}
            </Button>
          </>
        }
      />
      <PageBar aria-label={t(($) => $.workers.filters)}>
        <Select aria-label={t(($) => $.workers.taskQueue)} value={queue} onValueChange={(v) => setQueue(String(v))} items={{ [ALL]: t(($) => $.workers.allQueues), ...Object.fromEntries(queues.map((q) => [q.name, q.name])) }} className="w-panel-xs shrink-0">
          <SelectItem value={ALL}>{t(($) => $.workers.allQueues)}</SelectItem>
          {queues.map((q) => (
            <SelectItem key={q.name} value={q.name}>
              {q.name}
            </SelectItem>
          ))}
        </Select>
        <Popover>
          <PopoverTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.workers.addQueue)} />}>
            <Icon icon={Add} />
          </PopoverTrigger>
          <PopoverContent align="start" aria-label={t(($) => $.workers.addQueue)}>
            <PopoverTitle>{t(($) => $.workers.addTitle)}</PopoverTitle>
            <form
              className="flex items-center gap-inline-sm"
              aria-label={t(($) => $.workers.addQueue)}
              onSubmit={(e) => {
                e.preventDefault();
                add();
              }}
            >
              <Input aria-label={t(($) => $.workers.toAdd)} placeholder={t(($) => $.workers.taskQueue)} value={adding} onValueChange={setAdding} autoComplete="off" spellCheck={false} autoFocus />
              <Button type="submit" appearance="secondary" disabled={adding.trim() === ""}>
                {t(($) => $.workers.add)}
              </Button>
            </form>
          </PopoverContent>
        </Popover>
        <Select aria-label={t(($) => $.workers.pollsFor)} value={kind} onValueChange={(v) => setKind(v as Kind)} items={{ any: t(($) => $.workers.anyType), workflow: t(($) => $.workers.workflow), activity: t(($) => $.workers.activity) }} className="w-panel-xs shrink-0">
          <SelectItem value="any">{t(($) => $.workers.anyType)}</SelectItem>
          <SelectItem value="workflow">{t(($) => $.workers.workflow)}</SelectItem>
          <SelectItem value="activity">{t(($) => $.workers.activity)}</SelectItem>
        </Select>
        <SearchInput aria-label={t(($) => $.workers.filter)} placeholder={t(($) => $.workers.filter)} value={filter} onValueChange={setFilter} className="min-w-0 flex-1" />
        <Field orientation="horizontal" className="shrink-0">
          <Checkbox checked={grouped} onCheckedChange={(v) => setGrouped(v === true)} />
          <FieldLabel className="whitespace-nowrap">{t(($) => $.workers.group)}</FieldLabel>
        </Field>

      </PageBar>
      <PageRegion>
        {error ? <ErrorState error={error} onRetry={() => void load()} /> : null}
        {out === null && loading ? (
          <LoadingRows label={t(($) => $.workers.loading)} />
        ) : out !== null && queues.length === 0 ? (
          <EmptyPart icon={Server} title={t(($) => $.workers.noQueue, { namespace })} className="px-inset-lg" />
        ) : out !== null && workers.length === 0 ? (
          <EmptyPart icon={Server} title={t(($) => $.workers.noWorker)} className="px-inset-lg" />
        ) : out !== null && rows.length === 0 ? (
          <NoMatch title={filter.trim() ? t(($) => $.workers.noMatchFor, { filter: filter.trim() }) : t(($) => $.workers.noMatch)} onClear={clearFilters} className="px-inset-lg" />
        ) : rows.length > 0 ? (
          <Table aria-label={t(($) => $.workers.table)} className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths("temporal.workers")}>
            <TableHeader>
              <TableRow>
                <TableHead {...sort.head("identity")}>{t(($) => $.workers.identity)}</TableHead>
                <TableHead {...sort.head("taskQueue")}>{t(($) => $.workers.taskQueue)}</TableHead>
                <TableHead {...sort.head("polls")}>{t(($) => $.workers.pollsFor)}</TableHead>
                <TableHead {...sort.head("version")}>{t(($) => $.workers.version)}</TableHead>
                <TableHead {...sort.head("lastPoll")}>{t(($) => $.workers.lastPoll)}</TableHead>
                <TableHead align="end" {...sort.head("rate")}>{t(($) => $.workers.maxRate)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.flatMap((w, i) => {
                const stale = isIdle(w, now);
                const header =
                  grouped && (i === 0 || rows[i - 1]!.taskQueue !== w.taskQueue) ? (
                    <TableRow key={`q/${w.taskQueue}`}>
                      <TableCell colSpan={6} className="text-body-1-strong text-fg">
                        {w.taskQueue} <span className="text-body-1 text-fg-muted">{t(($) => $.workers.inGroup, { count: rows.filter((r) => r.taskQueue === w.taskQueue).length })}</span>
                      </TableCell>
                    </TableRow>
                  ) : null;
                return [
                  header,
                  <TableRow key={`${w.identity}/${w.taskQueue}`} className="group">
                    <TableCell>
                      <span className="flex items-center gap-inline-xs">
                        <span role="img" aria-label={stale ? t(($) => $.workers.idle) : t(($) => $.workers.isPolling)} className={cn("size-icon-xs shrink-0 rounded-full", stale ? "bg-warning" : "bg-success")} />
                        <span className="font-mono text-code">{w.identity}</span>
                        {stale ? <Badge appearance="tint" variant="warning">{t(($) => $.workers.idleBadge)}</Badge> : null}
                        <CopyButton value={w.identity} what={t(($) => $.noun.workerIdentity)} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />
                      </span>
                    </TableCell>
                    <TableCell>
                      <LinkButton place={taskQueuePlace(namespace, w.taskQueue)} onOpen={(e) => go(taskQueuePlace(namespace, w.taskQueue), e)}>
                        {w.taskQueue}
                      </LinkButton>
                    </TableCell>
                    <TableCell>{pollsFor(w)}</TableCell>
                    <TableCell>{w.buildId || w.deploymentName ? <span className="font-mono text-code text-fg-muted" title={[w.deploymentName, w.buildId].filter(Boolean).join(" · ")}>{versionText(w.deploymentName, w.buildId)}</span> : <span className="text-fg-muted">—</span>}</TableCell>
                    <TableCell>{w.lastAccessTime ? <RelativeTime date={w.lastAccessTime} /> : <span className="text-fg-muted">—</span>}</TableCell>
                    <TableCell align="end" className="whitespace-nowrap" title={t(($) => $.workers.rateTitle)}>
                      {w.ratePerSecond > 0 ? t(($) => $.workers.perSecond, { rate: w.ratePerSecond < 10 ? formatDecimal(w.ratePerSecond, 1) : formatCount(w.ratePerSecond) }) : "—"}
                    </TableCell>
                  </TableRow>,
                ].filter(Boolean);
              })}
            </TableBody>
          </Table>
        ) : null}
        {out !== null ? (
          <PageFooter>
            <span>
              {t(($) => $.workers.footer)}
              {out.truncated ? ` ${t(($) => $.workers.truncated)}` : ""}
              {out.truncated && sort.active ? ` ${t(($) => $.table.sortedLoadedOnly, { ns: "common" })}` : ""}
              {failed.length > 0 ? ` ${t(($) => $.workers.failed, { queues: failed.map((q) => `${q.name} (${q.error})`).join(", ") })}` : ""}
            </span>
          </PageFooter>
        ) : null}
      </PageRegion>
    </Page>
  );
}
