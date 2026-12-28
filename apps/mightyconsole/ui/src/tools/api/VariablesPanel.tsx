// The variables a request can use (DOC-40 §4.1; mockup api-auth v-tab): one table of every name,
// whoever set it and wherever it is kept, with the value that is sent and where it comes from. What
// I type over a shared value or a folder's is mine for this environment; the ⋯ of a row edits a
// value and its type, takes one from a vault, and takes mine away. Above it, the set-up list of what
// each person must set (DOC-30 §3.17.8).
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { EmptyPart, NoMatch } from "@/app/states";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { SearchInput } from "@/components/ui/search-input";
import { Select, SelectItem, SelectSeparator } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiMineSecret, JsonValue } from "@/gen/api";
import { Add, ArrowImport, Braces, ErrorCircle, Info, LockClosed, MoreHorizontal } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import { mayEditProfile } from "../nats/monitor/HealthRulesSheet";
import type { TabProps } from "../types";
import { iconOf, useFromWord, useTypeWord, useWrongType } from "./from-word";
import { type Environment, environmentsOf, setupOf, sharedOf } from "./profile";
import { secretField } from "./secrets";
import { SetupList } from "./SetupList";
import { setAllApis, setVariables, useApiState } from "./state";
import { ValueDialog } from "./ValueDialog";
import { VariableImport } from "./VariableImport";
import { VaultPickDialog, referencesIn } from "./VaultDialogs";
import { EVERY, type Given, SCOPES, type Scope, VALUE_TYPES, type ValueType, type Values, isSecretName, isVariableName, typeOf, valueFrom, valueText, variablesOf } from "./variables";

const NONE: Values = {};

/** The places a value is shared from: everyone who uses the API has it. */
const SHARED: readonly Given["from"][] = ["shared", "base", "api"];
/** The places whose value can be taken away here. */
const OWN: readonly Given["from"][] = ["secret", "mine", "mineBase", "every", "request", "allApis"];
/** Where a new variable can be kept. */
type Keep = "secret" | "mine" | "every" | "request" | "allApis" | "shared" | "api";

/** What a send found wrong with a variable, shown at its row. */
export interface VariableProblem {
  name: string;
  message: string;
}

/** One value in the table: text goes as it is typed; any other type once it can be read, and says so when it cannot. */
function ValueCell({ name, value, onChange, problem }: { name: string; value: JsonValue | undefined; onChange(value: JsonValue): void; problem: string | undefined }) {
  const { t } = useTranslation("api");
  const wrongType = useWrongType();
  const type = typeOf(value);
  const id = useId();
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? valueText(value);
  const wrong = typed !== null && valueFrom(typed, type) === undefined;
  const message = problem ?? (wrong ? wrongType(type) : undefined);
  return (
    <>
      <Input
        size="small"
        aria-label={t(($) => $.vars.valueOf, { name })}
        className="font-mono"
        title={text}
        value={text}
        aria-invalid={message !== undefined || undefined}
        aria-describedby={message === undefined ? undefined : id}
        onValueChange={(next) => {
          const read = valueFrom(next, type);
          if (type !== "text") setTyped(next);
          if (read !== undefined) onChange(read);
        }}
        onBlur={() => !wrong && setTyped(null)}
      />
      {message === undefined ? null : (
        <p id={id} className="whitespace-normal pt-stack-xs text-caption-1 text-danger-fg">
          {message}
        </p>
      )}
    </>
  );
}

interface Adding {
  name: string;
  value: string;
  type: ValueType;
  keep: Keep;
  pressed: boolean;
}

export function VariablesPanel({ client, connId, env, profile, folder = NONE, folderOf, request, onRequest, updateProfile, onSecrets, problem }: {
  client: MightyClient;
  connId: string;
  env: Environment | undefined;
  profile: ProfileRecord;
  /** The variables the request's folders give it, and the name of the folder each is from. */
  folder?: Values;
  folderOf?: Readonly<Record<string, string>>;
  /** The request's own variables. */
  request?: Values;
  onRequest?: ((variables: Values) => void) | undefined;
  updateProfile?: TabProps["updateProfile"];
  /** My secrets each time they are read or changed here. */
  onSecrets?: (secrets: ApiMineSecret[]) => void;
  /** What the last send refused. */
  problem?: VariableProblem | undefined;
}) {
  const { t } = useTranslation("api");
  const from = useFromWord();
  const typeWord = useTypeWord();
  const wrongType = useWrongType();
  const { prefs, allApis } = useApiState(connId);
  const [mine, keepMine] = useState<ApiMineSecret[]>([]);
  const tell = useRef(onSecrets);
  tell.current = onSecrets;
  const setMine = useCallback((next: ApiMineSecret[]) => (keepMine(next), tell.current?.(next)), []);
  const [adding, setAdding] = useState<Adding | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<Scope | "all">("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  /** The name typed last, checked for a secret; the ones the person keeps as text. */
  const [touched, setTouched] = useState<string | null>(null);
  const [asText, setAsText] = useState<ReadonlySet<string>>(new Set());
  const [flagged, setFlagged] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let gone = false;
    Promise.resolve()
      .then(() => client.api.mine.secrets.status({ connId }))
      .then((s) => !gone && setMine(s.secrets))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [client, connId, setMine]);
  // What I typed and the server has not answered yet: shown, and the base of the next save, which
  // waits for the one before it, so a key pressed while one saves is neither undone nor overwritten.
  const [pending, setPending] = useState<Record<string, Values> | null>(null);
  const [pendingAll, setPendingAll] = useState<Values | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const last = useRef<object | null>(null);
  const lastAll = useRef<object | null>(null);
  const vars = pending ?? prefs?.variables ?? {};
  const all = pendingAll ?? allApis;
  const envs = useMemo(() => environmentsOf(profile.fields), [profile.fields]);
  const items = setupOf(profile.fields);
  const mayShare = updateProfile !== undefined && mayEditProfile(profile);

  const given = env ? variablesOf({ envs: envs.some((e) => e.id === env.id) ? envs : [env], env: env.id, mine: vars, ...(request ? { request } : {}), folder, ...(folderOf ? { folderOf } : {}), api: sharedOf(profile.fields), allApis: all, mineSecrets: mine, storedSecrets: [] }).filter((g) => g.from !== "dynamic") : [];
  // What the set-up list asks for and nobody set.
  const unset = items.filter((i) => i.kind !== "credential" && !given.some((g) => g.name === i.name)).map((i) => i.name);
  const scopes = SCOPES.filter((s) => given.some((g) => g.from === s));
  const shownFrom = only !== "all" && scopes.includes(only) ? only : "all";
  const word = query.trim().toLowerCase();
  const rows = given.filter((g) => (shownFrom === "all" || g.from === shownFrom) && (word === "" || g.name.toLowerCase().includes(word) || (g.value ?? "").toLowerCase().includes(word)));
  const filtering = word !== "" || shownFrom !== "all";

  const failed = (e: unknown) => setError(describeError(e).title);
  const save = (next: Record<string, Values>): Promise<boolean> => {
    setError(null);
    setPending(next);
    last.current = next;
    const done = () => void (last.current === next && setPending(null));
    const saved = queue.current.then(() => setVariables(client, connId, next)).then(
      () => (done(), true),
      (e: unknown) => (done(), failed(e), false),
    );
    queue.current = saved;
    return saved;
  };
  const saveAll = (next: Values): Promise<boolean> => {
    setError(null);
    setPendingAll(next);
    lastAll.current = next;
    const done = () => void (lastAll.current === next && setPendingAll(null));
    const saved = queue.current
      .then(() => setAllApis(client, connId, next))
      .then(
        (out) => {
          done();
          setFlagged(new Set(out.findings.map((f) => f.place.slice("variables.".length))));
          return true;
        },
        (e: unknown) => (done(), failed(e), false),
      );
    queue.current = saved;
    return saved;
  };
  /** A value goes where mine already is; over anyone else's it is mine for this environment. */
  const set = (name: string, value: JsonValue) => {
    if (!env) return;
    setTouched(name);
    const at = given.find((g) => g.name === name)?.from;
    if (at === "request" && onRequest) return onRequest({ ...request, [name]: value });
    if (at === "allApis") return void saveAll({ ...all, [name]: value });
    const scope = at === "every" ? EVERY : env.id;
    void save({ ...vars, [scope]: { ...vars[scope], [name]: value } });
  };
  const setSecret = async (name: string, value: string) => {
    const saved = await client.api.mine.secrets.set({ connId, field: secretField(env!.id, name), value });
    setMine([...mine.filter((m) => m.field !== saved.field), saved]);
  };
  const without = (values: Values | undefined, name: string): Values => {
    const { [name]: _gone, ...rest } = values ?? {};
    return rest;
  };
  /** Takes my value away from the place that counts; the next one counts then. */
  const drop = async (g: Given) => {
    const place = g.places[0]!;
    setError(null);
    if (place.from === "secret") {
      const field = secretField(env!.id, g.name);
      try {
        await client.api.mine.secrets.remove({ connId, field });
        setMine(mine.filter((m) => m.field !== field));
      } catch (e) {
        failed(e);
      }
    } else if (place.from === "request") onRequest?.(without(request, g.name));
    else if (place.from === "allApis") await saveAll(without(all, g.name));
    else if (place.key) await save({ ...vars, [place.key]: without(vars[place.key], g.name) });
  };
  const share = (name: string, value: JsonValue, where: "shared" | "api") =>
    updateProfile!((record) => {
      const fields = record.fields;
      if (where === "api") return { ...record, fields: { ...fields, variables: { ...sharedOf(fields), [name]: value } } };
      const environments = (fields["environments"] as Record<string, unknown>[]).map((e) => (e["id"] === env!.id ? { ...e, variables: { ...(e["variables"] as Values | undefined), [name]: value } } : e));
      return { ...record, fields: { ...fields, environments } };
    });

  // The place a new variable would be kept has one of this name already.
  const taken = (a: Adding) => given.find((g) => g.name === a.name)?.places.some((p) => p.from === a.keep) === true;
  const addErrors = (a: Adding): { name?: string; value?: string } => ({
    ...(a.name === "" ? { name: t(($) => $.vars.enterName) } : !isVariableName(a.name) ? { name: t(($) => $.vars.badName) } : taken(a) ? { name: t(($) => $.vars.taken) } : {}),
    ...(a.keep === "secret" ? (a.value === "" ? { value: t(($) => $.vars.enterValue) } : {}) : valueFrom(a.value, a.type) === undefined ? { value: wrongType(a.type) } : {}),
  });
  const addVariable = async () => {
    if (!env || !adding || saving) return;
    if (Object.keys(addErrors(adding)).length > 0) return setAdding({ ...adding, pressed: true });
    const { name, keep } = adding;
    setError(null);
    setSaving(true);
    try {
      const value = keep === "secret" ? adding.value : valueFrom(adding.value, adding.type)!;
      if (keep === "secret") await setSecret(name, adding.value);
      else if (keep === "request") onRequest!({ ...request, [name]: value });
      else if (keep === "allApis") {
        if (!(await saveAll({ ...all, [name]: value }))) return;
      } else if (keep === "shared" || keep === "api") await share(name, value, keep);
      else {
        const scope = keep === "every" ? EVERY : env.id;
        if (!(await save({ ...vars, [scope]: { ...vars[scope], [name]: value } }))) return;
      }
      setTouched(name);
      setAdding(null);
    } catch (e) {
      failed(e);
    } finally {
      setSaving(false);
    }
  };
  /** Moves a value of mine to my secrets of this environment. */
  const makeSecret = async (g: Given) => {
    try {
      await setSecret(g.name, g.value ?? "");
      await drop(g);
    } catch (e) {
      failed(e);
    }
  };

  const suspect = touched === null || asText.has(touched) ? undefined : given.find((g) => g.name === touched && OWN.includes(g.from) && g.from !== "secret" && (g.value ?? "") !== "" && !(g.value ?? "").includes("{{") && (isSecretName(g.name) || (g.from === "allApis" && flagged.has(g.name))));
  const edited = editing === null ? undefined : given.find((g) => g.name === editing);
  const picked = picking === null ? undefined : given.find((g) => g.name === picking);
  // A row the last send refused is brought into view.
  const table = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (problem) table.current?.querySelector(`[data-variable="${CSS.escape(problem.name)}"]`)?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each refusal, not for each render
  }, [problem?.name, problem?.message]);

  const keeps: { value: Keep; label: string }[] = [
    { value: "secret", label: from({ from: "secret" }) },
    { value: "mine", label: from({ from: "mine" }) },
    { value: "every", label: from({ from: "every" }) },
    ...(onRequest ? [{ value: "request" as const, label: from({ from: "request" }) }] : []),
    { value: "allApis", label: from({ from: "allApis" }) },
  ];
  const sharedKeeps: typeof keeps = mayShare ? [{ value: "shared", label: from({ from: "shared" }) }, { value: "api", label: from({ from: "api" }) }] : [];
  const start = () => (setError(null), setAdding({ name: "", value: "", type: "text", keep: "mine", pressed: false }));
  const wrong = adding?.pressed ? addErrors(adding) : {};

  const menu = (g: Given) => {
    const own = OWN.includes(g.from) && (g.from !== "request" || onRequest !== undefined);
    const next = g.places[1];
    return (
      <DropdownMenu>
        <DropdownMenuTrigger render={<IconButton size="small" appearance="subtle" aria-label={t(($) => $.vars.actionsOf, { name: g.name })} />}>
          <Icon icon={MoreHorizontal} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setEditing(g.name)}>{g.from === "secret" ? t(($) => $.vars.replace) : t(($) => $.vars.edit)}</DropdownMenuItem>
          {g.from === "secret" ? null : <DropdownMenuItem onClick={() => setPicking(g.name)}>{t(($) => $.vars.fromVault)}</DropdownMenuItem>}
          {referencesIn(g.value ?? "").length > 0 ? <DropdownMenuItem onClick={() => void client.vaults.forget({}).catch(failed)}>{t(($) => $.vars.readAgain)}</DropdownMenuItem> : null}
          {own ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem danger onClick={() => void drop(g)}>
                {next ? t(($) => $.vars.resetTo, { from: from(next) }) : t(($) => $.vars.remove)}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };
  const scopeWord = (s: Scope) => (s === "base" ? t(($) => $.vars.baseAny) : s === "mineBase" ? t(($) => $.vars.mineBaseAny) : from({ from: s }));
  const typeItems = VALUE_TYPES.map((v) => ({ value: v, label: typeWord(v) }));

  return (
    <div className="flex flex-col gap-stack-md">
      {env ? <SetupList client={client} connId={connId} env={env} items={items} fields={profile.fields} mine={mine} apiHas={profile.storedSecrets ?? []} onSecret={(saved) => setMine([...mine.filter((m) => m.field !== saved.field), saved])} /> : null}
      {!env ? <p className="text-body-1 text-warning-fg">{t(($) => $.request.noEnvironment)}</p> : null}
      {error ? (
        <Alert intent="danger" data-testid="variable-error">
          <AlertTitle>{t(($) => $.request.notSavedTitle)}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {env && given.length === 0 && unset.length === 0 && !adding ? (
        <EmptyPart icon={Braces} title={t(($) => $.vars.empty)}>
          <Button appearance="secondary" onClick={start}>
            <Icon icon={Add} /> {t(($) => $.vars.add)}
          </Button>
          <Button appearance="secondary" onClick={() => setImporting(true)}>
            <Icon icon={ArrowImport} /> {t(($) => $.vars.import)}
          </Button>
        </EmptyPart>
      ) : env ? (
        <section className="flex flex-col gap-stack-sm" aria-label={t(($) => $.vars.valuesFor, { env: env.name })}>
          <div className="flex flex-wrap items-center gap-inline-sm">
            <SearchInput className="min-w-field flex-1" aria-label={t(($) => $.vars.search)} placeholder={t(($) => $.vars.search)} value={query} onValueChange={setQuery} />
            <Select
              aria-label={t(($) => $.vars.from)}
              className="w-auto max-w-panel-xs"
              items={[{ value: "all", label: t(($) => $.vars.fromAll) }, ...scopes.map((s) => ({ value: s, label: t(($) => $.vars.fromOnly, { from: scopeWord(s) }) }))]}
              value={shownFrom}
              onValueChange={(v) => setOnly(v as Scope | "all")}
            >
              <SelectItem value="all">{t(($) => $.vars.all)}</SelectItem>
              {scopes.map((s) => (
                <SelectItem key={s} value={s}>
                  {scopeWord(s)}
                </SelectItem>
              ))}
            </Select>
            <Button appearance="subtle" onClick={() => setImporting(true)}>
              <Icon icon={ArrowImport} /> {t(($) => $.vars.import)}
            </Button>
            <Button appearance="secondary" disabled={adding !== null} onClick={start}>
              <Icon icon={Add} /> {t(($) => $.vars.addShort)}
            </Button>
          </div>
          <div ref={table}>
            <Table aria-label={t(($) => $.vars.valuesFor, { env: env.name })} size="small" tableClassName="table-fixed" resizable={false}>
              <colgroup>
                <col className="w-1/5" />
                <col className="w-3/10" />
                <col className="w-3/20" />
                <col />
                <col className="w-1/16" />
              </colgroup>
              <TableHeader>
                <TableRow>
                  <TableHead>{t(($) => $.request.colName)}</TableHead>
                  <TableHead>{t(($) => $.request.colValue)}</TableHead>
                  <TableHead>{t(($) => $.request.colType)}</TableHead>
                  <TableHead>{t(($) => $.vars.from)}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t(($) => $.vars.actions)}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {adding ? (
                  <>
                    <TableRow data-testid="adding-variable">
                      <TableCell>
                        <Input size="small" autoFocus aria-label={t(($) => $.vars.newName)} aria-invalid={wrong.name !== undefined || undefined} className="font-mono" spellCheck={false} placeholder={t(($) => $.request.colName)} value={adding.name} onValueChange={(name) => setAdding({ ...adding, name: name.trim(), ...(isSecretName(name) && !isSecretName(adding.name) && adding.keep === "mine" ? { keep: "secret" as const, type: "text" as const } : {}) })} onKeyDown={(e) => e.key === "Enter" && void addVariable()} />
                      </TableCell>
                      <TableCell>
                        {adding.keep === "secret" ? (
                          <PasswordInput size="small" aria-label={t(($) => $.vars.newValue)} aria-invalid={wrong.value !== undefined || undefined} autoComplete="off" value={adding.value} onValueChange={(value) => setAdding({ ...adding, value })} onKeyDown={(e) => e.key === "Enter" && void addVariable()} />
                        ) : (
                          <Input size="small" aria-label={t(($) => $.vars.newValue)} aria-invalid={wrong.value !== undefined || undefined} className="font-mono" spellCheck={false} value={adding.value} onValueChange={(value) => setAdding({ ...adding, value })} onKeyDown={(e) => e.key === "Enter" && void addVariable()} />
                        )}
                      </TableCell>
                      <TableCell>
                        <Select size="small" aria-label={t(($) => $.request.colType)} items={typeItems} value={adding.type} disabled={adding.keep === "secret"} onValueChange={(v) => setAdding({ ...adding, type: v as ValueType })}>
                          {typeItems.map((i) => (
                            <SelectItem key={i.value} value={i.value}>
                              {i.label}
                            </SelectItem>
                          ))}
                        </Select>
                      </TableCell>
                      <TableCell>
                        <Select size="small" aria-label={t(($) => $.vars.keepIn)} items={[...keeps, ...sharedKeeps]} value={adding.keep} onValueChange={(v) => setAdding({ ...adding, keep: v as Keep, ...(v === "secret" ? { type: "text" as const } : {}) })}>
                          {keeps.map((k) => (
                            <SelectItem key={k.value} value={k.value}>
                              {k.label}
                            </SelectItem>
                          ))}
                          {sharedKeeps.length > 0 ? <SelectSeparator /> : null}
                          {sharedKeeps.map((k) => (
                            <SelectItem key={k.value} value={k.value}>
                              {k.label}
                            </SelectItem>
                          ))}
                        </Select>
                      </TableCell>
                      <TableCell />
                    </TableRow>
                    <TableRow data-testid="adding-buttons">
                      <TableCell colSpan={5} wrap className="max-w-none">
                        <span className="flex flex-wrap items-center gap-inline-sm py-stack-xs">
                          <Button size="small" appearance="primary" loading={saving} onClick={() => void addVariable()}>
                            {t(($) => $.vars.addShort)}
                          </Button>
                          <Button size="small" appearance="subtle" disabled={saving} onClick={() => setAdding(null)}>
                            {t(($) => $.auth.cancel)}
                          </Button>
                          {wrong.name || wrong.value ? (
                            <span role="alert" className="text-caption-1 text-danger-fg">
                              {wrong.name ?? wrong.value}
                            </span>
                          ) : null}
                        </span>
                      </TableCell>
                    </TableRow>
                  </>
                ) : null}
                {rows.map((g) => {
                  const bad = problem?.name === g.name ? problem.message : undefined;
                  const over = ["mine", "mineBase", "every"].includes(g.from) && g.places.some((p) => SHARED.includes(p.from));
                  const hides = g.places.slice(1).map((p) => t(($) => $.vars.hides, { from: from(p), value: valueText(p.value) }));
                  return (
                    <TableRow key={g.name} data-variable={g.name} data-source={over ? "over" : g.from}>
                      <TableCell className="font-mono" title={g.name}>
                        {g.name}
                      </TableCell>
                      <TableCell>{g.from === "secret" ? <span className="px-inset-sm font-mono text-fg-muted">{"•".repeat(3)}</span> : <ValueCell name={g.name} value={g.places[0]!.value} onChange={(v) => set(g.name, v)} problem={bad} />}</TableCell>
                      <TableCell>{typeWord(typeOf(g.places[0]!.value))}</TableCell>
                      <TableCell title={[from(g), ...hides].join("\n")}>
                        <span className={`flex min-w-0 items-center gap-inline-xs ${over ? "text-accent-subtle-fg" : ""}`}>
                          <Icon icon={iconOf(g.from)} size="sm" />
                          <span className="truncate">{over && g.from === "mine" ? t(($) => $.vars.over) : from(g)}</span>
                        </span>
                      </TableCell>
                      <TableCell className="px-inline-xs text-end">{menu(g)}</TableCell>
                    </TableRow>
                  );
                })}
                {filtering
                  ? null
                  : unset.map((name) => (
                      <TableRow key={name} data-variable={name} data-source="none">
                        <TableCell className="font-mono" title={name}>
                          {name}
                        </TableCell>
                        <TableCell>{items.some((i) => i.kind === "secret" && i.name === name) ? null : <ValueCell name={name} value={undefined} onChange={(v) => set(name, v)} problem={undefined} />}</TableCell>
                        <TableCell />
                        <TableCell>
                          <span className="flex items-center gap-inline-xs text-danger-fg">
                            <Icon icon={ErrorCircle} size="sm" /> {t(($) => $.vars.notSet)}
                          </span>
                        </TableCell>
                        <TableCell />
                      </TableRow>
                    ))}
              </TableBody>
            </Table>
          </div>
          {rows.length === 0 && filtering && !adding ? <NoMatch title={t(($) => $.vars.noMatch)} onClear={() => (setQuery(""), setOnly("all"))} /> : null}
          {suspect ? (
            <Alert intent="warning" icon={<Icon icon={LockClosed} />} data-testid="looks-secret">
              <AlertTitle>{t(($) => $.vars.looksSecret, { name: suspect.name })}</AlertTitle>
              <AlertDescription>{t(($) => $.vars.looksSecretLine)}</AlertDescription>
              <AlertActions>
                <Button size="small" appearance="secondary" onClick={() => void makeSecret(suspect)}>
                  <Icon icon={LockClosed} /> {t(($) => $.vars.makeSecret, { env: env.name })}
                </Button>
                <Button size="small" appearance="subtle" onClick={() => setAsText(new Set([...asText, suspect.name]))}>
                  {t(($) => $.vars.keepAsText)}
                </Button>
              </AlertActions>
            </Alert>
          ) : null}
          <p className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
            <Icon icon={Info} size="sm" /> {t(($) => $.vars.plainText)}
          </p>
        </section>
      ) : null}
      {edited ? <ValueDialog name={edited.name} secret={edited.from === "secret"} value={edited.places[0]!.value} onClose={() => setEditing(null)} onSave={async (value) => (edited.from === "secret" ? setSecret(edited.name, String(value)) : set(edited.name, value))} /> : null}
      {picked ? <VaultPickDialog client={client} connId={connId} start={referencesIn(picked.value ?? "")[0]} onClose={() => setPicking(null)} onPick={(reference) => set(picked.name, `{{${reference}}}`)} /> : null}
      {importing && env ? <VariableImport client={client} connId={connId} env={env} envs={envs} given={given} variables={vars} onVariables={(next) => save(next)} onSecrets={(saved) => setMine([...mine.filter((m) => !saved.some((s) => s.field === m.field)), ...saved])} onClose={() => setImporting(false)} /> : null}
    </div>
  );
}
