// The set-up list (DOC-30 §3.17.8, OQ 81; mockup e-setup, t-first): what the API's editors ask each
// person to set for an environment, with what is still missing and a field for each: a variable of
// mine, a secret variable of mine, my own credential. A newcomer sees it on the Variables tab and on
// the API's page; sending says which item blocks it.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { InfoHint } from "@/components/ui/info-hint";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import type { ApiMineSecret } from "@/gen/api";
import { Checkmark, ErrorCircle, Key, LockClosed } from "@/lib/icons";
import { type Environment, type SetupItem, extraSchemesOf, schemeSecret } from "./profile";
import { setVariables, stateOf } from "./state";
import { type Values, valueText } from "./variables";

const ALL = "*";
const secretField = (env: string, name: string) => `environments.${env}.variables.${name}`;

/** Which items of the list are done for `env`: a variable has a value in mine or the environment's shared ones, a secret and a credential are set by me (or, for a credential, by the API). */
export function progressOf(items: readonly SetupItem[], env: Environment, vars: Record<string, Values>, mine: readonly ApiMineSecret[], apiHas: readonly string[]): { item: SetupItem; done: boolean }[] {
  return items.map((item) => {
    switch (item.kind) {
      case "variable":
        return { item, done: (vars[env.id]?.[item.name] ?? vars[ALL]?.[item.name] ?? env.variables?.[item.name]) !== undefined };
      case "secret":
        return { item, done: mine.some((m) => m.field === secretField(env.id, item.name)) };
      case "credential": {
        const field = schemeSecret(env.id, item.name);
        return { item, done: mine.some((m) => m.field === field || m.field.startsWith(`${field}.`)) || apiHas.some((a) => a === field || a.startsWith(`${field}.`)) };
      }
    }
  });
}

export function SetupList({ client, connId, env, items, fields, mine, apiHas, onSecret }: { client: MightyClient; connId: string; env: Environment; items: readonly SetupItem[]; fields: Record<string, unknown>; mine: readonly ApiMineSecret[]; apiHas: readonly string[]; onSecret: (saved: ApiMineSecret) => void }) {
  const { t } = useTranslation("api");
  const vars = stateOf(connId).prefs?.variables ?? {};
  const progress = progressOf(items, env, vars, mine, apiHas);
  const [secret, setSecret] = useState<{ field: string; value: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const done = progress.filter((p) => p.done).length;
  const hasParts = (name: string) => extraSchemesOf(fields).some((x) => x.name === name);
  const setVar = (name: string, value: string) =>
    void setVariables(client, connId, { ...vars, [env.id]: { ...(vars[env.id] ?? {}), [name]: value } }).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  const saveSecret = async () => {
    if (!secret || secret.value === "") return;
    try {
      onSecret(await client.api.mine.secrets.set({ connId, field: secret.field, value: secret.value }));
      setSecret(null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-stack-sm rounded-md border border-info-border bg-info-subtle p-inset-md" aria-label={t(($) => $.setup.title, { env: env.name })} data-testid="setup-list">
      <h3 className="flex items-center gap-inline-sm text-body-1-strong">
        {t(($) => $.setup.title, { env: env.name })}
        <span className="font-normal text-fg-muted">{t(($) => $.setup.progress, { done, total: items.length })}</span>
        <InfoHint label={t(($) => $.setup.hintLabel)}>{t(($) => $.setup.hint)}</InfoHint>
      </h3>
      <ul className="flex flex-col gap-stack-xs">
        {progress.map(({ item, done: ok }) => {
          const field = item.kind === "secret" ? secretField(env.id, item.name) : item.kind === "credential" ? schemeSecret(env.id, item.name) : "";
          return (
            <li key={`${item.kind} ${item.name}`} className="flex items-center gap-inline-md" data-setup={item.name} data-done={ok}>
              <span className="flex min-w-0 flex-1 items-center gap-inline-xs">
                <Icon icon={ok ? Checkmark : ErrorCircle} tone={ok ? "success" : "danger"} size="sm" />
                <span className="font-mono">{item.name}</span>
                {item.kind === "credential" ? <span className="text-fg-muted">{t(($) => $.setup.credential)}</span> : null}
                {item.note ? <span className="text-fg-muted">· {item.note}</span> : null}
              </span>
              {item.kind === "variable" ? (
                <Input size="small" aria-label={t(($) => $.setup.valueOf, { name: item.name })} className="min-w-0 flex-1 font-mono" value={valueText(vars[env.id]?.[item.name])} placeholder={valueText(env.variables?.[item.name] ?? vars[ALL]?.[item.name])} onValueChange={(v) => setVar(item.name, v)} />
              ) : item.kind === "credential" && hasParts(item.name) ? (
                <span className="text-caption-1 text-fg-muted">{t(($) => $.setup.onAuth)}</span>
              ) : secret?.field === field ? (
                <span className="flex gap-inline-xs">
                  <PasswordInput size="small" aria-label={t(($) => $.setup.secretOf, { name: item.name })} autoComplete="off" value={secret.value} onValueChange={(value) => setSecret({ field, value })} />
                  <Button size="small" appearance="primary" disabled={secret.value === ""} onClick={() => void saveSecret()}>
                    {t(($) => $.auth.set)}
                  </Button>
                </span>
              ) : (
                <Button size="small" appearance="secondary" onClick={() => setSecret({ field, value: "" })}>
                  <Icon icon={item.kind === "secret" ? LockClosed : Key} /> {ok ? t(($) => $.auth.replace) : item.kind === "secret" ? t(($) => $.setup.setSecret) : t(($) => $.auth.setMine)}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {error ? <p className="text-caption-1 text-danger-fg">{error}</p> : null}
    </section>
  );
}
