// The plan of a statement (DOC-19 §3.2; mockup p-tree, p-table, p-json), in the query tab's result
// region: the steps as a tree or a table with the selected step's facts beside them, or the JSON
// as PostgreSQL wrote it. The slowest step and the worst row estimate carry a word, not only a
// colour. The plan holds the statement's literals: it stays in this page and goes nowhere else.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { DiagramCanvas, type DiagramCanvasEdge } from "@/components/ui/diagram-canvas";
import { Icon } from "@/components/ui/icon";
import { JsonView } from "@/app/json-view";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { DbQuerySummary } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { Clock, Copy } from "@/lib/icons";
import { type Plan, type PlanStep, STEP, placeSteps, planValue, readPlan } from "./plan";

type View = "tree" | "table" | "json";

/** A condition can be as long as the statement: the panel shows its start, the JSON has all of it. */
const MAX_FACT = 500;

export interface PlanViewProps {
  json: string;
  analyze: boolean;
  summary: DbQuerySummary;
  at: Date;
}

export function PlanView({ json, analyze, summary, at }: PlanViewProps) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const plan = useMemo(() => readPlan(json), [json]);
  const drawn = typeof plan === "string" ? null : plan;
  const value = useMemo(() => planValue(json), [json]);
  const [view, setView] = useState<View>("tree");
  const [selected, setSelected] = useState(() => drawn?.slowest ?? 0);
  const [copied, setCopied] = useState(false);
  const shown = drawn ? view : "json";
  const ms = f.milliseconds;
  const parallel = drawn?.steps.some((s) => s.processes !== null) ?? false;
  const badges = (s: PlanStep, p: Plan) => (
    <>
      {p.slowest === s.id ? (
        <Badge variant="warning" appearance="tint" size="sm">
          {t(($) => $.plan.slowest)}
        </Badge>
      ) : null}
      {p.worst?.id === s.id ? (
        <Badge variant="warning" appearance="tint" size="sm">
          {t(($) => $.plan.worst, { n: f.count(Math.round(p.worst!.factor)) })}
        </Badge>
      ) : null}
    </>
  );
  const rowsOf = (s: PlanStep) =>
    s.actualRows !== null
      ? t(($) => $.plan.rowsBoth, { actual: f.count(s.actualRows!), estimated: f.count(s.estimatedRows ?? 0) })
      : analyze
        ? t(($) => $.plan.neverRan)
        : t(($) => $.plan.rowsEstimated, { estimated: f.count(s.estimatedRows ?? 0) });

  const diagram = useMemo(() => {
    if (!drawn) return null;
    const at = placeSteps(drawn.steps);
    const nodes = drawn.steps.map((s) => ({
      id: String(s.id),
      step: s,
      label: [s.type, s.relation, drawn.slowest === s.id ? t(($) => $.plan.slowest) : "", drawn.worst?.id === s.id ? t(($) => $.plan.worst, { n: Math.round(drawn.worst!.factor) }) : ""].filter(Boolean).join(", "),
      width: STEP.width,
      height: STEP.height,
      ...at[s.id]!,
    }));
    const edges: DiagramCanvasEdge[] = drawn.steps.flatMap((s) => {
      if (s.parent === null) return [];
      const from = at[s.parent]!;
      const to = at[s.id]!;
      const x1 = from.x + STEP.width / 2;
      const y1 = from.y + STEP.height;
      const x2 = to.x + STEP.width / 2;
      const bend = STEP.gapY / 2;
      return [{ id: `e${s.id}`, source: String(s.parent), target: String(s.id), path: `M${x1} ${y1}C${x1} ${y1 + bend} ${x2} ${to.y - bend} ${x2} ${to.y}` }];
    });
    return { nodes, edges };
  }, [drawn, t]);

  const step = drawn?.steps[selected];
  const short = (text: string | null) => (text !== null && text.length > MAX_FACT ? t(($) => $.plan.cut, { start: text.slice(0, MAX_FACT) }) : text);
  const facts: [string, string][] = step
    ? (
        [
          [t(($) => $.plan.rows), rowsOf(step)],
          [t(($) => $.plan.time), step.time === null ? null : ms(step.time)],
          [t(($) => $.plan.ownTime), step.ownTime === null ? null : t(($) => $.plan.ownShare, { time: ms(step.ownTime!), p: step.share ?? 0 })],
          [t(($) => $.plan.processes), step.processes === null ? null : f.count(step.processes)],
          [t(($) => $.plan.loops), step.loops === null ? null : f.count(step.loops)],
          [t(($) => $.plan.cost), step.cost],
          [t(($) => $.plan.buffers), step.buffers ? t(($) => $.plan.hitRead, { hit: f.count(step.buffers!.hit), read: f.count(step.buffers!.read) }) : null],
          [t(($) => $.plan.condition), short(step.condition)],
          [t(($) => $.plan.filter), short(step.filter)],
          [t(($) => $.plan.removed), step.removed === null ? null : f.count(step.removed)],
        ] as [string, string | null][]
      ).filter((x): x is [string, string] => x[1] !== null)
    : [];

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="db-plan">
      <div className="flex shrink-0 flex-wrap items-center gap-inline-md border-b border-border-subtle px-inset-lg py-inset-xs text-body-1">
        <span role="status" className="flex min-w-0 flex-1 items-center gap-inline-sm" data-testid="db-status">
          <span className="truncate">{analyze ? t(($) => $.plan.ran, { time: ms(drawn?.executionMs ?? summary.elapsedMs) }) : t(($) => $.plan.estimates)}</span>
          <Badge variant="neutral" appearance="tint" className="shrink-0">
            <Icon icon={Clock} size="xs" /> {t(($) => $.result.snapshot, { time: f.time(at) })}
          </Badge>
        </span>
        {drawn ? (
          <ToggleGroup aria-label={t(($) => $.plan.view)} value={[view]} onValueChange={(next) => next[0] && setView(next[0] as View)} size="small">
            <ToggleGroupItem value="tree">{t(($) => $.plan.tree)}</ToggleGroupItem>
            <ToggleGroupItem value="table">{t(($) => $.plan.table)}</ToggleGroupItem>
            <ToggleGroupItem value="json">JSON</ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        <Button appearance="subtle" size="small" onClick={() => void navigator.clipboard.writeText(json).then(() => setCopied(true), () => undefined)}>
          <Icon icon={Copy} /> {copied ? t(($) => $.plan.copied) : t(($) => $.plan.copy)}
        </Button>
      </div>
      {typeof plan === "string" ? (
        <div className="px-inset-lg pt-stack-sm">
          <Alert intent="warning">
            <AlertTitle>{t(($) => $.plan.notDrawn)}</AlertTitle>
            <AlertDescription>{plan === "tooManySteps" ? t(($) => $.plan.tooManySteps) : plan === "tooLarge" ? t(($) => $.plan.tooLarge) : t(($) => $.plan.unreadable)}</AlertDescription>
          </Alert>
        </div>
      ) : null}
      {parallel && shown !== "json" ? <p className="shrink-0 px-inset-lg pt-stack-xs text-caption-1 text-fg-muted">{t(($) => $.plan.parallel)}</p> : null}
      {shown === "json" || !drawn || !diagram ? (
        value === null ? null : (
          <div className="min-h-0 flex-1 overflow-auto p-inset-lg">
            <JsonView modeKey="db.plan" value={value} defaultExpandDepth={4} aria-label={t(($) => $.plan.json)} />
          </div>
        )
      ) : (
        <div className="flex min-h-0 flex-1">
          {shown === "tree" ? (
            <DiagramCanvas
              className="h-full min-w-0 flex-1"
              aria-label={t(($) => $.plan.label)}
              nodes={diagram.nodes}
              edges={diagram.edges}
              selectedId={String(selected)}
              onNodeSelect={(id) => id !== null && setSelected(Number(id))}
              renderNode={(n) => (
                <span className="flex h-full flex-col gap-stack-xs p-inset-sm">
                  <span className="flex items-center gap-inline-xs">
                    <b className="truncate">{n.step.type}</b>
                    {badges(n.step, drawn)}
                  </span>
                  <span className="truncate font-mono text-fg-muted">{n.step.relation || "—"}</span>
                  <span className="truncate tabular-nums">{rowsOf(n.step)}</span>
                  <span className="truncate tabular-nums text-fg-muted">
                    {n.step.time !== null ? t(($) => $.plan.nodeTime, { time: ms(n.step.time!), p: n.step.share ?? 0 }) : t(($) => $.plan.nodeCost, { cost: n.step.cost ?? "—" })}
                  </span>
                </span>
              )}
            />
          ) : (
            <div className="min-w-0 flex-1 overflow-auto">
              <Table aria-label={t(($) => $.plan.label)} size="small">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t(($) => $.plan.step)}</TableHead>
                    <TableHead align="end">{t(($) => $.plan.rows)}</TableHead>
                    <TableHead align="end">{t(($) => $.plan.time)}</TableHead>
                    <TableHead align="end">{t(($) => $.plan.ownTime)}</TableHead>
                    <TableHead align="end">{t(($) => $.plan.loops)}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {drawn.steps.map((s) => (
                    <TableRow key={s.id} selected={s.id === selected}>
                      <TableCell>
                        <span className="flex items-center gap-inline-sm" style={{ paddingInlineStart: `calc(var(--by-space-inline-lg) * ${s.depth})` }}>
                          <Button appearance="transparent" size="small" aria-pressed={s.id === selected} onClick={() => setSelected(s.id)}>
                            {s.type}
                          </Button>
                          <span className="font-mono text-fg-muted">{s.relation}</span>
                          {badges(s, drawn)}
                        </span>
                      </TableCell>
                      <TableCell align="end">{rowsOf(s)}</TableCell>
                      <TableCell align="end">{s.time === null ? "—" : ms(s.time)}</TableCell>
                      <TableCell align="end">{s.ownTime === null ? "—" : t(($) => $.plan.ownShare, { time: ms(s.ownTime!), p: s.share ?? 0 })}</TableCell>
                      <TableCell align="end">{s.loops === null ? "—" : f.count(s.loops)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {step ? (
            <aside className="flex w-1/3 max-w-panel-md shrink-0 flex-col gap-stack-sm overflow-auto border-s border-border-subtle p-inset-lg" aria-label={t(($) => $.plan.details)} tabIndex={0}>
              <h3 className="text-subtitle-2 text-fg">{[step.type, step.relation].filter(Boolean).join(" · ")}</h3>
              <DescriptionList>
                {facts.map(([term, fact]) => (
                  <DescriptionListItem key={term}>
                    <DescriptionListTerm>{term}</DescriptionListTerm>
                    <DescriptionListDetails>
                      <span className="break-words">{fact}</span>
                    </DescriptionListDetails>
                  </DescriptionListItem>
                ))}
              </DescriptionList>
            </aside>
          ) : null}
        </div>
      )}
    </div>
  );
}
