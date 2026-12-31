// GraphQL read in the browser (DOC-41 §5.2): the operations of a document, what does not fit the
// stored schema, completion, hover, the JSON Schema of the variables, `{{name}}` standing for
// anything, and the place of an answer's error.
import { describe, expect, test } from "vitest";
import { complete, hoverAt, placeOfPath, problems, read, schemaOf, standIns, variablesSchema } from "@/tools/api/graphql";
import { SDL } from "./support/graphql";

const schema = schemaOf(SDL);
const QUERY = ["query PaymentsOfAccount($id: ID!, $first: Int = 10) {", "  account(id: $id) {", "    name", "    payments(first: $first) {", "      nodes { id status amount }", "    }", "  }", "}"].join("\n");

describe("the operations", () => {
  test("kinds and names; null while it cannot be read; {{name}} does not get in the way", () => {
    expect(read(QUERY).operations).toEqual([{ kind: "query", name: "PaymentsOfAccount" }]);
    expect(read("{ account(id: 1) { name } }").operations).toEqual([{ kind: "query", name: null }]);
    expect(read("query A { a } mutation B { b } fragment F on X { y }").operations).toEqual([{ kind: "query", name: "A" }, { kind: "mutation", name: "B" }]);
    expect(read("query A { account(id: {{accountId}}, n: 1{{n}}, o: {{{input}}}) { name } }").operations).toHaveLength(1);
    expect(read("query A {").operations).toBeNull();
    expect(read("").operations).toBeNull();
  });
  test('a block string with a quote may be read in two ways', () => {
    expect(read('{ a(x: """say "hi" there""") }').twoWays).toBe(true);
    expect(read('{ a(x: """plain""", y: "a \\" b") }').twoWays).toBe(false);
  });
});

describe("{{name}} in a document", () => {
  test("stands in for a value of the same length, with its number or its braces", () => {
    for (const text of ["a: {{x}}", "a: -12{{x}}", "a: {{{x}}}", 'a: "{{x}}"', "{ {{x}} }", "é: {{x}}, b: {{yy}}"]) {
      const out = standIns(text);
      expect(out.text).toHaveLength(text.length);
      expect(out.text).not.toMatch(/\{\{/);
    }
    expect(standIns("a: -12{{x}}").text).toBe("a: ________");
    expect(standIns("{a{b}}").text).toBe("{a{b}}");
  });
  test("is not a problem, and the others keep their place", () => {
    expect(problems("query A { account(id: {{accountId}}) { nmae } }", schema)).toEqual([expect.objectContaining({ line: 1, column: 40, severity: "error" })]);
    expect(problems("query A { account(id: 1) { payments(first: {{n}}) { nodes { id } } } }", schema)).toEqual([]);
  });
});

describe("against the schema", () => {
  test("a valid document has no problem; a wrong field says the nearest one; a deprecated one is a warning", () => {
    expect(problems(QUERY, schema)).toEqual([]);
    expect(problems(QUERY.replace("    name", "    nmae"), schema)).toEqual([{ line: 3, column: 5, endLine: 3, endColumn: 10, severity: "error", message: 'Cannot query field "nmae" on type "Account". Did you mean "name"?' }]);
    expect(problems("{ account(id: 1) { iban } }", schema).map((p) => p.severity)).toEqual(["warning"]);
  });
  test("without a schema only the syntax is checked; an empty document is not wrong", () => {
    expect(problems("{ anything }", null)).toEqual([]);
    expect(problems("{ anything", null)).toHaveLength(1);
    expect(problems("  \n", schema)).toEqual([]);
  });
  test("completion: fields with their type and words, arguments, in the schema's order, a deprecated one is not offered", () => {
    const at = QUERY.replace("amount", "am").split("\n");
    const items = complete(at.join("\n"), 5, at[4]!.indexOf("am") + 3, schema);
    expect(items[0]).toMatchObject({ label: "amount", kind: "field", detail: "Money!", documentation: "What was paid, with its currency" });
    expect(complete("{ account() { name } }", 1, 11, schema).map((i) => i.label)).toEqual(["id"]);
    expect(complete("{ account(id: 1) {  } }", 1, 20, schema).map((i) => i.label)).toEqual(["id", "name", "payments", "__typename"]);
  });
  test("hover is plain text", () => {
    expect(hoverAt(QUERY, 5, QUERY.split("\n")[4]!.indexOf("amount") + 3, schema)).toMatch(/Payment\.amount: Money![\s\S]*What was paid/);
    expect(hoverAt("", 1, 1, schema)).toBe("");
  });
  test("the variables' JSON Schema has their types and which are required", () => {
    expect(variablesSchema(QUERY, schema)).toMatchObject({ required: ["id"], properties: { first: { type: ["integer", "null"] } } });
    expect(variablesSchema("query A(", schema)).toBeNull();
  });
});

describe("the place of an answer's error", () => {
  test("by alias or name, through fragments; the nearest field that is there", () => {
    expect(placeOfPath(QUERY, "PaymentsOfAccount", ["account", "payments", "nodes", 1, "amount"])).toEqual({ line: 5, column: 25 });
    expect(placeOfPath("{ mine: account(id: 1) { ...F } }\nfragment F on Account { name ...F }", null, ["mine", "name"])).toEqual({ line: 2, column: 25 });
    expect(placeOfPath("{ account(id: 1) { ...F } }\nfragment F on Account { ...F }", null, ["account", "gone"])).toEqual({ line: 1, column: 3 });
    expect(placeOfPath(QUERY, "Other", ["account"])).toBeNull();
    expect(placeOfPath("{", null, ["account"])).toBeNull();
  });
});
