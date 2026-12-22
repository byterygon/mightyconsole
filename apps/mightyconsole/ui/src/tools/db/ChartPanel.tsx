// Chart beside the result's grid (DOC-19 §4.1; mockup databases-v02, a-chart): type, X, series,
// Y and aggregation over the loaded rows. The selected columns of the loaded Arrow batches go to
// a Worker (chart-worker.ts), which groups and reduces them; the Byterygon Chart draws the answer.
// Every figure is over the loaded rows and says so.
import type { ArrowField, ArrowStream } from "@byterygon/ambidex/arrow";
import { columnFormat, sourceFor } from "@byterygon/data-grid";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Chart } from "@/components/ui/chart";
import { ComboboxItem } from "@/components/ui/combobox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { MultiSelect } from "@/components/ui/multi-select";
import { Select, SelectItem } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useFormat } from "@/i18n/format";
import { useGridWords } from "@/i18n/provider";
import { Dismiss, List, MoreHorizontal, Warning } from "@/lib/icons";
import { AGGREGATIONS, CHART_TYPES, type ChartConfig, type ChartInput, type ChartResult, type ChartType, compact, isNumeric, MAX_BARS, MAX_SERIES, type ResolvedChart, resolveChart } from "./chart-data";
import { chartSvg, pngOf } from "./chart-image";
import { download } from "./download";

type Answer = { result: ChartResult; chart: ResolvedChart } | { error: string; chart: ResolvedChart };

/** The loaded columns the chart reads, copied, with the choice renumbered to them. */
function inputOf(stream: ArrowStream<unknown>, fields: readonly ArrowField[], chart: ResolvedChart): { input: ChartInput; buffers: ArrayBuffer[] } {
  const used = [...new Set([chart.x, ...chart.y, ...(chart.series === null ? [] : [chart.series])])];
  const to = (i: number) => used.indexOf(i);
  const index = sourceFor(stream).index;
  const buffers: ArrayBuffer[] = [];
  const batches = Array.from({ length: index.batchCount }, (_, b) => {
    const batch = index.batch(b);
    return { numRows: batch.numRows, columns: used.map((i) => compact(batch.columns[i]!, buffers)) };
  });
  return { input: { fields: used.map((i) => fields[i]!), batches, chart: { ...chart, x: to(chart.x), y: chart.y.map(to), series: chart.series === null ? null : to(chart.series) } }, buffers };
}

/** The Worker's answer for the rows loaded so far; one computation at a time, the newest wins. */
function useChartData(stream: ArrowStream<unknown>, fields: readonly ArrowField[], chart: ResolvedChart | null, rows: number, streaming: boolean): Answer | null {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [done, setDone] = useState(0);
  const worker = useRef<Worker | null>(null);
  const busy = useRef(false);
  const sent = useRef("");
  const at = useRef(0);
  const key = chart && rows > 0 ? JSON.stringify([chart, rows]) : "";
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
    if (!chart || key === "" || busy.current || key === sent.current) return undefined;
    // While rows still arrive, at most one computation each half second.
    const wait = streaming ? Math.max(0, 500 - (performance.now() - at.current)) : 0;
    const id = setTimeout(() => {
      const w = (worker.current ??= new Worker(new URL("./chart-worker.ts", import.meta.url), { type: "module" }));
      const finish = (next: Answer) => {
        busy.current = false;
        setAnswer(next);
        setDone((n) => n + 1);
      };
      w.onmessage = (e: MessageEvent<{ result?: ChartResult; error?: string }>) => finish(e.data.result ? { result: e.data.result, chart } : { error: e.data.error ?? "", chart });
      w.onerror = (e) => finish({ error: e.message, chart });
      busy.current = true;
      sent.current = key;
      at.current = performance.now();
      try {
        const { input, buffers } = inputOf(stream, fields, chart);
        w.postMessage(input, buffers);
      } catch (e) {
        finish({ error: e instanceof Error ? e.message : String(e), chart });
      }
    }, wait);
    return () => clearTimeout(id);
  }, [stream, fields, chart, key, streaming, done]);
  return answer;
}

export interface ChartPanelProps {
  stream: ArrowStream<unknown>;
  fields: readonly ArrowField[];
  /** Rows loaded. */
  rows: number;
  /** Rows may still arrive. */
  streaming: boolean;
  /** The statement had more rows than are loaded. */
  partial: boolean;
  config: ChartConfig;
  onConfig(config: ChartConfig): void;
}

export function ChartPanel({ stream, fields, rows, streaming, partial, config, onConfig }: ChartPanelProps) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const { locale } = useGridWords();
  const toast = useToast();
  const drawn = useRef<HTMLDivElement>(null);
  const chart = resolveChart(config, fields);
  const answer = useChartData(stream, fields, chart, rows, streaming);
  // An answer for other columns or another type is not this chart: wait for the new one.
  const fresh = answer && chart && JSON.stringify(answer.chart) === JSON.stringify(chart) ? answer : null;
  const result = fresh && "result" in fresh ? fresh.result : null;

  const names = [...new Set(fields.map((x) => x.name))];
  const numbers = names.filter((name) => isNumeric(columnFormat(fields.find((x) => x.name === name)!)));
  const nameAt = (i: number) => fields[i]!.name;
  const set = (patch: Partial<ChartConfig>) => onConfig({ ...config, ...patch });
  const typeLabel: Record<ChartType, string> = { line: t(($) => $.chart.line), area: t(($) => $.chart.area), bar: t(($) => $.chart.bar), scatter: t(($) => $.chart.scatter) };
  const aggLabel = { none: t(($) => $.chart.none), sum: t(($) => $.chart.sum), avg: t(($) => $.chart.avg), count: t(($) => $.chart.count), min: t(($) => $.chart.min), max: t(($) => $.chart.max) };

  const full = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const compactly = new Intl.NumberFormat(locale, { notation: "compact", maximumSignificantDigits: 4 });
  const number = (v: number) => full.format(v);
  const tick = (v: number) => (Math.abs(v) >= 1e6 ? compactly : full).format(v);
  const xFormat = (v: unknown): string => {
    if (typeof v !== "number" || !result) return String(v ?? "");
    if (result.categories) return result.categories[Math.round(v)] ?? "";
    if (result.xKind === "number") return number(v);
    const iso = new Date(v).toISOString();
    return result.xKind === "time" ? iso.slice(11, 19) : iso.slice(0, result.xKind === "date" ? 10 : 19).replace("T", " ");
  };

  // The rows the drawing is over: the answer may be behind what is loaded now.
  const over = result?.rows ?? rows;
  const short = partial || over < rows;
  const note = short ? t(($) => $.chart.overPartial, { count: over, n: f.count(over) }) : t(($) => $.chart.over, { count: over, n: f.count(over) });
  const title = chart ? t(($) => $.chart.name, { type: typeLabel[chart.type], y: chart.agg === "none" ? chart.y.map(nameAt).join(", ") : `${aggLabel[chart.agg]} (${chart.y.map(nameAt).join(", ")})`, x: nameAt(chart.x), note }) : "";

  const save = async (kind: "svg" | "png") => {
    const svg = drawn.current && chartSvg(drawn.current, note);
    if (!svg) return;
    try {
      if (kind === "svg") download([svg.text], "chart.svg", "image/svg+xml");
      else download([await pngOf(svg)], "chart.png", "image/png");
    } catch {
      toast.add({ type: "error", title: t(($) => $.chart.exportFailed) });
    }
  };

  const state = (icon: ReactNode, heading: string, text?: string) => (
    <EmptyState className="flex-1" data-testid="db-chart-state">
      <EmptyStateIcon>{icon}</EmptyStateIcon>
      <EmptyStateTitle>{heading}</EmptyStateTitle>
      {text ? <EmptyStateDescription>{text}</EmptyStateDescription> : null}
    </EmptyState>
  );
  const select = (label: string, value: string, items: Record<string, string>, change: (v: string) => void) => (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Select size="small" items={items} value={value} onValueChange={(v) => v !== null && change(v as string)}>
        {Object.entries(items).map(([v, text]) => (
          <SelectItem key={v} value={v}>
            {text}
          </SelectItem>
        ))}
      </Select>
    </Field>
  );
  const columns = Object.fromEntries(names.map((n) => [n, n]));

  let body: ReactNode;
  if (rows === 0) body = streaming ? state(<Spinner label={null} />, t(($) => $.chart.loading)) : state(<Icon icon={List} />, t(($) => $.chart.noRows));
  else if (!chart) body = state(<Icon icon={List} />, t(($) => $.chart.nothing), t(($) => $.chart.nothingHint));
  else {
    let plot: ReactNode;
    if (fresh && "error" in fresh)
      plot = (
        <Alert intent="danger">
          <AlertTitle>{t(($) => $.chart.failed)}</AlertTitle>
          <AlertDescription className="font-mono">{fresh.error}</AlertDescription>
        </Alert>
      );
    else if (!result) plot = state(<Spinner label={null} />, t(($) => $.chart.loading));
    else {
      const notes = [
        result.skipped > 0 ? t(($) => $.chart.skipped, { count: result.skipped, n: f.count(result.skipped) }) : null,
        result.moreSeries ? t(($) => $.chart.moreSeries, { max: MAX_SERIES }) : null,
        result.moreX > 0 ? t(($) => $.chart.moreBars, { max: MAX_BARS, n: f.count(result.moreX) }) : null,
        result.reduced ? t(($) => $.chart.reduced) : null,
      ].filter(Boolean);
      plot = (
        <>
          <Chart ref={drawn} type={chart.type} data={result.data} x="x" series={result.series} legend aria-label={title} valueFormat={number} tickFormat={tick} xFormat={xFormat} />
          {notes.map((text) => (
            <p key={text} className="text-caption-1 text-fg-muted">
              {text}
            </p>
          ))}
        </>
      );
    }
    body = (
      <>
        <div className="grid grid-cols-2 gap-x-inline-md gap-y-stack-sm">
          <ToggleGroup aria-label={t(($) => $.chart.type)} size="small" className="col-span-2" value={[chart.type]} onValueChange={(v) => v[0] && set({ type: v[0] as ChartType })}>
            {CHART_TYPES.map((type) => (
              <ToggleGroupItem key={type} value={type}>
                {typeLabel[type]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {select(t(($) => $.chart.x), nameAt(chart.x), columns, (x) => set({ x }))}
          {select(t(($) => $.chart.series), chart.series === null ? "" : nameAt(chart.series), { "": t(($) => $.chart.noSeries), ...Object.fromEntries(names.filter((n) => n !== nameAt(chart.x)).map((n) => [n, n])) }, (v) => set({ series: v === "" ? null : v }))}
          <Field>
            <FieldLabel>{t(($) => $.chart.y)}</FieldLabel>
            <MultiSelect<string> size="small" items={numbers} value={chart.y.map(nameAt)} onValueChange={(y) => set({ y })} emptyMessage={t(($) => $.chart.noColumn)} clearLabel={t(($) => $.chart.clearY)} removeLabel={(name) => t(($) => $.chart.removeY, { name })}>
              {(name: string) => (
                <ComboboxItem key={name} value={name}>
                  {name}
                </ComboboxItem>
              )}
            </MultiSelect>
          </Field>
          {select(t(($) => $.chart.aggregation), chart.agg, Object.fromEntries(AGGREGATIONS.map((a) => [a, aggLabel[a]])), (agg) => set({ agg: agg as ChartConfig["agg"] & string }))}
        </div>
        {plot}
      </>
    );
  }

  return (
    <section aria-label={t(($) => $.chart.title)} className="flex w-1/2 max-w-panel-xl shrink-0 flex-col border-s border-border-subtle" data-testid="db-chart">
      <div className="flex items-center gap-inline-sm border-b border-border-subtle py-inset-xs ps-inset-md pe-inset-xs">
        <h3 className="min-w-0 flex-1 truncate text-body-1-strong text-fg">{t(($) => $.chart.title)}</h3>
        <DropdownMenu>
          <DropdownMenuTrigger render={<IconButton size="small" aria-label={t(($) => $.chart.more)} disabled={!result || result.data.length === 0} />}>
            <Icon icon={MoreHorizontal} />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onClick={() => void save("svg")}>{t(($) => $.chart.exportSvg)}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => void save("png")}>{t(($) => $.chart.exportPng)}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <IconButton size="small" aria-label={t(($) => $.chart.close)} onClick={() => set({ open: false })}>
          <Icon icon={Dismiss} />
        </IconButton>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-stack-md overflow-auto px-inset-md py-inset-sm">{body}</div>
      <div className="flex shrink-0 flex-wrap items-center gap-inline-sm border-t border-border-subtle px-inset-md py-stack-xs text-caption-1 text-fg-muted">
        {short ? <Icon icon={Warning} size="xs" tone="warning" /> : null}
        <span data-testid="db-chart-over">{note}</span>
        <span className="flex-1" />
        <span>{t(($) => $.chart.kept)}</span>
      </div>
    </section>
  );
}
