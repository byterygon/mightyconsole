// Create or edit a consumer (§6.4 "Consumer: create (Sheet)", §6.5 pull or push): the name, durable
// or ephemeral, the filter subjects, where delivery starts, the ack policy and wait, the limits, the
// backoff and the metadata, for a pull consumer the priority groups (TSK-258), and for a push
// consumer the deliver subject and queue group. An edit
// (TSK-253, Open question 141) keeps the consumer's place; what NATS cannot change on an existing
// consumer is read only with a lock. The server's error marks its field.
import { useSheetGuard } from "@/app/leave-guard";
import { useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectItem } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { MightyClient } from "@/app/client";
import { formatDurationText, parseDuration } from "@/app/duration";
import { IconButton } from "@/components/ui/icon-button";
import { Fold, HintLabel, Required } from "@/app/form-parts";
import type { NatsAckPolicy, NatsConsumerConfig, NatsConsumerInfo, NatsDeliverFrom, NatsPriorityPolicy, NatsReplayPolicy } from "@/gen/api";
import { describeError } from "@/messaging/compose-helpers";
import { Add, Dismiss, LockClosed, Save } from "@/lib/icons";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { SubjectsInput } from "./SubjectsInput";
import { validateSubject } from "./profile";
import { parseCount } from "./stream-form";

export interface ConsumerDraft {
  name: string;
  durable: boolean;
  description: string;
  filterSubjects: string[];
  deliver: NatsDeliverFrom;
  startSequence: string;
  startTime: string;
  ackPolicy: NatsAckPolicy;
  ackWait: string;
  maxDeliver: string;
  maxAckPending: string;
  kind: "pull" | "push";
  maxWaiting: string;
  deliverSubject: string;
  deliverGroup: string;
  inactiveThreshold: string;
  replay: NatsReplayPolicy;
  headersOnly: boolean;
  /** The wait before each redelivery, one duration text per step (the last one repeats). */
  backoff: string[];
  /** The labels a person sets; the server's own `_nats.*` ones are never in it. */
  metadata: { key: string; value: string }[];
  priorityPolicy: NatsPriorityPolicy | "none";
  priorityGroups: string[];
  priorityTimeout: string;
}

export type ConsumerField = keyof ConsumerDraft;

export const EMPTY_CONSUMER: ConsumerDraft = {
  name: "",
  durable: true,
  description: "",
  filterSubjects: [],
  deliver: "all",
  startSequence: "",
  startTime: "",
  ackPolicy: "explicit",
  ackWait: "30s",
  maxDeliver: "",
  maxAckPending: "",
  kind: "pull",
  maxWaiting: "",
  deliverSubject: "",
  deliverGroup: "",
  inactiveThreshold: "",
  replay: "instant",
  headersOnly: false,
  backoff: [],
  metadata: [],
  priorityPolicy: "none",
  priorityGroups: [],
  priorityTimeout: "",
};

/** What NATS cannot change on an existing consumer (DOC-21 Open question 141, checked in the lab). */
const FIXED = ["name", "durable", "deliver", "startSequence", "startTimeUs", "ackPolicy", "replay", "maxWaiting"] as const;
const SERVER_LABEL = /^_nats\./;

/** A `datetime-local` value with seconds, in the browser's time zone. */
function localTime(us: number): string {
  const d = new Date(us / 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** The form's values for a consumer as the server has it: the inverse of `consumerConfigOf`. */
export function consumerDraftOf(c: NatsConsumerConfig): ConsumerDraft {
  const text = (n: number | undefined) => (n === undefined ? "" : String(n));
  return {
    name: c.name,
    durable: c.durable,
    description: c.description ?? "",
    filterSubjects: c.filterSubjects,
    deliver: c.deliver,
    startSequence: text(c.startSequence),
    startTime: c.startTimeUs === undefined ? "" : localTime(c.startTimeUs),
    ackPolicy: c.ackPolicy,
    ackWait: formatDurationText(c.ackWaitMs),
    maxDeliver: text(c.maxDeliver),
    maxAckPending: text(c.maxAckPending),
    kind: c.deliverSubject === undefined ? "pull" : "push",
    maxWaiting: text(c.maxWaiting),
    deliverSubject: c.deliverSubject ?? "",
    deliverGroup: c.deliverGroup ?? "",
    inactiveThreshold: c.inactiveThresholdMs === undefined ? "" : formatDurationText(c.inactiveThresholdMs),
    replay: c.replay,
    headersOnly: c.headersOnly,
    backoff: (c.backoffMs ?? []).map(formatDurationText),
    metadata: Object.entries(c.metadata ?? {})
      .filter(([key]) => !SERVER_LABEL.test(key))
      .map(([key, value]) => ({ key, value })),
    priorityPolicy: c.priorityPolicy ?? "none",
    priorityGroups: c.priorityGroups ?? [],
    priorityTimeout: c.priorityTimeoutMs === undefined ? "" : formatDurationText(c.priorityTimeoutMs),
  };
}

const DELIVER: readonly NatsDeliverFrom[] = ["all", "last", "new", "byStartSequence", "byStartTime", "lastPerSubject"];
const ACK: readonly NatsAckPolicy[] = ["explicit", "all", "none"];

function deliverLabel(from: NatsDeliverFrom): string {
  switch (from) {
    case "all":
      return i18n.t(($) => $.consumerForm.deliver.all, { ns: "nats" });
    case "last":
      return i18n.t(($) => $.consumerForm.deliver.last, { ns: "nats" });
    case "new":
      return i18n.t(($) => $.consumerForm.deliver.new, { ns: "nats" });
    case "byStartSequence":
      return i18n.t(($) => $.consumerForm.deliver.byStartSequence, { ns: "nats" });
    case "byStartTime":
      return i18n.t(($) => $.consumerForm.deliver.byStartTime, { ns: "nats" });
    case "lastPerSubject":
      return i18n.t(($) => $.consumerForm.deliver.lastPerSubject, { ns: "nats" });
  }
}

function ackLabel(policy: NatsAckPolicy): string {
  switch (policy) {
    case "explicit":
      return i18n.t(($) => $.consumerForm.ack.explicit, { ns: "nats" });
    case "all":
      return i18n.t(($) => $.consumerForm.ack.all, { ns: "nats" });
    case "none":
      return i18n.t(($) => $.consumerForm.ack.none, { ns: "nats" });
  }
}

const NAME = /^[^\s.*>/\\]+$/;
/** NATS's rule for a priority group's name (server error 10162). */
const GROUP = /^[\w=/-]{1,16}$/;
const groupError = (name: string) => (GROUP.test(name) ? null : i18n.t(($) => $.invalid.priorityGroupName, { ns: "nats" }));

export function consumerErrors(d: ConsumerDraft): Partial<Record<ConsumerField, string>> {
  const out: Partial<Record<ConsumerField, string>> = {};
  if (d.name.trim() === "") out.name = i18n.t(($) => $.invalid.consumerNameRequired, { ns: "nats" });
  else if (!NAME.test(d.name.trim())) out.name = i18n.t(($) => $.invalid.nameCharacters, { ns: "nats" });
  if (d.deliver === "byStartSequence") {
    const s = parseCount(d.startSequence);
    if (s === null || Number.isNaN(s) || s < 1) out.startSequence = i18n.t(($) => $.invalid.sequence, { ns: "nats" });
  }
  if (d.deliver === "byStartTime" && (d.startTime === "" || Number.isNaN(Date.parse(d.startTime)))) out.startTime = i18n.t(($) => $.invalid.dateTime, { ns: "nats" });
  const wait = parseDuration(d.ackWait);
  if (d.ackPolicy !== "none" && (wait === null || wait === "invalid" || wait === 0)) out.ackWait = i18n.t(($) => $.invalid.ackWait, { ns: "nats" });
  for (const f of ["maxDeliver", "maxAckPending", "maxWaiting"] as const) {
    const n = parseCount(d[f]);
    if (n !== null && (Number.isNaN(n) || n <= 0)) out[f] = i18n.t(($) => $.invalid.countOrDefault, { ns: "nats" });
  }
  if (d.kind === "push") {
    if (d.deliverSubject.trim() === "") out.deliverSubject = i18n.t(($) => $.invalid.deliverSubject, { ns: "nats" });
    else {
      const p = validateSubject(d.deliverSubject.trim());
      if (p) out.deliverSubject = p;
    }
  }
  if (!d.durable) {
    const t = parseDuration(d.inactiveThreshold);
    if (t === "invalid" || t === 0) out.inactiveThreshold = i18n.t(($) => $.invalid.inactiveThreshold, { ns: "nats" });
  }
  if (d.backoff.some((step) => { const v = parseDuration(step); return v === null || v === "invalid" || v === 0; })) out.backoff = i18n.t(($) => $.invalid.backoffStep, { ns: "nats" });
  // NATS refuses a backoff longer than Max deliver allows (server error 10116); a message is delivered once, then once after each wait.
  const max = parseCount(d.maxDeliver);
  if (!out.maxDeliver && d.backoff.length > 0 && max !== null && max <= d.backoff.length) out.maxDeliver = i18n.t(($) => $.invalid.maxDeliverBackoff, { ns: "nats", count: d.backoff.length });
  if (d.kind === "pull" && d.priorityPolicy !== "none" && d.priorityGroups.length === 0) out.priorityGroups = i18n.t(($) => $.invalid.priorityGroupsRequired, { ns: "nats" });
  if (d.kind === "pull" && d.priorityPolicy === "pinnedClient") {
    const t = parseDuration(d.priorityTimeout);
    if (t === "invalid" || t === 0) out.priorityTimeout = i18n.t(($) => $.invalid.priorityTimeout, { ns: "nats" });
  }
  const keys = d.metadata.map((r) => r.key.trim());
  const twice = keys.find((k, i) => k !== "" && keys.indexOf(k) !== i);
  if (keys.some((k) => k === "" || SERVER_LABEL.test(k))) out.metadata = i18n.t(($) => $.invalid.labelName, { ns: "nats" });
  else if (twice !== undefined) out.metadata = i18n.t(($) => $.invalid.labelTwice, { ns: "nats", name: twice });
  return out;
}

export function consumerConfigOf(d: ConsumerDraft): NatsConsumerConfig {
  const n = (t: string) => {
    const v = parseCount(t);
    return v === null || Number.isNaN(v) ? undefined : v;
  };
  const ms = (t: string) => {
    const v = parseDuration(t);
    return v === null || v === "invalid" ? undefined : v;
  };
  const out: NatsConsumerConfig = {
    name: d.name.trim(),
    durable: d.durable,
    filterSubjects: d.filterSubjects,
    deliver: d.deliver,
    ackPolicy: d.ackPolicy,
    // With a backoff NATS takes its first wait as the ack wait.
    ackWaitMs: (d.backoff.length > 0 ? ms(d.backoff[0]!) : ms(d.ackWait)) ?? 30_000,
    replay: d.replay,
    headersOnly: d.headersOnly,
  };
  const set = <K extends keyof NatsConsumerConfig>(k: K, v: NatsConsumerConfig[K] | undefined) => {
    if (v !== undefined) out[k] = v;
  };
  set("description", d.description.trim() || undefined);
  if (d.deliver === "byStartSequence") set("startSequence", n(d.startSequence));
  if (d.deliver === "byStartTime") set("startTimeUs", Number.isNaN(Date.parse(d.startTime)) ? undefined : Date.parse(d.startTime) * 1000);
  set("maxDeliver", n(d.maxDeliver));
  set("maxAckPending", n(d.maxAckPending));
  if (d.kind === "pull") set("maxWaiting", n(d.maxWaiting));
  if (d.kind === "pull" && d.priorityPolicy !== "none") {
    set("priorityPolicy", d.priorityPolicy);
    if (d.priorityGroups.length > 0) out.priorityGroups = d.priorityGroups;
    if (d.priorityPolicy === "pinnedClient") set("priorityTimeoutMs", ms(d.priorityTimeout));
  }
  if (d.kind === "push") {
    set("deliverSubject", d.deliverSubject.trim() || undefined);
    set("deliverGroup", d.deliverGroup.trim() || undefined);
  }
  if (!d.durable) set("inactiveThresholdMs", ms(d.inactiveThreshold));
  const steps = d.backoff.map(ms).filter((v): v is number => v !== undefined);
  if (steps.length > 0) out.backoffMs = steps;
  const labels = d.metadata.filter((r) => r.key.trim() !== "");
  if (labels.length > 0) out.metadata = Object.fromEntries(labels.map((r) => [r.key.trim(), r.value]));
  return out;
}

/** The configuration to send for an edit: the form's, with what NATS cannot change as the server has it. */
function editedConfig(d: ConsumerDraft, was: NatsConsumerConfig): NatsConsumerConfig {
  const out = consumerConfigOf(d) as unknown as Record<string, unknown>;
  for (const k of FIXED) {
    if (was[k] === undefined) delete out[k];
    else out[k] = was[k];
  }
  return out as unknown as NatsConsumerConfig;
}

/** How many settings an edit changes. */
function changesOf(now: NatsConsumerConfig, was: NatsConsumerConfig): number {
  const a = now as unknown as Record<string, unknown>;
  const b = was as unknown as Record<string, unknown>;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).length;
}

export interface ConsumerSheetProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  stream: string;
  profileName: string;
  connId: string;
  client: MightyClient;
  /** The consumer being edited; absent to create one. */
  consumer?: NatsConsumerInfo | undefined;
  onCreated?(info: NatsConsumerInfo): void;
  /** An edit saved; the consumer as the server has it now. */
  onEdited?(info: NatsConsumerInfo): void;
}

function Locked({ on }: { on: boolean }) {
  const { t } = useTranslation("nats");
  return on ? <Icon icon={LockClosed} size="sm" className="text-fg-muted" aria-label={t(($) => $.consumerForm.fixed)} /> : null;
}

export function ConsumerSheet({ open, onOpenChange, stream, profileName, connId, client, consumer, onCreated, onEdited }: ConsumerSheetProps) {
  const { t } = useTranslation("nats");
  const editing = consumer !== undefined;
  const [d, setD] = useState<ConsumerDraft>(EMPTY_CONSUMER);
  const releaseGuard = useSheetGuard(open, d);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ title: string; field: string | null } | null>(null);
  useEffect(() => {
    if (!open) return;
    setD(consumer ? consumerDraftOf(consumer.config) : EMPTY_CONSUMER);
    setTried(false);
    setServer(null);
    // Reset when it opens, not when a refresh of the consumer arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const set = (patch: Partial<ConsumerDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setServer((s) => (s && s.field && s.field in patch ? null : s));
  };
  const errors = consumerErrors(d);
  const fieldOf = (server: string | undefined): string | null => {
    if (!server) return null;
    const map: Record<string, ConsumerField> = { ackWaitMs: "ackWait", startTimeUs: "startTime", inactiveThresholdMs: "inactiveThreshold", backoffMs: "backoff", priorityTimeoutMs: "priorityTimeout" };
    return map[server] ?? server;
  };
  // 10121: the stream's consumer limits (DOC-21 OQ 148), said in the screen's words.
  const refusal = (title: string) => {
    const limit = /exceeds system limit of (\S+)/.exec(title)?.[1];
    return limit === undefined ? title : t(($) => $.invalid.aboveStreamLimit, { limit });
  };
  const errorOf = (f: ConsumerField): string | null => (server?.field === f ? refusal(server.title) : tried ? (errors[f] ?? null) : null);
  const save = async () => {
    setTried(true);
    if (Object.keys(errors).length > 0) return;
    setBusy(true);
    setServer(null);
    try {
      const info = editing ? await client.nats.js.consumers.update({ connId, stream, config: editedConfig(d, consumer.config) }) : await client.nats.js.consumers.create({ connId, stream, config: consumerConfigOf(d) });
      releaseGuard();
      if (editing) onEdited?.(info);
      else onCreated?.(info);
      onOpenChange(false);
    } catch (e) {
      const err = describeError(e);
      setServer({ title: err.title, field: fieldOf(err.field) });
    } finally {
      setBusy(false);
    }
  };
  const fixed = (f: ConsumerField) => editing && (FIXED as readonly string[]).includes(f === "startTime" ? "startTimeUs" : f);
  const changes = consumer ? changesOf(editedConfig(d, consumer.config), editedConfig(consumerDraftOf(consumer.config), consumer.config)) : 0;
  const serverLabels = Object.entries(consumer?.config.metadata ?? {}).filter(([key]) => SERVER_LABEL.test(key));
  const labelCount = d.metadata.length + serverLabels.length;
  const text = (f: ConsumerField, label: string, placeholder: string, description?: string, extra: { mono?: boolean; numeric?: boolean } = {}) => (
    <Field invalid={errorOf(f) !== null}>
      <FieldLabel>{label}</FieldLabel>
      <div className="flex items-center gap-inline-sm">
        <Input
          value={d[f] as string}
          onValueChange={(v) => set({ [f]: v } as Partial<ConsumerDraft>)}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          readOnly={fixed(f)}
          {...(extra.mono ? { className: "font-mono" } : {})}
          {...(extra.numeric ? { inputMode: "numeric" as const } : {})}
        />
        <Locked on={fixed(f)} />
      </div>
      {fixed(f) ? <FieldDescription>{t(($) => $.consumerForm.fixedDescription)}</FieldDescription> : description ? <FieldDescription>{description}</FieldDescription> : null}
      {errorOf(f) ? <FieldError match>{errorOf(f)}</FieldError> : null}
    </Field>
  );
  const policyLabel = {
    none: t(($) => $.priority.none),
    overflow: t(($) => $.priority.overflow),
    pinnedClient: t(($) => $.priority.pinnedClient),
    prioritized: t(($) => $.priority.prioritized),
  };
  const policyDescription = {
    none: t(($) => $.priority.noneDescription),
    overflow: t(($) => $.priority.overflowDescription),
    pinnedClient: t(($) => $.priority.pinnedDescription),
    prioritized: t(($) => $.priority.prioritizedDescription),
  };
  // Prioritized is not offered; a consumer that has it keeps it.
  const policies: ConsumerDraft["priorityPolicy"][] = ["none", "overflow", "pinnedClient", ...(consumer?.config.priorityPolicy === "prioritized" ? (["prioritized"] as const) : [])];
  const groupsLine = d.priorityPolicy === "none" ? policyLabel.none : [policyLabel[d.priorityPolicy], d.priorityGroups.join(", ")].filter(Boolean).join(" · ");
  const ackWait = d.ackWait || "30s";
  const ackLine = d.ackPolicy === "none" ? t(($) => $.consumer.noAcks) : d.maxDeliver ? t(($) => $.consumerForm.ackLineMax, { policy: d.ackPolicy, wait: ackWait, max: d.maxDeliver }) : t(($) => $.consumerForm.ackLine, { policy: d.ackPolicy, wait: ackWait });
  const to = d.deliverSubject || "…";
  const deliveryLine =
    d.kind === "push" ? (d.deliverGroup ? t(($) => $.consumerForm.pushLineGroup, { subject: to, group: d.deliverGroup }) : t(($) => $.consumerForm.pushLine, { subject: to })) : d.maxWaiting ? t(($) => $.consumerForm.pullLineWaiting, { waiting: d.maxWaiting }) : t(($) => $.term.pull);
  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="lg">
      <SheetContent className="max-w-panel-sheet">
        <SheetHeader>
          <SheetTitle>{editing ? t(($) => $.consumerForm.editTitle, { name: consumer.name }) : t(($) => $.consumerForm.title, { stream })}</SheetTitle>
          <SheetDescription>{editing ? t(($) => $.consumerForm.editSubtitle, { stream, profile: profileName }) : profileName}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            id="consumer-form"
            aria-label={editing ? t(($) => $.consumerForm.editLabel) : t(($) => $.consumerForm.label)}
            className="flex flex-col gap-stack-lg"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {editing ? (
              <>
                <Alert intent="success">
                  <AlertDescription>{t(($) => $.consumerForm.keepsPlace, { delivered: consumer.delivered.stream, acknowledged: consumer.ackFloor.stream })}</AlertDescription>
                </Alert>
                <p className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
                  <Icon icon={LockClosed} size="sm" /> {t(($) => $.consumerForm.lockLine)}
                </p>
              </>
            ) : null}
            <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
              <Field invalid={errorOf("name") !== null}>
                <FieldLabel>
                  {t(($) => $.field.name)}
                  <Required />
                </FieldLabel>
                <div className="flex items-center gap-inline-sm">
                  <Input value={d.name} onValueChange={(name) => set({ name })} readOnly={fixed("name")} autoComplete="off" spellCheck={false} className="font-mono" placeholder="billing" />
                  <Locked on={fixed("name")} />
                </div>
                {fixed("name") ? <FieldDescription>{t(($) => $.consumerForm.fixedDescription)}</FieldDescription> : null}
                {errorOf("name") ? <FieldError match>{errorOf("name")}</FieldError> : null}
              </Field>
              <Field>
                <FieldLabel>
                  <Switch checked={d.durable} onCheckedChange={(durable) => set({ durable })} disabled={fixed("durable")} /> {t(($) => $.term.durableLabel)}
                  <Locked on={fixed("durable")} />
                </FieldLabel>
                <FieldDescription>{fixed("durable") ? t(($) => $.consumerForm.fixedDescription) : d.durable ? t(($) => $.consumerForm.durableOn) : t(($) => $.consumerForm.durableOff)}</FieldDescription>
              </Field>
              <div className="col-span-2">{text("description", t(($) => $.field.description), t(($) => $.consumerForm.descriptionPlaceholder))}</div>
              <div className="col-span-2">
                <SubjectsInput label={t(($) => $.consumerForm.filterSubjects)} value={d.filterSubjects} onChange={(filterSubjects) => set({ filterSubjects })} placeholder={t(($) => $.consumerForm.allSubjects)} />
              </div>
              <Field>
                <FieldLabel>{t(($) => $.field.deliver)}</FieldLabel>
                <div className="flex items-center gap-inline-sm">
                  <Select<NatsDeliverFrom> items={DELIVER.map((v) => ({ value: v, label: deliverLabel(v) }))} value={d.deliver} onValueChange={(deliver) => set({ deliver: deliver ?? "all" })} disabled={fixed("deliver")}>
                    {DELIVER.map((v) => (
                      <SelectItem key={v} value={v}>
                        {deliverLabel(v)}
                      </SelectItem>
                    ))}
                  </Select>
                  <Locked on={fixed("deliver")} />
                </div>
                {fixed("deliver") ? <FieldDescription>{t(($) => $.consumerForm.fixedDescription)}</FieldDescription> : null}
              </Field>
              {d.deliver === "byStartSequence" ? text("startSequence", t(($) => $.consumerForm.startSequence), "1", undefined, { mono: true, numeric: true }) : null}
              {d.deliver === "byStartTime" ? (
                <Field invalid={errorOf("startTime") !== null}>
                  <FieldLabel>{t(($) => $.consumerForm.startTime)}</FieldLabel>
                  <Input type="datetime-local" step={1} value={d.startTime} onValueChange={(startTime) => set({ startTime })} readOnly={fixed("startTime")} />
                  {errorOf("startTime") ? <FieldError match>{errorOf("startTime")}</FieldError> : null}
                </Field>
              ) : null}
            </div>
            <Fold title={t(($) => $.consumerForm.acknowledgements)} value={ackLine} open>
              <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                <Field>
                  <FieldLabel>{t(($) => $.term.ackPolicy)}</FieldLabel>
                  <div className="flex items-center gap-inline-sm">
                    <Select<NatsAckPolicy> items={ACK.map((v) => ({ value: v, label: ackLabel(v) }))} value={d.ackPolicy} onValueChange={(ackPolicy) => set({ ackPolicy: ackPolicy ?? "explicit" })} disabled={fixed("ackPolicy")}>
                      {ACK.map((v) => (
                        <SelectItem key={v} value={v}>
                          {ackLabel(v)}
                        </SelectItem>
                      ))}
                    </Select>
                    <Locked on={fixed("ackPolicy")} />
                  </div>
                  {fixed("ackPolicy") ? <FieldDescription>{t(($) => $.consumerForm.fixedDescription)}</FieldDescription> : null}
                </Field>
                {d.ackPolicy === "none" ? (
                  <span />
                ) : d.backoff.length > 0 ? (
                  <Field>
                    <FieldLabel>{t(($) => $.term.ackWait)}</FieldLabel>
                    <Input value={d.backoff[0]!} readOnly className="font-mono" />
                    <FieldDescription>{t(($) => $.consumerForm.ackWaitFromBackoff)}</FieldDescription>
                  </Field>
                ) : (
                  text("ackWait", t(($) => $.term.ackWait), "30s", t(($) => $.consumerForm.ackWaitDescription))
                )}
                {text("maxDeliver", t(($) => $.term.maxDeliver), t(($) => $.field.noLimit), t(($) => $.consumerForm.maxDeliverDescription), { numeric: true })}
                {text("maxAckPending", t(($) => $.term.maxAckPending), t(($) => $.duration.serverDefault, { ns: "common" }), t(($) => $.consumerForm.maxAckPendingDescription), { numeric: true })}
                <Field invalid={errorOf("backoff") !== null} className="col-span-2">
                  <HintLabel hint={t(($) => $.consumerForm.backoffHint)}>{t(($) => $.consumerForm.backoff)}</HintLabel>
                  <div className="flex flex-wrap items-center gap-inline-sm">
                    {d.backoff.map((step, i) => (
                      <div key={i} className="flex items-center gap-inline-xs">
                        <Input aria-label={t(($) => $.consumerForm.backoffStep, { n: i + 1 })} value={step} onValueChange={(v) => set({ backoff: d.backoff.map((x, j) => (j === i ? v : x)) })} autoComplete="off" spellCheck={false} className="w-24 font-mono" />
                        <IconButton appearance="subtle" aria-label={t(($) => $.consumerForm.removeWait, { n: i + 1 })} onClick={() => set({ backoff: d.backoff.filter((_, j) => j !== i) })}>
                          <Icon icon={Dismiss} size="sm" />
                        </IconButton>
                      </div>
                    ))}
                    <Button appearance="subtle" type="button" onClick={() => set({ backoff: [...d.backoff, d.backoff.length > 0 ? d.backoff[d.backoff.length - 1]! : "10s"] })}>
                      <Icon icon={Add} size="sm" /> {t(($) => $.consumerForm.addWait)}
                    </Button>
                  </div>
                  <FieldDescription>{d.backoff.length > 0 ? t(($) => $.consumerForm.backoffLine, { count: d.backoff.length, last: d.backoff[d.backoff.length - 1] ?? "" }) : t(($) => $.consumerForm.noBackoff)}</FieldDescription>
                  {errorOf("backoff") ? <FieldError match>{errorOf("backoff")}</FieldError> : null}
                </Field>
              </div>
            </Fold>
            <Fold title={t(($) => $.consumerForm.delivery)} value={deliveryLine} open={d.kind === "push"}>
              <div className="flex items-center gap-inline-sm">
                <ToggleGroup aria-label={t(($) => $.consumerForm.pullOrPush)} value={[d.kind]} onValueChange={(v) => v[0] && set({ kind: v[0] as ConsumerDraft["kind"] })} disabled={editing}>
                  <ToggleGroupItem value="pull">{t(($) => $.term.pullChoice)}</ToggleGroupItem>
                  <ToggleGroupItem value="push">{t(($) => $.term.pushChoice)}</ToggleGroupItem>
                </ToggleGroup>
                <Locked on={editing} />
                {editing ? <span className="text-caption-1 text-fg-muted">{t(($) => $.consumerForm.kindFixed)}</span> : null}
              </div>
              <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                {d.kind === "pull" ? text("maxWaiting", t(($) => $.consumerForm.maxWaiting), t(($) => $.duration.serverDefault, { ns: "common" }), undefined, { numeric: true }) : null}
                {d.kind === "push" ? text("deliverSubject", t(($) => $.field.deliverSubject), "deliver.billing", t(($) => $.consumerForm.deliverSubjectDescription), { mono: true }) : null}
                {d.kind === "push" ? text("deliverGroup", t(($) => $.term.queueGroup), t(($) => $.connection.none), t(($) => $.consumerForm.deliverGroupDescription), { mono: true }) : null}
                {!d.durable ? text("inactiveThreshold", t(($) => $.field.inactiveThreshold), formatDurationText(300_000), t(($) => $.consumerForm.inactiveDescription)) : null}
              </div>
            </Fold>
            {d.kind === "pull" ? (
              <Fold title={t(($) => $.priority.title)} value={groupsLine} open={d.priorityPolicy !== "none"}>
                <RadioGroup aria-label={t(($) => $.priority.title)} value={d.priorityPolicy} onValueChange={(v) => set({ priorityPolicy: v as ConsumerDraft["priorityPolicy"] })} className="flex flex-col gap-stack-sm">
                  {policies.map((p) => (
                    <label key={p} className="flex items-start gap-inline-sm text-body-1">
                      <RadioGroupItem value={p} />
                      <span>
                        {policyLabel[p]}
                        <span className="block text-caption-1 text-fg-muted">{policyDescription[p]}</span>
                      </span>
                    </label>
                  ))}
                </RadioGroup>
                {errorOf("priorityPolicy") ? <p className="text-caption-1 text-danger-fg">{errorOf("priorityPolicy")}</p> : null}
                {d.priorityPolicy !== "none" ? (
                  <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                    <div className="flex flex-col gap-stack-xs">
                      <SubjectsInput label={t(($) => $.priority.groups)} value={d.priorityGroups} onChange={(priorityGroups) => set({ priorityGroups })} placeholder={t(($) => $.priority.groupPlaceholder)} validate={groupError} />
                      <p className="text-caption-1 text-fg-muted">{t(($) => $.priority.groupsDescription)}</p>
                      {errorOf("priorityGroups") ? <p className="text-caption-1 text-danger-fg">{errorOf("priorityGroups")}</p> : null}
                    </div>
                    {d.priorityPolicy === "pinnedClient" ? text("priorityTimeout", t(($) => $.priority.timeout), "2m", t(($) => $.priority.timeoutDescription), { mono: true }) : null}
                  </div>
                ) : null}
              </Fold>
            ) : null}
            <Fold title={t(($) => $.field.options)} value={d.headersOnly ? t(($) => $.consumerForm.replayLineHeaders, { replay: d.replay }) : t(($) => $.consumerForm.replayLine, { replay: d.replay })}>
              <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                <Field>
                  <FieldLabel>{t(($) => $.term.replay)}</FieldLabel>
                  <div className="flex items-center gap-inline-sm">
                    <ToggleGroup aria-label={t(($) => $.term.replay)} value={[d.replay]} onValueChange={(v) => v[0] && set({ replay: v[0] as NatsReplayPolicy })} disabled={fixed("replay")}>
                      <ToggleGroupItem value="instant">{t(($) => $.consumerForm.instant)}</ToggleGroupItem>
                      <ToggleGroupItem value="original">{t(($) => $.consumerForm.originalPace)}</ToggleGroupItem>
                    </ToggleGroup>
                    <Locked on={fixed("replay")} />
                  </div>
                  {fixed("replay") ? <FieldDescription>{t(($) => $.consumerForm.fixedDescription)}</FieldDescription> : null}
                </Field>
                <Field>
                  <FieldLabel>
                    <Switch checked={d.headersOnly} onCheckedChange={(headersOnly) => set({ headersOnly })} /> {t(($) => $.consumerForm.headersOnly)}
                  </FieldLabel>
                  <FieldDescription>{t(($) => $.consumerForm.headersOnlyDescription)}</FieldDescription>
                </Field>
              </div>
            </Fold>
            <Fold title={t(($) => $.consumerForm.metadata)} value={labelCount > 0 ? t(($) => $.consumerForm.labelsLine, { count: labelCount }) : t(($) => $.connection.none)} open={d.metadata.length > 0 || errorOf("metadata") !== null}>
              <Field invalid={errorOf("metadata") !== null}>
                <FieldDescription>{t(($) => $.consumerForm.metadataDescription)}</FieldDescription>
                <div className="flex flex-col gap-stack-sm">
                  {d.metadata.map((row, i) => (
                    <div key={i} className="flex items-center gap-inline-md">
                      <Input aria-label={t(($) => $.consumerForm.labelName)} value={row.key} onValueChange={(key) => set({ metadata: d.metadata.map((x, j) => (j === i ? { ...x, key } : x)) })} autoComplete="off" spellCheck={false} className="flex-1 font-mono" />
                      <Input aria-label={t(($) => $.consumerForm.labelValue)} value={row.value} onValueChange={(value) => set({ metadata: d.metadata.map((x, j) => (j === i ? { ...x, value } : x)) })} autoComplete="off" spellCheck={false} className="flex-1 font-mono" />
                      <IconButton appearance="subtle" aria-label={t(($) => $.consumerForm.removeLabel, { name: row.key || String(i + 1) })} onClick={() => set({ metadata: d.metadata.filter((_, j) => j !== i) })}>
                        <Icon icon={Dismiss} size="sm" />
                      </IconButton>
                    </div>
                  ))}
                  {serverLabels.map(([key, value]) => (
                    <div key={key} className="flex items-center gap-inline-md">
                      <Input aria-label={t(($) => $.consumerForm.labelName)} value={key} readOnly className="flex-1 font-mono" />
                      <Input aria-label={t(($) => $.consumerForm.labelValue)} value={value} readOnly className="flex-1 font-mono" />
                      <span className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
                        <Icon icon={LockClosed} size="sm" /> {t(($) => $.consumerForm.setByServer)}
                      </span>
                    </div>
                  ))}
                </div>
                <Button appearance="subtle" type="button" className="self-start" onClick={() => set({ metadata: [...d.metadata, { key: "", value: "" }] })}>
                  <Icon icon={Add} size="sm" /> {t(($) => $.consumerForm.addLabel)}
                </Button>
                {errorOf("metadata") ? <FieldError match>{errorOf("metadata")}</FieldError> : null}
              </Field>
            </Fold>
          </form>
          {server ? (
            <Alert intent="danger" className="mt-stack-md">
              <AlertDescription>
                {server.field ? <strong className="font-mono">{server.field}: </strong> : null}
                <span lang="en">{server.title}</span>
              </AlertDescription>
            </Alert>
          ) : null}
        </SheetBody>
        <SheetFooter>
          {editing ? <span className="me-auto text-caption-1 text-fg-muted">{t(($) => $.consumerForm.changes, { count: changes })}</span> : null}
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>{t(($) => $.action.cancel, { ns: "common" })}</Button>
          <Button appearance="primary" type="submit" form="consumer-form" loading={busy} disabled={editing && changes === 0}>
            <Icon icon={editing ? Save : Add} /> {editing ? t(($) => $.consumerForm.save) : t(($) => $.consumerForm.create)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
