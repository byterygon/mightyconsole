// GraphQL in the browser (DOC-41 §5.2): the document read for its operations, checked and completed
// against the stored schema. Everything comes from the text and the copy; nothing is asked of the API.
// Loaded lazily (`useGraphql`), so that graphql and its language service stay out of the first bundle.
import { type DocumentNode, type GraphQLSchema, Kind, buildASTSchema, parse, visit } from "graphql";
import { Position, collectVariables, getAutocompleteSuggestions, getDiagnostics, getHoverInformation, getVariablesJSONSchema } from "graphql-language-service";
import type { CodeCompletionItem, CodeCompletionKind, CodeMarker } from "@/components/ui/code-editor";

export type OperationKind = "query" | "mutation" | "subscription";
export interface Operation {
  kind: OperationKind;
  name: string | null;
}
export interface Read {
  /** Null while the document cannot be read. */
  operations: Operation[] | null;
  /** An older server may read another operation: a block string holds a `"` (the server's `quote_in_block`). */
  twoWays: boolean;
}

/** The server checked the copy when it came, so it is not checked again here. */
export const schemaOf = (sdl: string): GraphQLSchema => buildASTSchema(parse(sdl, { noLocation: true }), { assumeValid: true, assumeValidSDL: true });

/** The digits before it, or the braces of an object that is only it, are part of the value. */
const VARIABLE = /(?<=:\s*)\{\{\{[^{}\n\r]+\}\}\}|-?[\d.]*\{\{[^{}\n\r]+\}\}/g;

/**
 * `{{name}}` is filled in when the query is sent, so it stands for anything: underscores of the same
 * length, which leave every place where it is (the server's `stand_ins`).
 */
export function standIns(text: string): { text: string; places: { start: number; end: number }[] } {
  const places: { start: number; end: number }[] = [];
  const out = text.replace(VARIABLE, (found: string, at: number) => {
    places.push({ start: at, end: at + found.length });
    return "_".repeat(found.length);
  });
  return { text: out, places };
}

const parsed = (text: string): DocumentNode | null => {
  try {
    return parse(standIns(text).text);
  } catch {
    return null;
  }
};

export function read(text: string): Read {
  const document = parsed(text);
  if (!document) return { operations: null, twoWays: false };
  let twoWays = false;
  visit(document, {
    StringValue(node) {
      if (node.block && node.loc && text.slice(node.loc.start + 3, node.loc.end - 3).includes('"')) twoWays = true;
    },
  });
  return { operations: document.definitions.flatMap((d) => (d.kind === Kind.OPERATION_DEFINITION ? [{ kind: d.operation, name: d.name?.value ?? null }] : [])), twoWays };
}

/** What is wrong with the document: its syntax, and against `schema` when there is one. */
export function problems(text: string, schema: GraphQLSchema | null): CodeMarker[] {
  const { text: readable, places } = standIns(text);
  const starts = [0];
  for (let i = 0; i < readable.length; i++) if (readable[i] === "\n") starts.push(i + 1);
  return getDiagnostics(readable, schema)
    .filter(({ range }) => {
      // Nobody knows yet what stands there.
      const from = (starts[range.start.line] ?? 0) + range.start.character;
      return !places.some((p) => from >= p.start && from < p.end);
    })
    .map((d) => ({ line: d.range.start.line + 1, column: d.range.start.character + 1, endLine: d.range.end.line + 1, endColumn: d.range.end.character + 1, message: d.message, severity: d.severity === 1 ? ("error" as const) : ("warning" as const) }));
}

/** The language server protocol's kinds that a completion here has. */
const KINDS: Record<number, CodeCompletionKind> = { 3: "keyword", 4: "keyword", 5: "field", 6: "variable", 12: "value", 13: "value", 20: "constant", 25: "type" };

export function complete(text: string, line: number, column: number, schema: GraphQLSchema): CodeCompletionItem[] {
  return getAutocompleteSuggestions(schema, standIns(text).text, new Position(line - 1, column - 1)).map((item, n) => ({
    label: item.label,
    kind: KINDS[item.kind ?? 0] ?? "text",
    detail: item.detail ?? item.labelDetails?.detail?.trim(),
    documentation: [item.deprecationReason, item.documentation].filter((x) => typeof x === "string" && x !== "").join("\n\n") || undefined,
    ...(item.insertText ? { insertText: item.insertText } : {}),
    ...(item.insertTextFormat === 2 ? { snippet: true } : {}),
    sortText: String(n).padStart(5, "0"),
  }));
}

/** What stands at a place, as plain text: the API's own words are never read as Markdown. */
export function hoverAt(text: string, line: number, column: number, schema: GraphQLSchema): string {
  const found = getHoverInformation(schema, standIns(text).text, new Position(line - 1, column - 1));
  return typeof found === "string" ? found.trim() : "";
}

/** The document's variable definitions as they are written, all its operations'; null while it cannot be read. */
export function variableDefinitions(text: string): string | null {
  const document = parsed(text);
  const readable = standIns(text).text;
  return document && document.definitions.flatMap((d) => (d.kind === Kind.OPERATION_DEFINITION ? (d.variableDefinitions ?? []) : [])).map(({ loc }) => readable.slice(loc!.start, loc!.end)).join(" ");
}

/** The JSON Schema of the document's variables; null while it cannot be read. */
export function variablesSchema(text: string, schema: GraphQLSchema): object | null {
  const document = parsed(text);
  return document && getVariablesJSONSchema(collectVariables(schema, document));
}

/** A place in the document for a path of an answer's error (`account.payments.nodes.1.amount`): the field, by its alias or name. */
export function placeOfPath(text: string, operation: string | null, path: readonly (string | number)[]): { line: number; column: number } | null {
  const document = parsed(text);
  if (!document) return null;
  const fragments = new Map(document.definitions.flatMap((d) => (d.kind === Kind.FRAGMENT_DEFINITION ? [[d.name.value, d] as const] : [])));
  const run = document.definitions.find((d) => d.kind === Kind.OPERATION_DEFINITION && (operation === null || d.name?.value === operation));
  type Node = Extract<DocumentNode["definitions"][number], { kind: Kind.OPERATION_DEFINITION }>["selectionSet"];
  const find = (set: Node | undefined, key: string, seen: ReadonlySet<string>): { loc?: { startToken: { line: number; column: number } } | undefined; selectionSet?: Node | undefined } | null => {
    for (const s of set?.selections ?? []) {
      if (s.kind === Kind.FIELD) {
        if ((s.alias ?? s.name).value === key) return s;
        continue;
      }
      const name = s.kind === Kind.FRAGMENT_SPREAD ? s.name.value : null;
      if (name !== null && seen.has(name)) continue;
      const found = find(name === null ? (s as { selectionSet: Node }).selectionSet : fragments.get(name)?.selectionSet, key, name === null ? seen : new Set([...seen, name]));
      if (found) return found;
    }
    return null;
  };
  let at = null as ReturnType<typeof find>;
  let set = run?.kind === Kind.OPERATION_DEFINITION ? run.selectionSet : undefined;
  for (const key of path) {
    if (typeof key === "number") continue;
    const next = find(set, key, new Set());
    if (!next) break;
    at = next;
    set = next.selectionSet;
  }
  return at?.loc ? { line: at.loc.startToken.line, column: at.loc.startToken.column } : null;
}
