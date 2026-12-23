// MessageViewer (Mightyconsole spec §5.6): the system's columns in the data grid, read straight from
// the stream's Arrow batches, and a detail pane for the selected message (Value, Key, Headers,
// Raw, Schema, Metadata) read from the same batch, so a selection costs no round trip. The live
// tail's window (10,000 messages or 128 MiB) drops the oldest batches whole; Pause holds the grid's
// pull; Clear empties the view and keeps the stream. Shared by every message screen: the tool
// gives its system (columns and words), the stream and its row actions.
//
// The layout follows the mockup (docs/mockups/mightyconsole/shell-and-tools §9, TSK-196): the
// tool's source row (where to read from, the codec, and its one run button, RunButton, at the
// right end), the filter bar, then a quiet toolbar right above the list (Pause, Stop, Clear,
// Export, Copy, the pane's side and size), then the status line and the list.
import { DataGrid, type DataGridHandle, type ResultProgress, type SelectionInfo } from "@byterygon/data-grid";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Resizable, ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { Toolbar, ToolbarButton, ToolbarGroup, ToolbarSeparator } from "@/components/ui/toolbar";
import { ErrorState, LiveBadge } from "@/app/states";
import { ArrowDownload, Copy, PanelBottom, PanelLeft, Pause, Play, Stop, Subtract, Window } from "@/lib/icons";
import type { LastPosition } from "@/gen/api";
import type { ArrowBatch } from "@byterygon/ambidex/arrow";
import { bigAt, columnIndex, dropFront, intAt, locate, type MessageRow, projectStream, readMessage, textAt } from "./arrow";
import { COLUMNS, EXPORT_STEMS, type MessageSystem } from "./columns";
import { systemWords } from "./words";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useFormat } from "@/i18n/format";
import { useGridWords } from "@/i18n/provider";
import { type HeaderLink, MessageDetail, type SchemaLoader } from "./MessageDetail";
import type { ValueQuery } from "./query";
import type { DecodeAs } from "./schemas/DecodeAs";
import { exportObject, toJsonLines } from "./export";
import { DETAIL_PANE_LIMITS } from "@/app/store";
import { displayBinding, matchesBinding } from "@/app/shortcuts";
import { useDetailPane } from "./detail-pane";
import type { LiveTail } from "./useLiveTail";

/** Maximizes or restores the message detail, from anywhere in the view (DOC-21 §5.6; listed in the shortcuts dialog). */
export const DETAIL_KEY = "Alt+Shift+D";

/** Messages a live view keeps, by default (spec §5.5, Settings). */
export const DEFAULT_MAX_MESSAGES = 10_000;
/** Buffer bytes a live view keeps. */
export const DEFAULT_MAX_BYTES = 128 * 1024 * 1024;

/** An action on the selected message, the tool's own ("Reset group to here"). */
export interface RowAction {
  label: string;
  /** Why the action is off (shown as its title); absent when it is on. */
  disabled?: string;
  run(message: MessageRow): void;
}

export interface MessageViewerProps {
  system: MessageSystem;
  tail: LiveTail;
  maxMessages?: number;
  maxBytes?: number;
  /** Above the toolbar: the tool's source row (with its RunButton) and the filter bar. */
  controls?: ReactNode;
  /** Open in Composer (resend), Copy as Composer template. */
  onCompose?: (message: MessageRow) => void;
  /** Load full payload: the tool's get procedure; `null` when the system cannot refetch (core NATS). */
  onLoadFull?: ((message: MessageRow) => Promise<Uint8Array>) | null;
  loadSchema?: SchemaLoader;
  rowActions?: readonly RowAction[];
  /** Where each partition or stream last was, after every batch (for Restart after Stop). */
  onPositions?: (positions: LastPosition[]) => void;
  /** "Decode as…" on messages that did not decode. */
  decodeAs?: DecodeAs;
  /** jq on a message's value, on the server (TSK-113): the detail's Query bar. */
  query?: ValueQuery;
  /** Names this kind of view in the settings: its detail pane's side, size and maximized state are kept under it. */
  paneKey?: string;
  /** A header value that links to a place of the tool (the detail's Headers tab). */
  headerLink?: HeaderLink;
}

/**
 * The view's one run button, at the right end of the tool's source row. Off while the stream runs
 * and while `disabled`. Without `fresh` it is the toolbar's old Start: after the stream ended it
 * says Restart and continues from the last positions the view saw. With `fresh` (Browse, Watch:
 * the row's inputs say where to read from, and may have changed since) it always starts anew from
 * them, under the tool's own `label`.
 */
export function RunButton({ tail, label, fresh = false, disabled = false }: { tail: LiveTail; label?: string; fresh?: boolean; disabled?: boolean }) {
  const { t } = useTranslation("messaging");
  const running = tail.status === "live" || tail.status === "paused";
  const resume = !fresh && tail.status === "ended";
  return (
    <Button data-slot="message-viewer-run" size="small" appearance="primary" disabled={disabled || running} onClick={() => tail.start(resume)}>
      <Icon icon={Play} /> {label ?? (resume ? t(($) => $.action.restart, { ns: "common" }) : t(($) => $.action.start, { ns: "common" }))}
    </Button>
  );
}

/** A message list with a detail pane, on a live or finite message stream. */
export function MessageViewer({ system, tail, maxMessages = DEFAULT_MAX_MESSAGES, maxBytes = DEFAULT_MAX_BYTES, controls, onCompose, onLoadFull, loadSchema, rowActions, onPositions, decodeAs, paneKey, query, headerLink }: MessageViewerProps) {
  const { t } = useTranslation("messaging");
  const fmt = useFormat();
  const words = systemWords(t, system);
  const gridWords = useGridWords();
  const grid = useRef<DataGridHandle | null>(null);
  const view = useRef<HTMLDivElement | null>(null);
  const pane = useDetailPane(paneKey, view);
  const [fields, setFields] = useState<Record<string, number> | null>(null);
  const [selected, setSelected] = useState<{ row: number; message: MessageRow } | null>(null);
  const [rows, setRows] = useState(0);
  const [dropped, setDropped] = useState(0);
  const lastDropped = useRef(0);
  const positions = useRef(onPositions);
  positions.current = (p: LastPosition[]) => {
    tail.remember(p);
    onPositions?.(p);
  };

  const fieldsRef = useRef<Record<string, number> | null>(null);
  const projected = useMemo(() => {
    if (tail.stream === null) return null;
    const seen = new Map<string, LastPosition>();
    return projectStream(tail.stream, COLUMNS[system], (batch) => {
      if (!fieldsRef.current || !positions.current) return;
      updatePositions(seen, batch, fieldsRef.current);
      positions.current([...seen.values()]);
    });
  }, [tail.stream, system]);
  useEffect(() => {
    setSelected(null);
    setRows(0);
    setDropped(0);
    lastDropped.current = 0;
    if (!projected) return;
    let live = true;
    projected.fields.then(
      (f) => {
        if (!live) return;
        fieldsRef.current = columnIndex(f);
        setFields(fieldsRef.current);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projected]);

  const onProgress = (p: ResultProgress) => {
    if (projected && p.dropped > lastDropped.current) {
      dropFront(projected.full, p.dropped - lastDropped.current);
      lastDropped.current = p.dropped;
      setDropped(p.dropped);
    }
    setRows(p.rows);
  };
  const onSelectionChange = (info: SelectionInfo) => {
    if (!projected || !fields) return;
    const at = locate(projected.full, info.active.row);
    setSelected(at ? { row: info.active.row, message: readMessage(at.batch, fields, at.row) } : null);
  };

  const loaded = (): MessageRow[] => {
    if (!projected || !fields) return [];
    const out: MessageRow[] = [];
    for (const batch of projected.full) for (let r = 0; r < batch.numRows; r += 1) out.push(readMessage(batch, fields, r));
    return out;
  };
  const exportAll = () => {
    const blob = new Blob([toJsonLines(loaded())], { type: "application/x-ndjson" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${EXPORT_STEMS[system]}-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const copyMessage = () => {
    if (selected) void navigator.clipboard?.writeText(JSON.stringify(exportObject(selected.message), null, 2)).catch(() => {});
  };
  const clear = () => {
    grid.current?.clear();
    setSelected(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (matchesBinding(event.nativeEvent, DETAIL_KEY)) {
      event.preventDefault();
      pane.toggleMaximized();
    }
  };

  const running = tail.status === "live" || tail.status === "paused";
  const live = tail.status === "idle" ? null : tail.status === "ended" ? { status: "ended" as const } : { status: tail.status, ...(tail.progress ? { ratePerSec: tail.progress.ratePerSec, dropped: tail.progress.dropped } : {}) };
  const p = tail.progress;
  const s = tail.summary;
  return (
    <div ref={view} data-slot="message-viewer" onKeyDown={onKeyDown} className="flex min-h-0 flex-1 flex-col">
      {controls}
      <Toolbar aria-label={words.actions}>
        <ToolbarGroup>
          <ToolbarButton disabled={!running} onClick={tail.pause}>
            <Icon icon={tail.status === "paused" ? Play : Pause} /> {tail.status === "paused" ? t(($) => $.action.resume, { ns: "common" }) : t(($) => $.action.pause, { ns: "common" })}
          </ToolbarButton>
          <ToolbarButton disabled={!running} onClick={tail.stop}>
            <Icon icon={Stop} /> {t(($) => $.action.stop, { ns: "common" })}
          </ToolbarButton>
        </ToolbarGroup>
        <ToolbarSeparator />
        <ToolbarGroup>
          <ToolbarButton disabled={rows === 0} onClick={clear}>
            <Icon icon={Subtract} /> {t(($) => $.action.clear, { ns: "common" })}
          </ToolbarButton>
          <ToolbarButton disabled={rows === 0} onClick={exportAll}>
            <Icon icon={ArrowDownload} /> {t(($) => $.action.export, { ns: "common" })}
          </ToolbarButton>
          <ToolbarButton disabled={selected === null} onClick={copyMessage}>
            <Icon icon={Copy} /> {words.copy}
          </ToolbarButton>
        </ToolbarGroup>
        {live ? <LiveBadge live={live} unit={words.rate} /> : null}
        <ToolbarGroup className="ms-auto">
          <ToolbarButton
            aria-label={pane.side === "right" ? t(($) => $.viewer.paneBelow) : t(($) => $.viewer.paneRight)}
            title={pane.side === "right" ? t(($) => $.viewer.paneBelow) : t(($) => $.viewer.paneRight)}
            disabled={pane.maximized}
            onClick={pane.toggleSide}
          >
            <Icon icon={pane.side === "right" ? PanelBottom : PanelLeft} />
          </ToolbarButton>
          <ToolbarButton
            aria-label={pane.maximized ? t(($) => $.viewer.restore) : t(($) => $.viewer.maximize)}
            aria-pressed={pane.maximized}
            aria-keyshortcuts="Alt+Shift+D"
            title={t(($) => $.viewer.withShortcut, { action: pane.maximized ? t(($) => $.viewer.restore) : t(($) => $.viewer.maximize), key: displayBinding(DETAIL_KEY) })}
            onClick={pane.toggleMaximized}
          >
            <Icon icon={pane.maximized ? Subtract : Window} />
          </ToolbarButton>
        </ToolbarGroup>
      </Toolbar>
      {tail.error ? <ErrorState error={tail.error} onRetry={() => tail.start(true)} /> : null}
      <p data-slot="message-viewer-status" className="flex flex-wrap items-center gap-inline-sm px-inset-sm py-inset-xs text-caption-1 text-fg-muted" aria-live="polite">
        {tail.status === "idle" ? words.idle : words.shown(rows)}
        {dropped > 0 ? <Badge appearance="tint" variant="warning">{t(($) => $.viewer.latest, { rows: fmt.count(rows) })}</Badge> : null}
        {p ? <span>{t(($) => $.viewer.progress, { scanned: fmt.count(p.scanned), matched: fmt.count(p.matched), dropped: fmt.count(p.dropped), errors: fmt.count(p.decodeErrors), rate: fmt.bytes(p.bytesPerSec) })}</span> : null}
        {s ? <span>{t(($) => $.viewer.ended, { reason: endText(t, s.endReason), scanned: fmt.count(s.scanned), matched: fmt.count(s.matched) })}</span> : null}
        {s?.filterError ? (
          <span className="min-w-0 truncate text-warning-fg" title={s.filterError}>
            {t(($) => $.viewer.filterError, { error: s.filterError })}
          </span>
        ) : null}
      </p>
      {projected ? (
        <Resizable
          aria-label={words.listAndDetail}
          orientation={pane.side === "right" ? "horizontal" : "vertical"}
          sizes={pane.maximized ? [0, 100] : [100 - pane.size, pane.size]}
          onSizesChange={(sizes) => !pane.maximized && sizes[1] !== undefined && pane.setSize(sizes[1])}
          className="min-h-0 flex-1"
        >
          <ResizablePanel minSize={pane.maximized ? 0 : 100 - DETAIL_PANE_LIMITS.max} maxSize={pane.maximized ? 100 : 100 - DETAIL_PANE_LIMITS.min}>
            <DataGrid
              ref={grid}
              stream={projected.grid}
              aria-label={words.list}
              labels={gridWords.labels}
              locale={gridWords.locale}
              follow
              hold={tail.hold || tail.background}
              maxRows={maxMessages}
              maxBytes={maxBytes}
              onProgress={onProgress}
              onSelectionChange={onSelectionChange}
              className="size-full"
            />
          </ResizablePanel>
          <ResizableHandle
            withGrip
            disabled={pane.maximized}
            aria-label={t(($) => $.viewer.resize)}
            onDoubleClick={pane.toggleMaximized}
            className="bg-border-default data-[orientation=horizontal]:after:-inset-x-[var(--by-size-control-xs)] data-[orientation=vertical]:after:-inset-y-[var(--by-size-control-xs)]"
          />
          <ResizablePanel minSize={pane.maximized ? 100 : DETAIL_PANE_LIMITS.min} maxSize={100}>
            {selected ? (
              <MessageDetail
                message={selected.message}
                words={words}
                onCompose={onCompose}
                onLoadFull={onLoadFull}
                loadSchema={loadSchema}
                rowActions={rowActions}
                decodeAs={decodeAs}
                query={query}
                headerLink={headerLink}
              />
            ) : (
              <p className="p-inset-sm text-body-1 text-fg-muted">{words.select}</p>
            )}
          </ResizablePanel>
        </Resizable>
      ) : null}
    </div>
  );
}

function endText(t: TFunction<"messaging">, reason: string): string {
  switch (reason) {
    case "maxScan":
      return t(($) => $.viewer.end.maxScan);
    case "limit":
      return t(($) => $.viewer.end.limit);
    case "cancelled":
      return t(($) => $.viewer.end.cancelled);
    default:
      return t(($) => $.viewer.end.done);
  }
}

/** Updates the last message read per source and partition with a new batch (position columns only). */
function updatePositions(seen: Map<string, LastPosition>, batch: ArrowBatch, fields: Record<string, number>): void {
  const col = (name: string) => batch.columns[fields[name]!]!;
  for (let r = 0; r < batch.numRows; r += 1) {
    const source = textAt(col("source"), r) ?? "";
    const partition = intAt(col("partition"), r);
    const offset = bigAt(col("offset"), r);
    const sequence = bigAt(col("sequence"), r);
    seen.set(`${source}\u0000${partition ?? ""}`, {
      source,
      ...(partition !== null ? { partition } : {}),
      ...(offset !== null ? { offset } : {}),
      ...(sequence !== null ? { sequence } : {}),
      timestampUs: Number(bigAt(col("timestamp"), r) ?? 0),
    });
  }
}
