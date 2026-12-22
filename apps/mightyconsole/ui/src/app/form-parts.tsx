// Parts the tools' Write sheets share (Temporal's Start workflow and schedule sheets, TSK-92; NATS's
// stream and consumer sheets, TSK-85): the required mark, a folded section that shows its value,
// a duration field read as the servers read durations, and a label with the rest of the field's
// hint behind an info icon (TSK-163); the sections of a form sheet (TSK-305) and what its primary
// does with wrong fields (TSK-344).
import { createContext, useContext, useEffect, useState, type ReactNode, type RefObject } from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/ui/collapsible";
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

/** Counts the Saves that failed; a section holding a wrong field opens again on each (B1). */
export const MarkedContext = createContext(0);

/**
 * A section of a form sheet (guidelines §4.2), closed while it holds its defaults. It opens by
 * itself when it holds another value as it mounts (`changed`), or when one of its fields turns
 * wrong (`invalid`, after Save, every Save); it never closes by itself, so clearing a field keeps it
 * open. A closed panel stays mounted (hidden) so its stored secrets keep their own field. While changed its header reads "Title · summary".
 */
export function FormSection({ title, summary, changed, invalid = false, children }: { title: string; summary?: string | undefined; changed: boolean; invalid?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(changed || invalid);
  const [wasInvalid, setWasInvalid] = useState(invalid);
  const marked = useContext(MarkedContext);
  const [seen, setSeen] = useState(marked);
  if (invalid !== wasInvalid) {
    setWasInvalid(invalid);
    if (invalid) setOpen(true);
  }
  if (marked !== seen) {
    setSeen(marked);
    if (invalid) setOpen(true);
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="border-t border-border-subtle pt-stack-sm" data-slot="form-section">
      <CollapsibleTrigger className="max-w-full text-body-1 text-fg">
        <span className="flex min-w-0">
          <span className="shrink-0 text-body-1-strong">{title}</span>
          {changed && summary ? <span className="min-w-0 truncate whitespace-pre text-fg-muted" data-slot="form-section-summary">{` · ${summary}`}</span> : null}
        </span>
      </CollapsibleTrigger>
      <CollapsiblePanel keepMounted className="flex flex-col gap-stack-md pt-stack-md">{children}</CollapsiblePanel>
    </Collapsible>
  );
}

/** How many frames focus is held: Base UI's dialog takes it back on the next one, the rest is margin. */
const HOLD_FRAMES = 5;

/**
 * Focuses `control` and holds it there for a few frames; returns a cancel. A section that closes
 * with focus inside makes Base UI's dialog focus its popup, again on the next frame, so a primary
 * pressed in between would lose the field to the popup. It gives way as soon as focus is anywhere
 * else: the person moved it.
 */
function holdFocus(control: HTMLElement): () => void {
  const before = document.activeElement;
  let left = HOLD_FRAMES;
  let frame = 0;
  const next = () => {
    frame = requestAnimationFrame(() => {
      const now = document.activeElement;
      // On the popup or the page (both hold the control), or where it was when the control could not take it.
      if (now !== control) {
        if (now !== before && now !== null && !now.contains(control)) return;
        control.focus();
      }
      if ((left -= 1) > 0) next();
    });
  };
  control.focus();
  next();
  return () => cancelAnimationFrame(frame);
}

/** Moves focus to the first marked field of a form each time `marked` is bumped, once it has rendered (guidelines §4.2). */
export function useFocusFirstInvalid(form: RefObject<HTMLElement | null>, marked: number): void {
  useEffect(() => {
    if (marked === 0) return;
    const field = form.current?.querySelector("[data-slot=field][data-invalid]");
    // The control, not the info icon beside its label.
    const first = field?.querySelector<HTMLElement>("[aria-invalid=true]:not([type=hidden])") ?? field?.querySelector<HTMLElement>("input:not([type=hidden]), textarea, [role=combobox], [role=switch], [role=checkbox], [role=radio], button[aria-pressed]");
    // A radio group takes focus on the choice made: focus on another radio could choose it.
    const chosen = first?.getAttribute("role") === "radio" ? field?.querySelector<HTMLElement>("[role=radio][aria-checked=true]") : null;
    const control = chosen ?? first;
    return control ? holdFocus(control) : undefined;
  }, [form, marked]);
}

const NO_MARKS: ReadonlySet<string> = new Set();

/**
 * The fields a form's primary marked as wrong (guidelines §4.2). `press(errors)` marks every wrong
 * field and moves focus to the first, or answers true when there is none; `has(field)` says whether
 * to show a field's message; `settle(errors)`, on the form's blur, takes the marks off the fixed
 * fields, so typing never marks one again. `focus()` is for a field the server refused. Give `marked`
 * to MarkedContext, so a closed section with a wrong field opens.
 */
export function useFormMarks(form: RefObject<HTMLElement | null>) {
  const [marks, setMarks] = useState(NO_MARKS);
  const [marked, setMarked] = useState(0);
  useFocusFirstInvalid(form, marked);
  const focus = () => setMarked((n) => n + 1);
  return {
    marked,
    has: (field: string) => marks.has(field),
    focus,
    press(errors: Partial<Record<string, unknown>>): boolean {
      const wrong = Object.keys(errors);
      setMarks(new Set(wrong));
      if (wrong.length > 0) focus();
      return wrong.length === 0;
    },
    settle(errors: Partial<Record<string, unknown>>) {
      setMarks((m) => ([...m].every((f) => f in errors) ? m : new Set([...m].filter((f) => f in errors))));
    },
    clear: () => setMarks(NO_MARKS),
  };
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
