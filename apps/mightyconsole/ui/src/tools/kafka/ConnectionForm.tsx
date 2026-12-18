// The Kafka connection form (DOC-21 §7.1): bootstrap servers, the security protocol and SASL
// (PLAIN, SCRAM-SHA-256, SCRAM-SHA-512) for SASL_* first, then closed sections (guidelines §4.2):
// TLS certificates for *SSL (TLS and mTLS), the address map, Client and timeout (client id, request
// timeout). Secrets are write-only ("Set" / "Not set"); the name and colour are the shell's.
import { SecretControl } from "@/app/secret-control";
import { FormSection, HintLabel } from "@/app/form-parts";
import { Field, FieldDescription, FieldError, FieldItem, FieldLabel, FieldLegend } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "react-i18next";
import type { ConnectionFormProps } from "../types";
import { DEFAULT_BOOTSTRAP, DEFAULT_CLIENT_ID, DEFAULT_REQUEST_TIMEOUT_MS, MECHANISMS, SECURITIES, type KafkaSecurity, type SaslMechanism, addressMapOf, saslOf, securityOf, tlsOf, usesSasl, usesTls } from "./profile";

/** A PEM file's first line, the same in every language. */
const PEM_CERTIFICATE = "-----BEGIN CERTIFICATE-----";
const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function ConnectionForm({ fields, secrets, storedSecrets, errors, onFields, onSecrets, disabled }: ConnectionFormProps) {
  const { t } = useTranslation("kafka");
  const security = securityOf(fields);
  const sasl = saslOf(fields);
  const tls = tlsOf(fields);
  const setSasl = (patch: Partial<typeof sasl>) => onFields({ sasl: { ...sasl, ...patch } });
  const setTls = (patch: Partial<typeof tls>) => onFields({ tls: { ...tls, ...patch } });
  const servers = Array.isArray(fields["bootstrapServers"]) ? (fields["bootstrapServers"] as unknown[]).map(str).join("\n") : "";
  const timeout = fields["requestTimeoutMs"];
  const clientId = str(fields["clientId"]);
  const mappings = addressMapOf(fields);
  const error = (key: string) => (errors[key] ? <FieldError match>{errors[key]}</FieldError> : null);
  const tlsSummary = tls.clientCertPem.trim() !== "" ? t(($) => $.connection.clientCert) : tls.caPem.trim() !== "" ? t(($) => $.connection.ownCa) : tls.serverName.trim();
  const tlsChanged = tlsSummary !== "" || str(secrets["clientKeyPem"]) !== "" || storedSecrets.has("clientKeyPem");
  // What differs from a new profile's defaults, for the Client and timeout header.
  const clientValues = [clientId !== DEFAULT_CLIENT_ID ? clientId : "", timeout !== DEFAULT_REQUEST_TIMEOUT_MS && timeout !== undefined && timeout !== "" ? t(($) => $.connection.ms, { n: String(timeout) }) : ""].filter((v) => v !== "");
  return (
    <>
      <Field invalid={errors["bootstrapServers"] !== undefined}>
        <HintLabel hint={t(($) => $.connection.bootstrapHint)}>{t(($) => $.connection.bootstrap)}</HintLabel>
        <Textarea value={servers} onValueChange={(v) => onFields({ bootstrapServers: v.split("\n") })} rows={2} spellCheck={false} placeholder={DEFAULT_BOOTSTRAP} disabled={disabled} />
        <FieldDescription>{t(($) => $.connection.onePerLine)}</FieldDescription>
        {error("bootstrapServers")}
      </Field>
      <Field>
        <RadioGroup value={security} onValueChange={(s) => onFields({ security: (s as KafkaSecurity | undefined) ?? "PLAINTEXT" })} disabled={disabled}>
          <FieldLegend>{t(($) => $.connection.security)}</FieldLegend>
          {SECURITIES.map((s) => (
            <FieldItem key={s}>
              <FieldLabel>
                <RadioGroupItem value={s} />
                {s}
              </FieldLabel>
            </FieldItem>
          ))}
        </RadioGroup>
      </Field>
      {usesSasl(security) ? (
        <>
          <Field>
            <RadioGroup value={sasl.mechanism} onValueChange={(m) => setSasl({ mechanism: (m as SaslMechanism | undefined) ?? "SCRAM-SHA-512" })} disabled={disabled}>
              <FieldLegend>{t(($) => $.connection.mechanism)}</FieldLegend>
              {MECHANISMS.map((m) => (
                <FieldItem key={m}>
                  <FieldLabel>
                    <RadioGroupItem value={m} />
                    {m}
                  </FieldLabel>
                </FieldItem>
              ))}
            </RadioGroup>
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
        <FormSection title={t(($) => $.connection.sectionTls)} changed={tlsChanged} invalid={errors["tls"] !== undefined} summary={tlsSummary}>
          <Field>
            <HintLabel hint={t(($) => $.connection.caHint)}>{t(($) => $.connection.ca)}</HintLabel>
            <Textarea value={tls.caPem} onValueChange={(caPem) => setTls({ caPem })} rows={4} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
          </Field>
          <Field invalid={errors["tls"] !== undefined}>
            <HintLabel hint={t(($) => $.connection.clientCertHint)}>{t(($) => $.connection.clientCert)}</HintLabel>
            <Textarea value={tls.clientCertPem} onValueChange={(clientCertPem) => setTls({ clientCertPem })} rows={4} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            {error("tls")}
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.connection.clientKey)}</FieldLabel>
            <SecretControl secretKey="clientKeyPem" noun={t(($) => $.connection.clientKeyNoun)} multiline rows={4} value={str(secrets["clientKeyPem"])} onValueChange={(v) => onSecrets({ clientKeyPem: v })} disabled={disabled} />
          </Field>
          <Field>
            <HintLabel hint={t(($) => $.connection.serverNameHint)}>{t(($) => $.connection.serverName)}</HintLabel>
            <Input value={tls.serverName} onValueChange={(serverName) => setTls({ serverName })} placeholder={t(($) => $.connection.serverNamePlaceholder)} disabled={disabled} autoComplete="off" spellCheck={false} />
          </Field>
        </FormSection>
      ) : null}
      <FormSection title={t(($) => $.connection.addressMap)} changed={mappings.length > 0} invalid={errors["addressMap"] !== undefined} summary={t(($) => $.connection.mappings, { count: mappings.length })}>
        <Field invalid={errors["addressMap"] !== undefined}>
          <HintLabel hint={t(($) => $.connection.addressMapHint)}>{t(($) => $.connection.addressMap)}</HintLabel>
          <KeyValueEditor
            aria-label={t(($) => $.connection.addressMap)}
            value={mappings}
            onChange={(rows) => onFields({ addressMap: Object.fromEntries(rows.map((r) => [r.key, r.value])) })}
            allowDuplicates={false}
            keyLabel={t(($) => $.connection.advertised)}
            valueLabel={t(($) => $.connection.dialled)}
            addLabel={t(($) => $.connection.addMapping)}
            readOnly={disabled}
          />
          {error("addressMap")}
        </Field>
      </FormSection>
      <FormSection title={t(($) => $.connection.sectionClient)} changed={clientValues.length > 0} invalid={errors["requestTimeoutMs"] !== undefined} summary={clientValues.join(" · ")}>
        <Field>
          <FieldLabel>{t(($) => $.connection.clientId)}</FieldLabel>
          <Input value={clientId} onValueChange={(v) => onFields({ clientId: v })} placeholder={DEFAULT_CLIENT_ID} autoComplete="off" spellCheck={false} disabled={disabled} />
        </Field>
        <Field invalid={errors["requestTimeoutMs"] !== undefined}>
          <FieldLabel>{t(($) => $.connection.requestTimeout)}</FieldLabel>
          <Input
            inputMode="numeric"
            value={typeof timeout === "number" ? String(timeout) : str(timeout)}
            onValueChange={(v) => onFields({ requestTimeoutMs: /^\d+$/.test(v.trim()) ? Number(v.trim()) : v })}
            placeholder={String(DEFAULT_REQUEST_TIMEOUT_MS)}
            className="w-field"
            disabled={disabled}
          />
          {error("requestTimeoutMs")}
        </Field>
      </FormSection>
    </>
  );
}
