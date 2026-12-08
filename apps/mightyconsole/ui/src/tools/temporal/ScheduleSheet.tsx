// Create or edit schedule (Mightyconsole spec §9.3 "Create or edit schedule (sheet)", §9.4, TSK-92;
// laid out as the TSK-91 mockup's `temporal-schedule-edit` frame): "Create schedule" on Schedules
// and "Edit" on a schedule (prefilled from `describe.form`, the ID fixed). The workflow it starts
// first (ID, type, task queue with its workers, workflow ID); When: Calendar, Interval or Cron with
// a time zone, the spec in words and the next 5 runs computed in the browser as you type; Input
// open; Policies, Workflow options and State folded, each showing its value. Edit lists what
// changed before it sends the whole schedule with the conflict token; a concurrent change comes
// back as Conflict with Reload. "Show as JSON" shows the request and its CLI command.
import { useSheetGuard } from "@/app/leave-guard";
import { useContext, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { JsonView } from "@/app/json-view";
import { CodeBlock } from "@/components/ui/code-block";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { NoticeContext } from "@/app/page";
import { ErrorState } from "@/app/states";
import type { MightyClient } from "@/app/client";
import type { ScheduleForm, ScheduleOverlap } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { Braces, CalendarClock, ChevronDown, Code } from "@/lib/icons";
import { Trans, useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import type { DescribedError } from "../types";
import { ArgsField } from "./ActionDialogs";
import { scheduleCommand } from "./cli";
import { addressOf, tlsOf } from "./profile";
import { CALENDAR_FIELDS, changesOf, draftErrors, draftOfForm, formOf, newDraft, restSummary, specOf, type Change, type ScheduleDraft, type ShownCalendarField, type WhenKind } from "./schedule-draft";
import { describeCalendar, formatRuns, nextRuns, parseCron, parseRunsText } from "./schedule-preview";
import { DurationField, Fold, ObjectField, QueueWorkers, Required, RetryFields, SuggestInput, WritesTo, isDefaultRetry, useQueueWorkers } from "./sheet-parts";

export type ScheduleSheetMode = { kind: "create" } | { kind: "edit"; scheduleId: string; form: ScheduleForm; conflictToken: string };

export interface ScheduleSheetProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  client: MightyClient;
  connId: string | null;
  profile: ProfileRecord;
  namespace: string;
  mode: ScheduleSheetMode;
  /** Workflow types seen in the namespace's schedules, suggested for the type. */
  suggestions?: { types: readonly string[]; queues?: readonly string[] } | undefined;
  note(e: unknown): DescribedError;
  /** After a create or an update. */
  onSaved(scheduleId: string): void;
  /** Edit's Reload after a conflict: the stored schedule again. */
  onReload?: (() => Promise<{ form: ScheduleForm; conflictToken: string } | null>) | undefined;
}

let zones: string[] | null = null;
/** The time zones the browser knows, for the time zone field's suggestions. */
function timeZones(): string[] {
  if (zones) return zones;
  try {
    zones = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? ["UTC"];
  } catch {
    zones = ["UTC"];
  }
  if (!zones.includes("UTC")) zones = ["UTC", ...zones];
  return zones;
}

/** The edited "When" entry in words, or null when it cannot be read yet. */
function whenInWords(d: ScheduleDraft): string | null {
  if (d.when === "calendar") {
    const c: Record<string, string> = {};
    for (const f of CALENDAR_FIELDS) if (d.calendar[f].trim()) c[f] = d.calendar[f].trim();
    return describeCalendar(c);
  }
  if (d.when === "interval") {
    const every = d.every.trim();
    const offset = d.offset.trim();
    if (!every) return null;
    return offset ? i18n.t(($) => $.schedule.everyOffsetWords, { ns: "temporal", every, offset }) : i18n.t(($) => $.schedule.everyWords, { ns: "temporal", every });
  }
  const cron = parseCron(d.cron);
  if ("error" in cron) return null;
  if (cron.interval) return i18n.t(($) => $.schedule.everyWords, { ns: "temporal", every: cron.interval.every });
  const words = cron.calendar ? describeCalendar(cron.calendar) : null;
  return words && cron.timezone ? `${words} (${cron.timezone})` : words;
}

/** The calendar as a 5-field cron string ("0 2 * * *"), or null when it has seconds or names cron cannot take. */
export function cronOfCalendar(c: Record<string, string>): string | null {
  const v = (k: string, fallback: string) => (c[k] ?? "").trim() || fallback;
  if (v("second", "0") !== "0") return null;
  const fields = [v("minute", "0"), v("hour", "0"), v("dayOfMonth", "*"), v("month", "*"), v("dayOfWeek", "*")];
  return fields.every((f) => /^[\w*,\-/]+$/.test(f)) ? fields.join(" ") : null;
}

export function ScheduleSheet({ open, onOpenChange, client, connId, profile, namespace, mode, suggestions, note, onSaved, onReload }: ScheduleSheetProps) {
  const notify = useContext(NoticeContext);
  const { t } = useTranslation("temporal");
  const calendarLabels: Record<ShownCalendarField, { label: string; hint: string }> = {
    second: { label: t(($) => $.calendar.field.second), hint: "0" },
    minute: { label: t(($) => $.calendar.field.minute), hint: "0" },
    hour: { label: t(($) => $.calendar.field.hour), hint: "0" },
    dayOfMonth: { label: t(($) => $.calendar.field.dayOfMonth), hint: "*" },
    month: { label: t(($) => $.calendar.field.month), hint: "*" },
    dayOfWeek: { label: t(($) => $.calendar.field.dayOfWeek), hint: t(($) => $.calendar.field.dayOfWeekHint) },
  };
  const overlapItems: Record<ScheduleOverlap | "default", string> = {
    default: t(($) => $.overlap.default),
    skip: t(($) => $.overlap.skip),
    bufferOne: t(($) => $.overlap.bufferOne),
    bufferAll: t(($) => $.overlap.bufferAll),
    cancelOther: t(($) => $.overlap.cancelOther),
    terminateOther: t(($) => $.overlap.terminateOther),
    allowAll: t(($) => $.overlap.allowAll),
  };
  const overlapShort: Record<ScheduleOverlap | "default", string> = {
    default: t(($) => $.overlap.skipShort),
    skip: t(($) => $.overlap.skipShort),
    bufferOne: t(($) => $.overlap.bufferOne),
    bufferAll: t(($) => $.overlap.bufferAll),
    cancelOther: t(($) => $.overlap.cancelOtherShort),
    terminateOther: t(($) => $.overlap.terminateOtherShort),
    allowAll: t(($) => $.overlap.allowAll),
  };
  const editing = mode.kind === "edit";
  const [stored, setStored] = useState<{ form: ScheduleForm; conflictToken: string } | null>(mode.kind === "edit" ? { form: mode.form, conflictToken: mode.conflictToken } : null);
  const [d, setD] = useState<ScheduleDraft>(() => (mode.kind === "edit" ? draftOfForm(mode.scheduleId, mode.form) : newDraft()));
  const releaseGuard = useSheetGuard(open, d);
  const [tried, setTried] = useState(false);
  // "Runs" while it is typed (null: it shows the schedule in words).
  const [runsDraft, setRunsDraft] = useState<string | null>(null);
  const [review, setReview] = useState<Change[] | null>(null);
  const [asJson, setAsJson] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);

  useEffect(() => {
    if (!open) return;
    if (mode.kind === "edit") {
      setStored({ form: mode.form, conflictToken: mode.conflictToken });
      setD(draftOfForm(mode.scheduleId, mode.form));
    } else {
      setStored(null);
      setD(newDraft());
    }
    setTried(false);
    setReview(null);
    setAsJson(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const set = (patch: Partial<ScheduleDraft>) => {
    setReview(null);
    setD((old) => ({ ...old, ...patch }));
  };
  const errors = draftErrors(d, editing);
  const valid = Object.keys(errors).length === 0;
  const shown = (key: string) => (tried || key.startsWith("calendar.") || key === "every" || key === "offset" || key === "cron" || key === "timezone" ? errors[key] : undefined);
  const form = valid ? formOf(d) : null;
  const spec = specOf(d);
  const preview = useMemo(() => nextRuns(spec, new Date()), [JSON.stringify(spec)]); // eslint-disable-line react-hooks/exhaustive-deps
  const workers = useQueueWorkers(client, connId, namespace, d.taskQueue, open);
  const target = { address: addressOf(profile), namespace, tls: tlsOf(profile.fields).enabled };
  const scheduleId = mode.kind === "edit" ? mode.scheduleId : d.scheduleId.trim();
  const cli = form ? scheduleCommand(editing ? "update" : "create", scheduleId, form, target) : "";

  const send = async () => {
    if (!form || connId === null) return;
    setBusy(true);
    setError(null);
    try {
      if (editing) await client.temporal.schedules.update({ connId, namespace, scheduleId, schedule: form, conflictToken: stored?.conflictToken ?? null });
      else await client.temporal.schedules.create({ connId, namespace, scheduleId, schedule: form });
      releaseGuard();
      onOpenChange(false);
      notify({ title: editing ? t(($) => $.schedule.updated, { id: scheduleId }) : t(($) => $.schedule.created, { id: scheduleId }), type: "success" });
      onSaved(scheduleId);
    } catch (e) {
      setError(note(e));
      setReview(null);
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    setTried(true);
    if (!form || busy) return;
    if (!editing) return void send();
    if (review) return void send();
    setReview(stored ? changesOf(stored.form, form) : []);
  };

  const reload = async () => {
    if (!onReload) return;
    const fresh = await onReload();
    if (!fresh) return;
    setStored(fresh);
    setD(draftOfForm(scheduleId, fresh.form));
    setError(null);
    setReview(null);
    setTried(false);
  };

  const copyCli = async () => {
    if (!cli) return;
    try {
      await navigator.clipboard.writeText(cli);
      notify({ title: t(($) => $.sheet.copiedCli), description: cli.length > 120 ? `${cli.slice(0, 117)}…` : cli, type: "success" });
    } catch {
      notify({ title: t(($) => $.sheet.copyCliFailed), description: t(($) => $.sheet.clipboardRefused), type: "warning" });
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      submit();
    }
  };

  const text = (key: keyof ScheduleDraft & string, label: string, opts: { placeholder?: string; description?: string; suggest?: readonly string[]; required?: boolean; mono?: boolean } = {}) => (
    <Field invalid={shown(key) !== undefined}>
      <FieldLabel>
        {label}
        {opts.required ? <Required /> : null}
      </FieldLabel>
      {opts.suggest ? (
        <SuggestInput value={String(d[key])} onValueChange={(v) => set({ [key]: v } as Partial<ScheduleDraft>)} items={opts.suggest} {...(opts.placeholder ? { placeholder: opts.placeholder } : {})} />
      ) : (
        <Input value={String(d[key])} onValueChange={(v) => set({ [key]: v } as Partial<ScheduleDraft>)} placeholder={opts.placeholder} autoComplete="off" spellCheck={false} required={opts.required} {...(opts.mono ? { className: "font-mono text-code" } : {})} />
      )}
      {opts.description ? <FieldDescription>{opts.description}</FieldDescription> : null}
      {shown(key) ? <FieldError match>{shown(key)}</FieldError> : null}
    </Field>
  );

  const rest = restSummary(d.rest);
  const words = whenInWords(d);
  const runs = formatRuns(preview.runs, d.timezone);
  const zones = timeZones();
  const policies = [
    t(($) => $.schedule.overlapSummary, { value: overlapShort[d.overlap] }),
    t(($) => $.schedule.catchupSummary, { value: d.catchupWindow.trim() || t(($) => $.schedule.oneYear) }),
    d.pauseOnFailure ? t(($) => $.schedule.pauseOnFailureOn) : t(($) => $.schedule.pauseOnFailureOff),
    t(($) => $.schedule.jitterSummary, { value: d.jitter.trim() || t(($) => $.sheet.noneShort) }),
  ].join(" · ");
  const optionParts = [
    d.executionTimeout.trim() && t(($) => $.start.executionSummary, { value: d.executionTimeout.trim() }),
    d.runTimeout.trim() && t(($) => $.start.runSummary, { value: d.runTimeout.trim() }),
    d.taskTimeout.trim() && t(($) => $.start.taskSummary, { value: d.taskTimeout.trim() }),
    !isDefaultRetry(d.retry) && t(($) => $.schedule.optionRetry),
    d.memo.trim() && t(($) => $.schedule.optionMemo),
    d.searchAttributes.trim() && t(($) => $.schedule.optionSearch),
  ].filter(Boolean);
  const options = optionParts.length > 0 ? optionParts.join(", ") : t(($) => $.schedule.optionsEmpty);
  const bounds =
    d.startTime.trim() || d.endTime.trim()
      ? [d.startTime.trim() && t(($) => $.schedule.from, { time: d.startTime.trim() }), d.endTime.trim() && t(($) => $.schedule.until, { time: d.endTime.trim() })].filter(Boolean).join(" ")
      : t(($) => $.schedule.noBounds);
  const stateText = [
    d.paused ? t(($) => $.schedule.startPaused) : t(($) => $.schedule.startActive),
    bounds,
    d.remainingActions.trim() ? t(($) => $.schedule.remainingSummary, { count: Number(d.remainingActions.trim()) }) : "",
    d.notes.trim() ? `“${d.notes.trim()}”` : t(($) => $.schedule.notesSummary),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="lg">
      <SheetContent onKeyDown={onKeyDown} className="max-w-panel-sheet">
        <SheetHeader>
          <SheetTitle>{editing ? t(($) => $.schedule.edit, { id: scheduleId }) : t(($) => $.schedule.create)}</SheetTitle>
          <SheetDescription>
            {t(($) => $.schedule.subtitle, { namespace, profile: profile.name })}
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            id="schedule-form"
            aria-label={editing ? t(($) => $.schedule.editForm) : t(($) => $.schedule.create)}
            className="flex flex-col gap-stack-lg"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
              {editing ? null : text("scheduleId", t(($) => $.schedule.id), { placeholder: "nightly-report", required: true, description: t(($) => $.schedule.idHelp) })}
              {text("workflowType", t(($) => $.sheet.workflowType), { required: true, suggest: suggestions?.types ?? [], description: t(($) => $.schedule.typeHelp) })}
              <Field invalid={shown("taskQueue") !== undefined}>
                <FieldLabel>
                  {t(($) => $.sheet.taskQueue)}
                  <Required />
                </FieldLabel>
                <SuggestInput value={d.taskQueue} onValueChange={(taskQueue) => set({ taskQueue })} items={suggestions?.queues ?? []} />
                {workers !== null ? (
                  <FieldDescription>
                    <QueueWorkers count={workers} />
                  </FieldDescription>
                ) : null}
                {shown("taskQueue") ? <FieldError match>{shown("taskQueue")}</FieldError> : null}
              </Field>
              {text("workflowId", t(($) => $.sheet.workflowId), { required: true, mono: true, description: t(($) => $.schedule.workflowIdHelp) })}
            </div>

            <section aria-label={t(($) => $.schedule.when)} className="flex flex-col gap-stack-md border-t border-border-subtle pt-stack-sm">
              <h3 className="flex items-center gap-inline-sm text-body-1-strong text-fg">
                <Icon icon={ChevronDown} className="size-icon-md text-fg-muted" /> {t(($) => $.schedule.when)}
              </h3>
              <ToggleGroup aria-label={t(($) => $.schedule.spec)} size="small" value={[d.when]} onValueChange={(v) => v[0] && set({ when: v[0] as WhenKind })} className="self-start">
                <ToggleGroupItem value="calendar">{t(($) => $.schedule.calendar)}</ToggleGroupItem>
                <ToggleGroupItem value="interval">{t(($) => $.schedule.interval)}</ToggleGroupItem>
                <ToggleGroupItem value="cron">{t(($) => $.schedule.cron)}</ToggleGroupItem>
              </ToggleGroup>
              {d.when === "calendar" ? null : d.when === "interval" ? (
                <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                  {text("every", t(($) => $.schedule.every), { placeholder: "1h", description: t(($) => $.schedule.everyHelp) })}
                  {text("offset", t(($) => $.schedule.offset), { placeholder: "0s", description: t(($) => $.schedule.offsetHelp) })}
                </div>
              ) : (
                text("cron", t(($) => $.schedule.cronString), { placeholder: "0 9 * * 1-5", description: t(($) => $.schedule.cronHelp), mono: true })
              )}
              <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                <Field>
                  <FieldLabel>{t(($) => $.schedule.runs)}</FieldLabel>
                  {d.when === "calendar" ? (
                    <Input
                      value={runsDraft ?? words ?? ""}
                      onValueChange={(v) => {
                        setRunsDraft(v);
                        const c = parseRunsText(v);
                        if (c) set({ calendar: { ...d.calendar, ...c } });
                      }}
                      onBlur={() => setRunsDraft(null)}
                      placeholder={t(($) => $.schedule.runsPlaceholder)}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  ) : (
                    <p className="flex h-control-md items-center rounded-md border border-border-subtle px-inset-sm text-body-1 text-fg" role="status">
                      {words ?? t(($) => $.schedule.readSpec)}
                    </p>
                  )}
                  {d.when === "calendar" && runsDraft !== null && parseRunsText(runsDraft) === null ? (
                    <FieldError match>{t(($) => $.schedule.runsError)}</FieldError>
                  ) : d.when === "calendar" && cronOfCalendar(d.calendar) ? (
                    <FieldDescription>
                      <Trans t={t} i18nKey={($) => $.schedule.orCron} values={{ cron: cronOfCalendar(d.calendar) ?? "" }} components={{ code: <span className="font-mono text-code" /> }} />
                    </FieldDescription>
                  ) : null}
                </Field>
                {text("timezone", t(($) => $.schedule.timezone), { placeholder: "UTC", suggest: zones })}
              </div>
              {d.when === "calendar" ? (
                <Fold title={t(($) => $.schedule.calendarFields)} value={CALENDAR_FIELDS.map((f) => d.calendar[f].trim() || (f === "second" || f === "minute" || f === "hour" ? "0" : "*")).join(" ")} open={CALENDAR_FIELDS.some((f) => errors[`calendar.${f}`] !== undefined)}>
                    <div className="grid grid-cols-3 gap-x-inline-xl gap-y-stack-md">
                      {CALENDAR_FIELDS.map((f) => (
                        <Field key={f} invalid={errors[`calendar.${f}`] !== undefined}>
                          <FieldLabel>{calendarLabels[f].label}</FieldLabel>
                          <Input value={d.calendar[f]} onValueChange={(v) => set({ calendar: { ...d.calendar, [f]: v } })} placeholder={calendarLabels[f].hint} autoComplete="off" spellCheck={false} />
                          {errors[`calendar.${f}`] ? <FieldError match>{errors[`calendar.${f}`]}</FieldError> : null}
                        </Field>
                      ))}
                    </div>
                    <p className="text-caption-1 text-fg-muted">{t(($) => $.schedule.calendarHelp)}</p>
                </Fold>
              ) : null}
              {rest.length > 0 ? (
                <div className="text-body-1 text-fg-muted">
                  {t(($) => $.schedule.alsoKept)}
                  <ul className="list-disc ps-inset-lg">
                    {rest.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <div aria-label={t(($) => $.schedule.nextRuns)} className="flex flex-col gap-stack-xs rounded-md bg-inset p-inset-sm text-caption-1 text-fg-muted">
                <span className="text-caption-1-stronger text-fg">{t(($) => $.schedule.next5)}</span>
                {preview.runs.length === 0 ? (
                  <span>{Object.keys(preview.errors).length > 0 ? t(($) => $.schedule.seeRuns) : t(($) => $.schedule.noRuns)}</span>
                ) : (
                  <ol className="flex flex-wrap gap-x-inline-xs">
                    {preview.runs.map((r, i) => (
                      <li key={r.getTime()} data-at={r.toISOString()}>
                        {runs[i]}
                        {i < preview.runs.length - 1 ? <span aria-hidden="true"> ·</span> : null}
                      </li>
                    ))}
                  </ol>
                )}
                <span>{d.jitter.trim() ? t(($) => $.schedule.computedJitter) : t(($) => $.schedule.computed)}</span>
              </div>
            </section>

            <Fold title={t(($) => $.sheet.input)} value={t(($) => $.sheet.inputValue)} open>
              <ArgsField label={t(($) => $.sheet.input)} hideLabel compact description={null} value={d.input} onChange={(input) => set({ input })} onSubmit={submit} />
            </Fold>
            <Fold title={t(($) => $.schedule.policies)} value={policies}>
              <Field>
                <FieldLabel>{t(($) => $.overlap.ifPrevious)}</FieldLabel>
                <Select aria-label={t(($) => $.overlap.label)} items={overlapItems} value={d.overlap} onValueChange={(v) => set({ overlap: v as ScheduleDraft["overlap"] })}>
                  {(Object.keys(overlapItems) as ScheduleDraft["overlap"][]).map((k) => (
                    <SelectItem key={k} value={k}>
                      {overlapItems[k]}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                <DurationField label={t(($) => $.schedule.catchup)} value={d.catchupWindow} onChange={(catchupWindow) => set({ catchupWindow })} placeholder={t(($) => $.schedule.oneYear)} description={t(($) => $.schedule.catchupHelp)} />
                <DurationField label={t(($) => $.schedule.jitter)} value={d.jitter} onChange={(jitter) => set({ jitter })} placeholder={t(($) => $.sheet.none)} description={t(($) => $.schedule.jitterHelp)} />
              </div>
              <Field orientation="horizontal">
                <Checkbox checked={d.pauseOnFailure} onCheckedChange={(v) => set({ pauseOnFailure: v === true })} />
                <FieldLabel>{t(($) => $.schedule.pauseWhenFails)}</FieldLabel>
              </Field>
            </Fold>
            <Fold title={t(($) => $.schedule.options)} value={options}>
              <div className="grid grid-cols-3 gap-x-inline-xl gap-y-stack-md">
                <DurationField label={t(($) => $.start.executionTimeout)} value={d.executionTimeout} onChange={(executionTimeout) => set({ executionTimeout })} placeholder={t(($) => $.sheet.none)} />
                <DurationField label={t(($) => $.start.runTimeout)} value={d.runTimeout} onChange={(runTimeout) => set({ runTimeout })} placeholder={t(($) => $.sheet.none)} />
                <DurationField label={t(($) => $.start.taskTimeout)} value={d.taskTimeout} onChange={(taskTimeout) => set({ taskTimeout })} placeholder="10s" />
              </div>
              <RetryFields value={d.retry} onChange={(retry) => set({ retry })} />
              <ObjectField label={t(($) => $.sheet.memo)} value={d.memo} onChange={(memo) => set({ memo })} description={t(($) => $.sheet.memoHelp)} onSubmit={submit} />
              <ObjectField label={t(($) => $.sheet.searchAttributes)} value={d.searchAttributes} onChange={(searchAttributes) => set({ searchAttributes })} description={t(($) => $.schedule.searchHelp)} onSubmit={submit} />
            </Fold>
            <Fold title={t(($) => $.schedule.state)} value={stateText}>
              <Field orientation="horizontal">
                <Checkbox checked={d.paused} onCheckedChange={(v) => set({ paused: v === true })} />
                <FieldLabel>{t(($) => $.schedule.paused)}</FieldLabel>
              </Field>
              <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                {text("startTime", t(($) => $.schedule.startTime), { placeholder: "2026-12-01T09:00:00Z", description: t(($) => $.schedule.startTimeHelp) })}
                {text("endTime", t(($) => $.schedule.endTime), { placeholder: t(($) => $.sheet.none), description: t(($) => $.schedule.endTimeHelp) })}
              </div>
              {text("notes", t(($) => $.schedule.notes), { placeholder: t(($) => $.schedule.notesPlaceholder) })}
              {text("remainingActions", t(($) => $.schedule.remaining), { placeholder: t(($) => $.schedule.unlimited), description: t(($) => $.schedule.remainingHelp) })}
            </Fold>

            {asJson && form ? (
              <section aria-label={t(($) => $.schedule.request)} className="flex flex-col gap-stack-sm">
                <JsonView modeKey="temporal.schedule.request" defaultMode="text" value={{ scheduleId, schedule: form }} aria-label={t(($) => $.schedule.request)} className="max-h-panel-md" />
                <CodeBlock code={cli} title={`temporal schedule ${editing ? "update" : "create"}`} wrap copyable />
                <Button appearance="secondary" size="small" className="self-start" onClick={() => void copyCli()}>
                  <Icon icon={Code} /> {t(($) => $.sheet.copyCli)}
                </Button>
              </section>
            ) : null}
            <WritesTo profile={profile.name}>{editing ? t(($) => $.schedule.sendsWhole) : t(($) => $.schedule.firstRun)}</WritesTo>
            {tried && !valid ? (
              <p role="alert" className="text-body-1 text-danger-fg">
                {t(($) => $.schedule.correct)}
              </p>
            ) : null}
            {review ? <ChangeList changes={review} /> : null}
            {error?.kind === "Conflict" ? (
              <Alert intent="danger">
                <AlertTitle>{t(($) => $.schedule.changedTitle)}</AlertTitle>
                <AlertDescription>{t(($) => $.schedule.changedDetail)}</AlertDescription>
                {onReload ? (
                  <AlertActions>
                    <Button appearance="secondary" size="small" onClick={() => void reload()}>
                      {t(($) => $.schedule.reload)}
                    </Button>
                  </AlertActions>
                ) : null}
              </Alert>
            ) : error ? (
              <ErrorState error={error} />
            ) : null}
          </form>
        </SheetBody>
        <SheetFooter className="flex-nowrap">
          <Button appearance="subtle" disabled={!form} aria-pressed={asJson} onClick={() => setAsJson((v) => !v)}>
            <Icon icon={Braces} /> {asJson ? t(($) => $.schedule.hideJson) : t(($) => $.schedule.showJson)}
          </Button>
          <span className="flex-1" />
          {review ? <Button appearance="secondary" onClick={() => setReview(null)}>{t(($) => $.schedule.back)}</Button> : <Button appearance="secondary" onClick={() => onOpenChange(false)}>{t(($) => $.sheet.cancel)}</Button>}
          <Button type="submit" form="schedule-form" appearance="primary" loading={busy} disabled={connId === null || (review !== null && review.length === 0)}>
            <Icon icon={CalendarClock} /> {!editing ? t(($) => $.schedule.create) : review ? t(($) => $.schedule.update) : t(($) => $.schedule.review)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/** What the update changes, before it is sent. */
function ChangeList({ changes }: { changes: readonly Change[] }) {
  const { t } = useTranslation("temporal");
  if (changes.length === 0)
    return (
      <p role="status" className="text-body-1 text-fg-muted">
        {t(($) => $.schedule.nothingChanged)}
      </p>
    );
  return (
    <section aria-label={t(($) => $.schedule.changes)} className="flex flex-col gap-stack-xs rounded-md border border-border-subtle px-inset-md py-stack-sm">
      <h3 className="text-body-1-strong text-fg">
        {t(($) => $.schedule.toSend, { count: changes.length })}
      </h3>
      <ul className="flex flex-col gap-stack-xs text-body-1 text-fg">
        {changes.map((c, i) => (
          <li key={`${i}-${c.label}`}>
            <span className="text-body-1-strong">{c.label}</span>: <span className="font-mono text-code text-fg-muted">{c.before ?? t(($) => $.schedule.notSet)}</span> → <span className="font-mono text-code">{c.after ?? t(($) => $.schedule.notSet)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
