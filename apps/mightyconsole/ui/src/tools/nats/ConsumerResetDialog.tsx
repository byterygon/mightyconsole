// Reset a consumer's position (DOC-21 §6.8.7, OQ 160, TSK-279; mockup frames r-dialog, r-skip): deliver
// again what is not acknowledged (back to the ack floor), from a sequence, or skip to the end, with
// what each one means in this consumer's numbers. Destructive: skipping loses deliveries, going back
// makes readers process messages again. The server asks for the phrase and this dialog answers it.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { NatsConsumerInfo, NatsConsumerResetInput, NatsRetention, NatsStreamState } from "@/gen/api";
import type { DescribedError } from "../types";
import { ConfirmDialog } from "./JetStreamDialogs";
import { formatCount } from "./format";
import { parseCount } from "./stream-form";

export type ResetChoice = NatsConsumerResetInput["to"];

/** What a reset does to this consumer, from its numbers; counts are of stream sequences, so a filter makes them an upper bound. */
export function resetEffect(info: NatsConsumerInfo, choice: ResetChoice, sequence: number | null) {
  const floor = info.ackFloor.stream;
  const delivered = info.delivered.stream;
  if (choice === "end") return { skipped: info.numPending + info.numAckPending, again: 0, from: 0, to: 0 };
  const next = choice === "ackFloor" ? floor + 1 : (sequence ?? delivered + 1);
  const again = Math.max(0, delivered - next + 1);
  const skipped = Math.max(0, next - 1 - delivered);
  return { skipped, again, from: next, to: delivered };
}

export interface ConsumerResetDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  info: NatsConsumerInfo;
  state: NatsStreamState;
  retention: NatsRetention;
  stream: string;
  profileName: string;
  busy: boolean;
  error: DescribedError | null;
  onReset(to: ResetChoice, sequence?: number): void;
}

export function ConsumerResetDialog({ open, onOpenChange, info, state, retention, stream, profileName, busy, error, onReset }: ConsumerResetDialogProps) {
  const { t } = useTranslation("nats");
  const [choice, setChoice] = useState<ResetChoice>("ackFloor");
  const [typed, setTyped] = useState("");
  const [shownOpen, setShownOpen] = useState(open);
  // Fresh each time it opens.
  if (open !== shownOpen) {
    setShownOpen(open);
    if (open) {
      setChoice("ackFloor");
      setTyped("");
    }
  }
  const name = info.name;
  const deliver = info.config.deliver;
  // The server refuses a sequence for these (10204): off with the reason, never hidden.
  const noSequence = deliver === "new" || deliver === "last" || deliver === "lastPerSubject";
  const start = deliver === "byStartSequence" ? (info.config.startSequence ?? 1) : 1;
  const n = parseCount(typed);
  const sequence = n === null || Number.isNaN(n) ? null : n;
  const problem = choice !== "sequence" ? null : sequence === null || sequence < start ? t(($) => $.reset.sequenceFrom, { start: formatCount(start) }) : null;
  const effect = resetEffect(info, choice, choice === "sequence" ? sequence : null);
  const skipping = choice === "end" || (choice === "sequence" && effect.skipped > 0);
  const nothing = effect.skipped === 0 && effect.again === 0;
  const option = (value: ResetChoice, label: string, hint: string, why: string | null = null) => (
    <label className="flex items-start gap-inline-sm text-body-1">
      <RadioGroupItem value={value} disabled={why !== null} className="mt-stack-xs" />
      <span className="flex flex-col">
        <span>{label}</span>
        <span className="text-body-2 text-fg-muted">{why ?? hint}</span>
      </span>
    </label>
  );
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(($) => $.reset.title, { name, stream, profile: profileName })}
      description={t(($) => $.reset.description, { floor: formatCount(info.ackFloor.stream), delivered: formatCount(info.delivered.stream) })}
      confirm={t(($) => $.reset.confirm)}
      disabled={problem !== null}
      busy={busy}
      error={error}
      onConfirm={() => (choice === "sequence" && sequence !== null ? onReset("sequence", sequence) : onReset(choice))}
    >
      <RadioGroup aria-label={t(($) => $.reset.startFrom)} value={choice} onValueChange={(v) => setChoice(v as ResetChoice)} className="flex flex-col gap-stack-sm">
        {option("ackFloor", t(($) => $.reset.ackFloor), t(($) => $.reset.ackFloorHint, { next: formatCount(info.ackFloor.stream + 1) }))}
        {option("sequence", t(($) => $.reset.fromSequence), t(($) => $.reset.fromSequenceHint, { first: formatCount(start) }), noSequence ? t(($) => $.reset.noSequence, { deliver }) : null)}
        {option("end", t(($) => $.reset.toEnd), t(($) => $.reset.toEndHint), noSequence ? t(($) => $.reset.noSequence, { deliver }) : null)}
      </RadioGroup>
      {choice === "sequence" ? (
        <Field invalid={problem !== null && typed !== ""}>
          <FieldLabel>{t(($) => $.term.sequenceTitle)}</FieldLabel>
          <Input value={typed} onValueChange={setTyped} inputMode="numeric" className="font-mono" autoComplete="off" />
          <FieldDescription>{state.messages > 0 ? t(($) => $.reset.sequenceRange, { first: formatCount(state.firstSequence), last: formatCount(state.lastSequence) }) : t(($) => $.reset.sequenceDescription, { last: formatCount(state.lastSequence) })}</FieldDescription>
          {problem && typed !== "" ? <FieldError match>{problem}</FieldError> : null}
        </Field>
      ) : null}
      {problem === null && !nothing ? (
        <Alert intent={skipping ? "danger" : "warning"}>
          <AlertTitle>{skipping ? t(($) => $.reset.skipped, { name, count: effect.skipped }) : t(($) => $.reset.again, { count: effect.again })}</AlertTitle>
          <AlertDescription>
            {skipping
              ? choice === "end"
                ? t(($) => $.reset.skippedBody, { stream, pending: formatCount(info.numPending), acks: formatCount(info.numAckPending), name, next: formatCount(state.lastSequence + 1) })
                : t(($) => $.reset.skippedSequenceBody, { stream, name })
              : t(($) => $.reset.againBody, { from: formatCount(effect.from), to: formatCount(effect.to), acks: formatCount(info.numAckPending), name })}
          </AlertDescription>
        </Alert>
      ) : null}
      <ul className="list-disc ps-inset-lg text-body-2 text-fg-muted">
        <li>{t(($) => $.reset.counters)}</li>
        <li>{t(($) => $.reset.pauseStays)}</li>
        {retention !== "limits" ? <li>{t(($) => $.reset.acknowledgedGone)}</li> : null}
      </ul>
    </ConfirmDialog>
  );
}
