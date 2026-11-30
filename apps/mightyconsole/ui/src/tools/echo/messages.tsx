// The messaging core on echo's test backend (TSK-80, Mightyconsole spec §5.8): a Messages tab (live
// tail of the topic `echo` in the MessageViewer, with the codec selects and the filter bar) and a
// Composer tab (echo.messages.produce). Every echo connection has its own topic with 3 partitions.
import { useValueQuery } from "@/messaging/query";
import { useCallback, useMemo, useState } from "react";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { liveTimeout, useServices } from "@/app/client";
import { useStore } from "@/app/store";
import * as api from "@/gen/api";
import { CodecSelect } from "@/messaging/CodecSelect";
import { Composer, type ComposerDraft, type ComposerTemplate, EMPTY_DRAFT, headerInputs, type SchemaChoice } from "@/messaging/Composer";
import { FilterBar } from "@/messaging/FilterBar";
import { MessageViewer, RunButton } from "@/messaging/MessageViewer";
import { useLiveTail } from "@/messaging/useLiveTail";
import { describeError, schemaChoices } from "@/messaging/compose-helpers";
import type { TabProps } from "../types";
import { useTranslation } from "react-i18next";
import { useFormat } from "@/i18n/format";
import { i18n } from "@/i18n/i18n";

const TARGET: api.Target = { kind: "topic", name: "echo" };

type StartKind = "earliest" | "latest" | "latestN";

/** `echo.messages`: the topic `echo` in a MessageViewer. */
export function MessagesTab({ profile, connId, client, useTabActions, onLive, note, active, updateProfile }: TabProps) {
  const { t } = useTranslation("echo");
  const query = useValueQuery({ client, profile, updateProfile });
  const services = useServices();
  const { state } = useStore();
  const jqTimeoutMs = state.settings.jqFilterTimeoutMs;
  const [decode, setDecode] = useState<api.DecodeOptions>({ key: { codec: "auto" }, value: { codec: "auto" } });
  const [filter, setFilter] = useState<api.Filter>({});
  const [start, setStart] = useState<StartKind>("latestN");
  const [latestN, setLatestN] = useState("100");
  const [follow, setFollow] = useState(true);
  const [push, setPush] = useState(false);
  const open = useMemo(
    () =>
      connId === null
        ? null
        : (streamId: string, resume: readonly api.LastPosition[] | null) =>
            client.echo.messages.tail(
              {
                connId,
                streamId,
                start: resume
                  ? { kind: "offsets", offsets: resume.filter((p) => p.partition !== undefined && p.offset !== undefined).map((p) => ({ partition: p.partition!, offset: String(BigInt(p.offset!) + 1n) })) }
                  : start === "latestN"
                    ? { kind: "latestN", n: Math.max(0, Number.parseInt(latestN, 10) || 0) }
                    : { kind: start },
                follow,
                push,
                decode,
                filter,
                jqTimeoutMs,
                maxScan: null,
                limit: null,
              },
              liveTimeout(api.procedures.echo.messages.tail),
            ),
    [client, connId, start, latestN, follow, push, decode, filter, jqTimeoutMs],
  );
  const tail = useLiveTail(services, open, note, onLive, active);
  useTabActions({ primary: () => tail.start(tail.status === "ended"), stop: tail.stop, pause: tail.pause });
  const check = useCallback((f: api.Filter) => client.messaging.filter.check({ filter: f }), [client]);
  const loadFull = useCallback(
    async (m: { partition: number | null; offset: string | null }) => {
      if (connId === null || m.partition === null || m.offset === null) throw new Error(i18n.t(($) => $.messages.notConnected, { ns: "echo" }));
      const full = await client.echo.messages.get({ connId, partition: m.partition, offset: m.offset });
      const s = atob(full.payload);
      return Uint8Array.from(s, (c) => c.charCodeAt(0));
    },
    [client, connId],
  );
  const loadSchema = useCallback(
    async (ref: { schema: api.SchemaRef; messageType: string | null }) => {
      const out = await client.messaging.schemas.inspect({ connId, schema: ref.schema, messageType: ref.messageType });
      return out.text || JSON.stringify(out.jsonSchema, null, 2);
    },
    [client, connId],
  );
  const running = tail.status === "live" || tail.status === "paused";
  const controls = (
    <>
      <div data-slot="message-source" className="flex flex-wrap items-end gap-x-inline-lg gap-y-stack-sm border-b border-border-subtle px-inset-sm py-inset-sm">
        <Field className="w-auto">
          <FieldLabel>{t(($) => $.messages.startAt)}</FieldLabel>
          <Select<StartKind>
            size="small"
            disabled={running || push}
            items={[
              { value: "latestN", label: t(($) => $.messages.start.latestN) },
              { value: "earliest", label: t(($) => $.messages.start.earliest) },
              { value: "latest", label: t(($) => $.messages.start.latest) },
            ]}
            value={start}
            onValueChange={(v) => setStart(v ?? "latestN")}
          >
            <SelectItem value="latestN">{t(($) => $.messages.start.latestN)}</SelectItem>
            <SelectItem value="earliest">{t(($) => $.messages.start.earliest)}</SelectItem>
            <SelectItem value="latest">{t(($) => $.messages.start.latest)}</SelectItem>
          </Select>
        </Field>
        {start === "latestN" && !push ? (
          <Field className="w-auto">
            <FieldLabel>{t(($) => $.messages.latestN)}</FieldLabel>
            <Input size="small" value={latestN} onValueChange={setLatestN} inputMode="numeric" disabled={running} />
          </Field>
        ) : null}
        <Field className="h-control-sm w-auto justify-center">
          <FieldLabel>
            <Switch checked={follow} onCheckedChange={setFollow} disabled={running || push} /> {push ? t(($) => $.messages.followNew) : t(($) => $.messages.followNewRecords)}
          </FieldLabel>
        </Field>
        <Field className="h-control-sm w-auto justify-center">
          <FieldLabel>
            <Switch checked={push} onCheckedChange={setPush} disabled={running} /> {t(($) => $.messages.pushOnly)}
          </FieldLabel>
        </Field>
        <CodecSelect label={t(($) => $.codec.key, { ns: "messaging" })} value={decode.key ?? { codec: "auto" }} onChange={(key) => setDecode((d) => ({ ...d, key }))} />
        <CodecSelect label={t(($) => $.codec.value, { ns: "messaging" })} value={decode.value ?? { codec: "auto" }} onChange={(value) => setDecode((d) => ({ ...d, value }))} />
        <span className="flex-1" />
        <RunButton tail={tail} />
      </div>
      <FilterBar system="kafka" applied={filter} onApply={setFilter} check={check} />
    </>
  );
  return (
    <MessageViewer
      paneKey="echo.messages"
      system="kafka"
      tail={tail}
      maxMessages={state.settings.liveBuffer}
      controls={controls}
      onLoadFull={loadFull}
      loadSchema={loadSchema}
      query={query}
    />
  );
}

/** `echo.compose`: the Composer writing to the topic `echo`. */
export function ComposeTab({ profile, connId, client, useTabActions, updateProfile }: TabProps) {
  const { t } = useTranslation("echo");
  const fmt = useFormat();
  const [draft, setDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  const [partition, setPartition] = useState<string>("auto");
  const templates = (Array.isArray(profile.extras["templates"]) ? profile.extras["templates"] : []) as ComposerTemplate[];
  const encode = useCallback((payload: api.ComposePayload) => client.messaging.encode({ connId, target: TARGET, part: "value", payload }), [client, connId]);
  const inspect = useCallback((schema: api.SchemaRef, messageType: string | null) => client.messaging.schemas.inspect({ connId, schema, messageType }), [client, connId]);
  const send = async (d: ComposerDraft) => {
    if (connId === null) throw new Error(t(($) => $.compose.notConnected));
    const out = await client.echo.messages.produce({
      connId,
      partition: partition === "auto" ? null : Number(partition),
      key: d.key,
      headers: headerInputs(d.headers),
      value: d.value,
    });
    // The partition and the offset are identifiers: raw, never grouped.
    const written = String(out.partition);
    const size = fmt.count(out.size);
    return out.schemaRef ? t(($) => $.compose.writtenWithSchema, { partition: written, offset: out.offset, size, schema: out.schemaRef }) : t(($) => $.compose.written, { partition: written, offset: out.offset, size });
  };
  useTabActions({ primary: () => document.querySelector<HTMLFormElement>("[data-slot=composer]")?.requestSubmit() });
  return (
    <Composer
      target={
        <Field className="w-auto">
          <FieldLabel>{t(($) => $.compose.partition)}</FieldLabel>
          <Select<string>
            items={[{ value: "auto", label: t(($) => $.compose.byKey) }, ...[0, 1, 2].map((p) => ({ value: String(p), label: t(($) => $.compose.partitionN, { partition: p }) }))]}
            value={partition}
            onValueChange={(v) => setPartition(v ?? "auto")}
          >
            <SelectItem value="auto">{t(($) => $.compose.byKey)}</SelectItem>
            {[0, 1, 2].map((p) => (
              <SelectItem key={p} value={String(p)}>
                {t(($) => $.compose.partitionN, { partition: p })}
              </SelectItem>
            ))}
          </Select>
        </Field>
      }
      withKey
      schemas={schemaChoices(profile)}
      draft={draft}
      onDraftChange={setDraft}
      encode={encode}
      inspect={inspect}
      onSend={send}
      templates={templates}
      describe={describeError}
      {...(updateProfile
        ? {
            onSaveTemplate: (name: string, d: ComposerDraft) =>
              void updateProfile((r) => ({ ...r, extras: { ...r.extras, templates: [...templates.filter((t) => t.name !== name), { id: crypto.randomUUID(), name, draft: d }] } })),
          }
        : {})}
    />
  );
}

