// A request's or a folder's auth (DOC-30 §3.8.4, §3.16; mockup r-auth, r-authtypes, f-folder):
// Inherit (request → folder → API), none, or one of the spec's security schemes. For the active
// environment it says whose value a send uses (mine if I set one, else the API's, else none) and
// lets me set or remove my own, write-only: nobody reads it back, me included. The value is added
// by the server at send; it never comes back to the browser.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { PasswordInput } from "@/components/ui/password-input";
import { Select, SelectItem } from "@/components/ui/select";
import type { ApiAuthChoice, ApiMineSecret } from "@/gen/api";
import { Delete, LockClosed } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import { schemeSecret, type Environment } from "./profile";

const INHERIT = "\u0000inherit";
const NONE = "\u0000none";

/** The security schemes of the current spec and the API's extra ones, by name. */
export function useSchemes(client: MightyClient, connId: string, profile: ProfileRecord): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let gone = false;
    const extra = Object.keys((profile.fields["extraSchemes"] as Record<string, unknown> | undefined) ?? {});
    client.api.spec
      .schema({ connId, ref: "#/components/securitySchemes", version: null })
      .then((s) => Object.keys((s.value as Record<string, unknown> | null) ?? {}))
      .catch(() => [] as string[])
      .then((spec) => !gone && setNames([...new Set([...spec, ...extra])].sort()));
    return () => {
      gone = true;
    };
  }, [client, connId, profile.fields]);
  return names;
}

export function AuthPanel({ client, connId, profile, env, auth, onChange, inherited }: {
  client: MightyClient;
  connId: string;
  profile: ProfileRecord;
  env: Environment | undefined;
  auth: ApiAuthChoice;
  onChange: (auth: ApiAuthChoice) => void;
  /** What Inherit gives, when known (a saved request's folder or the API). */
  inherited?: ApiAuthChoice | undefined;
}) {
  const { t } = useTranslation("api");
  const schemes = useSchemes(client, connId, profile);
  const [mine, setMine] = useState<ApiMineSecret[] | null>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    client.api.mine.secrets
      .status({ connId })
      .then((s) => !gone && setMine(s.secrets))
      .catch(() => !gone && setMine([]));
    return () => {
      gone = true;
    };
  }, [client, connId]);

  const value = auth.kind === "inherit" ? INHERIT : auth.kind === "none" ? NONE : auth.scheme;
  const effective = auth.kind === "inherit" ? inherited : auth;
  const scheme = effective?.kind === "scheme" ? effective.scheme : null;
  const field = env && scheme ? schemeSecret(env.id, scheme) : null;
  const myOwn = field ? mine?.find((m) => m.field === field) : undefined;
  const apiHas = field ? (profile.storedSecrets ?? []).includes(field) : false;
  const items = [
    { value: INHERIT, label: inherited?.kind === "scheme" ? t(($) => $.auth.inheritScheme, { scheme: inherited.scheme }) : t(($) => $.auth.inherit) },
    { value: NONE, label: t(($) => $.auth.none) },
    ...schemes.map((s) => ({ value: s, label: s })),
  ];

  const setOwn = async () => {
    if (!field || typing === null || typing === "") return;
    setBusy(true);
    setError(null);
    try {
      const saved = await client.api.mine.secrets.set({ connId, field, value: typing });
      setMine([...(mine ?? []).filter((m) => m.field !== field), saved]);
      setTyping(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const removeOwn = async () => {
    if (!field) return;
    setBusy(true);
    try {
      await client.api.mine.secrets.remove({ connId, field });
      setMine((mine ?? []).filter((m) => m.field !== field));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex max-w-panel-lg flex-col gap-stack-md">
      <Field>
        <FieldLabel>{t(($) => $.auth.type)}</FieldLabel>
        <Select items={items} value={value} onValueChange={(v) => onChange(v === INHERIT ? { kind: "inherit" } : v === NONE ? { kind: "none" } : { kind: "scheme", scheme: String(v) })}>
          {items.map((i) => (
            <SelectItem key={i.value} value={i.value}>
              {i.label}
            </SelectItem>
          ))}
        </Select>
        <FieldDescription>{t(($) => $.auth.typeLine)}</FieldDescription>
      </Field>
      {scheme && env ? (
        <>
          <p className="text-body-1" data-testid="auth-source">
            {myOwn ? t(($) => $.auth.usesMine, { env: env.name }) : apiHas ? t(($) => $.auth.usesApi, { env: env.name }) : t(($) => $.auth.usesNone, { env: env.name })}
          </p>
          <div className="flex flex-col gap-stack-xs">
            <span className="text-body-1-strong">{t(($) => $.auth.mine, { env: env.name })}</span>
            {typing !== null ? (
              <div className="flex items-center gap-inline-sm">
                <PasswordInput aria-label={t(($) => $.auth.mineValue, { scheme, env: env.name })} value={typing} onValueChange={setTyping} autoComplete="off" className="w-panel-sm" />
                <Button appearance="primary" loading={busy} disabled={typing === ""} onClick={() => void setOwn()}>
                  {t(($) => $.auth.set)}
                </Button>
                <Button appearance="subtle" onClick={() => setTyping(null)}>
                  {t(($) => $.auth.cancel)}
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-inline-sm rounded-md border border-border-subtle p-inline-sm text-body-1">
                <Icon icon={LockClosed} size="sm" />
                <span className="me-auto">{myOwn ? t(($) => $.auth.mineSet) : t(($) => $.auth.mineNotSet)}</span>
                <Button size="small" onClick={() => setTyping("")}>
                  {myOwn ? t(($) => $.auth.replace) : t(($) => $.auth.setMine)}
                </Button>
                {myOwn ? (
                  <Button size="small" appearance="subtle" loading={busy} onClick={() => void removeOwn()}>
                    <Icon icon={Delete} /> {t(($) => $.auth.remove)}
                  </Button>
                ) : null}
              </div>
            )}
            {error ? <span className="text-caption-1 text-danger-fg">{error}</span> : null}
            <span className="text-caption-1 text-fg-muted">{t(($) => $.auth.writeOnly)}</span>
          </div>
          <div className="flex flex-col gap-stack-xs">
            <span className="text-body-1-strong">{t(($) => $.auth.api, { env: env.name })}</span>
            <span className="text-body-1 text-fg-muted">{apiHas ? t(($) => $.auth.apiSet) : t(($) => $.auth.apiNotSet)}</span>
          </div>
        </>
      ) : null}
      {scheme && !env ? <p className="text-body-1 text-warning-fg">{t(($) => $.request.noEnvironment)}</p> : null}
    </div>
  );
}
