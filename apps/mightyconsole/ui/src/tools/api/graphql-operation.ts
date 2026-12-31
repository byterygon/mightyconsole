// Which operation of a GraphQL document a send runs, and who may send it (DOC-41 §5.2). The server
// reads the document again and decides; this only says it before.
import type { ApiGraphql } from "@/gen/api";
import type { Operation, Read } from "./graphql";
import type { Environment } from "./profile";

/** The operation that runs: the only one, or the one chosen by name; null when that is not clear. */
export function chosen({ operations }: Read, name: string | null | undefined): Operation | null {
  if (!operations) return null;
  if (name) return operations.find((o) => o.name === name) ?? null;
  return operations.length === 1 ? operations[0]! : null;
}

export type NeedsWrite = "mutation" | "unread" | "choose" | "quote" | "noAddress";

/** Why a send needs the right to write; null when the right to read is enough. */
export function needsWrite(read: Read, given: Pick<ApiGraphql, "operationName">, env: Pick<Environment, "graphqlUrl" | "subscriptionUrl"> | undefined, method: string): NeedsWrite | null {
  const operation = chosen(read, given.operationName);
  if (method === "GET") return null;
  if (!read.operations) return "unread";
  if (!operation) return "choose";
  if (operation.kind === "mutation") return "mutation";
  if (read.twoWays) return "quote";
  return env?.graphqlUrl || (operation.kind === "subscription" && env?.subscriptionUrl) ? null : "noAddress";
}

/** Where the environment sends it; undefined when that is the request's own path. */
export const addressOf = (env: Pick<Environment, "graphqlUrl" | "subscriptionUrl"> | undefined, operation: Operation | null): string | undefined => (operation?.kind === "subscription" && env?.subscriptionUrl) || env?.graphqlUrl || undefined;

/** The chosen name after an edit: an operation renamed in its place stays chosen, one that is gone is not. */
export function kept(before: readonly Operation[] | null, after: readonly Operation[] | null, name: string | null | undefined): string | null {
  if (!name || !after || after.some((o) => o.name === name)) return name ?? null;
  const at = before && before.length === after.length ? before.findIndex((o) => o.name === name) : -1;
  return after.length > 1 ? (after[at]?.name ?? null) : null;
}

export interface AnswerError {
  message: string;
  path: (string | number)[];
  line?: number;
  column?: number;
}

/** The `errors` of an answer, which may come with 200 (§5.2); empty when it has none. */
export function errorsOf(text: string): AnswerError[] {
  try {
    const { errors } = JSON.parse(text) as { errors?: unknown };
    if (!Array.isArray(errors)) return [];
    return errors.map((e: { message?: unknown; path?: unknown; locations?: { line?: unknown; column?: unknown }[] } | null) => {
      const at = Array.isArray(e?.locations) ? e.locations[0] : undefined;
      return {
        message: typeof e?.message === "string" ? e.message : "",
        path: Array.isArray(e?.path) ? e.path.filter((p): p is string | number => typeof p === "string" || typeof p === "number") : [],
        ...(typeof at?.line === "number" && typeof at.column === "number" ? { line: at.line, column: at.column } : {}),
      };
    });
  } catch {
    return [];
  }
}

/** `["account", "nodes", 1, "amount"]` as `account.nodes[1].amount`. */
export const pathText = (path: readonly (string | number)[]): string => path.map((p, n) => (typeof p === "number" ? `[${p}]` : n === 0 ? p : `.${p}`)).join("");
