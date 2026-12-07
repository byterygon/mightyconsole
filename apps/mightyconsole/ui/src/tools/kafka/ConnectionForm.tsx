// The Kafka connection form (DOC-21 §7.1): bootstrap servers, the security protocol, SASL (PLAIN,
// SCRAM-SHA-256, SCRAM-SHA-512) for SASL_*, TLS and mTLS for *SSL, the address map, the client id
// and the request timeout. Secrets are write-only ("Set" / "Not set"); the name and colour are the shell's.
import { SecretControl } from "@/app/secret-control";
import { HintLabel } from "@/app/form-parts";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "react-i18next";
import type { ConnectionFormProps } from "../types";
import { DEFAULT_BOOTSTRAP, DEFAULT_CLIENT_ID, DEFAULT_REQUEST_TIMEOUT_MS, MECHANISMS, SECURITIES, type KafkaSecurity, type SaslMechanism, addressMapOf, saslOf, securityOf, tlsOf, usesSasl, usesTls } from "./profile";

/** A PEM file's first line, the same in every language. */
const PEM_CERTIFICATE = "-----BEGIN CERTIFICATE-----";
const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function ConnectionForm({ fields, secrets, errors, onFields, onSecrets, disabled }: ConnectionFormProps) {
  const { t } = useTranslation("kafka");
  const security = securityOf(fields);
  const sasl = saslOf(fields);
  const tls = tlsOf(fields);
  const setSasl = (patch: Partial<typeof sasl>) => onFields({ sasl: { ...sasl, ...patch } });
  const setTls = (patch: Partial<typeof tls>) => onFields({ tls: { ...tls, ...patch } });
  const servers = Array.isArray(fields["bootstrapServers"]) ? (fields["bootstrapServers"] as unknown[]).map(str).join("\n") : "";
  const timeout = fields["requestTimeoutMs"];
  const error = (key: string) => (errors[key] ? <FieldError match>{errors[key]}</FieldError> : null);
  return (
    <>
      <Field invalid={errors["bootstrapServers"] !== undefined}>
        <HintLabel hint={t(($) => $.connection.bootstrapHint)}>{t(($) => $.connection.bootstrap)}</HintLabel>
        <Textarea value={servers} onValueChange={(v) => onFields({ bootstrapServers: v.split("\n") })} rows={2} spellCheck={false} placeholder={DEFAULT_BOOTSTRAP} disabled={disabled} />
        <FieldDescription>{t(($) => $.connection.onePerLine)}</FieldDescription>
        {error("bootstrapServers")}
      </Field>
      <Field>
        <FieldLabel>{t(($) => $.connection.security)}</FieldLabel>
        <Select<KafkaSecurity> items={SECURITIES.map((s) => ({ value: s, label: s }))} value={security} onValueChange={(s) => onFields({ security: s ?? "PLAINTEXT" })} disabled={disabled}>
          {SECURITIES.map((s) => (
            <SelectItem key={s} value={s}>
              {s}
            </SelectItem>
          ))}
        </Select>
      </Field>
      {usesSasl(security) ? (
        <>
          <Field>
            <FieldLabel>{t(($) => $.connection.mechanism)}</FieldLabel>
            <Select<SaslMechanism> items={MECHANISMS.map((m) => ({ value: m, label: m }))} value={sasl.mechanism} onValueChange={(m) => setSasl({ mechanism: m ?? "SCRAM-SHA-512" })} disabled={disabled}>
              {MECHANISMS.map((m) => (
                <SelectItem key={m} value={m}>
                  {m}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Field invalid={errors["sasl.username"] !== undefined}>
            <FieldLabel>{t(($) => $.connection.user)}</FieldLabel>
            <Input value={sasl.username} onValueChange={(username) => setSasl({ username })} autoComplete="off" spellCheck={false} disabled={disabled} />
            {error("sasl.username")}
          </Field>
          <Field invalid={errors["saslPassword"] !== undefined}>
            <FieldLabel>{t(($) => $.connection.password)}</FieldLabel>
            <SecretControl secretKey="saslPassword" noun={t(($) => $.connection.passwordNoun)} value={str(secrets["saslPassword"])} onValueChange={(v) => onSecrets({ saslPassword: v })} placeholder={t(($) => $.connection.notSet)} disabled={disabled} />
            {error("saslPassword")}
          </Field>
        </>
      ) : null}
      {usesTls(security) ? (
        <>
          <Field>
            <FieldLabel>{t(($) => $.connection.ca)}</FieldLabel>
            <Textarea value={tls.caPem} onValueChange={(caPem) => setTls({ caPem })} rows={4} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            <FieldDescription>{t(($) => $.connection.caDescription)}</FieldDescription>
          </Field>
          <Field invalid={errors["tls"] !== undefined}>
            <FieldLabel>{t(($) => $.connection.clientCert)}</FieldLabel>
            <Textarea value={tls.clientCertPem} onValueChange={(clientCertPem) => setTls({ clientCertPem })} rows={4} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            <FieldDescription>{t(($) => $.connection.clientCertDescription)}</FieldDescription>
            {error("tls")}
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.connection.clientKey)}</FieldLabel>
            <SecretControl secretKey="clientKeyPem" noun={t(($) => $.connection.clientKeyNoun)} multiline rows={4} value={str(secrets["clientKeyPem"])} onValueChange={(v) => onSecrets({ clientKeyPem: v })} disabled={disabled} />
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.connection.serverName)}</FieldLabel>
            <Input value={tls.serverName} onValueChange={(serverName) => setTls({ serverName })} placeholder={t(($) => $.connection.serverNamePlaceholder)} disabled={disabled} autoComplete="off" spellCheck={false} />
            <FieldDescription>{t(($) => $.connection.serverNameDescription)}</FieldDescription>
          </Field>
        </>
      ) : null}
      <Field invalid={errors["addressMap"] !== undefined}>
        <HintLabel hint={t(($) => $.connection.addressMapHint)}>{t(($) => $.connection.addressMap)}</HintLabel>
        <KeyValueEditor
          aria-label={t(($) => $.connection.addressMap)}
          value={addressMapOf(fields)}
          onChange={(rows) => onFields({ addressMap: Object.fromEntries(rows.map((r) => [r.key, r.value])) })}
          allowDuplicates={false}
          keyLabel={t(($) => $.connection.advertised)}
          valueLabel={t(($) => $.connection.dialled)}
          addLabel={t(($) => $.connection.addMapping)}
          readOnly={disabled}
        />
        {error("addressMap")}
      </Field>
      <div className="flex flex-wrap gap-inline-md">
        <Field className="min-w-0 flex-1">
          <FieldLabel>{t(($) => $.connection.clientId)}</FieldLabel>
          <Input value={str(fields["clientId"])} onValueChange={(v) => onFields({ clientId: v })} placeholder={DEFAULT_CLIENT_ID} autoComplete="off" spellCheck={false} disabled={disabled} />
        </Field>
        <Field className="min-w-0 flex-1" invalid={errors["requestTimeoutMs"] !== undefined}>
          <FieldLabel>{t(($) => $.connection.requestTimeout)}</FieldLabel>
          <Input
            inputMode="numeric"
            value={typeof timeout === "number" ? String(timeout) : str(timeout)}
            onValueChange={(v) => onFields({ requestTimeoutMs: /^\d+$/.test(v.trim()) ? Number(v.trim()) : v })}
            placeholder={String(DEFAULT_REQUEST_TIMEOUT_MS)}
            disabled={disabled}
          />
          {error("requestTimeoutMs")}
        </Field>
      </div>
    </>
  );
}
