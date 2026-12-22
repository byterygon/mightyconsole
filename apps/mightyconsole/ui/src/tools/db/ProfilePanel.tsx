// Column profile beside the result's grid (DOC-19 §4.2; mockup databases-v02, a-profile): the
// figures of one column over the loaded rows, computed in the Worker (analytics-data.ts).
import type { ArrowField, ArrowStream } from "@byterygon/ambidex/arrow";
import { columnFormat } from "@byterygon/data-grid";
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Select, SelectItem } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useFormat } from "@/i18n/format";
import { useGridWords } from "@/i18n/provider";
import { List } from "@/lib/icons";
import type { ProfileResult } from "./analytics-data";
import { PanelState, SidePanel, useAnalysis, useLoadedNote } from "./analysis";

export interface ProfilePanelProps {
  stream: ArrowStream<unknown>;
  fields: readonly ArrowField[];
  /** Rows loaded. */
  rows: number;
  streaming: boolean;
  /** The statement had more rows than are loaded. */
  partial: boolean;
  /** Index into `fields`. */
  column: number;
  onColumn(column: number): void;
  onClose(): void;
}

/** Each column by its place in the result, named (twice the same name is told apart by the place). */
export function columnItems(fields: readonly ArrowField[]): Record<string, string> {
  return Object.fromEntries(fields.map((x, i) => [String(i), fields.some((o, j) => j !== i && o.name === x.name) ? `${x.name} (${i + 1})` : x.name]));
}

export function ProfilePanel({ stream, fields, rows, streaming, partial, column, onColumn, onClose }: ProfilePanelProps) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const { locale } = useGridWords();
  const at = column < fields.length ? column : 0;
  const answer = useAnalysis<ProfileResult>(stream, fields, { profile: at }, rows, streaming);
  const result = answer && "result" in answer ? answer.result : null;
  const { note, short } = useLoadedNote(result?.rows ?? rows, rows, partial);
  const format = columnFormat(fields[at]!);
  const items = columnItems(fields);
  const mean = new Intl.NumberFormat(locale, { maximumFractionDigits: 4 });

  const facts: [string, ReactNode][] = [];
  const notes: string[] = [];
  if (result) {
    const value = (text: string | null) =>
      text === null ? (
        "—"
      ) : (
        <span className="block truncate font-mono" title={text.slice(0, 200)}>
          {text}
        </span>
      );
    const about = (text: string, approx: boolean) => (approx ? `≈ ${text}` : text);
    facts.push([t(($) => $.profile.rows), f.count(result.rows)], ["NULL", f.count(result.nulls)], [t(($) => $.profile.distinct), about(f.count(result.distinct), result.distinctApprox)]);
    if (result.kind === "number" || result.kind === "datetime") facts.push([t(($) => $.chart.min), value(result.min)], [t(($) => $.chart.max), value(result.max)]);
    if (result.kind === "number") facts.push([t(($) => $.profile.mean), result.mean === null ? "—" : about(mean.format(result.mean), result.meanApprox)]);
    if (result.kind === "text")
      facts.push([t(($) => $.profile.emptyStrings), f.count(result.empty)], [t(($) => $.profile.shortest), result.shortest === null ? "—" : f.count(result.shortest)], [t(($) => $.profile.longest), result.longest === null ? "—" : f.count(result.longest)]);
    if (result.distinctApprox) notes.push(t(($) => $.profile.distinctApprox));
    if (result.meanApprox) notes.push(t(($) => $.profile.rounded));
    if (result.skipped > 0) notes.push(t(($) => $.profile.skipped, { count: result.skipped, n: f.count(result.skipped) }));
  }
  const most = result?.top[0]?.count ?? 0;
  const tallest = result ? Math.max(0, ...result.histogram) : 0;

  return (
    <SidePanel testId="db-profile" title={t(($) => $.profile.title)} closeLabel={t(($) => $.profile.close)} onClose={onClose} note={note} short={short}>
      <Field>
        <FieldLabel>{t(($) => $.profile.column)}</FieldLabel>
        <Select size="small" items={items} value={String(at)} onValueChange={(v) => v !== null && onColumn(Number(v))}>
          {Object.entries(items).map(([v, name]) => (
            <SelectItem key={v} value={v}>
              {name}
            </SelectItem>
          ))}
        </Select>
      </Field>
      <div>
        <Badge variant="neutral" appearance="tint">
          {format.label}
        </Badge>
      </div>
      {answer && "error" in answer ? (
        <Alert intent="danger">
          <AlertTitle>{t(($) => $.profile.failed)}</AlertTitle>
          <AlertDescription className="font-mono">{answer.error}</AlertDescription>
        </Alert>
      ) : !result ? (
        rows === 0 && !streaming ? (
          <PanelState icon={<Icon icon={List} />} title={t(($) => $.profile.noRows)} />
        ) : (
          <PanelState icon={<Spinner label={null} />} title={t(($) => $.chart.loading)} />
        )
      ) : (
        <>
          <DescriptionList>
            {facts.map(([term, v]) => (
              <DescriptionListItem key={term}>
                <DescriptionListTerm>{term}</DescriptionListTerm>
                <DescriptionListDetails>{v}</DescriptionListDetails>
              </DescriptionListItem>
            ))}
          </DescriptionList>
          {result.histogram.length > 0 ? (
            <figure className="flex flex-col gap-stack-xs">
              <figcaption className="text-caption-1 text-fg-muted">{t(($) => $.profile.histogram)}</figcaption>
              <div className="flex h-24 items-end gap-px border-b border-border-strong" role="img" aria-label={t(($) => $.profile.histogramName, { count: result.histogram.length, from: result.from, to: result.to, max: f.count(tallest) })}>
                {result.histogram.map((n, i) => (
                  <span key={i} title={f.count(n)} className="min-h-px flex-1" style={{ height: `${(n / tallest) * 100}%`, background: "var(--by-chart-cat-1)" }} />
                ))}
              </div>
              <div className="flex justify-between gap-inline-md text-caption-1 text-fg-muted tabular-nums">
                <span className="truncate">{result.from}</span>
                <span className="truncate">{result.histogram.length > 1 ? result.to : ""}</span>
              </div>
            </figure>
          ) : null}
          {result.distinct > 0 ? (
            <div className="flex flex-col gap-stack-xs">
              <h4 className="text-caption-1 text-fg-muted">{t(($) => $.profile.top)}</h4>
              {result.topError > 0 ? <p className="text-caption-1 text-fg-muted">{result.top.length > 0 ? t(($) => $.profile.topApprox, { n: f.count(result.topError) }) : t(($) => $.profile.topNone)}</p> : null}
              <ol className="flex flex-col gap-stack-xs text-caption-1">
                {result.top.map((x) => (
                  <li key={x.value} className="grid grid-cols-4 items-center gap-inline-md">
                    <span className="col-span-2 truncate font-mono" title={x.value}>
                      {x.value === "" ? t(($) => $.profile.emptyString) : x.value}
                    </span>
                    <span aria-hidden="true">
                      <span className="block h-2" style={{ width: `${(x.count / most) * 100}%`, background: "var(--by-chart-cat-1)" }} />
                    </span>
                    <span className="text-end text-fg-muted tabular-nums">{f.count(x.count)}</span>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
          {notes.map((text) => (
            <p key={text} className="text-caption-1 text-fg-muted">
              {text}
            </p>
          ))}
        </>
      )}
    </SidePanel>
  );
}
