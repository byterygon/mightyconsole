// The query builder's edits of the text (DOC-41 §5.2): each result is a valid document of the schema,
// and what stood around the edit stays as it was typed.
import { describe, expect, test } from "vitest";
import { problems, schemaOf } from "@/tools/api/graphql";
import { argumentOf, find, opened, search, setArgument, tick } from "@/tools/api/graphql-build";
import { SDL } from "./support/graphql";

const schema = schemaOf(SDL);
const place = { schema, operation: null, kind: "query" as const };
const lines = (...l: string[]) => l.join("\n");
const on = (text: string, path: string[], at = place) => tick(text, at, path, true);
const off = (text: string, path: string[], at = place) => tick(text, at, path, false);
const valid = (text: string) => (expect(problems(text, schema).filter((p) => p.severity === "error")).toEqual([]), text);

describe("ticking a field", () => {
  test("into an empty document: the operation, what it cannot do without, and a first field", () => {
    expect(valid(on("", ["account", "payments", "nodes"]))).toBe(lines("query ($id: ID!) {", "  account(id: $id) {", "    payments {", "      nodes {", "        id", "      }", "    }", "  }", "}", ""));
    expect(valid(on("# mine\n", ["refund"], { ...place, kind: "mutation" as never }))).toBe(lines("# mine", "", "mutation ($payment: ID!) {", "  refund(payment: $payment) {", "    id", "  }", "}", ""));
  });
  test("keeps the layout, the comments and {{name}}", () => {
    const text = lines("query A {", "  # the account", "  account(id: {{id}}) {", "    name # shown", "  }", "}");
    expect(valid(on(text, ["account", "iban"]))).toBe(text.replace("# shown\n", "# shown\n    iban\n"));
    expect(valid(on("{ account(id: 1) { name } }", ["account", "payments"]))).toBe("{ account(id: 1) { name payments { pageInfo } } }".replace("pageInfo", "__typename"));
  });
  test("one that is there changes nothing, nor does a document that cannot be read", () => {
    expect(on("{ account(id: 1) { name } }", ["account", "name"])).toBe("{ account(id: 1) { name } }");
    expect(on("{ account(", ["account", "name"])).toBe("{ account(");
  });
  test("a variable of the same type is used again, one of another type gets another name", () => {
    expect(valid(on("query A($id: ID!) { payments { __typename } }", ["account"]))).toBe("query A($id: ID!) { payments { __typename } account(id: $id) { id } }");
    expect(valid(on("query A($text: ID!) { account(id: $text) { name } }", ["search"]))).toBe('query A($text: ID!, $text2: String!) { account(id: $text) { name } search(text: $text2) { __typename } }');
    expect(valid(on("{ payments { __typename } }", ["account"]))).toBe("query ($id: ID!) { payments { __typename } account(id: $id) { id } }");
  });
  test("the types of a union", () => {
    expect(valid(on('{ search(text: "a") { __typename } }', ["search", "on Payment", "amount"]))).toBe('{ search(text: "a") { __typename ... on Payment { amount } } }');
  });
  test("in the operation that is chosen", () => {
    const two = "query A { payments { __typename } }\nquery B { payments { __typename } }";
    expect(on(two, ["payments", "nodes", "id"], { ...place, operation: "B" as never })).toBe("query A { payments { __typename } }\nquery B { payments { __typename nodes { id } } }");
  });
});

describe("taking a field out", () => {
  test("its line goes, and what is left empty goes with it", () => {
    const text = lines("query A {", "  account(id: 1) {", "    name", "    payments {", "      nodes {", "        id", "      }", "    }", "  }", "}");
    expect(valid(off(text, ["account", "payments", "nodes", "id"]))).toBe(lines("query A {", "  account(id: 1) {", "    name", "  }", "}"));
    expect(valid(off("{ account(id: 1) { id, name } }", ["account", "id"]))).toBe("{ account(id: 1) { name } }");
  });
  test("a variable nobody uses any more goes; the last field leaves a valid operation, which the next choice fills", () => {
    const text = "query A($id: ID!, $first: Int) { account(id: $id) { payments(first: $first) { __typename } name } }";
    const less = valid(off(text, ["account", "payments"]));
    expect(less).toBe("query A($id: ID!) { account(id: $id) { name } }");
    const none = valid(off(less, ["account"]));
    expect(none).toBe("query A { __typename }");
    expect(valid(on(none, ["payments"]))).toBe("query A { payments { __typename } }");
  });
});

describe("an argument", () => {
  const arg = (path: string[], name: string) => {
    const type = path[0] === "account" && path[1] ? schema.getType("Account") : schema.getQueryType();
    return (type as never as { getFields(): Record<string, { args: { name: string }[] }> }).getFields()[path.at(-1)!]!.args.find((a) => a.name === name) as never;
  };
  const set = (text: string, path: string[], name: string, value: string) => setArgument(text, place, path, arg(path, name), value);
  test("given, changed, taken out; a new variable is defined, an unused one goes", () => {
    const text = "query A { account(id: 1) { payments { __typename } } }";
    const first = valid(set(text, ["account", "payments"], "first", "$first")!);
    expect(first).toBe("query A($first: Int) { account(id: 1) { payments(first: $first) { __typename } } }");
    expect(argumentOf(first, find(opened(first, null)!.operation, ["account", "payments"]), "first")).toBe("$first");
    const both = valid(set(first, ["account", "payments"], "after", '"x"')!);
    expect(both).toContain('payments(first: $first, after: "x")');
    expect(valid(set(both, ["account", "payments"], "first", "10")!)).toBe('query A { account(id: 1) { payments(first: 10, after: "x") { __typename } } }');
    expect(valid(set(set(both, ["account", "payments"], "first", "")!, ["account", "payments"], "after", " ")!)).toBe(text);
    expect(set(text, ["account", "payments"], "first", "{{n}}")).toContain("payments(first: {{n}})");
  });
  test("what is not a value is refused", () => {
    for (const value of ['"abc', "1) { x", "[1"]) expect(set("{ account(id: 1) { name } }", ["account"], "id", value), value).toBeNull();
  });
});

test("search finds fields by their name, nearest first, and does not go in circles", () => {
  expect(search(schema, "query", "amount", 3)).toEqual([["payments", "nodes", "amount"], ["payments", "nodes", "amountRefunded"], ["search", "on Payment", "amount"]]);
  expect(search(schema, "query", "zzz", 3)).toEqual([]);
});
