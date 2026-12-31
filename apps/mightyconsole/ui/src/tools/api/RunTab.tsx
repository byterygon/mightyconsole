// A run (DOC-39 §5.2, §5.3; mockup u-running to u-more): its state, five numbers and a row for each
// request of each repeat, the newest first; one opens beside the table. It can be left and found
// again under Runs.
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useGateFor } from "@/app/access-ui";
import { LinkButton, Page, PageFooter, PageHeader, gutterTable } from "@/app/page";
import { SidePane } from "@/app/side-pane";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows, NoMatch } from "@/app/states";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { useActiveClock } from "@/app/while-active";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Progress } from "@/components/ui/progress";
import { RelativeTime } from "@/components/ui/relative-time";
import { Stat, StatLabel, StatValue } from "@/components/ui/stat";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableVirtualBody } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ApiRun, ApiRunFormat, ApiRunOutcome, ApiRunRow } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { cn } from "@/lib/cn";
import { ArrowClockwise, ArrowExport, Delete, FolderOpen, MoreHorizontal, Play, Stop } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { saveBytes } from "./ImportExport";
import { EnvName, placeOf } from "./page-parts";
import { environmentsOf } from "./profile";
import { ContractResult } from "./ContractResult";
import { ContractSheet } from "./ContractSheet";
import { RunDetail } from "./RunDetail";
import { RunSheet } from "./RunSheet";
import { type Again, type RunPreset, again, clock, failedAgain, openRun, readExport, reads, startContract, startRun, titleOfRun, useRun, wordOf } from "./runs";
import { NotSent, useRunStops } from "./SendStops";
import { vaultWhy } from "./VaultDialogs";
import { toneOf } from "./send";
import { useApiState } from "./state";
import { Method, openFolder } from "./tree";

type Shown = ApiRunOutcome | "all";
const VIRTUAL_FROM = 200;
const TONES = { passed: "success", failed: "danger", skipped: "neutral" } as const;
const TYPES: Record<ApiRunFormat, string> = { json: "application/json", junit: "application/xml", html: "text/html" };
const STATUS_TEXT = { success: "text-success-fg", info: "text-info-fg", warning: "text-warning-fg", danger: "text-danger-fg" } as const;

export function RunTab(props: TabProps) {
  const { profile, connId, client, tab, navigate, openTab, note, active } = props;
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const { items } = useApiState(connId);
  const runId = String(tab.params["run"] ?? "");
  const { run, rows, whole, error } = useRun(client, connId, runId, active);
  const writeRefused = useGateFor("api.runs.startWrite", t(($) => $.send.refusal), profile);
  const [shown, setShown] = useState<Shown | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [asking, setAsking] = useState<RunPreset | null>(null);
  const [askingContract, setAskingContract] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState<"again" | "failed" | "stop" | "delete" | null>(null);
  const [failure, setFailure] = useState<DescribedError | null>(null);
  const stops = useRunStops(connId, profile, run?.settings.environment);
  const going = run?.state === "running";
  const now = useActiveClock(active, going);
  useEffect(() => {
    setShown(null);
    setPicked(null);
    setAskingContract(false);
    setFailure(null);
  }, [runId]);
  // A run with failures opens on them; one that is watched stays as the person has it.
  useEffect(() => {
    if (run && shown === null) setShown(run.state !== "running" && run.failed > 0 ? "failed" : "all");
  }, [run, shown]);
  const sort = useTableSort<ApiRunRow>({ tab, navigate }, "run", {
    request: (r) => r.name,
    result: (r) => r.outcome,
    repeat: (r) => r.iteration,
    status: (r) => r.status,
    time: (r) => r.totalMs,
  });
  const list = useMemo(
    () => sort.rows(rows.filter((r) => shown === null || shown === "all" || r.outcome === shown).reverse()),
    [rows, shown, sort.order], // eslint-disable-line react-hooks/exhaustive-deps
  );
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const toRuns = () => navigate?.(placeOf("api.runs"));
  if (!run) {
    if (error?.code === "NotFound")
      return (
        <EmptyPart icon={Play} title={t(($) => $.run.gone)} className="p-inset-lg">
          <Button appearance="secondary" onClick={toRuns}>
            {t(($) => $.run.back)}
          </Button>
        </EmptyPart>
      );
    return error ? <ErrorState error={error} /> : <LoadingRows label={t(($) => $.run.reading)} />;
  }

  const { settings } = run;
  const name = settings.name;
  const envs = environmentsOf(profile.fields);
  const { contract } = run;
  const { word, tone } = wordOf(run, rows);
  const words: Record<ApiRunOutcome, string> = { passed: t(($) => $.tests.passed), failed: t(($) => $.tests.failed), skipped: t(($) => $.tests.skipped) };
  // The endpoints a contract run left out are rows of it from the start.
  const leftOut = contract ? rows.filter((r) => r.leftOut).length : 0;
  const done = Math.max(0, run.passed + run.failed + run.skipped - leftOut);
  const total = contract ? contract.endpoints - leftOut : settings.requests.length * settings.iterations;
  const took = (run.endedAt ?? Math.max(now, run.startedAt)) - run.startedAt;
  const left = done >= 5 ? (took * (total - done)) / done : 0;
  // Under a minute the bar says enough.
  const minutesLeft = left > 60_000 ? Math.round(left / 60_000) : null;
  const row = picked === null ? undefined : rows[picked];

  /** Runs `work`, whose failure shows over the table. */
  const act = async (what: NonNullable<typeof busy>, work: () => Promise<unknown>) => {
    setBusy(what);
    setFailure(null);
    try {
      await work();
    } catch (e) {
      const d = note(e);
      setFailure(what !== "delete" && d.code === "Conflict" ? { ...d, title: t(($) => $.run.busy) } : d);
    } finally {
      setBusy(null);
    }
  };
  const started = (id: string) => openTab(openRun(id, name, contract !== undefined));
  const repeatContract = async () => {
    const { endpoints } = await client.api.runs.contractPlan({ connId });
    const chosen = endpoints.filter((e) => settings.requests.includes(e.key) && e.needs.length === 0);
    // The spec or my requests changed, or I may send less now: the person looks at it first.
    if (chosen.length < settings.requests.length || (writeRefused !== null && !chosen.every(reads))) return setAskingContract(true);
    const id = await stops.through((said) => startContract(client, connId, { environment: settings.environment, name, endpoints: chosen, keepBodies: settings.keepBodies, ...said }), stops.hostsOf());
    if (id !== null) started(id);
  };
  const repeat = async ({ preset, ask }: Again) => {
    if (ask) return setAsking(preset);
    const { fileAgain: _, ...rest } = preset;
    const input = { environment: settings.environment, name, folder: settings.folder ?? null, stopOnFailure: false, keepBodies: false, keepVariables: false, ...rest };
    const id = await stops.through((said) => startRun(client, connId, { ...input, ...said }, { items, fields: profile.fields, mayWrite: writeRefused === null }), stops.hostsOf(input.requests));
    if (id !== null) started(id);
  };
  const save = (format: ApiRunFormat) =>
    act("again", async () => {
      const file = await client.api.runs.export({ connId, runId, format });
      saveBytes(file.name, [await readExport(client, connId, file)], TYPES[format]);
    });
  const folder = items.find((i) => i.id === settings.folder);

  const card = (label: string, value: string, bad = false) => (
    <Stat size="sm" className="rounded-md border border-border-subtle p-inset-md">
      <StatLabel>{label}</StatLabel>
      <StatValue className={cn("tabular-nums", bad && "text-danger-fg")}>{value}</StatValue>
    </Stat>
  );
  const count: Record<Shown, number> = { all: done, passed: run.passed, failed: run.failed, skipped: run.skipped };
  const nothing: Record<Shown, string> = { all: t(($) => $.run.noneYet), passed: t(($) => $.run.nonePassed), failed: t(($) => $.run.noneFailed), skipped: t(($) => $.run.noneSkipped) };
  // Beside the detail the table keeps what tells the rows apart; the rest is in the detail.
  const full = !row;
  const draw = (r: ApiRunRow) => (
    <TableRow key={r.n} selected={r.n === picked}>
      <TableCell className="w-full max-w-0">
        <span className="flex min-w-0 items-center gap-inline-sm">
          <Method method={r.method} />
          <LinkButton title={r.name} onOpen={() => setPicked(r.n)}>
            {r.name}
          </LinkButton>
        </span>
      </TableCell>
      <TableCell>
        <Badge appearance="tint" variant={TONES[r.outcome]}>
          {words[r.outcome]}
        </Badge>
      </TableCell>
      <TableCell align="end" className="tabular-nums">
        {r.iteration + 1}
      </TableCell>
      {full ? (
        <>
          <TableCell className={r.status === undefined ? "" : STATUS_TEXT[toneOf(r.status)]}>{r.status ?? (r.outcome === "failed" ? t(($) => $.run.noAnswer) : "—")}</TableCell>
          <TableCell align="end" className="tabular-nums">
            {r.checks > 0 ? `${r.checksPassed}/${r.checks}` : "—"}
          </TableCell>
          <TableCell align="end" className="tabular-nums whitespace-nowrap">
            {r.totalMs === undefined ? "—" : `${fmt.count(Math.round(r.totalMs))} ms`}
          </TableCell>
        </>
      ) : null}
    </TableRow>
  );
  const table: ReactNode =
    list.length > 0 ? (
      <Table key={String(full)} aria-label={t(($) => $.folder.requests)} className={cn("min-h-0 min-w-0 flex-1", gutterTable)} {...columnWidths(full ? "api.run" : "api.run.narrow")}>
        <TableHeader>
          <TableRow>
            <TableHead {...sort.head("request")}>{t(($) => $.history.request)}</TableHead>
            <TableHead {...sort.head("result")}>{t(($) => $.run.result)}</TableHead>
            <TableHead align="end" {...sort.head("repeat")}>
              {t(($) => $.run.repeat)}
            </TableHead>
            {full ? (
              <>
                <TableHead {...sort.head("status")}>{t(($) => $.history.status)}</TableHead>
                <TableHead align="end">{t(($) => $.tests.title)}</TableHead>
                <TableHead align="end" {...sort.head("time")}>
                  {t(($) => $.history.time)}
                </TableHead>
              </>
            ) : null}
          </TableRow>
        </TableHeader>
        {list.length > VIRTUAL_FROM ? <TableVirtualBody count={list.length} renderRow={(i) => draw(list[i]!)} /> : <TableBody>{list.map(draw)}</TableBody>}
      </Table>
    ) : !whole || (going && done === 0) ? (
      <LoadingRows label={t(($) => $.run.reading)} />
    ) : shown === "all" || shown === null ? (
      <EmptyPart icon={Play} title={run.withoutResults ? t(($) => $.run.withoutResults) : nothing.all} className="p-inset-lg" />
    ) : (
      <NoMatch title={nothing[shown]} onClear={() => setShown("all")} className="p-inset-lg" />
    );

  const reason = () => {
    switch (run.state) {
      case "cancelled":
        return t(($) => $.run.stoppedByPerson);
      case "interrupted":
        return t(($) => $.run.interrupted);
      case "limit":
        return t(($) => $.run.limit);
      case "accessLost":
        return t(($) => $.run.accessLost, { name: profile.name, time: run.endedAt === undefined ? "" : fmt.time(new Date(run.endedAt)) });
      default:
        return null;
    }
  };
  return (
    <Page>
      <PageHeader
        title={titleOfRun(name, contract !== undefined)}
        adornment={
          <Badge appearance="tint" variant={tone}>
            {word}
          </Badge>
        }
        subtitle={
          <span className="inline-flex max-w-full items-center gap-inline-xs">
            <EnvName env={envs.find((e) => e.id === settings.environment)} id={settings.environment} />
            <span>·</span>
            {contract ? (
              <>
                <span>{t(($) => $.spec.version, { version: contract.version })}</span>
                <span>·</span>
              </>
            ) : null}
            <RelativeTime date={run.startedAt} />
          </span>
        }
        actions={
          <>
            {going ? (
              <Button appearance="secondary" loading={busy === "stop"} onClick={() => void act("stop", () => client.api.runs.cancel({ connId, runId }))}>
                <Icon icon={Stop} /> {t(($) => $.run.stopRun)}
              </Button>
            ) : (
              <>
                {!contract && run.failed > 0 && whole && !run.withoutResults ? (
                  <Button appearance="secondary" loading={busy === "failed"} disabled={busy !== null} onClick={() => void act("failed", async () => repeat(await failedAgain(client, connId, run, rows, items)))}>
                    {t(($) => $.run.failedAgain, { count: run.failed, n: fmt.count(run.failed) })}
                  </Button>
                ) : null}
                <Button appearance="primary" loading={busy === "again"} disabled={busy !== null} onClick={() => void act("again", () => (contract ? repeatContract() : repeat(again(run, items))))}>
                  <Icon icon={ArrowClockwise} /> {t(($) => $.run.again)}
                </Button>
              </>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.request.more)} />}>
                <Icon icon={MoreHorizontal} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" aria-label={t(($) => $.request.more)}>
                <DropdownMenuItem disabled={going} onClick={() => void save("json")}>
                  <Icon icon={ArrowExport} /> {t(($) => $.run.exportJson)}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={going} onClick={() => void save("junit")}>
                  <Icon icon={ArrowExport} /> {t(($) => $.run.exportJunit)}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={going} onClick={() => void save("html")}>
                  <Icon icon={ArrowExport} /> {t(($) => $.run.exportHtml)}
                </DropdownMenuItem>
                {folder ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => openTab(openFolder(folder))}>
                      <Icon icon={FolderOpen} /> {t(($) => $.run.openFolder)}
                    </DropdownMenuItem>
                  </>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem danger disabled={going} onClick={() => setDeleting(true)}>
                  <Icon icon={Delete} /> {t(($) => $.run.deleteMore)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      <div className="flex shrink-0 flex-col gap-stack-md px-inset-lg pt-stack-md">
        {failure ? vaultWhy(failure.field) || failure.field?.startsWith("variables.") ? <NotSent error={failure} client={client} variables={stops.variables} /> : <ErrorState error={failure} /> : null}
        {error ? <ErrorState error={error} /> : null}
        {going ? <Progress value={done} max={Math.max(total, done)} label={[settings.iterations > 1 ? t(($) => $.run.repeatOf, { n: Math.min((rows.at(-1)?.iteration ?? 0) + 1, settings.iterations), m: settings.iterations }) : t(($) => $.run.requestOf, { n: done, m: total }), minutesLeft ? t(($) => $.run.minutesLeft, { count: minutesLeft }) : null].filter(Boolean).join(" · ")} /> : null}
        {reason() !== null || run.state === "stoppedAtFailure" ? (
          <Alert intent="warning" data-testid="run-ended">
            <AlertTitle>{run.state === "stoppedAtFailure" ? t(($) => $.run.stoppedAtFailure, { n: fmt.count(done), m: fmt.count(total) }) : t(($) => $.run.endedAfter, { n: fmt.count(done), m: fmt.count(total) })}</AlertTitle>
            {reason() !== null ? <AlertDescription>{reason()}</AlertDescription> : null}
          </Alert>
        ) : null}
        {run.notKept ? (
          <Alert intent="warning">
            <AlertTitle>{t(($) => $.run.variablesNotKept)}</AlertTitle>
            <AlertDescription>{run.notKept}</AlertDescription>
          </Alert>
        ) : null}
        {contract ? null : (
          <>
            <div role="group" aria-label={t(($) => $.page.summary)} className="grid grid-cols-2 gap-inline-lg md:grid-cols-5">
              {card(t(($) => $.run.sent), fmt.count(run.sends))}
              {card(words.passed, fmt.count(run.passed))}
              {card(words.failed, fmt.count(run.failed), run.failed > 0)}
              {card(words.skipped, fmt.count(run.skipped))}
              {card(t(($) => $.history.time), clock(took))}
            </div>
            <ToggleGroup size="small" className="self-start" aria-label={t(($) => $.run.show)} value={[shown ?? "all"]} onValueChange={(v) => v[0] && setShown(v[0] as Shown)}>
              <ToggleGroupItem value="all">{`${t(($) => $.tests.all)} ${fmt.count(count.all)}`}</ToggleGroupItem>
              {(["passed", "failed", "skipped"] as const).map((o) => (
                <ToggleGroupItem key={o} value={o}>{`${words[o]} ${fmt.count(count[o])}`}</ToggleGroupItem>
              ))}
            </ToggleGroup>
          </>
        )}
      </div>
      {contract ? (
        <ContractResult key={run.id} {...props} connId={connId} run={run} contract={contract} rows={rows} whole={whole} />
      ) : (
        <div className="mt-stack-sm flex min-h-0 flex-1 flex-col border-t border-border-subtle">
          {row ? (
            <SidePane paneKey="api.run" defaultSize={50} aria-label={t(($) => $.run.split)} handleLabel={t(($) => $.run.resize)} detail={<RunDetail {...props} connId={connId} run={run} row={row} onClose={() => setPicked(null)} />}>
              {table}
            </SidePane>
          ) : (
            table
          )}
        </div>
      )}
      {run.detailsDropped > 0 ? <PageFooter>{t(($) => $.run.detailsDropped, { count: run.detailsDropped, n: fmt.count(run.detailsDropped) })}</PageFooter> : null}
      {asking ? <RunSheet client={client} connId={connId} profile={profile} name={name} folder={settings.folder} among={settings.requests} preset={asking} onClose={() => setAsking(null)} onStarted={started} /> : null}
      {askingContract ? <ContractSheet client={client} connId={connId} profile={profile} preset={settings} onClose={() => setAskingContract(false)} onStarted={started} /> : null}
      {stops.dialog}
      <DeleteRun open={deleting} busy={busy === "delete"} run={run} onClose={() => setDeleting(false)} onDelete={() => void act("delete", async () => (await client.api.runs.delete({ connId, runId }), toRuns())).then(() => setDeleting(false))} />
    </Page>
  );
}

function DeleteRun({ open, busy, run, onClose, onDelete }: { open: boolean; busy: boolean; run: ApiRun; onClose(): void; onDelete(): void }) {
  const { t } = useTranslation("api");
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(($) => $.run.deleteTitle, { name: run.settings.name })}</AlertDialogTitle>
          <AlertDialogDescription>{t(($) => $.run.deleteLine)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t(($) => $.auth.cancel)}</AlertDialogCancel>
          <AlertDialogAction appearance="danger" loading={busy} onClick={onDelete}>
            {t(($) => $.run.delete)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
