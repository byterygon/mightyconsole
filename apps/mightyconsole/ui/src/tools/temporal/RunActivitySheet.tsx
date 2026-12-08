// Run activity (Mightyconsole spec §9.3 "Activities", §9.4, TSK-92; mockup frame
// `temporal-standalone-activity`): a standalone activity, run without a workflow. Type and task
// queue (suggested from the loaded rows; the queue says how many workers poll it for activities),
// a generated activity ID, the input as a Monaco JSON array, the two close timeouts (at least one),
// and folded retry policy, heartbeat and ID policy. Ctrl+Enter runs; the toast carries the run ID
// and Open activity. "Copy as CLI command" gives the same request as `temporal activity start`.
import { useSheetGuard } from "@/app/leave-guard";
import { useContext, useEffect, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { InputGroup, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectItem } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipShortcut, TooltipTrigger } from "@/components/ui/tooltip";
import { NoticeContext } from "@/app/page";
import { ErrorState } from "@/app/states";
import type { MightyClient } from "@/app/client";
import type { ActivityIdConflictPolicy, ActivityStartInput, IdReusePolicy } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { ArrowCounterclockwise, Code, Flash } from "@/lib/icons";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import type { DescribedError, LinkEvent } from "../types";
import { ArgsField, parseArgs } from "./ActionDialogs";
import { activityStartCommand } from "./cli";
import { addressOf, tlsOf } from "./profile";
import { DurationField, Fold, QueueWorkers, Required, RetryFields, RunIdLine, SuggestInput, WritesTo, durationError, randomSuffix, isDefaultRetry, retryErrors, retryPolicyOf, retrySummary, retryText, useQueueWorkers, type RetryText } from "./sheet-parts";

export interface RunActivitySheetProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  client: MightyClient;
  connId: string | null;
  profile: ProfileRecord;
  namespace: string;
  /** Activity types and task queues seen in the loaded rows. */
  suggestions?: { types: readonly string[]; queues: readonly string[] } | undefined;
  note(e: unknown): DescribedError;
  onOpenActivity(activityId: string, runId: string, event?: LinkEvent): void;
  /** Called after a run, e.g. to refresh the list. */
  onStarted?: (() => void) | undefined;
}

export interface ActivityDraft {
  activityType: string;
  taskQueue: string;
  activityId: string;
  input: string;
  startToClose: string;
  scheduleToClose: string;
  scheduleToStart: string;
  heartbeat: string;
  retry: RetryText;
  idReusePolicy: IdReusePolicy | "default";
  idConflictPolicy: ActivityIdConflictPolicy | "default";
}

const generatedId = (type: string) => `${(type.trim() || "activity").replace(/[^A-Za-z0-9_.-]+/g, "-")}-${randomSuffix()}`;

export function activityDraft(): ActivityDraft {
  return {
    activityType: "",
    taskQueue: "",
    activityId: generatedId(""),
    input: "",
    startToClose: "30s",
    scheduleToClose: "",
    scheduleToStart: "",
    heartbeat: "",
    retry: retryText(null),
    idReusePolicy: "default",
    idConflictPolicy: "default",
  };
}

/** The request the draft makes, or the first reason it cannot be sent. */
export function activityInputOf(d: ActivityDraft): { input: Omit<ActivityStartInput, "connId" | "namespace"> } | { error: string } {
  if (d.activityType.trim() === "") return { error: i18n.t(($) => $.sheet.nameActivityType, { ns: "temporal" }) };
  if (d.taskQueue.trim() === "") return { error: i18n.t(($) => $.sheet.nameTaskQueue, { ns: "temporal" }) };
  if (d.activityId.trim() === "") return { error: i18n.t(($) => $.sheet.giveActivityId, { ns: "temporal" }) };
  const args = parseArgs(d.input);
  if ("error" in args) return { error: i18n.t(($) => $.sheet.fieldError, { ns: "temporal", field: i18n.t(($) => $.sheet.input, { ns: "temporal" }), reason: args.error }) };
  const durations = [
    [i18n.t(($) => $.runActivity.startToClose, { ns: "temporal" }), d.startToClose],
    [i18n.t(($) => $.runActivity.scheduleToClose, { ns: "temporal" }), d.scheduleToClose],
    [i18n.t(($) => $.runActivity.scheduleToStart, { ns: "temporal" }), d.scheduleToStart],
    [i18n.t(($) => $.runActivity.heartbeatTimeout, { ns: "temporal" }), d.heartbeat],
  ] as const;
  for (const [field, v] of durations) {
    if (durationError(v)) return { error: i18n.t(($) => $.start.durationError, { ns: "temporal", field }) };
  }
  if (d.startToClose.trim() === "" && d.scheduleToClose.trim() === "") return { error: i18n.t(($) => $.runActivity.needTimeout, { ns: "temporal" }) };
  if (Object.keys(retryErrors(d.retry)).length > 0) return { error: i18n.t(($) => $.sheet.retryInvalid, { ns: "temporal" }) };
  const input: Omit<ActivityStartInput, "connId" | "namespace"> = {
    activityType: d.activityType.trim(),
    taskQueue: d.taskQueue.trim(),
    activityId: d.activityId.trim(),
    args: args.args,
  };
  if (d.startToClose.trim()) input.startToCloseTimeout = d.startToClose.trim();
  if (d.scheduleToClose.trim()) input.scheduleToCloseTimeout = d.scheduleToClose.trim();
  if (d.scheduleToStart.trim()) input.scheduleToStartTimeout = d.scheduleToStart.trim();
  if (d.heartbeat.trim()) input.heartbeatTimeout = d.heartbeat.trim();
  const retry = retryPolicyOf(d.retry);
  if (retry) input.retryPolicy = retry;
  if (d.idReusePolicy !== "default") input.idReusePolicy = d.idReusePolicy;
  if (d.idConflictPolicy !== "default") input.idConflictPolicy = d.idConflictPolicy;
  return { input };
}

export function RunActivitySheet({ open, onOpenChange, client, connId, profile, namespace, suggestions, note, onOpenActivity, onStarted }: RunActivitySheetProps) {
  const notify = useContext(NoticeContext);
  const { t } = useTranslation("temporal");
  const reuseItems: Record<IdReusePolicy | "default", string> = { default: t(($) => $.reuse.default), allowDuplicate: t(($) => $.reuse.allowDuplicate), allowDuplicateFailedOnly: t(($) => $.reuse.failedOnly), rejectDuplicate: t(($) => $.reuse.reject) };
  const conflictItems: Record<ActivityIdConflictPolicy | "default", string> = { default: t(($) => $.conflict.default), fail: t(($) => $.conflict.fail), useExisting: t(($) => $.conflict.useExistingActivity) };
  const [d, setD] = useState<ActivityDraft>(activityDraft);
  const releaseGuard = useSheetGuard(open, d);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (!open) return;
    setD(activityDraft());
    setError(null);
    setTried(false);
  }, [open]);
  const set = (patch: Partial<ActivityDraft>) => setD((old) => ({ ...old, ...patch }));
  const workers = useQueueWorkers(client, connId, namespace, d.taskQueue, open, "activity");
  const built = activityInputOf(d);
  const target = { address: addressOf(profile), namespace, tls: tlsOf(profile.fields).enabled };

  const run = async () => {
    setTried(true);
    if ("error" in built || connId === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      const out = await client.temporal.activities.start({ connId, namespace, ...built.input });
      const activityId = built.input.activityId;
      releaseGuard();
      onOpenChange(false);
      onStarted?.();
      notify({
        title: out.started ? t(($) => $.sheet.started, { id: activityId }) : t(($) => $.sheet.alreadyRunning, { id: activityId }),
        description: <RunIdLine runId={out.runId} />,
        type: out.started ? "success" : "warning",
        action: { label: t(($) => $.runActivity.openActivity), onClick: () => onOpenActivity(activityId, out.runId) },
      });
    } catch (e) {
      setError(note(e));
    } finally {
      setBusy(false);
    }
  };

  const copyCli = async () => {
    if ("error" in built) return;
    const line = activityStartCommand(built.input, target);
    try {
      await navigator.clipboard.writeText(line);
      notify({ title: t(($) => $.sheet.copiedCli), description: line.length > 120 ? `${line.slice(0, 117)}…` : line, type: "success" });
    } catch {
      notify({ title: t(($) => $.sheet.copyCliFailed), description: t(($) => $.sheet.clipboardRefused), type: "warning" });
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void run();
    }
  };

  const missing = (v: string) => tried && v.trim() === "";
  const noTimeout = tried && d.startToClose.trim() === "" && d.scheduleToClose.trim() === "";
  const retry = retrySummary(d.retry);
  const policies = [
    d.heartbeat.trim() ? t(($) => $.runActivity.heartbeatSummary, { value: d.heartbeat.trim() }) : t(($) => $.runActivity.noHeartbeat),
    d.scheduleToStart.trim() ? t(($) => $.runActivity.scheduleToStartSummary, { value: d.scheduleToStart.trim() }) : null,
    d.idReusePolicy === "rejectDuplicate" ? t(($) => $.reuse.rejectShort) : d.idReusePolicy === "allowDuplicateFailedOnly" ? t(($) => $.reuse.failedShort) : t(($) => $.reuse.allowShort),
    d.idConflictPolicy === "useExisting" ? t(($) => $.conflict.useShort) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="lg">
      <SheetContent onKeyDown={onKeyDown} className="max-w-panel-sheet">
        <SheetHeader>
          <SheetTitle>{t(($) => $.runActivity.title)}</SheetTitle>
          <SheetDescription>
            {t(($) => $.runActivity.subtitle, { namespace, profile: profile.name })}
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            id="run-activity"
            aria-label={t(($) => $.runActivity.title)}
            className="flex flex-col gap-stack-lg"
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
              <Field invalid={missing(d.activityType)}>
                <FieldLabel>
                  {t(($) => $.sheet.activityType)}
                  <Required />
                </FieldLabel>
                <SuggestInput value={d.activityType} onValueChange={(activityType) => set({ activityType })} items={suggestions?.types ?? []} />
                <FieldDescription>{t(($) => $.runActivity.typeHelp)}</FieldDescription>
                {missing(d.activityType) ? <FieldError match>{t(($) => $.sheet.nameActivityType)}</FieldError> : null}
              </Field>
              <Field invalid={missing(d.taskQueue)}>
                <FieldLabel>
                  {t(($) => $.sheet.taskQueue)}
                  <Required />
                </FieldLabel>
                <SuggestInput value={d.taskQueue} onValueChange={(taskQueue) => set({ taskQueue })} items={suggestions?.queues ?? []} />
                {workers !== null ? (
                  <FieldDescription>
                    <QueueWorkers count={workers} activities />
                  </FieldDescription>
                ) : null}
                {missing(d.taskQueue) ? <FieldError match>{t(($) => $.sheet.nameTaskQueue)}</FieldError> : null}
              </Field>
              <Field invalid={missing(d.activityId)} className="col-span-2">
                <FieldLabel>
                  {t(($) => $.sheet.activityId)}
                  <Required />
                </FieldLabel>
                <InputGroup>
                  <InputGroupInput value={d.activityId} onValueChange={(activityId) => set({ activityId })} autoComplete="off" spellCheck={false} required className="font-mono text-code" />
                  <InputGroupButton aria-label={t(($) => $.sheet.newId)} title={t(($) => $.sheet.newId)} onClick={() => set({ activityId: generatedId(d.activityType) })}>
                    <Icon icon={ArrowCounterclockwise} />
                  </InputGroupButton>
                </InputGroup>
                {missing(d.activityId) ? <FieldError match>{t(($) => $.sheet.giveActivityId)}</FieldError> : null}
              </Field>
            </div>
            <Fold title={t(($) => $.sheet.input)} value={t(($) => $.sheet.inputValue)} open>
              <ArgsField label={t(($) => $.sheet.input)} hideLabel compact description={null} value={d.input} onChange={(input) => set({ input })} onSubmit={() => void run()} />
            </Fold>
            <Fold title={t(($) => $.runActivity.timeouts)} value={t(($) => $.runActivity.atLeastOne)} open>
              <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                <DurationField label={t(($) => $.runActivity.startToClose)} value={d.startToClose} onChange={(startToClose) => set({ startToClose })} placeholder={t(($) => $.sheet.none)} description={t(($) => $.runActivity.oneAttempt)} />
                <DurationField label={t(($) => $.runActivity.scheduleToClose)} value={d.scheduleToClose} onChange={(scheduleToClose) => set({ scheduleToClose })} placeholder={t(($) => $.sheet.none)} description={t(($) => $.runActivity.allAttempts)} />
              </div>
              {noTimeout ? (
                <p role="alert" className="text-body-1 text-danger-fg">
                  {t(($) => $.runActivity.giveTimeout)}
                </p>
              ) : null}
            </Fold>
            <Fold title={t(($) => $.retry.title)} value={isDefaultRetry(d.retry) ? t(($) => $.runActivity.retryForever) : retry}>
              <RetryFields value={d.retry} onChange={(retry) => set({ retry })} />
            </Fold>
            <Fold title={t(($) => $.runActivity.heartbeatAndId)} value={policies}>
              <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
                <DurationField label={t(($) => $.runActivity.heartbeatTimeout)} value={d.heartbeat} onChange={(heartbeat) => set({ heartbeat })} placeholder={t(($) => $.sheet.none)} description={t(($) => $.runActivity.heartbeatHelp)} />
                <DurationField label={t(($) => $.runActivity.scheduleToStart)} value={d.scheduleToStart} onChange={(scheduleToStart) => set({ scheduleToStart })} placeholder={t(($) => $.sheet.none)} description={t(($) => $.runActivity.waiting)} />
              </div>
              <Field>
                <FieldLabel>{t(($) => $.runActivity.ifClosed)}</FieldLabel>
                <Select aria-label={t(($) => $.sheet.idReuse)} items={reuseItems} value={d.idReusePolicy} onValueChange={(v) => set({ idReusePolicy: v as ActivityDraft["idReusePolicy"] })}>
                  {(Object.keys(reuseItems) as ActivityDraft["idReusePolicy"][]).map((k) => (
                    <SelectItem key={k} value={k}>
                      {reuseItems[k]}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              <Field>
                <FieldLabel>{t(($) => $.runActivity.ifRunning)}</FieldLabel>
                <Select aria-label={t(($) => $.sheet.idConflict)} items={conflictItems} value={d.idConflictPolicy} onValueChange={(v) => set({ idConflictPolicy: v as ActivityDraft["idConflictPolicy"] })}>
                  {(Object.keys(conflictItems) as ActivityDraft["idConflictPolicy"][]).map((k) => (
                    <SelectItem key={k} value={k}>
                      {conflictItems[k]}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
            </Fold>
            <WritesTo profile={profile.name}>{t(($) => $.runActivity.after)}</WritesTo>
            {tried && "error" in built ? (
              <p role="alert" className="text-body-1 text-danger-fg">
                {built.error}
              </p>
            ) : null}
            {error ? <ErrorState error={error} /> : null}
          </form>
        </SheetBody>
        <SheetFooter className="flex-nowrap">
          <Button appearance="subtle" disabled={"error" in built} onClick={() => void copyCli()}>
            <Icon icon={Code} /> {t(($) => $.sheet.copyCli)}
          </Button>
          <span className="flex-1" />
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>{t(($) => $.sheet.cancel)}</Button>
          <Tooltip>
            <TooltipTrigger render={<Button type="submit" form="run-activity" appearance="primary" loading={busy} disabled={connId === null} aria-keyshortcuts="Control+Enter" />}>
              <Icon icon={Flash} /> {t(($) => $.runActivity.title)}
            </TooltipTrigger>
            <TooltipContent>
              {t(($) => $.runActivity.tooltip)} <TooltipShortcut>Ctrl+Enter</TooltipShortcut>
            </TooltipContent>
          </Tooltip>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
