// The audit log (DOC-25 §3.5, TSK-135 §6): who did what, newest first, for people who hold
// `audit.read`. Filters (who, tool, risk, outcome, period, sensitive reads) go to the server with
// the first page and each "Load more"; a row opens its entry with the digests and hashes (never a
// value); the chain check runs on the server when asked; the filtered view exports as CSV by
// paging `audit.list`. Reading the log is itself recorded (`audit.list`, `audit.get`).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import { Select, SelectItem } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths } from "@/app/table-prefs";
import { useToast } from "@/components/ui/toast";
import type { AuditRecordView, AuditRow, AuditStatusOutput, AuditVerifyOutput } from "@/gen/api";
import { ArrowClockwise, ArrowExport, Eye, Shield } from "@/lib/icons";
import type { MightyClient } from "../client";
import { describeError } from "../messages";
import { Failure, useLoad } from "../admin/parts";
import { EXPORT_LIMIT, type Filters, NO_FILTERS, PERIODS, auditTools, durationText, filterOf, isFiltered, outcomeText, periodText, riskText, shortHash, statusText, timeText, toCsv, verdict } from "./audit";
import { InfoHint } from "@/components/ui/info-hint";

/** Hands a text file to the browser; replaced in tests. */
export function saveText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface AuditDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  client: MightyClient;
  /** Hands the exported file over; the browser's download by default. */
  save?: (name: string, text: string) => void;
}

const PAGE = 100;

function outcomeBadge(row: Pick<AuditRow, "outcome" | "errorCode">) {
  const text = outcomeText(row.outcome);
  if (row.outcome === "refused") return <Badge variant="warning">{text}</Badge>;
  if (row.outcome === "failed") return <Badge variant="danger">{row.errorCode ? `${text} · ${row.errorCode}` : text}</Badge>;
  return <Badge variant="neutral">{text}</Badge>;
}

export function AuditDialog({ open, onOpenChange, client, save = saveText }: AuditDialogProps) {
  const { t } = useTranslation("audit");
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="xl">
      <DialogContent data-testid="audit-dialog" className="min-h-panel-lg">
        <DialogHeader>
          <DialogTitle>{t(($) => $.title)}</DialogTitle>
          <DialogDescription>
            {t(($) => $.lead)} <InfoHint label={t(($) => $.hintLabel)}>{t(($) => $.hint)}</InfoHint>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex min-h-0 flex-1 flex-col">{open ? <AuditLog client={client} save={save} /> : null}</DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function AuditLog({ client, save }: { client: MightyClient; save: (name: string, text: string) => void }) {
  const { t } = useTranslation("audit");
  const toast = useToast();
  const tools = useMemo(() => auditTools(), []);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [who, setWho] = useState("");
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<{ loading: boolean; error: unknown }>({ loading: true, error: null });
  const [selected, setSelected] = useState<number | null>(null);
  const [verify, setVerify] = useState<{ running: boolean; result: AuditVerifyOutput | null; error: unknown }>({ running: false, result: null, error: null });
  const [exporting, setExporting] = useState(false);
  const generation = useRef(0);
  const status = useLoad<AuditStatusOutput>(() => client.audit.status({}), [client]);

  // Typing in "Who" waits for a pause before the server is asked.
  useEffect(() => {
    const id = setTimeout(() => setFilters((f) => (f.who === who ? f : { ...f, who })), 300);
    return () => clearTimeout(id);
  }, [who]);

  const first = useCallback(async () => {
    const mine = ++generation.current;
    setState({ loading: true, error: null });
    try {
      const out = await client.audit.list({ filter: filterOf(filters, Date.now()), cursor: null, limit: PAGE });
      if (mine !== generation.current) return;
      setRows(out.records);
      setNext(out.next);
      setState({ loading: false, error: null });
    } catch (error) {
      if (mine === generation.current) setState({ loading: false, error });
    }
  }, [client, filters]);
  useEffect(() => {
    setSelected(null);
    void first();
  }, [first]);

  const more = async () => {
    if (!next) return;
    const mine = generation.current;
    setState({ loading: true, error: null });
    try {
      const out = await client.audit.list({ filter: filterOf(filters, Date.now()), cursor: next, limit: PAGE });
      if (mine !== generation.current) return;
      setRows((r) => [...r, ...out.records]);
      setNext(out.next);
      setState({ loading: false, error: null });
    } catch (error) {
      if (mine === generation.current) setState({ loading: false, error });
    }
  };

  const runVerify = async () => {
    setVerify({ running: true, result: null, error: null });
    try {
      setVerify({ running: false, result: await client.audit.verify({}), error: null });
      status.reload();
    } catch (error) {
      setVerify({ running: false, result: null, error });
    }
  };

  const exportView = async () => {
    setExporting(true);
    try {
      const all: AuditRow[] = [];
      let cursor: string | null = null;
      const filter = filterOf(filters, Date.now());
      let capped = false;
      do {
        const out: Awaited<ReturnType<typeof client.audit.list>> = await client.audit.list({ filter, cursor, limit: 500 });
        all.push(...out.records);
        cursor = out.next;
        if (all.length >= EXPORT_LIMIT) {
          capped = cursor !== null;
          break;
        }
      } while (cursor);
      save(`audit-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`, toCsv(all));
      toast.add({ title: t(($) => $.exported, { count: all.length }), ...(capped ? { description: t(($) => $.capped, { limit: EXPORT_LIMIT }) } : {}), type: capped ? "warning" : "success" });
    } catch (error) {
      toast.add({ title: t(($) => $.exportFailed), description: describeError(error).title, type: "danger" });
    } finally {
      setExporting(false);
    }
  };

  const set = <K extends keyof Filters>(key: K, value: Filters[K]) => setFilters((f) => ({ ...f, [key]: value }));
  const verdictOf = verify.result ? verdict(verify.result) : null;
  const row = rows.find((r) => r.seq === selected) ?? null;
  // What each filter shows, chosen or in its list (the trigger shows these before the list opens).
  const riskLabels = { any: t(($) => $.risk.any), Read: t(($) => $.risk.onlyRead), Write: t(($) => $.risk.onlyWrite), Destructive: t(($) => $.risk.onlyDestroy) };
  const outcomeLabels = { any: t(($) => $.outcome.any), allowed: t(($) => $.outcome.onlyAllowed), refused: t(($) => $.outcome.onlyRefused), failed: t(($) => $.outcome.onlyFailed) };
  const periodLabels = Object.fromEntries(PERIODS.map((p) => [p.id, periodText(p.id, t)]));
  const narrowed = isFiltered(filters) || who !== "";
  const count = { count: rows.length };
  const shown = next ? t(($) => $.shownMore, count) : rows.length > 0 ? t(($) => $.shownEnd, count) : t(($) => $.shown, count);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-stack-md" data-testid="audit-log">
      <div className="flex flex-wrap items-center gap-inline-md">
        <SearchInput aria-label={t(($) => $.who)} placeholder={t(($) => $.whoSearch)} value={who} onValueChange={setWho} className="w-panel-xs" />
        <Select aria-label={t(($) => $.tool.filter)} items={{ any: t(($) => $.tool.any), ...Object.fromEntries(tools.map((tool) => [tool, t(($) => $.tool.is, { tool })])) }} value={filters.tool} onValueChange={(v) => set("tool", v ?? "any")} className="w-auto shrink-0">
          <SelectItem value="any">{t(($) => $.tool.any)}</SelectItem>
          {tools.map((tool) => (
            <SelectItem key={tool} value={tool}>
              {t(($) => $.tool.is, { tool })}
            </SelectItem>
          ))}
        </Select>
        <Select aria-label={t(($) => $.risk.filter)} items={riskLabels} value={filters.risk} onValueChange={(v) => set("risk", (v as Filters["risk"]) ?? "any")} className="w-auto shrink-0">
          {Object.entries(riskLabels).map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </Select>
        <Select aria-label={t(($) => $.outcome.filter)} items={outcomeLabels} value={filters.outcome} onValueChange={(v) => set("outcome", (v as Filters["outcome"]) ?? "any")} className="w-auto shrink-0">
          {Object.entries(outcomeLabels).map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </Select>
        <Select aria-label={t(($) => $.period.filter)} items={periodLabels} value={filters.period} onValueChange={(v) => set("period", (v as Filters["period"]) ?? "week")} className="w-auto shrink-0">
          {PERIODS.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {periodLabels[p.id]}
            </SelectItem>
          ))}
        </Select>
        <label className="flex items-center gap-inline-sm text-body-1">
          <Checkbox checked={filters.sensitiveOnly} onCheckedChange={(on) => set("sensitiveOnly", on === true)} aria-label={t(($) => $.sensitiveOnly)} />
          {t(($) => $.sensitiveOnly)}
        </label>
        <span className="flex-1" />
        {narrowed ? (
          <Button
            appearance="subtle"
            onClick={() => {
              setWho("");
              setFilters(NO_FILTERS);
            }}
          >
            {t(($) => $.clear)}
          </Button>
        ) : null}
        <Button appearance="secondary" onClick={() => void first()} loading={state.loading && rows.length === 0}>
          <Icon icon={ArrowClockwise} /> {t(($) => $.refresh)}
        </Button>
        <Button appearance="secondary" onClick={() => void exportView()} loading={exporting} aria-label={t(($) => $.exportLabel)}>
          <Icon icon={ArrowExport} /> {t(($) => $.export)}
        </Button>
      </div>

      <section aria-label={t(($) => $.chain)} className="flex flex-col gap-stack-sm" data-testid="audit-chain">
        <div className="flex flex-wrap items-center gap-inline-md">
          <Icon icon={Shield} />
          <span className="text-caption-1 text-fg-muted" data-testid="audit-status">
            {status.data ? statusText(status.data) : status.error ? t(($) => $.statusFailed) : t(($) => $.statusReading)}
          </span>
          <span className="flex-1" />
          <Button appearance="secondary" size="small" onClick={() => void runVerify()} loading={verify.running}>
            {t(($) => $.verify)}
          </Button>
        </div>
        {status.data?.refusing ? (
          <Alert intent="danger">
            <AlertTitle>{t(($) => $.refusing)}</AlertTitle>
            <AlertDescription lang="en">{status.data.refusing}</AlertDescription>
          </Alert>
        ) : null}
        {status.data?.storeRefusing ? (
          <Alert intent="danger">
            <AlertTitle>{t(($) => $.storeRefusing)}</AlertTitle>
            <AlertDescription lang="en">{status.data.storeRefusing}</AlertDescription>
          </Alert>
        ) : null}
        {verify.error ? <Failure error={verify.error} /> : null}
        {verdictOf && verify.result ? (
          <Alert intent={verdictOf.tone} data-testid="audit-verdict">
            <AlertTitle>{verdictOf.title}</AlertTitle>
            <AlertDescription>
              {verdictOf.detail} {t(($) => $.checked, { time: timeText(verify.result!.checkedMs) })}
            </AlertDescription>
          </Alert>
        ) : null}
      </section>

      {state.error ? <Failure error={state.error} onRetry={() => void first()} /> : null}
      <div className="flex min-h-0 flex-1 gap-inline-lg overflow-hidden">
        <div className="min-h-0 w-3/5 shrink-0 overflow-auto">
          {state.loading && rows.length === 0 ? (
            <div aria-busy="true" aria-label={t(($) => $.loading)} className="flex flex-col gap-stack-sm p-inset-sm">
              <Skeleton variant="text" />
              <Skeleton variant="text" />
              <Skeleton variant="text" />
            </div>
          ) : (
            <Table aria-label={t(($) => $.table)} {...columnWidths("audit")}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t(($) => $.column.time)}</TableHead>
                  <TableHead>{t(($) => $.column.who)}</TableHead>
                  <TableHead>{t(($) => $.column.action)}</TableHead>
                  <TableHead>{t(($) => $.column.risk)}</TableHead>
                  <TableHead>{t(($) => $.column.outcome)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.seq} selected={r.seq === selected} data-seq={r.seq}>
                    <TableCell>
                      <button type="button" onClick={() => setSelected(r.seq)} aria-label={t(($) => $.entryName, { seq: String(r.seq), action: r.action })} className="text-start text-caption-1 outline-none focus-visible:underline">
                        {timeText(r.timeMs)}
                      </button>
                    </TableCell>
                    <TableCell className="max-w-panel-xs truncate">{r.user}</TableCell>
                    <TableCell>
                      <span className="flex items-center gap-inline-xs">
                        <span className="font-mono text-caption-1">{r.action}</span>
                        {r.sensitive ? (
                          <span title={t(($) => $.sensitiveKept)} className="text-fg-muted">
                            <Icon icon={Eye} label={t(($) => $.sensitive)} />
                          </span>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell>{riskText(r.risk)}</TableCell>
                    <TableCell>{outcomeBadge(r)}</TableCell>
                  </TableRow>
                ))}
                {rows.length === 0 && !state.loading ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-fg-muted">
                      {narrowed ? t(($) => $.noMatchFiltered) : t(($) => $.noMatch)}
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          )}
          <div className="flex items-center gap-inline-md px-inset-sm py-stack-sm">
            <span className="text-caption-1 text-fg-muted" data-testid="audit-count">
              {shown}
            </span>
            {next ? (
              <Button appearance="secondary" size="small" onClick={() => void more()} loading={state.loading}>
                {t(($) => $.loadMore)}
              </Button>
            ) : null}
          </div>
        </div>
        <section aria-label={t(($) => $.detail)} className="min-h-0 min-w-0 flex-1 overflow-auto border-s border-border-subtle ps-inset-lg" data-testid="audit-detail">
          {row === null ? <p className="text-body-1 text-fg-muted">{t(($) => $.pick)}</p> : <EntryDetail client={client} row={row} />}
        </section>
      </div>
    </div>
  );
}

function EntryDetail({ client, row }: { client: MightyClient; row: AuditRow }) {
  const { t } = useTranslation("audit");
  const entry = useLoad<AuditRecordView>(() => client.audit.get({ seq: row.seq }), [client, row.seq]);
  const view = entry.data;
  return (
    <div className="flex flex-col gap-stack-md">
      <div className="flex flex-col gap-stack-xs">
        <h3 className="break-all font-mono text-subtitle-2">{row.action}</h3>
        <span className="text-caption-1 text-fg-muted">
          {t(($) => $.entry, { seq: String(row.seq), time: timeText(row.timeMs) })}
          {row.durationMs !== null ? ` · ${t(($) => $.took, { duration: durationText(row.durationMs) })}` : ""}
        </span>
        <div className="flex flex-wrap gap-inline-sm">
          {outcomeBadge(row)}
          <Badge variant={row.risk === "Destructive" ? "danger" : "neutral"}>{riskText(row.risk)}</Badge>
          {row.sensitive ? <Badge variant="info">{t(($) => $.sensitive)}</Badge> : null}
        </div>
      </div>
      {entry.error ? <Failure error={entry.error} onRetry={entry.reload} /> : null}
      {entry.loading && !view ? <Skeleton variant="text" /> : null}
      {view ? (
        <>
          <DescriptionList divided layout="stacked" aria-label={t(($) => $.facts)}>
            <Fact term={t(($) => $.fact.who)}>
              {view.principals.length === 0
                ? row.user
                : view.principals.map((p) => (
                    <span key={`${p.kind}|${p.id}|${p.session}`} className="block break-all">
                      {p.id} <span className="text-fg-muted">{p.session ? t(($) => $.fact.session, { kind: p.kind, session: p.session! }) : `(${p.kind})`}</span>
                    </span>
                  ))}
            </Fact>
            <Fact term={t(($) => $.fact.permission)}>
              <span className="font-mono">{row.perm}</span>
            </Fact>
            {row.target ? <Fact term={t(($) => $.fact.target)}>{row.target}</Fact> : null}
            {view.reason ? <Fact term={t(($) => $.fact.reason)}><span lang="en">{view.reason}</span></Fact> : null}
            {view.approvalId ? <Fact term={t(($) => $.fact.approval)}>{view.approvalId}</Fact> : null}
            {view.delivery ? <Fact term={t(($) => $.fact.delivered)}>{view.delivery}</Fact> : null}
            {view.detail.map((d) => (
              <Fact key={d.key} term={d.key}>
                {d.value}
              </Fact>
            ))}
            <Fact term={t(($) => $.fact.call)}>
              <span className="break-all font-mono text-caption-1">{row.correlationId}</span>
            </Fact>
          </DescriptionList>
          <section aria-label={t(($) => $.digests.label)} className="flex flex-col gap-stack-sm">
            <h4 className="text-body-1-strong">{t(($) => $.digests.title)}</h4>
            <p className="text-caption-1 text-fg-muted">
              {t(($) => $.digests.lead)} <InfoHint label={t(($) => $.digests.hintLabel)}>{t(($) => $.digests.hint)}</InfoHint>
            </p>
            <DescriptionList divided layout="stacked" aria-label={t(($) => $.digests.label)}>
              <Fact term={t(($) => $.digests.input)}>
                <span className="break-all font-mono text-caption-1">{view.inputDigest}</span>
              </Fact>
              {view.statementDigest ? (
                <Fact term={t(($) => $.digests.statement)}>
                  <span className="break-all font-mono text-caption-1">{view.statementDigest}</span>
                </Fact>
              ) : null}
              <Fact term={t(($) => $.digests.previous)}>
                <span className="break-all font-mono text-caption-1" title={view.prevHash}>
                  {shortHash(view.prevHash)}
                </span>
              </Fact>
              <Fact term={t(($) => $.digests.hash)}>
                <span className="break-all font-mono text-caption-1" title={view.hash}>
                  {view.hash}
                </span>
              </Fact>
            </DescriptionList>
          </section>
        </>
      ) : null}
    </div>
  );
}

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <DescriptionListItem>
      <DescriptionListTerm>{term}</DescriptionListTerm>
      <DescriptionListDetails>{children}</DescriptionListDetails>
    </DescriptionListItem>
  );
}

