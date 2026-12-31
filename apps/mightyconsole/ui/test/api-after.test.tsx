// Rules after the response and the request as code (DOC-30 §3.16; mockup r-after, x-snippets): set a
// variable and assert without code on a request, a folder and the API; the request drawn as curl, HTTP,
// fetch, Python, Go, Java and C# with the credential and the secret variables as placeholders.
import { afterEach, describe, expect, test } from "vitest";
import type { ApiAfterRule, ApiItemDraft } from "@/gen/api";
import { AfterPanel, newRule } from "@/tools/api/AfterPanel";
import { SnippetsDialog } from "@/tools/api/SnippetsDialog";
import { LANGUAGES, shapeOf, snippet } from "@/tools/api/snippets";
import { axeViolations, byText, cleanup, click, render, settle, type, useLanguage } from "./support/render";
import { DATA, leftovers } from "./support/pseudo";

afterEach(async () => {
  cleanup();
  await useLanguage("en");
});

describe("rules after the response", () => {
  function panel(initial: ApiAfterRule[]) {
    const seen: ApiAfterRule[][] = [];
    const { container } = render(<AfterPanel rules={initial} onChange={(r) => seen.push(r)} inherited={1} />);
    return { seen, container };
  }
  test("a variable from the response and an assertion, each editable", async () => {
    const { seen } = panel([
      { kind: "setVariable", name: "paymentId", expression: ".body.id", secret: false },
      { kind: "assert", expression: ".status", op: "equals", value: "201" },
    ]);
    await settle();
    expect(document.querySelectorAll("[data-rule]")).toHaveLength(2);
    expect(byText("1 rule inherited from the API.")).not.toBeNull();
    await type(document.querySelector("input[aria-label='Variable name of rule 1']") as HTMLInputElement, "payment");
    expect(seen.at(-1)![0]).toMatchObject({ kind: "setVariable", name: "payment" });
    await click(document.querySelector("[aria-label='Rule 1: keep the variable secret']"));
    expect(seen.at(-1)![0]).toMatchObject({ secret: true });
    await type(document.querySelector("input[aria-label='Value of rule 2']") as HTMLInputElement, "200");
    expect(seen.at(-1)![1]).toMatchObject({ kind: "assert", value: "200" });
    await click(document.querySelector("[aria-label='Remove rule 2']"));
    expect(seen.at(-1)).toHaveLength(1);
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Add a rule") ?? null);
    expect(seen.at(-1)!.at(-1)).toEqual(newRule("assert"));
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("No GraphQL errors has nothing to fill in", async () => {
    const { seen } = panel([{ kind: "assert", expression: ".status", op: "equals", value: "201" }]);
    await click(document.querySelector("[aria-label='Kind of rule 1']"));
    await click([...document.querySelectorAll("[role=option]")].find((o) => o.textContent === "No GraphQL errors") ?? null);
    expect(seen.at(-1)).toEqual([{ kind: "noGraphqlErrors" }]);
    cleanup();
    panel([{ kind: "noGraphqlErrors" }]);
    expect(byText("The answer has no errors field.")).not.toBeNull();
    expect(document.querySelectorAll("[data-testid=after-rules] input[type=text]")).toHaveLength(0);
  });

  test("exists has no value", async () => {
    panel([{ kind: "assert", expression: ".headers.etag", op: "exists", value: "" }]);
    await settle();
    expect(document.querySelector("input[aria-label='Value of rule 1']")).toBeNull();
  });

  test("Vietnamese and pseudo-language", async () => {
    await useLanguage("vi");
    panel([{ kind: "assert", expression: ".status", op: "equals", value: "201" }]);
    await settle();
    expect(byText("Thêm rule")).not.toBeNull();
    cleanup();
    await useLanguage("pseudo");
    const { container } = panel([{ kind: "assert", expression: ".status", op: "equals", value: "201" }]);
    await settle();
    expect(leftovers(container, [...DATA, "jq", "status", "headers", "cookies", "body", "API"])).toEqual([]);
  });
});

const DRAFT = {
  kind: "request",
  name: "Card payment",
  method: "POST",
  path: "/payments/{paymentId}",
  endpoint: "POST /payments/{}",
  params: [
    { in: "path", name: "paymentId", value: "pay_1", sendAnyway: false },
    { in: "query", name: "dryRun", value: "true", sendAnyway: false },
    { in: "header", name: "X-Request-Id", value: "{{$uuid}}", sendAnyway: false },
  ],
  headers: [{ name: "Accept", value: "application/json" }],
  body: { mediaType: "application/json", text: '{"token":"{{cardToken}}","note":"it\'s"}', form: [] },
  auth: { kind: "inherit" },
  variables: {},
  after: [],
} as unknown as ApiItemDraft;

describe("the request as code", () => {
  const shape = shapeOf(DRAFT, "https://payments.staging.example/api/");
  test("what the request shows: the path filled, the query, headers, a credential placeholder, the body", () => {
    expect(shape.url).toBe("https://payments.staging.example/api/payments/pay_1?dryRun=true");
    expect(shape.headers).toEqual([["Accept", "application/json"], ["X-Request-Id", "{{$uuid}}"], ["Authorization", "Bearer <token>"], ["Content-Type", "application/json"]]);
    expect(shapeOf({ ...DRAFT, auth: { kind: "none" } } as never, "https://h").headers.some(([n]) => n === "Authorization")).toBe(false);
  });

  test("curl quotes a single quote in the body; secret variables stay {{names}}", () => {
    const text = snippet("curl", shape);
    expect(text.split("\n")[0]).toBe("curl -X POST 'https://payments.staging.example/api/payments/pay_1?dryRun=true' \\");
    expect(text).toContain("-H 'Authorization: Bearer <token>'");
    expect(text).toContain(`--data-raw '{"token":"{{cardToken}}","note":"it'\\''s"}'`);
  });

  test("every language makes its own call and carries the URL and the placeholder", () => {
    for (const l of LANGUAGES) {
      const text = snippet(l, shape);
      expect(text, l).toContain("Bearer <token>");
      expect(text, l).toContain("{{cardToken}}");
    }
    expect(snippet("http", shape).split("\n").slice(0, 2)).toEqual(["POST /api/payments/pay_1?dryRun=true HTTP/1.1", "Host: payments.staging.example"]);
    expect(snippet("fetch", shape)).toContain('method: "POST"');
    expect(snippet("python", shape)).toContain("requests.request(");
    expect(snippet("go", shape)).toContain("http.NewRequest");
    expect(snippet("java", shape)).toContain("HttpRequest.newBuilder");
    expect(snippet("csharp", shape)).toContain("HttpRequestMessage");
  });

  test("a GET sends no body; a form and a multipart body keep their parts", () => {
    expect(snippet("fetch", shapeOf({ ...DRAFT, method: "GET", body: null } as never, "https://h"))).not.toContain("body:");
    const form = shapeOf({ ...DRAFT, body: { mediaType: "application/x-www-form-urlencoded", text: "", form: [{ name: "a b", value: "1" }] } } as never, "https://h");
    expect(form.body).toBe("a%20b=1");
    const multi = shapeOf({ ...DRAFT, body: { mediaType: "multipart/form-data", text: "", form: [{ name: "note", value: "x" }, { name: "file", value: "", file: { fileName: "a.png", size: 1 } }] } } as never, "https://h");
    expect(snippet("curl", multi)).toContain("-F 'file=@a.png'");
  });

  test("the dialog: a tab per language, Copy copies the code", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t: string) => void copied.push(t) }, configurable: true });
    render(<SnippetsDialog open onOpenChange={() => undefined} shape={shape} />);
    await settle();
    await click([...document.querySelectorAll("button, [role=radio]")].find((b) => b.textContent?.trim() === "Python") ?? null);
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Copy") ?? null);
    expect(copied[0]).toContain("requests.request(");
  });
});
