// The Databases connection form (DOC-33 §3.1; mockup c-add, c-tls, c-plain, c-long): the engine
// (PostgreSQL only, OQ 24), host and port on one row, database and user, the password (a
// write-only secret), then closed sections (guidelines §4.2) that show their value: Security (TLS),
// on with the system's CAs by default (OQ 16), off marked Unencrypted; Session (application name,
// default row limit). The name, Reached from and the owner are the shell's.
import { useTranslation } from "react-i18next";
import { FormSection, HintLabel, Required } from "@/app/form-parts";
import { SecretControl } from "@/app/secret-control";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { ConnectionFormProps } from "../types";
import { DEFAULT_APPLICATION_NAME, DEFAULT_PORT, ENGINE, rowLimitOf, tlsOf } from "./profile";

/** A PEM file's first line, the same in every language. */
const PEM_CERTIFICATE = "-----BEGIN CERTIFICATE-----";
const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function ConnectionForm({ fields, secrets, storedSecrets, errors, onFields, onSecrets, disabled }: ConnectionFormProps) {
  const { t } = useTranslation("db");
  const tls = tlsOf(fields);
  const setTls = (patch: Partial<typeof tls>) => onFields({ tls: { ...tls, ...patch } });
  const error = (key: string) => (errors[key] ? <FieldError match>{errors[key]}</FieldError> : null);
  const port = fields["port"];
  const app = str(fields["applicationName"]);
  const limit = rowLimitOf(fields);
  const tlsSummary = !tls.enabled ? t(($) => $.form.tlsOff) : tls.caPem.trim() !== "" ? t(($) => $.form.tlsOwnCa) : t(($) => $.form.tlsSystem);
  // TLS off, a CA, a client certificate, a server name or a client key: the section holds more than its default.
  const tlsChanged = !tls.enabled || tls.caPem.trim() !== "" || tls.clientCertPem.trim() !== "" || tls.serverName.trim() !== "" || str(secrets["clientKeyPem"]) !== "" || storedSecrets.has("clientKeyPem");
  const appName = app.trim() || DEFAULT_APPLICATION_NAME;
  const sessionSummary = limit !== null ? t(($) => $.form.sessionLimit, { app: appName, n: limit }) : t(($) => $.form.sessionNoLimit, { app: appName });
  const sessionChanged = (app.trim() !== "" && app.trim() !== DEFAULT_APPLICATION_NAME) || limit !== null;
  const tlsInvalid = ["tls.clientKeyPem", "tls.clientCertPem"].some((k) => errors[k] !== undefined);
  return (
    <>
      <Field>
        <HintLabel hint={t(($) => $.form.engineHint)}>{t(($) => $.form.engine)}</HintLabel>
        <Select aria-label={t(($) => $.form.engine)} items={[{ value: ENGINE, label: "PostgreSQL" }]} value={ENGINE} onValueChange={() => onFields({ engine: ENGINE })} disabled={disabled}>
          <SelectItem value={ENGINE}>PostgreSQL</SelectItem>
        </Select>
      </Field>
      <div className="flex flex-wrap gap-inline-md">
        <Field className="min-w-0 flex-1" invalid={errors["host"] !== undefined}>
          <FieldLabel>
            {t(($) => $.form.host)}
            <Required />
          </FieldLabel>
          <Input className="font-mono" value={str(fields["host"])} onValueChange={(v) => onFields({ host: v })} placeholder="db.example.internal" disabled={disabled} autoComplete="off" spellCheck={false} required />
          {error("host")}
        </Field>
        <Field className="w-field" invalid={errors["port"] !== undefined}>
          <FieldLabel>{t(($) => $.form.port)}</FieldLabel>
          <NumberInput aria-label={t(($) => $.form.port)} value={typeof port === "number" ? port : null} min={1} format={{ useGrouping: false }} onValueChange={(v) => onFields({ port: v ?? undefined })} placeholder={String(DEFAULT_PORT)} disabled={disabled} />
          {error("port")}
        </Field>
      </div>
      <Field invalid={errors["database"] !== undefined}>
        <FieldLabel>
          {t(($) => $.form.database)}
          <Required />
        </FieldLabel>
        <Input className="font-mono" value={str(fields["database"])} onValueChange={(v) => onFields({ database: v })} disabled={disabled} autoComplete="off" spellCheck={false} required />
        {error("database")}
      </Field>
      <Field invalid={errors["user"] !== undefined}>
        <FieldLabel>
          {t(($) => $.form.user)}
          <Required />
        </FieldLabel>
        <Input className="font-mono" value={str(fields["user"])} onValueChange={(v) => onFields({ user: v })} disabled={disabled} autoComplete="off" spellCheck={false} required />
        {error("user")}
      </Field>
      <Field>
        <FieldLabel>{t(($) => $.form.password)}</FieldLabel>
        <SecretControl secretKey="password" noun={t(($) => $.form.passwordNoun)} value={str(secrets["password"])} onValueChange={(v) => onSecrets({ password: v })} placeholder={t(($) => $.form.notSet)} disabled={disabled} />
      </Field>
      <FormSection title={t(($) => $.form.sectionTls)} changed={tlsChanged} invalid={tlsInvalid} summary={tlsSummary}>
        <Field>
          <FieldLabel className="flex items-center gap-inline-sm">
            <Checkbox checked={tls.enabled} onCheckedChange={(enabled) => setTls({ enabled: enabled === true })} disabled={disabled} /> {t(($) => $.form.useTls)}
          </FieldLabel>
        </Field>
        {tls.enabled ? (
          <>
            <Field>
              <HintLabel hint={t(($) => $.form.caHint)}>{t(($) => $.form.ca)}</HintLabel>
              <Textarea className="font-mono" value={tls.caPem} onValueChange={(caPem) => setTls({ caPem })} rows={3} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            </Field>
            <Field>
              <HintLabel hint={t(($) => $.form.serverNameHint)}>{t(($) => $.form.serverName)}</HintLabel>
              <Input className="font-mono" value={tls.serverName} onValueChange={(serverName) => setTls({ serverName })} placeholder={t(($) => $.form.serverNamePlaceholder)} disabled={disabled} autoComplete="off" spellCheck={false} />
            </Field>
            <Field invalid={errors["tls.clientCertPem"] !== undefined}>
              <HintLabel hint={t(($) => $.form.clientCertHint)}>{t(($) => $.form.clientCert)}</HintLabel>
              <Textarea className="font-mono" value={tls.clientCertPem} onValueChange={(clientCertPem) => setTls({ clientCertPem })} rows={3} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
              {error("tls.clientCertPem")}
            </Field>
            <Field invalid={errors["tls.clientKeyPem"] !== undefined}>
              <FieldLabel>{t(($) => $.form.clientKey)}</FieldLabel>
              <SecretControl secretKey="clientKeyPem" noun={t(($) => $.form.clientKeyNoun)} multiline rows={3} value={str(secrets["clientKeyPem"])} onValueChange={(v) => onSecrets({ clientKeyPem: v })} placeholder={t(($) => $.form.notSet)} disabled={disabled} />
              {error("tls.clientKeyPem")}
            </Field>
          </>
        ) : (
          <Alert intent="warning">
            <AlertTitle>{t(($) => $.form.unencryptedTitle)}</AlertTitle>
            <AlertDescription>{t(($) => $.form.unencryptedLine)}</AlertDescription>
          </Alert>
        )}
      </FormSection>
      <FormSection title={t(($) => $.form.sectionSession)} changed={sessionChanged} invalid={errors["applicationName"] !== undefined || errors["defaultRowLimit"] !== undefined} summary={sessionSummary}>
        <Field invalid={errors["applicationName"] !== undefined}>
          <HintLabel hint={t(($) => $.form.applicationNameHint)}>{t(($) => $.form.applicationName)}</HintLabel>
          <Input value={app} onValueChange={(v) => onFields({ applicationName: v })} placeholder={DEFAULT_APPLICATION_NAME} disabled={disabled} autoComplete="off" spellCheck={false} />
          {error("applicationName")}
        </Field>
        <Field invalid={errors["defaultRowLimit"] !== undefined}>
          <HintLabel hint={t(($) => $.form.rowLimitHint)}>{t(($) => $.form.rowLimit)}</HintLabel>
          <NumberInput aria-label={t(($) => $.form.rowLimit)} value={limit} min={1} onValueChange={(v) => onFields({ defaultRowLimit: v ?? undefined })} placeholder={t(($) => $.form.none)} className="w-field" disabled={disabled} />
          {error("defaultRowLimit")}
        </Field>
      </FormSection>
    </>
  );
}
