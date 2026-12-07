// The Temporal connection form (Mightyconsole spec §9.1): address, namespace, TLS and mTLS, an API
// key, the workflow list's page size, External Storage on S3 (TSK-103). The profile's name and
// colour are the shell's.
import { SecretControl } from "@/app/secret-control";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/app/page";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { TemporalTestCodecOutput } from "@/gen/api";
import { testDraft } from "@/profiles/server";
import { readRouterConfig } from "@/app/router";
import type { ConnectionFormProps } from "../types";
import { DEFAULT_ADDRESS, DEFAULT_CODEC_ORIGINS, payloadCodecOf, profile, DEFAULT_NAMESPACE, DEFAULT_PAGE_SIZE, DEFAULT_THRESHOLD_BYTES, codecEndpointOf, codecServerOf, externalStorageOf, tlsOf } from "./profile";
import { HintLabel } from "@/app/form-parts";
import { InfoHint } from "@/components/ui/info-hint";

// Examples and names that are not translated: a PEM header, a namespace and its URL, the CLI.
const PEM_CERTIFICATE = "-----BEGIN CERTIFICATE-----";
const NAMESPACE_ENDPOINT_EXAMPLE = "payments https://codec-payments.internal:8888";
const WEB_UI = "Web UI";
const CLI = "CLI";
const showCommand = (namespace: string, endpoint: string): string => `temporal workflow show -n ${namespace} -w ID --codec-endpoint ${endpoint}`;

const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function ConnectionForm({ fields, secrets, errors, onFields, onSecrets, disabled, profileId, client, draft }: ConnectionFormProps) {
  const { t } = useTranslation("temporal");
  const pc = payloadCodecOf(fields);
  const setPc = (patch: Partial<typeof pc>) => onFields({ codec: { ...pc, ...patch } });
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
  const setExt = (patch: Partial<typeof ext>) => onFields({ externalStorage: { ...ext, ...patch } });
  const codec = codecServerOf(fields);
  const setCodec = (patch: Partial<typeof codec>) => onFields({ codecServer: { ...codec, ...patch } });
  const endpoint = profileId ? codecEndpointOf(window.location.origin + readRouterConfig().basePath, profileId) : null;
  const loopbackEndpoint = profileId ? codecEndpointOf("http://127.0.0.1:7444", profileId) : null;
  const namespace = str(fields["namespace"]).trim() || DEFAULT_NAMESPACE;
  return (
    <>
      <Field invalid={errors["address"] !== undefined}>
        <HintLabel hint={t(($) => $.form.addressHint)}>{t(($) => $.form.address)}</HintLabel>
        <Input value={str(fields["address"])} onValueChange={(v) => onFields({ address: v })} placeholder={DEFAULT_ADDRESS} disabled={disabled} autoComplete="off" spellCheck={false} />
        <FieldDescription>{t(($) => $.form.addressHelp)}</FieldDescription>
        {errors["address"] ? <FieldError match>{errors["address"]}</FieldError> : null}
      </Field>
      <Field invalid={errors["namespace"] !== undefined}>
        <HintLabel hint={t(($) => $.form.namespaceHint)}>{t(($) => $.form.namespace)}</HintLabel>
        <Input value={str(fields["namespace"])} onValueChange={(v) => onFields({ namespace: v })} placeholder={DEFAULT_NAMESPACE} disabled={disabled} autoComplete="off" spellCheck={false} />
        <FieldDescription>{t(($) => $.form.namespaceHelp)}</FieldDescription>
        {errors["namespace"] ? <FieldError match>{errors["namespace"]}</FieldError> : null}
      </Field>
      <Field invalid={errors["pageSize"] !== undefined}>
        <FieldLabel>{t(($) => $.form.pageSize)}</FieldLabel>
        <Input
          inputMode="numeric"
          value={typeof pageSize === "number" ? String(pageSize) : str(pageSize)}
          onValueChange={(v) => onFields({ pageSize: /^\d+$/.test(v.trim()) ? Number(v.trim()) : v })}
          placeholder={String(DEFAULT_PAGE_SIZE)}
          disabled={disabled}
        />
        {errors["pageSize"] ? <FieldError match>{errors["pageSize"]}</FieldError> : null}
      </Field>
      <Field invalid={errors["tls"] !== undefined}>
        <HintLabel about={t(($) => $.form.useTls)} hint={t(($) => $.form.tlsHint)}>
          <Switch checked={tls.enabled} onCheckedChange={(enabled) => setTls({ enabled })} disabled={disabled} /> {t(($) => $.form.useTls)}
        </HintLabel>
        <FieldDescription>{t(($) => $.form.tlsHelp)}</FieldDescription>
        {errors["tls"] ? <FieldError match>{errors["tls"]}</FieldError> : null}
      </Field>
      {tls.enabled ? (
        <>
          <Field>
            <FieldLabel>{t(($) => $.form.caPem)}</FieldLabel>
            <Textarea value={tls.caPem ?? ""} onValueChange={(v) => setTls({ caPem: v })} rows={4} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            <FieldDescription>{t(($) => $.form.caHelp)}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.form.clientCert)}</FieldLabel>
            <Textarea value={tls.clientCertPem ?? ""} onValueChange={(v) => setTls({ clientCertPem: v })} rows={4} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            <FieldDescription>{t(($) => $.form.clientCertHelp)}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.form.clientKey)}</FieldLabel>
            <SecretControl secretKey="clientKeyPem" noun={t(($) => $.noun.privateKey)} multiline rows={4} value={str(secrets["clientKeyPem"])} onValueChange={(v) => onSecrets({ clientKeyPem: v })} disabled={disabled} />
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.form.serverName)}</FieldLabel>
            <Input value={tls.serverName ?? ""} onValueChange={(v) => setTls({ serverName: v })} placeholder={t(($) => $.form.serverNamePlaceholder)} disabled={disabled} autoComplete="off" spellCheck={false} />
            <FieldDescription>{t(($) => $.form.serverNameHelp)}</FieldDescription>
          </Field>
        </>
      ) : null}
      <Field>
        <FieldLabel>{t(($) => $.form.apiKey)}</FieldLabel>
        <SecretControl secretKey="apiKey" noun={t(($) => $.noun.apiKey)} value={str(secrets["apiKey"])} onValueChange={(v) => onSecrets({ apiKey: v })} disabled={disabled} />
        <FieldDescription>{t(($) => $.form.apiKeyHelp)}</FieldDescription>
      </Field>
      <Field>
        <HintLabel hint={t(($) => $.form.codecHint)}>{t(($) => $.form.codec)}</HintLabel>
        <RadioGroup aria-label={t(($) => $.form.codec)} value={pc.enabled ? "server" : "none"} onValueChange={(v) => setPc({ enabled: v === "server" })} className="flex-row gap-inline-xl" disabled={disabled}>
          <label className="flex items-center gap-inline-md text-body-1">
            <RadioGroupItem value="none" /> {t(($) => $.form.codecNone)}
          </label>
          <label className="flex items-center gap-inline-md text-body-1">
            <RadioGroupItem value="server" /> {t(($) => $.form.codecServer)}
          </label>
        </RadioGroup>
      </Field>
      {pc.enabled ? (
        <>
          <Field invalid={errors["codec.endpoint"] !== undefined}>
            <HintLabel hint={t(($) => $.form.codecEndpointHint)}>{t(($) => $.form.endpoint)}</HintLabel>
            <Input value={pc.endpoint} onValueChange={(v) => setPc({ endpoint: v })} placeholder="https://codec.internal:8888" disabled={disabled} autoComplete="off" spellCheck={false} />
            {errors["codec.endpoint"] ? <FieldError match>{errors["codec.endpoint"]}</FieldError> : null}
          </Field>
          <div className="grid grid-cols-2 gap-x-inline-xl gap-y-stack-md">
            <Field>
              <FieldLabel>{t(($) => $.form.authorization)}</FieldLabel>
              <SecretControl secretKey="codecAuthorization" noun={t(($) => $.noun.authorization)} value={str(secrets["codecAuthorization"])} onValueChange={(v) => onSecrets({ codecAuthorization: v })} placeholder="Bearer …" disabled={disabled} />
              <FieldDescription>{t(($) => $.form.authorizationHelp)}</FieldDescription>
            </Field>
            <Field invalid={errors["codec.caPem"] !== undefined}>
              <FieldLabel>{t(($) => $.form.caPem)}</FieldLabel>
              <Textarea value={pc.caPem} onValueChange={(v) => setPc({ caPem: v })} rows={2} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
              <FieldDescription>{t(($) => $.form.codecCaHelp)}</FieldDescription>
              {errors["codec.caPem"] ? <FieldError match>{errors["codec.caPem"]}</FieldError> : null}
            </Field>
          </div>
          <Field invalid={errors["codec.namespaces"] !== undefined}>
            <FieldLabel>{t(($) => $.form.perNamespace)}</FieldLabel>
            <Textarea value={pc.namespaces} onValueChange={(v) => setPc({ namespaces: v })} rows={2} spellCheck={false} placeholder={NAMESPACE_ENDPOINT_EXAMPLE} disabled={disabled} />
            <FieldDescription>{t(($) => $.form.perNamespaceHelp)}</FieldDescription>
            {errors["codec.namespaces"] ? <FieldError match>{errors["codec.namespaces"]}</FieldError> : null}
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
            <Input inputMode="numeric" value={pc.timeoutMs === undefined ? "" : String(pc.timeoutMs)} onValueChange={(v) => setPc({ timeoutMs: /^\d+$/.test(v.trim()) ? Number(v.trim()) : undefined })} placeholder="10000" disabled={disabled} />
            <FieldDescription>{t(($) => $.form.timeoutHelp)}</FieldDescription>
            {errors["codec.timeoutMs"] ? <FieldError match>{errors["codec.timeoutMs"]}</FieldError> : null}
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
        </>
      ) : null}
      <Field>
        <HintLabel about={t(($) => $.form.external)} hint={t(($) => $.form.externalHint)}>
          <Switch checked={ext.enabled} onCheckedChange={(enabled) => setExt({ enabled })} disabled={disabled} /> {t(($) => $.form.external)}
        </HintLabel>
        <FieldDescription>{t(($) => $.form.externalHelp)}</FieldDescription>
      </Field>
      {ext.enabled ? (
        <>
          <Field invalid={errors["externalStorage.bucket"] !== undefined}>
            <HintLabel hint={t(($) => $.form.bucketHint)}>{t(($) => $.form.bucket)}</HintLabel>
            <Input value={ext.bucket} onValueChange={(v) => setExt({ bucket: v })} placeholder="temporal-payloads" disabled={disabled} autoComplete="off" spellCheck={false} />
            <FieldDescription>{t(($) => $.form.bucketHelp)}</FieldDescription>
            {errors["externalStorage.bucket"] ? <FieldError match>{errors["externalStorage.bucket"]}</FieldError> : null}
          </Field>
          <Field invalid={errors["externalStorage.endpoint"] !== undefined}>
            <FieldLabel>{t(($) => $.form.endpoint)}</FieldLabel>
            <Input value={ext.endpoint} onValueChange={(v) => setExt({ endpoint: v })} placeholder="https://s3.<region>.amazonaws.com" disabled={disabled} autoComplete="off" spellCheck={false} />
            <FieldDescription>{t(($) => $.form.s3EndpointHelp)}</FieldDescription>
            {errors["externalStorage.endpoint"] ? <FieldError match>{errors["externalStorage.endpoint"]}</FieldError> : null}
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.form.region)}</FieldLabel>
            <Input value={ext.region} onValueChange={(v) => setExt({ region: v })} placeholder="us-east-1" disabled={disabled} autoComplete="off" spellCheck={false} />
          </Field>
          <Field>
            <HintLabel about={t(($) => $.form.pathStyle)} hint={t(($) => $.form.pathStyleHint)}>
              <Switch checked={ext.pathStyle} onCheckedChange={(pathStyle) => setExt({ pathStyle })} disabled={disabled} /> {t(($) => $.form.pathStyle)}
            </HintLabel>
            <FieldDescription>{t(($) => $.form.pathStyleHelp)}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.form.accessKeyId)}</FieldLabel>
            <SecretControl secretKey="s3AccessKeyId" noun={t(($) => $.noun.accessKeyId)} value={str(secrets["s3AccessKeyId"])} onValueChange={(v) => onSecrets({ s3AccessKeyId: v })} disabled={disabled} />
          </Field>
          <Field>
            <HintLabel hint={t(($) => $.form.secretHint)}>{t(($) => $.form.secretAccessKey)}</HintLabel>
            <SecretControl secretKey="s3SecretAccessKey" noun={t(($) => $.noun.secretAccessKey)} value={str(secrets["s3SecretAccessKey"])} onValueChange={(v) => onSecrets({ s3SecretAccessKey: v })} disabled={disabled} />
            <FieldDescription>{t(($) => $.form.secretHelp)}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.form.sessionToken)}</FieldLabel>
            <SecretControl secretKey="s3SessionToken" noun={t(($) => $.noun.sessionToken)} value={str(secrets["s3SessionToken"])} onValueChange={(v) => onSecrets({ s3SessionToken: v })} disabled={disabled} />
            <FieldDescription>{t(($) => $.form.sessionTokenHelp)}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.form.readBuckets)}</FieldLabel>
            <Input value={ext.readBuckets} onValueChange={(v) => setExt({ readBuckets: v })} placeholder={t(($) => $.form.none)} disabled={disabled} autoComplete="off" spellCheck={false} />
            <FieldDescription>{t(($) => $.form.readBucketsHelp)}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.form.caPem)}</FieldLabel>
            <Textarea value={ext.caPem} onValueChange={(v) => setExt({ caPem: v })} rows={3} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            <FieldDescription>{t(($) => $.form.s3CaHelp)}</FieldDescription>
          </Field>
          <Field invalid={errors["externalStorage.thresholdBytes"] !== undefined}>
            <HintLabel hint={t(($) => $.form.thresholdHint)}>{t(($) => $.form.threshold)}</HintLabel>
            <Input
              inputMode="numeric"
              value={ext.thresholdBytes === undefined ? "" : String(ext.thresholdBytes)}
              onValueChange={(v) => setExt(/^\d+$/.test(v.trim()) ? { thresholdBytes: Number(v.trim()) } : { thresholdBytes: undefined })}
              placeholder={String(DEFAULT_THRESHOLD_BYTES)}
              disabled={disabled}
            />
            {errors["externalStorage.thresholdBytes"] ? <FieldError match>{errors["externalStorage.thresholdBytes"]}</FieldError> : null}
          </Field>
          <Field invalid={errors["codecServer"] !== undefined}>
            <HintLabel about={t(($) => $.form.serve)} hint={t(($) => $.form.serveHint)}>
              <Switch checked={codec.enabled} onCheckedChange={(enabled) => setCodec({ enabled })} disabled={disabled} /> {t(($) => $.form.serve)}
            </HintLabel>
            <FieldDescription>{t(($) => $.form.serveHelp)}</FieldDescription>
            {errors["codecServer"] ? <FieldError match>{errors["codecServer"]}</FieldError> : null}
          </Field>
          {codec.enabled ? (
            <>
              <Field invalid={errors["codecServer.allowedOrigins"] !== undefined}>
                <HintLabel hint={t(($) => $.form.originsHint)}>{t(($) => $.form.origins)}</HintLabel>
                <Input value={codec.allowedOrigins} onValueChange={(v) => setCodec({ allowedOrigins: v })} placeholder={DEFAULT_CODEC_ORIGINS} disabled={disabled} autoComplete="off" spellCheck={false} />
                <FieldDescription>{t(($) => $.form.originsHelp)}</FieldDescription>
                {errors["codecServer.allowedOrigins"] ? <FieldError match>{errors["codecServer.allowedOrigins"]}</FieldError> : null}
              </Field>
              <Field>
                <HintLabel about={t(($) => $.form.anonymous)} hint={t(($) => $.form.anonymousHint)}>
                  <Switch checked={codec.allowAnonymous} onCheckedChange={(allowAnonymous) => setCodec({ allowAnonymous })} disabled={disabled} /> {t(($) => $.form.anonymous)}
                </HintLabel>
                <FieldDescription>{t(($) => $.form.anonymousHelp)}</FieldDescription>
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
            </>
          ) : null}
        </>
      ) : null}
    </>
  );
}
