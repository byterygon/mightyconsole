// "Delete after (TTL)": a time or Never. Shown by Publish to stream on a stream that allows
// per-message TTL, and by Key-Value Put on a bucket that allows a TTL per key (mockup frames
// p-ttl, k-put-ttl); elsewhere `TtlOff` says why there is none (k-put-nottl).
import { HintLabel } from "@/app/form-parts";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { LockClosed } from "@/lib/icons";
import { useTranslation } from "react-i18next";
import { type TtlDraft, ttlProblem } from "./ttl";

export function TtlField({ value, onChange, description }: { value: TtlDraft; onChange(next: TtlDraft): void; description: string }) {
  const { t } = useTranslation("nats");
  const problem = ttlProblem(value);
  return (
    <Field className="w-auto" invalid={problem !== null}>
      <HintLabel hint={t(($) => $.duration.invalid, { ns: "common" })}>{t(($) => $.ttl.label)}</HintLabel>
      <div className="flex items-center gap-inline-sm">
        <Input value={value.text} onValueChange={(text) => onChange({ ...value, text })} disabled={value.mode === "never"} placeholder={t(($) => $.value.optional)} inputMode="text" className="w-field font-mono" spellCheck={false} autoComplete="off" aria-label={t(($) => $.ttl.label)} />
        <ToggleGroup aria-label={t(($) => $.ttl.mode)} value={[value.mode]} onValueChange={(v) => v[0] && onChange({ ...value, mode: v[0] as TtlDraft["mode"] })}>
          <ToggleGroupItem value="after">{t(($) => $.ttl.aTime)}</ToggleGroupItem>
          <ToggleGroupItem value="never">{t(($) => $.ttl.never)}</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <FieldDescription>{description}</FieldDescription>
      {problem ? <FieldError match>{problem}</FieldError> : null}
    </Field>
  );
}

/** The TTL field of a place that does not allow one: off, with the reason. */
export function TtlOff({ reason, action }: { reason: string; action?: { label: string; onClick(): void } }) {
  const { t } = useTranslation("nats");
  return (
    <Field className="w-auto">
      <FieldLabel>{t(($) => $.ttl.label)}</FieldLabel>
      <div className="flex items-center gap-inline-sm">
        <Input value="" readOnly disabled placeholder={t(($) => $.ttl.off)} className="w-field" aria-label={t(($) => $.ttl.label)} />
        <Icon icon={LockClosed} size="sm" className="text-fg-muted" aria-hidden />
      </div>
      <FieldDescription>
        {reason}
        {action ? (
          <>
            {" "}
            <button type="button" onClick={action.onClick} className="cursor-pointer rounded-sm text-fg-link hover:underline">
              {action.label}
            </button>
          </>
        ) : null}
      </FieldDescription>
    </Field>
  );
}
