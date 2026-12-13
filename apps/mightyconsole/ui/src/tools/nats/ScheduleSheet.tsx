// New schedule… (DOC-21 §6.8.4, OQ 158; mockup frames sc-new, sc-new-cron): where (the schedule's
// subject and the subject it sends to), when (at a time on NATS 2.12; every and cron with a time
// zone, and a source, on 2.14, off with the reason below), and what it sends, through the
// messaging core's Composer. A time already gone is refused before sending; a subject that holds a
// schedule is named, as saving replaces it.
import { useSheetGuard } from "@/app/leave-guard";
import { useCallback, useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { DatePicker } from "@/components/ui/date-picker";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { TimePicker } from "@/components/ui/time-picker";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { MightyClient } from "@/app/client";
import type { Refusal } from "@/app/access-ui";
import type * as api from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { Composer, type ComposerDraft, EMPTY_DRAFT, headerInputs } from "@/messaging/Composer";
import { describeError, schemaChoices } from "@/messaging/compose-helpers";
import type { ProfileRecord } from "@/profiles/record";
import { useTranslation } from "react-i18next";
import { TtlOff } from "./TtlField";
import { EMPTY_SCHEDULE, type ScheduleDraft, type ScheduleKind, atOf, cronRuns, repeatWords, scheduleInput, scheduleProblems } from "./schedule";

export interface ScheduleSheetProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  stream: string;
  /** The stream allows a TTL per message (`Nats-Schedule-TTL` needs it). */
  ttlAllowed: boolean;
  /** Why repeating schedules and a source are off ("Needs NATS 2.14; …"), or null. */
  needs214: string | null;
  version: string;
  /** The schedules the view shows: one on the typed subject is named, as saving replaces it. */
  existing: readonly api.NatsSchedule[];
  initial?: ScheduleDraft | undefined;
  profile: ProfileRecord;
  connId: string;
  client: MightyClient;
  refusal: Refusal | null;
  onSaved(subject: string): void;
}

export function ScheduleSheet({ open, onOpenChange, stream, ttlAllowed, needs214, version, existing, initial, profile, connId, client, refusal, onSaved }: ScheduleSheetProps) {
  const { t } = useTranslation("nats");
  const fmt = useFormat();
  const [d, setD] = useState<ScheduleDraft>(EMPTY_SCHEDULE);
  const [payload, setPayload] = useState<ComposerDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const releaseGuard = useSheetGuard(open, { d, payload });
  useEffect(() => {
    if (!open) return;
    setD(initial ?? EMPTY_SCHEDULE);
    setPayload(EMPTY_DRAFT);
    setErrors({});
  }, [open, initial]);
  const set = (patch: Partial<ScheduleDraft>) => setD((x) => ({ ...x, ...patch }));
  const target = d.target.trim();
  const encode = useCallback((p: api.ComposePayload) => client.messaging.encode({ connId, target: { kind: "subject", subject: target || "_" }, part: "value", payload: p }), [client, connId, target]);
  const inspect = useCallback((schema: api.SchemaRef, messageType: string | null) => client.messaging.schemas.inspect({ connId, schema, messageType }), [client, connId]);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const at = atOf(d);
  const runs = d.kind === "cron" ? cronRuns(d.cron, d.timeZone, new Date()) : null;
  const waiting = existing.find((s) => s.subject === d.subject.trim());
  const send = async (c: ComposerDraft) => {
    const problems = scheduleProblems(d, new Date(), ttlAllowed);
    setErrors(problems);
    const first = Object.values(problems)[0];
    if (first) throw new Error(first);
    try {
      const out = await client.nats.js.schedules.create({ connId, stream, ...scheduleInput(d, ttlAllowed), headers: headerInputs(c.headers), payload: c.value });
      releaseGuard();
      onSaved(d.subject.trim());
      return out.replaced ? t(($) => $.schedules.replacedOn, { subject: d.subject.trim(), sequence: String(out.sequence) }) : t(($) => $.schedules.createdOn, { subject: d.subject.trim(), sequence: String(out.sequence) });
    } catch (e) {
      const err = describeError(e);
      if (err.field && err.field !== "payload" && err.field !== "headers") setErrors({ [err.field]: err.title });
      throw e;
    }
  };
  const fieldError = (name: string) => (errors[name] ? <FieldError match>{errors[name]}</FieldError> : null);
  const kinds: [ScheduleKind, string][] = [
    ["at", t(($) => $.schedules.kindAt)],
    ["every", t(($) => $.schedules.kindEvery)],
    ["cron", t(($) => $.schedules.kindCron)],
  ];
  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="lg">
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{t(($) => $.schedules.newTitle)}</SheetTitle>
          <SheetDescription>{t(($) => $.schedules.newSubtitle, { stream, version })}</SheetDescription>
        </SheetHeader>
        <SheetBody className="flex min-h-0 flex-col">
          <Composer
            sendRefusal={refusal}
            sendWhat={t(($) => $.schedules.what)}
            target={
              <div className="flex w-full flex-col gap-stack-md">
                <section aria-label={t(($) => $.schedules.where)} className="flex flex-wrap gap-inline-md">
                  <Field className="min-w-0 flex-1" invalid={errors["subject"] !== undefined}>
                    <FieldLabel>{t(($) => $.schedules.subject)}</FieldLabel>
                    <Input value={d.subject} onValueChange={(subject) => set({ subject })} placeholder="reminders.sched.trial-c2210" className="font-mono" spellCheck={false} autoComplete="off" />
                    <FieldDescription>{t(($) => $.schedules.subjectHint)}</FieldDescription>
                    {fieldError("subject")}
                  </Field>
                  <Field className="min-w-0 flex-1" invalid={errors["target"] !== undefined}>
                    <FieldLabel>{t(($) => $.schedules.sendsTo)}</FieldLabel>
                    <Input value={d.target} onValueChange={(v) => set({ target: v })} placeholder="reminders.due.trial" className="font-mono" spellCheck={false} autoComplete="off" />
                    <FieldDescription>{t(($) => $.schedules.targetHint, { stream })}</FieldDescription>
                    {fieldError("target")}
                  </Field>
                </section>
                {waiting ? (
                  <Alert intent="warning">
                    <AlertTitle>{t(($) => $.schedules.waitsTitle)}</AlertTitle>
                    <AlertDescription>{t(($) => $.schedules.waitsText, { when: waiting.atUs !== undefined ? fmt.dateTime(new Date(waiting.atUs / 1000)) : repeatWords(waiting), target: waiting.target })}</AlertDescription>
                  </Alert>
                ) : null}
                <section aria-label={t(($) => $.schedules.when)} className="flex flex-col gap-stack-sm">
                  <Field className="w-auto" invalid={errors["when"] !== undefined}>
                    <FieldLabel>{t(($) => $.schedules.when)}</FieldLabel>
                    <ToggleGroup aria-label={t(($) => $.schedules.when)} size="small" value={[d.kind]} onValueChange={(v) => v[0] && set({ kind: v[0] as ScheduleKind })}>
                      {kinds.map(([k, label]) => (
                        <ToggleGroupItem key={k} value={k} disabled={k !== "at" && needs214 !== null} {...(k !== "at" && needs214 ? { title: needs214 } : {})}>
                          {label}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                    {d.kind !== "cron" ? fieldError("when") : null}
                  </Field>
                  {d.kind === "at" ? (
                    <div className="flex flex-wrap gap-inline-md">
                      <Field className="w-auto">
                        <FieldLabel>{t(($) => $.schedules.date)}</FieldLabel>
                        <DatePicker value={d.date} onValueChange={(date) => set({ date })} min={new Date()} />
                      </Field>
                      <Field className="w-auto">
                        <FieldLabel>{t(($) => $.schedules.time)}</FieldLabel>
                        <TimePicker value={d.time} onValueChange={(time) => set({ time })} seconds />
                        <FieldDescription>{at ? t(($) => $.schedules.sentAs, { zone, utc: at.toISOString().replace(/\.\d+Z$/, "Z") }) : t(($) => $.schedules.yourZone, { zone })}</FieldDescription>
                      </Field>
                    </div>
                  ) : null}
                  {needs214 && d.kind === "at" ? <p className="text-caption-1 text-fg-muted">{t(($) => $.schedules.repeatNeeds, { reason: needs214 })}</p> : null}
                  {d.kind === "every" ? (
                    <Field className="w-auto">
                      <FieldLabel>{t(($) => $.schedules.every)}</FieldLabel>
                      <Input value={d.every} onValueChange={(every) => set({ every })} placeholder="30s" className="w-field font-mono" />
                      <FieldDescription>{t(($) => $.schedules.everyHint)}</FieldDescription>
                    </Field>
                  ) : null}
                  {d.kind === "cron" ? (
                    <>
                      <div className="flex flex-wrap gap-inline-md">
                        <Field className="min-w-0 flex-1" invalid={errors["when"] !== undefined}>
                          <FieldLabel>{t(($) => $.schedules.cron)}</FieldLabel>
                          <Input value={d.cron} onValueChange={(cron) => set({ cron })} placeholder="0 0 9 * * *" className="font-mono" spellCheck={false} />
                          <FieldDescription>{d.cron.trim() ? repeatWords({ pattern: d.cron.trim() }) : t(($) => $.schedules.cronHint)}</FieldDescription>
                          {fieldError("when")}
                        </Field>
                        <Field className="w-auto" invalid={errors["timeZone"] !== undefined}>
                          <FieldLabel>{t(($) => $.schedules.timeZone)}</FieldLabel>
                          <Input value={d.timeZone} onValueChange={(timeZone) => set({ timeZone })} placeholder="UTC" className="font-mono" spellCheck={false} />
                          {fieldError("timeZone")}
                        </Field>
                      </div>
                      {runs && "runs" in runs && runs.runs.length > 0 ? (
                        <p className="text-body-1 text-fg-muted">
                          <b>{t(($) => $.schedules.nextRuns)}</b> {fmt.list(runs.runs)}
                        </p>
                      ) : null}
                    </>
                  ) : null}
                  {d.kind !== "at" ? (
                    <Field invalid={errors["source"] !== undefined}>
                      <FieldLabel>{t(($) => $.schedules.source)}</FieldLabel>
                      <Input value={d.source} onValueChange={(source) => set({ source })} placeholder="reports.daily.summary" className="font-mono" spellCheck={false} />
                      <FieldDescription>{t(($) => $.schedules.sourceHint)}</FieldDescription>
                      {fieldError("source")}
                    </Field>
                  ) : null}
                </section>
                {ttlAllowed ? (
                  <Field className="w-auto" invalid={errors["ttlMs"] !== undefined}>
                    <FieldLabel>{t(($) => $.schedules.ttl)}</FieldLabel>
                    <Input value={d.ttl} onValueChange={(ttl) => set({ ttl })} placeholder="1h" className="w-field font-mono" />
                    {fieldError("ttlMs")}
                  </Field>
                ) : (
                  <TtlOff reason={t(($) => $.schedules.ttlOff, { stream })} />
                )}
                <p className="text-caption-1 text-fg-muted">{t(($) => $.schedules.headersOwned)}</p>
              </div>
            }
            schemas={schemaChoices(profile)}
            draft={payload}
            onDraftChange={setPayload}
            encode={encode}
            inspect={inspect}
            onSend={send}
            describe={(e) => {
              const err = describeError(e);
              return err.field === "payload" ? { ...err, field: "value" } : err;
            }}
          />
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
