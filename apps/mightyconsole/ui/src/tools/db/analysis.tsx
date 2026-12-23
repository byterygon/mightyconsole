// What the result's side panels (Chart, Column profile, Pivot, Map) share: the Worker that computes
// over the loaded rows, and the panel around it, whose footer says which rows that was.
import type { ArrowField, ArrowStream } from "@byterygon/ambidex/arrow";
import { sourceFor } from "@byterygon/data-grid";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { EmptyState, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { useFormat } from "@/i18n/format";
import { useGridWords } from "@/i18n/provider";
import { Dismiss, Warning } from "@/lib/icons";
import type { AnalysisInput, PivotSpec } from "./analytics-data";
import { compact, type ResolvedChart } from "./chart-data";

/** What is asked for, by column index in the result. */
export type Job = { chart: ResolvedChart } | { profile: number } | { pivot: PivotSpec } | { map: number };

export type Answer<R> = { result: R } | { error: string };

/** The loaded columns the job reads, copied, with the job renumbered to them. */
function inputOf(stream: ArrowStream<unknown>, fields: readonly ArrowField[], job: Job): { input: AnalysisInput; buffers: ArrayBuffer[] } {
  const used: number[] = [];
  const to = (i: number) => (used.includes(i) ? used.indexOf(i) : used.push(i) - 1);
  const renumbered: Job =
    "chart" in job
      ? { chart: { ...job.chart, x: to(job.chart.x), y: job.chart.y.map(to), series: job.chart.series === null ? null : to(job.chart.series) } }
      : "profile" in job
        ? { profile: to(job.profile) }
        : "map" in job
          ? { map: to(job.map) }
          : { pivot: { ...job.pivot, rows: to(job.pivot.rows), columns: job.pivot.columns === null ? null : to(job.pivot.columns), value: job.pivot.value === null ? null : to(job.pivot.value) } };
  const index = sourceFor(stream).index;
  const buffers: ArrayBuffer[] = [];
  const batches = Array.from({ length: index.batchCount }, (_, b) => {
    const batch = index.batch(b);
    return { numRows: batch.numRows, columns: used.map((i) => compact(batch.columns[i]!, buffers)) };
  });
  return { input: { fields: used.map((i) => fields[i]!), batches, ...renumbered }, buffers };
}

/**
 * The Worker's answer for the rows loaded so far; one computation at a time, the newest wins.
 * `null` while there is none for this very job and result.
 */
export function useAnalysis<R>(stream: ArrowStream<unknown>, fields: readonly ArrowField[], job: Job | null, rows: number, streaming: boolean): Answer<R> | null {
  const [answer, setAnswer] = useState<{ answer: Answer<R>; stream: ArrowStream<unknown>; job: string } | null>(null);
  const [done, setDone] = useState(0);
  const worker = useRef<Worker | null>(null);
  const busy = useRef(false);
  const sent = useRef("");
  const at = useRef(0);
  const asked = job ? JSON.stringify(job) : "";
  const key = job && rows > 0 ? JSON.stringify([job, rows]) : "";
  useEffect(
    () => () => {
      worker.current?.terminate();
      worker.current = null;
      busy.current = false;
      sent.current = "";
    },
    [stream],
  );
  useEffect(() => {
    if (!job || key === "" || busy.current || key === sent.current) return undefined;
    // While rows still arrive, at most one computation each half second.
    const wait = streaming ? Math.max(0, 500 - (performance.now() - at.current)) : 0;
    const id = setTimeout(() => {
      const w = (worker.current ??= new Worker(new URL("./analysis-worker.ts", import.meta.url), { type: "module" }));
      const finish = (next: Answer<R>) => {
        busy.current = false;
        setAnswer({ answer: next, stream, job: asked });
        setDone((n) => n + 1);
      };
      w.onmessage = (e: MessageEvent<{ result?: R; error?: string }>) => finish(e.data.result ? { result: e.data.result } : { error: e.data.error ?? "" });
      w.onerror = (e) => finish({ error: e.message });
      busy.current = true;
      sent.current = key;
      at.current = performance.now();
      try {
        const { input, buffers } = inputOf(stream, fields, job);
        w.postMessage(input, buffers);
      } catch (e) {
        finish({ error: e instanceof Error ? e.message : String(e) });
      }
    }, wait);
    return () => clearTimeout(id);
    // `job` is a new object each render: `key` stands for it.
  }, [stream, fields, key, streaming, done]);
  // An answer for other columns, or another run's rows, is not this one: wait for the new one.
  return answer && answer.stream === stream && answer.job === asked ? answer.answer : null;
}

/** A computed figure: 4 decimals, or 4 significant digits where that says more (0.00002 is not 0). */
export function useFigure(): Intl.NumberFormat {
  const { locale } = useGridWords();
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 4, maximumSignificantDigits: 4, roundingPriority: "morePrecision" });
}

/** "Over the n loaded rows", and whether the statement has more than those. */
export function useLoadedNote(over: number, rows: number, partial: boolean): { note: string; short: boolean } {
  const { t } = useTranslation("db");
  const f = useFormat();
  // The answer may be behind what is loaded now.
  const short = partial || over < rows;
  return { note: short ? t(($) => $.chart.overPartial, { count: over, n: f.count(over) }) : t(($) => $.chart.over, { count: over, n: f.count(over) }), short };
}

export function PanelState({ icon, title, text }: { icon: ReactNode; title: string; text?: string | undefined }) {
  return (
    <EmptyState className="flex-1" data-testid="db-panel-state">
      <EmptyStateIcon>{icon}</EmptyStateIcon>
      <EmptyStateTitle>{title}</EmptyStateTitle>
      {text ? <EmptyStateDescription>{text}</EmptyStateDescription> : null}
    </EmptyState>
  );
}

export interface SidePanelProps {
  testId: string;
  title: string;
  closeLabel: string;
  onClose(): void;
  actions?: ReactNode;
  note: string;
  short: boolean;
  aside?: ReactNode;
  /** The content fills the panel to its edges and scrolls by itself (the map). */
  flush?: boolean;
  children: ReactNode;
}

/** The region beside the grid (DOC-33 OQ 51). */
export function SidePanel({ testId, title, closeLabel, onClose, actions, note, short, aside, flush = false, children }: SidePanelProps) {
  return (
    <section aria-label={title} className="flex w-1/2 max-w-panel-xl shrink-0 flex-col border-s border-border-subtle" data-testid={testId}>
      <div className="flex items-center gap-inline-sm border-b border-border-subtle py-inset-xs ps-inset-md pe-inset-xs">
        <h3 className="min-w-0 flex-1 truncate text-body-1-strong text-fg">{title}</h3>
        {actions}
        <IconButton size="small" aria-label={closeLabel} onClick={onClose}>
          <Icon icon={Dismiss} />
        </IconButton>
      </div>
      {flush ? (
        children
      ) : (
        // Focusable, so the keyboard can scroll it.
        <div tabIndex={0} className="flex min-h-0 flex-1 flex-col gap-stack-md overflow-auto px-inset-md py-inset-sm">
          {children}
        </div>
      )}
      <div className="flex shrink-0 flex-wrap items-center gap-inline-sm border-t border-border-subtle px-inset-md py-stack-xs text-caption-1 text-fg-muted">
        {short ? <Icon icon={Warning} size="xs" tone="warning" /> : null}
        <span data-testid={`${testId}-over`}>{note}</span>
        <span className="flex-1" />
        {aside}
      </div>
    </section>
  );
}
