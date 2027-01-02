// The query builder's edits (DOC-41 §5.2; mockup api-protocols g-builder): a field ticked, taken out or
// given an argument becomes a small change of the text itself, so what was typed around it stays: its
// layout, its comments, its `{{variables}}`. What is ticked is read from the text each time.
// shortcut: a field that comes from a fragment, or stands twice under aliases, shows as the first one written in the operation itself; read fragments when somebody builds with them.
import { type ASTNode, type DocumentNode, type FieldNode, type GraphQLArgument, type GraphQLField, type GraphQLNamedType, type GraphQLSchema, type InlineFragmentNode, Kind, type OperationDefinitionNode, type SelectionSetNode, type Token, TokenKind, getNamedType, isCompositeType, isInterfaceType, isLeafType, isObjectType, isRequiredArgument, parse, parseValue, visit } from "graphql";
import { type OperationKind, standIns } from "./graphql";

/** From the operation down: a field's name, or `on Card` for a type of an interface or a union. */
export type Path = readonly string[];
type Picked = FieldNode | InlineFragmentNode;
interface Edit {
  from: number;
  to: number;
  text: string;
}
interface Place {
  schema: GraphQLSchema;
  /** The operation the builder shows, by name when there are several. */
  operation: string | null;
  /** Of a document without one: what is started. */
  kind: OperationKind;
}

const apply = (text: string, edits: readonly Edit[]) => [...edits].sort((a, b) => b.from - a.from).reduce((out, e) => out.slice(0, e.from) + e.text + out.slice(e.to), text);
const documentOf = (text: string): DocumentNode | null => (standIns(text).text.replace(/#.*|[\s,]/g, "") === "" ? { kind: Kind.DOCUMENT, definitions: [] } : parse(standIns(text).text));

/** The document as the builder shows it; null while it cannot be read. */
export function opened(text: string, operation: string | null): { document: DocumentNode; operation: OperationDefinitionNode | null } | null {
  try {
    const document = documentOf(text)!;
    const all = document.definitions.filter((d) => d.kind === Kind.OPERATION_DEFINITION);
    return { document, operation: (operation === null ? (all.length === 1 ? all[0] : null) : all.find((d) => d.name?.value === operation)) ?? null };
  } catch {
    return null;
  }
}

const isIt = (s: SelectionSetNode["selections"][number], step: string): s is Picked => (s.kind === Kind.FIELD ? s.name.value === step : s.kind === Kind.INLINE_FRAGMENT && s.typeCondition !== undefined && `on ${s.typeCondition.name.value}` === step);

/** What stands in the text for `path`; null when it is not ticked. */
export function find(operation: OperationDefinitionNode | null, path: Path): Picked | null {
  let set: SelectionSetNode | undefined = operation?.selectionSet;
  let at: Picked | null = null;
  for (const step of path) {
    at = set?.selections.find((s): s is Picked => isIt(s, step)) ?? null;
    if (!at) return null;
    set = at.selectionSet;
  }
  return at;
}

export const rootOf = (schema: GraphQLSchema, kind: OperationKind) => (kind === "query" ? schema.getQueryType() : kind === "mutation" ? schema.getMutationType() : schema.getSubscriptionType());

/** The field a step names, and the type under it. */
export function under(schema: GraphQLSchema, type: GraphQLNamedType | null | undefined, step: string): { field: GraphQLField<unknown, unknown> | null; type: GraphQLNamedType | undefined } {
  if (step.startsWith("on ")) return { field: null, type: schema.getType(step.slice(3)) };
  const field = isObjectType(type) || isInterfaceType(type) ? type.getFields()[step] : undefined;
  return { field: field ?? null, type: field && getNamedType(field.type) };
}

/** What a field with fields of its own starts with: its id, else its first single value. */
function firstOf(type: GraphQLNamedType): string {
  if (!isObjectType(type) && !isInterfaceType(type)) return "__typename";
  const single = Object.values(type.getFields()).filter((f) => isLeafType(getNamedType(f.type)) && !f.args.some(isRequiredArgument) && f.deprecationReason == null);
  return (single.find((f) => f.name === "id") ?? single[0])?.name ?? "__typename";
}

const variablesOf = (document: DocumentNode, defined: boolean): Set<string> => {
  const out = new Set<string>();
  visit(document, {
    VariableDefinition: (node) => (defined ? void out.add(node.variable.name.value) : undefined),
    Variable: (node, key) => void (!defined && key !== "variable" && out.add(node.name.value)),
  });
  return out;
};

/** One of several out of the text: with its comma, and its line when nothing else is on it. Comments stay, on lines of their own. */
function cut(text: string, { start, end }: { start: number; end: number }): Edit {
  const line = text.lastIndexOf("\n", start - 1) + 1;
  const comma = /^[ \t]*,/.exec(text.slice(end))?.[0].length ?? 0;
  const to = end + comma;
  if (text.slice(line, start).trim() === "") {
    const rest = /^[ \t]*\r?\n/.exec(text.slice(to));
    return rest ? { from: line, to: to + rest[0].length, text: "" } : { from: start, to: to + /^[ \t]*/.exec(text.slice(to))![0].length, text: "" };
  }
  const from = start - (comma > 0 ? /[ \t]*$/ : /,?[ \t]*$/).exec(text.slice(line, start))![0].length;
  if (text[from - 1] === "(") return { from, to: to + /^[ \t]*(?!#)/.exec(text.slice(to))![0].length, text: "" };
  return { from, to, text: /^[\s)}]/.test(text.slice(to)) ? "" : " " };
}

/** `node` out of the list `all` in brackets; the brackets go with the last one, a comment in them stays. */
function takeOut(text: string, all: readonly ASTNode[], node: ASTNode): Edit[] {
  if (all.length > 1) return [cut(text, node.loc!)];
  let comments = false;
  const beside = (from: Token, way: "prev" | "next") => {
    let at = from[way]!;
    for (; at.kind === TokenKind.COMMENT; at = at[way]!) comments = true;
    return at;
  };
  const open = beside(node.loc!.startToken, "prev");
  const close = beside(node.loc!.endToken, "next");
  if (comments) return [{ from: open.start, to: open.end, text: "" }, cut(text, node.loc!), { from: close.start, to: close.end, text: "" }];
  return [{ from: open.start - /[ \t]*$/.exec(text.slice(0, open.start))![0].length, to: close.end, text: "" }];
}

/** The definitions of `wanted` put into the operation's head. */
function define(operation: OperationDefinitionNode, wanted: readonly [string, string][]): Edit[] {
  if (wanted.length === 0) return [];
  const text = wanted.map(([name, type]) => `$${name}: ${type}`).join(", ");
  const last = operation.variableDefinitions?.at(-1);
  if (last) return [{ from: last.loc!.end, to: last.loc!.end, text: `, ${text}` }];
  const start = operation.loc!.start;
  if (start === operation.selectionSet.loc!.start) return [{ from: start, to: start, text: `query (${text}) ` }];
  const at = operation.name?.loc!.end ?? start + operation.operation.length;
  return [{ from: at, to: at, text: `${operation.name ? "" : " "}(${text})` }];
}

/** The field or fragment `path` put into the text, with the arguments it cannot do without as variables. */
function add(text: string, { schema, operation: name, kind }: Place, path: Path): string {
  const now = opened(text, name);
  if (!now) return text;
  const { operation } = now;
  // Which one is meant is not clear: another beside them is not it.
  if (!operation && now.document.definitions.some((d) => d.kind === Kind.OPERATION_DEFINITION)) return text;
  const root = rootOf(schema, operation?.operation ?? kind);
  let depth = path.length;
  while (depth > 0 && !find(operation, path.slice(0, depth))) depth--;
  if (depth === path.length) return text;
  const types: { field: GraphQLField<unknown, unknown> | null; type: GraphQLNamedType | undefined }[] = [];
  let type: GraphQLNamedType | null | undefined = root;
  for (const step of path) {
    const next = under(schema, type, step);
    types.push(next);
    type = next.type;
  }
  const defined = new Set((operation?.variableDefinitions ?? []).map((d) => d.variable.name.value));
  const wanted: [string, string][] = [];
  // Never one that is there: this field would run with another field's value.
  const variable = (arg: GraphQLArgument): string => {
    let as = arg.name;
    for (let n = 2; defined.has(as); n++) as = `${arg.name}${n}`;
    defined.add(as);
    wanted.push([as, String(arg.type)]);
    return as;
  };
  const over = depth === 0 ? operation?.selectionSet : find(operation, path.slice(0, depth))!.selectionSet;
  const parent = depth === 0 ? null : find(operation, path.slice(0, depth))!;
  const lines = !over || text.slice(over.loc!.start, over.loc!.end).includes("\n");
  const indentAt = (at: number) => /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1))![0];
  const write = (n: number, indent: string): string => {
    const { field, type } = types[n]!;
    const args = (field?.args ?? []).filter(isRequiredArgument).map((a) => `${a.name}: $${variable(a)}`);
    const head = (field ? path[n]! : `... ${path[n]!}`) + (args.length > 0 ? `(${args.join(", ")})` : "");
    if (n === path.length - 1 && !(type && isCompositeType(type))) return head;
    const inner = n === path.length - 1 ? firstOf(type!) : write(n + 1, `${indent}  `);
    return lines ? `${head} {\n${indent}  ${inner}\n${indent}}` : `${head} { ${inner} }`;
  };
  if (!operation) {
    const body = write(0, "  ");
    const vars = wanted.map(([n, t]) => `$${n}: ${t}`).join(", ");
    const before = text.trimEnd();
    return `${before === "" ? "" : `${before}\n\n`}${kind}${vars === "" ? "" : ` (${vars})`} {\n  ${body}\n}\n`;
  }
  if (!over) {
    const indent = indentAt(parent!.loc!.start);
    const body = write(depth, `${indent}  `);
    return apply(text, [{ from: parent!.loc!.end, to: parent!.loc!.end, text: ` {\n${indent}  ${body}\n${indent}}` }, ...define(operation, wanted)]);
  }
  const close = over.loc!.end - 1;
  // The stand-in of an operation nothing was chosen in goes with the first choice.
  const only = over.selections.length === 1 ? over.selections[0]! : null;
  const placeholder = depth === 0 && only?.kind === Kind.FIELD && only.name.value === "__typename" ? only : null;
  const indent = indentAt(close);
  const body = write(depth, `${indent}  `);
  const from = placeholder ? placeholder.loc!.start : text.slice(0, close).trimEnd().length;
  // A comment before the brace ends with its line.
  const edit: Edit = placeholder ? { from, to: placeholder.loc!.end, text: body } : lines ? { from, to: close, text: `\n${indent}  ${body}\n${indent}` } : { from, to: close, text: ` ${body} ` };
  return apply(text, [edit, ...define(operation, wanted)]);
}

/** The definitions of variables that `before` used and `text` does not, taken out. */
function undefine(text: string, name: string | null, before: DocumentNode): string {
  const now = opened(text, name);
  if (!now?.operation) return text;
  const had = variablesOf(before, false);
  const has = variablesOf(now.document, false);
  const all = now.operation.variableDefinitions ?? [];
  const gone = all.find((d) => had.has(d.variable.name.value) && !has.has(d.variable.name.value));
  return gone ? undefine(apply(text, takeOut(text, all, gone)), name, before) : text;
}

function remove(text: string, { operation: name }: Place, path: Path): string {
  const now = opened(text, name);
  if (!now?.operation) return text;
  for (let depth = path.length; depth > 0; depth--) {
    const node = find(now.operation, path.slice(0, depth));
    const over = depth === 1 ? now.operation.selectionSet : find(now.operation, path.slice(0, depth - 1))?.selectionSet;
    if (!node || !over) return text;
    if (over.selections.length === 1 && depth > 1) continue;
    const { start, end } = node.loc!;
    if (over.selections.length === 1) return undefine(apply(text, [{ from: start, to: end, text: "__typename" }]), name, now.document);
    return undefine(apply(text, [cut(text, node.loc!)]), name, now.document);
  }
  return text;
}

/** `path` ticked or not. */
export const tick = (text: string, place: Place, path: Path, on: boolean): string => (on ? add(text, place, path) : remove(text, place, path));

/** The argument as it is written; empty when it is not given. */
export function argumentOf(text: string, node: Picked | null, name: string): string {
  const arg = node?.kind === Kind.FIELD ? node.arguments?.find((a) => a.name.value === name) : undefined;
  return arg ? text.slice(arg.value.loc!.start, arg.value.loc!.end) : "";
}

/** An argument given, changed or, empty, taken out; null when `value` is not a GraphQL value. A new `$variable` is defined with the argument's type. */
export function setArgument(text: string, { operation: name }: Place, path: Path, arg: GraphQLArgument, value: string): string | null {
  const now = opened(text, name);
  const node = now && find(now.operation, path);
  if (!now?.operation || node?.kind !== Kind.FIELD) return text;
  const given = value.trim();
  const all = node.arguments ?? [];
  const at = all.find((a) => a.name.value === arg.name);
  if (given === "") {
    if (!at) return text;
    return undefine(apply(text, takeOut(text, all, at)), name, now.document);
  }
  try {
    parseValue(standIns(given).text);
  } catch {
    return null;
  }
  const variable = /^\$(\w+)$/.exec(given)?.[1];
  const known = now.operation.variableDefinitions?.some((d) => d.variable.name.value === variable);
  const edit = at ? { from: at.value.loc!.start, to: at.value.loc!.end, text: given } : all.length > 0 ? { from: all.at(-1)!.loc!.end, to: all.at(-1)!.loc!.end, text: `, ${arg.name}: ${given}` } : { from: node.name.loc!.end, to: node.name.loc!.end, text: `(${arg.name}: ${given})` };
  return undefine(apply(text, [edit, ...(variable && !known ? define(now.operation, [[variable, String(arg.type)]]) : [])]), name, now.document);
}

/** The fields whose name holds `needle`, nearest first. */
export function search(schema: GraphQLSchema, kind: OperationKind, needle: string, most: number): Path[] {
  const out: Path[] = [];
  const root = rootOf(schema, kind);
  let now: { path: Path; type: GraphQLNamedType; seen: ReadonlySet<string> }[] = root ? [{ path: [], type: root, seen: new Set([root.name]) }] : [];
  // shortcut: at most this many types are walked, which is all of an ordinary schema four fields deep; index by type when that finds too little.
  let steps = 20_000;
  while (now.length > 0 && steps > 0) {
    const next: typeof now = [];
    for (const { path, type, seen } of now) {
      if (steps-- <= 0) break;
      for (const step of stepsOf(schema, type)) {
        const at = under(schema, type, step);
        if (step.toLowerCase().includes(needle) && out.push([...path, step]) >= most) return out;
        if (at.type && isCompositeType(at.type) && !seen.has(at.type.name) && path.length < 6) next.push({ path: [...path, step], type: at.type, seen: new Set([...seen, at.type.name]) });
      }
    }
    now = next;
  }
  return out;
}

/** What can be ticked under a type: its fields, then the types it may be. */
export const stepsOf = (schema: GraphQLSchema, type: GraphQLNamedType): string[] => [...(isObjectType(type) || isInterfaceType(type) ? Object.keys(type.getFields()) : []), ...(isCompositeType(type) && !isObjectType(type) ? schema.getPossibleTypes(type).map((p) => `on ${p.name}`) : [])];
