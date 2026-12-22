// The Monitor's Events view (DOC-28 §3.6, OQ 17, mockup frames ev-list and ev-noperm): the
// account's JetStream advisories of the last hour, newest first, from the watch. Filters by kind,
// stream and consumer, and a text filter; each kind links to one place: the dead letters, the
// message, the stream or the consumer. The header's Pause pauses the feed too (the watch sends
// nothing while paused). If the account may not subscribe to advisories, the view says so.
import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { columnWidths } from "@/app/table-prefs";
import { CopyButton, PageBar, PageRegion, gutterTable, linkHandlers } from "@/app/page";
import { NewestFirstHead } from "../parts";
import { EmptyLine } from "@/app/states";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import { Select, SelectItem } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableVirtualBody } from "@/components/ui/table";
import { i18n } from "@/i18n/i18n";
import { focusRing } from "@/lib/control";
import { cn } from "@/lib/cn";
import { Add, ArrowCounterclockwise, Delete, DismissCircle, Edit, ErrorCircle, EyeOff, Info, Save, Star, Warning } from "@/lib/icons";
import type { LinkEvent, TabPlace } from "../../types";
import { fmt, formatCount } from "../format";
import type { MonitorEvent } from "./model";

/** The advisory subscription (§3.6). */
export const ADVISORY_SUBJECT = "$JS.EVENT.ADVISORY.>";
const ALL = "";

type Tone = "bad" | "warn" | "info" | "neutral";
type Link = "deadLetters" | "message" | "stream" | "consumer" | null;

/** What the view shows of a kind: icon, tone, the place it links to. */
function kindOf(kind: string): { icon: typeof Info; tone: Tone; link: Link } {
  const [what, action = ""] = kind.split(".");
  if (action === "MAX_DELIVERIES") return { icon: ErrorCircle, tone: "bad", link: "deadLetters" };
  if (action === "MSG_TERMINATED") return { icon: DismissCircle, tone: "bad", link: "deadLetters" };
  if (action === "MSG_NAKED") return { icon: ArrowCounterclockwise, tone: "warn", link: "message" };
  const own: Link = what === "CONSUMER" ? "consumer" : "stream";
  if (action === "LEADER_ELECTED") return { icon: Star, tone: "info", link: own };
  if (action === "QUORUM_LOST") return { icon: Warning, tone: "bad", link: own };
  if (action === "CREATED") return { icon: Add, tone: "info", link: own };
  if (action === "UPDATED") return { icon: Edit, tone: "info", link: own };
  if (action === "DELETED") return { icon: Delete, tone: "neutral", link: null };
  if (action.startsWith("SNAPSHOT") || action.startsWith("RESTORE")) return { icon: Save, tone: "info", link: "stream" };
  return { icon: Info, tone: "neutral", link: null };
}

const TONE: Record<Tone, string> = { bad: "text-danger-fg", warn: "text-warning-fg", info: "text-info-fg", neutral: "text-fg-muted" };

/** A kind in words: "Max deliveries", "Consumer created"; an unknown one as the server named it. */
export function kindLabel(kind: string): string {
  switch (kind) {
    case "CONSUMER.MAX_DELIVERIES":
      return i18n.t(($) => $.monitor.events.kind.maxDeliveries, { ns: "nats" });
    case "CONSUMER.MSG_TERMINATED":
      return i18n.t(($) => $.monitor.events.kind.terminated, { ns: "nats" });
    case "CONSUMER.MSG_NAKED":
      return i18n.t(($) => $.monitor.events.kind.nak, { ns: "nats" });
    case "STREAM.LEADER_ELECTED":
    case "CONSUMER.LEADER_ELECTED":
      return i18n.t(($) => $.monitor.events.kind.leaderElected, { ns: "nats" });
    case "STREAM.QUORUM_LOST":
    case "CONSUMER.QUORUM_LOST":
      return i18n.t(($) => $.monitor.events.kind.quorumLost, { ns: "nats" });
    case "STREAM.CREATED":
      return i18n.t(($) => $.monitor.events.kind.streamCreated, { ns: "nats" });
    case "STREAM.UPDATED":
      return i18n.t(($) => $.monitor.events.kind.streamUpdated, { ns: "nats" });
    case "STREAM.DELETED":
      return i18n.t(($) => $.monitor.events.kind.streamDeleted, { ns: "nats" });
    case "CONSUMER.CREATED":
      return i18n.t(($) => $.monitor.events.kind.consumerCreated, { ns: "nats" });
    case "CONSUMER.UPDATED":
      return i18n.t(($) => $.monitor.events.kind.consumerUpdated, { ns: "nats" });
    case "CONSUMER.DELETED":
      return i18n.t(($) => $.monitor.events.kind.consumerDeleted, { ns: "nats" });
    case "STREAM.SNAPSHOT_CREATE":
    case "STREAM.SNAPSHOT_COMPLETE":
      return i18n.t(($) => $.monitor.events.kind.snapshot, { ns: "nats" });
    case "STREAM.RESTORE_CREATE":
    case "STREAM.RESTORE_COMPLETE":
      return i18n.t(($) => $.monitor.events.kind.restore, { ns: "nats" });
    default:
      return kind;
  }
}

const field = (e: MonitorEvent, key: string): unknown => (typeof e.advisory === "object" && e.advisory !== null ? (e.advisory as Record<string, unknown>)[key] : undefined);

/** The event's numbers in words: the sequence and deliveries, the -TERM reason, the new leader. */
export function eventDetail(e: MonitorEvent): string {
  const seq = e.streamSeq !== undefined ? String(e.streamSeq) : null;
  const reason = field(e, "reason");
  const leader = field(e, "leader");
  switch (e.kind) {
    case "CONSUMER.MAX_DELIVERIES":
      return i18n.t(($) => $.monitor.events.detail.maxDeliveries, { ns: "nats", seq: seq ?? "?", count: e.deliveries ?? 0 });
    case "CONSUMER.MSG_TERMINATED":
      return typeof reason === "string" && reason !== "" ? i18n.t(($) => $.monitor.events.detail.terminatedReason, { ns: "nats", seq: seq ?? "?", reason }) : i18n.t(($) => $.monitor.events.detail.seq, { ns: "nats", seq: seq ?? "?" });
    case "CONSUMER.MSG_NAKED":
      return i18n.t(($) => $.monitor.events.detail.nak, { ns: "nats", seq: seq ?? "?", n: e.deliveries ?? 0 });
    default:
      if (typeof leader === "string" && leader !== "") return i18n.t(($) => $.monitor.events.detail.leader, { ns: "nats", name: leader });
      return seq ? i18n.t(($) => $.monitor.events.detail.seq, { ns: "nats", seq }) : "";
  }
}

/** Where an event links to, or null. */
export function eventPlace(e: MonitorEvent): (TabPlace & { label: string }) | null {
  const { link } = kindOf(e.kind);
  const stream = e.stream;
  if (!stream || !link) return null;
  switch (link) {
    case "deadLetters":
      return e.consumer ? { kind: "nats.consumer", params: { stream, consumer: e.consumer, view: "deadLetters" }, title: e.consumer, label: i18n.t(($) => $.monitor.events.link.deadLetters, { ns: "nats" }) } : null;
    case "message":
      return { kind: "nats.stream", params: { stream, view: "messages", ...(e.streamSeq !== undefined ? { seq: e.streamSeq } : {}) }, title: stream, label: i18n.t(($) => $.monitor.events.link.message, { ns: "nats" }) };
    case "consumer":
      return e.consumer ? { kind: "nats.consumer", params: { stream, consumer: e.consumer }, title: e.consumer, label: i18n.t(($) => $.monitor.events.link.consumer, { ns: "nats" }) } : null;
    case "stream":
      return { kind: "nats.stream", params: { stream }, title: stream, label: i18n.t(($) => $.monitor.events.link.stream, { ns: "nats" }) };
  }
}

export interface EventsViewProps {
  /** Oldest first, as the watch keeps them. */
  events: readonly MonitorEvent[];
  denied: boolean;
  go(place: TabPlace, event?: LinkEvent): void;
}

export function EventsView({ events, denied, go }: EventsViewProps) {
  const { t } = useTranslation("nats");
  const [kind, setKind] = useState(ALL);
  const [stream, setStream] = useState(ALL);
  const [consumer, setConsumer] = useState(ALL);
  const [text, setText] = useState("");
  const options = useMemo(() => {
    const kinds = new Set<string>();
    const streams = new Set<string>();
    const consumers = new Set<string>();
    for (const e of events) {
      kinds.add(e.kind);
      if (e.stream) streams.add(e.stream);
      if (e.consumer) consumers.add(e.consumer);
    }
    return { kinds: [...kinds].sort(), streams: [...streams].sort(), consumers: [...consumers].sort() };
  }, [events]);
  const rows = useMemo(() => {
    const q = text.trim().toLowerCase();
    const out: MonitorEvent[] = [];
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      if (kind !== ALL && e.kind !== kind) continue;
      if (stream !== ALL && e.stream !== stream) continue;
      if (consumer !== ALL && e.consumer !== consumer) continue;
      if (q && ![kindLabel(e.kind), e.stream ?? "", e.consumer ?? "", eventDetail(e)].some((s) => s.toLowerCase().includes(q))) continue;
      out.push(e);
    }
    return out;
  }, [events, kind, stream, consumer, text]);

  if (denied) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-stack-md px-inset-lg py-inset-xl text-center">
        <Icon icon={EyeOff} size="xl" className="text-fg-muted" />
        <h3 className="text-subtitle-2 text-fg">{t(($) => $.monitor.events.denied)}</h3>
        <p className="max-w-panel-md text-body-1 text-fg-muted">{t(($) => $.monitor.events.deniedHint, { subject: ADVISORY_SUBJECT })}</p>
        <CopyButton value={ADVISORY_SUBJECT} what={t(($) => $.monitor.events.subject)} labelled />
      </div>
    );
  }

  const clear = () => {
    setKind(ALL);
    setStream(ALL);
    setConsumer(ALL);
    setText("");
  };
  // The trigger names what the filter filters, as ev-list draws it: "Kind  All kinds".
  const named = (label: string, shown: string) => (
    <>
      <span className="text-fg-muted">{label}</span> {shown}
    </>
  );
  const select = (label: string, all: string, value: string, set: (v: string) => void, items: readonly string[], show: (v: string) => string = (v) => v) => (
    <Select<string> size="small" aria-label={label} items={[{ value: ALL, label: named(label, all) }, ...items.map((v) => ({ value: v, label: named(label, show(v)) }))]} value={value} onValueChange={(v) => set(v ?? ALL)} className="w-auto min-w-field">
      <SelectItem value={ALL}>{all}</SelectItem>
      {items.map((v) => (
        <SelectItem key={v} value={v}>
          {show(v)}
        </SelectItem>
      ))}
    </Select>
  );
  const th = "text-caption-1 font-semibold text-fg-muted";
  const render = (e: MonitorEvent) => <EventLine key={e.seq} e={e} go={go} />;
  return (
    <>
      <PageBar aria-label={t(($) => $.monitor.events.filters)}>
        {select(t(($) => $.monitor.events.kindLabel), t(($) => $.monitor.events.allKinds), kind, setKind, options.kinds, kindLabel)}
        {select(t(($) => $.term.streamTitle), t(($) => $.monitor.events.allStreams), stream, setStream, options.streams)}
        {select(t(($) => $.term.consumerTitle), t(($) => $.monitor.events.allConsumers), consumer, setConsumer, options.consumers)}
        <SearchInput value={text} onValueChange={setText} placeholder={t(($) => $.monitor.events.filterPlaceholder)} aria-label={t(($) => $.monitor.events.filterPlaceholder)} className="w-panel-xs" />
      </PageBar>
      <PageRegion>
        {rows.length === 0 ? (
          <div className="px-inset-sm">
            {events.length === 0 ? (
              <EmptyLine>{t(($) => $.monitor.events.none)}</EmptyLine>
            ) : (
              <EmptyLine action={<Button appearance="secondary" onClick={clear}>{t(($) => $.action.clearFilters)}</Button>}>{t(($) => $.monitor.events.noMatch)}</EmptyLine>
            )}
          </div>
        ) : (
          <Table {...columnWidths("nats.events")} size="small" aria-label={t(($) => $.monitor.events.title)} className={cn("min-h-0 flex-1", gutterTable)} tableClassName="[&_td]:px-inline-sm [&_th]:px-inline-sm">
            <TableHeader>
              <TableRow>
                <NewestFirstHead className={th}>{t(($) => $.monitor.events.time)}</NewestFirstHead>
                <TableHead className={th}>{t(($) => $.monitor.events.kindLabel)}</TableHead>
                <TableHead className={th}>{t(($) => $.term.streamTitle)}</TableHead>
                <TableHead className={th}>{t(($) => $.term.consumerTitle)}</TableHead>
                <TableHead className={th}>{t(($) => $.monitor.events.detailLabel)}</TableHead>
                <TableHead className={th} resizable={false} />
              </TableRow>
            </TableHeader>
            {rows.length > 200 ? <TableVirtualBody count={rows.length} renderRow={(i) => render(rows[i]!)} /> : <TableBody>{rows.map(render)}</TableBody>}
          </Table>
        )}
      </PageRegion>
      <footer className="flex shrink-0 items-center gap-inline-md border-t border-border-subtle px-inset-lg py-stack-sm text-caption-1 text-fg-muted">
        {t(($) => $.monitor.events.footer, { count: events.length, n: formatCount(events.length), subject: ADVISORY_SUBJECT })}
      </footer>
    </>
  );
}

const EventLine = memo(function EventLine({ e, go }: { e: MonitorEvent; go(place: TabPlace, event?: LinkEvent): void }) {
  const k = kindOf(e.kind);
  const place = eventPlace(e);
  return (
    <TableRow>
      <TableCell className="font-mono">{fmt().time(new Date(e.tMs))}</TableCell>
      <TableCell>
        <span className="inline-flex items-center gap-inline-sm whitespace-nowrap">
          <Icon icon={k.icon} size="md" className={TONE[k.tone]} />
          {kindLabel(e.kind)}
        </span>
      </TableCell>
      <TableCell className="font-semibold">{e.stream ?? <span className="text-fg-muted">—</span>}</TableCell>
      <TableCell>{e.consumer ?? <span className="text-fg-muted">—</span>}</TableCell>
      <TableCell className="text-fg-muted">{eventDetail(e)}</TableCell>
      <TableCell align="end">
        {place ? (
          <button type="button" className={cn("rounded-sm text-fg-link hover:underline", focusRing)} {...linkHandlers((ev) => go({ kind: place.kind, params: place.params, title: place.title }, ev))}>
            {place.label}
          </button>
        ) : null}
      </TableCell>
    </TableRow>
  );
});
