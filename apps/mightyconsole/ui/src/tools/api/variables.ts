// The variables a request can use, each with its value and where it comes from (DOC-30 §3.7; mockup
// api-request r-vars). The order is the server's at send: a secret, mine for the environment, mine
// for every one, the folders', the environment's shared ones.
import type { ApiMineSecret, JsonValue } from "@/gen/api";
import type { Environment } from "./profile";

/** The values made at send time (DOC-30 §3.17.3), offered after `{{$`. */
export const DYNAMIC_VALUES = ["$uuid", "$timestamp", "$isoTimestamp", "$randomInt", "$randomString", "$randomEmail", "$randomName"] as const;

/** Variables of one place: a string is text, any other value keeps its type (DOC-40 §4.3). */
export type Values = Record<string, JsonValue>;

/** A value as a request holds it (the server's `text`). */
export const valueText = (value: JsonValue | undefined): string => (value === undefined || value === null ? "" : typeof value === "string" ? value : JSON.stringify(value));

export const valueRows = (values: Values): { key: string; value: string }[] => Object.entries(values).map(([key, value]) => ({ key, value: valueText(value) }));

/** The edited rows over `before`: a value whose text was not changed keeps its type, under a new name too. */
export function fromRows(before: Values, rows: readonly { key: string; value: string }[]): Values {
  const old = Object.values(before);
  return Object.fromEntries(rows.map((r, n) => [r.key, [before[r.key], old[n]].find((v) => v !== undefined && valueText(v) === r.value) ?? r.value]));
}

export interface Given {
  name: string;
  /** Not there for a secret, which is never shown, and for a value made at send time. */
  value?: string;
  from: "secret" | "mine" | "folder" | "shared" | "dynamic";
}

export function variablesOf({ env, mine, folder, mineSecrets, storedSecrets }: {
  env: Environment | undefined;
  /** My values by environment id, `*` for every one. */
  mine: Readonly<Record<string, Values>>;
  folder: Values;
  mineSecrets: readonly Pick<ApiMineSecret, "field">[];
  storedSecrets: readonly string[];
}): Given[] {
  const prefix = `environments.${env?.id ?? ""}.variables.`;
  const secrets = [...mineSecrets.map((s) => s.field), ...storedSecrets].filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
  const out = new Map<string, Given>();
  const add = (values: Values | undefined, from: Given["from"]) => {
    for (const [name, value] of Object.entries(values ?? {})) if (!out.has(name)) out.set(name, { name, value: valueText(value), from });
  };
  for (const name of secrets) out.set(name, { name, from: "secret" });
  add(mine[env?.id ?? ""], "mine");
  add(mine["*"], "mine");
  add(folder, "folder");
  add(env?.variables, "shared");
  return [...[...out.values()].sort((a, b) => a.name.localeCompare(b.name)), ...DYNAMIC_VALUES.map((name) => ({ name, from: "dynamic" as const }))];
}

/** What is typed of a variable at the caret: `{{acc|` starts at the braces; null when none is open. */
export function typedVariable(text: string, caret: number): { start: number; typed: string } | null {
  const open = /\{\{(\$?[A-Za-z0-9_.-]*)$/.exec(text.slice(0, caret));
  return open && { start: open.index, typed: open[1]! };
}

/** The ones that match what is typed: those that start with it, then those that hold it. */
export function matching(all: readonly Given[], typed: string): Given[] {
  const low = typed.toLowerCase();
  const at = (g: Given) => g.name.toLowerCase().indexOf(low);
  return [...all.filter((g) => at(g) === 0), ...all.filter((g) => at(g) > 0)];
}
