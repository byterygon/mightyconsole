// The API's connection form (DOC-30 §3.2, §3.7, §3.14; mockup a-found, a-envs, a-defs,
// a-nothing, a-plain, a-edit): the Swagger UI or spec link and its credential, what Test found
// behind it (the spec, the definitions to pick from, or what was tried), the environments (name,
// base URL, colour, protected, shared variables), the API's own credentials per scheme and
// environment (write-only), TLS and "On this server's machine". Owner and Reached from are the
// sheet's. Editing a target field says how many people keep their own data on the API
// (`api.people`, OQ 51) before the save removes the secrets bound to it (§3.9.2).
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Fold, FormSection, HintLabel } from "@/app/form-parts";
import { SecretControl } from "@/app/secret-control";
import { useHostAccess } from "@/app/network/useHopTree";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectItem } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ApiFoundVia, ApiTestOutput, ApiTriedReason } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { Add, Delete } from "@/lib/icons";
import type { ConnectionFormProps } from "../types";
import { ExtraSchemesFold } from "./ExtraSchemesFold";
import { SetupFold } from "./SetupFold";
import { SharedVariables } from "./SharedVariables";
import { type DocumentCredential, ENV_COLORS, ENV_TEXT, type Environment, PARTS, type SpecCredential, credentialFields, environmentId, environmentsOf, envColor, extraSchemesOf, partSecret, schemaCredentialOf, schemeSecret, sharedOf, specOf, storedSchemes, withTls } from "./profile";
import { fromRows, valueRows } from "./variables";

const PEM_CERTIFICATE = "-----BEGIN CERTIFICATE-----";
const str = (v: unknown) => (typeof v === "string" ? v : "");
const object = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** What a Test answered, when the sheet's Test was an API's. */
export function testOutput(tested: unknown): ApiTestOutput | null {
  const o = object(tested);
  return Array.isArray(o["tried"]) && Array.isArray(o["environments"]) ? (tested as ApiTestOutput) : null;
}

/** The fields whose change removes the secrets bound to them (§3.9.2): the link, the environments' addresses, how the schemas are asked for, TLS, the machine mark and the extra schemes' settings (OQ 66). */
function targetOf(fields: Record<string, unknown>): string {
  const spec = specOf(fields);
  return JSON.stringify([spec?.link ?? "", spec?.credential ?? "", schemaCredentialOf(fields), environmentsOf(fields).map((e) => [e.id, e.baseUrl, e.graphqlUrl ?? "", e.subscriptionUrl ?? "", e.grpcUrl ?? ""].map((v) => v.trim())), fields["tls"] ?? null, fields["onServerHost"] === true, fields["extraSchemes"] ?? null]);
}

export function ConnectionForm({ fields, secrets, storedSecrets, errors, onFields, onSecrets, disabled, client, profileId, tested }: ConnectionFormProps) {
  const { t } = useTranslation("api");
  const hostAccess = useHostAccess();
  const spec = specOf(fields);
  const link = spec?.link ?? "";
  const envs = environmentsOf(fields);
  const tls = object(fields["tls"]);
  const out = testOutput(tested);
  const found = out?.spec;

  const setSpec = (patch: Partial<NonNullable<typeof spec>>) => {
    const next = { ...(spec ?? { link: "", credential: "none" as SpecCredential }), ...patch };
    // An empty link is a plain HTTP API (§3.1); a credential's own fields go only with it.
    if (next.link === "") return onFields({ spec: null });
    const kept: Record<string, unknown> = { link: next.link, ...credentialFields(next) };
    if (next.definition) kept["definition"] = next.definition;
    onFields({ spec: kept });
  };
  const setEnvs = (next: Environment[]) => onFields({ environments: next });
  const setEnv = (n: number, patch: Partial<Environment>) => setEnvs(envs.map((e, i) => (i === n ? { ...e, ...patch } : e)));
  const addEnv = (name: string, baseUrl = "") => setEnvs([...envs, { id: environmentId(name, envs.map((e) => e.id)), name, baseUrl }]);
  const setTls = (patch: Record<string, string>) => {
    onFields({ tls: withTls(tls, patch) });
  };

  // The servers a Test found become the environments of a new API (proposed, then the editors' own).
  const proposed = useRef<string | null>(null);
  useEffect(() => {
    if (!found || envs.length > 0 || proposed.current === found.url) return;
    proposed.current = found.url;
    const taken: string[] = [];
    const next = found.servers.map((s) => {
      const name = s.description?.trim() || hostName(s.url);
      const id = environmentId(name, taken);
      taken.push(id);
      return { id, name, baseUrl: s.url };
    });
    if (next.length > 0) setEnvs(next);
    // Only when a new spec is found: the person's own edits are never replaced.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found]);
  const unused = found ? found.servers.filter((s) => !envs.some((e) => e.baseUrl.trim() === s.url)) : [];

  // Editing: how many people keep their own data, once a target field changes (OQ 51).
  const initial = useRef(targetOf(fields));
  const targetChanged = profileId !== undefined && targetOf(fields) !== initial.current;
  const [people, setPeople] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    if (!targetChanged || !client || !profileId || people !== undefined) return;
    let live = true;
    client.api.people({ profileId }).then(
      (o) => live && setPeople(o.people),
      // Not an editor of it: the rule is said without a number.
      () => live && setPeople(null),
    );
    return () => {
      live = false;
    };
  }, [targetChanged, client, profileId, people]);

  const extra = extraSchemesOf(fields);
  const everyShared = sharedOf(fields);
  const extraNames = new Set(extra.map((x) => x.name));
  const allSchemes = useMemo(() => [...new Set([...(found?.schemes.map((s) => s.name) ?? []), ...storedSchemes(storedSecrets)])], [found, storedSecrets]);
  const schemes = allSchemes.filter((s) => !extraNames.has(s));
  const kinds = new Map(found?.schemes.map((s) => [s.name, s.kind]) ?? []);
  const plainHttp = envs.some((e) => e.baseUrl.trim().toLowerCase().startsWith("http://"));
  const given = (key: string) => str(secrets[key]) !== "" || storedSecrets.has(key);
  // A stored or typed credential opens its section: the field shows it is set (guidelines §4.2).
  const credentialsGiven = envs.some((e) => schemes.some((s) => given(schemeSecret(e.id, s))) || extra.some((x) => PARTS[x.type].some(({ part }) => given(partSecret(e.id, x.name, part)))));

  const schemaCredential = schemaCredentialOf(fields);
  /** One of the other addresses of the environment `n`. */
  const address = (n: number, e: Environment, field: "graphqlUrl" | "subscriptionUrl" | "grpcUrl", label: string, placeholder: string, hint?: string) => (
    <Field invalid={errors[`environments.${n}.${field}`] !== undefined}>
      {hint ? <HintLabel hint={hint}>{label}</HintLabel> : <FieldLabel>{label}</FieldLabel>}
      <Input className="font-mono" value={e[field] ?? ""} onValueChange={(url) => setEnv(n, { [field]: url })} placeholder={placeholder} disabled={disabled} />
      {errors[`environments.${n}.${field}`] ? <FieldError match>{errors[`environments.${n}.${field}`]}</FieldError> : null}
    </Field>
  );

  return (
    <>
      <Field invalid={errors["spec.link"] !== undefined}>
        <HintLabel hint={t(($) => $.form.linkHint)}>{t(($) => $.form.link)}</HintLabel>
        <Input className="font-mono" value={link} onValueChange={(v) => setSpec({ link: v, definition: "" })} placeholder="https://payments.example/swagger-ui/index.html" disabled={disabled} />
        {errors["spec.link"] ? <FieldError match>{errors["spec.link"]}</FieldError> : null}
      </Field>

      {spec ? <CredentialFields at="spec" label={t(($) => $.form.credential)} hint={t(($) => $.form.credentialLine)} given={spec} onGiven={setSpec} errors={errors} secrets={secrets} onSecrets={onSecrets} disabled={disabled} /> : null}

      {out && spec ? <Discovery out={out} definition={spec.definition ?? ""} onDefinition={(definition) => setSpec({ definition })} onPlain={() => onFields({ spec: null })} disabled={disabled} /> : null}

      <Field invalid={errors["environments"] !== undefined}>
        <HintLabel hint={t(($) => $.form.environmentsHint)}>{t(($) => $.form.environments)}</HintLabel>
        <ul className="flex flex-col gap-stack-md" aria-label={t(($) => $.form.environments)}>
          {envs.map((e, n) => {
            const check = out?.environments.find((c) => c.id === e.id);
            return (
              <li key={n} className="flex flex-col gap-stack-xs rounded-md border border-border-subtle p-inline-md" data-environment={e.id}>
                <div className="flex items-start gap-inline-sm">
                  <Field className="w-field" invalid={errors[`environments.${n}.name`] !== undefined}>
                    <Input aria-label={t(($) => $.form.envName)} value={e.name} onValueChange={(name) => setEnv(n, { name })} disabled={disabled} />
                    {errors[`environments.${n}.name`] ? <FieldError match>{errors[`environments.${n}.name`]}</FieldError> : null}
                  </Field>
                  <Field className="min-w-0 flex-1" invalid={errors[`environments.${n}.baseUrl`] !== undefined}>
                    <Input aria-label={t(($) => $.form.baseUrl, { name: e.name })} className="font-mono" value={e.baseUrl} onValueChange={(baseUrl) => setEnv(n, { baseUrl })} placeholder="https://api.example/v1" disabled={disabled} />
                    {errors[`environments.${n}.baseUrl`] ? <FieldError match>{errors[`environments.${n}.baseUrl`]}</FieldError> : null}
                  </Field>
                </div>
                <div className="flex flex-wrap items-center gap-inline-sm">
                  <Select aria-label={t(($) => $.form.colour, { name: e.name })} className="w-field" items={ENV_COLORS.map((c) => ({ value: c, label: t(($) => $.colour[c]) }))} value={envColor(e)} onValueChange={(v) => setEnv(n, { color: String(v) })} disabled={disabled}>
                    {ENV_COLORS.map((c) => (
                      <SelectItem key={c} value={c}>
                        <span className="flex items-center gap-inline-xs">
                          <span aria-hidden="true" className={ENV_TEXT[c]}>●</span>
                          {t(($) => $.colour[c])}
                        </span>
                      </SelectItem>
                    ))}
                  </Select>
                  <label className="flex h-control-md items-center gap-inline-sm text-body-1">
                    <Checkbox checked={e.protected === true} onCheckedChange={(on) => setEnv(n, { protected: on === true })} disabled={disabled} /> {t(($) => $.form.protected)}
                  </label>
                  <IconButton aria-label={t(($) => $.form.removeEnv, { name: e.name })} appearance="subtle" onClick={() => setEnvs(envs.filter((_, i) => i !== n))} disabled={disabled}>
                    <Icon icon={Delete} />
                  </IconButton>
                </div>
                {check ? (
                  <span className={check.error ? "text-caption-1 text-danger-fg" : "text-caption-1 text-fg-muted"}>{check.error ? t(($) => $.form.envFailed, { error: check.error }) : t(($) => $.form.envAnswered, { status: check.status ?? 0 })}</span>
                ) : null}
                {envs.length > 1 || e.base ? (
                  <Field invalid={errors[`environments.${n}.base`] !== undefined}>
                    <HintLabel hint={t(($) => $.form.baseHint)}>{t(($) => $.form.base)}</HintLabel>
                    <Select
                      className="w-field"
                      items={[{ value: "", label: t(($) => $.form.baseNone) }, ...envs.filter((o) => o.id !== e.id).map((o) => ({ value: o.id, label: o.name }))]}
                      value={e.base ?? ""}
                      onValueChange={(v) => {
                        const { base: _base, ...rest } = e;
                        setEnvs(envs.map((o, i) => (i === n ? (v ? { ...rest, base: String(v) } : rest) : o)));
                      }}
                      disabled={disabled}
                    >
                      <SelectItem value="">{t(($) => $.form.baseNone)}</SelectItem>
                      {envs
                        .filter((o) => o.id !== e.id)
                        .map((o) => (
                          <SelectItem key={o.id} value={o.id}>
                            {o.name}
                          </SelectItem>
                        ))}
                    </Select>
                    {errors[`environments.${n}.base`] ? <FieldError match>{errors[`environments.${n}.base`]}</FieldError> : null}
                  </Field>
                ) : null}
                <FormSection title="GraphQL" changed={Boolean(e.graphqlUrl || e.subscriptionUrl)} summary={(e.graphqlUrl || e.subscriptionUrl)?.trim()} invalid={errors[`environments.${n}.graphqlUrl`] !== undefined || errors[`environments.${n}.subscriptionUrl`] !== undefined}>
                  {address(n, e, "graphqlUrl", t(($) => $.form.graphqlUrl), t(($) => $.form.graphqlUrlNone), t(($) => $.form.graphqlUrlHint))}
                  {address(n, e, "subscriptionUrl", t(($) => $.form.subscriptionUrl), t(($) => $.form.subscriptionUrlNone))}
                </FormSection>
                <FormSection title="gRPC" changed={Boolean(e.grpcUrl)} summary={e.grpcUrl?.trim()} invalid={errors[`environments.${n}.grpcUrl`] !== undefined}>
                  {address(n, e, "grpcUrl", t(($) => $.form.grpcUrl), t(($) => $.form.grpcUrlLine))}
                </FormSection>
                <Fold title={t(($) => $.form.shared)} value={t(($) => $.form.sharedCount, { count: Object.keys(e.variables ?? {}).length })}>
                  <p className="text-caption-1 text-fg-muted">{t(($) => $.form.sharedLine)}</p>
                  <SharedVariables env={e} envs={envs} onChange={(variables) => setEnv(n, { variables })} disabled={disabled === true} />
                </Fold>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap gap-inline-sm">
          <Button appearance="subtle" size="small" onClick={() => addEnv(envs.length === 0 ? "default" : t(($) => $.form.newEnv))} disabled={disabled}>
            <Icon icon={Add} /> {t(($) => $.form.addEnv)}
          </Button>
          {envs.length > 0
            ? unused.map((s) => (
                <Button key={s.url} appearance="subtle" size="small" onClick={() => addEnv(s.description?.trim() || hostName(s.url), s.url)} disabled={disabled}>
                  <Icon icon={Add} /> {t(($) => $.form.addServer, { url: s.url })}
                </Button>
              ))
            : null}
        </div>
        {errors["environments"] ? <FieldError match>{errors["environments"]}</FieldError> : null}
      </Field>

      {schemaCredential.credential !== "none" || envs.some((e) => e.graphqlUrl || e.grpcUrl) ? (
        <CredentialFields at="schema" label={t(($) => $.form.schemaCredential)} hint={t(($) => $.form.schemaCredentialHint)} given={schemaCredential} onGiven={(patch) => onFields({ schema: credentialFields({ ...schemaCredential, ...patch }) })} errors={errors} secrets={secrets} onSecrets={onSecrets} disabled={disabled} />
      ) : null}

      {plainHttp ? (
        <Alert intent="warning">
          <AlertTitle>{t(($) => $.form.unencrypted)}</AlertTitle>
          <AlertDescription>{t(($) => $.form.unencryptedLine)}</AlertDescription>
        </Alert>
      ) : null}

      {targetChanged ? (
        <Alert intent="warning" data-testid="people-affected">
          <AlertTitle>{t(($) => $.form.removedTitle)}</AlertTitle>
          <AlertDescription>{typeof people === "number" ? t(($) => $.form.removedPeople, { count: people }) : t(($) => $.form.removedRule)}</AlertDescription>
        </Alert>
      ) : null}

      <FormSection title={t(($) => $.form.everyShared)} changed={Object.keys(everyShared).length > 0} summary={Object.keys(everyShared).join(", ")} invalid={errors["variables"] !== undefined}>
        <p className="text-caption-1 text-fg-muted">{t(($) => $.form.everySharedLine)}</p>
        <KeyValueEditor aria-label={t(($) => $.form.everyShared)} size="small" keyLabel={t(($) => $.form.variable)} valueLabel={t(($) => $.form.value)} addLabel={t(($) => $.form.addVariable)} value={valueRows(everyShared)} onChange={(rows) => onFields({ variables: fromRows(everyShared, rows) })} readOnly={disabled} />
      </FormSection>

      <ExtraSchemesFold fields={fields} errors={errors} onFields={onFields} disabled={disabled} />
      <SetupFold fields={fields} errors={errors} onFields={onFields} disabled={disabled} />

      <FormSection title={t(($) => $.form.credentials)} changed={credentialsGiven} summary={[...schemes, ...extra.map((x) => x.name)].join(", ")}>
        <p className="text-caption-1 text-fg-muted">{t(($) => $.form.credentialsLine)}</p>
        {schemes.length + extra.length === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.form.schemesAfterTest)}</p> : null}
        {schemes.map((scheme) => (
          <Field key={scheme}>
            <FieldLabel>
              <span className="font-mono">{scheme}</span>
              {kinds.get(scheme) ? <span className="ms-inline-sm text-caption-1 text-fg-muted">{kinds.get(scheme)}</span> : null}
            </FieldLabel>
            {envs.map((e) => (
              <div key={e.id} className="flex flex-col gap-stack-xs">
                <span className="text-caption-1-strong text-fg-muted">{e.name}</span>
                <SecretControl secretKey={schemeSecret(e.id, scheme)} noun={t(($) => $.form.schemeNoun, { scheme, env: e.name })} value={str(secrets[schemeSecret(e.id, scheme)])} onValueChange={(v) => onSecrets({ [schemeSecret(e.id, scheme)]: v })} disabled={disabled} />
              </div>
            ))}
          </Field>
        ))}
        {extra.map((x) => (
          <Field key={`extra-${x.name}`} data-credential={x.name}>
            <FieldLabel>
              <span className="font-mono">{x.name}</span>
              <span className="ms-inline-sm text-caption-1 text-fg-muted">{t(($) => $.extra.types[x.type])}</span>
            </FieldLabel>
            {envs.map((e) => (
              <div key={e.id} className="flex flex-col gap-stack-xs">
                <span className="text-caption-1-strong text-fg-muted">{e.name}</span>
                {PARTS[x.type].map(({ part, optional, multiline }) => {
                  const key = partSecret(e.id, x.name, part);
                  const name = optional ? t(($) => $.extra.partOptional, { part: t(($) => $.extra.parts[part]) }) : t(($) => $.extra.parts[part]);
                  return (
                    <div key={part} className="flex flex-col gap-stack-xs ps-inset-md">
                      <span className="text-caption-1 text-fg-muted">{name}</span>
                      <SecretControl
                        secretKey={key}
                        noun={t(($) => $.extra.partNoun, { part: name, scheme: x.name, env: e.name })}
                        multiline={multiline === true}
                        value={str(secrets[key])}
                        onValueChange={(v) => onSecrets({ [key]: v })}
                        disabled={disabled}
                      />
                    </div>
                  );
                })}
              </div>
            ))}
          </Field>
        ))}
      </FormSection>

      <FormSection title="TLS" changed={Object.keys(tls).length > 0 || given("tls.clientKeyPem")} summary={str(tls["caPem"]) ? t(($) => $.form.tlsPinned) : t(($) => $.form.tlsSystem)}>
        <p className="text-caption-1 text-fg-muted">{t(($) => $.form.tlsLine)}</p>
        <Field>
          <FieldLabel>{t(($) => $.form.caPem)}</FieldLabel>
          <Textarea value={str(tls["caPem"])} onValueChange={(v) => setTls({ caPem: v })} rows={3} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
        </Field>
        <Field>
          <FieldLabel>{t(($) => $.form.serverName)}</FieldLabel>
          <Input value={str(tls["serverName"])} onValueChange={(v) => setTls({ serverName: v })} disabled={disabled} />
        </Field>
        <Field>
          <FieldLabel>{t(($) => $.form.clientCert)}</FieldLabel>
          <Textarea value={str(tls["clientCertPem"])} onValueChange={(v) => setTls({ clientCertPem: v })} rows={3} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
        </Field>
        <Field>
          <FieldLabel>{t(($) => $.form.clientKey)}</FieldLabel>
          <SecretControl secretKey="tls.clientKeyPem" noun={t(($) => $.form.clientKey)} multiline rows={3} value={str(secrets["tls.clientKeyPem"])} onValueChange={(v) => onSecrets({ "tls.clientKeyPem": v })} disabled={disabled} />
        </Field>
      </FormSection>

      <FormSection title={t(($) => $.form.sectionNetwork)} changed={fields["onServerHost"] === true} summary={t(($) => $.form.onServerHost)}>
        <Field>
          <HintLabel about={t(($) => $.form.onServerHost)} hint={t(($) => $.form.onServerHostLine)}>
            <Checkbox checked={fields["onServerHost"] === true} onCheckedChange={(on) => onFields({ onServerHost: on === true })} disabled={disabled || (!hostAccess && fields["onServerHost"] !== true)} /> {t(($) => $.form.onServerHost)}
          </HintLabel>
          {hostAccess ? null : <FieldDescription>{t(($) => $.form.onServerHostRefused)}</FieldDescription>}
        </Field>
      </FormSection>
    </>
  );
}

/** The credential a document of the API is asked for with: the spec's, or its GraphQL and gRPC schemas'. */
function CredentialFields({ at, label, hint, given, onGiven, errors, secrets, onSecrets, disabled }: { at: "spec" | "schema"; label: string; hint: string; given: DocumentCredential; onGiven(patch: Partial<DocumentCredential>): void } & Pick<ConnectionFormProps, "errors" | "secrets" | "onSecrets"> & { disabled: boolean | undefined }) {
  const { t } = useTranslation("api");
  const { credential } = given;
  const secret = `${at}.secret`;
  return (
    <Field>
      <HintLabel hint={hint}>{label}</HintLabel>
      <ToggleGroup aria-label={label} size="small" value={[credential]} onValueChange={(v) => v[0] && onGiven({ credential: v[0] as SpecCredential })} disabled={disabled}>
        <ToggleGroupItem value="none">{t(($) => $.form.credentialNone)}</ToggleGroupItem>
        <ToggleGroupItem value="basic">{t(($) => $.form.credentialBasic)}</ToggleGroupItem>
        <ToggleGroupItem value="header">{t(($) => $.form.credentialHeader)}</ToggleGroupItem>
      </ToggleGroup>
      {credential === "basic" ? (
        <Field invalid={errors[`${at}.username`] !== undefined}>
          <FieldLabel>{t(($) => $.form.username)}</FieldLabel>
          <Input value={given.username ?? ""} onValueChange={(username) => onGiven({ username })} autoComplete="off" disabled={disabled} />
          {errors[`${at}.username`] ? <FieldError match>{errors[`${at}.username`]}</FieldError> : null}
        </Field>
      ) : null}
      {credential === "header" ? (
        <Field invalid={errors[`${at}.headerName`] !== undefined}>
          <FieldLabel>{t(($) => $.form.headerName)}</FieldLabel>
          <Input className="font-mono" value={given.headerName ?? ""} onValueChange={(headerName) => onGiven({ headerName })} placeholder="X-Docs-Token" disabled={disabled} />
          {errors[`${at}.headerName`] ? <FieldError match>{errors[`${at}.headerName`]}</FieldError> : null}
        </Field>
      ) : null}
      {credential !== "none" ? <SecretControl secretKey={secret} noun={credential === "basic" ? t(($) => $.form.password) : t(($) => $.form.headerValue)} value={str(secrets[secret])} onValueChange={(v) => onSecrets({ [secret]: v })} disabled={disabled} /> : null}
    </Field>
  );
}

function hostName(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** What Test found behind the link (§3.2): the spec, the definitions to pick from, or what was tried. */
function Discovery({ out, definition, onDefinition, onPlain, disabled }: { out: ApiTestOutput; definition: string; onDefinition(name: string): void; onPlain(): void; disabled?: boolean | undefined }) {
  const { t } = useTranslation("api");
  const seconds = (out.elapsedMs / 1000).toFixed(1);
  if (out.spec) {
    const s = out.spec;
    return (
      <div className="flex flex-col gap-stack-sm" data-testid="discovery-found">
        <Alert intent="success">
          <AlertTitle>{t(($) => $.found.title)}</AlertTitle>
          <AlertDescription>{t(($) => $.found.line, { via: viaLabel(s.via), count: out.fetches, ms: out.elapsedMs })}</AlertDescription>
        </Alert>
        <DescriptionList layout="aligned">
          <DescriptionListItem>
<DescriptionListTerm>{t(($) => $.found.spec)}</DescriptionListTerm>
          <DescriptionListDetails className="font-mono break-all">{s.url}</DescriptionListDetails>
</DescriptionListItem>
          <DescriptionListItem>
<DescriptionListTerm>{t(($) => $.found.titleLabel)}</DescriptionListTerm>
          <DescriptionListDetails>{t(($) => $.found.titleValue, { title: s.title, version: s.version, openapi: s.openapi })}</DescriptionListDetails>
</DescriptionListItem>
          <DescriptionListItem>
<DescriptionListTerm>{t(($) => $.found.endpoints)}</DescriptionListTerm>
          <DescriptionListDetails>{t(($) => $.found.endpointsValue, { count: s.endpoints, tags: s.tags })}</DescriptionListDetails>
</DescriptionListItem>
          <DescriptionListItem>
<DescriptionListTerm>{t(($) => $.found.servers)}</DescriptionListTerm>
          <DescriptionListDetails>{t(($) => $.found.serversValue, { count: s.servers.length })}</DescriptionListDetails>
</DescriptionListItem>
        </DescriptionList>
      </div>
    );
  }
  if (out.definitions.length > 0) {
    return (
      <div className="flex flex-col gap-stack-sm" data-testid="discovery-definitions">
        <Alert intent="info">
          <AlertTitle>{t(($) => $.definitions.title, { count: out.definitions.length })}</AlertTitle>
          <AlertDescription>{t(($) => $.definitions.line)}</AlertDescription>
        </Alert>
        <RadioGroup aria-label={t(($) => $.definitions.pick)} value={definition} onValueChange={(v) => onDefinition(String(v))} disabled={disabled} className="gap-stack-sm">
          {out.definitions.map((d) => (
            <label key={d.name} className="flex items-start gap-inline-md">
              <RadioGroupItem value={d.name} />
              <span className="flex min-w-0 flex-col">
                <span className="text-body-1-strong">{d.name}</span>
                <span className="truncate font-mono text-caption-1 text-fg-muted">{d.url}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
        {definition ? <p className="text-caption-1 text-fg-muted">{t(($) => $.definitions.testAgain)}</p> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-stack-sm" data-testid="discovery-nothing">
      <Alert intent="danger">
        <AlertTitle>{t(($) => $.nothing.title)}</AlertTitle>
        <AlertDescription>{t(($) => $.nothing.line, { count: out.tried.length, seconds })}</AlertDescription>
      </Alert>
      <ul className="flex flex-col gap-stack-xs text-body-1">
        {out.tried.map((tr) => (
          <li key={tr.url} className="flex gap-inline-md">
            <span className="min-w-0 flex-1 truncate font-mono">{tr.url}</span>
            <span className="shrink-0 text-fg-muted">{tr.reason === "status" ? String(tr.status ?? "") : triedLabel(tr.reason)}</span>
          </li>
        ))}
      </ul>
      <Button appearance="subtle" size="small" className="self-start" onClick={onPlain} disabled={disabled}>
        {t(($) => $.nothing.plain)}
      </Button>
    </div>
  );
}

function viaLabel(via: ApiFoundVia): string {
  switch (via) {
    case "link":
      return i18n.t(($) => $.via.link, { ns: "api" });
    case "query":
      return i18n.t(($) => $.via.query, { ns: "api" });
    case "page":
      return i18n.t(($) => $.via.page, { ns: "api" });
    case "config":
      return i18n.t(($) => $.via.config, { ns: "api" });
    case "inline":
      return i18n.t(($) => $.via.inline, { ns: "api" });
    case "wellKnown":
      return i18n.t(($) => $.via.wellKnown, { ns: "api" });
  }
}

function triedLabel(reason: Exclude<ApiTriedReason, "status">): string {
  switch (reason) {
    case "nothingNamed":
      return i18n.t(($) => $.tried.nothingNamed, { ns: "api" });
    case "notASpec":
      return i18n.t(($) => $.tried.notASpec, { ns: "api" });
    case "overLimit":
      return i18n.t(($) => $.tried.overLimit, { ns: "api" });
    case "unreachable":
      return i18n.t(($) => $.tried.unreachable, { ns: "api" });
  }
}
