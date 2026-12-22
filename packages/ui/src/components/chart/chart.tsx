import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from "react";
import { cn } from "@/lib/cn";
import { useUiStrings } from "@/lib/ui-strings";

// Bar, line, area and scatter charts drawn as SVG from data, in the colour-blind-safe chart.cat.1..8 roles
// (Base UI has no charts, and the project builds what it lacks itself rather than adding a chart
// library). Series differ by more than colour: lines and areas have their own dash pattern and
// marker shape, bars keep their order in each group and in the legend. The chart is one tab stop:
// arrow keys move a guide across the categories, and a tooltip and a polite live region say the
// values; a visually hidden table holds the data for screen readers (a summary above 1,000 rows).
// Long series are decimated to the plot's width (min and max per pixel), so 100,000 points draw
// as fast as 500. A `null` value is a gap (not zero); `NaN` is no point at all (a line connects over
// it). A scatter chart places numeric x values by their value. ChartSparkline is a tiny inline line for a table cell or a Stat.

/** Classes per variant prop. The manifest's `variants` lists the same keys; a test compares them. */
export const chartVariants = {} as const;

/** A categorical colour, chart.cat.1..8. */
export type ChartColor = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface ChartSeries {
  /** The data field with this series' numbers. */
  key: string;
  /** The name in the legend, tooltip and table. */
  label: string;
  /** chart.cat colour; by default the series' position (1, 2, …). */
  color?: ChartColor;
}

// Every colour class written out so Tailwind finds them.
const strokeClass: Record<ChartColor, string> = { 1: "stroke-chart-1", 2: "stroke-chart-2", 3: "stroke-chart-3", 4: "stroke-chart-4", 5: "stroke-chart-5", 6: "stroke-chart-6", 7: "stroke-chart-7", 8: "stroke-chart-8" };
const fillClass: Record<ChartColor, string> = { 1: "fill-chart-1", 2: "fill-chart-2", 3: "fill-chart-3", 4: "fill-chart-4", 5: "fill-chart-5", 6: "fill-chart-6", 7: "fill-chart-7", 8: "fill-chart-8" };
const softFillClass: Record<ChartColor, string> = { 1: "fill-chart-1/20", 2: "fill-chart-2/20", 3: "fill-chart-3/20", 4: "fill-chart-4/20", 5: "fill-chart-5/20", 6: "fill-chart-6/20", 7: "fill-chart-7/20", 8: "fill-chart-8/20" };

/** Dash patterns per series position, so lines differ without colour. */
const DASHES = [undefined, "6 3", "2 3", "8 3 2 3", "1 2", "10 4", "4 2 1 2 1 2", "3 6"];
const MARKERS = ["circle", "square", "triangle", "diamond", "circle", "square", "triangle", "diamond"] as const;

const classes = {
  root: "relative flex w-full min-w-0 flex-col gap-stack-sm font-sans text-caption-1 text-fg-muted",
  plot: [
    "relative h-panel-xs min-h-0 w-full rounded-sm outline-none",
    "focus-visible:outline-solid focus-visible:outline-[length:var(--by-ring-width)] focus-visible:outline-offset-[var(--by-ring-offset)] focus-visible:outline-ring",
  ],
  svg: "absolute inset-0 size-full overflow-visible",
  grid: "stroke-border-muted",
  axis: "stroke-border",
  tick: "fill-fg-muted text-caption-1 tabular-nums",
  guide: "stroke-border-strong",
  marker: "stroke-surface",
  tooltip: "pointer-events-none absolute z-[var(--by-z-tooltip)] flex min-w-panel-xs max-w-panel-sm flex-col gap-stack-xs rounded-lg border border-border-subtle bg-overlay p-inset-xs text-caption-1 text-fg shadow-flyout",
  tooltipTitle: "text-caption-1-strong text-fg",
  tooltipRow: "flex items-center gap-inline-sm",
  tooltipLabel: "min-w-0 flex-1 truncate text-fg-muted",
  tooltipValue: "tabular-nums text-fg",
  legend: "flex flex-wrap items-center gap-x-inline-lg gap-y-stack-xs text-caption-1 text-fg",
  legendItem: "inline-flex min-w-0 items-center gap-inline-xs",
  legendLabel: "truncate",
  swatch: "h-track w-icon-md shrink-0 overflow-visible",
  empty: "flex h-panel-xs items-center justify-center rounded-lg border border-dashed border-border-subtle text-body-1 text-fg-muted",
  hidden: "sr-only",
  sparkline: "inline-block h-control-xs w-panel-xs shrink-0 overflow-visible align-middle",
} as const;

/** Ticks at 1, 2 or 5 × 10^n covering [min, max], about `count` of them. Exported for tests. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
  if (min === max) {
    if (min === 0) return [0, 1];
    [min, max] = min > 0 ? [0, min] : [min, 0];
  }
  const raw = (max - min) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? 10 * power;
  const start = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let value = start; value <= max + step * 1e-9; value += step) ticks.push(Number(value.toPrecision(12)));
  if (ticks[ticks.length - 1]! < max) ticks.push(Number((ticks[ticks.length - 1]! + step).toPrecision(12)));
  return ticks;
}

/** Indices to draw for a series of `length` points over `width` px: every point, or the min and max of each pixel column. Exported for tests. */
export function decimate(values: readonly (number | null)[], width: number): number[] {
  const n = values.length;
  const columns = Math.max(1, Math.floor(width));
  if (n <= columns * 2) return values.map((_, i) => i);
  const out: number[] = [];
  for (let c = 0; c < columns; c += 1) {
    const from = Math.floor((c * n) / columns);
    const to = Math.max(from + 1, Math.floor(((c + 1) * n) / columns));
    let lo = -1;
    let hi = -1;
    for (let i = from; i < to; i += 1) {
      const v = values[i]!;
      if (v === null || !Number.isFinite(v)) continue;
      if (lo < 0 || v < values[lo]!) lo = i;
      if (hi < 0 || v > values[hi]!) hi = i;
    }
    // A column with no number keeps its gap.
    if (lo < 0) out.push(values.slice(from, to).indexOf(null) < 0 ? from : from + values.slice(from, to).indexOf(null));
    else if (lo === hi) out.push(lo);
    else out.push(Math.min(lo, hi), Math.max(lo, hi));
  }
  return out;
}

/** null is a gap, NaN is no point; anything else that is not a number counts as 0. */
const num = (value: unknown): number | null => (value === null ? null : typeof value === "number" && (Number.isFinite(value) || Number.isNaN(value)) ? value : 0);
const has = (v: number | null): v is number => v !== null && !Number.isNaN(v);
/** Lowest and highest number, `null` when there is none. A loop: spreading a long series overflows the stack. */
function extent(values: readonly (number | null)[]): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v === null || Number.isNaN(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo > hi ? null : [lo, hi];
}

const formatValue = (locale: string | undefined) => (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 2 });

function markerPath(shape: (typeof MARKERS)[number], x: number, y: number): string {
  const r = 3.5;
  if (shape === "square") return `M${x - r} ${y - r}h${r * 2}v${r * 2}h${-r * 2}Z`;
  if (shape === "triangle") return `M${x} ${y - r - 1}L${x + r + 1} ${y + r}H${x - r - 1}Z`;
  if (shape === "diamond") return `M${x} ${y - r - 1}L${x + r + 1} ${y}L${x} ${y + r + 1}L${x - r - 1} ${y}Z`;
  return `M${x - r} ${y}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z`;
}

function Marker({ shape, x, y, className }: { shape: (typeof MARKERS)[number]; x: number; y: number; className: string }) {
  const r = 3.5;
  if (shape === "square") return <rect x={x - r} y={y - r} width={r * 2} height={r * 2} className={className} />;
  if (shape === "circle") return <circle cx={x} cy={y} r={r} className={className} />;
  return <path d={markerPath(shape, x, y)} className={className} />;
}

export interface ChartProps {
  /** bar (grouped or stacked), line, area, or scatter (markers; numeric x values place them). */
  type?: "bar" | "line" | "area" | "scatter";
  /** One object per category, with the `x` field and each series' field. */
  data?: readonly Record<string, unknown>[];
  /** The field that names each category (the x axis). */
  x?: string;
  /** The series to draw. */
  series?: readonly ChartSeries[];
  /** Stacks bars or areas instead of grouping or overlapping them. */
  stacked?: boolean;
  /** Formats values on the axis, in the tooltip and the table. */
  valueFormat?: (value: number) => string;
  /** Formats the axis ticks, when they should be shorter than `valueFormat`. */
  tickFormat?: (value: number) => string;
  /** Formats categories. */
  xFormat?: (value: unknown) => string;
  /** Shows the legend (default: more than one series). */
  legend?: boolean;
  /** Horizontal grid lines at the ticks. */
  grid?: boolean;
  /** Marks a category (controlled), as the keyboard and pointer do; null for none. */
  activeIndex?: number | null;
  /** The category marked at first (uncontrolled; previews). */
  defaultActiveIndex?: number | null;
  /** Called when the marked category changes. */
  onActiveIndexChange?: (index: number | null) => void;
  /** The chart's name: what it shows ("Queries per hour, last 24 hours"). Required. */
  "aria-label": string;
  /** Shown when there is no data. */
  emptyText?: ReactNode;
  /** Extra classes on the root (the plot is h-panel-xs; override with [&_[data-slot=chart-plot]]:h-…), merged after the component's own. */
  className?: string;
  /** Reaches the root. */
  ref?: Ref<HTMLDivElement>;
}

/** A bar, line, area or scatter chart drawn from data, with axes, legend, tooltip, keyboard reading and a hidden data table. */
export function Chart({
  type = "bar",
  data = [],
  x = "x",
  series = [],
  stacked = false,
  valueFormat: valueFormatProp,
  tickFormat: tickFormatProp,
  xFormat = (value: unknown) => String(value ?? ""),
  legend,
  grid = true,
  activeIndex: activeProp,
  defaultActiveIndex = null,
  onActiveIndexChange,
  "aria-label": label,
  emptyText: emptyTextProp,
  className,
  ref,
}: ChartProps) {
  const { s: words, locale } = useUiStrings();
  const valueFormat = valueFormatProp ?? formatValue(locale);
  const tickFormat = tickFormatProp ?? valueFormat;
  const emptyText = emptyTextProp === undefined ? words.chartNoData : emptyTextProp;
  const id = useId();
  const plot = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 480, height: 240 });
  useEffect(() => {
    const element = plot.current;
    if (!element) return undefined;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width && height) setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [data.length]);

  const [activeState, setActiveState] = useState<number | null>(defaultActiveIndex);
  const active = activeProp === undefined ? activeState : activeProp;
  const setActive = useCallback(
    (index: number | null) => {
      if (activeProp === undefined) setActiveState(index);
      onActiveIndexChange?.(index);
    },
    [activeProp, onActiveIndexChange],
  );

  const colours = series.map((s, i) => s.color ?? (((i % 8) + 1) as ChartColor));
  const columns = useMemo(() => series.map((s) => data.map((row) => num(row[s.key]))), [data, series]);
  const stackedTops = useMemo(() => {
    if (!stacked) return null;
    return data.map((_, i) => {
      let sum = 0;
      return columns.map((col) => (sum += col[i] || 0));
    });
  }, [stacked, data, columns]);

  const { min, max } = useMemo(() => {
    let lo = 0;
    let hi = 0;
    if (stackedTops) for (const tops of stackedTops) for (const v of tops) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
    else for (const col of columns) for (const v of col) if (has(v)) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
    return { min: lo, max: hi };
  }, [columns, stackedTops]);
  const ticks = useMemo(() => niceTicks(min, max), [min, max]);
  const yMin = ticks[0]!;
  const yMax = ticks[ticks.length - 1]!;

  const longestTick = Math.max(...ticks.map((t) => tickFormat(t).length));
  const margin = { top: 8, right: 8, bottom: 24, left: Math.min(96, 12 + longestTick * 7) };
  const plotW = Math.max(1, size.width - margin.left - margin.right);
  const plotH = Math.max(1, size.height - margin.top - margin.bottom);
  const band = plotW / Math.max(1, data.length);
  // A scatter chart places numeric x values by value, with room for the outermost markers.
  const xs = useMemo(() => (type === "scatter" && data.length > 0 && data.every((row) => Number.isFinite(row[x])) ? data.map((row) => row[x] as number) : null), [type, data, x]);
  const [xMin, xMax] = useMemo(() => (xs ? xs.reduce(([lo, hi], v) => [Math.min(lo, v), Math.max(hi, v)], [Infinity, -Infinity]) : [0, 0]), [xs]);
  const xOf = (v: number) => margin.left + 8 + (xMax === xMin ? 0.5 : (v - xMin) / (xMax - xMin)) * Math.max(1, plotW - 16);
  const xAt = (i: number) => (xs ? xOf(xs[i]!) : margin.left + (i + 0.5) * band);
  const say = (v: number | null) => (has(v) ? valueFormat(v) : "—");
  const yAt = (v: number) => margin.top + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH;
  // About 7 px a character, so long names (a date with its time) do not run into each other.
  const labelStep = Math.max(1, Math.ceil((data.length * Math.max(64, data.length ? xFormat(data[0]![x]).length * 7 + 12 : 0)) / plotW));

  const announce = active !== null && data[active] ? `${xFormat(data[active]![x])}: ${series.map((s, k) => `${s.label} ${say(columns[k]![active]!)}`).join(", ")}` : "";

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const at = event.clientX - rect.left;
    let index = Math.floor((at - margin.left) / band);
    if (xs) index = at < margin.left || at > margin.left + plotW ? -1 : xs.reduce((best, _, i) => (Math.abs(xAt(i) - at) < Math.abs(xAt(best) - at) ? i : best), 0);
    setActive(index >= 0 && index < data.length ? index : null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!data.length) return;
    const current = active ?? -1;
    const next = event.key === "ArrowRight" ? Math.min(data.length - 1, current + 1) : event.key === "ArrowLeft" ? Math.max(0, current < 0 ? 0 : current - 1) : event.key === "Home" ? 0 : event.key === "End" ? data.length - 1 : event.key === "Escape" ? null : undefined;
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
  };

  const showLegend = legend ?? series.length > 1;
  const empty = data.length === 0 || series.length === 0;

  const marks: ReactNode[] = [];
  if (!empty && type === "bar") {
    const inner = band * 0.72;
    data.forEach((_, i) => {
      if (stacked) {
        let base = 0;
        series.forEach((s, k) => {
          const v = columns[k]![i] || 0;
          const top = base + v;
          marks.push(<rect key={`${s.key}-${i}`} x={xAt(i) - inner / 2} y={yAt(Math.max(base, top))} width={inner} height={Math.abs(yAt(base) - yAt(top))} className={fillClass[colours[k]!]} />);
          base = top;
        });
      } else {
        const w = inner / series.length;
        series.forEach((s, k) => {
          const v = columns[k]![i] || 0;
          marks.push(<rect key={`${s.key}-${i}`} x={xAt(i) - inner / 2 + k * w} y={yAt(Math.max(0, v))} width={Math.max(1, w - 1)} height={Math.abs(yAt(0) - yAt(v))} className={fillClass[colours[k]!]} />);
        });
      }
    });
  } else if (!empty && type === "scatter") {
    series.forEach((s, k) => {
      const d = columns[k]!.map((v, i) => (has(v) ? markerPath(MARKERS[k % MARKERS.length]!, Number(xAt(i).toFixed(1)), Number(yAt(v).toFixed(1))) : "")).join("");
      marks.push(<path key={s.key} data-slot="chart-points" d={d} className={fillClass[colours[k]!]} />);
    });
  } else if (!empty) {
    series.forEach((s, k) => {
      const values = stackedTops ? stackedTops.map((tops) => tops[k]!) : columns[k]!;
      const floor = stackedTops && k > 0 ? stackedTops.map((tops) => tops[k - 1]!) : null;
      // The runs between gaps; points that are absent (NaN) are skipped over.
      const runs: number[][] = [[]];
      for (const i of decimate(values, plotW)) {
        if (values[i] === null) runs.push([]);
        else if (has(values[i]!)) runs[runs.length - 1]!.push(i);
      }
      const point = (i: number, v: number) => `${xAt(i).toFixed(1)} ${yAt(v).toFixed(1)}`;
      let line = "";
      let area = "";
      for (const run of runs) {
        if (run.length === 0) continue;
        const part = run.map((i, j) => `${j ? "L" : "M"}${point(i, values[i]!)}`).join("");
        line += part;
        const back = floor ? [...run].reverse().map((i) => `L${point(i, floor[i]!)}`).join("") : `L${point(run[run.length - 1]!, 0)}L${point(run[0]!, 0)}`;
        area += `${part}${back}Z`;
      }
      if (type === "area") marks.push(<path key={`${s.key}-area`} d={area} className={softFillClass[colours[k]!]} />);
      marks.push(<path key={`${s.key}-line`} d={line} fill="none" strokeWidth={2} strokeLinejoin="round" strokeDasharray={DASHES[k % DASHES.length]} className={strokeClass[colours[k]!]} />);
      // Markers on a short series, and always on a point with a gap on both sides (a line alone would not show it).
      for (const run of runs)
        if (data.length <= 60 || run.length === 1) run.forEach((i) => marks.push(<Marker key={`${s.key}-m${i}`} shape={MARKERS[k % MARKERS.length]!} x={xAt(i)} y={yAt(values[i]!)} className={cn(classes.marker, fillClass[colours[k]!])} />));
    });
  }

  const tooltipLeft = active !== null ? Math.min(Math.max(0, xAt(active) + 12), Math.max(0, size.width - 200)) : 0;

  return (
    <div ref={ref} data-slot="chart" data-type={type} className={cn(classes.root, className)}>
      {empty ? (
        <div data-slot="chart-empty" role="img" aria-label={words.chartEmpty(String(label))} className={classes.empty}>
          {emptyText}
        </div>
      ) : (
        <div
          ref={plot}
          data-slot="chart-plot"
          role="group"
          aria-roledescription={words.chartRole}
          aria-label={label}
          aria-describedby={`${id}-table`}
          tabIndex={0}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setActive(null)}
          onKeyDown={onKeyDown}
          onBlur={() => setActive(null)}
          className={cn(classes.plot)}
        >
          <svg aria-hidden="true" className={classes.svg} viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="none">
            {ticks.map((t) => (
              <g key={t}>
                {grid ? <line x1={margin.left} x2={margin.left + plotW} y1={yAt(t)} y2={yAt(t)} className={classes.grid} /> : null}
                <text x={margin.left - 6} y={yAt(t)} dy="0.32em" textAnchor="end" className={classes.tick}>
                  {tickFormat(t)}
                </text>
              </g>
            ))}
            <line x1={margin.left} x2={margin.left + plotW} y1={yAt(Math.max(yMin, Math.min(0, yMax)))} y2={yAt(Math.max(yMin, Math.min(0, yMax)))} className={classes.axis} />
            {xs
              ? (xFormat(xMin).length > 12 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).map((f) => {
                  const v = xMin + (xMax - xMin) * f;
                  return (
                    <text key={f} x={xOf(v)} y={margin.top + plotH + 16} textAnchor={f === 0 ? "start" : f === 1 ? "end" : "middle"} className={classes.tick}>
                      {xFormat(v)}
                    </text>
                  );
                })
              : data.map((row, i) =>
              i % labelStep === 0 ? (
                <text key={i} x={xAt(i)} y={margin.top + plotH + 16} textAnchor="middle" className={classes.tick}>
                  {xFormat(row[x])}
                </text>
              ) : null,
            )}
            {active !== null && data[active] ? <line data-slot="chart-guide" x1={xAt(active)} x2={xAt(active)} y1={margin.top} y2={margin.top + plotH} className={classes.guide} /> : null}
            {marks}
          </svg>
          {active !== null && data[active] ? (
            <ChartTooltip style={{ left: tooltipLeft, top: margin.top }} title={xFormat(data[active]![x])}>
              {series.map((s, k) => (
                <div key={s.key} className={classes.tooltipRow}>
                  <LegendSwatch type={type} color={colours[k]!} index={k} />
                  <span className={classes.tooltipLabel}>{s.label}</span>
                  <span className={classes.tooltipValue}>{say(columns[k]![active]!)}</span>
                </div>
              ))}
            </ChartTooltip>
          ) : null}
        </div>
      )}
      {showLegend && !empty ? (
        <ChartLegend>
          {series.map((s, k) => (
            <li key={s.key} className={classes.legendItem}>
              <LegendSwatch type={type} color={colours[k]!} index={k} />
              <span className={classes.legendLabel}>{s.label}</span>
            </li>
          ))}
        </ChartLegend>
      ) : null}
      <div role="status" aria-live="polite" className={classes.hidden}>
        {announce}
      </div>
      {!empty ? (
        data.length <= 1000 ? (
          <table id={`${id}-table`} className={classes.hidden}>
            <caption>{label}</caption>
            <thead>
              <tr>
                <th scope="col">{x}</th>
                {series.map((s) => (
                  <th key={s.key} scope="col">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((row, i) => (
                <tr key={i}>
                  <th scope="row">{xFormat(row[x])}</th>
                  {series.map((s, k) => (
                    <td key={s.key}>{say(columns[k]![i]!)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p id={`${id}-table`} className={classes.hidden}>
            {words.chartPoints(data.length, data.length.toLocaleString(locale), series.map((item, k) => words.chartSeries(item.label, say(extent(columns[k]!)?.[0] ?? null), say(extent(columns[k]!)?.[1] ?? null))).join(". "))}
          </p>
        )
      ) : null}
    </div>
  );
}

function LegendSwatch({ type, color, index }: { type: NonNullable<ChartProps["type"]>; color: ChartColor; index: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 4" className={classes.swatch}>
      {type === "bar" ? (
        <rect x="0" y="-2" width="16" height="8" rx="1" className={fillClass[color]} />
      ) : type === "scatter" ? (
        <path d={markerPath(MARKERS[index % MARKERS.length]!, 8, 2)} className={fillClass[color]} />
      ) : (
        <line x1="0" x2="16" y1="2" y2="2" strokeWidth="3" strokeDasharray={DASHES[index % DASHES.length]} className={strokeClass[color]} />
      )}
    </svg>
  );
}

export interface ChartLegendProps {
  children?: ReactNode;
  className?: string;
}

/** The legend under the plot, a list of each series' swatch (its colour and dash) and name; Chart renders it. */
export function ChartLegend({ children, className }: ChartLegendProps) {
  const { s } = useUiStrings();
  return (
    <ul data-slot="chart-legend" aria-label={s.chartLegend} className={cn(classes.legend, className)}>
      {children}
    </ul>
  );
}

export interface ChartTooltipProps {
  title?: ReactNode;
  children?: ReactNode;
  style?: CSSProperties;
  className?: string;
}

/** The box beside the guide with the category and each series' value; Chart renders it. */
export function ChartTooltip({ title, children, style, className }: ChartTooltipProps) {
  return (
    <div data-slot="chart-tooltip" aria-hidden="true" style={style} className={cn(classes.tooltip, className)}>
      {title !== undefined ? <div className={classes.tooltipTitle}>{title}</div> : null}
      {children}
    </div>
  );
}

export interface ChartSparklineProps {
  /** The numbers, oldest first. */
  values: readonly number[];
  /** What they are ("Queries per minute"); the summary screen readers hear starts with it. */
  "aria-label": string;
  /** chart.cat colour. */
  color?: ChartColor;
  /** Fills under the line. */
  area?: boolean;
  /** Formats the first, last, lowest and highest values in the summary. */
  valueFormat?: (value: number) => string;
  /** Extra classes (the size: h-control-xs w-panel-xs by default). */
  className?: string;
}

/** A tiny inline line (role="img") for a table cell, a Stat or a card; its label says the range in words. */
export function ChartSparkline({ values, "aria-label": label, color = 1, area = false, valueFormat: valueFormatProp, className }: ChartSparklineProps) {
  const { s, locale } = useUiStrings();
  const valueFormat = valueFormatProp ?? formatValue(locale);
  const w = 100;
  const h = 24;
  const [lo, hi] = extent(values) ?? [0, 0];
  const keep = decimate(values, 200);
  const xAt = (i: number) => (values.length > 1 ? (i / (values.length - 1)) * w : w / 2);
  const yAt = (v: number) => h - 2 - ((v - lo) / (hi - lo || 1)) * (h - 4);
  const line = keep.map((i, j) => `${j ? "L" : "M"}${xAt(i).toFixed(2)} ${yAt(values[i]!).toFixed(2)}`).join("");
  const summary = values.length ? s.chartSparkline(label, valueFormat(values[0]!), valueFormat(values[values.length - 1]!), valueFormat(lo), valueFormat(hi)) : s.chartEmpty(label);
  return (
    <svg data-slot="chart-sparkline" role="img" aria-label={summary} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={cn(classes.sparkline, className)}>
      {area && values.length ? <path d={`${line}L${w} ${h}L0 ${h}Z`} className={softFillClass[color]} /> : null}
      {values.length ? <path d={line} fill="none" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" className={strokeClass[color]} /> : null}
    </svg>
  );
}
