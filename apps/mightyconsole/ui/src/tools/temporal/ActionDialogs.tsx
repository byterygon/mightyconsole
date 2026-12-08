// The confirmations of Temporal's actions (Mightyconsole spec §9.4). Each one names the workflow
// it acts on; the destructive ones (terminate, reset, delete a schedule) need their reason or the
// typed id before the button works; every one shows the server's error in place and stays open.
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CodeEditor } from "@/components/ui/code-editor";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { ErrorState } from "@/app/states";
import type { HistoryEvent, ResetReapply, ScheduleOverlap } from "@/gen/api";
import type { DescribedError } from "../types";
import { formatTime } from "./format";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";

/** Runs an action, tracking its busy state and error; `ok` is called when it succeeds. */
export function useAction(note: (e: unknown) => DescribedError) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const run = async (action: () => Promise<void>, ok: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      ok();
    } catch (e) {
      setError(note(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, clear: () => setError(null) };
}

interface ShellProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  description: ReactNode;
  confirm: string;
  /** The confirm button is the red one. */
  danger?: boolean;
  disabled?: boolean;
  busy: boolean;
  error: DescribedError | null;
  onConfirm(): void;
  children?: ReactNode;
}

/** A dialog with a form body, Cancel and a confirm button; Enter in a field confirms. */
function Shell({ open, onOpenChange, title, description, confirm, danger, disabled, busy, error, onConfirm, children }: ShellProps) {
  const { t } = useTranslation("temporal");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            if (!disabled && !busy) onConfirm();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-stack-md">
            {children}
            {error ? <ErrorState error={error} /> : null}
          </DialogBody>
          <DialogFooter>
            <Button appearance="secondary" type="button" onClick={() => onOpenChange(false)}>
              {t(($) => $.dialog.cancel)}
            </Button>
            <Button type="submit" appearance={danger ? "danger" : "primary"} disabled={disabled} loading={busy}>
              {confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Resets a dialog's fields each time it opens. */
function useFreshOnOpen(open: boolean, reset: () => void) {
  useEffect(() => {
    if (open) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}

/** `["a", 2]` → two arguments; any other JSON value → one; empty → none. Returns the error text on bad JSON. */
export function parseArgs(text: string): { args: unknown[] } | { error: string } {
  const trimmed = text.trim();
  if (trimmed === "") return { args: [] };
  try {
    const value: unknown = JSON.parse(trimmed);
    return { args: Array.isArray(value) ? value : [value] };
  } catch (e) {
    return { error: e instanceof Error ? e.message : i18n.t(($) => $.args.notJson, { ns: "temporal" }) };
  }
}

export interface ArgsFieldProps {
  value: string;
  onChange(value: string): void;
  label?: string;
  /** Mod+Enter in the editor: Send, Run query. */
  onSubmit?: () => void;
  /** The label for screen readers only, when a section heading already names the field. */
  hideLabel?: boolean;
  /** Replaces the default description; null shows none. */
  description?: string | null;
  /** A short editor with line numbers, as the Write sheets lay it out (the mockup); the dialogs keep the tall one. */
  compact?: boolean;
}

/** The arguments of a signal or query: a JSON array (one argument each) or a single JSON value. */
export function ArgsField({ value, onChange, label, onSubmit, hideLabel = false, description, compact = false }: ArgsFieldProps) {
  const { t } = useTranslation("temporal");
  const parsed = parseArgs(value);
  const bad = "error" in parsed ? parsed.error : null;
  const labelId = useId();
  return (
    <Field invalid={bad !== null}>
      <FieldLabel id={labelId} {...(hideLabel ? { className: "sr-only" } : {})}>
        {label ?? t(($) => $.args.label)}
      </FieldLabel>
      <CodeEditor value={value} onValueChange={onChange} language="json" aria-labelledby={labelId} placeholder='["approver", 42]' invalid={bad !== null} lineNumbers={compact} onSubmit={onSubmit ? () => onSubmit() : undefined} className={compact ? "h-[calc(var(--by-size-control-md)*3)]" : "h-panel-xs"} />
      {description === null ? null : <FieldDescription>{description ?? t(($) => $.args.help)}</FieldDescription>}
      {bad ? <FieldError match>{bad}</FieldError> : null}
    </Field>
  );
}

export function SignalDialog({ open, onOpenChange, workflowId, busy, error, onSend }: { open: boolean; onOpenChange(open: boolean): void; workflowId: string; busy: boolean; error: DescribedError | null; onSend(name: string, args: unknown[]): void }) {
  const [name, setName] = useState("");
  const [args, setArgs] = useState("");
  const { t } = useTranslation("temporal");
  useFreshOnOpen(open, () => {
    setName("");
    setArgs("");
  });
  const parsed = parseArgs(args);
  return (
    <Shell
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.dialog.signal.title, { id: workflowId })}
      description={t(($) => $.dialog.signal.detail)}
      confirm={t(($) => $.dialog.signal.send)}
      busy={busy}
      error={error}
      disabled={name.trim() === "" || "error" in parsed}
      onConfirm={() => "args" in parsed && onSend(name.trim(), parsed.args)}
    >
      <Field>
        <FieldLabel>{t(($) => $.dialog.signal.name)}</FieldLabel>
        <Input value={name} onValueChange={setName} placeholder="approve" autoComplete="off" spellCheck={false} />
      </Field>
      <ArgsField value={args} onChange={setArgs} onSubmit={() => !busy && name.trim() !== "" && "args" in parsed && onSend(name.trim(), parsed.args)} />
    </Shell>
  );
}

export function CancelDialog({ open, onOpenChange, workflowId, busy, error, onCancelWorkflow, description }: { open: boolean; onOpenChange(open: boolean): void; workflowId: string; busy: boolean; error: DescribedError | null; onCancelWorkflow(reason: string): void; description?: string }) {
  const [reason, setReason] = useState("");
  const { t } = useTranslation("temporal");
  useFreshOnOpen(open, () => setReason(""));
  return (
    <Shell
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.dialog.cancelRun.title, { id: workflowId })}
      description={description ?? t(($) => $.dialog.cancelRun.detail)}
      confirm={t(($) => $.dialog.cancelRun.confirm)}
      busy={busy}
      error={error}
      onConfirm={() => onCancelWorkflow(reason.trim())}
    >
      <Field>
        <FieldLabel>{t(($) => $.dialog.reasonOptional)}</FieldLabel>
        <Input value={reason} onValueChange={setReason} autoComplete="off" />
      </Field>
    </Shell>
  );
}

export function TerminateDialog({ open, onOpenChange, workflowId, busy, error, onTerminate, description, reasonNote }: { open: boolean; onOpenChange(open: boolean): void; workflowId: string; busy: boolean; error: DescribedError | null; onTerminate(reason: string): void; description?: string; reasonNote?: string }) {
  const [reason, setReason] = useState("");
  const { t } = useTranslation("temporal");
  useFreshOnOpen(open, () => setReason(""));
  return (
    <Shell
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.dialog.terminate.title, { id: workflowId })}
      description={description ?? t(($) => $.dialog.terminate.detail)}
      confirm={t(($) => $.dialog.terminate.confirm)}
      danger
      busy={busy}
      error={error}
      disabled={reason.trim() === ""}
      onConfirm={() => onTerminate(reason.trim())}
    >
      <Field>
        <FieldLabel>{t(($) => $.dialog.reasonRequired)}</FieldLabel>
        <Input value={reason} onValueChange={setReason} autoComplete="off" />
        <FieldDescription>{reasonNote ?? t(($) => $.dialog.terminate.reasonNote)}</FieldDescription>
      </Field>
    </Shell>
  );
}

/** The events a reset may start from: a workflow task that completed, started or failed (spec §9.4). */
export function resetPoints(events: readonly HistoryEvent[]): HistoryEvent[] {
  const ok = new Set(["WorkflowTaskCompleted", "WorkflowTaskStarted", "WorkflowTaskFailed", "WorkflowTaskTimedOut"]);
  return events.filter((e) => ok.has(e.eventType));
}

export function ResetDialog({ open, onOpenChange, workflowId, events, busy, error, onReset }: { open: boolean; onOpenChange(open: boolean): void; workflowId: string; events: readonly HistoryEvent[]; busy: boolean; error: DescribedError | null; onReset(eventId: number, reapply: ResetReapply, reason: string): void }) {
  // Only while the dialog is open: a long history is not walked on every render (TSK-109).
  const points = useMemo(() => (open ? resetPoints(events) : []), [open, events]);
  const [eventId, setEventId] = useState<number | null>(null);
  const [reapply, setReapply] = useState<ResetReapply>("all");
  const [reason, setReason] = useState("");
  const { t } = useTranslation("temporal");
  const reapplyItems: Record<ResetReapply, string> = { all: t(($) => $.dialog.reset.all), signals: t(($) => $.dialog.reset.signals), none: t(($) => $.dialog.reset.none) };
  useFreshOnOpen(open, () => {
    // The latest workflow task that completed is the usual point: everything before it is kept.
    const completed = [...points].reverse().find((e) => e.eventType === "WorkflowTaskCompleted");
    setEventId((completed ?? points[points.length - 1])?.eventId ?? null);
    setReapply("all");
    setReason("");
  });
  return (
    <Shell
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.dialog.reset.title, { id: workflowId })}
      description={t(($) => $.dialog.reset.detail)}
      confirm={t(($) => $.dialog.reset.confirm)}
      danger
      busy={busy}
      error={error}
      disabled={eventId === null || reason.trim() === ""}
      onConfirm={() => eventId !== null && onReset(eventId, reapply, reason.trim())}
    >
      {points.length === 0 ? (
        <p className="text-body-1 text-fg-muted">{t(($) => $.dialog.reset.noPoint)}</p>
      ) : (
        <Field>
          <FieldLabel>{t(($) => $.dialog.reset.to)}</FieldLabel>
          <Select aria-label={t(($) => $.dialog.reset.toEvent)} items={Object.fromEntries(points.map((e) => [String(e.eventId), `#${e.eventId} ${e.eventType} ${formatTime(e.eventTime)}`.trim()]))} value={eventId === null ? "" : String(eventId)} onValueChange={(v) => setEventId(Number(v))}>
            {points.map((e) => (
              <SelectItem key={e.eventId} value={String(e.eventId)}>
                #{e.eventId} {e.eventType} {formatTime(e.eventTime)}
              </SelectItem>
            ))}
          </Select>
          <FieldDescription>{t(($) => $.dialog.reset.toHelp)}</FieldDescription>
        </Field>
      )}
      <Field>
        <FieldLabel>{t(($) => $.dialog.reset.reapplyLabel)}</FieldLabel>
        <Select aria-label={t(($) => $.dialog.reset.reapply)} items={reapplyItems} value={reapply} onValueChange={(v) => setReapply(v as ResetReapply)}>
          {(Object.keys(reapplyItems) as ResetReapply[]).map((r) => (
            <SelectItem key={r} value={r}>
              {reapplyItems[r]}
            </SelectItem>
          ))}
        </Select>
      </Field>
      <Field>
        <FieldLabel>{t(($) => $.dialog.reasonRequired)}</FieldLabel>
        <Input value={reason} onValueChange={setReason} autoComplete="off" />
      </Field>
    </Shell>
  );
}

export function PauseDialog({ open, onOpenChange, scheduleId, pausing, busy, error, onConfirm }: { open: boolean; onOpenChange(open: boolean): void; scheduleId: string; pausing: boolean; busy: boolean; error: DescribedError | null; onConfirm(note: string): void }) {
  const [note, setNote] = useState("");
  const { t } = useTranslation("temporal");
  useFreshOnOpen(open, () => setNote(""));
  return (
    <Shell
      open={open}
      onOpenChange={onOpenChange}
      title={pausing ? t(($) => $.dialog.pause.title, { id: scheduleId }) : t(($) => $.dialog.unpause.title, { id: scheduleId })}
      description={pausing ? t(($) => $.dialog.pause.detail) : t(($) => $.dialog.unpause.detail)}
      confirm={pausing ? t(($) => $.dialog.pause.confirm) : t(($) => $.dialog.unpause.confirm)}
      busy={busy}
      error={error}
      onConfirm={() => onConfirm(note.trim())}
    >
      <Field>
        <FieldLabel>{t(($) => $.dialog.pause.note)}</FieldLabel>
        <Input value={note} onValueChange={setNote} autoComplete="off" />
        <FieldDescription>{t(($) => $.dialog.pause.noteHelp)}</FieldDescription>
      </Field>
    </Shell>
  );
}

/** The overlap choices of Trigger now and Backfill. */
function useOverlapItems(): Record<ScheduleOverlap | "default", string> {
  const { t } = useTranslation("temporal");
  return {
    default: t(($) => $.overlap.own),
    skip: t(($) => $.overlap.skip),
    bufferOne: t(($) => $.overlap.bufferOne),
    bufferAll: t(($) => $.overlap.bufferAll),
    cancelOther: t(($) => $.overlap.cancelOther),
    terminateOther: t(($) => $.overlap.terminateOther),
    allowAll: t(($) => $.overlap.allowAll),
  };
}

export function TriggerDialog({ open, onOpenChange, scheduleId, busy, error, onConfirm }: { open: boolean; onOpenChange(open: boolean): void; scheduleId: string; busy: boolean; error: DescribedError | null; onConfirm(overlap: ScheduleOverlap | null): void }) {
  const [overlap, setOverlap] = useState<ScheduleOverlap | "default">("default");
  const { t } = useTranslation("temporal");
  const overlapItems = useOverlapItems();
  useFreshOnOpen(open, () => setOverlap("default"));
  return (
    <Shell
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.dialog.trigger.title, { id: scheduleId })}
      description={t(($) => $.dialog.trigger.detail)}
      confirm={t(($) => $.dialog.trigger.confirm)}
      busy={busy}
      error={error}
      onConfirm={() => onConfirm(overlap === "default" ? null : overlap)}
    >
      <Field>
        <FieldLabel>{t(($) => $.overlap.ifGoing)}</FieldLabel>
        <Select aria-label={t(($) => $.overlap.label)} items={overlapItems} value={overlap} onValueChange={(v) => setOverlap(v as ScheduleOverlap | "default")}>
          {(Object.keys(overlapItems) as (ScheduleOverlap | "default")[]).map((o) => (
            <SelectItem key={o} value={o}>
              {overlapItems[o]}
            </SelectItem>
          ))}
        </Select>
      </Field>
    </Shell>
  );
}

export function DeleteScheduleDialog({ open, onOpenChange, scheduleId, busy, error, onDelete }: { open: boolean; onOpenChange(open: boolean): void; scheduleId: string; busy: boolean; error: DescribedError | null; onDelete(): void }) {
  const [typed, setTyped] = useState("");
  const { t } = useTranslation("temporal");
  useFreshOnOpen(open, () => setTyped(""));
  return (
    <Shell
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.dialog.delete.title, { id: scheduleId })}
      description={t(($) => $.dialog.delete.detail)}
      confirm={t(($) => $.dialog.delete.confirm)}
      danger
      busy={busy}
      error={error}
      disabled={typed !== scheduleId}
      onConfirm={onDelete}
    >
      <Field>
        <FieldLabel>{t(($) => $.dialog.delete.type, { id: scheduleId })}</FieldLabel>
        <Input value={typed} onValueChange={setTyped} autoComplete="off" spellCheck={false} />
      </Field>
    </Shell>
  );
}

/** A `datetime-local` value (local time, minutes) for an instant. */
export function localInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface BackfillCount {
  count: number;
  /** More than `count` matched. */
  truncated: boolean;
}

type CountState = BackfillCount | "counting" | { error: string } | null;

/**
 * Backfill (DOC-21 §9.4, TSK-104): a past range and an overlap policy; the confirmation names how
 * many runs it starts, counted by the server (`ListScheduleMatchingTimes`) as the range changes.
 */
export function BackfillDialog({ open, onOpenChange, scheduleId, busy, error, now, countRuns, onBackfill }: { open: boolean; onOpenChange(open: boolean): void; scheduleId: string; busy: boolean; error: DescribedError | null; now?: number; countRuns(startIso: string, endIso: string): Promise<BackfillCount>; onBackfill(startIso: string, endIso: string, overlap: ScheduleOverlap | null): void }) {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [overlap, setOverlap] = useState<ScheduleOverlap | "default">("default");
  const [count, setCount] = useState<CountState>(null);
  const { t } = useTranslation("temporal");
  const overlapItems = useOverlapItems();
  useFreshOnOpen(open, () => {
    const at = now ?? Date.now();
    setStart(localInput(at - 3_600_000));
    setEnd(localInput(at));
    setOverlap("default");
    setCount(null);
  });
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  const problem = !start || !end || Number.isNaN(startMs) || Number.isNaN(endMs) ? t(($) => $.dialog.backfill.needBoth) : endMs <= startMs ? t(($) => $.dialog.backfill.order) : endMs > Date.now() + 60_000 ? t(($) => $.dialog.backfill.past) : null;
  useEffect(() => {
    if (!open || problem) return undefined;
    let live = true;
    setCount("counting");
    const timer = setTimeout(() => {
      countRuns(new Date(startMs).toISOString(), new Date(endMs).toISOString()).then(
        (c) => {
          if (live) setCount(c);
        },
        (e: unknown) => {
          if (live) setCount({ error: e instanceof Error ? e.message : String(e) });
        },
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- countRuns is a fresh closure each render
  }, [open, problem, startMs, endMs]);
  const n = count !== null && typeof count === "object" && "count" in count ? count : null;
  const failed = count !== null && typeof count === "object" && "error" in count ? count.error : null;
  const words =
    problem ??
    (failed !== null
      ? t(($) => $.dialog.backfill.failed, { reason: failed })
      : n === null
        ? t(($) => $.dialog.backfill.counting)
        : n.count === 0
          ? t(($) => $.dialog.backfill.nothing)
          : n.truncated
            ? t(($) => $.dialog.backfill.startsMore, { count: n.count })
            : t(($) => $.dialog.backfill.starts, { count: n.count }));
  return (
    <Shell
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.dialog.backfill.title, { id: scheduleId })}
      description={t(($) => $.dialog.backfill.detail)}
      confirm={n && n.count > 0 && !n.truncated ? t(($) => $.dialog.backfill.start, { count: n.count }) : t(($) => $.dialog.backfill.confirm)}
      busy={busy}
      error={error}
      disabled={problem !== null || n === null || n.count === 0}
      onConfirm={() => onBackfill(new Date(startMs).toISOString(), new Date(endMs).toISOString(), overlap === "default" ? null : overlap)}
    >
      <div className="grid grid-cols-2 gap-inline-md">
        <Field>
          <FieldLabel>{t(($) => $.dialog.backfill.from)}</FieldLabel>
          <Input type="datetime-local" value={start} onValueChange={setStart} />
        </Field>
        <Field>
          <FieldLabel>{t(($) => $.dialog.backfill.to)}</FieldLabel>
          <Input type="datetime-local" value={end} onValueChange={setEnd} />
        </Field>
      </div>
      <Field>
        <FieldLabel>{t(($) => $.overlap.ifGoing)}</FieldLabel>
        <Select aria-label={t(($) => $.overlap.label)} items={overlapItems} value={overlap} onValueChange={(v) => setOverlap(v as ScheduleOverlap | "default")}>
          {(Object.keys(overlapItems) as (ScheduleOverlap | "default")[]).map((o) => (
            <SelectItem key={o} value={o}>
              {overlapItems[o]}
            </SelectItem>
          ))}
        </Select>
      </Field>
      <p role="status" className={problem || failed !== null ? "text-body-1 text-danger-fg" : "text-body-1 text-fg"}>
        {words}
      </p>
    </Shell>
  );
}
