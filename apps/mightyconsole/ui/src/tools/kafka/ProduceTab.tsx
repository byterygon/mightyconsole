// `kafka.produce { topic? }` (DOC-21 §7.3 "Produce"): the messaging core's Composer with the topic,
// the partition (by the key, or a number), the record's time (now, or set), the compression and a
// tombstone switch (a null value). A schema codec takes its schema from the profile's local schemas
// or from the Schema Registry (the subject from the naming strategy, TopicNameStrategy:
// `<topic>-value`; the latest version or a chosen one). The result line shows the partition and the
// offset. The topic is the tab's, not the URL's: no payload goes into a URL.
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useGateFor } from "@/app/access-ui";
import { Page, PageHeader } from "@/app/page";
import { DisconnectedState } from "@/app/states";
import { Combobox, ComboboxItem } from "@/components/ui/combobox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type * as api from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { Composer, type ComposerDraft, type ComposerRegistry, type ComposerTemplate, EMPTY_DRAFT, headerInputs } from "@/messaging/Composer";
import { describeError, schemaChoices } from "@/messaging/compose-helpers";
import { registryOf } from "@/messaging/schemas/registry";
import type { TabProps } from "../types";
import { treeDataOf } from "./tree-data";

export const produceTitle = () => i18n.t(($) => $.produce.title, { ns: "kafka" });

export const COMPRESSIONS: readonly api.KafkaCompression[] = ["none", "gzip", "snappy", "lz4", "zstd"];

export interface ProduceTarget {
  topic: string;
  /** Empty: by the key (murmur2, as the Java client), or any partition without a key. */
  partition: string;
  /** `datetime-local` text; empty: now. */
  time: string;
  compression: api.KafkaCompression;
  tombstone: boolean;
}

/** The target as `kafka.produce` takes it, or the field at fault and why. */
export function produceTarget(t: ProduceTarget): { partition: number | null; timestampUs: number | null } | { field: string; message: string } {
  if (t.topic.trim() === "") return { field: "topic", message: i18n.t(($) => $.produce.invalid.topic, { ns: "kafka" }) };
  let partition: number | null = null;
  if (t.partition.trim() !== "") {
    if (!/^\d+$/.test(t.partition.trim())) return { field: "partition", message: i18n.t(($) => $.produce.invalid.partition, { ns: "kafka" }) };
    partition = Number(t.partition.trim());
  }
  let timestampUs: number | null = null;
  if (t.time !== "") {
    const ms = Date.parse(t.time);
    if (Number.isNaN(ms)) return { field: "time", message: i18n.t(($) => $.produce.invalid.time, { ns: "kafka" }) };
    timestampUs = ms * 1000;
  }
  return { partition, timestampUs };
}

/** The server's field names, as this form names them. */
const formField = (field: string | undefined) => (field === "timestampUs" ? "time" : field);

export function ProduceTab({ tab, profile, connId, client, useTabActions, updateProfile }: TabProps) {
  const { t } = useTranslation("kafka");
  const [target, setTarget] = useState<ProduceTarget>({ topic: typeof tab.params["topic"] === "string" ? tab.params["topic"] : "", partition: "", time: "", compression: "none", tombstone: false });
  const [draft, setDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null);
  const set = (patch: Partial<ProduceTarget>) => setTarget((x) => ({ ...x, ...patch }));
  const topic = target.topic.trim();
  const templates = (Array.isArray(profile.extras["templates"]) ? profile.extras["templates"] : []) as ComposerTemplate[];
  const topics = (connId ? (treeDataOf(connId).topics ?? []) : []).filter((x) => !x.internal).map((x) => x.name);
  const encode = useCallback((payload: api.ComposePayload) => client.messaging.encode({ connId: connId ?? "", target: { kind: "topic", name: topic || "_" }, part: "value", payload }), [client, connId, topic]);
  const inspect = useCallback((schema: api.SchemaRef, messageType: string | null) => client.messaging.schemas.inspect({ connId: connId ?? "", schema, messageType }), [client, connId]);
  const hasRegistry = registryOf(profile) !== null;
  const registry = useMemo<ComposerRegistry | null>(
    () =>
      hasRegistry && connId
        ? {
            subjects: () => client.messaging.registry.subjects({ connId }),
            versions: (subject: string) => client.messaging.registry.versions({ connId, subject }),
            defaultSubject: topic ? `${topic}-value` : "",
          }
        : null,
    [client, connId, hasRegistry, topic],
  );
  const what = t(($) => $.produce.refusal);
  const sendRefusal = useGateFor("kafka.produce", what, profile);
  useTabActions({ primary: () => document.querySelector<HTMLFormElement>(`[data-tab="${tab.id}"] [data-slot=composer]`)?.requestSubmit() });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const describe = (e: unknown) => {
    const d = describeError(e);
    return { ...d, ...(d.field ? { field: formField(d.field)! } : {}) };
  };
  const send = async (d: ComposerDraft) => {
    const checked = produceTarget(target);
    if ("field" in checked) {
      setFieldError(checked);
      throw new Error(checked.message);
    }
    setFieldError(null);
    try {
      const out = await client.kafka.produce({
        connId,
        topic,
        partition: checked.partition,
        key: d.key,
        headers: headerInputs(d.headers),
        value: target.tombstone ? null : d.value,
        timestampUs: checked.timestampUs,
        compression: target.compression,
      });
      return out.schemaRef ? t(($) => $.produce.sentWithSchema, { partition: out.partition, offset: out.offset, schema: out.schemaRef }) : t(($) => $.produce.sent, { partition: out.partition, offset: out.offset });
    } catch (e) {
      const f = formField(describeError(e).field);
      if (f && f !== "value") setFieldError({ field: f, message: describeError(e).title });
      throw e;
    }
  };
  const error = (field: string) => (fieldError?.field === field ? <FieldError match>{fieldError.message}</FieldError> : null);
  const compressionLabel = (c: api.KafkaCompression) => (c === "none" ? t(($) => $.produce.noCompression) : c);
  return (
    <Page>
      <PageHeader title={produceTitle()} subtitle={t(($) => $.produce.subtitle, { profile: profile.name })} />
      <div data-tab={tab.id} className="mt-stack-md flex min-h-0 flex-1 flex-col border-t border-border-subtle">
        <Composer
          withKey
          target={
            <>
              <Field className="min-w-panel-xs flex-1" invalid={fieldError?.field === "topic"}>
                <FieldLabel>{t(($) => $.produce.topic)}</FieldLabel>
                <Combobox<string> items={topics} inputValue={target.topic} onInputValueChange={(topic) => set({ topic })} placeholder="orders" className="w-full font-mono">
                  {(item: string) => (
                    <ComboboxItem key={item} value={item}>
                      {item}
                    </ComboboxItem>
                  )}
                </Combobox>
                {error("topic")}
              </Field>
              <Field className="w-auto" invalid={fieldError?.field === "partition"}>
                <FieldLabel>{t(($) => $.produce.partition)}</FieldLabel>
                <Input className="w-control-xl font-mono" inputMode="numeric" value={target.partition} onValueChange={(partition) => set({ partition })} placeholder={t(($) => $.produce.byKey)} />
                {error("partition")}
              </Field>
              <Field className="w-auto" invalid={fieldError?.field === "time"}>
                <FieldLabel>{t(($) => $.produce.time)}</FieldLabel>
                <Input type="datetime-local" step={1} value={target.time} onValueChange={(time) => set({ time })} />
                <FieldDescription>{t(($) => $.produce.timeHint)}</FieldDescription>
                {error("time")}
              </Field>
              <Field className="w-auto" invalid={fieldError?.field === "compression"}>
                <FieldLabel>{t(($) => $.produce.compression)}</FieldLabel>
                <Select<api.KafkaCompression> items={COMPRESSIONS.map((c) => ({ value: c, label: compressionLabel(c) }))} value={target.compression} onValueChange={(compression) => set({ compression: compression ?? "none" })}>
                  {COMPRESSIONS.map((c) => (
                    <SelectItem key={c} value={c}>
                      {compressionLabel(c)}
                    </SelectItem>
                  ))}
                </Select>
                {error("compression")}
              </Field>
              <Field className="h-control-md w-auto justify-end">
                <FieldLabel>
                  <Switch checked={target.tombstone} onCheckedChange={(tombstone) => set({ tombstone })} /> {t(($) => $.produce.tombstone)}
                </FieldLabel>
                <FieldDescription>{t(($) => $.produce.tombstoneHint)}</FieldDescription>
              </Field>
              {error("headers")}
            </>
          }
          schemas={schemaChoices(profile)}
          draft={draft}
          onDraftChange={setDraft}
          encode={encode}
          inspect={inspect}
          onSend={send}
          templates={templates}
          describe={describe}
          sendRefusal={sendRefusal}
          sendWhat={what}
          registry={registry}
          {...(updateProfile
            ? {
                onSaveTemplate: (name: string, d: ComposerDraft) =>
                  void updateProfile((r) => {
                    const saved = (Array.isArray(r.extras["templates"]) ? r.extras["templates"] : []) as ComposerTemplate[];
                    return { ...r, extras: { ...r.extras, templates: [...saved.filter((x) => x.name !== name), { id: crypto.randomUUID(), name, draft: d }] } };
                  }),
              }
            : {})}
        />
      </div>
    </Page>
  );
}
