// The NATS connection form (Mightyconsole spec §6.1): servers, the five authentications, TLS and
// mTLS, then the connection name, the JetStream domain or API prefix, the inbox prefix and the
// request timeout. Secrets are write-only ("Set" / "Not set"); the name and colour are the shell's.
import { SecretControl } from "@/app/secret-control";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { ConnectionFormProps } from "../types";
import { useTranslation } from "react-i18next";
import { AUTHS, authLabel, DEFAULT_CONNECTION_NAME, DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_SERVER, type NatsAuth, authOf, tlsOf } from "./profile";
import { HintLabel } from "@/app/form-parts";

/** A PEM file's first line, the same in every language. */
const PEM_CERTIFICATE = "-----BEGIN CERTIFICATE-----";
const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function ConnectionForm({ fields, secrets, errors, onFields, onSecrets, disabled }: ConnectionFormProps) {
  const { t } = useTranslation("nats");
  const tls = tlsOf(fields);
  const setTls = (patch: Partial<typeof tls>) => onFields({ tls: { ...tls, ...patch } });
  const auth = authOf(fields);
  const servers = Array.isArray(fields["servers"]) ? (fields["servers"] as unknown[]).map(str).join("\n") : "";
  const js = typeof fields["jetstream"] === "object" && fields["jetstream"] !== null ? (fields["jetstream"] as Record<string, unknown>) : {};
  const timeout = fields["requestTimeoutMs"];
  const error = (key: string) => (errors[key] ? <FieldError match>{errors[key]}</FieldError> : null);
  return (
    <>
      <Field invalid={errors["servers"] !== undefined}>
        <HintLabel hint={t(($) => $.connection.serversHint)}>{t(($) => $.connection.servers)}</HintLabel>
        <Textarea
          value={servers}
          onValueChange={(v) => onFields({ servers: v.split("\n") })}
          rows={2}
          spellCheck={false}
          placeholder={DEFAULT_SERVER}
          disabled={disabled}
        />
        <FieldDescription>{t(($) => $.connection.onePerLine)}</FieldDescription>
        {error("servers")}
      </Field>
      <Field>
        <FieldLabel>{t(($) => $.connection.authentication)}</FieldLabel>
        <Select<NatsAuth> items={AUTHS.map((a) => ({ value: a, label: authLabel(a) }))} value={auth} onValueChange={(a) => onFields({ auth: a ?? "none" })} disabled={disabled}>
          {AUTHS.map((a) => (
            <SelectItem key={a} value={a}>
              {authLabel(a)}
            </SelectItem>
          ))}
        </Select>
      </Field>
      {auth === "userPassword" ? (
        <>
          <Field invalid={errors["user"] !== undefined}>
            <FieldLabel>{t(($) => $.connection.user)}</FieldLabel>
            <Input value={str(fields["user"])} onValueChange={(v) => onFields({ user: v })} autoComplete="off" spellCheck={false} disabled={disabled} />
            {error("user")}
          </Field>
          <Field invalid={errors["password"] !== undefined}>
            <FieldLabel>{t(($) => $.connection.password)}</FieldLabel>
            <SecretControl secretKey="password" noun={t(($) => $.connection.passwordNoun)} value={str(secrets["password"])} onValueChange={(v) => onSecrets({ password: v })} placeholder={t(($) => $.connection.notSet)} disabled={disabled} />
            {error("password")}
          </Field>
        </>
      ) : null}
      {auth === "token" ? (
        <Field invalid={errors["token"] !== undefined}>
          <FieldLabel>{t(($) => $.term.token)}</FieldLabel>
          <SecretControl secretKey="token" noun={t(($) => $.connection.tokenNoun)} value={str(secrets["token"])} onValueChange={(v) => onSecrets({ token: v })} placeholder={t(($) => $.connection.notSet)} disabled={disabled} />
          {error("token")}
        </Field>
      ) : null}
      {auth === "nkey" ? (
        <Field invalid={errors["nkeySeed"] !== undefined}>
          <HintLabel hint={t(($) => $.connection.nkeyHint)}>{t(($) => $.term.nkeySeed)}</HintLabel>
          <SecretControl secretKey="nkeySeed" noun={t(($) => $.term.nkeySeed)} value={str(secrets["nkeySeed"])} onValueChange={(v) => onSecrets({ nkeySeed: v })} placeholder="SUA…" disabled={disabled} />
          <FieldDescription>{t(($) => $.connection.nkeyDescription)}</FieldDescription>
          {error("nkeySeed")}
        </Field>
      ) : null}
      {auth === "creds" ? (
        <Field invalid={errors["creds"] !== undefined}>
          <HintLabel hint={t(($) => $.connection.credsHint)}>{t(($) => $.connection.creds)}</HintLabel>
          <SecretControl secretKey="creds" noun={t(($) => $.connection.credsNoun)} multiline rows={5} value={str(secrets["creds"])} onValueChange={(v) => onSecrets({ creds: v })} placeholder="-----BEGIN NATS USER JWT-----" disabled={disabled} />
          <FieldDescription>{t(($) => $.connection.credsDescription)}</FieldDescription>
          {error("creds")}
        </Field>
      ) : null}
      <Field invalid={errors["tls"] !== undefined}>
        <HintLabel about={t(($) => $.connection.useTls)} hint={t(($) => $.connection.useTlsHint)}>
          <Switch checked={tls.enabled} onCheckedChange={(enabled) => setTls({ enabled })} disabled={disabled} /> {t(($) => $.connection.useTls)}
        </HintLabel>
        <FieldDescription>{t(($) => $.connection.tlsDescription)}</FieldDescription>
        {error("tls")}
      </Field>
      {tls.enabled ? (
        <>
          <Field>
            <FieldLabel>{t(($) => $.connection.ca)}</FieldLabel>
            <Textarea value={tls.caPem ?? ""} onValueChange={(v) => setTls({ caPem: v })} rows={4} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            <FieldDescription>{t(($) => $.connection.caDescription)}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.connection.clientCert)}</FieldLabel>
            <Textarea value={tls.clientCertPem ?? ""} onValueChange={(v) => setTls({ clientCertPem: v })} rows={4} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            <FieldDescription>{t(($) => $.connection.clientCertDescription)}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.connection.clientKey)}</FieldLabel>
            <SecretControl secretKey="clientKeyPem" noun={t(($) => $.connection.clientKeyNoun)} multiline rows={4} value={str(secrets["clientKeyPem"])} onValueChange={(v) => onSecrets({ clientKeyPem: v })} disabled={disabled} />
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.connection.serverName)}</FieldLabel>
            <Input value={tls.serverName ?? ""} onValueChange={(v) => setTls({ serverName: v })} placeholder={t(($) => $.connection.serverNamePlaceholder)} disabled={disabled} autoComplete="off" spellCheck={false} />
            <FieldDescription>{t(($) => $.connection.serverNameDescription)}</FieldDescription>
          </Field>
        </>
      ) : null}
      <Field>
        <FieldLabel>{t(($) => $.connection.name)}</FieldLabel>
        <Input value={str(fields["connectionName"])} onValueChange={(v) => onFields({ connectionName: v })} placeholder={DEFAULT_CONNECTION_NAME} autoComplete="off" spellCheck={false} disabled={disabled} />
        <FieldDescription>{t(($) => $.connection.nameDescription)}</FieldDescription>
      </Field>
      <div className="flex flex-wrap gap-inline-md">
        <Field className="min-w-0 flex-1">
          <FieldLabel>{t(($) => $.term.jetstreamDomain)}</FieldLabel>
          <Input value={str(js["domain"])} onValueChange={(v) => onFields({ jetstream: { ...js, domain: v } })} placeholder={t(($) => $.connection.none)} autoComplete="off" spellCheck={false} disabled={disabled} />
        </Field>
        <Field className="min-w-0 flex-1">
          <FieldLabel>{t(($) => $.term.jetstreamApiPrefix)}</FieldLabel>
          <Input value={str(js["apiPrefix"])} onValueChange={(v) => onFields({ jetstream: { ...js, apiPrefix: v } })} placeholder="$JS.API" autoComplete="off" spellCheck={false} disabled={disabled} />
        </Field>
      </div>
      <div className="flex flex-wrap gap-inline-md">
        <Field className="min-w-0 flex-1" invalid={errors["inboxPrefix"] !== undefined}>
          <FieldLabel>{t(($) => $.term.inboxPrefix)}</FieldLabel>
          <Input value={str(fields["inboxPrefix"])} onValueChange={(v) => onFields({ inboxPrefix: v })} placeholder="_INBOX" autoComplete="off" spellCheck={false} disabled={disabled} />
          <FieldDescription>{t(($) => $.connection.inboxDescription)}</FieldDescription>
          {error("inboxPrefix")}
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
          <FieldDescription>{t(($) => $.connection.requestTimeoutDescription)}</FieldDescription>
          {error("requestTimeoutMs")}
        </Field>
      </div>
    </>
  );
}
