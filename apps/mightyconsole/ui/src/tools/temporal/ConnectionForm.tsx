// The Temporal connection form (Mightyconsole spec §9.1): address, namespace and an API key first,
// then closed sections (guidelines §4.2): Security (TLS and mTLS), Workflow list (page size),
// Payload codec, External Storage on S3 (TSK-103) with the codec endpoint. The profile's name and
// colour are the shell's.
import { SecretControl } from "@/app/secret-control";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/app/page";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { TemporalTestCodecOutput } from "@/gen/api";
import { testDraft } from "@/profiles/server";
import { readRouterConfig } from "@/app/router";
import type { ConnectionFormProps } from "../types";
import { DEFAULT_ADDRESS, DEFAULT_CODEC_ORIGINS, payloadCodecOf, profile, DEFAULT_NAMESPACE, DEFAULT_PAGE_SIZE, DEFAULT_THRESHOLD_BYTES, codecEndpointOf, codecServerOf, externalStorageOf, tlsOf } from "./profile";
import { FormSection, HintLabel } from "@/app/form-parts";
import { InfoHint } from "@/components/ui/info-hint";

// Examples and names that are not translated: a PEM header, a namespace and its URL, the CLI.
const PEM_CERTIFICATE = "-----BEGIN CERTIFICATE-----";
const NAMESPACE_ENDPOINT_EXAMPLE = "payments https://codec-payments.internal:8888";
const WEB_UI = "Web UI";
const CLI = "CLI";
const showCommand = (namespace: string, endpoint: string): string => `temporal workflow show -n ${namespace} -w ID --codec-endpoint ${endpoint}`;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
/** A number field's value: a number while it is digits, else the text as typed (letters are marked while typing). */
const digits = (v: string): number | string | undefined => (v.trim() === "" ? undefined : /^\d+$/.test(v.trim()) ? Number(v.trim()) : v);

export function ConnectionForm({ fields, secrets, errors, onFields, onSecrets, disabled, profileId, client, draft }: ConnectionFormProps) {
  const { t } = useTranslation("temporal");
  const pc = payloadCodecOf(fields);
  // Unticked, the box saves no half-typed number: the server reads these as numbers whatever the box says.
  const setPc = (patch: Partial<typeof pc>) => onFields({ codec: { ...pc, ...patch, ...(patch.enabled === false && typeof pc.timeoutMs === "string" ? { timeoutMs: undefined } : {}) } });
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<TemporalTestCodecOutput | { failed: string } | null>(null);
  const testCodec = async () => {
    if (!client || !draft) return;
    setTesting(true);
    setTested(null);
    try {
      setTested(await client.temporal.testCodec({ draft: testDraft(draft()), ...(profileId ? { basedOn: profileId } : {}), namespace: null }));
    } catch (e) {
      setTested({ failed: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };
  const tls = tlsOf(fields);
  const setTls = (patch: Partial<typeof tls>) => onFields({ tls: { ...tls, ...patch } });
  const pageSize = fields["pageSize"];
  const ext = externalStorageOf(fields);
  const setExt = (patch: Partial<typeof ext>) => onFields({ externalStorage: { ...ext, ...patch, ...(patch.enabled === false && typeof ext.thresholdBytes === "string" ? { thresholdBytes: undefined } : {}) } });
  const codec = codecServerOf(fields);
  const setCodec = (patch: Partial<typeof codec>) => onFields({ codecServer: { ...codec, ...patch } });
  const endpoint = profileId ? codecEndpointOf(window.location.origin + readRouterConfig().basePath, profileId) : null;
  const loopbackEndpoint = profileId ? codecEndpointOf("http://127.0.0.1:7444", profileId) : null;
  const namespace = str(fields["namespace"]).trim() || DEFAULT_NAMESPACE;
  const pageSizeChanged = pageSize !== undefined && pageSize !== "" && pageSize !== DEFAULT_PAGE_SIZE;
  const error = (key: string) => (errors[key] ? <FieldError match>{errors[key]}</FieldError> : null);
  const wrong = (prefix: string) => Object.keys(errors).some((k) => k === prefix || k.startsWith(`${prefix}.`));
  return (
    <>
      <Field invalid={errors["address"] !== undefined}>
        <HintLabel hint={t(($) => $.form.addressHint)}>{t(($) => $.form.address)}</HintLabel>
        <Input value={str(fields["address"])} onValueChange={(v) => onFields({ address: v })} placeholder={DEFAULT_ADDRESS} disabled={disabled} autoComplete="off" spellCheck={false} />
        {error("address")}
      </Field>
      <Field invalid={errors["namespace"] !== undefined}>
        <HintLabel hint={t(($) => $.form.namespaceHint)}>{t(($) => $.form.namespace)}</HintLabel>
        <Input value={str(fields["namespace"])} onValueChange={(v) => onFields({ namespace: v })} placeholder={DEFAULT_NAMESPACE} disabled={disabled} autoComplete="off" spellCheck={false} />
        {error("namespace")}
      </Field>
      <Field>
        <HintLabel hint={t(($) => $.form.apiKeyHint)}>{t(($) => $.form.apiKey)}</HintLabel>
        <SecretControl secretKey="apiKey" noun={t(($) => $.noun.apiKey)} value={str(secrets["apiKey"])} onValueChange={(v) => onSecrets({ apiKey: v })} disabled={disabled} />
      </Field>
      <FormSection title={t(($) => $.form.sectionSecurity)} changed={tls.enabled} invalid={wrong("tls")} summary={tls.clientCertPem ? t(($) => $.form.clientCertOn) : t(($) => $.form.tlsOn)}>
        <Field invalid={errors["tls"] !== undefined}>
          <HintLabel about={t(($) => $.form.useTls)} hint={t(($) => $.form.tlsHint)}>
            <Checkbox checked={tls.enabled} onCheckedChange={(enabled) => setTls({ enabled: enabled === true })} disabled={disabled} /> {t(($) => $.form.useTls)}
          </HintLabel>
          {error("tls")}
        </Field>
        {tls.enabled ? (
          <div className="flex flex-col gap-stack-md ps-inline-xl">
            <Field>
              <HintLabel hint={t(($) => $.form.caHelp)}>{t(($) => $.form.caPem)}</HintLabel>
              <Textarea value={tls.caPem ?? ""} onValueChange={(v) => setTls({ caPem: v })} rows={4} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            </Field>
            <Field>
              <HintLabel hint={t(($) => $.form.clientCertHelp)}>{t(($) => $.form.clientCert)}</HintLabel>
              <Textarea value={tls.clientCertPem ?? ""} onValueChange={(v) => setTls({ clientCertPem: v })} rows={4} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            </Field>
            <Field>
              <FieldLabel>{t(($) => $.form.clientKey)}</FieldLabel>
              <SecretControl secretKey="clientKeyPem" noun={t(($) => $.noun.privateKey)} multiline rows={4} value={str(secrets["clientKeyPem"])} onValueChange={(v) => onSecrets({ clientKeyPem: v })} disabled={disabled} />
            </Field>
            <Field>
              <HintLabel hint={t(($) => $.form.serverNameHelp)}>{t(($) => $.form.serverName)}</HintLabel>
              <Input value={tls.serverName ?? ""} onValueChange={(v) => setTls({ serverName: v })} placeholder={t(($) => $.form.serverNamePlaceholder)} disabled={disabled} autoComplete="off" spellCheck={false} />
            </Field>
          </div>
        ) : null}
      </FormSection>
      <FormSection title={t(($) => $.form.sectionList)} changed={pageSizeChanged} invalid={errors["pageSize"] !== undefined} summary={t(($) => $.form.perPage, { n: String(pageSize) })}>
        <Field invalid={errors["pageSize"] !== undefined}>
          <FieldLabel>{t(($) => $.form.pageSize)}</FieldLabel>
          <Input
            inputMode="numeric"
            value={typeof pageSize === "number" ? String(pageSize) : str(pageSize)}
            onValueChange={(v) => onFields({ pageSize: /^\d+$/.test(v.trim()) ? Number(v.trim()) : v })}
            placeholder={String(DEFAULT_PAGE_SIZE)}
            className="w-field"
            disabled={disabled}
          />
          {error("pageSize")}
        </Field>
      </FormSection>
      <FormSection title={t(($) => $.form.codec)} changed={pc.enabled} invalid={wrong("codec")} summary={pc.endpoint.trim()}>
        <Field>
          <HintLabel about={t(($) => $.form.codecServer)} hint={t(($) => $.form.codecHint)}>
            <Checkbox checked={pc.enabled} onCheckedChange={(enabled) => setPc({ enabled: enabled === true })} disabled={disabled} /> {t(($) => $.form.codecServer)}
          </HintLabel>
        </Field>
        {pc.enabled ? (
          <div className="flex flex-col gap-stack-md ps-inline-xl">
            <Field invalid={errors["codec.endpoint"] !== undefined}>
              <HintLabel hint={t(($) => $.form.codecEndpointHint)}>{t(($) => $.form.endpoint)}</HintLabel>
              <Input value={pc.endpoint} onValueChange={(v) => setPc({ endpoint: v })} placeholder="https://codec.internal:8888" disabled={disabled} autoComplete="off" spellCheck={false} />
              {error("codec.endpoint")}
            </Field>
            <Field>
              <FieldLabel>{t(($) => $.form.authorization)}</FieldLabel>
              <SecretControl secretKey="codecAuthorization" noun={t(($) => $.noun.authorization)} value={str(secrets["codecAuthorization"])} onValueChange={(v) => onSecrets({ codecAuthorization: v })} placeholder="Bearer …" disabled={disabled} />
            </Field>
            <Field invalid={errors["codec.caPem"] !== undefined}>
              <HintLabel hint={t(($) => $.form.codecCaHelp)}>{t(($) => $.form.caPem)}</HintLabel>
              <Textarea value={pc.caPem} onValueChange={(v) => setPc({ caPem: v })} rows={3} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
              {error("codec.caPem")}
            </Field>
            <Field invalid={errors["codec.namespaces"] !== undefined}>
              <HintLabel hint={t(($) => $.form.perNamespaceHelp)}>{t(($) => $.form.perNamespace)}</HintLabel>
              <Textarea value={pc.namespaces} onValueChange={(v) => setPc({ namespaces: v })} rows={3} spellCheck={false} placeholder={NAMESPACE_ENDPOINT_EXAMPLE} disabled={disabled} />
              <FieldDescription>{t(($) => $.form.perNamespaceLine)}</FieldDescription>
              {error("codec.namespaces")}
            </Field>
            <Field orientation="horizontal">
              <Checkbox checked={pc.sendNamespace} onCheckedChange={(v) => setPc({ sendNamespace: v === true })} disabled={disabled} />
              <FieldLabel>{t(($) => $.form.sendNamespace)}</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <Checkbox checked={pc.encodeInputs} onCheckedChange={(v) => setPc({ encodeInputs: v === true })} disabled={disabled} />
              <FieldLabel>{t(($) => $.form.encodeInputs)}</FieldLabel>
            </Field>
            <Field invalid={errors["codec.timeoutMs"] !== undefined}>
              <HintLabel hint={t(($) => $.form.timeoutHint)}>{t(($) => $.form.timeout)}</HintLabel>
              <Input inputMode="numeric" value={pc.timeoutMs === undefined ? "" : String(pc.timeoutMs)} onValueChange={(v) => setPc({ timeoutMs: digits(v) })} placeholder="10000" className="w-field" disabled={disabled} />
              {error("codec.timeoutMs")}
            </Field>
            {client && draft ? (
              <Button appearance="secondary" className="self-start" loading={testing} onClick={() => void testCodec()} disabled={disabled}>
                {t(($) => $.form.testCodec)}
              </Button>
            ) : null}
            {tested === null ? null : "failed" in tested || tested.error ? (
              <Alert intent="danger">
                <AlertTitle>{t(($) => $.form.codecFailed)}</AlertTitle>
                <AlertDescription>{"failed" in tested ? tested.failed : tested.error}</AlertDescription>
              </Alert>
            ) : (
              <Alert intent="success">
                <AlertTitle>{t(($) => $.form.codecAnswered)}</AlertTitle>
                <AlertDescription>
                  {t(($) => $.form.codecResult, { decoded: tested.decoded, sampled: tested.sampled, namespace: tested.namespace, ms: tested.ms, chain: tested.from.length > 0 ? `: ${tested.from.join(", ")} → ${tested.to.join(", ")}` : "" })}
                </AlertDescription>
              </Alert>
            )}
          </div>
        ) : null}
      </FormSection>
      <FormSection title={t(($) => $.form.sectionExternal)} changed={ext.enabled} invalid={wrong("externalStorage") || wrong("codecServer")} summary={ext.bucket.trim()}>
        <Field>
          <HintLabel about={t(($) => $.form.external)} hint={t(($) => $.form.externalHint)}>
            <Checkbox checked={ext.enabled} onCheckedChange={(enabled) => setExt({ enabled: enabled === true })} disabled={disabled} /> {t(($) => $.form.external)}
          </HintLabel>
        </Field>
        {ext.enabled ? (
          <div className="flex flex-col gap-stack-md ps-inline-xl">
            <Field invalid={errors["externalStorage.bucket"] !== undefined}>
              <HintLabel hint={t(($) => $.form.bucketHint)}>{t(($) => $.form.bucket)}</HintLabel>
              <Input value={ext.bucket} onValueChange={(v) => setExt({ bucket: v })} placeholder="temporal-payloads" disabled={disabled} autoComplete="off" spellCheck={false} />
              {error("externalStorage.bucket")}
            </Field>
            <Field invalid={errors["externalStorage.endpoint"] !== undefined}>
              <HintLabel hint={t(($) => $.form.s3EndpointHelp)}>{t(($) => $.form.endpoint)}</HintLabel>
              <Input value={ext.endpoint} onValueChange={(v) => setExt({ endpoint: v })} placeholder="https://s3.<region>.amazonaws.com" disabled={disabled} autoComplete="off" spellCheck={false} />
              {error("externalStorage.endpoint")}
            </Field>
            <Field>
              <FieldLabel>{t(($) => $.form.region)}</FieldLabel>
              <Input value={ext.region} onValueChange={(v) => setExt({ region: v })} placeholder="us-east-1" disabled={disabled} autoComplete="off" spellCheck={false} />
            </Field>
            <Field>
              <HintLabel about={t(($) => $.form.pathStyle)} hint={t(($) => $.form.pathStyleHint)}>
                <Checkbox checked={ext.pathStyle} onCheckedChange={(pathStyle) => setExt({ pathStyle: pathStyle === true })} disabled={disabled} /> {t(($) => $.form.pathStyle)}
              </HintLabel>
            </Field>
            <Field>
              <FieldLabel>{t(($) => $.form.accessKeyId)}</FieldLabel>
              <SecretControl secretKey="s3AccessKeyId" noun={t(($) => $.noun.accessKeyId)} value={str(secrets["s3AccessKeyId"])} onValueChange={(v) => onSecrets({ s3AccessKeyId: v })} disabled={disabled} />
            </Field>
            <Field>
              <HintLabel hint={t(($) => $.form.secretHint)}>{t(($) => $.form.secretAccessKey)}</HintLabel>
              <SecretControl secretKey="s3SecretAccessKey" noun={t(($) => $.noun.secretAccessKey)} value={str(secrets["s3SecretAccessKey"])} onValueChange={(v) => onSecrets({ s3SecretAccessKey: v })} disabled={disabled} />
            </Field>
            <Field>
              <HintLabel hint={t(($) => $.form.sessionTokenHelp)}>{t(($) => $.form.sessionToken)}</HintLabel>
              <SecretControl secretKey="s3SessionToken" noun={t(($) => $.noun.sessionToken)} value={str(secrets["s3SessionToken"])} onValueChange={(v) => onSecrets({ s3SessionToken: v })} disabled={disabled} />
            </Field>
            <Field>
              <FieldLabel>{t(($) => $.form.readBuckets)}</FieldLabel>
              <Input value={ext.readBuckets} onValueChange={(v) => setExt({ readBuckets: v })} placeholder={t(($) => $.form.none)} disabled={disabled} autoComplete="off" spellCheck={false} />
              <FieldDescription>{t(($) => $.form.readBucketsHelp)}</FieldDescription>
            </Field>
            <Field>
              <HintLabel hint={t(($) => $.form.s3CaHelp)}>{t(($) => $.form.caPem)}</HintLabel>
              <Textarea value={ext.caPem} onValueChange={(v) => setExt({ caPem: v })} rows={3} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            </Field>
            <Field invalid={errors["externalStorage.thresholdBytes"] !== undefined}>
              <HintLabel hint={t(($) => $.form.thresholdHint)}>{t(($) => $.form.threshold)}</HintLabel>
              <Input
                inputMode="numeric"
                value={ext.thresholdBytes === undefined ? "" : String(ext.thresholdBytes)}
                onValueChange={(v) => setExt({ thresholdBytes: digits(v) })}
                placeholder={String(DEFAULT_THRESHOLD_BYTES)}
                className="w-field"
                disabled={disabled}
              />
              {error("externalStorage.thresholdBytes")}
            </Field>
            <Field invalid={errors["codecServer"] !== undefined}>
              <HintLabel about={t(($) => $.form.serve)} hint={t(($) => $.form.serveHint)}>
                <Checkbox checked={codec.enabled} onCheckedChange={(enabled) => setCodec({ enabled: enabled === true })} disabled={disabled} /> {t(($) => $.form.serve)}
              </HintLabel>
              {error("codecServer")}
            </Field>
            {codec.enabled ? (
              <div className="flex flex-col gap-stack-md ps-inline-xl">
                <Field invalid={errors["codecServer.allowedOrigins"] !== undefined}>
                  <HintLabel hint={t(($) => $.form.originsHint)}>{t(($) => $.form.origins)}</HintLabel>
                  <Input value={codec.allowedOrigins} onValueChange={(v) => setCodec({ allowedOrigins: v })} placeholder={DEFAULT_CODEC_ORIGINS} disabled={disabled} autoComplete="off" spellCheck={false} />
                  {error("codecServer.allowedOrigins")}
                </Field>
                <Field>
                  <HintLabel about={t(($) => $.form.anonymous)} hint={t(($) => $.form.anonymousHint)}>
                    <Checkbox checked={codec.allowAnonymous} onCheckedChange={(allowAnonymous) => setCodec({ allowAnonymous: allowAnonymous === true })} disabled={disabled} /> {t(($) => $.form.anonymous)}
                  </HintLabel>
                </Field>
                {endpoint && loopbackEndpoint ? (
                  <div aria-label={t(($) => $.form.endpointLabel)} className="flex flex-col gap-stack-xs rounded-md bg-inset p-inset-sm text-caption-1 text-fg-muted">
                    <span className="flex items-center gap-inline-xs">
                      <span className="text-caption-1-strong text-fg">{WEB_UI}</span> {t(($) => $.form.webUiPath)} <span className="min-w-0 truncate font-mono text-fg">{endpoint}</span>
                      <CopyButton value={endpoint} what={t(($) => $.noun.codecEndpoint)} />
                    </span>
                    <span className="flex items-center gap-inline-xs">
                      <span className="text-caption-1-strong text-fg">{CLI}</span> <span className="min-w-0 truncate font-mono text-fg">{showCommand(namespace, loopbackEndpoint)}</span>
                      <CopyButton value={showCommand(namespace, loopbackEndpoint)} what={t(($) => $.noun.command)} />
                      <InfoHint label={t(($) => $.form.aboutCli)}>
                        {t(($) => $.form.cliHelp)}
                      </InfoHint>
                    </span>
                  </div>
                ) : (
                  <p className="text-caption-1 text-fg-muted">{t(($) => $.form.afterSave)}</p>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </FormSection>
    </>
  );
}
