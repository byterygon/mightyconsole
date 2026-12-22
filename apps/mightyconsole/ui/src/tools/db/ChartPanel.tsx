// Chart beside the result's grid (DOC-19 §4.1; mockup databases-v02, a-chart): type, X, series,
// Y and aggregation over the loaded rows. The selected columns of the loaded Arrow batches go to
// a Worker (analysis.tsx), which groups and reduces them; the Byterygon Chart draws the answer.
// Every figure is over the loaded rows and says so.
import type { ArrowField, ArrowStream } from "@byterygon/ambidex/arrow";
import { columnFormat } from "@byterygon/data-grid";
import { type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Chart } from "@/components/ui/chart";
import { ComboboxItem } from "@/components/ui/combobox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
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
import { List, MoreHorizontal } from "@/lib/icons";
import { PanelState, SidePanel, useAnalysis, useLoadedNote } from "./analysis";
import { AGGREGATIONS, CHART_TYPES, type ChartConfig, type ChartResult, type ChartType, isNumeric, MAX_BARS, MAX_SERIES, resolveChart } from "./chart-data";
import { chartSvg, pngOf } from "./chart-image";
import { download } from "./download";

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
  const fresh = useAnalysis<ChartResult>(stream, fields, chart && { chart }, rows, streaming);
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

  const { note, short } = useLoadedNote(result?.rows ?? rows, rows, partial);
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

  const state = (icon: ReactNode, heading: string, text?: string) => <PanelState icon={icon} title={heading} {...(text ? { text } : {})} />;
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
    <SidePanel
      testId="db-chart"
      title={t(($) => $.chart.title)}
      closeLabel={t(($) => $.chart.close)}
      onClose={() => set({ open: false })}
      actions={
        <DropdownMenu>
          <DropdownMenuTrigger render={<IconButton size="small" aria-label={t(($) => $.chart.more)} disabled={!result || result.data.length === 0} />}>
            <Icon icon={MoreHorizontal} />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onClick={() => void save("svg")}>{t(($) => $.chart.exportSvg)}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => void save("png")}>{t(($) => $.chart.exportPng)}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      }
      note={note}
      short={short}
      aside={<span>{t(($) => $.chart.kept)}</span>}
    >
      {body}
    </SidePanel>
  );
}
