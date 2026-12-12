// My variables (DOC-30 §3.7): mine for the active environment, mine for every environment, and my
// secret ones for the active environment, write-only. At send the server takes, in order: my
// secret, mine for the environment, mine for every environment, the environment's shared value.
// Where each value comes from, and the set-up list, are row F (TSK-269).
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { PasswordInput } from "@/components/ui/password-input";
import type { ApiMineSecret } from "@/gen/api";
import { Add, Delete, LockClosed } from "@/lib/icons";
import type { Environment } from "./profile";
import { setVariables, useApiState } from "./state";

const ALL = "*";
const secretField = (env: string, name: string) => `environments.${env}.variables.${name}`;

export function VariablesPanel({ client, connId, env }: { client: MightyClient; connId: string; env: Environment | undefined }) {
  const { t } = useTranslation("api");
  const { prefs } = useApiState(connId);
  const [mine, setMine] = useState<ApiMineSecret[]>([]);
  const [adding, setAdding] = useState<{ name: string; value: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    client.api.mine.secrets
      .status({ connId })
      .then((s) => !gone && setMine(s.secrets))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [client, connId]);
  const vars = prefs?.variables ?? {};
  const rows = (scope: string) => Object.entries(vars[scope] ?? {}).map(([key, value]) => ({ key, value }));
  const save = (scope: string, next: { key: string; value: string }[]) =>
    void setVariables(client, connId, { ...vars, [scope]: Object.fromEntries(next.filter((r) => r.key !== "").map((r) => [r.key, r.value])) }).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  const prefix = env ? `environments.${env.id}.variables.` : null;
  const secrets = prefix ? mine.filter((m) => m.field.startsWith(prefix)) : [];

  const addSecret = async () => {
    if (!env || !adding || adding.name === "" || adding.value === "") return;
    setError(null);
    try {
      const saved = await client.api.mine.secrets.set({ connId, field: secretField(env.id, adding.name), value: adding.value });
      setMine([...mine.filter((m) => m.field !== saved.field), saved]);
      setAdding(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex flex-col gap-stack-lg">
      {env ? (
        <section className="flex flex-col gap-stack-xs" aria-labelledby="api-vars-env">
          <h3 id="api-vars-env" className="text-body-1-strong">
            {t(($) => $.vars.forEnv, { env: env.name })}
          </h3>
          <KeyValueEditor aria-label={t(($) => $.vars.forEnv, { env: env.name })} keyLabel={t(($) => $.request.colName)} value={rows(env.id)} onChange={(next) => save(env.id, next)} addLabel={t(($) => $.vars.add)} size="small" />
        </section>
      ) : null}
      <section className="flex flex-col gap-stack-xs" aria-labelledby="api-vars-all">
        <h3 id="api-vars-all" className="text-body-1-strong">
          {t(($) => $.vars.forAll)}
        </h3>
        <KeyValueEditor aria-label={t(($) => $.vars.forAll)} keyLabel={t(($) => $.request.colName)} value={rows(ALL)} onChange={(next) => save(ALL, next)} addLabel={t(($) => $.vars.add)} size="small" />
      </section>
      {env ? (
        <section className="flex flex-col gap-stack-xs" aria-labelledby="api-vars-secret">
          <h3 id="api-vars-secret" className="text-body-1-strong">
            {t(($) => $.vars.secrets, { env: env.name })}
          </h3>
          <ul className="flex flex-col gap-stack-xs">
            {secrets.map((s) => {
              const name = s.field.slice(prefix!.length);
              return (
                <li key={s.field} className="flex items-center gap-inline-sm text-body-1">
                  <Icon icon={LockClosed} size="sm" />
                  <span className="font-mono">{name}</span>
                  <span className="me-auto text-fg-muted">{t(($) => $.vars.secretSet)}</span>
                  <IconButton
                    size="small"
                    appearance="subtle"
                    aria-label={t(($) => $.vars.removeSecret, { name })}
                    onClick={() => void client.api.mine.secrets.remove({ connId, field: s.field }).then(() => setMine(mine.filter((m) => m.field !== s.field)))}
                  >
                    <Icon icon={Delete} />
                  </IconButton>
                </li>
              );
            })}
          </ul>
          {adding ? (
            <div className="flex flex-wrap items-center gap-inline-sm">
              <Input size="small" aria-label={t(($) => $.vars.secretName)} placeholder={t(($) => $.request.colName)} className="w-field font-mono" value={adding.name} onValueChange={(name) => setAdding({ ...adding, name })} />
              <PasswordInput size="small" aria-label={t(($) => $.vars.secretValue)} autoComplete="off" className="w-panel-xs" value={adding.value} onValueChange={(value) => setAdding({ ...adding, value })} />
              <Button size="small" appearance="primary" disabled={adding.name === "" || adding.value === ""} onClick={() => void addSecret()}>
                {t(($) => $.auth.set)}
              </Button>
              <Button size="small" appearance="subtle" onClick={() => setAdding(null)}>
                {t(($) => $.auth.cancel)}
              </Button>
            </div>
          ) : (
            <Button appearance="subtle" className="self-start" onClick={() => setAdding({ name: "", value: "" })}>
              <Icon icon={Add} /> {t(($) => $.vars.addSecret)}
            </Button>
          )}
        </section>
      ) : null}
      {error ? <p className="text-caption-1 text-danger-fg">{error}</p> : null}
      <p className="text-caption-1 text-fg-muted">{t(($) => $.vars.order, { env: env?.name ?? "" })}</p>
    </div>
  );
}
