// Filling a request from the spec (DOC-30 §3.16, §3.17.3; mockup r-fill, r-form, r-checks, r-suggest,
// r-docs, t-docs): examples and bodies made from the schema, the form view of a JSON body, `{{`
// completion, the checks before sending, the endpoint's docs beside the request and the docs view.
import { afterEach, describe, expect, test } from "vitest";
import type { ApiEndpoint } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { BodyPanel, variableCompletion } from "@/tools/api/BodyPanel";
import { variablesOf } from "@/tools/api/variables";
import { DocsTab } from "@/tools/api/DocsTab";
import { RequestTab } from "@/tools/api/RequestTab";
import { LeaveGuardContext } from "@/app/leave-guard";
import { bodySchema, exampleFromSchema, examplesOf, schemaRoot } from "@/tools/api/spec";
import { apiTreeData, release } from "@/tools/api/state";
import { axeViolations, byText, cleanup, click, render, settle, type, useLanguage } from "./support/render";
import { DATA, leftovers } from "./support/pseudo";

afterEach(async () => {
  cleanup();
  release("c1");
  await useLanguage("en");
});

const REFS = {
  "#/components/schemas/CreatePayment": {
    type: "object",
    required: ["amount", "currency", "method"],
    properties: {
      amount: { type: "string", format: "decimal", example: "10.00" },
      currency: { type: "string", enum: ["EUR", "USD", "VND"] },
      method: { $ref: "#/components/schemas/PaymentMethod" },
      reference: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
      paidAt: { type: "string", format: "date-time" },
    },
  },
  "#/components/schemas/PaymentMethod": { type: "object", required: ["type"], properties: { type: { type: "string", enum: ["card", "bank"] }, token: { type: "string" }, parent: { $ref: "#/components/schemas/PaymentMethod" } } },
};
const DETAIL = {
  version: 7,
  key: "POST /payments",
  method: "POST",
  path: "/payments",
  pathParameters: [],
  operation: {
    summary: "Create a payment",
    description: "Creates a payment and returns it in status pending.",
    parameters: [{ name: "Idempotency-Key", in: "header", required: true, schema: { type: "string" } }],
    requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/CreatePayment" }, examples: { "card-payment": { value: { amount: "10.00", currency: "EUR", method: { type: "card" } } } } } } },
    responses: { "201": { description: "Payment", content: { "application/json": { schema: { type: "object" } } } }, "400": { description: "Problem" } },
  },
  refs: REFS,
  leftOut: [],
  external: [],
};

describe("what the spec gives", () => {
  test("the body's schema, its examples by name, and a self-contained schema for the editor", () => {
    expect(bodySchema(DETAIL, "application/json")).toEqual({ $ref: "#/components/schemas/CreatePayment" });
    expect(bodySchema(DETAIL, "text/plain")).toBeNull();
    expect(examplesOf(DETAIL, "application/json").map((e) => e.name)).toEqual(["card-payment"]);
    const root = schemaRoot({ $ref: "#/components/schemas/CreatePayment" }, REFS) as { components: { schemas: Record<string, unknown> } };
    expect(Object.keys(root.components.schemas)).toEqual(["CreatePayment", "PaymentMethod"]);
  });

  test("an example made from the schema: required fields only, or every field; a cycle stops", () => {
    const schema = { $ref: "#/components/schemas/CreatePayment" };
    expect(exampleFromSchema(schema, REFS, "required")).toEqual({ amount: "10.00", currency: "EUR", method: { type: "card" } });
    const all = exampleFromSchema(schema, REFS, "all") as Record<string, unknown>;
    expect(all["tags"]).toEqual(["string"]);
    expect(all["paidAt"]).toBe("2026-01-01T00:00:00Z");
    expect(all["method"]).toEqual({ type: "card", token: "string", parent: null });
  });
});

const GIVEN = variablesOf({ envs: [{ id: "staging", name: "staging", baseUrl: "https://x.example", variables: { accountId: "acc_shared", currency: "EUR" } }], env: "staging", mine: { staging: { accountId: "acc_31F9" } }, folder: {}, mineSecrets: [], storedSecrets: [] });

describe("completion of {{", () => {
  const complete = (text: string) => variableCompletion(GIVEN, (g) => g.value ?? g.from).provide({ text, offset: text.length, line: 1, column: text.length + 1, word: { text: "", start: text.length, end: text.length }, reason: "trigger" }) as { label: string; replace?: { start: number; end: number } }[];
  test("dynamic values after {{$, my variables after {{", () => {
    expect(complete('{"id": "{{$u').map((i) => i.label)).toEqual(["{{$uuid}}"]);
    expect(complete('{"id": "{{$randomFu').map((i) => i.label)).toEqual(["{{$randomFullName}}"]);
    expect(complete('{"id": "{{a').map((i) => i.label)).toEqual(["{{accountId}}"]);
    expect(complete('{"id": "{{')).toHaveLength(123);
    expect(complete('{"id": "x')).toEqual([]);
    expect(complete('{"id": "{{$u')[0]!.replace).toEqual({ start: 8, end: 12 });
  });
});

function panel(body: { mediaType: string; text: string; form: never[] }, onChange: (b: unknown) => void, extra: Record<string, unknown> = {}) {
  render(<BodyPanel client={{} as never} connId="c1" body={body as never} specTypes={["application/json"]} onChange={onChange} detail={DETAIL as never} variables={GIVEN} {...extra} />);
}
const button = (name: string | RegExp) => [...document.querySelectorAll("button, [role=menuitem], [role=radio]")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent?.trim() ?? ""))) ?? null;

describe("the body of a request", () => {
  test("Fill from the spec: an example of the spec, or one made from the schema", async () => {
    const seen: { text: string }[] = [];
    panel({ mediaType: "application/json", text: "", form: [] }, (b) => seen.push(b as { text: string }));
    await settle();
    await click(button(/Fill from the spec/));
    await settle();
    await click(button("card-payment"));
    expect(JSON.parse(seen.at(-1)!.text)).toEqual({ amount: "10.00", currency: "EUR", method: { type: "card" } });
    await click(button(/Fill from the spec/));
    await settle();
    await click(button("Made from the schema: every field"));
    expect(Object.keys(JSON.parse(seen.at(-1)!.text))).toEqual(["amount", "currency", "method", "reference", "tags", "paidAt"]);
  });

  test("an empty body is not said to match the schema; a filled one is", async () => {
    panel({ mediaType: "application/json", text: "", form: [] }, () => undefined);
    await settle();
    expect(document.querySelector("[data-testid=schema-check]")).toBeNull();
    cleanup();
    panel({ mediaType: "application/json", text: "{}", form: [] }, () => undefined);
    await settle();
    expect(document.querySelector("[data-testid=schema-check]")).not.toBeNull();
  });

  test("the form view edits the same body: a field, an enum, an array", async () => {
    const seen: { text: string }[] = [];
    panel({ mediaType: "application/json", text: '{"amount":"1","currency":"EUR","method":{"type":"card"},"tags":["a"]}', form: [] }, (b) => seen.push(b as { text: string }));
    await settle();
    await click(button("Form"));
    await settle();
    const form = document.querySelector("[data-testid=schema-form]")!;
    expect(form.textContent).toContain("amount");
    expect(form.querySelector("[data-field=amount] input")).not.toBeNull();
    expect(form.textContent).toContain("1 item");
    await click(button("Add an item"));
    expect(JSON.parse(seen.at(-1)!.text)["tags"]).toEqual(["a", "string"]);
    await click(document.querySelector("[aria-label='Remove item 1 of tags']"));
    expect(JSON.parse(seen.at(-1)!.text)["tags"]).toEqual([]);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("a body that is not JSON cannot be a form", async () => {
    panel({ mediaType: "application/json", text: "{oops", form: [] }, () => undefined);
    await settle();
    await click(button("Form"));
    await settle();
    expect(byText("The body is not valid JSON. Edit it as text.")).not.toBeNull();
  });
});

const ENDPOINTS: ApiEndpoint[] = [
  { key: "GET /payments", method: "GET", path: "/payments", tags: ["payments"], deprecated: false, summary: "List payments" },
  { key: "POST /payments", method: "POST", path: "/payments", tags: ["payments"], deprecated: false, summary: "Create a payment", operationId: "createPayment" },
  { key: "GET /users/{}", method: "GET", path: "/users/{id}", tags: ["users"], deprecated: true },
];
const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://payments.example/docs" }, environments: [{ id: "staging", name: "staging", baseUrl: "https://payments.staging.example/api", variables: { tenant: "acme" } }] }, secrets: {}, extras: {} };
const PREFS = { activeEnvironment: "staging", environmentChosen: true, variables: { "*": { me: "1" }, staging: { accountId: "a" } }, favourites: [], recent: [], historyBodies: false, seenVersion: 7 };
function fakeClient() {
  return {
    api: {
      spec: {
        versions: async () => ({ current: 7, versions: [{ version: 7, fetchedAt: Date.now(), fetchedBy: "x", title: "T", infoVersion: "1", endpoints: 3 }] }),
        index: async () => ({ version: 7, title: "Payments API", infoVersion: "2.4.0", openapi: "3.0.3", servers: [], tags: [], endpoints: ENDPOINTS, page: 0, pages: 1, total: 3 }),
        endpoint: async () => DETAIL,
        changes: async () => ({ added: [], removed: [], moved: [], changed: [], serversAdded: [], serversRemoved: [] }),
      },
      prefs: {
        get: async () => PREFS,
        set: async (i: object) => ({ ...PREFS, ...i }),
      },
      requests: { list: async () => ({ items: [] }) },
      samples: { list: async () => ({ samples: [] }) },
    },
  };
}
async function loaded() {
  const client = fakeClient();
  apiTreeData.load({ profile: p, connId: "c1", client: client as never });
  await settle(10);
  return client;
}
const props = (client: unknown, tab: Record<string, unknown>) => ({ profile: p, connId: "c1", client, active: true, tab, note: (e: unknown) => ({ title: String(e) }), openTab: (o: unknown) => opened.push(o), navigate: () => undefined }) as unknown as Parameters<typeof DocsTab>[0];
const opened: unknown[] = [];

describe("the docs view", () => {
  test("endpoints by tag with their summaries; one opens to its description and answers; Try it opens the request", async () => {
    const client = await loaded();
    opened.length = 0;
    render(<DocsTab {...props(client, { kind: "api.docs", params: {} })} />);
    await settle(8);
    expect(byText("Every endpoint of the spec, by tag")).not.toBeNull();
    expect(document.querySelectorAll("[data-testid=doc-endpoint]")).toHaveLength(3);
    await click([...document.querySelectorAll("button[aria-expanded]")][1] ?? null);
    await settle(8);
    const docs = document.querySelector("[data-testid=endpoint-docs]")!;
    expect(docs.textContent).toContain("Creates a payment and returns it in status pending.");
    expect(docs.textContent).toContain("201 Payment");
    expect(docs.textContent).toContain("amount*");
    await click([...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Try it")[1] ?? null);
    expect(opened).toEqual([{ kind: "api.request", params: { endpoint: "POST /payments", name: "POST /payments" }, title: "POST /payments" }]);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("Vietnamese and pseudo-language", async () => {
    const client = await loaded();
    await useLanguage("vi");
    render(<DocsTab {...props(client, { kind: "api.docs", params: {} })} />);
    await settle(8);
    expect(byText("Mọi endpoint của spec, theo tag")).not.toBeNull();
    cleanup();
    await useLanguage("pseudo");
    const { container } = render(<DocsTab {...props(client, { kind: "api.docs", params: {} })} />);
    await settle(8);
    expect(leftovers(container, [...DATA, "GET", "POST", "payments", "users", "List", "Create", "a", "payment", "id", "Payments", "API", "OpenAPI", "UI"])).toEqual([]);
  });
});

describe("a request's docs and the checks before sending", () => {
  async function open() {
    const sent: unknown[] = [];
    const loadedClient = await loaded();
    const write = async (input: unknown) => (sent.push(input), Promise.reject(new Error("no server")));
    const client = { api: { ...loadedClient.api, send: { write } } };
    render(
      <LeaveGuardContext value={() => undefined}>
        <RequestTab {...props(client, { kind: "api.request", params: { endpoint: "POST /payments" } })} />
      </LeaveGuardContext>,
    );
    await settle(10);
    return sent;
  }
  test("a required param with no value is marked at its field once Send is pressed, not on open; the send still goes", async () => {
    const sent = await open();
    const input = () => document.querySelector("input[aria-label='Value of Idempotency-Key']") as HTMLInputElement;
    expect(document.querySelector("[data-testid=param-missing]")).toBeNull();
    expect(input().getAttribute("aria-invalid")).toBeNull();
    await click(button(/^Send$/));
    await settle(6);
    expect(sent).toHaveLength(1);
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(input().getAttribute("aria-describedby")!)?.textContent).toBe("Enter a value. The spec requires it.");
    await type(input(), "k-1");
    expect(document.querySelector("[data-testid=param-missing]")).toBeNull();
  });

  test("the Docs tab shows the endpoint's description beside the request", async () => {
    await open();
    await click([...document.querySelectorAll("[role=tab]")].find((t) => t.textContent === "Docs") ?? null);
    await settle();
    expect(document.querySelector("[data-testid=endpoint-docs]")?.textContent).toContain("Create a payment");
  });
});
