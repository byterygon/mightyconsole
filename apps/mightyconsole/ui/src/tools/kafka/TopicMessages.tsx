// A topic's Messages (DOC-21 §7.3 "Topic: Messages"): the messaging core's MessageViewer on
// `kafka.consume`, with the consume bar. Partitions are assigned by hand: no group, nothing is
// committed. It starts from the last n (spread over the partitions by their message counts), the
// earliest, the latest, an offset, offsets per partition or a time, and stops at the end there was
// at the start, at an offset or a time, or follows. The run button always starts anew from the
// bar (as NATS browse), so a run never skips a partition that had shown nothing yet. A payload over
// 1 MiB loads whole through `kafka.messages.get`.
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { liveTimeout, useServices, type MightyClient } from "@/app/client";
import { PageFooter } from "@/app/page";
import { useStore } from "@/app/store";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import * as api from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { FilterBar } from "@/messaging/FilterBar";
import { MessageViewer, RunButton } from "@/messaging/MessageViewer";
import { CodecMenu } from "@/messaging/schemas/CodecMenu";
import type { ViewDecoding } from "@/messaging/schemas/view-decoding";
import { useLiveTail } from "@/messaging/useLiveTail";
import type { ProfileRecord } from "@/profiles/record";
import type { DescribedError, LiveState } from "../types";

/** A consume that does not follow ends by itself; 5 minutes is its default limit (§7.5). */
export const CONSUME_TIMEOUT_MS = 5 * 60_000;

export type ConsumeEnd = "end" | "follow" | "offset" | "time";

export interface ConsumeDraft {
  from: api.KafkaConsumeFrom;
  n: string;
  offset: string;
  /** `partition:offset` pairs, separated by commas or spaces. */
  offsets: string;
  /** `datetime-local` text, in the browser's time zone. */
  time: string;
  /** The partitions read, separated by commas; every one when empty. */
  partitions: string;
  end: ConsumeEnd;
  endOffset: string;
  endTime: string;
  limit: string;
  readCommitted: boolean;
}

/** The profile's consume defaults (`fields.consume`, §7.1): the last 500. */
export function defaultDraft(profile: Pick<ProfileRecord, "fields">): ConsumeDraft {
  const consume = profile.fields["consume"];
  const c = typeof consume === "object" && consume !== null ? (consume as Record<string, unknown>) : {};
  const limit = typeof c["limit"] === "number" && c["limit"] > 0 ? c["limit"] : 500;
  const from: api.KafkaConsumeFrom = c["start"] === "earliest" || c["start"] === "latest" ? c["start"] : "latestN";
  return { from, n: String(limit), offset: "", offsets: "", time: "", partitions: "", end: "end", endOffset: "", endTime: "", limit: "", readCommitted: false };
}

const whole = (text: string): number | null => {
  const t = text.trim().replace(/[,_\s]/g, "");
  return /^\d+$/.test(t) ? Number(t) : null;
};
const words = (key: "howMany" | "offset" | "offsets" | "time" | "partitions" | "endOffset" | "endTime" | "limit") => i18n.t(($) => $.consume.invalid[key], { ns: "kafka" });

/** What `kafka.consume` is asked, or why the bar cannot start. */
export function consumeRequest(d: ConsumeDraft): { start: api.KafkaConsumeStart; end: api.KafkaConsumeEnd | null; follow: boolean; partitions: number[] | null; limit: number | null } | { error: string } {
  let partitions: number[] | null = null;
  if (d.partitions.trim() !== "") {
    const list = d.partitions.split(/[\s,]+/).filter(Boolean).map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
    if (list.some(Number.isNaN)) return { error: words("partitions") };
    partitions = [...new Set(list)].sort((a, b) => a - b);
  }
  let start: api.KafkaConsumeStart;
  switch (d.from) {
    case "latestN": {
      const n = whole(d.n);
      if (n === null || n < 1) return { error: words("howMany") };
      start = { from: "latestN", n };
      break;
    }
    case "earliest":
    case "latest":
      start = { from: d.from };
      break;
    case "offset": {
      const offset = whole(d.offset);
      if (offset === null) return { error: words("offset") };
      start = { from: "offset", offset };
      break;
    }
    case "offsets": {
      const pairs = d.offsets.split(/[\s,]+/).filter(Boolean);
      const offsets: api.KafkaPartitionOffset[] = [];
      for (const pair of pairs) {
        const m = /^(\d+):(\d+)$/.exec(pair);
        if (!m) return { error: words("offsets") };
        offsets.push({ partition: Number(m[1]), offset: Number(m[2]) });
      }
      if (offsets.length === 0) return { error: words("offsets") };
      start = { from: "offsets", offsets };
      // The offsets name the partitions read.
      partitions = null;
      break;
    }
    case "time": {
      const ms = Date.parse(d.time);
      if (d.time === "" || Number.isNaN(ms)) return { error: words("time") };
      start = { from: "time", timeUs: ms * 1000 };
      break;
    }
  }
  let end: api.KafkaConsumeEnd | null = null;
  if (d.end === "offset") {
    const offset = whole(d.endOffset);
    if (offset === null) return { error: words("endOffset") };
    end = { offset };
  }
  if (d.end === "time") {
    const ms = Date.parse(d.endTime);
    if (d.endTime === "" || Number.isNaN(ms)) return { error: words("endTime") };
    end = { timeUs: ms * 1000 };
  }
  let limit: number | null = null;
  if (d.limit.trim() !== "") {
    limit = whole(d.limit);
    if (limit === null || limit < 1) return { error: words("limit") };
  }
  return { start, end, follow: d.end === "follow", partitions, limit };
}

export interface TopicMessagesProps {
  /** The tab is shown and this is its view: a hidden one holds its live tail (TSK-107). */
  active: boolean;
  topic: string;
  profile: ProfileRecord;
  connId: string;
  client: MightyClient;
  note(error: unknown): DescribedError;
  onLive(live: LiveState | null): void;
  registerActions(actions: { primary: () => void; stop: () => void; pause: () => void }): void;
  decoding: ViewDecoding;
}

export function TopicMessages({ active, topic, profile, connId, client, note, onLive, registerActions, decoding }: TopicMessagesProps) {
  const { t } = useTranslation("kafka");
  const services = useServices();
  const { state } = useStore();
  const jqTimeoutMs = state.settings.jqFilterTimeoutMs;
  const [draft, setDraft] = useState<ConsumeDraft>(() => defaultDraft(profile));
  const [decode, setDecode] = useState<api.DecodeOptions>({ key: { codec: "auto" }, value: { codec: "auto" } });
  const [filter, setFilter] = useState<api.Filter>({});
  const set = (patch: Partial<ConsumeDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const request = consumeRequest(draft);
  const open = useMemo(
    () =>
      "error" in request
        ? null
        : (streamId: string) =>
            client.kafka.consume(
              {
                connId,
                streamId,
                topic,
                partitions: request.partitions,
                start: request.start,
                end: request.end,
                follow: request.follow,
                isolation: draft.readCommitted ? "readCommitted" : "readUncommitted",
                decode,
                filter,
                jqTimeoutMs,
                limit: request.limit,
              },
              request.follow ? liveTimeout(api.procedures.kafka.consume) : { timeoutMs: CONSUME_TIMEOUT_MS },
            ),
    // `request` is derived from the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- request follows draft
    [client, connId, topic, draft, decode, filter, jqTimeoutMs],
  );
  const tail = useLiveTail(services, open, note, onLive, active);
  registerActions({ primary: () => tail.start(false), stop: tail.stop, pause: tail.pause });
  const check = useCallback((f: api.Filter) => client.messaging.filter.check({ filter: f }), [client]);
  const loadFull = useCallback(
    async (m: { partition: number | null; offset: string | null }) => {
      if (m.partition === null || m.offset === null) throw new Error(t(($) => $.consume.noOffset));
      const full = await client.kafka.messages.get({ connId, topic, partition: m.partition, offset: Number(m.offset), decode });
      const s = atob(full.payloadRaw);
      return Uint8Array.from(s, (c) => c.charCodeAt(0));
    },
    [client, connId, topic, decode, t],
  );
  const loadSchema = useCallback(
    async (ref: { schema: api.SchemaRef; messageType: string | null }) => {
      const out = await client.messaging.schemas.inspect({ connId, schema: ref.schema, messageType: ref.messageType });
      return out.text || JSON.stringify(out.jsonSchema, null, 2);
    },
    [client, connId],
  );
  const running = tail.status === "live" || tail.status === "paused";
  const problem = "error" in request ? request.error : null;
  const field = (label: string, input: ReactNode) => (
    <Field className="w-auto">
      <FieldLabel>{label}</FieldLabel>
      {input}
    </Field>
  );
  const ends: { value: ConsumeEnd; label: string }[] = [
    { value: "end", label: t(($) => $.consume.endAtStart) },
    { value: "follow", label: t(($) => $.consume.follow) },
    { value: "offset", label: t(($) => $.consume.endOffset) },
    { value: "time", label: t(($) => $.consume.endTime) },
  ];
  const controls = (
    <>
      <div data-slot="message-source" className="flex flex-wrap items-end gap-x-inline-lg gap-y-stack-sm border-b border-border-subtle px-inset-sm py-inset-sm" aria-label={t(($) => $.consume.title)}>
        {field(
          t(($) => $.consume.from),
          <ToggleGroup aria-label={t(($) => $.consume.fromLabel)} size="small" value={[draft.from]} onValueChange={(v) => v[0] && set({ from: v[0] as api.KafkaConsumeFrom })} disabled={running}>
            <ToggleGroupItem value="latestN">{t(($) => $.consume.latestN)}</ToggleGroupItem>
            <ToggleGroupItem value="earliest">{t(($) => $.consume.earliest)}</ToggleGroupItem>
            <ToggleGroupItem value="latest">{t(($) => $.consume.latest)}</ToggleGroupItem>
            <ToggleGroupItem value="offset">{t(($) => $.consume.offset)}</ToggleGroupItem>
            <ToggleGroupItem value="offsets">{t(($) => $.consume.offsets)}</ToggleGroupItem>
            <ToggleGroupItem value="time">{t(($) => $.consume.time)}</ToggleGroupItem>
          </ToggleGroup>,
        )}
        {draft.from === "latestN" ? field(t(($) => $.consume.n), <Input size="small" className="w-control-lg font-mono" value={draft.n} onValueChange={(n) => set({ n })} inputMode="numeric" disabled={running} />) : null}
        {draft.from === "offset" ? field(t(($) => $.consume.offset), <Input size="small" className="w-control-lg font-mono" value={draft.offset} onValueChange={(offset) => set({ offset })} inputMode="numeric" placeholder="0" disabled={running} />) : null}
        {draft.from === "offsets" ? field(t(($) => $.consume.offsets), <Input size="small" className="font-mono" value={draft.offsets} onValueChange={(offsets) => set({ offsets })} placeholder="0:120, 2:57" spellCheck={false} disabled={running} />) : null}
        {draft.from === "time" ? field(t(($) => $.consume.storedAfter), <Input size="small" type="datetime-local" step={1} value={draft.time} onValueChange={(time) => set({ time })} disabled={running} />) : null}
        {draft.from === "offsets" ? null : field(t(($) => $.consume.partitions), <Input size="small" className="w-control-xl font-mono" value={draft.partitions} onValueChange={(partitions) => set({ partitions })} placeholder={t(($) => $.consume.allPartitions)} spellCheck={false} disabled={running} />)}
        {field(
          t(($) => $.consume.until),
          <Select<ConsumeEnd> size="small" items={ends} value={draft.end} onValueChange={(end) => set({ end: end ?? "end" })} disabled={running}>
            {ends.map((e) => (
              <SelectItem key={e.value} value={e.value}>
                {e.label}
              </SelectItem>
            ))}
          </Select>,
        )}
        {draft.end === "offset" ? field(t(($) => $.consume.endOffset), <Input size="small" className="w-control-lg font-mono" value={draft.endOffset} onValueChange={(endOffset) => set({ endOffset })} inputMode="numeric" disabled={running} />) : null}
        {draft.end === "time" ? field(t(($) => $.consume.endTime), <Input size="small" type="datetime-local" step={1} value={draft.endTime} onValueChange={(endTime) => set({ endTime })} disabled={running} />) : null}
        {field(t(($) => $.consume.limit), <Input size="small" className="w-control-xl font-mono" value={draft.limit} onValueChange={(limit) => set({ limit })} inputMode="numeric" placeholder={t(($) => $.consume.noLimit)} disabled={running} />)}
        <Field className="h-control-sm w-auto justify-center">
          <FieldLabel>
            <Switch checked={draft.readCommitted} onCheckedChange={(readCommitted) => set({ readCommitted })} disabled={running} /> {t(($) => $.consume.readCommitted)}
          </FieldLabel>
        </Field>
        <CodecMenu label={t(($) => $.consume.keyCodec)} value={decode.key ?? { codec: "auto" }} onChange={(key) => setDecode((d) => ({ ...d, key }))} schemas={decoding.choices} onManage={decoding.onManage} />
        <CodecMenu label={t(($) => $.consume.valueCodec)} value={decode.value ?? { codec: "auto" }} onChange={(value) => setDecode((d) => ({ ...d, value }))} schemas={decoding.choices} onManage={decoding.onManage} />
        <span className="flex-1" />
        <RunButton tail={tail} label={t(($) => $.consume.title)} fresh disabled={problem !== null} />
      </div>
      {problem ? (
        <p role="alert" className="px-inset-sm py-inset-xs text-caption-1 text-danger-fg">
          {problem}
        </p>
      ) : null}
      <FilterBar system="kafka" applied={filter} onApply={setFilter} check={check} />
    </>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MessageViewer paneKey="kafka.topic" system="kafka" tail={tail} maxMessages={state.settings.liveBuffer} controls={controls} onLoadFull={loadFull} loadSchema={loadSchema} {...(decoding.decodeAs ? { decodeAs: decoding.decodeAs } : {})} query={decoding.query} />
      <PageFooter>
        <span>{draft.end === "follow" ? t(($) => $.consume.footerFollows) : t(($) => $.consume.footerEnds)}</span>
      </PageFooter>
    </div>
  );
}
