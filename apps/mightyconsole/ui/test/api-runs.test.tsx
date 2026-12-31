// Runs of my requests on screen (DOC-39 §5; mockup api-scripts, group C): the setup, the run's page,
// one request of it, starting it again, the list, and the exports.
import { RpcError } from "@byterygon/ambidex";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ApiItemSummary, ApiRun, ApiRunRow } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { ApiPage } from "@/tools/api/ApiPage";
import * as transfer from "@/tools/api/ImportExport";
import { ContractSheet } from "@/tools/api/ContractSheet";
import { RunSheet } from "@/tools/api/RunSheet";
import { RunTab } from "@/tools/api/RunTab";
import { again, clock, failedAgain, forgetFile, foundOf, heldBack, runOrder, startRun } from "@/tools/api/runs";
import { apiTreeData, release } from "@/tools/api/state";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, byText, cleanup, click, render, settle, useLanguage, waitFor } from "./support/render";

afterEach(async () => {
  cleanup();
  release("c1");
  vi.restoreAllMocks();
  await useLanguage("en");
});

const fit = { match: { state: "attached" }, marks: [], more: false } as unknown as ApiItemSummary["fit"];
const item = (id: string, name: string, more: Partial<ApiItemSummary> = {}): ApiItemSummary => ({ id, kind: "request", name, method: "GET", path: "/x", updatedAt: 1, fit, ...more });
const ITEMS = [
  item("r0", "Loose"),
  item("f1", "Flow", { kind: "folder" }),
  item("r1", "Open account", { position: 1, parent: "f1", method: "POST" }),
  item("r2", "Card payment", { position: 2, parent: "f1", method: "POST" }),
  item("r3", "Last payment", { position: 3, parent: "f1" }),
  item("f2", "Refunds", { kind: "folder", parent: "f1", scripts: true }),
  item("r4", "Receipt", { parent: "f2" }),
];
const p: ProfileRecord = {
  id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "2026-12-01T00:00:00Z",
  fields: { environments: [{ id: "staging", name: "staging", baseUrl: "https://s.example" }, { id: "prod", name: "production", baseUrl: "https://p.example", protected: true }] },
  secrets: {}, extras: {},
};
const NOW = Date.now();
const settings = { environment: "staging", name: "Flow", folder: "f1", requests: ["r1", "r2"], iterations: 2, delayMs: 0, stopOnFailure: false, keepBodies: false, keepVariables: false };
const run = (more: Partial<ApiRun> = {}): ApiRun => ({ id: "run1", settings, state: "done", startedAt: NOW - 240_000, endedAt: NOW - 176_000, passed: 2, failed: 2, skipped: 0, sends: 4, detailsDropped: 0, withoutResults: false, ...more });
const row = (n: number, iteration: number, request: string, outcome: ApiRunRow["outcome"], more: Partial<ApiRunRow> = {}): ApiRunRow => ({ n, iteration, request, name: request === "r1" ? "Open account" : "Card payment", method: "POST", url: "https://s.example/x", outcome, status: 201, totalMs: 92, checksPassed: 1, checks: 1, tests: [], rules: [], mismatches: [], ...more });
const ROWS = [
  row(0, 0, "r1", "passed"),
  row(1, 0, "r2", "failed", { status: 422, checksPassed: 0, tests: [{ script: { on: "request", event: "after" }, name: "The payment is created", outcome: "failed", error: "expected 422 to be 201", line: 2 }] }),
  row(2, 1, "r1", "passed"),
  row(3, 1, "r2", "failed", { status: undefined as never, totalMs: undefined as never, checks: 0, checksPassed: 0, error: "timed out" }),
];

const PLAN = [
  { key: "GET /accounts", method: "GET", path: "/accounts", source: "mine", name: "All accounts", needs: [] },
  { key: "GET /users", method: "GET", path: "/users", source: "schema", needs: [] },
  { key: "GET /users/{}", method: "GET", path: "/users/{id}", source: "schema", needs: ["id"] },
  { key: "POST /payments", method: "POST", path: "/payments", source: "example", needs: [] },
];
const contractRow = (n: number, key: string, outcome: ApiRunRow["outcome"], more: Partial<ApiRunRow> = {}) => {
  const [method, path] = key.split(" ") as [string, string];
  return row(n, 0, key, outcome, { name: path, method, status: 200, ...more });
};
const unsent = { status: undefined as never, totalMs: undefined as never, url: "" };
const FOUND = [
  contractRow(0, "GET /users/{id}", "skipped", { ...unsent, error: "needs a value for id", leftOut: { needs: ["id"] } }),
  contractRow(1, "POST /payments", "skipped", { ...unsent, error: "not chosen", leftOut: { needs: [] } }),
  contractRow(2, "GET /accounts", "failed", { mismatches: [{ kind: "type", path: "/email", message: "null is not of type string" }, { kind: "required", path: "", message: "createdAt is required" }] }),
  contractRow(3, "GET /cards", "failed", { status: 206, mismatches: [{ kind: "status", path: "", message: "the spec declares no 206 for this endpoint" }] }),
  contractRow(4, "GET /users", "passed"),
  contractRow(5, "GET /refunds", "failed", { mismatches: [{ kind: "required", path: "/0", message: '"createdAt" is a required property' }] }),
];
const contractRun = (more: Partial<ApiRun> = {}) => run({ settings: { ...settings, name: "payments", folder: undefined as never, requests: ["GET /accounts", "GET /users"], iterations: 1 }, contract: { version: 7, endpoints: 6, statuses: 58, statusesSeen: 31 }, passed: 1, failed: 3, skipped: 2, sends: 4, ...more });

function fakeClient(over: { run?: ApiRun; rows?: ApiRunRow[]; runs?: ApiRun[]; data?: Record<string, unknown>; readData?: () => Promise<unknown>; watch?: () => AsyncIterable<unknown>; spec?: boolean; bodies?: boolean; plan?: () => Promise<unknown> } = {}) {
  const calls: Record<string, unknown[]> = { read: [], write: [], cancel: [], deleted: [], exported: [] };
  const client = {
    api: {
      spec: { versions: async () => (over.spec ? { versions: [{ version: 7, fetchedAt: NOW }], current: 7 } : { versions: [] }), index: async () => ({ title: "Payments", infoVersion: "1", openapi: "3.0.3", total: 0, page: 0, pages: 1, tags: [], endpoints: [] }) },
      prefs: { get: async () => ({ activeEnvironment: "staging", variables: {}, favourites: [], recent: [], historyBodies: over.bodies === true }), set: async () => ({}) },
      requests: { list: async () => ({ items: ITEMS }), get: async () => ({ request: { after: [] }, inherited: {} }) },
      samples: { list: async () => ({ samples: [] }) },
      drift: { list: async () => ({ version: 7, rows: [] }) },
      runs: {
        startRead: async (i: unknown) => (calls["read"]!.push(i), { runId: "run2" }),
        startWrite: async (i: unknown) => (calls["write"]!.push(i), { runId: "run2" }),
        contractPlan: over.plan ?? (async () => ({ version: 7, endpoints: PLAN })),
        readData: over.readData ?? (async () => ({ rows: 120, first: [{ amount: "10.00", currency: "EUR" }] })),
        list: async () => ({ runs: over.runs ?? [] }),
        cancel: async (i: unknown) => (calls["cancel"]!.push(i), {}),
        delete: async (i: unknown) => (calls["deleted"]!.push(i), {}),
        export: async (i: { format: string }) => (calls["exported"]!.push(i), { name: `flow.${i.format}`, total: 2, base64: btoa("{}") }),
        detail: async ({ n }: { n: number }) => ({ data: over.data ?? { amount: n }, requestLine: "POST /x HTTP/1.1", requestHeaders: [{ name: "Accept", value: "*/*" }], responseHeaders: [{ name: "X-Trace", value: "abc" }], console: [{ kind: "log", script: { on: "request", event: "after" }, level: "log", text: "Lookup 200", line: 9 }], errors: [] }),
        watch: () => {
          const pages = over.watch?.() ?? (async function* () {
            yield { run: over.run ?? run(), rows: over.rows ?? ROWS, more: false };
          })();
          return Object.assign(pages, { unsubscribe: () => undefined });
        },
      },
    },
  };
  return { client: client as never, calls };
}
async function loaded(over?: Parameters<typeof fakeClient>[0]) {
  const fake = fakeClient(over);
  apiTreeData.load({ profile: p, connId: "c1", client: fake.client });
  await settle(10);
  return fake;
}
const opened: unknown[] = [];
const props = (client: never, kind: string, params: Record<string, unknown> = {}) => ({ profile: p, connId: "c1", client, active: true, tab: { id: "t1", kind, params, title: "" }, note: (e: unknown) => ({ title: String((e as Error).message ?? e) }), openTab: (o: unknown) => opened.push(o), navigate: (o: unknown) => opened.push(o) }) as unknown as Parameters<typeof RunTab>[0];
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name) ?? null;
const labelled = (name: string) => document.querySelector(`[aria-label="${name}"]`);
const names = () => [...document.querySelectorAll("[data-request]")].map((r) => r.getAttribute("data-request"));
const boxOf = (id: string) => document.querySelector(`[data-request="${id}"] [role=checkbox]`)!;
const sheet = async (client: never, more: Partial<Parameters<typeof RunSheet>[0]> = {}) => {
  const started: string[] = [];
  render(<RunSheet client={client} connId="c1" profile={p} name="Flow" folder="f1" among={["f1"]} onClose={() => undefined} onStarted={(id) => started.push(id)} {...more} />);
  await settle();
  return started;
};
const chooseFile = async (name: string, text: string) => {
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File([text], name)] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle(8);
};

describe("what a run sends", () => {
  test("the tree's order, folders first; one folder with the folders in it", () => {
    expect(runOrder(ITEMS, null).map((i) => i.id)).toEqual(["r4", "r1", "r2", "r3", "r0"]);
    expect(runOrder(ITEMS, ["f2", "r0"]).map((i) => i.id)).toEqual(["r4", "r0"]);
  });

  test("a protected environment takes reads without scripts; a reader sends no writes anywhere", () => {
    const why = (id: string, prot: boolean, may: boolean) => heldBack(ITEMS.find((i) => i.id === id)!, { id: "e", name: "e", baseUrl: "", protected: prot }, ITEMS, p.fields, may);
    expect([why("r1", true, true), why("r3", true, true), why("r4", true, true)]).toEqual(["writes", null, "scripts"]);
    expect([why("r1", false, true), why("r1", false, false), why("r4", false, false)]).toEqual([null, "writes", null]);
  });

  test("read or write by what is sent and by whom", async () => {
    const { client, calls } = fakeClient();
    const input = { environment: "staging", name: "x", stopOnFailure: false, keepBodies: false, keepVariables: false };
    await startRun(client, "c1", { ...input, requests: ["r3"] }, { items: ITEMS, fields: {}, mayWrite: true });
    // A script may write only for one who may.
    await startRun(client, "c1", { ...input, requests: ["r4"] }, { items: ITEMS, fields: {}, mayWrite: true });
    await startRun(client, "c1", { ...input, requests: ["r4"] }, { items: ITEMS, fields: {}, mayWrite: false });
    expect([calls["read"]!.length, calls["write"]!.length]).toEqual([2, 1]);
  });

  test("again: the same settings; a data file is asked for unless this page sent it", async () => {
    const { client } = fakeClient();
    const withData = run({ id: "run2", settings: { ...settings, data: { name: "cards.csv", rows: 2 } } });
    expect(again(run(), ITEMS)).toMatchObject({ ask: false, preset: { requests: ["r1", "r2"], iterations: 2 } });
    expect(again(withData, ITEMS)).toMatchObject({ ask: true, preset: { fileAgain: "cards.csv" } });
    await startRun(client, "c1", { ...settings, data: { name: "cards.csv", text: "a\n1" } }, { items: ITEMS, fields: {}, mayWrite: true });
    expect(again(withData, ITEMS)).toMatchObject({ ask: false, preset: { data: { text: "a\n1" } } });
    forgetFile();
    expect(again(withData, ITEMS).ask).toBe(true);
    expect(again(run(), []).ask).toBe(true);
  });

  test("the failed ones with their rows; it asks when that would send more, or a value was masked", async () => {
    const { client } = fakeClient();
    const withData = run({ settings: { ...settings, data: { name: "cards.csv", rows: 2 } } });
    expect(await failedAgain(client, "c1", run(), ROWS, ITEMS)).toMatchObject({ ask: false, preset: { requests: ["r2"], iterations: 2 } });
    expect(await failedAgain(client, "c1", withData, ROWS, ITEMS)).toMatchObject({ ask: false, preset: { requests: ["r2"], data: { name: "cards.json", text: '[{"amount":1},{"amount":3}]' } } });
    const uneven = [row(0, 0, "r1", "failed"), row(3, 1, "r2", "failed")];
    expect((await failedAgain(client, "c1", run(), uneven, ITEMS)).ask).toBe(true);
    expect(await failedAgain(fakeClient({ data: { card: "•••" } }).client, "c1", withData, ROWS, ITEMS)).toMatchObject({ ask: true, preset: { fileAgain: "cards.csv" } });
  });

  test("a time", () => expect([clock(0), clock(64_000), clock(3_723_000)]).toEqual(["0:00", "1:04", "1:02:03"]));
});

describe("setting it up", () => {
  test("all ticked in order; one off, one moved with Alt and an arrow; it starts with the rest", async () => {
    const { client, calls } = await loaded();
    const started = await sheet(client);
    expect(names()).toEqual(["r4", "r1", "r2", "r3"]);
    await click(boxOf("r4"));
    boxOf("r3").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true }));
    await settle();
    expect(names()).toEqual(["r4", "r1", "r3", "r2"]);
    expect(byText("3 of 4, in this order")).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await click(button("Run 3 requests"));
    await settle();
    expect(calls["write"]).toMatchObject([{ connId: "c1", environment: "staging", name: "Flow", folder: "f1", requests: ["r1", "r3", "r2"], iterations: null, data: null, stopOnFailure: false }]);
    expect(started).toEqual(["run2"]);
  });

  test.each([
    ["both kinds", ["r1", "r2"], {}, "g.example:8443 and s.example"],
    ["gRPC only", ["r1"], {}, "g.example:8443"],
    ["HTTP only", ["r2"], {}, "s.example"],
    ["GraphQL", ["r2"], { protocol: "graphql" }, "q.example"],
    ["with a script", ["r2"], { scripts: true }, "s.example and q.example"],
  ] as const)("the question about a vault names every host the run sends to: %s", async (_, ids, over, hosts) => {
    const fake = fakeClient({ run: run({ settings: { ...settings, requests: [...ids] } }) });
    const api = (fake.client as { api: { requests: { list: unknown }; runs: { startWrite: unknown } } }).api;
    api.requests.list = async () => ({ items: ITEMS.map((i) => (i.id === "r1" ? { ...i, protocol: "grpc" } : i.id === "r2" ? { ...i, ...over } : i)) });
    api.runs.startWrite = async () => Promise.reject(new RpcError("InvalidArgument", "not confirmed", { details: { kind: "Invalid", field: "acceptedReferences", names: ["vault:corp/secret/data/pay#pw"] } }));
    const profile = { ...p, fields: { environments: [{ id: "staging", name: "staging", baseUrl: "https://s.example", grpcUrl: "https://g.example:8443", graphqlUrl: "https://q.example/graphql" }] } };
    apiTreeData.load({ profile, connId: "c1", client: fake.client });
    await settle(10);
    const asks = () => document.querySelector("[data-reference]")?.textContent;
    render(<RunSheet client={fake.client} connId="c1" profile={profile} name="Flow" among={[...ids]} onClose={() => undefined} onStarted={() => undefined} />);
    await settle();
    await click(button(ids.length === 1 ? "Run 1 request" : "Run 2 requests"));
    await settle(5);
    expect(asks()).toContain(`sends it to ${hosts}.`);
    cleanup();
    // The same when a run is started again from its page.
    render(<RunTab {...props(fake.client, "api.run", { run: "run1", name: "Flow" })} profile={profile} />);
    await settle(10);
    await click(button("Run again"));
    await settle(5);
    expect(asks()).toContain(`sends it to ${hosts}.`);
  });

  test("a data file shows its first row and sets the number of sends", async () => {
    const { client, calls } = await loaded();
    await sheet(client);
    await chooseFile("cards.csv", "amount,currency\n10.00,EUR");
    expect(document.querySelector("[data-testid=data-file]")!.textContent).toContain("120 rows");
    expect(labelled("First rows of the data file")!.textContent).toContain("10.00");
    expect(byText("480 sends")).toBeTruthy();
    await click(button("Run 4 requests"));
    await settle();
    expect(calls["write"]).toMatchObject([{ data: { name: "cards.csv", text: "amount,currency\n10.00,EUR" } }]);
  });

  test("a file that cannot be read says so at the field, and nothing starts", async () => {
    const { client, calls } = await loaded({ readData: async () => Promise.reject(new Error("Row 14 has 4 columns. The header has 3.")) });
    await sheet(client);
    await chooseFile("cards.csv", "x");
    expect(byText("Row 14 has 4 columns. The header has 3.")).toBeTruthy();
    await click(button("Run 4 requests"));
    await settle();
    expect(calls["write"]).toEqual([]);
  });

  test("a protected environment leaves out what it would skip, with the reason", async () => {
    const { client, calls } = await loaded();
    await sheet(client, { preset: { environment: "prod" } });
    expect(byText("production is protected")).toBeTruthy();
    expect([...document.querySelectorAll("[data-request]")].map((r) => /writes|has scripts/.exec(r.textContent!)?.[0] ?? null)).toEqual(["has scripts", "writes", "writes", null]);
    await click(button("Run 1 request"));
    await settle();
    expect(calls["read"]).toMatchObject([{ environment: "prod", requests: ["r3"] }]);
  });

  test("with nothing ticked it says so and does not start", async () => {
    const { client, calls } = await loaded();
    await sheet(client, { among: ["r3"] });
    await click(boxOf("r3"));
    await click(button("Run 0 requests"));
    await settle();
    expect(byText("Choose at least one request")).toBeTruthy();
    expect([...calls["read"]!, ...calls["write"]!]).toEqual([]);
  });
});

describe("a run", () => {
  const page = async (over?: Parameters<typeof fakeClient>[0]) => {
    opened.length = 0;
    const fake = await loaded(over);
    render(<RunTab {...props(fake.client, "api.run", { run: "run1", name: "Flow" })} />);
    await settle(8);
    return fake;
  };
  const filter = () => [...document.querySelectorAll("[aria-pressed]")].map((b) => `${b.textContent}${b.getAttribute("aria-pressed") === "true" ? "*" : ""}`);

  test("one with failures opens on them; a row opens beside the table with its data and tests", async () => {
    await page();
    expect(filter()).toEqual(["All 4", "Passed 2", "Failed 2*", "Skipped 0"]);
    expect([...document.querySelectorAll("tbody tr")].map((r) => r.textContent)).toEqual(["POSTCard paymentFailed2No answer——", "POSTCard paymentFailed14220/192 ms"]);
    await click(document.querySelectorAll("tbody tr button")[1]!);
    await settle(6);
    const pane = labelled("Details of the request")!;
    expect(pane.textContent).toContain("Repeat 1 · amount 1");
    expect(pane.textContent).toContain("expected 422 to be 201");
    await click([...pane.querySelectorAll("[role=tab]")].find((x) => x.textContent === "Console")!);
    await settle();
    expect(pane.textContent).toContain("Lookup 200");
    await click([...pane.querySelectorAll("[role=tab]")].find((x) => x.textContent === "Response")!);
    await settle();
    expect(pane.textContent).toContain("X-Trace: abc");
    expect(await axeViolations()).toEqual([]);
  });

  test("run again keeps the settings; the failed ones go alone", async () => {
    const { calls } = await page();
    await click(button("Run again"));
    await settle(6);
    await click(button("Run 2 failed"));
    await settle(6);
    expect(calls["write"]).toMatchObject([{ requests: ["r1", "r2"], iterations: 2, folder: "f1" }, { requests: ["r2"], iterations: 2 }]);
    expect(opened).toMatchObject([{ kind: "api.run", params: { run: "run2" } }, { kind: "api.run" }]);
  });

  test("while it goes: how far, and Stop; the end does not move the filter", async () => {
    let end: () => void = () => undefined;
    const { calls } = await page({
      watch: async function* () {
        yield { run: run({ state: "running", endedAt: undefined as never, passed: 1, failed: 1 }), rows: ROWS.slice(0, 2), more: false };
        await new Promise<void>((r) => (end = r));
        yield { run: run(), rows: ROWS.slice(2), more: false };
      },
    });
    expect(byText("Repeat 1 of 2")).toBeTruthy();
    expect(button("Run again")).toBeNull();
    await click(button("Stop run"));
    expect(calls["cancel"]).toEqual([{ connId: "c1", runId: "run1" }]);
    end();
    await waitFor(() => button("Run again") !== null, "the end");
    expect(filter()[0]).toBe("All 4*");
  });

  test("ended early says why; no failures opens on all", async () => {
    await page({ run: run({ state: "interrupted", passed: 1, failed: 0 }), rows: ROWS.slice(0, 1) });
    expect(document.querySelector("[data-testid=run-ended]")!.textContent).toBe("Ended after 1 of 4 requestsThe server restarted.");
    expect(filter()[0]).toBe("All 1*");
  });

  test("ten thousand rows are drawn as they are scrolled to", async () => {
    await page({ run: run({ passed: 10_000, failed: 0 }), rows: Array.from({ length: 10_000 }, (_, n) => row(n, n, "r1", "passed")) });
    expect(document.querySelectorAll("tbody tr").length).toBeLessThan(100);
  });

  test("the menu exports in three forms and deletes after asking", async () => {
    const saved = vi.spyOn(transfer, "saveBytes").mockImplementation(() => undefined);
    // A page of its own for each: a menu that is closing takes the next press.
    const choose = async (words: string) => {
      cleanup();
      const { calls } = await page();
      await click(labelled("More actions"));
      await waitFor(() => byText(words) !== null, words);
      await click(byText(words));
      return calls;
    };
    for (const [words, format, name, type] of [
      ["Export as JSON", "json", "flow.json", "application/json"],
      ["Export as JUnit XML", "junit", "flow.junit", "application/xml"],
      ["Export as a web page", "html", "flow.html", "text/html"],
    ] as const) {
      const calls = await choose(words);
      await waitFor(() => saved.mock.lastCall?.[0] === name, words);
      expect(calls["exported"]).toEqual([{ connId: "c1", runId: "run1", format }]);
      expect(saved.mock.lastCall![2]).toBe(type);
    }
    const calls = await choose("Delete run…");
    await waitFor(() => button("Delete run") !== null, "the question");
    expect(calls["deleted"]).toEqual([]);
    await click(button("Delete run"));
    await waitFor(() => calls["deleted"]!.length > 0, "the deletion");
    expect(calls["deleted"]).toEqual([{ connId: "c1", runId: "run1" }]);
    await waitFor(() => opened.length > 0, "the list");
    expect(opened.at(-1)).toMatchObject({ kind: "api.runs" });
  });
});

describe("a contract run", () => {
  const setup = async (client: never, more: Partial<Parameters<typeof ContractSheet>[0]> = {}) => {
    const started: string[] = [];
    render(<ContractSheet client={client} connId="c1" profile={p} onClose={() => undefined} onStarted={(id) => started.push(id)} {...more} />);
    await settle(8);
    return started;
  };
  const line = (key: string) => document.querySelector(`[data-endpoint="${key}"]`)!;
  const ticked = () => PLAN.filter((e) => line(e.key).querySelector("[role=checkbox]")!.getAttribute("aria-checked") === "true").map((e) => e.key);
  const page = async (over: Parameters<typeof fakeClient>[0] = {}) => {
    opened.length = 0;
    const fake = await loaded({ run: contractRun(), rows: FOUND, ...over });
    render(<RunTab {...props(fake.client, "api.run", { run: "run1", name: "payments", contract: true })} />);
    await settle(8);
    return fake;
  };
  const shows = () => [...document.querySelectorAll("[aria-pressed]")].map((b) => `${b.textContent}${b.getAttribute("aria-pressed") === "true" ? "*" : ""}`);
  const cells = () => [...document.querySelectorAll("tbody tr")].map((r) => [...r.children].map((c) => c.textContent));

  test("only what reads is ticked; each says where its request comes from, or what it needs", async () => {
    const { client, calls } = await loaded();
    const started = await setup(client);
    expect(ticked()).toEqual(["GET /accounts", "GET /users"]);
    expect(PLAN.map((e) => line(e.key).lastElementChild!.textContent)).toEqual(["my request", "made from the spec", "needs a value for id", "spec example"]);
    expect(line("GET /users/{}").querySelector("[role=checkbox]")!.getAttribute("aria-disabled")).toBe("true");
    expect(await axeViolations()).toEqual([]);
    await click(button("Run 2 endpoints"));
    await settle();
    expect(calls["read"]).toEqual([{ connId: "c1", environment: "staging", name: "payments", contract: true, requests: ["GET /accounts", "GET /users"], keepBodies: false, stopOnFailure: false, keepVariables: false }]);
    expect(started).toEqual(["run2"]);
  });

  test("a write is the person's own choice and starts as a write; a protected environment takes none", async () => {
    const { client, calls } = await loaded({ bodies: true });
    await setup(client);
    await click(line("POST /payments").querySelector("[role=checkbox]"));
    await click(button("Run 3 endpoints"));
    await settle();
    expect(calls["write"]).toMatchObject([{ contract: true, requests: ["GET /accounts", "GET /users", "POST /payments"], keepBodies: true }]);
    cleanup();
    await setup(client, { preset: { environment: "prod", requests: PLAN.map((e) => e.key) } });
    expect(ticked()).toEqual(["GET /accounts", "GET /users"]);
    expect(line("POST /payments").textContent).toContain("writes");
  });

  test("with none ticked it says so and does not start", async () => {
    const { client, calls } = await loaded();
    await setup(client);
    await click(button("Clear"));
    await click(button("Run 0 endpoints"));
    await settle();
    expect(byText("Choose at least one endpoint")).toBeTruthy();
    expect(calls["read"]).toEqual([]);
    await click(button("Choose all that read"));
    expect(ticked()).toEqual(["GET /accounts", "GET /users"]);
  });

  test("the result opens on what differs, with how much was covered and why some were not sent", async () => {
    await page();
    expect(byText("Contract run of payments")).toBeTruthy();
    expect(labelled("Summary")!.textContent).toBe("Endpoints sent4 / 6As the spec says1Differ3Statuses seen31 / 58of those the spec lists");
    expect(shows()).toEqual(["Differ 3*", "As the spec says 1", "Not sent 2"]);
    expect(cells().map((c) => c.slice(1))).toEqual([["Differs", "200", "/email: another type than in the spec, and 1 more"], ["Differs", "206", "206 is not in the spec"], ["Differs", "200", "/0/createdAt is missing"]]);
    expect(await axeViolations()).toEqual([]);
    await click(document.querySelectorAll("tbody tr button")[0]!);
    await settle(6);
    const pane = labelled("Details of the request")!;
    expect(pane.textContent).toContain("null is not of type string");
    expect([...pane.querySelectorAll("[role=tab]")].map((x) => x.textContent)).toEqual(["The spec", "Request", "Response"]);
    await click(button("Not sent 2"));
    expect(cells().map((c) => c.at(-1))).toEqual(["needs a value for id", "not chosen"]);
    await click(document.querySelectorAll("tbody tr button")[0]!);
    expect(opened).toMatchObject([{ kind: "api.request", params: { endpoint: "GET /users/{id}" } }]);
  });

  test("no answer, or one that was not compared, is never good news", async () => {
    const rows = [contractRow(0, "GET /users", "passed"), contractRow(1, "GET /old", "passed", { unchecked: "a redirect went to another address" }), contractRow(2, "GET /slow", "failed", { ...unsent, error: "timed out" })];
    expect(rows.map(foundOf)).toEqual(["asSpec", "unknown", "unknown"]);
    await page({ run: contractRun({ passed: 2, failed: 1, skipped: 0 }), rows });
    expect(shows()).toEqual(["Differ 0", "As the spec says 1", "Not checked 2*", "Not sent 0"]);
    expect(byText("Partly checked")).toBeTruthy();
    expect(cells().map((c) => [c[1], c[3]])).toEqual([["Not checked", "a redirect went to another address"], ["No answer", "timed out"]]);
    await click([...document.querySelectorAll("[aria-pressed]")][0]!);
    expect(byText("No differences found")).toBeTruthy();
  });

  test("nothing differs: it says so and leads to what was not sent", async () => {
    await page({ run: contractRun({ failed: 0 }), rows: [FOUND[0]!, FOUND[1]!, contractRow(2, "GET /users", "passed")] });
    expect(byText("No differences from spec v7")).toBeTruthy();
    await click(button("See what was not sent"));
    expect(cells()).toHaveLength(2);
  });

  test("run again sends the same endpoints, or asks when the spec has one no more", async () => {
    const { calls } = await page();
    await click(button("Run again"));
    await settle(6);
    expect(calls["read"]).toMatchObject([{ contract: true, requests: ["GET /accounts", "GET /users"] }]);
    expect(opened).toMatchObject([{ kind: "api.run", params: { run: "run2", contract: true } }]);
    cleanup();
    const changed = await page({ plan: async () => ({ version: 8, endpoints: PLAN.slice(0, 1) }) });
    await click(button("Run again"));
    await settle(8);
    expect(changed.calls["read"]).toEqual([]);
    expect(button("Run 1 endpoint")).toBeTruthy();
  });

  test("while it goes the bar counts what is sent, not what was left out", async () => {
    await page({
      watch: async function* () {
        yield { run: contractRun({ state: "running", endedAt: undefined as never, failed: 0 }), rows: [FOUND[0]!, FOUND[1]!, contractRow(2, "GET /users", "passed")], more: false };
        await new Promise(() => undefined);
      },
    });
    expect(byText("Request 1 of 4")).toBeTruthy();
    expect(shows()).toEqual(["Differ 0", "As the spec says 1*", "Not sent 2"]);
  });

  test("it starts from the drift report and the runs, only with a spec", async () => {
    const spec = await loaded({ spec: true });
    for (const kind of ["api.drift", "api.runs"]) {
      render(<ApiPage {...props(spec.client, kind)} />);
      await settle(8);
      await click(button("Contract run…"));
      await settle(8);
      expect(button("Run 2 endpoints")).toBeTruthy();
      cleanup();
    }
    release("c1");
    render(<ApiPage {...props((await loaded()).client, "api.runs")} />);
    await settle(8);
    expect(button("Contract run…")).toBeNull();
  });

  test("Vietnamese, and no word left in the code", async () => {
    await useLanguage("vi");
    const { client } = await page();
    expect(byText("Đối chiếu spec của payments")).toBeTruthy();
    const words = [...DATA, "payments", "staging", "GET", "POST", "accounts", "users", "cards", "refunds", "email", "id", "production", "ago", "min", "v7", "Dec", "All"];
    // The server's own words show as they are.
    const rows = FOUND.map((r) => ({ ...r, mismatches: r.mismatches.map((m) => ({ ...m, message: "" })) }));
    for (const at of [0, 1, 2]) {
      cleanup();
      await useLanguage("pseudo");
      await page({ rows });
      await click([...document.querySelectorAll("[aria-pressed]")][at]!);
      expect(leftovers(document.body, words)).toEqual([]);
    }
    cleanup();
    await useLanguage("pseudo");
    await setup(client, { preset: { environment: "prod", requests: [] } });
    expect(leftovers(document.body, words)).toEqual([]);
  });
});

describe("my runs", () => {
  test("a table with a link to each; none yet offers to start one", async () => {
    opened.length = 0;
    const { client } = await loaded({ runs: [run({ state: "running" }), run({ id: "run0", failed: 0 }), run({ id: "old", state: "cancelled" }), contractRun({ id: "c" })] });
    render(<ApiPage {...props(client, "api.runs")} />);
    await settle(8);
    expect([...labelled("Runs")!.querySelectorAll("tbody tr")].map((r) => r.children[1]!.textContent)).toEqual(["Running", "Passed", "Ended early", "Failed"]);
    expect(byText("Contract run")).toBeTruthy();
    await click(labelled("Runs")!.querySelector("tbody button"));
    expect(opened).toMatchObject([{ kind: "api.run", params: { run: "run1", name: "Flow" } }]);
    cleanup();
    render(<ApiPage {...props((await loaded()).client, "api.runs")} />);
    await settle(8);
    expect(byText("No runs of payments yet")).toBeTruthy();
    await click(button("Run…"));
    await settle();
    expect(names()).toHaveLength(5);
  });

  test("Vietnamese, and no word left in the code", async () => {
    await useLanguage("vi");
    const { client } = await loaded();
    render(<RunTab {...props(client, "api.run", { run: "run1" })} />);
    await settle(8);
    expect(button("Chạy lại 2 lỗi")).toBeTruthy();
    cleanup();
    await useLanguage("pseudo");
    render(<RunTab {...props(client, "api.run", { run: "run1" })} />);
    await settle(8);
    await click(document.querySelectorAll("tbody tr button")[0]!);
    await settle(6);
    expect(leftovers(document.body, [...DATA, "Card", "payment", "Flow", "staging", "POST", "GET", "timed", "out", "amount", "ms", "payments", "Dec", "ago", "min"])).toEqual([]);
    cleanup();
    await useLanguage("pseudo");
    await loaded();
    await sheet(client, { preset: { environment: "prod" } });
    expect(leftovers(document.body, [...DATA, "Flow", "Open", "account", "Card", "Last", "payment", "Receipt", "production", "GET", "POST"])).toEqual([]);
  });
});
