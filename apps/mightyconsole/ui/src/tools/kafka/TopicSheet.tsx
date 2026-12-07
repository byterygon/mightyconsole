// Create topic (DOC-21 §7.4): name, partitions, replication factor and configs (a KeyValueEditor
// offering the common keys). `kafka.topics.create` answers `Conflict` when the topic exists; the
// server's message shows under the form.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Required } from "@/app/form-parts";
import { useSheetGuard } from "@/app/leave-guard";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { KeyValueEditor, type KeyValueEntry } from "@/components/ui/key-value-editor";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { KafkaTopicSummary } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { Add } from "@/lib/icons";
import { describeError } from "@/messaging/compose-helpers";
import { validateTopicName } from "./profile";

/** Topic configs people set most when creating one. */
export const KNOWN_CONFIGS = ["cleanup.policy", "retention.ms", "retention.bytes", "segment.bytes", "min.insync.replicas", "compression.type", "max.message.bytes", "message.timestamp.type"] as const;

export interface TopicDraft {
  name: string;
  partitions: string;
  replicationFactor: string;
  configs: KeyValueEntry[];
}

export const EMPTY_TOPIC: TopicDraft = { name: "", partitions: "1", replicationFactor: "1", configs: [] };

const count = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN);

export function topicErrors(d: TopicDraft): Partial<Record<keyof TopicDraft, string>> {
  const out: Partial<Record<keyof TopicDraft, string>> = {};
  const name = validateTopicName(d.name);
  if (name) out.name = name;
  const p = count(d.partitions);
  if (!(p >= 1 && p <= 100_000)) out.partitions = i18n.t(($) => $.invalid.partitions, { ns: "kafka" });
  const r = count(d.replicationFactor);
  if (!(r >= 1 && r <= 32_767)) out.replicationFactor = i18n.t(($) => $.invalid.replicationFactor, { ns: "kafka" });
  if (d.configs.some((c) => c.key.trim() === "")) out.configs = i18n.t(($) => $.invalid.configKey, { ns: "kafka" });
  return out;
}

export function TopicSheet({ open, onOpenChange, profileName, connId, client, onCreated }: { open: boolean; onOpenChange(open: boolean): void; profileName: string; connId: string; client: MightyClient; onCreated(topic: KafkaTopicSummary): void }) {
  const { t } = useTranslation("kafka");
  const [d, setD] = useState<TopicDraft>(EMPTY_TOPIC);
  const releaseGuard = useSheetGuard(open, d);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setD(EMPTY_TOPIC);
    setTried(false);
    setServer(null);
  }, [open]);
  const set = (patch: Partial<TopicDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setServer(null);
  };
  const errors = topicErrors(d);
  const errorOf = (f: keyof TopicDraft) => (tried ? (errors[f] ?? null) : null);
  const save = async () => {
    setTried(true);
    if (Object.keys(errors).length > 0) return;
    setBusy(true);
    try {
      const topic = await client.kafka.topics.create({
        connId,
        name: d.name.trim(),
        partitions: count(d.partitions),
        replicationFactor: count(d.replicationFactor),
        configs: Object.fromEntries(d.configs.map((c) => [c.key.trim(), c.value])),
      });
      releaseGuard();
      onCreated(topic);
      onOpenChange(false);
    } catch (e) {
      setServer(describeError(e).title);
    } finally {
      setBusy(false);
    }
  };
  const number = (f: "partitions" | "replicationFactor", label: string) => (
    <Field invalid={errorOf(f) !== null}>
      <FieldLabel>
        {label}
        <Required />
      </FieldLabel>
      <Input inputMode="numeric" value={d[f]} onValueChange={(v) => set({ [f]: v })} autoComplete="off" className="tabular-nums" />
      {errorOf(f) ? <FieldError match>{errorOf(f)}</FieldError> : null}
    </Field>
  );
  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="md">
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{t(($) => $.topicForm.title)}</SheetTitle>
          <SheetDescription>{profileName}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            id="topic-form"
            aria-label={t(($) => $.topicForm.title)}
            className="flex flex-col gap-stack-md"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <Field invalid={errorOf("name") !== null}>
              <FieldLabel>
                {t(($) => $.topicForm.name)}
                <Required />
              </FieldLabel>
              <Input value={d.name} onValueChange={(name) => set({ name })} placeholder="orders.created" autoComplete="off" spellCheck={false} className="font-mono" />
              {errorOf("name") ? <FieldError match>{errorOf("name")}</FieldError> : null}
            </Field>
            <div className="grid grid-cols-2 gap-inline-md">
              {number("partitions", t(($) => $.topics.partitions))}
              {number("replicationFactor", t(($) => $.topics.replicationFactor))}
            </div>
            <Field invalid={errorOf("configs") !== null}>
              <FieldLabel>{t(($) => $.topicForm.configs)}</FieldLabel>
              <KeyValueEditor aria-label={t(($) => $.topicForm.configs)} value={d.configs} onChange={(configs) => set({ configs })} keySuggestions={KNOWN_CONFIGS} allowDuplicates={false} keyLabel={t(($) => $.configs.name)} valueLabel={t(($) => $.configs.value)} addLabel={t(($) => $.topicForm.addConfig)} />
              <FieldDescription>{t(($) => $.topicForm.configsDescription)}</FieldDescription>
              {errorOf("configs") ? <FieldError match>{errorOf("configs")}</FieldError> : null}
            </Field>
          </form>
          {server ? (
            <Alert intent="danger" className="mt-stack-md">
              <AlertDescription>
                <span lang="en">{server}</span>
              </AlertDescription>
            </Alert>
          ) : null}
        </SheetBody>
        <SheetFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>
            {t(($) => $.action.cancel, { ns: "common" })}
          </Button>
          <Button appearance="primary" type="submit" form="topic-form" loading={busy}>
            <Icon icon={Add} /> {t(($) => $.topicForm.create)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
