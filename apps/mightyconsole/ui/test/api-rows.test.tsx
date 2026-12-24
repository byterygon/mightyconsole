// A request's rows and its URL are one thing (TSK-396; mockup api-request p-params, p-bulk): the
// query typed in the URL, rows that are off, the same rows as text.
import { describe, expect, test } from "vitest";
import type { ApiItemDraft, ApiParamValue } from "@/gen/api";
import { isSent, linesOf, paramsOfRows, rowsOf, urlOf, withUrl, withoutBlank } from "@/tools/api/row-text";
import { shapeOf } from "@/tools/api/snippets";

const TEMPLATE = "/users/{id}/orders";
const SPEC = [{ in: "path", name: "id" }, { in: "query", name: "expand" }, { in: "query", name: "limit" }, { in: "header", name: "X-Id" }] as const;
const q = (name: string, value: string, more: Partial<ApiParamValue> = {}): ApiParamValue => ({ in: "query", name, value, sendAnyway: false, ...more });
const draft = (params: ApiParamValue[], more: Partial<ApiItemDraft> = {}): ApiItemDraft => ({ kind: "request", name: "r", method: "GET", path: TEMPLATE, params, headers: [], auth: { kind: "none" }, variables: {}, ...more }) as ApiItemDraft;
const id = (value: string): ApiParamValue => ({ in: "path", name: "id", value, sendAnyway: false });

describe("the URL and the rows", () => {
  test("the URL shows what is sent: no row that is off, nor one the spec dropped", () => {
    const d = draft([id("a/b"), q("expand", "x&y"), q("limit", "5", { off: true }), q("old", "1"), q("trace", "{{t}}", { sendAnyway: true })]);
    expect(urlOf(TEMPLATE, d, SPEC)).toBe("/users/a%2Fb/orders?expand=x%26y&trace={{t}}");
    expect(d.params.map((p) => isSent(p, SPEC))).toEqual([true, true, false, false, true]);
    expect(urlOf(TEMPLATE, draft([]), SPEC)).toBe(TEMPLATE);
  });

  test("typing the URL changes the rows it shows, and only those", () => {
    const d = draft([id("1"), q("expand", "a"), q("limit", "5", { off: true }), q("old", "1")]);
    const next = withUrl(d, "/users/a%2Fb/orders?expand=b%26c&trace=1", TEMPLATE, SPEC)!;
    expect(next.params).toEqual([id("a/b"), q("expand", "b&c"), q("limit", "5", { off: true }), q("old", "1"), q("trace", "1", { sendAnyway: true })]);
    // What it writes, it reads back the same.
    expect(withUrl(next, urlOf(TEMPLATE, next, SPEC), TEMPLATE, SPEC)!.params).toEqual(next.params);
    // A row that was off and is typed again is on, once.
    expect(withUrl(d, "/users/1/orders?limit=9", TEMPLATE, SPEC)!.params).toEqual([id("1"), q("limit", "9"), q("old", "1")]);
    // A second value of the spec's own param is a row of mine.
    expect(withUrl(draft([]), "/users/{id}/orders?expand=a&expand=b", TEMPLATE, SPEC)!.params).toEqual([q("expand", "a"), q("expand", "b", { sendAnyway: true })]);
    expect(withUrl(d, "/users/1/orders", TEMPLATE, SPEC)!.params).toEqual([id("1"), q("limit", "5", { off: true }), q("old", "1")]);
  });

  test("another path is not the endpoint's; outside the spec any path is", () => {
    expect(withUrl(draft([]), "/people/1?x=1", TEMPLATE, SPEC)).toBeNull();
    const free = withUrl(draft([q("a", "1", { off: true })]), "/people/1?x=100%&y", "", null)!;
    expect([free.path, free.params]).toEqual(["/people/1", [q("a", "1", { off: true }), q("x", "100%"), q("y", "")]]);
  });
});

describe("rows as text", () => {
  test("lines both ways; # is off; a value keeps its colons", () => {
    const rows = [{ name: "Accept", value: "a: b" }, { name: "X-Off", value: "1", off: true }, { name: "filter:eq", value: "" }];
    expect(linesOf(rows)).toBe("Accept: a: b\n# X-Off: 1\nfilter:eq: ");
    expect(rowsOf(linesOf(rows))).toEqual(rows);
    expect(rowsOf("\nHost:x\n#a\n")).toEqual([{ name: "Host", value: "x" }, { name: "a", value: "", off: true }]);
  });

  test("a name keeps its place, takes the spec's, or is a query param of my own", () => {
    const d = draft([id("1"), { in: "cookie", name: "sid", value: "s", sendAnyway: false }]);
    expect(paramsOfRows(rowsOf("# id: 2\nX-Id: 7\n# expand: a\ntrace: 1\n# sid: s"), d, SPEC)).toEqual([
      id("2"),
      { in: "header", name: "X-Id", value: "7", sendAnyway: false },
      q("expand", "a", { off: true }),
      q("trace", "1", { sendAnyway: true }),
      { in: "cookie", name: "sid", value: "s", sendAnyway: false, off: true },
    ]);
  });
});

test("Code and a send leave out what is off and what is blank", () => {
  const d = draft([q("a", "1"), q("b", "2", { off: true }), q("", "")], { path: "/x", headers: [{ name: "X-On", value: "1" }, { name: "x-team", value: "", off: true }, { name: "", value: "" }] });
  const shape = shapeOf(withoutBlank(d), "https://h", [{ name: "X-Team", value: "folder" }, { name: "X-Top", value: "1" }]);
  expect(shape.url).toBe("https://h/x?a=1");
  expect(shape.headers).toEqual([["X-On", "1"], ["X-Top", "1"]]);
});
