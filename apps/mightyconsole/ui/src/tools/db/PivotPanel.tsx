// Pivot and group-by beside the result's grid (DOC-19 §4.2; mockup databases-v02, a-pivot): over
// the loaded rows, computed in the Worker. "Run on the server" writes the same GROUP BY into a
// new query tab, which the person reads and runs.
import type { ArrowField, ArrowStream } from "@byterygon/ambidex/arrow";
import { columnFormat } from "@byterygon/data-grid";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Select, SelectItem } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/format";
import { useGridWords } from "@/i18n/provider";
import { List, Play } from "@/lib/icons";
import { type Agg, AGGS, PIVOT_COLUMNS, type PivotCell, type PivotResult, type PivotSpec } from "./analytics-data";
import { PanelState, SidePanel, useAnalysis, useLoadedNote } from "./analysis";
import { isNumeric } from "./chart-data";
import { pivotSql } from "./sql";

/** The choice, by column name, so it holds for the next run; an absent or gone one is chosen from the result. */
export interface PivotConfig {
  rows?: string;
  columns?: string | null;
  agg?: Agg;
  value?: string;
}

/** The choice against this result's columns. */
export function resolvePivot(config: PivotConfig, fields: readonly ArrowField[]): PivotSpec {
  const numbers = fields.flatMap((x, i) => (isNumeric(columnFormat(x)) ? [i] : []));
  const find = (name: string | null | undefined) => (typeof name === "string" ? fields.findIndex((x) => x.name === name) : -1);
  let rows = find(config.rows);
  if (rows < 0) rows = Math.max(0, fields.findIndex((_, i) => !numbers.includes(i)));
  const across = find(config.columns);
  const agg = numbers.length === 0 ? "count" : (config.agg ?? "sum");
  let value = find(config.value);
  if (!numbers.includes(value)) value = numbers.find((i) => i !== rows) ?? numbers[0] ?? -1;
  return { rows, columns: across < 0 || across === rows ? null : across, agg, value: agg === "count" ? null : value };
}

export interface PivotPanelProps {
  stream: ArrowStream<unknown>;
  fields: readonly ArrowField[];
  rows: number;
  streaming: boolean;
  partial: boolean;
  config: PivotConfig;
  onConfig(config: PivotConfig): void;
  /** The statement that gave the result, without its `;`. */
  statement: string | undefined;
  /** Writes the SQL into a new query tab; it does not run it. */
  onSql(sql: string): void;
  onClose(): void;
}

export function PivotPanel({ stream, fields, rows, streaming, partial, config, onConfig, statement, onSql, onClose }: PivotPanelProps) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const { locale } = useGridWords();
  const spec = resolvePivot(config, fields);
  const answer = useAnalysis<PivotResult>(stream, fields, { pivot: spec }, rows, streaming);
  const result = answer && "result" in answer ? answer.result : null;
  const { note, short } = useLoadedNote(result?.rows ?? rows, rows, partial);
  const nameAt = (i: number) => fields[i]!.name;
  const names = [...new Set(fields.map((x) => x.name))];
  const numbers = names.filter((n) => isNumeric(columnFormat(fields.find((x) => x.name === n)!)));
  const set = (patch: PivotConfig) => onConfig({ ...config, ...patch });
  const aggLabel: Record<Agg, string> = { count: t(($) => $.chart.count), sum: t(($) => $.chart.sum), avg: t(($) => $.chart.avg), min: t(($) => $.chart.min), max: t(($) => $.chart.max) };
  const used = [spec.rows, spec.columns, spec.value].filter((i): i is number => i !== null);
  // The server cannot tell two columns of one name apart in a subquery.
  const twice = used.find((i) => fields.filter((x) => x.name === nameAt(i)).length > 1);

  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 4 });
  // `min` and `max` are the column's own text: exact, whatever its size.
  const cell = (v: PivotCell) => (v === null ? "—" : typeof v === "string" ? v : `${result?.approx && (spec.agg === "sum" || spec.agg === "avg") ? "≈ " : ""}${number.format(v)}`);
  const header = (v: string | null) => (v === null ? "NULL" : v === "" ? t(($) => $.profile.emptyString) : v);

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

  const run = () => {
    if (!result || statement === undefined) return;
    onSql(
      pivotSql({
        statement,
        rows: nameAt(spec.rows),
        columns: spec.columns === null ? null : nameAt(spec.columns),
        values: result.columns,
        agg: spec.agg,
        value: spec.value === null ? null : nameAt(spec.value),
        asText: spec.columns !== null && columnFormat(fields[spec.columns]!).family === "json",
      }),
    );
  };

  const notes: string[] = [];
  if (result) {
    if (result.groupCount > result.groups.length) notes.push(t(($) => $.pivot.moreRows, { shown: f.count(result.groups.length), n: f.count(result.groupCount) }));
    if (result.ungrouped > 0) notes.push(t(($) => $.pivot.ungrouped, { count: result.ungrouped, n: f.count(result.ungrouped) }));
    if (result.uncolumned > 0) notes.push(t(($) => $.pivot.uncolumned, { count: result.uncolumned, n: f.count(result.uncolumned), max: PIVOT_COLUMNS }));
    if (result.skipped > 0) notes.push(t(($) => $.pivot.skipped, { count: result.skipped, n: f.count(result.skipped) }));
    if (result.approx && (spec.agg === "sum" || spec.agg === "avg")) notes.push(t(($) => $.profile.rounded));
  }

  return (
    <SidePanel testId="db-pivot" title={t(($) => $.pivot.title)} closeLabel={t(($) => $.pivot.close)} onClose={onClose} note={note} short={short}>
      <div className="grid grid-cols-2 gap-x-inline-md gap-y-stack-sm">
        {select(t(($) => $.pivot.rows), nameAt(spec.rows), columns, (v) => set({ rows: v }))}
        {select(t(($) => $.pivot.columns), spec.columns === null ? "" : nameAt(spec.columns), { "": t(($) => $.chart.noSeries), ...Object.fromEntries(names.filter((n) => n !== nameAt(spec.rows)).map((n) => [n, n])) }, (v) => set({ columns: v === "" ? null : v }))}
        {select(t(($) => $.chart.aggregation), spec.agg, Object.fromEntries((numbers.length > 0 ? AGGS : (["count"] as const)).map((a) => [a, aggLabel[a]])), (v) => set({ agg: v as Agg }))}
        {spec.value === null ? null : select(t(($) => $.pivot.values), nameAt(spec.value), Object.fromEntries(numbers.map((n) => [n, n])), (v) => set({ value: v }))}
      </div>
      {answer && "error" in answer ? (
        <Alert intent="danger">
          <AlertTitle>{t(($) => $.pivot.failed)}</AlertTitle>
          <AlertDescription className="font-mono">{answer.error}</AlertDescription>
        </Alert>
      ) : !result ? (
        rows === 0 && !streaming ? (
          <PanelState icon={<Icon icon={List} />} title={t(($) => $.pivot.noRows)} />
        ) : (
          <PanelState icon={<Spinner label={null} />} title={t(($) => $.chart.loading)} />
        )
      ) : (
        <>
          <Table size="extra-small" aria-label={t(($) => $.pivot.title)} className="shrink-0">
            <TableHeader>
              <TableRow>
                <TableHead>{nameAt(spec.rows)}</TableHead>
                {result.columns.map((v, i) => (
                  <TableHead key={i} align="end">
                    <span className="block max-w-24 truncate">{header(v)}</span>
                  </TableHead>
                ))}
                <TableHead align="end">{spec.columns === null ? aggLabel[spec.agg] : t(($) => $.pivot.total)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.groups.map((group, i) => (
                <TableRow key={i}>
                  <TableCell>
                    <span className="block max-w-panel-xs truncate">{header(group.key)}</span>
                  </TableCell>
                  {group.cells.map((v, j) => (
                    <TableCell key={j} className="text-end font-mono">
                      {cell(v)}
                    </TableCell>
                  ))}
                  <TableCell className="text-end font-mono text-body-1-strong">{cell(group.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {notes.map((text) => (
            <p key={text} className="text-caption-1 text-fg-muted">
              {text}
            </p>
          ))}
        </>
      )}
      <div className="flex flex-col items-start gap-stack-xs">
        <Button appearance="secondary" disabled={!result || statement === undefined || twice !== undefined} onClick={run}>
          <Icon icon={Play} /> {t(($) => $.pivot.runOnServer)}
        </Button>
        <p className="text-caption-1 text-fg-muted">{twice === undefined ? t(($) => $.pivot.runHint) : t(($) => $.pivot.twice, { name: nameAt(twice) })}</p>
      </div>
    </SidePanel>
  );
}
