// The builder's edits keep what was typed around them: comments, brackets in comments, layout.
import { buildSchema, parse } from "graphql";
import { describe, expect, test } from "vitest";
import { find, opened, rootOf, setArgument, tick, under } from "@/tools/api/graphql-build";
import { SDL } from "./support/graphql";

const schema = buildSchema(SDL);
const place = { schema, operation: null, kind: "query" as const };
const off = (text: string, ...path: string[]) => tick(text, place, path, false);
const on = (text: string, ...path: string[]) => tick(text, place, path, true);
const clear = (text: string, path: string[], name: string, value = "") => {
  const field = path.reduce<{ type: Parameters<typeof under>[1]; field?: ReturnType<typeof under>["field"] }>((at, step) => under(schema, at.type, step), { type: rootOf(schema, "query") }).field!;
  return setArgument(text, place, path, field.args.find((a) => a.name === name)!, value)!;
};
const reads = (text: string) => (parse(text), text);

describe("a field out of the text", () => {
  test("the one after it is not drawn into a comment", () => {
    const text = "{ account(id: 1) {\n    # first\n    id, name\n    iban\n} }";
    expect(off(text, "account", "id")).toBe("{ account(id: 1) {\n    # first\n    name\n    iban\n} }");
    expect(off(text, "account", "name")).toBe("{ account(id: 1) {\n    # first\n    id\n    iban\n} }");
    expect(off(text, "account", "iban")).toBe("{ account(id: 1) {\n    # first\n    id, name\n} }");
  });
  test("the ones beside it do not become one word", () => {
    expect(off("{ account(id: 1) { id name,iban } }", "account", "name")).toBe("{ account(id: 1) { id iban } }");
    expect(off("{ account(id: 1) { id, name } }", "account", "name")).toBe("{ account(id: 1) { id } }");
    expect(off("{ account(id: 1) { id name# the name\n} }", "account", "name")).toBe("{ account(id: 1) { id # the name\n} }");
    expect(off("{\r\n  payments { __typename }\r\n  account(id: 1) { id }\r\n}", "account")).toBe("{\r\n  payments { __typename }\r\n}");
  });
});

describe("a variable that nobody uses any more", () => {
  test("the only one goes with its brackets; the comment beside it stays", () => {
    const out = reads(off("query Q(\n  # the account's id\n  $id: ID!\n) {\n  account(id: $id) { id }\n}", "account"));
    expect(out).toBe("query Q\n  # the account's id\n {\n  __typename\n}");
    expect(reads(off("query Q ($id: ID!) { account(id: $id) { id } }", "account"))).toBe("query Q { __typename }");
  });
  test("a bracket in a comment is not the end", () => {
    const out = reads(off("query Q($id: ID! # (one :)\n) { account(id: $id) { id } }", "account"));
    expect(out).toBe("query Q # (one :)\n { __typename }");
  });
  test("the comments between the others stay", () => {
    const text = "query Q(\n  # one\n  $id: ID!\n  # how many\n  $first: Int # (at most)\n) {\n  account(id: $id) { id }\n  payments(first: $first) { __typename }\n}";
    expect(reads(off(text, "account"))).toBe("query Q(\n  # one\n  # how many\n  $first: Int # (at most)\n) {\n  payments(first: $first) { __typename }\n}");
    expect(reads(off(text, "payments"))).toBe("query Q(\n  # one\n  $id: ID!\n  # how many\n  # (at most)\n) {\n  account(id: $id) { id }\n}");
  });
  test("several at once", () => {
    expect(reads(off("query Q($a: Int, $b: String, $id: ID!) { payments(first: $a, after: $b) { __typename } account(id: $id) { id } }", "payments"))).toBe("query Q($id: ID!) { account(id: $id) { id } }");
  });
});

describe("an argument", () => {
  test("comments and brackets in them stay", () => {
    expect(reads(clear("{ payments(\n  # how many\n  first: 1 # :)\n) { __typename } }", ["payments"], "first"))).toBe("{ payments\n  # how many\n  # :)\n { __typename } }");
    expect(reads(clear("{ payments(\n  # how many\n  first: 1, after: \"x\"\n  # end )\n) { __typename } }", ["payments"], "first"))).toBe("{ payments(\n  # how many\n  after: \"x\"\n  # end )\n) { __typename } }");
    expect(reads(clear("{ payments(first: 1) { __typename } }", ["payments"], "first"))).toBe("{ payments { __typename } }");
    expect(reads(clear("{ payments(first: 1 # )\n) { __typename } }", ["payments"], "after", '"x"'))).toBe('{ payments(first: 1, after: "x" # )\n) { __typename } }');
  });
});

describe("a field put into the text", () => {
  test("its argument is a variable of its own, not one another field has", () => {
    const out = reads(on("query Q($account: ID!) { payments { __typename } }", "account"));
    expect(out).toContain("account(id: $id)");
    expect(reads(on("query Q($id: ID!) { a: node(id: $id) payments { __typename } }", "account"))).toContain("query Q($id: ID!, $id2: ID!) {");
  });
  test("no second operation beside one that is not the chosen one", () => {
    const text = "query A { payments { __typename } }";
    expect(tick(text, { ...place, operation: "gone" }, ["account"], true)).toBe(text);
    expect(find(opened(text, "gone")!.operation, ["payments"])).toBeNull();
  });
});
