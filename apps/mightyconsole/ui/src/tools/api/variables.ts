// The variables a request can use, each with its value and where it comes from (DOC-30 §3.7; mockup
// api-request r-vars). The order is the server's at send: a secret, mine for the environment, mine
// for every one, the folders', the environment's shared ones.
import type { ApiMineSecret } from "@/gen/api";
import type { Environment } from "./profile";

/** The values made at send time (DOC-30 §3.17.3), offered after `{{$`. */
export const DYNAMIC_VALUES = ["$uuid", "$timestamp", "$isoTimestamp", "$randomInt", "$randomString", "$randomEmail", "$randomName"] as const;

export interface Given {
  name: string;
  /** Not there for a secret, which is never shown, and for a value made at send time. */
  value?: string;
  from: "secret" | "mine" | "folder" | "shared" | "dynamic";
}

export function variablesOf({ env, mine, folder, mineSecrets, storedSecrets }: {
  env: Environment | undefined;
  /** My values by environment id, `*` for every one. */
  mine: Readonly<Record<string, Readonly<Record<string, string>>>>;
  folder: Readonly<Record<string, string>>;
  mineSecrets: readonly Pick<ApiMineSecret, "field">[];
  storedSecrets: readonly string[];
}): Given[] {
  const prefix = `environments.${env?.id ?? ""}.variables.`;
  const secrets = [...mineSecrets.map((s) => s.field), ...storedSecrets].filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
  const out = new Map<string, Given>();
  const add = (values: Readonly<Record<string, string>> | undefined, from: Given["from"]) => {
    for (const [name, value] of Object.entries(values ?? {})) if (!out.has(name)) out.set(name, { name, value, from });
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
