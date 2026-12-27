// What a contract run found (DOC-39 §6; mockup c-result, c-ok): how much of the spec was covered, and a
// row per endpoint: where its answer differs, that it does not, or why it was not sent.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LinkButton, gutterTable } from "@/app/page";
import { SidePane } from "@/app/side-pane";
import { EmptyPart, LoadingRows } from "@/app/states";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Stat, StatDescription, StatLabel, StatValue } from "@/components/ui/stat";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableVirtualBody } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ApiRun, ApiRunContract, ApiRunRow } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { cn } from "@/lib/cn";
import { CheckmarkCircle } from "@/lib/icons";
import type { TabProps } from "../types";
import { difference } from "./DriftTab";
import { Method } from "./method";
import { RunDetail } from "./RunDetail";
import { type Found, foundOf, needsOf } from "./runs";
import { openEndpoint } from "./tree";

const VIRTUAL_FROM = 200;
const TONES = { differs: "danger", asSpec: "success", unknown: "warning", notSent: "neutral" } as const;

export function ContractResult(props: TabProps & { connId: string; run: ApiRun; contract: ApiRunContract; rows: readonly ApiRunRow[]; whole: boolean }) {
  const { run, contract, rows, whole, connId, tab, navigate, openTab } = props;
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const [shown, setShown] = useState<Found | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const going = run.state === "running";
  const by: Record<Found, ApiRunRow[]> = { differs: [], asSpec: [], unknown: [], notSent: [] };
  for (const r of rows) by[foundOf(r)].push(r);
  // Until the person chooses: what came back while it goes, then what there is to look at.
  const first: Found = going ? "asSpec" : by.differs.length === 0 && by.unknown.length > 0 ? "unknown" : "differs";
  const on = shown ?? first;

  const words: Record<Found, string> = { differs: t(($) => $.contract.differs), asSpec: t(($) => $.contract.asSpec), unknown: t(($) => $.contract.unknown), notSent: t(($) => $.response.notSent) };
  const what = (r: ApiRunRow): string => {
    if (r.leftOut) return r.leftOut.needs.length > 0 ? needsOf(r.leftOut.needs) : t(($) => $.contract.notChosen);
    const m = r.mismatches[0];
    if (!m) return r.error ?? r.unchecked ?? "—";
    // The validator names the property only in its message.
    const missing = m.kind === "required" ? /^"(.+)" is a required property$/.exec(m.message)?.[1] : undefined;
    const one =
      m.kind === "status" ? t(($) => $.contract.status, { status: r.status ?? "" }) : m.kind === "mediaType" ? t(($) => $.contract.mediaType) : m.kind === "type" ? t(($) => $.contract.type) : difference(t, { kind: m.kind, found: "" });
    const at = missing !== undefined ? t(($) => $.contract.missing, { path: `${m.path}/${missing}` }) : m.path ? `${m.path}: ${one}` : one;
    return r.mismatches.length > 1 ? t(($) => $.contract.andMore, { what: at, count: r.mismatches.length - 1 }) : at;
  };
  const sort = useTableSort<ApiRunRow>({ tab, navigate }, "contract", { endpoint: (r) => r.name, status: (r) => r.status, difference: what });
  const list = sort.rows(by[on]);
  const row = picked === null ? undefined : rows[picked];

  const card = (label: string, value: string, line?: string, bad = false) => (
    <Stat size="sm" className="rounded-md border border-border-subtle p-inset-md">
      <StatLabel>{label}</StatLabel>
      <StatValue className={cn("tabular-nums", bad && "text-danger-fg")}>{value}</StatValue>
      {line ? <StatDescription>{line}</StatDescription> : null}
    </Stat>
  );
  const of = (n: number, m: number) => `${fmt.count(n)} / ${fmt.count(m)}`;
  // The rows of a run that kept no results say nothing.
  const counted = (n: number) => (run.withoutResults ? "—" : fmt.count(n));
  const full = !row;
  // An endpoint that answers as the spec says has nothing to explain.
  const explained = full && on !== "asSpec";
  const pick = (r: ApiRunRow) => {
    setShown(on);
    setPicked(r.n);
  };
  const draw = (r: ApiRunRow) => {
    const text = what(r);
    return (
      <TableRow key={r.n} selected={r.n === picked}>
        <TableCell className="w-1/2 max-w-0">
          <span className="flex min-w-0 items-center gap-inline-sm">
            <Method method={r.method} />
            <LinkButton className="font-mono text-code" title={r.name} onOpen={() => (on === "notSent" ? openTab(openEndpoint({ key: r.request, method: r.method, path: r.name })) : pick(r))}>
              {r.name}
            </LinkButton>
          </span>
        </TableCell>
        <TableCell>
          <Badge appearance="tint" variant={TONES[on]}>
            {r.outcome === "failed" && on === "unknown" ? t(($) => $.run.noAnswer) : words[on]}
          </Badge>
        </TableCell>
        {full ? (
          <>
            <TableCell className="tabular-nums">{r.status ?? "—"}</TableCell>
            {explained ? (
              <TableCell className="w-1/2 max-w-0 truncate" title={r.mismatches.length > 0 ? r.mismatches.map((m) => [m.path, m.message].filter(Boolean).join(": ")).join("\n") : text}>
                {text}
              </TableCell>
            ) : null}
          </>
        ) : null}
      </TableRow>
    );
  };
  const none: Record<Found, string> = { differs: t(($) => $.contract.noneDiffer), asSpec: t(($) => $.contract.noneAsSpec), unknown: t(($) => $.contract.noneUnknown), notSent: t(($) => $.contract.noneNotSent) };
  // Good news only when every answer was compared.
  const clean = run.state === "done" && by.unknown.length === 0 && by.asSpec.length > 0;
  const table =
    list.length > 0 ? (
      <Table key={`${full} ${explained}`} aria-label={t(($) => $.contract.endpoints)} className={cn("min-h-0 min-w-0 flex-1", gutterTable)} {...columnWidths(explained ? "api.contract" : full ? "api.contract.plain" : "api.contract.narrow")}>
        <TableHeader>
          <TableRow>
            <TableHead {...sort.head("endpoint")}>{t(($) => $.drift.endpoint)}</TableHead>
            <TableHead>{t(($) => $.run.result)}</TableHead>
            {full ? (
              <>
                <TableHead {...sort.head("status")}>{t(($) => $.drift.statusCol)}</TableHead>
                {explained ? <TableHead {...sort.head("difference")}>{on === "differs" ? t(($) => $.drift.difference) : t(($) => $.contract.reason)}</TableHead> : null}
              </>
            ) : null}
          </TableRow>
        </TableHeader>
        {list.length > VIRTUAL_FROM ? <TableVirtualBody count={list.length} renderRow={(i) => draw(list[i]!)} /> : <TableBody>{list.map(draw)}</TableBody>}
      </Table>
    ) : !whole || (going && run.passed + run.failed === 0) ? (
      <LoadingRows label={t(($) => $.run.reading)} />
    ) : (
      <EmptyPart icon={CheckmarkCircle} title={run.withoutResults ? t(($) => $.run.withoutResults) : on === "differs" && clean ? t(($) => $.contract.noDifferences, { version: contract.version }) : none[on]} className="p-inset-lg">
        {on === "differs" && by.notSent.length > 0 ? (
          <Button appearance="secondary" onClick={() => setShown("notSent")}>
            {t(($) => $.contract.seeNotSent)}
          </Button>
        ) : null}
      </EmptyPart>
    );
  return (
    <>
      <div className="flex shrink-0 flex-col gap-stack-md px-inset-lg pt-stack-md">
        <div role="group" aria-label={t(($) => $.page.summary)} className="grid grid-cols-2 gap-inline-lg md:grid-cols-4">
          {card(t(($) => $.contract.sent), of(run.passed + run.failed, contract.endpoints))}
          {card(words.asSpec, counted(by.asSpec.length))}
          {card(t(($) => $.contract.differ), counted(by.differs.length), undefined, by.differs.length > 0)}
          {card(t(($) => $.contract.statusesSeen), of(contract.statusesSeen, contract.statuses), t(($) => $.contract.ofTheSpec))}
        </div>
        <ToggleGroup
          size="small"
          className="self-start"
          aria-label={t(($) => $.contract.show)}
          value={[on]}
          onValueChange={(v) => {
            if (!v[0]) return;
            setShown(v[0] as Found);
            setPicked(null);
          }}
        >
          {(["differs", "asSpec", "unknown", "notSent"] as const).map((f) =>
            f === "unknown" && by.unknown.length === 0 && on !== "unknown" ? null : <ToggleGroupItem key={f} value={f}>{`${f === "differs" ? t(($) => $.contract.differ) : words[f]} ${fmt.count(by[f].length)}`}</ToggleGroupItem>,
          )}
        </ToggleGroup>
      </div>
      <div className="mt-stack-sm flex min-h-0 flex-1 flex-col border-t border-border-subtle">
        {row ? (
          <SidePane paneKey="api.run" defaultSize={50} aria-label={t(($) => $.run.split)} handleLabel={t(($) => $.run.resize)} detail={<RunDetail {...props} row={row} onClose={() => setPicked(null)} />}>
            {table}
          </SidePane>
        ) : (
          table
        )}
      </div>
    </>
  );
}
