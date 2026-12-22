// The consumer's Info view above its settings (DOC-21 Open questions 135 to 137, mockup layout A):
// one health line, the bar of its messages with its numbers as the legend, the line with the
// readers, the last delivery and the ack floor, and the last hour of Not delivered yet. The health
// and the chart are the Monitor's (`ConsumerRow`); before its first samples, or where the watch is
// refused, the health line reads only the one `consumers.info` the screen already has.
import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Chart } from "@/components/ui/chart";
import { Icon } from "@/components/ui/icon";
import { InfoHint } from "@/components/ui/info-hint";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import { CheckmarkCircle, ErrorCircle, Pause, Warning } from "@/lib/icons";
import type { NatsConsumerInfo, NatsRetention, NatsStreamState } from "@/gen/api";
import { findingText, ruleName } from "./monitor/MonitorTab";
import { type ConsumerRow, type Finding, type Level, RANK } from "./monitor/model";
import { fixed, formatCount, formatDuration, fmt } from "./format";
import { Ago } from "./parts";
import { positionOf } from "./consumer-position";

export type Tone = Level | "neutral";
interface Health {
  tone: Tone;
  /** Which words: the rule that decides it, or one read's. */
  head: "keepingUp" | "fallingBehind" | "stopped" | "failing" | "noReader" | "noListener" | "paused" | "oneRead";
  /** The Monitor's words for the finding; empty for a quiet consumer or one read. */
  text: string;
  /** A quiet consumer: the time its work left takes to clear, when the Monitor knows it. */
  drain?: string;
  also: string[];
}

/** The consumer's health in one line: its worst finding, else what one read shows (Open question 137). */
export function healthOf(info: NatsConsumerInfo, row: ConsumerRow | null): Health {
  const push = info.config.deliverSubject !== undefined;
  if (row) {
    const sorted = [...row.findings].sort((a, b) => RANK[a.level] - RANK[b.level]);
    const top = sorted[0];
    const also = sorted.slice(1).map((f) => ruleName(f.rule));
    if (top) return { tone: top.rule === "paused" ? "neutral" : top.level, head: headOf(top, push), text: findingText(top), also };
    if (row.paused) return { tone: "neutral", head: "paused", text: "", also: [] };
    return { tone: "ok", head: "keepingUp", text: "", ...(row.drain.kind === "ms" ? { drain: formatDuration(row.drain.ms) } : {}), also: [] };
  }
  const full = info.config.ackPolicy !== "none" && (info.config.maxAckPending ?? 0) > 0 && info.numAckPending >= (info.config.maxAckPending ?? 0);
  if (full) return { tone: "critical", head: "stopped", text: "", also: [] };
  if (push && !info.pushBound && info.numPending > 0) return { tone: "warning", head: "noListener", text: "", also: [] };
  if (info.paused) return { tone: "neutral", head: "paused", text: "", also: [] };
  return { tone: "ok", head: "oneRead", text: "", also: [] };
}

export function headOf(f: Finding, push: boolean): Health["head"] {
  switch (f.rule) {
    case "ackPending":
      return "stopped";
    case "backlogGrows":
      return "fallingBehind";
    case "redeliveries":
    case "deadLetters":
      return "failing";
    case "idleWithWork":
      return push ? "noListener" : "noReader";
    default:
      return "paused";
  }
}

export const TONE_ICON = { ok: CheckmarkCircle, warning: Warning, critical: ErrorCircle, neutral: Pause } as const;
export const TONE_TEXT: Record<Tone, string> = { ok: "text-success-fg", warning: "text-warning-fg", critical: "text-danger-fg", neutral: "text-fg-muted" };

function HealthLine({ info, row, onRules }: { info: NatsConsumerInfo; row: ConsumerRow | null; onRules: (() => void) | undefined }) {
  const { t } = useTranslation("nats");
  const h = healthOf(info, row);
  const head = t(($) => $.cx.head[h.head]);
  const text = h.text || (h.head === "keepingUp" ? (h.drain ? t(($) => $.cx.clears, { drain: h.drain }) : t(($) => $.cx.nothingWaits)) : "");
  return (
    <div role="status" className="flex flex-wrap items-center gap-inline-sm rounded-md border border-border-subtle bg-subtle px-inset-md py-inset-sm text-body-1">
      <Icon icon={TONE_ICON[h.tone]} size="md" className={TONE_TEXT[h.tone]} />
      <span className="min-w-0 flex-1">
        <b className={cn(h.tone === "critical" && "text-danger-fg")}>{head}</b>
        {text ? <>: {text}</> : null}
        {h.also.length > 0 ? <span className="text-fg-muted"> · {t(($) => $.cx.also, { rules: h.also.join(", ") })}</span> : null}
      </span>
      <span className="text-caption-1 text-fg-muted">{row ? t(($) => $.cx.fromMonitor, { time: fmt().time(new Date(row.sampledMs)) }) : t(($) => $.cx.fromRead)}</span>
      {onRules ? (
        <button type="button" className={cn("rounded-sm text-caption-1 text-fg-link hover:underline", focusRing)} onClick={onRules}>
          {t(($) => $.monitor.rulesLink)}
        </button>
      ) : null}
    </div>
  );
}

function Num({ tone, label, hint, value, sub, term, bad }: { tone: string; label: string; hint?: string; value: ReactNode; sub?: ReactNode; term?: string; bad?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-stack-xs">
      <span className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
        <span aria-hidden="true" className={cn("size-icon-xs rounded-full", tone)} />
        {label}
        {hint ? <InfoHint label={label}>{hint}</InfoHint> : null}
      </span>
      <span className={cn("text-subtitle-1 tabular-nums text-fg", bad && "text-danger-fg")}>{value}</span>
      {term ? <span className="font-mono text-caption-2 text-fg-muted">{term}</span> : null}
      {sub ? <span className="text-caption-1 text-fg-muted">{sub}</span> : null}
    </div>
  );
}

export function ConsumerOverview({ info, state, retention, filtered, row, onRules }: { info: NatsConsumerInfo; state: NatsStreamState; retention: NatsRetention; filtered: number | null; row: ConsumerRow | null; onRules?: () => void }) {
  const { t } = useTranslation("nats");
  const c = info.config;
  const none = c.ackPolicy === "none";
  const p = positionOf(state, info, retention, filtered);
  const left = info.numPending + info.numAckPending;
  const total = p ? (c.filterSubjects.length > 0 ? (filtered ?? 0) : state.messages) : null;
  const acked = total === null ? null : Math.max(0, total - left);
  const full = !none && (c.maxAckPending ?? 0) > 0 && info.numAckPending >= (c.maxAckPending ?? 0);
  const rising = row?.findings.some((f) => f.rule === "backlogGrows") ?? false;
  const why = p ? null : c.filterSubjects.length > 0 && c.deliver === "all" && retention === "limits" ? "filterNoCount" : c.deliver !== "all" ? "start" : "queue";
  const seg = (cls: string, n: number, of: number, min: number) => (n > 0 ? <span className={cn("h-full", cls)} style={{ flex: `${n / of} 0 ${min}px` }} /> : null);
  const given = info.numRedelivered > info.numAckPending ? info.numRedelivered - info.numAckPending : 0;
  const rate = row?.ackRate;
  const rateText = rate ? t(($) => $.cx.perSecond, { rate: fixed(rate, 1) }) : t(($) => $.cx.noAcks);
  const series = (row?.series ?? []).map(([ms, v]) => ({ x: ms, n: v }));
  const pushOn = c.deliverSubject !== undefined;
  return (
    <div className="flex flex-col gap-stack-lg">
      <HealthLine info={info} row={row} onRules={onRules} />
      <div className="flex flex-wrap gap-inline-xl">
        <section aria-label={t(($) => $.consumer.position)} className="flex min-w-panel-md flex-1 flex-col gap-stack-sm">
          {p && total !== null ? (
            <div className="flex flex-wrap justify-between gap-inline-md text-body-1 text-fg">
              <span>{c.filterSubjects.length > 0 ? t(($) => $.cx.allFiltered, { n: formatCount(total), m: formatCount(state.messages) }) : t(($) => $.cx.allInStream, { n: formatCount(total) })}</span>
              <span className="tabular-nums">{t(($) => (none ? $.cx.pctDone : $.cx.pctAcked), { p: fixed(total > 0 ? ((acked ?? 0) / total) * 100 : 100, 0) })}</span>
            </div>
          ) : (
            <p className="text-body-1 text-fg">
              {why === "start" ? t(($) => $.cx.whyStart, { deliver: c.deliver }) : why === "queue" ? t(($) => $.cx.whyQueue) : t(($) => $.cx.whyFilter, { subjects: c.filterSubjects.join(", ") })}
              <br />
              <span className="text-fg-muted">{t(($) => $.cx.workLeft, { n: formatCount(left) })}</span>
            </p>
          )}
          <div role="img" aria-label={p && total !== null ? t(($) => $.cx.barLabel, { acked: formatCount(acked ?? 0), waiting: formatCount(info.numAckPending), todo: formatCount(info.numPending), total: formatCount(total) }) : t(($) => $.cx.leftLabel, { waiting: formatCount(info.numAckPending), todo: formatCount(info.numPending) })} className="flex h-inline-md w-full overflow-hidden rounded-full bg-inset">
            {p && total !== null ? (
              <>
                {seg("bg-accent-compound", acked ?? 0, total, 0)}
                {seg("bg-warning", info.numAckPending, total, 3)}
                {seg("bg-fg-muted", info.numPending, total, 3)}
              </>
            ) : (
              <>
                {seg("bg-warning", info.numAckPending, left || 1, 3)}
                {seg("bg-fg-muted", info.numPending, left || 1, 3)}
              </>
            )}
          </div>
          <div className="grid grid-cols-3 gap-inline-lg">
            {p && total !== null ? (
              none ? (
                <Num tone="bg-accent-compound" label={t(($) => $.cx.done)} value={formatCount(total)} sub={t(($) => $.cx.doneNote)} />
              ) : (
                <Num tone="bg-accent-compound" label={t(($) => $.cx.acked)} hint={t(($) => $.cx.hint.acked)} value={formatCount(acked ?? 0)} sub={rateText} />
              )
            ) : none ? null : (
              <Num tone="bg-accent-compound" label={t(($) => $.cx.acked)} hint={t(($) => $.cx.hint.acked)} value={rate ? t(($) => $.cx.perSecond, { rate: fixed(rate, 1) }) : "—"} sub={row?.drain.kind === "ms" ? t(($) => $.cx.clears, { drain: formatDuration(row.drain.ms) }) : undefined} />
            )}
            {none ? (
              <Num tone="bg-warning" label={t(($) => $.term.awaitingAck)} value={<small>{t(($) => $.cx.noAcksValue)}</small>} sub={t(($) => $.cx.ackNone)} />
            ) : (
              <Num
                tone="bg-warning"
                label={t(($) => $.term.awaitingAck)}
                hint={t(($) => $.cx.hint.wait)}
                value={
                  <>
                    {formatCount(info.numAckPending)} {(c.maxAckPending ?? 0) > 0 ? <small>/ {formatCount(c.maxAckPending ?? 0)}</small> : null}
                  </>
                }
                term={t(($) => $.term.ackPending)}
                bad={full}
                sub={
                  <>
                    <span className="flex items-center gap-inline-xs">
                      <b>{formatCount(info.numRedelivered)}</b> {t(($) => $.field.redelivered)}
                      <InfoHint label={t(($) => $.field.redelivered)}>{t(($) => $.cx.hint.redel)}</InfoHint>
                    </span>
                    {given > 0 ? <span className="text-warning-fg">{t(($) => $.cx.givenUp, { n: formatCount(given) })}</span> : null}
                  </>
                }
              />
            )}
            <Num tone="bg-fg-muted" label={t(($) => $.term.notDeliveredYet)} hint={t(($) => $.cx.hint.todo)} value={`${formatCount(info.numPending)}${rising ? " ↑" : ""}`} term={t(($) => $.field.pending)} />
          </div>
          <div className="flex flex-wrap gap-x-inline-lg gap-y-stack-xs text-caption-1 text-fg-muted">
            {pushOn ? (
              <span className={cn(!info.pushBound && "text-warning-fg")}>
                {t(($) => $.cx.clientListening)} <InfoHint label={t(($) => $.cx.clientListening)}>{t(($) => $.cx.hint.listen)}</InfoHint> <b>{info.pushBound ? t(($) => $.cx.yes) : t(($) => $.cx.no)}</b> {t(($) => $.cx.onSubject, { subject: c.deliverSubject ?? "" })}
              </span>
            ) : (
              <span>
                {t(($) => $.consumer.waitingPulls)} <InfoHint label={t(($) => $.consumer.waitingPulls)}>{t(($) => $.cx.hint.pulls)}</InfoHint> <b>{formatCount(info.numWaiting)}</b>
              </span>
            )}
            <span>
              <Trans t={t} i18nKey={($) => $.cx.lastDelivered} values={{ sequence: String(info.delivered.stream) }} components={{ ago: info.delivered.lastActiveUs ? <Ago us={info.delivered.lastActiveUs} /> : <span>—</span> }} />{" "}
              <InfoHint label={t(($) => $.field.lastDelivered)}>{t(($) => $.cx.hint.delivered)}</InfoHint>
            </span>
            <span>
              {t(($) => $.term.ackFloor)} <InfoHint label={t(($) => $.term.ackFloor)}>{t(($) => $.cx.hint.floor)}</InfoHint> <b>{info.ackFloor.stream}</b>
            </span>
          </div>
        </section>
        <section aria-label={t(($) => $.cx.chartTitle)} className="flex min-w-panel-sm flex-1 flex-col gap-stack-sm">
          <h3 className="text-body-1-strong text-fg">{t(($) => $.cx.chartTitle)}</h3>
          {series.length >= 2 ? (
            <Chart type="area" data={series} x="x" series={[{ key: "n", label: t(($) => $.term.notDeliveredYet) }]} valueFormat={(v) => formatCount(Math.round(v))} xFormat={(v) => fmt().time(new Date(Number(v)))} aria-label={t(($) => $.cx.chartLabel, { from: formatCount(series[0]?.n ?? 0), to: formatCount(series.at(-1)?.n ?? 0) })} />
          ) : (
            <p className="text-body-1 text-fg-muted">{t(($) => $.cx.collecting)}</p>
          )}
        </section>
      </div>
    </div>
  );
}
