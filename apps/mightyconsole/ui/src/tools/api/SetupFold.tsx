// What each person sets, per environment (DOC-30 §3.17.8, OQ 81): the API's editors list the
// variables, secret variables and credentials a newcomer must set; each person sees the list on the
// Variables tab and the API's page. Only names and a note go in the profile, never a value.
import { useTranslation } from "react-i18next";
import { FormSection } from "@/app/form-parts";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Add, Delete } from "@/lib/icons";
import { MAX_SETUP, type SetupItem, type SetupKind, setupOf } from "./profile";

const KINDS: SetupKind[] = ["variable", "secret", "credential"];

export function SetupFold({ fields, errors, onFields, disabled }: { fields: Record<string, unknown>; errors: Record<string, string>; onFields(patch: Record<string, unknown>): void; disabled?: boolean | undefined }) {
  const { t } = useTranslation("api");
  const all = setupOf(fields);
  const setAll = (next: SetupItem[]) => onFields({ setup: next.length > 0 ? next : null });
  const set = (n: number, patch: Partial<SetupItem>) => setAll(all.map((x, i) => (i === n ? { ...x, ...patch } : x)));
  const kindLabel = (k: SetupKind) => (k === "variable" ? t(($) => $.setup.kinds.variable) : k === "secret" ? t(($) => $.setup.kinds.secret) : t(($) => $.setup.kinds.credential));
  return (
    <FormSection title={t(($) => $.setup.eachPerson)} changed={all.length > 0} invalid={Object.keys(errors).some((k) => k.startsWith("setup."))} summary={all.map((x) => x.name).join(", ")}>
      <p className="text-caption-1 text-fg-muted">{t(($) => $.setup.eachLine)}</p>
      <ul className="flex flex-col gap-stack-sm">
        {all.map((x, n) => (
          <li key={n} className="flex items-start gap-inline-sm" data-setup-item={x.name}>
            <Field className="w-field">
              <FieldLabel>{t(($) => $.setup.kind)}</FieldLabel>
              <Select size="small" items={KINDS.map((k) => ({ value: k, label: kindLabel(k) }))} value={x.kind} disabled={disabled} onValueChange={(k) => set(n, { kind: k as SetupKind })}>
                {KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {kindLabel(k)}
                  </SelectItem>
                ))}
              </Select>
            </Field>
            <Field className="min-w-0 flex-1" invalid={errors[`setup.${n}.name`] !== undefined}>
              <FieldLabel>{x.kind === "credential" ? t(($) => $.setup.scheme) : t(($) => $.request.colName)}</FieldLabel>
              <Input size="small" className="font-mono" value={x.name} disabled={disabled} onValueChange={(name) => set(n, { name })} />
              {errors[`setup.${n}.name`] ? <FieldError match>{errors[`setup.${n}.name`]}</FieldError> : null}
            </Field>
            <Field className="min-w-0 flex-1" invalid={errors[`setup.${n}.note`] !== undefined}>
              <FieldLabel>{t(($) => $.setup.note)}</FieldLabel>
              <Input size="small" value={x.note ?? ""} disabled={disabled} onValueChange={(note) => (note === "" ? set(n, { note: "" as never }) : set(n, { note }))} />
            </Field>
            <IconButton size="small" appearance="subtle" className="mt-stack-lg" aria-label={t(($) => $.setup.remove, { n: n + 1 })} disabled={disabled} onClick={() => setAll(all.filter((_, i) => i !== n))}>
              <Icon icon={Delete} />
            </IconButton>
          </li>
        ))}
      </ul>
      <Button appearance="subtle" className="self-start" disabled={disabled || all.length >= MAX_SETUP} onClick={() => setAll([...all, { kind: "variable", name: "" }])}>
        <Icon icon={Add} /> {t(($) => $.setup.add)}
      </Button>
    </FormSection>
  );
}
