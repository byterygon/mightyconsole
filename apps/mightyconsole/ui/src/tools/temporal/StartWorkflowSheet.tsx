// Start workflow (Mightyconsole spec §9.3 "Start workflow (sheet)", §9.4, TSK-92): opened from the
// Workflows header, the palette and a workflow's "Start another like this". Type and task queue
// (suggested from the loaded rows; the queue says how many workers poll it), a generated workflow
// ID, the input as a Monaco JSON array, and folded sections that show their values. Ctrl+Enter
// starts; the toast carries the run ID and Open workflow. "Copy as CLI command" gives the same
// request as `temporal workflow start`.
import { useSheetGuard } from "@/app/leave-guard";
import { useContext, useEffect, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectItem } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipShortcut, TooltipTrigger } from "@/components/ui/tooltip";
import { NoticeContext } from "@/app/page";
import { ErrorState } from "@/app/states";
import type { MightyClient } from "@/app/client";
import type { IdConflictPolicy, IdReusePolicy, WorkflowStartInput } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { ArrowCounterclockwise, Code, Play } from "@/lib/icons";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import type { DescribedError, LinkEvent } from "../types";
import { ArgsField, parseArgs } from "./ActionDialogs";
import { workflowStartCommand } from "./cli";
import { addressOf, tlsOf } from "./profile";
import { DurationField, Fold, ObjectField, QueueWorkers, Required, RetryFields, RunIdLine, SuggestInput, WritesTo, durationError, parseObject, randomSuffix, isDefaultRetry, retryErrors, retryPolicyOf, retrySummary, retryText, useQueueWorkers, type RetryText } from "./sheet-parts";

/** What "Start another like this" fills in. */
export interface StartPrefill {
  workflowType?: string;
  taskQueue?: string;
  args?: readonly unknown[];
  memo?: Record<string, unknown>;
  executionTimeout?: string;
  runTimeout?: string;
  taskTimeout?: string;
  retryPolicy?: WorkflowStartInput["retryPolicy"];
}

export interface StartWorkflowSheetProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  client: MightyClient;
  connId: string | null;
  profile: ProfileRecord;
  namespace: string;
  prefill?: StartPrefill | undefined;
  /** Workflow types and task queues seen in the loaded rows. */
  suggestions?: { types: readonly string[]; queues: readonly string[] } | undefined;
  note(e: unknown): DescribedError;
  onOpenWorkflow(workflowId: string, runId: string, event?: LinkEvent): void;
  /** Called after a start, e.g. to refresh the list. */
  onStarted?: (() => void) | undefined;
}

interface Draft {
  workflowType: string;
  taskQueue: string;
  workflowId: string;
  input: string;
  executionTimeout: string;
  runTimeout: string;
  taskTimeout: string;
  retry: RetryText;
  idReusePolicy: IdReusePolicy | "default";
  idConflictPolicy: IdConflictPolicy | "default";
  memo: string;
  searchAttributes: string;
  startDelay: string;
}

const generatedId = (type: string) => `${(type.trim() || "workflow").replace(/[^A-Za-z0-9_.-]+/g, "-")}-${randomSuffix()}`;
const pretty = (value: unknown) => JSON.stringify(value, null, 2);

function draftOf(prefill: StartPrefill | undefined): Draft {
  const type = prefill?.workflowType ?? "";
  return {
    workflowType: type,
    taskQueue: prefill?.taskQueue ?? "",
    workflowId: generatedId(type),
    input: prefill?.args && prefill.args.length > 0 ? pretty(prefill.args) : "",
    executionTimeout: prefill?.executionTimeout ?? "",
    runTimeout: prefill?.runTimeout ?? "",
    taskTimeout: prefill?.taskTimeout ?? "",
    retry: retryText(prefill?.retryPolicy),
    idReusePolicy: "default",
    idConflictPolicy: "default",
    memo: prefill?.memo && Object.keys(prefill.memo).length > 0 ? pretty(prefill.memo) : "",
    searchAttributes: "",
    startDelay: "",
  };
}

/** The request the draft makes, or the first reason it cannot be sent. */
export function startInputOf(d: Draft): { input: Omit<WorkflowStartInput, "connId" | "namespace"> } | { error: string } {
  const fieldError = (field: string, reason: string) => ({ error: i18n.t(($) => $.sheet.fieldError, { ns: "temporal", field, reason }) });
  if (d.workflowType.trim() === "") return { error: i18n.t(($) => $.sheet.nameWorkflowType, { ns: "temporal" }) };
  if (d.taskQueue.trim() === "") return { error: i18n.t(($) => $.sheet.nameTaskQueue, { ns: "temporal" }) };
  if (d.workflowId.trim() === "") return { error: i18n.t(($) => $.sheet.giveWorkflowId, { ns: "temporal" }) };
  const args = parseArgs(d.input);
  if ("error" in args) return fieldError(i18n.t(($) => $.sheet.input, { ns: "temporal" }), args.error);
  const durations = [
    [i18n.t(($) => $.start.executionTimeout, { ns: "temporal" }), d.executionTimeout],
    [i18n.t(($) => $.start.runTimeout, { ns: "temporal" }), d.runTimeout],
    [i18n.t(($) => $.start.taskTimeout, { ns: "temporal" }), d.taskTimeout],
    [i18n.t(($) => $.start.startDelay, { ns: "temporal" }), d.startDelay],
  ] as const;
  for (const [field, v] of durations) {
    if (durationError(v)) return { error: i18n.t(($) => $.start.durationError, { ns: "temporal", field }) };
  }
  if (Object.keys(retryErrors(d.retry)).length > 0) return { error: i18n.t(($) => $.sheet.retryInvalid, { ns: "temporal" }) };
  const memo = parseObject(d.memo);
  if ("error" in memo) return fieldError(i18n.t(($) => $.sheet.memo, { ns: "temporal" }), memo.error);
  const sa = parseObject(d.searchAttributes);
  if ("error" in sa) return fieldError(i18n.t(($) => $.sheet.searchAttributes, { ns: "temporal" }), sa.error);
  const input: Omit<WorkflowStartInput, "connId" | "namespace"> = {
    workflowType: d.workflowType.trim(),
    taskQueue: d.taskQueue.trim(),
    workflowId: d.workflowId.trim(),
    args: args.args,
  };
  if (d.executionTimeout.trim()) input.executionTimeout = d.executionTimeout.trim();
  if (d.runTimeout.trim()) input.runTimeout = d.runTimeout.trim();
  if (d.taskTimeout.trim()) input.taskTimeout = d.taskTimeout.trim();
  const retry = retryPolicyOf(d.retry);
  if (retry) input.retryPolicy = retry;
  if (d.idReusePolicy !== "default") input.idReusePolicy = d.idReusePolicy;
  if (d.idConflictPolicy !== "default") input.idConflictPolicy = d.idConflictPolicy;
  if (Object.keys(memo.value).length > 0) input.memo = memo.value;
  if (Object.keys(sa.value).length > 0) input.searchAttributes = sa.value;
  if (d.startDelay.trim()) input.startDelay = d.startDelay.trim();
  return { input };
}

/** "If a run with this ID is open: Fail (ID conflict policy). Reuse after close: allowed." under the workflow ID. */
function idPolicyLine(d: Draft): string {
  const open =
    d.idConflictPolicy === "useExisting"
      ? i18n.t(($) => $.start.openUse, { ns: "temporal" })
      : d.idConflictPolicy === "terminateExisting"
        ? i18n.t(($) => $.start.openTerminate, { ns: "temporal" })
        : i18n.t(($) => $.start.openFail, { ns: "temporal" });
  const closed =
    d.idReusePolicy === "rejectDuplicate"
      ? i18n.t(($) => $.start.closedRejected, { ns: "temporal" })
      : d.idReusePolicy === "allowDuplicateFailedOnly"
        ? i18n.t(($) => $.start.closedFailed, { ns: "temporal" })
        : i18n.t(($) => $.start.closedAllowed, { ns: "temporal" });
  return `${open} ${closed}`;
}

/** The keys of a JSON object's text, for a summary: "CustomerTier, Region". */
function keysOf(text: string): string[] {
  const p = parseObject(text);
  return "value" in p ? Object.keys(p.value) : [];
}

export function StartWorkflowSheet({ open, onOpenChange, client, connId, profile, namespace, prefill, suggestions, note, onOpenWorkflow, onStarted }: StartWorkflowSheetProps) {
  const notify = useContext(NoticeContext);
  const { t } = useTranslation("temporal");
  const reuseItems: Record<IdReusePolicy | "default", string> = { default: t(($) => $.reuse.default), allowDuplicate: t(($) => $.reuse.allowDuplicate), allowDuplicateFailedOnly: t(($) => $.reuse.failedOnly), rejectDuplicate: t(($) => $.reuse.reject) };
  const conflictItems: Record<IdConflictPolicy | "default", string> = { default: t(($) => $.conflict.default), fail: t(($) => $.conflict.fail), useExisting: t(($) => $.conflict.useExistingWorkflow), terminateExisting: t(($) => $.conflict.terminate) };
  const [d, setD] = useState<Draft>(() => draftOf(prefill));
  const releaseGuard = useSheetGuard(open, d);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (!open) return;
    setD(draftOf(prefill));
    setError(null);
    setTried(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const set = (patch: Partial<Draft>) => setD((old) => ({ ...old, ...patch }));
  const workers = useQueueWorkers(client, connId, namespace, d.taskQueue, open);
  const built = startInputOf(d);
  const target = { address: addressOf(profile), namespace, tls: tlsOf(profile.fields).enabled };

  const start = async () => {
    setTried(true);
    if ("error" in built || connId === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      const out = await client.temporal.workflows.start({ connId, namespace, ...built.input });
      const workflowId = built.input.workflowId;
      releaseGuard();
      onOpenChange(false);
      onStarted?.();
      notify({
        title: out.started ? t(($) => $.sheet.started, { id: workflowId }) : t(($) => $.sheet.alreadyRunning, { id: workflowId }),
        description: <RunIdLine runId={out.runId} />,
        type: out.started ? "success" : "warning",
        action: { label: t(($) => $.start.openWorkflow), onClick: () => onOpenWorkflow(workflowId, out.runId) },
      });
    } catch (e) {
      setError(note(e));
    } finally {
      setBusy(false);
    }
  };

  const copyCli = async () => {
    if ("error" in built) return;
    const line = workflowStartCommand(built.input, target);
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
      void start();
    }
  };

  const retry = retrySummary(d.retry);
  const none = t(($) => $.sheet.noneShort);
  const timeouts = [
    t(($) => $.start.executionSummary, { value: d.executionTimeout.trim() || none }),
    t(($) => $.start.runSummary, { value: d.runTimeout.trim() || none }),
    t(($) => $.start.taskSummary, { value: d.taskTimeout.trim() || "10s" }),
    isDefaultRetry(d.retry) ? t(($) => $.start.noRetry) : t(($) => $.start.retrySummary, { value: retry }),
  ].join(" · ");
  const reuseShort = d.idReusePolicy === "rejectDuplicate" ? t(($) => $.reuse.rejectShort) : d.idReusePolicy === "allowDuplicateFailedOnly" ? t(($) => $.reuse.failedShort) : t(($) => $.reuse.allowShort);
  const conflictShort = d.idConflictPolicy === "useExisting" ? t(($) => $.conflict.useShort) : d.idConflictPolicy === "terminateExisting" ? t(($) => $.conflict.terminateShort) : t(($) => $.conflict.failShort);
  const policies = `${reuseShort} · ${conflictShort}`;
  const extras = [...keysOf(d.memo), ...keysOf(d.searchAttributes)];
  const extrasText = extras.length === 0 ? none : extras.length > 3 ? `${extras.slice(0, 3).join(", ")}…` : extras.join(", ");
  const missing = (v: string) => tried && v.trim() === "";

  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="lg">
      <SheetContent onKeyDown={onKeyDown} className="max-w-panel-sheet">
        <SheetHeader>
          <SheetTitle>{t(($) => $.start.title)}</SheetTitle>
          <SheetDescription>
            {t(($) => $.start.subtitle, { namespace, profile: profile.name })}
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            id="start-workflow"
            aria-label={t(($) => $.start.title)}
            className="flex flex-col gap-stack-lg"
            onSubmit={(e) => {
              e.preventDefault();
              void start();
            }}
          >
            <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
              <Field invalid={missing(d.workflowType)}>
                <FieldLabel>
                  {t(($) => $.sheet.workflowType)}
                  <Required />
                </FieldLabel>
                <SuggestInput value={d.workflowType} onValueChange={(workflowType) => set({ workflowType })} items={suggestions?.types ?? []} />
                <FieldDescription>{t(($) => $.start.typeHelp)}</FieldDescription>
                {missing(d.workflowType) ? <FieldError match>{t(($) => $.sheet.nameWorkflowType)}</FieldError> : null}
              </Field>
              <Field invalid={missing(d.taskQueue)}>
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
                {missing(d.taskQueue) ? <FieldError match>{t(($) => $.sheet.nameTaskQueue)}</FieldError> : null}
              </Field>
              <Field invalid={missing(d.workflowId)} className="col-span-2">
                <FieldLabel>
                  {t(($) => $.sheet.workflowId)}
                  <Required />
                </FieldLabel>
                <InputGroup>
                  <InputGroupInput value={d.workflowId} onValueChange={(workflowId) => set({ workflowId })} autoComplete="off" spellCheck={false} required className="font-mono text-code" />
                  <InputGroupButton aria-label={t(($) => $.sheet.newId)} title={t(($) => $.sheet.newId)} onClick={() => set({ workflowId: generatedId(d.workflowType) })}>
                    <Icon icon={ArrowCounterclockwise} />
                  </InputGroupButton>
                </InputGroup>
                <FieldDescription>{idPolicyLine(d)}</FieldDescription>
                {missing(d.workflowId) ? <FieldError match>{t(($) => $.sheet.giveWorkflowId)}</FieldError> : null}
              </Field>
            </div>
            <Fold title={t(($) => $.sheet.input)} value={t(($) => $.sheet.inputValue)} open>
              <ArgsField label={t(($) => $.sheet.input)} hideLabel compact description={null} value={d.input} onChange={(input) => set({ input })} onSubmit={() => void start()} />
            </Fold>
            <Fold title={t(($) => $.start.timeouts)} value={timeouts}>
              <div className="grid grid-cols-3 gap-x-inline-xl gap-y-stack-md">
                <DurationField label={t(($) => $.start.execution)} value={d.executionTimeout} onChange={(executionTimeout) => set({ executionTimeout })} placeholder={t(($) => $.sheet.none)} />
                <DurationField label={t(($) => $.start.run)} value={d.runTimeout} onChange={(runTimeout) => set({ runTimeout })} placeholder={t(($) => $.sheet.none)} />
                <DurationField label={t(($) => $.start.task)} value={d.taskTimeout} onChange={(taskTimeout) => set({ taskTimeout })} placeholder="10s" />
              </div>
              <p className="text-body-1 text-fg-muted">{t(($) => $.start.notRetried)}</p>
              <RetryFields value={d.retry} onChange={(retry) => set({ retry })} />
            </Fold>
            <Fold title={t(($) => $.start.idPolicies)} value={policies}>
              <Field>
                <FieldLabel>{t(($) => $.start.ifClosed)}</FieldLabel>
                <Select aria-label={t(($) => $.sheet.idReuse)} items={reuseItems} value={d.idReusePolicy} onValueChange={(v) => set({ idReusePolicy: v as Draft["idReusePolicy"] })}>
                  {(Object.keys(reuseItems) as Draft["idReusePolicy"][]).map((k) => (
                    <SelectItem key={k} value={k}>
                      {reuseItems[k]}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              <Field>
                <FieldLabel>{t(($) => $.start.ifRunning)}</FieldLabel>
                <Select aria-label={t(($) => $.sheet.idConflict)} items={conflictItems} value={d.idConflictPolicy} onValueChange={(v) => set({ idConflictPolicy: v as Draft["idConflictPolicy"] })}>
                  {(Object.keys(conflictItems) as Draft["idConflictPolicy"][]).map((k) => (
                    <SelectItem key={k} value={k}>
                      {conflictItems[k]}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
            </Fold>
            <Fold title={t(($) => $.start.extras)} value={extrasText}>
              <ObjectField label={t(($) => $.sheet.memo)} value={d.memo} onChange={(memo) => set({ memo })} description={t(($) => $.sheet.memoHelp)} onSubmit={() => void start()} />
              <ObjectField label={t(($) => $.sheet.searchAttributes)} value={d.searchAttributes} onChange={(searchAttributes) => set({ searchAttributes })} description={t(($) => $.start.searchHelp)} onSubmit={() => void start()} />
            </Fold>
            <Fold title={t(($) => $.start.startDelay)} value={d.startDelay.trim() ? t(($) => $.start.startAfter, { delay: d.startDelay.trim() }) : t(($) => $.start.startNow)}>
              <DurationField label={t(($) => $.start.startDelay)} value={d.startDelay} onChange={(startDelay) => set({ startDelay })} placeholder={t(($) => $.sheet.none)} description={t(($) => $.start.startDelayHelp)} />
            </Fold>
            <WritesTo profile={profile.name}>{t(($) => $.start.after)}</WritesTo>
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
          {/* No key hint on the button (DOC-21 §3.4): Ctrl+Enter is in its tooltip. */}
          <Tooltip>
            <TooltipTrigger render={<Button type="submit" form="start-workflow" appearance="primary" loading={busy} disabled={connId === null} aria-keyshortcuts="Control+Enter" />}>
              <Icon icon={Play} /> {t(($) => $.start.title)}
            </TooltipTrigger>
            <TooltipContent>
              {t(($) => $.start.tooltip)} <TooltipShortcut>Ctrl+Enter</TooltipShortcut>
            </TooltipContent>
          </Tooltip>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
