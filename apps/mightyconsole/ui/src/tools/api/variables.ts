// The variables a request can use, each with its value, where it comes from and what it hides
// (DOC-40 §4.1; mockup api-auth v-tab, v-hint). The order is the server's at send: my secret, mine
// for the environment, mine for the ones it builds on, mine for every one, the request's own, its
// folders', the shared ones of the environment and of the ones it builds on, the API's, mine for
// all my APIs.
import type { ApiMineSecret, JsonValue } from "@/gen/api";
import { DYNAMIC_VALUES } from "./dynamic";
import type { Environment } from "./profile";

/** Variables of one place: a string is text, any other value keeps its type (DOC-40 §4.3). */
export type Values = Record<string, JsonValue>;

/** My values for every environment of an API, beside those by environment id. */
export const EVERY = "*";

/** A value as a request holds it (the server's `text`). */
export const valueText = (value: JsonValue | undefined): string => (value === undefined || value === null ? "" : typeof value === "string" ? value : JSON.stringify(value));

export const valueRows = (values: Values): { key: string; value: string }[] => Object.entries(values).map(([key, value]) => ({ key, value: valueText(value) }));

/** The edited rows over `before`: a value whose text was not changed keeps its type, under a new name too. */
export function fromRows(before: Values, rows: readonly { key: string; value: string }[]): Values {
  const old = Object.values(before);
  return Object.fromEntries(rows.map((r, n) => [r.key, [before[r.key], old[n]].find((v) => v !== undefined && valueText(v) === r.value) ?? r.value]));
}

/** What a value is in the table: text, a number, true or false, or any other JSON. */
export const VALUE_TYPES = ["text", "number", "boolean", "json"] as const;
export type ValueType = (typeof VALUE_TYPES)[number];
export const typeOf = (value: JsonValue | undefined): ValueType => (value === undefined || typeof value === "string" ? "text" : typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "json");

/** `text` as a value of `type`; undefined when it is none. */
export function valueFrom(text: string, type: ValueType): JsonValue | undefined {
  if (type === "text") return text;
  try {
    const value = JSON.parse(text) as JsonValue;
    if (type === "json") return value;
    return typeof value === type && (type !== "number" || Number.isFinite(value)) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a name can be a variable's (the server's `is_variable`). */
export const isVariableName = (name: string) => /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(name);

/** Whether a name or a question is of a secret (the server's `is_secret_name`, detect.rs). */
export function isSecretName(name: string): boolean {
  const low = name.toLowerCase();
  const joined = low.replace(/[^\p{L}\p{N}]/gu, "");
  return (
    ["password", "passwd", "passphrase", "secret", "token", "apikey", "accesskey", "privatekey", "credential", "authorization"].some((w) => joined.includes(w)) ||
    low.includes("mật khẩu") ||
    low.split(/[^\p{L}\p{N}]/u).some((w) => ["pass", "pwd", "pin", "otp"].includes(w))
  );
}

/** Where a value is kept, the first that counts first. */
export const SCOPES = ["secret", "mine", "mineBase", "every", "request", "folder", "shared", "base", "api", "allApis"] as const;
export type Scope = (typeof SCOPES)[number];

/** One place that has a value for a name. */
export interface Place {
  from: Scope;
  /** The environment or folder it is kept with, when that is not the active environment. */
  of?: string;
  /** The key the value is kept under: an environment's id for one of mine. */
  key?: string;
  /** Not there for a secret, which is never shown. */
  value?: JsonValue;
}

export interface Given {
  name: string;
  /** What is sent, as text. Not there for a secret; a made value has its sample. */
  value?: string;
  from: Scope | "dynamic";
  of?: string;
  /** Every place that has the name: the one that counts, then those it hides. */
  places: Place[];
}

/** An environment, then those it builds on (the server's `chain`: four at most). */
export function chainOf(envs: readonly Environment[], id: string | undefined): Environment[] {
  const out: Environment[] = [];
  let next = envs.find((e) => e.id === id);
  while (next && out.length < 4 && !out.includes(next)) {
    out.push(next);
    const base: string | undefined = next.base;
    next = base === undefined ? undefined : envs.find((e) => e.id === base);
  }
  return out;
}

export interface Around {
  envs: readonly Environment[];
  /** The active environment's id. */
  env: string | undefined;
  /** My values by environment id, `*` for every one. */
  mine: Readonly<Record<string, Values>>;
  request?: Values;
  folder?: Values;
  /** The name of the folder each of `folder` is from. */
  folderOf?: Readonly<Record<string, string>>;
  /** The API's shared ones, for every environment. */
  api?: Values;
  /** Mine for all my APIs. */
  allApis?: Values;
  mineSecrets: readonly Pick<ApiMineSecret, "field">[];
  storedSecrets: readonly string[];
}

export function variablesOf({ envs, env, mine, request, folder, folderOf, api, allApis, mineSecrets, storedSecrets }: Around): Given[] {
  const chain = chainOf(envs, env);
  const [active, ...bases] = chain;
  const prefix = `environments.${env ?? ""}.variables.`;
  const out = new Map<string, Place[]>();
  const put = (name: string, place: Place) => void out.set(name, [...(out.get(name) ?? []), place]);
  const add = (values: Values | undefined, from: Scope, more: (name: string) => Partial<Place> = () => ({})) => {
    for (const [name, value] of Object.entries(values ?? {})) put(name, { from, ...more(name), value });
  };
  for (const field of new Set([...mineSecrets.map((s) => s.field), ...storedSecrets])) if (field.startsWith(prefix)) put(field.slice(prefix.length), { from: "secret" });
  if (active) add(mine[active.id], "mine", () => ({ key: active.id }));
  for (const b of bases) add(mine[b.id], "mineBase", () => ({ of: b.name, key: b.id }));
  add(mine[EVERY], "every", () => ({ key: EVERY }));
  add(request, "request");
  add(folder, "folder", (name) => (folderOf?.[name] ? { of: folderOf[name] } : {}));
  add(active?.variables, "shared");
  for (const b of bases) add(b.variables, "base", () => ({ of: b.name }));
  add(api, "api");
  add(allApis, "allApis");
  const given = [...out].map(([name, places]): Given => {
    const { from, of, value } = places[0]!;
    return { name, ...(value === undefined ? {} : { value: valueText(value) }), from, ...(of === undefined ? {} : { of }), places };
  });
  return [...given.sort((a, b) => a.name.localeCompare(b.name)), ...Object.entries(DYNAMIC_VALUES).map(([name, value]) => ({ name, value, from: "dynamic" as const, places: [] }))];
}

/** What is typed of a variable at the caret: `{{acc|` starts at the braces; null when none is open. */
export function typedVariable(text: string, caret: number): { start: number; typed: string } | null {
  const open = /\{\{(\$?[A-Za-z0-9_.-]*)$/.exec(text.slice(0, caret));
  return open && { start: open.index, typed: open[1]! };
}

/** The whole `{{name}}` around `offset`, without its braces; null when there is none. */
export function variableAt(text: string, offset: number): { start: number; end: number; name: string } | null {
  for (const m of text.matchAll(/\{\{([^{}\n]+)\}\}/g)) if (m.index <= offset && offset <= m.index + m[0].length) return { start: m.index, end: m.index + m[0].length, name: m[1]!.trim() };
  return null;
}

/** The variable `{{name}}` stands for: the one so named, else the one whose JSON it reads (`limits.currency`, `rows[0].id`). */
export function variableNamed(all: readonly Given[], name: string): Given | undefined {
  const exact = all.find((g) => g.name === name);
  if (exact) return exact;
  return all.filter((g) => name.startsWith(`${g.name}.`) || name.startsWith(`${g.name}[`)).sort((a, b) => b.name.length - a.name.length)[0];
}

/** The ones that match what is typed: those that start with it, then those that hold it. The made values are many: one is there by the start of its name, `$` or not. */
export function matching(all: readonly Given[], typed: string): Given[] {
  const low = typed.toLowerCase();
  const at = (g: Given) => g.name.toLowerCase().indexOf(low);
  return [...all.filter((g) => at(g) === 0), ...all.filter((g) => (g.from === "dynamic" ? at(g) === 1 : at(g) > 0))];
}
