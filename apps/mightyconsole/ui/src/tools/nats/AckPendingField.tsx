// Max ack pending in the consumer and stream forms: empty for the server's default, a number, or
// "No limit" (TSK-361).
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useTranslation } from "react-i18next";
import { NO_LIMIT } from "./ack-pending";

export function AckPendingField({ label, value, onChange, error, description }: { label: string; value: string; onChange(next: string): void; error: string | null; description: string }) {
  const { t } = useTranslation("nats");
  const unlimited = value === NO_LIMIT;
  return (
    <Field invalid={error !== null}>
      <FieldLabel>{label}</FieldLabel>
      <Input value={unlimited ? "" : value} onValueChange={onChange} disabled={unlimited} placeholder={unlimited ? t(($) => $.field.noLimit) : t(($) => $.duration.serverDefault, { ns: "common" })} inputMode="numeric" autoComplete="off" spellCheck={false} />
      <Field invalid={false}>
        <FieldLabel>
          <Checkbox checked={unlimited} onCheckedChange={(on) => onChange(on ? NO_LIMIT : "")} /> {t(($) => $.field.noLimit)}
        </FieldLabel>
      </Field>
      <FieldDescription>{description}</FieldDescription>
      {error ? <FieldError match>{error}</FieldError> : null}
    </Field>
  );
}
