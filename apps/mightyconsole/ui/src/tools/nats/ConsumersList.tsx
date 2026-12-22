// The stream's Consumers view (DOC-21 Open question 138, mockup frames l-consumers, l-tooltip): the
// same names as the consumer's Info view, a Health column from the Monitor's rules of this stream
// (every rule that fired in the tooltip), the consumer's own bar, and the numbers with their hints. A
// narrow table leaves Filter, Redelivered and Pull requests out: the consumer's own Info has them
// (TSK-345, mockup nats-info-tables k-*).
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { LinkButton, gutterTable } from "@/app/page";
import { LoadingRows } from "@/app/states";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { InfoHint } from "@/components/ui/info-hint";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { type Refusal, deniedItem } from "@/app/access-ui";
import type { MightyClient } from "@/app/client";
import type { NatsConsumerInfo, NatsRetention } from "@/gen/api";
import { focusRing } from "@/lib/control";
import { cn } from "@/lib/cn";
import { Add, Edit, Person } from "@/lib/icons";
import type { LinkEvent, TabPlace, TabProps } from "../types";
import { TONE_ICON, TONE_TEXT, headOf, healthOf } from "./ConsumerOverview";
import { positionOf } from "./consumer-position";
import { formatCount } from "./format";
import { Ago, FirstUse, useNarrow } from "./parts";
import { findingText, ruleName } from "./monitor/MonitorTab";
import { type ConsumerRow, RANK } from "./monitor/model";
import { useStreamConsumers } from "./monitor/useConsumerRow";

/** A consumer of a stream. */
export const consumerPlace = (stream: string, consumer: string): TabPlace => ({ kind: "nats.consumer", params: { stream, consumer }, title: consumer });

const MINUTE = 60_000;

/** The messages each filtered consumer's filter takes, once a minute and when `tick` changes (Open question 136). */
function useFilteredCounts(client: MightyClient, connId: string | null, stream: string, consumers: NatsConsumerInfo[] | null, retention: NatsRetention, tick: number): ReadonlyMap<string, number> {
  const wanted = (consumers ?? []).filter((c) => c.config.filterSubjects.length > 0 && c.config.deliver === "all" && retention === "limits");
  const key = JSON.stringify(wanted.map((c) => [c.name, c.config.filterSubjects]));
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    if (connId === null || key === "[]") {
      setCounts(new Map());
      return undefined;
    }
    const list = JSON.parse(key) as [string, string[]][];
    let stale = false;
    const read = async () => {
      const next = new Map<string, number>();
      for (const [name, subjectsFilter] of list) {
        const r = await client.nats.js.streams.info({ connId, stream, subjectsFilter }).catch(() => null);
        if (r?.filteredMessages !== undefined) next.set(name, r.filteredMessages);
      }
      if (!stale) setCounts(next);
    };
    void read();
    const timer = setInterval(() => void read(), MINUTE);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [client, connId, stream, key, tick]);
  return counts;
}

function Health({ c, row }: { c: NatsConsumerInfo; row: ConsumerRow | undefined }) {
  const { t } = useTranslation("nats");
  const h = healthOf(c, row ?? null);
  const word = (
    <span className={cn("inline-flex items-center gap-inline-xs whitespace-nowrap", h.tone === "critical" && "font-semibold text-danger-fg")}>
      <Icon icon={TONE_ICON[h.tone]} size="md" className={TONE_TEXT[h.tone]} />
      {t(($) => $.cx.head[h.head])}
    </span>
  );
  const findings = [...(row?.findings ?? [])].sort((a, b) => RANK[a.level] - RANK[b.level]);
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className={cn("rounded-sm", focusRing)} />}>{word}</TooltipTrigger>
      <TooltipContent side="bottom" align="start">
        <div className="flex max-w-panel-sm flex-col gap-stack-xs">
          {findings.length === 0 ? (
            <b>{row ? t(($) => $.monitor.tipOk) : t(($) => $.cx.list.oneRead)}</b>
          ) : (
            findings.map((f) => (
              <span key={f.rule}>
                <b>{ruleName(f.rule)}</b>: {findingText(f)}
              </span>
            ))
          )}
          <span className="text-fg-muted">{row ? t(($) => $.cx.list.fromMonitor) : null}</span>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function MiniBar({ c, messages, filtered, retention }: { c: NatsConsumerInfo; messages: number; filtered: number | undefined; retention: NatsRetention }) {
  const { t } = useTranslation("nats");
  const p = positionOf({ messages }, c, retention, filtered);
  if (!p) return <span className="text-fg-muted">—</span>;
  const total = c.config.filterSubjects.length > 0 ? (filtered ?? 0) : messages;
  const left = c.numPending + c.numAckPending;
  const seg = (cls: string, n: number, min: number) => (n > 0 ? <span className={cn("h-full", cls)} style={{ flex: `${n / (total || 1)} 0 ${min}px` }} /> : null);
  return (
    <span role="img" aria-label={t(($) => $.cx.barLabel, { acked: formatCount(Math.max(0, total - left)), waiting: formatCount(c.numAckPending), todo: formatCount(c.numPending), total: formatCount(total) })} className="flex h-inline-sm w-full min-w-panel-3xs overflow-hidden rounded-full bg-inset">
      {seg("bg-accent-compound", Math.max(0, total - left), 0)}
      {seg("bg-warning", c.numAckPending, 3)}
      {seg("bg-fg-muted", c.numPending, 3)}
    </span>
  );
}

/** Under this width the ten columns leave the names and filters nothing. */
const WIDE_REM = 80;

/** With `term`, a second line. The hint stands on the shorter line, so it does not widen the column. */
function Head({ label, term, hint, ...rest }: { label: string; term?: string; hint?: string } & Record<string, unknown>) {
  const below = term !== undefined && term.length < label.length;
  const info = hint ? <InfoHint label={label}>{hint}</InfoHint> : null;
  return (
    <TableHead {...rest}>
      <span className="inline-flex items-center gap-inline-xs">
        {label}
        {below ? null : info}
      </span>
      {term ? (
        <span className="flex items-center justify-end gap-inline-xs font-mono text-caption-2 font-normal text-fg-muted">
          {term}
          {below ? info : null}
        </span>
      ) : null}
    </TableHead>
  );
}

export function ConsumersView({ tab, navigate, client, connId, stream, active, consumers, messages, retention, tick, onOpen, onNew, onEdit, editGate, disabled, onError }: Pick<TabProps, "tab"> & { navigate?: TabProps["navigate"] | undefined; client: MightyClient; connId: string | null; stream: string; active: boolean; consumers: NatsConsumerInfo[] | null; messages: number; retention: NatsRetention; tick: number; onOpen(name: string, event?: LinkEvent): void; onNew(): void; onEdit(consumer: NatsConsumerInfo): void; editGate: Refusal | null; disabled: boolean; onError(e: unknown): void }) {
  const { t } = useTranslation("nats");
  const rows = useStreamConsumers(client, connId, stream, active, onError);
  const filtered = useFilteredCounts(client, connId, stream, consumers, retention, tick);
  const worst = (c: NatsConsumerInfo) => {
    const { tone } = healthOf(c, rows.get(c.name) ?? null);
    return RANK[tone === "neutral" ? "ok" : tone];
  };
  const sort = useTableSort<NatsConsumerInfo>(navigate ? { tab, navigate } : null, "consumers", {
    name: (c) => c.name,
    health: worst,
    pending: (c) => c.numPending,
    ackPending: (c) => c.numAckPending,
    redelivered: (c) => c.numRedelivered,
    lastDelivery: (c) => c.delivered.lastActiveUs ?? 0,
  });
  const [listRef, narrow] = useNarrow(WIDE_REM);
  const widths = `nats.consumers${narrow ? ".narrow" : ""}`;
  const ordered = useMemo(() => sort.rows(consumers ?? []), [consumers, sort.order, rows]);
  if (consumers === null) return <LoadingRows label={t(($) => $.stream.loadingConsumers)} />;
  const create = (
    <Button appearance="primary" onClick={onNew} disabled={disabled}>
      <Icon icon={Add} /> {t(($) => $.stream.newConsumer)}
    </Button>
  );
  if (consumers.length === 0)
    return (
      <FirstUse icon={Person} title={t(($) => $.stream.noConsumers, { name: stream })}>
        {create}
      </FirstUse>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-inline-lg px-inset-lg py-inset-sm">
        <span className="flex flex-1 items-center gap-inline-md text-caption-1 text-fg-muted">
          {[
            ["bg-accent-compound", t(($) => $.cx.acked)],
            ["bg-warning", t(($) => $.term.awaitingAck)],
            ["bg-fg-muted", t(($) => $.term.notDeliveredYet)],
          ].map(([cls, label]) => (
            <span key={label} className="flex items-center gap-inline-xs">
              <span aria-hidden="true" className={cn("size-icon-xs rounded-full", cls)} /> {label}
            </span>
          ))}
        </span>
        {create}
      </div>
      <div ref={listRef} className="flex min-h-0 flex-1 flex-col">
        <Table key={widths} aria-label={t(($) => $.term.consumersTitle)} className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths(widths)}>
          <TableHeader>
            <TableRow>
              <Head label={t(($) => $.field.name)} {...sort.head("name")} />
              <Head label={t(($) => $.cx.list.health)} hint={t(($) => $.cx.list.healthHint)} {...sort.head("health")} />
              {narrow ? null : <Head label={t(($) => $.stream.filter)} />}
              <Head label={t(($) => $.cx.list.where)} hint={t(($) => $.cx.list.whereHint)} />
              <Head align="end" label={t(($) => $.term.notDeliveredYet)} term={t(($) => $.field.pending)} {...(narrow ? {} : { hint: t(($) => $.cx.hint.todo) })} {...sort.head("pending")} />
              <Head align="end" label={t(($) => $.term.awaitingAck)} term={t(($) => $.cx.list.ackPendingMax)} {...(narrow ? {} : { hint: t(($) => $.cx.hint.wait) })} {...sort.head("ackPending")} />
              {narrow ? null : <Head align="end" label={t(($) => $.field.redelivered)} hint={t(($) => $.cx.hint.redel)} {...sort.head("redelivered")} />}
              {narrow ? null : <Head label={t(($) => $.consumer.waitingPulls)} hint={t(($) => $.cx.hint.pulls)} />}
              <Head label={t(($) => $.cx.list.lastDelivery)} {...sort.head("lastDelivery")} />
              <TableHead>
                <span className="sr-only">{t(($) => $.stream.rowActions)}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ordered.map((c) => {
              const row = rows.get(c.name);
              const none = c.config.ackPolicy === "none";
              const max = c.config.maxAckPending ?? 0;
              const full = !none && max > 0 && c.numAckPending >= max;
              const rising = row?.findings.some((f) => f.rule === "backlogGrows") ?? false;
              return (
                <TableRow key={c.name}>
                  {/* The name and the filter share what the others leave, and are cut first. */}
                  <TableCell className="w-3/5 max-w-0">
                    <LinkButton className="max-w-full truncate font-mono" title={c.name} place={consumerPlace(stream, c.name)} onOpen={(e) => onOpen(c.name, e)}>
                      {c.name}
                    </LinkButton>
                  </TableCell>
                  <TableCell>
                    <Health c={c} row={row} />
                  </TableCell>
                  {narrow ? null : <TableCell className="w-2/5 max-w-0 font-mono" title={c.config.filterSubjects.join(", ") || undefined}>{c.config.filterSubjects.join(", ") || t(($) => $.value.all)}</TableCell>}
                  <TableCell>
                    <MiniBar c={c} messages={messages} filtered={filtered.get(c.name)} retention={retention} />
                  </TableCell>
                  <TableCell align="end" className={cn("tabular-nums", rising && "text-warning-fg")}>
                    {formatCount(c.numPending)}
                    {rising ? " ↑" : ""}
                  </TableCell>
                  <TableCell align="end" className={cn("tabular-nums", full && "text-danger-fg")}>
                    {none ? "—" : max > 0 ? `${formatCount(c.numAckPending)} / ${formatCount(max)}` : formatCount(c.numAckPending)}
                  </TableCell>
                  {narrow ? null : (
                    <TableCell align="end" className={cn("tabular-nums", c.numRedelivered > 0 && !none && "text-warning-fg")}>
                      {none ? "—" : formatCount(c.numRedelivered)}
                    </TableCell>
                  )}
                  {narrow ? null : (
                    <TableCell className={cn(c.config.deliverSubject !== undefined && !c.pushBound && "text-warning-fg")}>
                      {c.config.deliverSubject !== undefined ? (c.pushBound ? t(($) => $.cx.list.pushListens) : t(($) => $.cx.list.pushNone)) : t(($) => $.cx.list.open, { n: formatCount(c.numWaiting) })}
                    </TableCell>
                  )}
                  <TableCell>{c.delivered.stream > 0 && c.delivered.lastActiveUs ? <Ago many us={c.delivered.lastActiveUs} /> : t(($) => $.stream.nothingYet)}</TableCell>
                  <TableCell align="end">
                    <IconButton appearance="subtle" size="small" aria-label={t(($) => $.consumerForm.editTitle, { name: c.name })} onClick={() => onEdit(c)} {...deniedItem(editGate)}>
                      <Icon icon={Edit} />
                    </IconButton>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
