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
import { Textarea } from "@/components/ui/textarea";
import type { ApiAuthChoice, ApiMineSecret } from "@/gen/api";
import { Delete, LockClosed } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import { type Environment, type ExtraPart, PARTS, extraSchemesOf, partSecret, schemeSecret } from "./profile";

const INHERIT = "\u0000inherit";
const NONE = "\u0000none";

/** The security schemes of the current spec and the API's extra ones, by name. */
export function useSchemes(client: MightyClient, connId: string, profile: ProfileRecord): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let gone = false;
    const extra = extraSchemesOf(profile.fields).map((x) => x.name);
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

/**
 * The scheme Inherit gives a request nothing above it chose for: the first requirement of the
 * endpoint's `security` (the document's own when the endpoint has none) whose schemes the spec
 * defines, as the server picks it (auth.rs `chosen`). `undefined` until the document's is read.
 */
function useDefaultScheme(client: MightyClient, connId: string, names: string[], operation: unknown): string | undefined {
  const [root, setRoot] = useState<unknown>(undefined);
  useEffect(() => {
    let gone = false;
    client.api.spec
      .schema({ connId, ref: "#/security", version: null })
      .then((s) => s.value)
      .catch(() => null)
      .then((value) => !gone && setRoot(value));
    return () => {
      gone = true;
    };
  }, [client, connId]);
  const own = (operation as { security?: unknown } | null | undefined)?.security;
  const security = Array.isArray(own) ? own : Array.isArray(root) ? root : [];
  for (const requirement of security) {
    const keys = requirement && typeof requirement === "object" ? Object.keys(requirement) : [];
    if (keys.length > 0 && keys.every((k) => names.includes(k))) return keys[0];
  }
  return undefined;
}

/** The security scheme a send of this request uses, after Inherit; null for none. */
function useScheme({ client, connId, profile, auth, inherited, operation }: { client: MightyClient; connId: string; profile: ProfileRecord; auth: ApiAuthChoice; inherited?: ApiAuthChoice | undefined; operation?: unknown }) {
  const schemes = useSchemes(client, connId, profile);
  const fallback = useDefaultScheme(client, connId, schemes, operation);
  // Inherit: the folders' choice, else the endpoint's own security (what the server sends with).
  const given: ApiAuthChoice | undefined = inherited?.kind === "inherit" || inherited === undefined ? (fallback ? { kind: "scheme", scheme: fallback } : inherited) : inherited;
  const effective = auth.kind === "inherit" ? given : auth;
  return { schemes, given, scheme: effective?.kind === "scheme" ? effective.scheme : null };
}

export function AuthPanel({ client, connId, profile, env, auth, onChange, inherited, operation, onSecrets }: {
  client: MightyClient;
  connId: string;
  profile: ProfileRecord;
  env: Environment | undefined;
  auth: ApiAuthChoice;
  onChange: (auth: ApiAuthChoice) => void;
  /** What Inherit gives, when known (a saved request's folder or the API). */
  inherited?: ApiAuthChoice | undefined;
  /** The endpoint's operation: its `security` is what Inherit gives when no folder or API choice does. */
  operation?: unknown;
  /** My secrets each time they are changed here. */
  onSecrets?: (secrets: ApiMineSecret[]) => void;
}) {
  const { t } = useTranslation("api");
  const { schemes, given, scheme } = useScheme({ client, connId, profile, auth, inherited, operation });
  const [mine, setMine] = useState<ApiMineSecret[] | null>(null);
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
  // An extra scheme's secret is in parts; its main part decides whose credential a send uses (§3.16).
  const extra = scheme ? extraSchemesOf(profile.fields).find((x) => x.name === scheme) : undefined;
  const parts: readonly { part: ExtraPart | null; optional?: boolean; multiline?: boolean }[] = extra ? PARTS[extra.type] : [{ part: null }];
  const fieldOf = (part: ExtraPart | null) => (env && scheme ? (part ? partSecret(env.id, scheme, part) : schemeSecret(env.id, scheme)) : null);
  const field = fieldOf(parts[0]!.part);
  const myOwn = field ? mine?.find((m) => m.field === field) : undefined;
  const apiHas = field ? (profile.storedSecrets ?? []).includes(field) : false;
  const items = [
    { value: INHERIT, label: given?.kind === "scheme" ? t(($) => $.auth.inheritScheme, { scheme: given.scheme }) : t(($) => $.auth.inherit) },
    { value: NONE, label: t(($) => $.auth.none) },
    ...schemes.map((s) => ({ value: s, label: s })),
  ];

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
            {parts.map(({ part, optional, multiline }) => {
              const at = fieldOf(part)!;
              return (
                <MineRow
                  key={at}
                  client={client}
                  connId={connId}
                  field={at}
                  label={part ? (optional ? t(($) => $.extra.partOptional, { part: t(($) => $.extra.parts[part]) }) : t(($) => $.extra.parts[part])) : null}
                  inputLabel={t(($) => $.auth.mineValue, { scheme: part ? `${scheme}.${part}` : scheme, env: env.name })}
                  multiline={multiline === true}
                  mine={mine}
                  apiHas={(profile.storedSecrets ?? []).includes(at)}
                  setMine={(next) => (setMine(next), onSecrets?.(next))}
                />
              );
            })}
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

/** One of my own values (a scheme's, or one part of an extra scheme's): set, replace or remove; never shown. */
function MineRow({ client, connId, field, label, inputLabel, multiline, mine, apiHas, setMine }: {
  client: MightyClient;
  connId: string;
  field: string;
  /** The part's name, for an extra scheme. */
  label: string | null;
  inputLabel: string;
  multiline: boolean;
  mine: ApiMineSecret[] | null;
  /** The API has its own value for this field, used when I set none. */
  apiHas: boolean;
  setMine: (next: ApiMineSecret[]) => void;
}) {
  const { t } = useTranslation("api");
  const [typing, setTyping] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const myOwn = mine?.find((m) => m.field === field);

  const setOwn = async () => {
    if (typing === null || typing === "") return;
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
    setBusy(true);
    try {
      await client.api.mine.secrets.remove({ connId, field });
      setMine((mine ?? []).filter((m) => m.field !== field));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-stack-xs" data-field={field}>
      {typing !== null ? (
        <div className="flex items-start gap-inline-sm">
          {multiline ? (
            <Textarea aria-label={inputLabel} value={typing} onValueChange={setTyping} rows={3} spellCheck={false} className="w-panel-sm font-mono" />
          ) : (
            <PasswordInput aria-label={inputLabel} value={typing} onValueChange={setTyping} autoComplete="off" className="w-panel-sm" />
          )}
          <Button appearance="secondary" loading={busy} disabled={typing === ""} onClick={() => void setOwn()}>
            {t(($) => $.auth.set)}
          </Button>
          <Button appearance="subtle" onClick={() => setTyping(null)}>
            {t(($) => $.auth.cancel)}
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-inline-sm rounded-md border border-border-subtle p-inline-sm text-body-1">
          <Icon icon={LockClosed} size="sm" />
          {label ? <span className="w-field shrink-0 text-body-1-strong">{label}</span> : null}
          <span className="me-auto">{myOwn ? t(($) => $.auth.mineSet) : apiHas ? t(($) => $.auth.mineNotSet) : t(($) => $.auth.apiNotSet)}</span>
          <Button size="small" appearance="secondary" onClick={() => setTyping("")}>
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
    </div>
  );
}
