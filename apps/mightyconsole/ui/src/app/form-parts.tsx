// Parts the tools' Write sheets share (Temporal's Start workflow and schedule sheets, TSK-92; NATS's
// stream and consumer sheets, TSK-85): the required mark, a folded section that shows its value,
// a duration field read as the servers read durations, and a label with the rest of the field's
// hint behind an info icon (TSK-163).
import type { ReactNode } from "react";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { InfoHint } from "@/components/ui/info-hint";
import { Input } from "@/components/ui/input";
import { ChevronRight } from "@/lib/icons";
import { parseDuration } from "./duration";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";

/** The mark of a required field, after its label (the control itself carries `required`). */
export function Required() {
  return (
    <span aria-hidden="true" className="ps-inline-xs text-danger-fg">
      *
    </span>
  );
}

/**
 * A FieldLabel with the rest of the field's hint behind an info icon beside it (never inside the
 * `<label>`). A field shows one short line of sub-text at most (TSK-163); what does not fit goes
 * here. `about` names the icon ("About <about>"), the label's text by default.
 */
export function HintLabel({ hint, about, children, className }: { hint: ReactNode; about?: string; children: ReactNode; className?: string }) {
  const { t } = useTranslation("common");
  const name = about ?? (typeof children === "string" ? children : undefined);
  return (
    <div className={className ?? "flex items-center gap-inline-xs"}>
      <FieldLabel>{children}</FieldLabel>
      <InfoHint label={name ? t(($) => $.hint.about, { name }) : t(($) => $.hint.field)}>{hint}</InfoHint>
    </div>
  );
}

/** A section folded by default; its summary line shows what it holds ("Not set" when nothing). */
export function Fold({ title, value, children, open }: { title: string; value: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="group border-t border-border-subtle" open={open}>
      <summary className="flex cursor-pointer list-none items-center gap-inline-sm pt-stack-sm text-body-1 text-fg">
        <Icon icon={ChevronRight} className="size-icon-md transition-transform group-open:rotate-90" />
        <span className="text-body-1-strong">{title}</span>
        <span className="ms-inline-sm min-w-0 flex-1 truncate text-fg-muted">{value}</span>
      </summary>
      <div className="flex flex-col gap-stack-md pt-stack-md">{children}</div>
    </details>
  );
}

/** Why a duration text cannot be sent, or null. */
export function durationError(text: string): string | null {
  return parseDuration(text) === "invalid" ? i18n.t(($) => $.duration.invalid, { ns: "common" }) : null;
}

/** A duration as text ("30s", "1h30m"); empty is the server's default. */
export function DurationField({ label, value, onChange, description, placeholder }: { label: string; value: string; onChange(value: string): void; description?: string; placeholder?: string }) {
  const { t } = useTranslation("common");
  const error = durationError(value);
  return (
    <Field invalid={error !== null}>
      <FieldLabel>{label}</FieldLabel>
      <Input value={value} onValueChange={onChange} placeholder={placeholder ?? t(($) => $.duration.serverDefault)} autoComplete="off" spellCheck={false} />
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      {error ? <FieldError match>{error}</FieldError> : null}
    </Field>
  );
}
