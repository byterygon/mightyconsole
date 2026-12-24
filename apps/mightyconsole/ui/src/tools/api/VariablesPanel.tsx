// My variables (DOC-30 §3.7, §3.17.8; mockup r-vars, e-setup): one table for the active environment,
// each name with its value and where the value comes from: shared (the API's editors set it), mine,
// mine over shared (with Reset to shared), or my secret (write-only). At send the server takes my
// secret, mine for the environment, mine for every environment, the folder's, then the shared value. Above it,
// the set-up list of what each person must set (§3.17.8).
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import type { ApiMineSecret } from "@/gen/api";
import { Add, ArrowCounterclockwise, BoxMultiple, Delete, ErrorCircle, Folder, LockClosed, Person } from "@/lib/icons";
import { type Environment, setupOf } from "./profile";
import type { ProfileRecord } from "@/profiles/record";
import { SetupList } from "./SetupList";
import { setVariables, useApiState } from "./state";

const ALL = "*";
const NONE: Record<string, string> = {};
const secretField = (env: string, name: string) => `environments.${env}.variables.${name}`;

type Source = "shared" | "folder" | "mine" | "over" | "secret" | "none";

export function VariablesPanel({ client, connId, env, profile, folder = NONE, onSecrets }: {
  client: MightyClient;
  connId: string;
  env: Environment | undefined;
  profile: ProfileRecord;
  /** The variables the request's folders give it. */
  folder?: Record<string, string>;
  /** My secrets each time they are read or changed here. */
  onSecrets?: (secrets: ApiMineSecret[]) => void;
}) {
  const { t } = useTranslation("api");
  const { prefs } = useApiState(connId);
  const [mine, keepMine] = useState<ApiMineSecret[]>([]);
  const tell = useRef(onSecrets);
  tell.current = onSecrets;
  const setMine = useCallback((next: ApiMineSecret[]) => (keepMine(next), tell.current?.(next)), []);
  const [adding, setAdding] = useState<{ name: string; value: string; secret: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    Promise.resolve()
      .then(() => client.api.mine.secrets.status({ connId }))
      .then((s) => !gone && setMine(s.secrets))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [client, connId]);
  // What I typed and the server has not answered yet: shown, and the base of the next save, which
  // waits for the one before it, so a key pressed while one saves is neither undone nor overwritten.
  const [pending, setPending] = useState<Record<string, Record<string, string>> | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const last = useRef<object | null>(null);
  const vars = pending ?? prefs?.variables ?? {};
  const prefix = env ? `environments.${env.id}.variables.` : null;
  const secrets = prefix ? mine.filter((m) => m.field.startsWith(prefix)).map((m) => m.field.slice(prefix.length)) : [];
  const items = setupOf(profile.fields);

  const names = env ? [...new Set([...Object.keys(env.variables ?? {}), ...Object.keys(vars[env.id] ?? {}), ...Object.keys(vars[ALL] ?? {}), ...Object.keys(folder), ...secrets, ...items.filter((i) => i.kind !== "credential").map((i) => i.name)])] : [];
  const sourceOf = (name: string): Source => {
    if (!env) return "none";
    if (secrets.includes(name)) return "secret";
    const given: Source | null = folder[name] !== undefined ? "folder" : env.variables?.[name] !== undefined ? "shared" : null;
    if (vars[env.id]?.[name] !== undefined || vars[ALL]?.[name] !== undefined) return given ? "over" : "mine";
    return given ?? "none";
  };
  const valueOf = (name: string) => vars[env?.id ?? ""]?.[name] ?? vars[ALL]?.[name] ?? folder[name] ?? env?.variables?.[name] ?? "";
  const save = (next: Record<string, Record<string, string>>) => {
    setPending(next);
    last.current = next;
    const done = () => void (last.current === next && setPending(null));
    queue.current = queue.current.then(() => setVariables(client, connId, next)).then(done, (e: unknown) => (done(), setError(e instanceof Error ? e.message : String(e))));
  };
  /** An edit goes where my value already is (this environment, else every one); a new value of mine is for this environment. */
  const set = (name: string, value: string) => {
    if (!env) return;
    const scope = vars[env.id]?.[name] === undefined && vars[ALL]?.[name] !== undefined ? ALL : env.id;
    save({ ...vars, [scope]: { ...(vars[scope] ?? {}), [name]: value } });
  };
  /** Takes my value of `name` away, in every scope (one save). */
  const drop = (name: string) => {
    const next: Record<string, Record<string, string>> = {};
    for (const [scope, list] of Object.entries(vars)) {
      const { [name]: _gone, ...rest } = list;
      next[scope] = rest;
    }
    save(next);
  };
  const addVariable = async () => {
    if (!env || !adding || adding.name === "") return;
    setError(null);
    try {
      if (adding.secret) {
        if (adding.value === "") return;
        const saved = await client.api.mine.secrets.set({ connId, field: secretField(env.id, adding.name), value: adding.value });
        setMine([...mine.filter((m) => m.field !== saved.field), saved]);
      } else await setVariables(client, connId, { ...vars, [env.id]: { ...(vars[env.id] ?? {}), [adding.name]: adding.value } });
      setAdding(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const label = (s: Source) => {
    switch (s) {
      case "shared":
        return (
          <span className="flex items-center gap-inline-xs">
            <Icon icon={BoxMultiple} size="sm" /> {t(($) => $.vars.shared)}
          </span>
        );
      case "folder":
        return (
          <span className="flex items-center gap-inline-xs">
            <Icon icon={Folder} size="sm" /> {t(($) => $.vars.folder)}
          </span>
        );
      case "mine":
        return (
          <span className="flex items-center gap-inline-xs">
            <Icon icon={Person} size="sm" /> {t(($) => $.vars.mine)}
          </span>
        );
      case "over":
        return (
          <span className="flex items-center gap-inline-xs text-accent-subtle-fg">
            <Icon icon={Person} size="sm" /> {t(($) => $.vars.over)}
          </span>
        );
      case "secret":
        return (
          <span className="flex items-center gap-inline-xs">
            <Icon icon={LockClosed} size="sm" /> {t(($) => $.vars.mySecret)}
          </span>
        );
      case "none":
        return (
          <span className="flex items-center gap-inline-xs text-danger-fg">
            <Icon icon={ErrorCircle} size="sm" /> {t(($) => $.vars.notSet)}
          </span>
        );
    }
  };

  return (
    <div className="flex flex-col gap-stack-lg">
      {env ? <SetupList client={client} connId={connId} env={env} items={items} fields={profile.fields} mine={mine} apiHas={profile.storedSecrets ?? []} onSecret={(saved) => setMine([...mine.filter((m) => m.field !== saved.field), saved])} /> : null}
      {env ? (
        <section className="flex flex-col gap-stack-xs" aria-labelledby="api-vars-env">
          <div className="flex items-center">
            <h3 id="api-vars-env" className="flex-1 text-body-1-strong">
              {t(($) => $.vars.valuesFor, { env: env.name })}
            </h3>
            <Button appearance="subtle" onClick={() => setAdding({ name: "", value: "", secret: false })}>
              <Icon icon={Add} /> {t(($) => $.vars.add)}
            </Button>
          </div>
          <table className="w-full" aria-label={t(($) => $.vars.valuesFor, { env: env.name })}>
            <thead>
              <tr className="text-start text-caption-1 text-fg-muted">
                <th className="pe-inline-md text-start font-normal">{t(($) => $.request.colName)}</th>
                <th className="pe-inline-md text-start font-normal">{t(($) => $.request.colValue)}</th>
                <th className="text-start font-normal">{t(($) => $.vars.from)}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {names.map((name) => {
                const source = sourceOf(name);
                return (
                  <tr key={name} className="border-b border-border-subtle" data-variable={name} data-source={source}>
                    <td className="py-stack-xs pe-inline-md font-mono text-body-1">{name}</td>
                    <td className="py-stack-xs pe-inline-md">
                      {source === "secret" ? (
                        <span className="font-mono text-fg-muted">{"•".repeat(3)}</span>
                      ) : (
                        <Input size="small" aria-label={t(($) => $.vars.valueOf, { name })} className="font-mono" value={valueOf(name)} onValueChange={(v) => set(name, v)} />
                      )}
                    </td>
                    <td className="py-stack-xs pe-inline-md text-caption-1">{label(source)}</td>
                    <td className="py-stack-xs text-end">
                      {source === "over" ? (
                        <Button size="small" appearance="subtle" onClick={() => drop(name)}>
                          <Icon icon={ArrowCounterclockwise} size="sm" /> {t(($) => $.vars.reset)}
                        </Button>
                      ) : null}
                      {source === "mine" ? (
                        <IconButton size="small" appearance="subtle" aria-label={t(($) => $.vars.remove, { name })} onClick={() => drop(name)}>
                          <Icon icon={Delete} />
                        </IconButton>
                      ) : null}
                      {source === "secret" ? (
                        <IconButton
                          size="small"
                          appearance="subtle"
                          aria-label={t(($) => $.vars.removeSecret, { name })}
                          onClick={() => void client.api.mine.secrets.remove({ connId, field: secretField(env.id, name) }).then(() => setMine(mine.filter((m) => m.field !== secretField(env.id, name))))}
                        >
                          <Icon icon={Delete} />
                        </IconButton>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
              {adding ? (
                <tr data-testid="adding-variable">
                  <td className="py-stack-xs pe-inline-md">
                    <Input size="small" aria-label={t(($) => $.vars.secretName)} className="font-mono" placeholder={t(($) => $.request.colName)} value={adding.name} onValueChange={(name) => setAdding({ ...adding, name })} />
                  </td>
                  <td className="py-stack-xs pe-inline-md">
                    {adding.secret ? (
                      <PasswordInput size="small" aria-label={t(($) => $.vars.secretValue)} autoComplete="off" value={adding.value} onValueChange={(value) => setAdding({ ...adding, value })} />
                    ) : (
                      <Input size="small" aria-label={t(($) => $.vars.newValue)} className="font-mono" value={adding.value} onValueChange={(value) => setAdding({ ...adding, value })} />
                    )}
                  </td>
                  <td className="py-stack-xs pe-inline-md">
                    <label className="flex items-center gap-inline-xs text-caption-1">
                      <Checkbox checked={adding.secret} onCheckedChange={(v) => setAdding({ ...adding, secret: v === true, value: "" })} aria-label={t(($) => $.vars.asSecret)} />
                      {t(($) => $.vars.asSecret)}
                    </label>
                  </td>
                  <td className="py-stack-xs text-end whitespace-nowrap">
                    <Button size="small" appearance="primary" disabled={adding.name === ""} onClick={() => void addVariable()}>
                      {t(($) => $.auth.set)}
                    </Button>
                    <Button size="small" appearance="subtle" onClick={() => setAdding(null)}>
                      {t(($) => $.auth.cancel)}
                    </Button>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </section>
      ) : null}
      {error ? <p className="text-caption-1 text-danger-fg">{error}</p> : null}
      <p className="text-caption-1 text-fg-muted">{t(($) => $.vars.order, { env: env?.name ?? "" })}</p>
    </div>
  );
}
