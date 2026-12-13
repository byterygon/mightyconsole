// The confirmations of JetStream's destructive actions (§2's pattern, §6.4; mockup frame nats-purge):
// each names the object and the profile; purging a whole stream and deleting a stream ask for its
// name typed; the danger button names the action and, for a purge, how many messages will go.
// The server's error shows in place and the dialog stays open.
import { useEffect, useState, type ReactNode } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ErrorState } from "@/app/states";
import { formatCount, formatDuration } from "./format";
import { useTranslation } from "react-i18next";
import type { NatsStreamInfo, NatsStreamPurgeInput } from "@/gen/api";
import type { DescribedError } from "../types";
import { parseCount } from "./stream-form";
import { validatePattern } from "./profile";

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

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  description: ReactNode;
  confirm: string;
  disabled: boolean;
  busy: boolean;
  error: DescribedError | null;
  onConfirm(): void;
  children?: ReactNode;
  /** The confirm button is the red one (Destructive); false for a Write such as "Put revision n back". */
  danger?: boolean;
  /** The dismiss button's words ("Keep it"); Cancel by default. */
  cancelLabel?: string;
}

/** An alert dialog naming what it acts on, with Cancel and the action; the server's error shows in place. */
export function ConfirmDialog({ open, onOpenChange, title, description, confirm, disabled, busy, error, onConfirm, children, danger = true, cancelLabel }: ConfirmDialogProps) {
  const { t } = useTranslation("nats");
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            if (!disabled && !busy) onConfirm();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogBody className="flex flex-col gap-stack-md">
            {children}
            {error ? <ErrorState error={error} /> : null}
          </AlertDialogBody>
          <AlertDialogFooter>
            <AlertDialogCancel>{cancelLabel ?? t(($) => $.action.cancel, { ns: "common" })}</AlertDialogCancel>
            <AlertDialogAction type="submit" appearance={danger ? "danger" : "primary"} disabled={disabled} loading={busy}>
              {confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function useFresh(open: boolean, reset: () => void) {
  useEffect(() => {
    if (open) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
  }, [open]);
}

export type PurgeChoice = "all" | "subject" | "keep" | "sequence";

/**
 * How many messages a purge removes, when the screen can tell: all of them, a subject's count
 * from the stream's subject counts, all but the newest n; null otherwise.
 */
export function purgeCount(info: NatsStreamInfo, choice: PurgeChoice, subject: string, keep: number | null): number | null {
  const total = info.state.messages;
  switch (choice) {
    case "all":
      return total;
    case "subject":
      return info.subjectCounts.find((c) => c.subject === subject.trim())?.messages ?? null;
    case "keep":
      return keep === null || Number.isNaN(keep) ? null : Math.max(0, total - keep);
    case "sequence":
      return null;
  }
}

export interface PurgeDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  info: NatsStreamInfo;
  profileName: string;
  busy: boolean;
  error: DescribedError | null;
  onPurge(input: Omit<NatsStreamPurgeInput, "connId" | "stream">): void;
}

/** Purge all, only a subject, keep the newest n, or below a sequence (§6.4). */
export function PurgeDialog({ open, onOpenChange, info, profileName, busy, error, onPurge }: PurgeDialogProps) {
  const { t } = useTranslation("nats");
  const name = info.config.name;
  const [choice, setChoice] = useState<PurgeChoice>("all");
  const [subject, setSubject] = useState("");
  const [keep, setKeep] = useState("");
  const [sequence, setSequence] = useState("");
  const [typed, setTyped] = useState("");
  useFresh(open, () => {
    setChoice("all");
    setSubject(info.subjectCounts[0]?.subject ?? "");
    setKeep("");
    setSequence("");
    setTyped("");
  });
  const keepN = parseCount(keep);
  const seqN = parseCount(sequence);
  const problem =
    choice === "subject"
      ? subject.trim() === ""
        ? t(($) => $.purge.nameSubject)
        : validatePattern(subject.trim())
      : choice === "keep"
        ? keepN === null || Number.isNaN(keepN)
          ? t(($) => $.purge.howMany)
          : null
        : choice === "sequence"
          ? seqN === null || Number.isNaN(seqN) || seqN < 1
            ? t(($) => $.invalid.sequence)
            : null
          : null;
  const count = purgeCount(info, choice, subject, keepN);
  const confirm = count === null ? t(($) => $.purge.confirm) : t(($) => $.purge.confirmCount, { count });
  const disabled = (choice === "all" && typed !== name) || (choice !== "all" && problem !== null) || count === 0;
  const input = (): Omit<NatsStreamPurgeInput, "connId" | "stream"> => {
    switch (choice) {
      case "all":
        return {};
      case "subject":
        return { subject: subject.trim() };
      case "keep":
        return { keep: keepN ?? 0 };
      case "sequence":
        return { upToSequence: seqN ?? 1 };
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.purge.title, { name, profile: profileName })}
      description={t(($) => $.purge.description)}
      confirm={confirm}
      disabled={disabled}
      busy={busy}
      error={error}
      onConfirm={() => onPurge(input())}
    >
      <RadioGroup aria-label={t(($) => $.purge.what)} value={choice} onValueChange={(v) => setChoice(v as PurgeChoice)} className="flex flex-col gap-stack-sm">
        <label className="flex items-center gap-inline-sm text-body-1">
          <RadioGroupItem value="all" /> {t(($) => $.purge.all, { n: formatCount(info.state.messages) })}
        </label>
        <label className="flex items-center gap-inline-sm text-body-1">
          <RadioGroupItem value="subject" /> {t(($) => $.purge.onlySubject)}
        </label>
        <label className="flex items-center gap-inline-sm text-body-1">
          <RadioGroupItem value="keep" /> {t(($) => $.purge.keepNewest)}
        </label>
        <label className="flex items-center gap-inline-sm text-body-1">
          <RadioGroupItem value="sequence" /> {t(($) => $.purge.upToSequence)}
        </label>
      </RadioGroup>
      {choice === "subject" ? (
        <Field invalid={problem !== null && subject !== ""}>
          <FieldLabel>{t(($) => $.term.subjectTitle)}</FieldLabel>
          <Input value={subject} onValueChange={setSubject} className="font-mono" autoComplete="off" spellCheck={false} placeholder="orders.eu.created" />
          <FieldDescription>{t(($) => $.purge.subjectDescription)}</FieldDescription>
          {problem && subject !== "" ? <FieldError match>{problem}</FieldError> : null}
        </Field>
      ) : null}
      {choice === "keep" ? (
        <Field>
          <FieldLabel>{t(($) => $.purge.keep)}</FieldLabel>
          <Input value={keep} onValueChange={setKeep} inputMode="numeric" className="font-mono" placeholder="n" />
          <FieldDescription>{t(($) => $.purge.keepDescription)}</FieldDescription>
        </Field>
      ) : null}
      {choice === "sequence" ? (
        <Field>
          <FieldLabel>{t(($) => $.term.sequenceTitle)}</FieldLabel>
          <Input value={sequence} onValueChange={setSequence} inputMode="numeric" className="font-mono" placeholder={String(info.state.lastSequence)} />
          <FieldDescription>{t(($) => $.purge.sequenceDescription)}</FieldDescription>
        </Field>
      ) : null}
      {choice === "all" ? (
        <Field>
          <FieldLabel>{t(($) => $.purge.typeName, { name })}</FieldLabel>
          <Input value={typed} onValueChange={setTyped} className="font-mono" autoComplete="off" spellCheck={false} placeholder={name} />
          <FieldDescription>{t(($) => $.purge.typeNameDescription)}</FieldDescription>
        </Field>
      ) : null}
    </ConfirmDialog>
  );
}

export interface DeleteStreamDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  name: string;
  consumers: number;
  messages: number;
  profileName: string;
  busy: boolean;
  error: DescribedError | null;
  onDelete(): void;
}

/** Deletes a stream: its messages and consumers go with it; the name is typed. */
export function DeleteStreamDialog({ open, onOpenChange, name, consumers, messages, profileName, busy, error, onDelete }: DeleteStreamDialogProps) {
  const { t } = useTranslation("nats");
  const [typed, setTyped] = useState("");
  useFresh(open, () => setTyped(""));
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.deleteStream.title, { name, profile: profileName })}
      description={t(($) => $.deleteStream.description, { messages: t(($) => $.count.messages, { count: messages }), consumers: t(($) => $.count.consumers, { count: consumers }) })}
      confirm={t(($) => $.deleteStream.confirm)}
      disabled={typed !== name}
      busy={busy}
      error={error}
      onConfirm={onDelete}
    >
      <Field>
        <FieldLabel>{t(($) => $.toast.typeToConfirm, { name })}</FieldLabel>
        <Input value={typed} onValueChange={setTyped} className="font-mono" autoComplete="off" spellCheck={false} placeholder={name} />
      </Field>
    </ConfirmDialog>
  );
}

export interface DeleteConsumerDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  stream: string;
  name: string;
  profileName: string;
  busy: boolean;
  error: DescribedError | null;
  onDelete(): void;
}

/** Deletes a consumer: its position in the stream goes with it. */
export function DeleteConsumerDialog({ open, onOpenChange, stream, name, profileName, busy, error, onDelete }: DeleteConsumerDialogProps) {
  const { t } = useTranslation("nats");
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.deleteConsumer.title, { name, stream, profile: profileName })}
      description={t(($) => $.deleteConsumer.description)}
      confirm={t(($) => $.deleteConsumer.confirm)}
      disabled={false}
      busy={busy}
      error={error}
      onConfirm={onDelete}
    />
  );
}

export interface DeleteMessageDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  stream: string;
  sequence: number;
  profileName: string;
  busy: boolean;
  error: DescribedError | null;
  onDelete(): void;
}

/** Deletes one message: the destroy confirmation without a typed name (DOC-21 OQ 143). */
export function DeleteMessageDialog({ open, onOpenChange, stream, sequence, profileName, busy, error, onDelete }: DeleteMessageDialogProps) {
  const { t } = useTranslation("nats");
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.deleteMessage.title, { sequence: formatCount(sequence), stream, profile: profileName })}
      description={t(($) => $.deleteMessage.removed)}
      confirm={t(($) => $.deleteMessage.confirm)}
      disabled={false}
      busy={busy}
      error={error}
      onConfirm={onDelete}
    >
      <ul className="list-disc pl-inset-lg text-body-1">
        <li>{t(($) => $.deleteMessage.consumers)}</li>
        <li>{t(($) => $.deleteMessage.final)}</li>
      </ul>
    </ConfirmDialog>
  );
}

export type PauseChoice = "m15" | "h1" | "h24" | "custom";
const PRESET_MS = { m15: 15 * 60_000, h1: 60 * 60_000, h24: 24 * 60_000 * 60 } as const;

/**
 * When a pause ends, microseconds since the epoch; null for a time that is missing, not a time or
 * not after `nowMs` (the server takes a past time as "not paused", DOC-21 OQ 140). `date` is
 * `yyyy-mm-dd` and `time` is `hh:mm`, both local.
 */
export function pauseUntilUs(choice: PauseChoice, nowMs: number, date: string, time: string): number | null {
  const ms = choice === "custom" ? new Date(`${date}T${time}`).getTime() : nowMs + PRESET_MS[choice];
  return Number.isFinite(ms) && ms > nowMs ? ms * 1000 : null;
}

function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export interface PauseDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  stream: string;
  name: string;
  /** A push consumer has a deliver subject: Resume behaves differently (lab, DOC-21 OQ 140). */
  push: boolean;
  busy: boolean;
  error: DescribedError | null;
  onPause(untilUs: number): void;
}

/** Pauses a consumer until a preset end or a time of its own; NATS has no pause without an end. */
export function PauseDialog({ open, onOpenChange, stream, name, push, busy, error, onPause }: PauseDialogProps) {
  const { t } = useTranslation("nats");
  const [choice, setChoice] = useState<PauseChoice>("h1");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  useFresh(open, () => {
    setChoice("h1");
    setDate(localDate(Date.now()));
    setTime("");
  });
  const nowMs = Date.now();
  const until = pauseUntilUs(choice, nowMs, date, time);
  const shown = until === null ? "…" : new Date(until / 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const past = choice === "custom" && time !== "" && until === null;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.pause.title, { name })}
      description={t(($) => $.pause.while)}
      confirm={t(($) => $.pause.confirm, { time: shown })}
      danger={false}
      disabled={until === null}
      busy={busy}
      error={error}
      onConfirm={() => until !== null && onPause(until)}
    >
      <RadioGroup aria-label={t(($) => $.pause.until)} value={choice} onValueChange={(v) => setChoice(v as PauseChoice)} className="flex flex-col gap-stack-sm">
        <label className="flex items-center gap-inline-sm text-body-1">
          <RadioGroupItem value="m15" /> {t(($) => $.pause.m15)}
        </label>
        <label className="flex items-center gap-inline-sm text-body-1">
          <RadioGroupItem value="h1" /> {t(($) => $.pause.h1)}
        </label>
        <label className="flex items-center gap-inline-sm text-body-1">
          <RadioGroupItem value="h24" /> {t(($) => $.pause.h24)}
        </label>
        <label className="flex items-center gap-inline-sm text-body-1">
          <RadioGroupItem value="custom" /> {t(($) => $.pause.custom)}
        </label>
      </RadioGroup>
      {choice === "custom" ? (
        <div className="flex gap-inline-md">
          {/* shortcut: native date and time inputs, the Byterygon DatePicker is not in this app's registry; upgrade with the next shared dependency change */}
          <Field>
            <FieldLabel>{t(($) => $.pause.date)}</FieldLabel>
            <Input type="date" value={date} onValueChange={setDate} className="font-mono" />
          </Field>
          <Field invalid={past}>
            <FieldLabel>{t(($) => $.pause.time)}</FieldLabel>
            <Input type="time" value={time} onValueChange={setTime} className="font-mono" />
            {past ? <FieldError match>{t(($) => $.pause.past)}</FieldError> : null}
          </Field>
        </div>
      ) : (
        <p className="text-body-1 text-fg-muted">{t(($) => $.pause.preview, { time: shown, left: formatDuration(PRESET_MS[choice]) })}</p>
      )}
      <p className="text-body-1 text-fg-muted">{push ? t(($) => $.pause.push, { stream }) : t(($) => $.pause.pull)}</p>
      <p className="text-body-1 text-fg-muted">{t(($) => $.pause.keeps)}</p>
    </ConfirmDialog>
  );
}
