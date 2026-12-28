// The API's extra schemes (DOC-30 §3.16, OQ 66): the auth types a spec cannot declare (JWT bearer,
// AWS Signature v4, OAuth 2 client credentials and password, Digest), each with its settings. The
// API's editors keep them on the profile; a request or folder picks one by name on its Auth tab.
// Their secrets are parts, set per environment under Credentials.
import { useTranslation } from "react-i18next";
import { FormSection } from "@/app/form-parts";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Add, Delete } from "@/lib/icons";
import { EXTRA_TYPES, type ExtraScheme, type ExtraType, JWT_ALGORITHMS, MAX_EXTRA, extraSchemesOf, newExtra, withExtraSchemes } from "./profile";

export function ExtraSchemesFold({ fields, errors, onFields, disabled }: { fields: Record<string, unknown>; errors: Record<string, string>; onFields(patch: Record<string, unknown>): void; disabled?: boolean | undefined }) {
  const { t } = useTranslation("api");
  const all = extraSchemesOf(fields);
  const setAll = (next: ExtraScheme[]) => onFields({ extraSchemes: withExtraSchemes(fields, next) });
  const set = (n: number, patch: Record<string, unknown>) => setAll(all.map((x, i) => (i === n ? { ...x, ...patch } : x)));
  const typeLabel = (type: ExtraType) => t(($) => $.extra.types[type]);
  const add = () => {
    const taken = new Set(all.map((x) => x.name));
    let n = all.length + 1;
    while (taken.has(`scheme${n}`)) n++;
    setAll([...all, newExtra("jwtBearer", `scheme${n}`)]);
  };
  const text = (x: ExtraScheme, n: number, key: string, label: string, mono = false) => {
    const error = errors[`extraSchemes.${n}.${key}`];
    return (
      <Field className="min-w-0 flex-1" invalid={error !== undefined}>
        <FieldLabel>{label}</FieldLabel>
        <Input value={String(x[key] ?? "")} className={mono ? "font-mono" : ""} onValueChange={(v) => set(n, { [key]: v })} disabled={disabled} />
        {error ? <FieldError match>{error}</FieldError> : null}
      </Field>
    );
  };
  // Optional settings go only when set: the server refuses unknown and empty ones alike.
  const optional = (x: ExtraScheme, n: number, key: string, label: string) => (
    <Field className="min-w-0 flex-1">
      <FieldLabel>{label}</FieldLabel>
      <Input
        value={String(x[key] ?? "")}
        onValueChange={(v) => {
          const { [key]: _gone, ...rest } = x;
          setAll(all.map((y, i) => (i === n ? (v.trim() === "" ? (rest as ExtraScheme) : { ...x, [key]: v }) : y)));
        }}
        disabled={disabled}
      />
    </Field>
  );

  return (
    <FormSection title={t(($) => $.extra.title)} changed={all.length > 0} invalid={Object.keys(errors).some((k) => k.startsWith("extraSchemes."))} summary={all.map((x) => x.name).join(", ")}>
      <p className="text-caption-1 text-fg-muted">{t(($) => $.extra.line)}</p>
      <ul className="flex flex-col gap-stack-sm">
        {all.map((x, n) => (
          <li key={n} className="flex flex-col gap-stack-xs rounded-md border border-border-subtle p-inline-md" data-scheme={x.name}>
            <div className="flex items-start gap-inline-sm">
              <Field className="w-field" invalid={errors[`extraSchemes.${n}.name`] !== undefined}>
                <FieldLabel>{t(($) => $.extra.name)}</FieldLabel>
                <Input className="font-mono" value={x.name} onValueChange={(name) => set(n, { name })} disabled={disabled} />
                {errors[`extraSchemes.${n}.name`] ? <FieldError match>{errors[`extraSchemes.${n}.name`]}</FieldError> : null}
              </Field>
              <Field className="min-w-0 flex-1">
                <FieldLabel>{t(($) => $.extra.type)}</FieldLabel>
                <Select items={EXTRA_TYPES.map((v) => ({ value: v, label: typeLabel(v) }))} value={x.type} onValueChange={(v) => setAll(all.map((y, i) => (i === n ? newExtra(v as ExtraType, x.name) : y)))} disabled={disabled}>
                  {EXTRA_TYPES.map((v) => (
                    <SelectItem key={v} value={v}>
                      {typeLabel(v)}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              <IconButton className="mt-stack-lg" aria-label={t(($) => $.extra.remove, { name: x.name })} appearance="subtle" onClick={() => setAll(all.filter((_, i) => i !== n))} disabled={disabled}>
                <Icon icon={Delete} />
              </IconButton>
            </div>
            {x.type === "jwtBearer" ? (
              <>
                <div className="flex flex-wrap items-start gap-inline-sm">
                  <Field className="w-field">
                    <FieldLabel>{t(($) => $.extra.algorithm)}</FieldLabel>
                    <Select items={JWT_ALGORITHMS.map((a) => ({ value: a, label: a }))} value={String(x["algorithm"] ?? "HS256")} onValueChange={(v) => set(n, { algorithm: String(v) })} disabled={disabled}>
                      {JWT_ALGORITHMS.map((a) => (
                        <SelectItem key={a} value={a}>
                          {a}
                        </SelectItem>
                      ))}
                    </Select>
                  </Field>
                  {optional(x, n, "issuer", t(($) => $.extra.issuer))}
                  {optional(x, n, "subject", t(($) => $.extra.subject))}
                </div>
                <div className="flex flex-wrap items-start gap-inline-sm">
                  {optional(x, n, "audience", t(($) => $.extra.audience))}
                  {optional(x, n, "keyId", t(($) => $.extra.keyId))}
                </div>
              </>
            ) : null}
            {x.type === "awsSigV4" ? (
              <div className="flex flex-wrap items-start gap-inline-sm">
                {text(x, n, "region", t(($) => $.extra.region), true)}
                {text(x, n, "service", t(($) => $.extra.service), true)}
              </div>
            ) : null}
            {x.type === "oauth2ClientCredentials" || x.type === "oauth2Password" ? (
              <>
                {text(x, n, "tokenUrl", t(($) => $.extra.tokenUrl), true)}
                <div className="flex flex-wrap items-start gap-inline-sm">
                  {text(x, n, "clientId", t(($) => $.extra.clientId), true)}
                  <Field className="min-w-0 flex-1">
                    <FieldLabel>{t(($) => $.extra.scopes)}</FieldLabel>
                    <Input
                      className="font-mono"
                      value={Array.isArray(x["scopes"]) ? (x["scopes"] as string[]).join(" ") : ""}
                      onValueChange={(v) => set(n, { scopes: v.split(/\s+/).filter(Boolean) })}
                      disabled={disabled}
                    />
                  </Field>
                  <Field className="w-field">
                    <FieldLabel>{t(($) => $.extra.clientAuth)}</FieldLabel>
                    <Select
                      items={[
                        { value: "basic", label: t(($) => $.extra.clientAuthBasic) },
                        { value: "body", label: t(($) => $.extra.clientAuthBody) },
                      ]}
                      value={String(x["clientAuth"] ?? "basic")}
                      onValueChange={(v) => set(n, { clientAuth: String(v) })}
                      disabled={disabled}
                    >
                      <SelectItem value="basic">{t(($) => $.extra.clientAuthBasic)}</SelectItem>
                      <SelectItem value="body">{t(($) => $.extra.clientAuthBody)}</SelectItem>
                    </Select>
                  </Field>
                </div>
              </>
            ) : null}
            {x.type === "digest" ? <p className="text-caption-1 text-fg-muted">{t(($) => $.extra.digestLine)}</p> : null}
          </li>
        ))}
      </ul>
      <div>
        <Button size="small" appearance="subtle" onClick={add} disabled={disabled || all.length >= MAX_EXTRA}>
          <Icon icon={Add} /> {t(($) => $.extra.add)}
        </Button>
      </div>
      <p className="text-caption-1 text-fg-muted">{t(($) => $.extra.targetLine)}</p>
    </FormSection>
  );
}
