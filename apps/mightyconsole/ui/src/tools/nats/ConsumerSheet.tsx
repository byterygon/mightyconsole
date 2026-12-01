// Create a consumer (§6.4 "Consumer: create (Sheet)", §6.5 pull or push): the name, durable or
// ephemeral, the filter subjects, where delivery starts, the ack policy and wait, the limits, and
// for a push consumer the deliver subject and queue group. The server's error marks its field.
import { useSheetGuard } from "@/app/leave-guard";
import { useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { MightyClient } from "@/app/client";
import { formatDurationText, parseDuration } from "@/app/duration";
import { Fold, Required } from "@/app/form-parts";
import type { NatsAckPolicy, NatsConsumerConfig, NatsConsumerInfo, NatsDeliverFrom, NatsReplayPolicy } from "@/gen/api";
import { describeError } from "@/messaging/compose-helpers";
import { Add } from "@/lib/icons";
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
};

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
    ackWaitMs: ms(d.ackWait) ?? 30_000,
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
  if (d.kind === "push") {
    set("deliverSubject", d.deliverSubject.trim() || undefined);
    set("deliverGroup", d.deliverGroup.trim() || undefined);
  }
  if (!d.durable) set("inactiveThresholdMs", ms(d.inactiveThreshold));
  return out;
}

export interface ConsumerSheetProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  stream: string;
  profileName: string;
  connId: string;
  client: MightyClient;
  onCreated(info: NatsConsumerInfo): void;
}

export function ConsumerSheet({ open, onOpenChange, stream, profileName, connId, client, onCreated }: ConsumerSheetProps) {
  const { t } = useTranslation("nats");
  const [d, setD] = useState<ConsumerDraft>(EMPTY_CONSUMER);
  const releaseGuard = useSheetGuard(open, d);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ title: string; field: string | null } | null>(null);
  useEffect(() => {
    if (!open) return;
    setD(EMPTY_CONSUMER);
    setTried(false);
    setServer(null);
  }, [open]);
  const set = (patch: Partial<ConsumerDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setServer((s) => (s && s.field && s.field in patch ? null : s));
  };
  const errors = consumerErrors(d);
  const fieldOf = (server: string | undefined): string | null => {
    if (!server) return null;
    const map: Record<string, ConsumerField> = { ackWaitMs: "ackWait", startTimeUs: "startTime", inactiveThresholdMs: "inactiveThreshold" };
    return map[server] ?? server;
  };
  const errorOf = (f: ConsumerField): string | null => (server?.field === f ? server.title : tried ? (errors[f] ?? null) : null);
  const save = async () => {
    setTried(true);
    if (Object.keys(errors).length > 0) return;
    setBusy(true);
    setServer(null);
    try {
      const info = await client.nats.js.consumers.create({ connId, stream, config: consumerConfigOf(d) });
      releaseGuard();
      onCreated(info);
      onOpenChange(false);
    } catch (e) {
      const err = describeError(e);
      setServer({ title: err.title, field: fieldOf(err.field) });
    } finally {
      setBusy(false);
    }
  };
  const text = (f: ConsumerField, label: string, placeholder: string, description?: string, extra: { mono?: boolean; numeric?: boolean } = {}) => (
    <Field invalid={errorOf(f) !== null}>
      <FieldLabel>{label}</FieldLabel>
      <Input
        value={d[f] as string}
        onValueChange={(v) => set({ [f]: v } as Partial<ConsumerDraft>)}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        {...(extra.mono ? { className: "font-mono" } : {})}
        {...(extra.numeric ? { inputMode: "numeric" as const } : {})}
      />
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      {errorOf(f) ? <FieldError match>{errorOf(f)}</FieldError> : null}
    </Field>
  );
  const ackWait = d.ackWait || "30s";
  const ackLine = d.ackPolicy === "none" ? t(($) => $.consumer.noAcks) : d.maxDeliver ? t(($) => $.consumerForm.ackLineMax, { policy: d.ackPolicy, wait: ackWait, max: d.maxDeliver }) : t(($) => $.consumerForm.ackLine, { policy: d.ackPolicy, wait: ackWait });
  const to = d.deliverSubject || "…";
  const deliveryLine =
    d.kind === "push" ? (d.deliverGroup ? t(($) => $.consumerForm.pushLineGroup, { subject: to, group: d.deliverGroup }) : t(($) => $.consumerForm.pushLine, { subject: to })) : d.maxWaiting ? t(($) => $.consumerForm.pullLineWaiting, { waiting: d.maxWaiting }) : t(($) => $.term.pull);
  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="lg">
      <SheetContent className="max-w-panel-sheet">
        <SheetHeader>
          <SheetTitle>{t(($) => $.consumerForm.title, { stream })}</SheetTitle>
          <SheetDescription>{profileName}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            id="consumer-form"
            aria-label={t(($) => $.consumerForm.label)}
            className="flex flex-col gap-stack-lg"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
              <Field invalid={errorOf("name") !== null}>
                <FieldLabel>
                  {t(($) => $.field.name)}
                  <Required />
                </FieldLabel>
                <Input value={d.name} onValueChange={(name) => set({ name })} autoComplete="off" spellCheck={false} className="font-mono" placeholder="billing" />
                {errorOf("name") ? <FieldError match>{errorOf("name")}</FieldError> : null}
              </Field>
              <Field>
                <FieldLabel>
                  <Switch checked={d.durable} onCheckedChange={(durable) => set({ durable })} /> {t(($) => $.term.durableLabel)}
                </FieldLabel>
                <FieldDescription>{d.durable ? t(($) => $.consumerForm.durableOn) : t(($) => $.consumerForm.durableOff)}</FieldDescription>
              </Field>
              <div className="col-span-2">
                <SubjectsInput label={t(($) => $.consumerForm.filterSubjects)} value={d.filterSubjects} onChange={(filterSubjects) => set({ filterSubjects })} placeholder={t(($) => $.consumerForm.allSubjects)} />
              </div>
              <Field>
                <FieldLabel>{t(($) => $.field.deliver)}</FieldLabel>
                <Select<NatsDeliverFrom> items={DELIVER.map((v) => ({ value: v, label: deliverLabel(v) }))} value={d.deliver} onValueChange={(deliver) => set({ deliver: deliver ?? "all" })}>
                  {DELIVER.map((v) => (
                    <SelectItem key={v} value={v}>
                      {deliverLabel(v)}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              {d.deliver === "byStartSequence" ? text("startSequence", t(($) => $.consumerForm.startSequence), "1", undefined, { mono: true, numeric: true }) : null}
              {d.deliver === "byStartTime" ? (
                <Field invalid={errorOf("startTime") !== null}>
                  <FieldLabel>{t(($) => $.consumerForm.startTime)}</FieldLabel>
                  <Input type="datetime-local" step={1} value={d.startTime} onValueChange={(startTime) => set({ startTime })} />
                  {errorOf("startTime") ? <FieldError match>{errorOf("startTime")}</FieldError> : null}
                </Field>
              ) : null}
            </div>
            <Fold title={t(($) => $.consumerForm.acknowledgements)} value={ackLine} open>
              <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                <Field>
                  <FieldLabel>{t(($) => $.term.ackPolicy)}</FieldLabel>
                  <Select<NatsAckPolicy> items={ACK.map((v) => ({ value: v, label: ackLabel(v) }))} value={d.ackPolicy} onValueChange={(ackPolicy) => set({ ackPolicy: ackPolicy ?? "explicit" })}>
                    {ACK.map((v) => (
                      <SelectItem key={v} value={v}>
                        {ackLabel(v)}
                      </SelectItem>
                    ))}
                  </Select>
                </Field>
                {d.ackPolicy !== "none" ? text("ackWait", t(($) => $.term.ackWait), "30s", t(($) => $.consumerForm.ackWaitDescription)) : <span />}
                {text("maxDeliver", t(($) => $.term.maxDeliver), t(($) => $.field.noLimit), t(($) => $.consumerForm.maxDeliverDescription), { numeric: true })}
                {text("maxAckPending", t(($) => $.term.maxAckPending), t(($) => $.duration.serverDefault, { ns: "common" }), t(($) => $.consumerForm.maxAckPendingDescription), { numeric: true })}
              </div>
            </Fold>
            <Fold title={t(($) => $.consumerForm.delivery)} value={deliveryLine} open={d.kind === "push"}>
              <ToggleGroup aria-label={t(($) => $.consumerForm.pullOrPush)} value={[d.kind]} onValueChange={(v) => v[0] && set({ kind: v[0] as ConsumerDraft["kind"] })}>
                <ToggleGroupItem value="pull">{t(($) => $.term.pullChoice)}</ToggleGroupItem>
                <ToggleGroupItem value="push">{t(($) => $.term.pushChoice)}</ToggleGroupItem>
              </ToggleGroup>
              <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                {d.kind === "pull" ? text("maxWaiting", t(($) => $.consumerForm.maxWaiting), t(($) => $.duration.serverDefault, { ns: "common" }), undefined, { numeric: true }) : null}
                {d.kind === "push" ? text("deliverSubject", t(($) => $.field.deliverSubject), "deliver.billing", t(($) => $.consumerForm.deliverSubjectDescription), { mono: true }) : null}
                {d.kind === "push" ? text("deliverGroup", t(($) => $.term.queueGroup), t(($) => $.connection.none), t(($) => $.consumerForm.deliverGroupDescription), { mono: true }) : null}
                {!d.durable ? text("inactiveThreshold", t(($) => $.field.inactiveThreshold), formatDurationText(300_000), t(($) => $.consumerForm.inactiveDescription)) : null}
              </div>
            </Fold>
            <Fold title={t(($) => $.field.options)} value={d.headersOnly ? t(($) => $.consumerForm.replayLineHeaders, { replay: d.replay }) : t(($) => $.consumerForm.replayLine, { replay: d.replay })}>
              <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                <Field>
                  <FieldLabel>{t(($) => $.term.replay)}</FieldLabel>
                  <ToggleGroup aria-label={t(($) => $.term.replay)} value={[d.replay]} onValueChange={(v) => v[0] && set({ replay: v[0] as NatsReplayPolicy })}>
                    <ToggleGroupItem value="instant">{t(($) => $.consumerForm.instant)}</ToggleGroupItem>
                    <ToggleGroupItem value="original">{t(($) => $.consumerForm.originalPace)}</ToggleGroupItem>
                  </ToggleGroup>
                </Field>
                <Field>
                  <FieldLabel>
                    <Switch checked={d.headersOnly} onCheckedChange={(headersOnly) => set({ headersOnly })} /> {t(($) => $.consumerForm.headersOnly)}
                  </FieldLabel>
                  <FieldDescription>{t(($) => $.consumerForm.headersOnlyDescription)}</FieldDescription>
                </Field>
              </div>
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
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>{t(($) => $.action.cancel, { ns: "common" })}</Button>
          <Button appearance="primary" type="submit" form="consumer-form" loading={busy}>
            <Icon icon={Add} /> {t(($) => $.consumerForm.create)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
