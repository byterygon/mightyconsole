// The lists of the performance view (PerfTab.tsx): sessions, who blocks whom and locks, the
// statements that cost most, tables and indexes, replicas and commands in progress. What PostgreSQL
// hides from the connection's user is said to be hidden, with its own words. What acts on the server,
// Cancel query and Terminate session, is in SignalDialog.tsx.
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton, gutterTable, LinkButton, PageBar, PageFooter, PageRegion } from "@/app/page";
import { EmptyPart } from "@/app/states";
import { columnWidths, type SortTab, useTableSort } from "@/app/table-prefs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { EmptyState, EmptyStateActions, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { InfoHint } from "@/components/ui/info-hint";
import { Meter } from "@/components/ui/meter";
import { SearchInput } from "@/components/ui/search-input";
import { Select, SelectItem } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableVirtualBody } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { DbPerfActivity, DbPerfIndex, DbPerfIndexes, DbPerfLock, DbPerfLocks, DbPerfProgress, DbPerfReplication, DbPerfSession, DbPerfStatement, DbPerfStatements, DbPerfStatementSort, DbPerfTable, DbPerfTables } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { cn } from "@/lib/cn";
import { List, Search, Warning } from "@/lib/icons";
import { type ActivityView, blockingTree, type BlockNode, hitRatio, indexShare, mostlyScanned, type PerfParams, sizeText, STATEMENT_SORTS } from "./perf";
import { SessionMenu, type Signal, SignalDialog, type SignalTarget } from "./SignalDialog";

/** What PostgreSQL itself writes in place of a query it hides. */
const HIDDEN = "<insufficient privilege>";

interface ListProps {
  params: PerfParams;
  set(patch: Partial<PerfParams>): void;
  place: SortTab;
  /** The connection's database user. */
  user: string;
  /** The read failed and its error is shown: no skeleton under it. */
  failed: boolean;
}

/** Skeletons in the region's own shape, after 300 ms (guidelines §4.10). */
export function PerfLoading({ children }: { children: ReactNode }) {
  const { t } = useTranslation("db");
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setShown(true), 300);
    return () => clearTimeout(id);
  }, []);
  return (
    <div role="status" aria-busy="true" aria-label={t(($) => $.perf.loading)}>
      {shown ? children : null}
    </div>
  );
}

function Loading({ failed }: { failed: boolean }) {
  if (failed) return null;
  return (
    <PerfLoading>
      <div className="flex flex-col gap-stack-md p-inset-lg">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} variant="text" />
        ))}
      </div>
    </PerfLoading>
  );
}

/** Text in a cell, whole in its title. */
const Text = ({ text, mono = false, narrow = false }: { text: string | undefined; mono?: boolean; narrow?: boolean }) => (
  <TableCell className={cn(mono && "font-mono", narrow && "max-w-field")} title={text}>
    {text === undefined || text === "" ? "—" : text}
  </TableCell>
);

function useHiddenWords(user: string): string {
  const { t } = useTranslation("db");
  return t(($) => $.perf.hiddenWhy, { user });
}

/** The muted words in place of a value the login may not see. */
function HiddenCell({ why }: { why: string }) {
  return (
    <TableCell className="text-fg-muted" title={why}>
      <span lang="en">{HIDDEN}</span>
    </TableCell>
  );
}

/** A value of a row whose login may not see it. */
function HiddenValue({ align }: { align?: "end" }) {
  const { t } = useTranslation("db");
  return (
    <TableCell className="text-fg-muted" {...(align ? { align } : {})}>
      {t(($) => $.perf.hidden)}
    </TableCell>
  );
}

/** Beside the count when something is hidden: why, for the keyboard too. */
function HiddenHint({ user }: { user: string }) {
  const { t } = useTranslation("db");
  return <InfoHint label={t(($) => $.perf.hiddenAbout)}>{useHiddenWords(user)}</InfoHint>;
}

/** An empty list: nothing there, or nothing that matches the search. */
function NoRows({ none, search, onClear }: { none: string; search: string; onClear(): void }) {
  const { t } = useTranslation("db");
  if (search === "") return <EmptyPart icon={List} title={none} className="px-inset-lg" />;
  return (
    <EmptyPart icon={Search} title={t(($) => $.perf.noMatch, { search })} className="px-inset-lg">
      <Button size="small" appearance="secondary" onClick={onClear}>
        {t(($) => $.perf.clearSearch)}
      </Button>
    </EmptyPart>
  );
}

const matches = (search: string, ...fields: (string | number | undefined)[]): boolean => {
  const wanted = search.trim().toLowerCase();
  return wanted === "" || fields.some((x) => x !== undefined && String(x).toLowerCase().includes(wanted));
};

const userApp = (s: DbPerfSession): string => [s.user, s.application].filter(Boolean).join(" · ") || "—";
const waitOf = (s: DbPerfSession): string => [s.waitType, s.waitEvent].filter(Boolean).join(" · ") || "—";
/** The server's clock can be a moment behind a session's own start. */
const age = (ms: number | undefined): number | undefined => (ms === undefined ? undefined : Math.max(0, ms));

/** One statement or session in full; it keeps what was opened while the list goes on. */
function Details({ title, lead, facts, query, hiddenWhy, onClose }: { title: string; lead: string; facts: readonly (readonly [string, ReactNode])[]; query: string | undefined; hiddenWhy: string | null; onClose(): void }) {
  const { t } = useTranslation("db");
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()} side="right" size="md">
      <SheetContent>
        <SheetHeader>
          <SheetTitle className="truncate">{title}</SheetTitle>
          <SheetDescription>{lead}</SheetDescription>
        </SheetHeader>
        <SheetBody className="flex min-h-0 flex-col gap-stack-lg">
          <DescriptionList>
            {facts.map(([term, value]) => (
              <DescriptionListItem key={term}>
                <DescriptionListTerm>{term}</DescriptionListTerm>
                <DescriptionListDetails className="wrap-anywhere">{value ?? "—"}</DescriptionListDetails>
              </DescriptionListItem>
            ))}
          </DescriptionList>
          {hiddenWhy !== null ? <p className="text-body-1 text-fg-muted">{hiddenWhy}</p> : query !== undefined ? <CodeBlock code={query} language="sql" wrap title={t(($) => $.perf.query)} aria-label={t(($) => $.perf.query)} className="min-h-0 flex-1" /> : null}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

// ---- Activity ----

function SessionDetails({ session: s, user, onClose }: { session: DbPerfSession; user: string; onClose(): void }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const why = useHiddenWords(user);
  const none = s.hidden ? t(($) => $.perf.hidden) : "—";
  const time = (ms: number | undefined) => (ms === undefined ? none : f.duration(age(ms)!));
  return (
    <Details
      title={t(($) => $.perf.sessionN, { pid: s.pid })}
      lead={userApp(s)}
      facts={[
        [t(($) => $.perf.databaseName), s.database],
        [t(($) => $.perf.client), s.client ?? none],
        [t(($) => $.perf.kind), s.kind ?? none],
        [t(($) => $.perf.state), s.state ?? none],
        [t(($) => $.perf.wait), s.hidden ? none : waitOf(s)],
        [t(($) => $.perf.waitingFor), s.blockedBy.join(", ") || "—"],
        [t(($) => $.perf.duration), time(s.queryAgeMs)],
        [t(($) => $.perf.transactionAge), time(s.transactionAgeMs)],
      ]}
      query={s.query}
      hiddenWhy={s.hidden ? why : null}
      onClose={onClose}
    />
  );
}

function StateCell({ session: s }: { session: DbPerfSession }) {
  if (s.hidden) return <HiddenValue />;
  if (s.state === undefined) return <Text text={undefined} />;
  return (
    <TableCell title={s.state}>
      {/* PostgreSQL's own word for the state. */}
      <Badge variant={s.state === "active" ? "success" : s.state.startsWith("idle in transaction") ? "warning" : "neutral"}>
        <span lang="en">{s.state}</span>
      </Badge>
    </TableCell>
  );
}

interface RowActions {
  onOpen(s: DbPerfSession): void;
  target: SignalTarget;
  onSignal(signal: Signal): void;
}

/** The last column's head. */
function ActionsHead() {
  const { t } = useTranslation("db");
  return (
    <TableHead align="end" className="w-12" resizable={false}>
      <span className="sr-only">{t(($) => $.signal.actions)}</span>
    </TableHead>
  );
}

function Sessions({ list, place, user, onOpen, target, onSignal }: { list: readonly DbPerfSession[]; place: SortTab; user: string } & RowActions) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const why = useHiddenWords(user);
  const sort = useTableSort<DbPerfSession>(place, "sessions", { pid: (s) => s.pid, user: userApp, state: (s) => s.state, wait: (s) => s.waitType && waitOf(s), duration: (s) => s.queryAgeMs });
  const rows = sort.rows([...list]);
  return (
    <Table aria-label={t(($) => $.perf.sessions)} size="small" className={`min-h-0 flex-1 ${gutterTable}`} {...columnWidths("db.perf.sessions")}>
      <TableHeader>
        <TableRow>
          <TableHead className="w-24" {...sort.head("pid")}>PID</TableHead>
          <TableHead {...sort.head("user")}>{t(($) => $.perf.userApp)}</TableHead>
          <TableHead {...sort.head("state")}>{t(($) => $.perf.state)}</TableHead>
          <TableHead {...sort.head("wait")}>{t(($) => $.perf.wait)}</TableHead>
          <TableHead align="end" {...sort.head("duration")}>{t(($) => $.perf.duration)}</TableHead>
          <TableHead className="w-1/3">{t(($) => $.perf.query)}</TableHead>
          <ActionsHead />
        </TableRow>
      </TableHeader>
      <TableVirtualBody
        count={rows.length}
        renderRow={(i) => {
          const s = rows[i]!;
          return (
            <TableRow key={s.pid}>
              <TableCell>
                <LinkButton className="tabular-nums" aria-label={t(($) => $.perf.sessionN, { pid: s.pid })} onOpen={() => onOpen(s)}>
                  {s.pid}
                </LinkButton>
              </TableCell>
              <Text text={userApp(s)} narrow />
              <StateCell session={s} />
              {s.hidden ? <HiddenValue /> : <Text text={waitOf(s)} />}
              {s.hidden ? <HiddenValue align="end" /> : <TableCell align="end">{s.queryAgeMs === undefined || s.state === "idle" ? "—" : f.duration(age(s.queryAgeMs)!)}</TableCell>}
              {s.hidden ? <HiddenCell why={why} /> : <Text text={s.query} mono />}
              <TableCell align="end">
                <SessionMenu session={s} target={target} onOpen={onOpen} onSignal={onSignal} />
              </TableCell>
            </TableRow>
          );
        }}
      />
    </Table>
  );
}

function Blocking({ nodes, user, onOpen, target, onSignal }: { nodes: readonly BlockNode[]; user: string } & RowActions) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const why = useHiddenWords(user);
  const words = (n: BlockNode): string => {
    const s = n.session;
    const parts = [];
    if (n.depth > 0 || (s?.blockedBy.length ?? 0) > 0) parts.push(s?.waitMs === undefined ? t(($) => $.perf.waits) : t(($) => $.perf.waitsFor, { time: f.duration(age(s.waitMs)!) }));
    if (n.blocks > 0) parts.push(t(($) => $.perf.blocks, { n: f.count(n.blocks) }));
    if (parts.length === 0 && s?.transactionAgeMs !== undefined) return t(($) => $.perf.holdsOpen, { time: f.duration(age(s.transactionAgeMs)!) });
    return parts.join(" · ");
  };
  return (
    <Table aria-label={t(($) => $.perf.blocking)} size="small" className={`min-h-0 flex-1 ${gutterTable}`} {...columnWidths("db.perf.blocking")}>
      <TableHeader>
        <TableRow>
          <TableHead>{t(($) => $.perf.session)}</TableHead>
          <TableHead>{t(($) => $.perf.userApp)}</TableHead>
          <TableHead>{t(($) => $.perf.wait)}</TableHead>
          <TableHead>{t(($) => $.perf.waiting)}</TableHead>
          <TableHead className="w-1/3">{t(($) => $.perf.query)}</TableHead>
          <ActionsHead />
        </TableRow>
      </TableHeader>
      <TableVirtualBody
        count={nodes.length}
        renderRow={(i) => {
          const n = nodes[i]!;
          const s = n.session;
          return (
            <TableRow key={n.pid}>
              <TableCell title={n.pid === 0 ? t(($) => $.perf.preparedHint) : undefined}>
                {/* Deeper than this the indent would push the PID out of its column. */}
                <span className="inline-flex max-w-full items-center gap-inline-xs" style={{ paddingInlineStart: `calc(${Math.min(n.depth, 6)} * var(--by-space-inline-lg))` }}>
                  {n.depth > 0 ? (
                    <>
                      <span aria-hidden="true">└</span>
                      <span className="sr-only">{t(($) => $.perf.level, { n: n.depth + 1 })}</span>
                    </>
                  ) : null}
                  {s ? (
                    <LinkButton className="tabular-nums" aria-label={t(($) => $.perf.sessionN, { pid: n.pid })} onOpen={() => onOpen(s)}>
                      {n.pid}
                    </LinkButton>
                  ) : (
                    <span className="truncate">{n.pid === 0 ? t(($) => $.perf.prepared) : n.pid}</span>
                  )}
                </span>
              </TableCell>
              <Text text={s && userApp(s)} narrow />
              {s?.hidden ? <HiddenValue /> : <Text text={s && waitOf(s)} />}
              <Text text={words(n)} narrow />
              {s?.hidden ? <HiddenCell why={why} /> : <Text text={s?.query} mono />}
              <TableCell align="end">{s ? <SessionMenu session={s} target={target} onOpen={onOpen} onSignal={onSignal} /> : null}</TableCell>
            </TableRow>
          );
        }}
      />
    </Table>
  );
}

function Locks({ list, place }: { list: readonly DbPerfLock[]; place: SortTab }) {
  const { t } = useTranslation("db");
  const object = (l: DbPerfLock) => l.object ?? (l.otherDatabase !== undefined ? t(($) => $.perf.inDatabase, { name: l.otherDatabase }) : undefined);
  const sort = useTableSort<DbPerfLock>(place, "locks", { pid: (l) => l.pid, type: (l) => l.type, object, mode: (l) => l.mode, granted: (l) => l.granted });
  const rows = sort.rows([...list]);
  return (
    <Table aria-label={t(($) => $.perf.locks)} size="small" className={`min-h-0 flex-1 ${gutterTable}`} {...columnWidths("db.perf.locks")}>
      <TableHeader>
        <TableRow>
          <TableHead {...sort.head("pid")}>{t(($) => $.perf.session)}</TableHead>
          <TableHead {...sort.head("type")}>{t(($) => $.perf.lock)}</TableHead>
          <TableHead className="w-1/3" {...sort.head("object")}>{t(($) => $.perf.object)}</TableHead>
          <TableHead {...sort.head("mode")}>{t(($) => $.perf.mode)}</TableHead>
          <TableHead {...sort.head("granted")}>{t(($) => $.perf.granted)}</TableHead>
          <TableHead>{t(($) => $.perf.waitingFor)}</TableHead>
        </TableRow>
      </TableHeader>
      <TableVirtualBody
        count={rows.length}
        renderRow={(i) => {
          const l = rows[i]!;
          return (
            <TableRow key={i}>
              <TableCell className="tabular-nums" title={l.pid === undefined ? t(($) => $.perf.preparedHint) : undefined}>
                {l.pid ?? t(($) => $.perf.prepared)}
              </TableCell>
              <Text text={l.type} mono />
              <Text text={object(l)} mono={l.object !== undefined} />
              <Text text={l.mode} mono />
              <TableCell>{l.granted ? t(($) => $.perf.yes) : <Badge variant="warning">{t(($) => $.perf.waiting)}</Badge>}</TableCell>
              <Text text={l.blockedBy.map((p) => (p === 0 ? t(($) => $.perf.prepared) : p)).join(", ")} />
            </TableRow>
          );
        }}
      />
    </Table>
  );
}

export function Activity({ params, set, place, user, failed, activity, locks, target, onSignalled }: ListProps & { activity: DbPerfActivity | undefined; locks: DbPerfLocks | undefined; target: SignalTarget; onSignalled(): void }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const [search, setSearch] = useState("");
  const [opened, setOpened] = useState<DbPerfSession | null>(null);
  // The session as it was in the list when it was chosen: that one is signalled, or none.
  const [signal, setSignal] = useState<Signal | null>(null);
  const actions = { onOpen: setOpened, target, onSignal: setSignal };
  const show = params.activity;
  const tree = useMemo(() => blockingTree(activity?.sessions ?? []), [activity]);
  const ofSession = (s: DbPerfSession | undefined) => s !== undefined && matches(search, s.pid, s.user, s.application, s.database, s.state, s.waitType, s.waitEvent, s.query);
  const sessions = (activity?.sessions ?? []).filter(ofSession);
  // The tree is short, and a row without the ones above it says nothing: it is not searched.
  const shownLocks = (locks?.locks ?? []).filter((l) => matches(search, l.pid, l.type, l.object, l.otherDatabase, l.mode));
  const data = show === "locks" ? locks : activity;
  const listed = show === "locks" ? (locks?.locks.length ?? 0) : (activity?.sessions.length ?? 0);
  const hidden = show !== "locks" && activity?.sessions.some((s) => s.hidden);
  const none = <NoRows none={show === "locks" ? t(($) => $.perf.noLocks) : t(($) => $.perf.noSessions)} search={search} onClear={() => setSearch("")} />;
  return (
    <>
      <PageBar aria-label={t(($) => $.perf.activity)}>
        <ToggleGroup aria-label={t(($) => $.perf.show)} size="small" value={[show]} onValueChange={(v) => v[0] && set({ activity: v[0] as ActivityView })}>
          <ToggleGroupItem value="sessions">{t(($) => $.perf.sessions)}</ToggleGroupItem>
          <ToggleGroupItem value="blocking">{t(($) => $.perf.blocking)}</ToggleGroupItem>
          <ToggleGroupItem value="locks">{t(($) => $.perf.locks)}</ToggleGroupItem>
        </ToggleGroup>
        {show === "blocking" ? null : <SearchInput size="small" className="w-panel-xs" aria-label={t(($) => $.perf.search)} placeholder={t(($) => $.perf.search)} value={search} onValueChange={setSearch} />}
        <span className="flex-1" />
        {data ? (
          <span className="flex items-center gap-inline-xs text-body-1 text-fg-muted">
            {show === "locks" ? t(($) => $.perf.locksN, { count: data.total, n: f.count(data.total) }) : t(($) => $.perf.sessionsN, { count: data.total, n: f.count(data.total), active: f.count(activity?.active ?? 0) })}
            {hidden ? <HiddenHint user={user} /> : null}
          </span>
        ) : null}
      </PageBar>
      <PageRegion>
        {!data ? (
          <Loading failed={failed} />
        ) : show === "locks" ? (
          shownLocks.length > 0 ? <Locks list={shownLocks} place={place} /> : none
        ) : show === "blocking" ? (
          tree.length > 0 ? <Blocking nodes={tree} user={user} {...actions} /> : <EmptyPart icon={List} title={t(($) => $.perf.noBlocking)} className="px-inset-lg" />
        ) : sessions.length > 0 ? (
          <Sessions list={sessions} place={place} user={user} {...actions} />
        ) : (
          none
        )}
      </PageRegion>
      {data && listed < data.total ? <PageFooter>{t(($) => $.perf.firstOf, { n: f.count(listed), total: f.count(data.total) })}</PageFooter> : show === "blocking" && data ? <PageFooter>{t(($) => $.perf.blockingFrom)}</PageFooter> : null}
      {opened ? <SessionDetails session={opened} user={user} onClose={() => setOpened(null)} /> : null}
      {signal ? <SignalDialog signal={signal} target={target} user={user} onClose={() => setSignal(null)} onSettled={onSignalled} /> : null}
    </>
  );
}

// ---- Top statements ----

/** What an administrator runs; the database's name is not in it, so nothing has to be quoted. */
const STEPS = `# postgresql.conf: add it to the libraries that are there, then restart PostgreSQL
shared_preload_libraries = 'pg_stat_statements'

-- then, in the database
CREATE EXTENSION pg_stat_statements;
`;

function NoStatements({ data }: { data: DbPerfStatements }) {
  const { t } = useTranslation("db");
  const missing = data.status === "notInstalled";
  return (
    <EmptyState className="flex-1" data-testid="perf-no-statements">
      <EmptyStateIcon>
        <Icon icon={List} />
      </EmptyStateIcon>
      <EmptyStateTitle>{missing ? t(($) => $.perf.notInstalled, { database: data.database }) : t(($) => $.perf.notLoaded)}</EmptyStateTitle>
      <EmptyStateDescription>{missing ? t(($) => $.perf.installHint) : t(($) => $.perf.loadHint)}</EmptyStateDescription>
      <EmptyStateActions>
        <CopyButton labelled value={STEPS} what={t(($) => $.perf.steps)} />
      </EmptyStateActions>
    </EmptyState>
  );
}

export function Statements({ params, set, user, failed, data }: ListProps & { data: DbPerfStatements | undefined }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const why = useHiddenWords(user);
  const [search, setSearch] = useState("");
  const [opened, setOpened] = useState<DbPerfStatement | null>(null);
  if (!data) return <Loading failed={failed} />;
  if (data.status !== "ready") return <NoStatements data={data} />;
  const order: Record<DbPerfStatementSort, string> = {
    totalTime: t(($) => $.perf.totalTime),
    meanTime: t(($) => $.perf.meanTime),
    calls: t(($) => $.perf.calls),
    rows: t(($) => $.perf.rowsHead),
    blocksHit: t(($) => $.perf.blocksHit),
    blocksRead: t(($) => $.perf.blocksRead),
  };
  // Under a second, the digits matter; over it, the unit does.
  const time = (ms: number) => (ms < 1000 ? f.milliseconds(ms) : f.duration(ms));
  const hits = (s: DbPerfStatement) => {
    const ratio = hitRatio(s.blocksHit, s.blocksRead);
    return ratio === null ? "—" : f.percent(ratio, 1);
  };
  const rows = data.statements.filter((s) => matches(search, s.query, s.user));
  const name = (s: DbPerfStatement) => s.query?.replace(/\s+/g, " ").trim() ?? (s.hidden ? HIDDEN : t(($) => $.perf.noText));
  const whyNot = (s: DbPerfStatement) => (s.hidden ? why : s.query === undefined ? t(($) => $.perf.noTextWhy) : null);
  return (
    <>
      <PageBar aria-label={t(($) => $.perf.statements)}>
        <SearchInput size="small" className="w-panel-xs" aria-label={t(($) => $.perf.searchStatements)} placeholder={t(($) => $.perf.searchStatements)} value={search} onValueChange={setSearch} />
        <Select<DbPerfStatementSort> size="small" className="w-field" aria-label={t(($) => $.perf.sort)} items={STATEMENT_SORTS.map((value) => ({ value, label: order[value] }))} value={params.order} onValueChange={(v) => v !== null && set({ order: v })}>
          {STATEMENT_SORTS.map((value) => (
            <SelectItem key={value} value={value}>
              {order[value]}
            </SelectItem>
          ))}
        </Select>
        <span className="flex-1" />
        <span className="flex items-center gap-inline-xs text-body-1 text-fg-muted">
          {data.resetMs !== undefined ? t(($) => $.perf.sinceReset, { time: f.dateTime(new Date(data.resetMs)) }) : null}
          {data.statements.some((s) => s.hidden) ? <HiddenHint user={user} /> : null}
        </span>
      </PageBar>
      <PageRegion>
        {rows.length === 0 ? (
          <NoRows none={t(($) => $.perf.noStatements)} search={search} onClear={() => setSearch("")} />
        ) : (
          <Table aria-label={t(($) => $.perf.statements)} size="small" className={`min-h-0 flex-1 ${gutterTable}`} {...columnWidths("db.perf.statements")}>
            <TableHeader>
              <TableRow>
                <TableHead className="w-2/5">{t(($) => $.perf.statement)}</TableHead>
                <TableHead align="end">{order.calls}</TableHead>
                <TableHead align="end">{order.totalTime}</TableHead>
                <TableHead align="end">{order.meanTime}</TableHead>
                <TableHead align="end">{order.rows}</TableHead>
                <TableHead align="end">{t(($) => $.perf.hitRatio)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableVirtualBody
              count={rows.length}
              renderRow={(i) => {
                const s = rows[i]!;
                return (
                  <TableRow key={i}>
                    <TableCell>
                      <LinkButton className={whyNot(s) === null ? "font-mono" : undefined} title={whyNot(s) ?? s.query} onOpen={() => setOpened(s)}>
                        {name(s)}
                      </LinkButton>
                    </TableCell>
                    <TableCell align="end">{f.count(s.calls)}</TableCell>
                    <TableCell align="end" title={f.milliseconds(s.totalMs)}>
                      {time(s.totalMs)}
                    </TableCell>
                    <TableCell align="end" title={f.milliseconds(s.meanMs)}>
                      {time(s.meanMs)}
                    </TableCell>
                    <TableCell align="end">{f.count(s.rows)}</TableCell>
                    <TableCell align="end">{hits(s)}</TableCell>
                  </TableRow>
                );
              }}
            />
          </Table>
        )}
      </PageRegion>
      {data.statements.length < data.total ? <PageFooter>{t(($) => $.perf.firstOf, { n: f.count(data.statements.length), total: f.count(data.total) })}</PageFooter> : null}
      {opened ? (
        <Details
          title={t(($) => $.perf.statement)}
          lead={t(($) => $.perf.database, { name: data.database })}
          facts={[
            [t(($) => $.perf.user), opened.user],
            [order.calls, f.count(opened.calls)],
            [order.totalTime, f.milliseconds(opened.totalMs)],
            [order.meanTime, f.milliseconds(opened.meanMs)],
            [order.rows, f.count(opened.rows)],
            [order.blocksHit, f.count(opened.blocksHit)],
            [order.blocksRead, f.count(opened.blocksRead)],
          ]}
          query={opened.query}
          hiddenWhy={whyNot(opened)}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </>
  );
}

// ---- Tables and indexes ----

/** How long ago, with the time in its title. */
function Ago({ ms }: { ms: number | undefined }) {
  const f = useFormat();
  if (ms === undefined) return <Text text={undefined} />;
  const at = new Date(ms);
  return <TableCell title={f.dateTime(at)}>{f.relative(at)}</TableCell>;
}

function Size({ bytes }: { bytes: number | undefined }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  return bytes === undefined ? (
    <TableCell align="end" className="text-fg-muted" title={t(($) => $.perf.lockedHint)}>
      {t(($) => $.perf.locked)}
    </TableCell>
  ) : (
    <TableCell align="end">{sizeText(f, bytes)}</TableCell>
  );
}

function TableRows({ data, place }: { data: DbPerfTables; place: SortTab }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const sort = useTableSort<DbPerfTable>(place, "tables", { name: (x) => `${x.schema}.${x.name}`, size: (x) => x.sizeBytes, reads: indexShare, dead: (x) => x.deadRows, vacuum: (x) => x.vacuumedMs, analyze: (x) => x.analyzedMs, bloat: (x) => x.bloat });
  const rows = sort.rows(data.tables);
  return (
    <Table aria-label={t(($) => $.tree.tables)} size="small" className={`min-h-0 flex-1 ${gutterTable}`} {...columnWidths("db.perf.tables")}>
      <TableHeader>
        <TableRow>
          <TableHead className="w-1/4" {...sort.head("name")}>{t(($) => $.perf.table)}</TableHead>
          <TableHead align="end" {...sort.head("size")}>{t(($) => $.perf.sizeHead)}</TableHead>
          <TableHead align="end" title={t(($) => $.perf.readsHint)} {...sort.head("reads")}>{t(($) => $.perf.reads)}</TableHead>
          <TableHead align="end" {...sort.head("dead")}>{t(($) => $.perf.deadRows)}</TableHead>
          <TableHead {...sort.head("vacuum")}>{t(($) => $.perf.lastVacuum)}</TableHead>
          <TableHead {...sort.head("analyze")}>{t(($) => $.perf.lastAnalyze)}</TableHead>
          <TableHead align="end" {...sort.head("bloat")}>{t(($) => $.perf.bloat)}</TableHead>
        </TableRow>
      </TableHeader>
      <TableVirtualBody
        count={rows.length}
        renderRow={(i) => {
          const x = rows[i]!;
          const share = indexShare(x);
          return (
            <TableRow key={`${x.schema}.${x.name}`}>
              <Text text={`${x.schema}.${x.name}`} mono />
              <Size bytes={x.sizeBytes} />
              <TableCell align="end" className={mostlyScanned(x) ? "text-warning-fg" : ""} title={t(($) => $.perf.scans, { index: f.count(x.indexScans), sequential: f.count(x.sequentialScans) })}>
                {share === null ? "—" : t(($) => $.perf.indexShare, { share: f.percent(share) })}
              </TableCell>
              <TableCell align="end">{f.count(x.deadRows)}</TableCell>
              <Ago ms={x.vacuumedMs} />
              <Ago ms={x.analyzedMs} />
              {x.bloatHidden ? (
                <TableCell align="end" className="text-fg-muted" title={t(($) => $.perf.bloatHidden)}>
                  {t(($) => $.perf.hidden)}
                </TableCell>
              ) : (
                <TableCell align="end">{x.bloat === undefined ? "—" : f.percent(x.bloat)}</TableCell>
              )}
            </TableRow>
          );
        }}
      />
    </Table>
  );
}

function IndexRows({ data, place }: { data: DbPerfIndexes; place: SortTab }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  // Only PostgreSQL 16 and later say when.
  const dated = data.indexes.some((x) => x.lastUsedMs !== undefined);
  const sort = useTableSort<DbPerfIndex>(place, "indexes", { name: (x) => `${x.schema}.${x.name}`, table: (x) => x.table, size: (x) => x.sizeBytes, scans: (x) => x.scans, used: (x) => x.lastUsedMs });
  const rows = sort.rows(data.indexes);
  return (
    <Table key={String(dated)} aria-label={t(($) => $.perf.indexes)} size="small" className={`min-h-0 flex-1 ${gutterTable}`} {...columnWidths(dated ? "db.perf.indexes.dated" : "db.perf.indexes")}>
      <TableHeader>
        <TableRow>
          <TableHead className="w-1/3" {...sort.head("name")}>{t(($) => $.compare.index)}</TableHead>
          <TableHead {...sort.head("table")}>{t(($) => $.perf.table)}</TableHead>
          <TableHead align="end" {...sort.head("size")}>{t(($) => $.perf.sizeHead)}</TableHead>
          <TableHead align="end" {...sort.head("scans")}>{t(($) => $.perf.scansHead)}</TableHead>
          {dated ? <TableHead {...sort.head("used")}>{t(($) => $.perf.lastUsed)}</TableHead> : null}
          <TableHead>{t(($) => $.perf.note)}</TableHead>
        </TableRow>
      </TableHeader>
      <TableVirtualBody
        count={rows.length}
        renderRow={(i) => {
          const x = rows[i]!;
          return (
            <TableRow key={`${x.schema}.${x.name}`}>
              <Text text={`${x.schema}.${x.name}`} mono />
              <Text text={x.table} mono />
              <Size bytes={x.sizeBytes} />
              <TableCell align="end">{f.count(x.scans)}</TableCell>
              {dated ? <Ago ms={x.lastUsedMs} /> : null}
              <TableCell>
                {!x.valid ? (
                  <Badge variant="danger" title={t(($) => $.perf.notValidHint)}>
                    {t(($) => $.perf.notValid)}
                  </Badge>
                ) : x.scans === 0 && !x.unique ? (
                  <Badge variant="warning">{t(($) => $.perf.notUsed)}</Badge>
                ) : (
                  "—"
                )}
              </TableCell>
            </TableRow>
          );
        }}
      />
    </Table>
  );
}

export function Relations({ params, set, place, failed, tables, indexes }: ListProps & { tables: DbPerfTables | undefined; indexes: DbPerfIndexes | undefined }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const show = params.relations;
  const data = show === "tables" ? tables : indexes;
  const listed = show === "tables" ? (tables?.tables.length ?? 0) : (indexes?.indexes.length ?? 0);
  const scanned = show === "tables" ? tables?.tables.find(mostlyScanned) : undefined;
  const cut = data !== undefined && listed < data.total;
  return (
    <>
      <PageBar aria-label={t(($) => $.perf.tables)}>
        <ToggleGroup aria-label={t(($) => $.perf.show)} size="small" value={[show]} onValueChange={(v) => v[0] && set({ relations: v[0] as PerfParams["relations"] })}>
          <ToggleGroupItem value="tables">{t(($) => $.tree.tables)}</ToggleGroupItem>
          <ToggleGroupItem value="indexes">{t(($) => $.perf.indexes)}</ToggleGroupItem>
        </ToggleGroup>
        <span className="flex-1" />
        <span className="text-body-1 text-fg-muted">
          {show === "tables" ? t(($) => $.perf.bloatHint) : indexes ? (indexes.resetMs !== undefined ? t(($) => $.perf.sinceReset, { time: f.dateTime(new Date(indexes.resetMs)) }) : t(($) => $.perf.sinceStart)) : null}
        </span>
      </PageBar>
      <PageRegion>
        {!data ? (
          <Loading failed={failed} />
        ) : listed === 0 ? (
          <EmptyPart icon={List} title={show === "tables" ? t(($) => $.perf.noTables) : t(($) => $.perf.noIndexes)} className="px-inset-lg" />
        ) : show === "tables" ? (
          <TableRows data={tables!} place={place} />
        ) : (
          <IndexRows data={indexes!} place={place} />
        )}
      </PageRegion>
      {scanned || cut ? (
        <PageFooter>
          {scanned ? (
            <span className="flex min-w-0 flex-1 items-center gap-inline-xs">
              <Icon icon={Warning} size="xs" tone="warning" /> {t(($) => $.perf.scanned, { table: `${scanned.schema}.${scanned.name}`, share: f.percent(1 - (indexShare(scanned) ?? 0)) })}
            </span>
          ) : (
            <span className="flex-1" />
          )}
          {cut ? <span>{t(($) => $.perf.largestOf, { n: f.count(listed), total: f.count(data.total) })}</span> : null}
        </PageFooter>
      ) : null}
    </>
  );
}

// ---- Replication and progress ----

export function Running({ data, user, failed }: { data: { replication: DbPerfReplication; progress: DbPerfProgress } | undefined; user: string; failed: boolean }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const why = useHiddenWords(user);
  if (!data) return <Loading failed={failed} />;
  const { replicas, inRecovery } = data.replication;
  const { tasks } = data.progress;
  const heading = (text: string, hidden: boolean) => (
    <h3 className="flex items-center gap-inline-xs px-inset-lg text-body-1-strong text-fg">
      {text}
      {hidden ? <HiddenHint user={user} /> : null}
    </h3>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-stack-xl overflow-y-auto py-stack-md">
      <section className="flex flex-col gap-stack-sm">
        {heading(t(($) => $.perf.replicas), replicas.some((r) => r.hidden))}
        {inRecovery ? <p className="px-inset-lg text-body-1 text-fg-muted">{t(($) => $.perf.isReplica)}</p> : null}
        {replicas.length === 0 ? (
          <p className="px-inset-lg text-body-1 text-fg-muted">{t(($) => $.perf.noReplicas)}</p>
        ) : (
          <Table aria-label={t(($) => $.perf.replicas)} size="small" className={gutterTable} {...columnWidths("db.perf.replicas")}>
            <TableHeader>
              <TableRow>
                <TableHead className="w-1/4">{t(($) => $.perf.application)}</TableHead>
                <TableHead>{t(($) => $.perf.client)}</TableHead>
                <TableHead>{t(($) => $.perf.state)}</TableHead>
                <TableHead align="end">{t(($) => $.perf.unsent)}</TableHead>
                <TableHead align="end">{t(($) => $.perf.lag)}</TableHead>
                <TableHead>{t(($) => $.perf.mode)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {replicas.map((r) => (
                <TableRow key={r.pid}>
                  <Text text={r.application || String(r.pid)} />
                  <Text text={r.client} mono />
                  {r.hidden ? <HiddenCell why={why} /> : <Text text={r.state} />}
                  {r.hidden ? <HiddenValue align="end" /> : <TableCell align="end">{r.unsentBytes === undefined ? "—" : sizeText(f, Math.max(0, r.unsentBytes))}</TableCell>}
                  {r.hidden ? <HiddenValue align="end" /> : <TableCell align="end">{r.replayLagMs === undefined ? "—" : f.duration(age(r.replayLagMs)!)}</TableCell>}
                  {r.hidden ? <HiddenValue /> : <Text text={r.mode} />}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
      <section className="flex flex-col gap-stack-sm">
        {heading(t(($) => $.perf.inProgress), tasks.some((x) => x.hidden))}
        {tasks.length === 0 ? (
          <p className="px-inset-lg text-body-1 text-fg-muted">{t(($) => $.perf.noTasks)}</p>
        ) : (
          <Table aria-label={t(($) => $.perf.inProgress)} size="small" className={gutterTable} {...columnWidths("db.perf.progress")}>
            <TableHeader>
              <TableRow>
                <TableHead className="w-24">PID</TableHead>
                <TableHead>{t(($) => $.perf.command)}</TableHead>
                <TableHead>{t(($) => $.perf.object)}</TableHead>
                <TableHead>{t(($) => $.perf.phase)}</TableHead>
                <TableHead>{t(($) => $.perf.progress)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map((x) => (
                <TableRow key={`${x.pid} ${x.command ?? ""}`}>
                  <TableCell className="tabular-nums">{x.pid}</TableCell>
                  {x.hidden ? <HiddenCell why={why} /> : <Text text={x.command} mono />}
                  <Text text={x.object ?? x.database} mono />
                  {x.hidden ? <HiddenValue /> : <Text text={x.phase} />}
                  <TableCell>
                    {x.done === undefined ? (
                      x.hidden ? t(($) => $.perf.hidden) : "—"
                    ) : (
                      <span className="flex items-center gap-inline-sm">
                        <Meter size="small" className="flex-1" aria-label={t(($) => $.perf.progressOf, { pid: x.pid })} value={x.done * 100} />
                        <span className="w-control-lg text-end tabular-nums">{f.percent(x.done)}</span>
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
