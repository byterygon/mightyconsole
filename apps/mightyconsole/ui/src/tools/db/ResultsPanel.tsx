// The result of a run (DOC-33 §2; mockup q-read … e-cancel), moved from DBee's ResultsPanel onto
// Mightyconsole's words: the status line first (a snapshot, never refreshed: it is re-run), Copy,
// Copy with headers and Export at the end; then the data grid (packages/data-grid) reading the
// run's Arrow stream, or what a statement without rows did, or the error; a footer with the counts
// and the selected cell; Chart opens a panel beside the grid (ChartPanel). Enter, F2 or a double click opens the cell viewer (a sheet, OQ 23).
import type { ArrowField } from "@byterygon/ambidex/arrow";
import { type CellPos, type ColumnFormat, columnFormat, DataGrid, type DataGridHandle, type ResultProgress, type SelectionInfo } from "@byterygon/data-grid";
import type { ArrowStream } from "@byterygon/ambidex/arrow";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { bindingOf } from "@/app/shortcuts";
import { CopyRequest, RefusalLines, type Refusal } from "@/app/access-ui";
import { ErrorReference } from "@/app/states";
import { columnWidths } from "@/app/table-prefs";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { ToggleButton } from "@/components/ui/toggle-button";
import { Toolbar, ToolbarButton, ToolbarGroup, ToolbarSeparator } from "@/components/ui/toolbar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { DbQueryError, DbQuerySummary } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { useGridWords } from "@/i18n/provider";
import { ArrowDownload, CheckmarkCircle, ChevronDown, Clock, Copy, DismissCircle, ErrorCircle, List, LockClosed, Play, PlugDisconnected } from "@/lib/icons";
import type { DescribedError } from "../types";
import { type ChartConfig } from "./chart-data";
import { ChartPanel } from "./ChartPanel";
import { CellSheet } from "./CellSheet";

export type RunState =
  | { status: "running"; startedAt: number; stream?: ArrowStream<DbQuerySummary> }
  | { status: "done"; stream?: ArrowStream<DbQuerySummary>; summary: DbQuerySummary; at: Date; confirmedBy?: string }
  | { status: "cancelled"; stream?: ArrowStream<DbQuerySummary>; elapsedMs: number; at: Date }
  | { status: "error"; error: DbQueryError | null; described: DescribedError }
  | { status: "refused"; refusal: Refusal; statementKind: string; destructive: boolean };

export interface ResultsPanelProps {
  run: RunState | null;
  /** The connection's name, for "Unable to connect to …". */
  connection: string;
  onExport(): void;
  onRetry(): void;
  /** Moves the editor's cursor to a syntax error. */
  onShowError(): void;
  /** The tab's chart choice. */
  chart: ChartConfig;
  onChart(chart: ChartConfig): void;
}

/** Elapsed time while a run goes, ticking. */
function useElapsed(since: number | null): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (since === null) return undefined;
    const id = setInterval(() => setNow(performance.now()), 200);
    return () => clearInterval(id);
  }, [since]);
  return since === null ? 0 : Math.max(0, now - since);
}

export function ResultsPanel({ run, connection, onExport, onRetry, onShowError, chart, onChart }: ResultsPanelProps) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const gridWords = useGridWords();
  const grid = useRef<DataGridHandle | null>(null);
  const [progress, setProgress] = useState<ResultProgress | null>(null);
  const [selection, setSelection] = useState<SelectionInfo | null>(null);
  const [viewer, setViewer] = useState<CellPos | null>(null);
  const [copyMenu, setCopyMenu] = useState(false);
  const [fields, setFields] = useState<readonly ArrowField[]>([]);
  const stream = run && "stream" in run ? run.stream : undefined;
  const elapsed = useElapsed(run?.status === "running" ? run.startedAt : null);
  // A new stream starts with nothing loaded.
  useEffect(() => {
    setProgress(null);
    setSelection(null);
    setViewer(null);
    setFields([]);
    let live = true;
    stream?.schema.then((s) => live && setFields(s), () => undefined);
    return () => {
      live = false;
    };
  }, [stream]);
  const formats = useMemo<ColumnFormat[]>(() => fields.map((x) => columnFormat(x)), [fields]);
  // The widths a person sets stay in this browser for results with the same columns, as the list tables' do.
  const widthsId = `db.results.${JSON.stringify(fields.map((x) => x.name))}`;
  const widthProps = useMemo(() => columnWidths(widthsId), [widthsId, stream]);
  const rows = progress?.rows ?? 0;
  const ms = (n: number) => f.duration(Math.round(n));
  const snapshot = (at: Date) => (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="neutral" appearance="tint" className="shrink-0" data-testid="db-snapshot" />}>
        <Icon icon={Clock} size="xs" /> {t(($) => $.result.snapshot, { time: f.time(at) })}
      </TooltipTrigger>
      <TooltipContent>{t(($) => $.result.snapshotHint)}</TooltipContent>
    </Tooltip>
  );

  if (run === null) {
    return (
      <EmptyState className="flex-1" data-testid="db-no-result">
        <EmptyStateIcon>
          <Icon icon={Play} />
        </EmptyStateIcon>
        <EmptyStateTitle>{t(($) => $.result.none)}</EmptyStateTitle>
        <EmptyStateDescription>
          {t(($) => $.result.noneHint)} <Kbd>{bindingOf("primary")}</Kbd>
        </EmptyStateDescription>
      </EmptyState>
    );
  }

  let status: ReactNode;
  let body: ReactNode = null;
  const facts = (items: [string, ReactNode][]) => (
    <DescriptionList className="max-w-panel-lg">
      {items.map(([term, value]) => (
        <DescriptionListItem key={term}>
          <DescriptionListTerm>{term}</DescriptionListTerm>
          <DescriptionListDetails>{value}</DescriptionListDetails>
        </DescriptionListItem>
      ))}
    </DescriptionList>
  );
  switch (run.status) {
    case "running":
      status = (
        <>
          <Spinner size="sm" label={null} />
          <span>{t(($) => $.result.running, { time: ms(elapsed) })}</span>
          {rows > 0 ? <span className="text-fg-muted">{progress?.state === "paused" ? t(($) => $.result.paused, { count: rows, n: f.count(rows) }) : t(($) => $.result.soFar, { count: rows, n: f.count(rows) })}</span> : null}
        </>
      );
      break;
    case "done": {
      const s = run.summary;
      if (s.rowsReturned === null) {
        const n = s.rowsAffected ?? 0;
        const deleted = /^DELETE\b/i.test(s.statementKind);
        status = (
          <>
            <Icon icon={CheckmarkCircle} size="sm" tone="success" />
            <span>{deleted ? t(($) => $.result.deletedLine, { kind: s.statementKind, count: n, n: f.count(n), time: ms(s.elapsedMs) }) : t(($) => $.result.changedLine, { kind: s.statementKind, count: n, n: f.count(n), time: ms(s.elapsedMs) })}</span>
          </>
        );
        body = (
          <div className="flex flex-col gap-stack-md p-inset-lg" data-testid="db-written">
            {facts([
              [t(($) => $.result.statement), <span className="font-mono">{s.statementKind}</span>],
              [deleted ? t(($) => $.result.rowsDeleted) : t(($) => $.result.rowsChanged), f.count(n)],
              [t(($) => $.result.took), ms(s.elapsedMs)],
              [t(($) => $.result.committed), t(($) => $.result.committedAt, { time: f.time(run.at) })],
              ...(run.confirmedBy ? ([[t(($) => $.result.confirmedBy), run.confirmedBy]] as [string, ReactNode][]) : []),
            ])}
          </div>
        );
      } else {
        const n = s.rowsReturned;
        status = (
          <>
            <span className="truncate">{s.truncated ? t(($) => $.result.truncated, { count: n, n: f.count(n), time: ms(s.elapsedMs) }) : t(($) => $.result.rowsIn, { count: n, n: f.count(n), time: ms(s.elapsedMs) })}</span>
            {snapshot(run.at)}
          </>
        );
      }
      break;
    }
    case "cancelled":
      status = (
        <>
          <Icon icon={DismissCircle} size="sm" />
          <span className="truncate">{t(($) => $.result.cancelled, { time: ms(run.elapsedMs), count: rows, n: f.count(rows) })}</span>
          {rows > 0 ? snapshot(run.at) : null}
        </>
      );
      break;
    case "refused":
      status = (
        <>
          <Icon icon={ErrorCircle} size="sm" tone="danger" />
          <span>{t(($) => $.result.notAllowed)}</span>
        </>
      );
      body = (
        <div className="flex flex-col gap-stack-md p-inset-lg" data-testid="db-refused" data-perm={run.refusal.perm}>
          <Alert intent="danger" icon={<Icon icon={LockClosed} />}>
            <AlertTitle>{run.destructive ? t(($) => $.result.refusedDestroy, { kind: run.statementKind }) : t(($) => $.result.refusedWrite, { kind: run.statementKind })}</AlertTitle>
            <AlertDescription>
              <span className="flex flex-col gap-stack-xs">
                <RefusalLines refusal={run.refusal} />
              </span>
            </AlertDescription>
            <AlertActions>
              <CopyRequest refusal={run.refusal} />
            </AlertActions>
          </Alert>
          {facts([[t(($) => $.result.statement), t(($) => $.result.notRun)]])}
        </div>
      );
      break;
    case "error": {
      const e = run.error;
      const title =
        e?.kind === "Syntax" ? t(($) => $.error.syntax) : e?.kind === "Database" ? t(($) => $.error.database) : e?.kind === "Connection" ? t(($) => $.error.connection, { name: connection }) : e?.kind === "StandardStringsOff" ? t(($) => $.error.standardStrings) : e?.kind === "OneStatement" ? t(($) => $.error.oneStatement, { count: e.statements }) : run.described.title;
      status = (
        <>
          <Icon icon={ErrorCircle} size="sm" tone="danger" />
          <span>{e?.kind === "Connection" ? t(($) => $.error.connectionShort) : title}</span>
        </>
      );
      body = (
        <div className="flex flex-col gap-stack-md p-inset-lg" data-testid="db-error" data-kind={e?.kind ?? run.described.code}>
          <Alert intent="danger" {...(e?.kind === "Connection" ? { icon: <Icon icon={PlugDisconnected} /> } : {})}>
            <AlertTitle>{title}</AlertTitle>
            <AlertDescription>
              <span className="font-mono">{e && "message" in e ? e.message : run.described.description ?? run.described.title}</span>
              <ErrorReference error={run.described} />
            </AlertDescription>
            {e?.kind === "Syntax" && e.position !== null ? (
              <AlertActions>
                <Button size="small" appearance="secondary" onClick={onShowError}>
                  {t(($) => $.error.showInEditor)}
                </Button>
              </AlertActions>
            ) : e?.kind === "Connection" || run.described.code === "Unavailable" ? (
              <AlertActions>
                <Button size="small" appearance="secondary" onClick={onRetry}>
                  {t(($) => $.error.tryAgain)}
                </Button>
              </AlertActions>
            ) : null}
          </Alert>
          {e?.kind === "Database" || e?.kind === "Syntax"
            ? facts([
                ...(e.sqlstate ? ([["SQLSTATE", <span className="font-mono">{e.sqlstate}</span>]] as [string, ReactNode][]) : []),
                [t(($) => $.result.changed), t(($) => $.error.nothingChanged)],
              ])
            : e?.kind === "Connection"
              ? facts([[t(($) => $.result.statement), t(($) => $.error.notSent)]])
              : null}
        </div>
      );
      break;
    }
  }

  const notices = run.status === "done" ? run.summary.notices : [];
  const canCopy = stream !== undefined && rows > 0;
  const copy = (format: "tsv" | "csv" | "json", headers: boolean) => void grid.current?.copy(format, headers);
  const cell = selection && selection.cells === 1 ? selection.active : null;
  const cellField = cell ? fields[cell.column] : undefined;
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="db-result">
      <Toolbar aria-label={t(($) => $.result.label)} variant="plain" className="shrink-0 border-b border-border-subtle py-inset-xs ps-inset-lg pe-inset-xs">
        <span role="status" aria-live="polite" className="flex min-w-0 flex-1 items-center gap-inline-sm truncate text-body-1" data-testid="db-status">
          {status}
        </span>
        <ToolbarButton render={<ToggleButton appearance="subtle" pressed={chart.open && fields.length > 0} onPressedChange={(open) => onChart({ ...chart, open })} />} disabled={fields.length === 0} data-testid="db-chart-toggle">
          {t(($) => $.chart.title)}
        </ToolbarButton>
        <ToolbarSeparator />
        <ToolbarGroup>
          <ToolbarButton render={<Button appearance="subtle" />} disabled={!canCopy} onClick={() => copy("tsv", false)}>
            <Icon icon={Copy} /> {t(($) => $.result.copy)}
          </ToolbarButton>
          <DropdownMenu open={copyMenu} onOpenChange={setCopyMenu}>
            <DropdownMenuTrigger render={<ToolbarButton render={<Button appearance="subtle" />} disabled={!canCopy} />}>
              <Icon icon={Copy} /> {t(($) => $.result.copyHeaders)} <Icon icon={ChevronDown} size="xs" />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onClick={() => copy("tsv", true)}>TSV</DropdownMenuItem>
              <DropdownMenuItem onClick={() => copy("csv", true)}>CSV</DropdownMenuItem>
              <DropdownMenuItem onClick={() => copy("json", true)}>JSON</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </ToolbarGroup>
        <ToolbarSeparator />
        <ToolbarGroup>
          {/* Export stays on for any statement; its dialog says what it takes (OQ 20). */}
          <ToolbarButton render={<Button appearance="subtle" />} disabled={run.status === "running"} onClick={onExport}>
            <Icon icon={ArrowDownload} /> {t(($) => $.result.export)}
          </ToolbarButton>
        </ToolbarGroup>
      </Toolbar>
      {notices.length > 0 ? (
        <Collapsible className="px-inset-lg pt-stack-xs">
          <CollapsibleTrigger>{t(($) => $.result.notices, { count: notices.length })}</CollapsibleTrigger>
          <CollapsiblePanel>
            <ul className="font-mono text-caption-1 text-fg-muted">
              {notices.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
      {stream && fields.length > 0 ? (
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 min-w-0 flex-1">
            <DataGrid
              ref={grid}
              stream={stream}
              {...(widthProps.columnWidths ? { columnWidths: widthProps.columnWidths } : {})}
              onColumnWidthsChange={widthProps.onColumnWidthsChange}
              aria-label={t(($) => $.result.rows)}
              labels={gridWords.labels}
              locale={gridWords.locale}
              onProgress={setProgress}
              onSelectionChange={setSelection}
              onOpenCell={setViewer}
              onCopyWithHeaders={() => setCopyMenu(true)}
              className="size-full"
            />
            {run.status === "done" && rows === 0 && progress?.state !== "streaming" ? (
              <EmptyState className="absolute inset-x-0 bottom-0 top-control-md" data-testid="db-no-rows">
                <EmptyStateIcon>
                  <Icon icon={List} />
                </EmptyStateIcon>
                <EmptyStateTitle>{t(($) => $.result.zeroRows)}</EmptyStateTitle>
                <EmptyStateDescription>{t(($) => $.result.zeroRowsHint)}</EmptyStateDescription>
              </EmptyState>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-inline-lg border-t border-border-subtle px-inset-lg py-stack-xs text-caption-1 text-fg-muted">
            <span>{t(($) => $.result.counts, { count: rows, n: f.count(rows), columns: fields.length })}</span>
            <span className="flex-1" />
            {cell && cellField ? <span>{t(($) => $.result.cell, { row: f.count(cell.row + 1), column: cellField.name, type: formats[cell.column]?.label ?? "" })}</span> : null}
          </div>
          </div>
          {chart.open ? (
            <ChartPanel
              stream={stream}
              fields={fields}
              rows={rows}
              streaming={run.status === "running"}
              partial={run.status !== "done" || run.summary.truncated || progress?.state === "paused" || progress?.state === "cancelled"}
              config={chart}
              onConfig={onChart}
            />
          ) : null}
        </div>
      ) : (
        body
      )}
      <CellSheet
        open={viewer !== null}
        onOpenChange={(open) => !open && setViewer(null)}
        name={viewer ? (fields[viewer.column]?.name ?? "") : ""}
        format={viewer ? formats[viewer.column] : undefined}
        row={viewer ? viewer.row + 1 : 0}
        value={viewer ? grid.current?.cellValue(viewer.row, viewer.column) : undefined}
      />
    </div>
  );
}
