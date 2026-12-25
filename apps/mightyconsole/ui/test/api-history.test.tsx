// My history of an API (DOC-30 §3.16, OQ 23, OQ 46; mockup h-history): my sends newest first, the
// search, Open and Send again in a request tab, Clear with its question, and the switch that keeps
// response bodies.
import { afterEach, describe, expect, test } from "vitest";
import type { ApiHistoryEntry } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { HistoryTab } from "@/tools/api/HistoryTab";
import { RequestTab } from "@/tools/api/RequestTab";
import { apiTreeData, release } from "@/tools/api/state";
import { axeViolations, byText, cleanup, click, render, settle, type, useLanguage } from "./support/render";

afterEach(async () => {
  cleanup();
  release("c1");
  await useLanguage("en");
});

const STAGING = { id: "staging", name: "staging", baseUrl: "https://payments.staging.example/api" };
const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://payments.example/docs" }, environments: [STAGING] }, secrets: {}, extras: {} };
const entry = (id: string, method: string, path: string, status: number): ApiHistoryEntry => ({ id, at: Date.UTC(2026, 11, 9, 10, 42), environment: "staging", method, url: `https://payments.staging.example/api${path}`, status, reason: status === 201 ? "Created" : "Bad Request", totalMs: 184, bytesOut: 10, bytesIn: 412, credential: { whose: "api" }, hasResponse: false });
const ENTRIES = [entry("h2", "POST", "/payments", 201), entry("h1", "GET", "/payments/pay_7Hc1zP", 400)];

function fakeClient() {
  const calls: [string, unknown][] = [];
  let entries = ENTRIES;
  let historyBodies = false;
  const prefs = () => ({ activeEnvironment: "staging", environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies });
  const client = {
    api: {
      spec: {
        versions: async () => ({ current: 1, versions: [{ version: 1, fetchedAt: 1, fetchedBy: "human:oidc:carol", title: "Payments", infoVersion: "1", endpoints: 0 }] }),
        index: async () => ({ version: 1, title: "Payments", infoVersion: "1", openapi: "3.0.3", servers: [], tags: [], endpoints: [], page: 0, pages: 1, total: 0 }),
        endpoint: async () => null,
        schema: async () => ({ value: {} }),
        sync: async () => ({ outcome: "unchanged", at: 1 }),
      },
      prefs: { get: async () => prefs(), set: async (input: { historyBodies?: boolean }) => (calls.push(["prefs", input]), (historyBodies = input.historyBodies ?? historyBodies), prefs()) },
      requests: { list: async () => ({ items: [] }) },
      mine: { secrets: { status: async () => ({ secrets: [] }) } },
      history: {
        list: async () => ({ entries }),
        delete: async (input: unknown) => (calls.push(["delete", input]), (entries = []), { removed: 2 }),
        get: async ({ id }: { id: string }) => ({ entry: ENTRIES.find((e) => e.id === id), request: { id: "r1", kind: "request", name: "Card payment", endpoint: null, method: "POST", path: "/payments", params: [], headers: [], auth: { kind: "inherit" }, variables: {} }, requestLine: "", requestHeaders: [], tests: [], responseHeaders: [] }),
      },
      send: { read: async (i: unknown) => (calls.push(["read", i]), null), write: async (i: unknown) => (calls.push(["write", i]), new Promise(() => undefined)) },
    },
  };
  return { client, calls };
}

async function loaded() {
  const fake = fakeClient();
  apiTreeData.load({ profile: p, connId: "c1", client: fake.client as never });
  await settle(8);
  return fake;
}
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name) ?? null;

describe("History", () => {
  async function open() {
    const fake = await loaded();
    const opened: unknown[] = [];
    const props = { profile: p, connId: "c1", client: fake.client, tab: { kind: "api.history", params: {} }, active: true, note: (e: unknown) => ({ title: String(e) }), openTab: (o: unknown) => opened.push(o) };
    render(<HistoryTab {...(props as unknown as Parameters<typeof HistoryTab>[0])} />);
    await settle(8);
    return { ...fake, opened };
  }

  test("my sends, newest first, searched by path or status; Open and Send again open a request tab", async () => {
    const { opened } = await open();
    const rows = () => [...document.querySelectorAll("tbody tr")].map((r) => r.textContent ?? "");
    expect(rows()[0]).toContain("/payments");
    expect(rows()[0]).toContain("201 Created");
    expect(rows()[1]).toContain("400 Bad Request");
    await type(document.querySelector("input[aria-label='Search by path or status']") as HTMLInputElement, "4");
    expect(rows()).toHaveLength(1);
    await click(button("Open GET /payments/pay_7Hc1zP"));
    await click(button("Send GET /payments/pay_7Hc1zP again"));
    expect(opened).toEqual([
      { kind: "api.request", params: { history: "h1", name: "GET /payments/pay_7Hc1zP" }, title: "GET /payments/pay_7Hc1zP" },
      { kind: "api.request", params: { history: "h1", name: "GET /payments/pay_7Hc1zP", again: true }, title: "GET /payments/pay_7Hc1zP" },
    ]);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("Clear asks first, then removes all my sends", async () => {
    const { calls } = await open();
    await click(button("Clear"));
    const dialog = document.querySelector("[role=alertdialog]")!;
    expect(dialog.textContent).toContain("Clear your history?");
    await click([...dialog.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Clear") ?? null);
    await settle(8);
    expect(calls).toContainEqual(["delete", { connId: "c1", id: null }]);
    expect(byText(/Nothing sent to this API yet/)).not.toBeNull();
  });

  test("response bodies are kept only when I turn it on", async () => {
    const { calls } = await open();
    const sw = document.querySelector("[role=switch]") as HTMLElement;
    expect(sw.getAttribute("aria-checked")).toBe("false");
    await click(sw);
    await settle(4);
    expect(calls).toContainEqual(["prefs", { connId: "c1", historyBodies: true }]);
  });

  test("Vietnamese", async () => {
    await useLanguage("vi");
    await open();
    expect(byText("Giữ body của response trong 7 ngày")).not.toBeNull();
  });
});

describe("a send from history in a request tab", () => {
  async function openRequest(params: Record<string, unknown>) {
    const fake = await loaded();
    const props = { profile: p, connId: "c1", client: fake.client, tab: { params }, note: (e: unknown) => ({ title: String(e) }), navigate: () => undefined };
    render(<RequestTab {...(props as unknown as Parameters<typeof RequestTab>[0])} />);
    await settle(10);
    return fake;
  }

  test("Open: the request as written, unsaved and without the id it came from", async () => {
    const { calls } = await openRequest({ history: "h2" });
    expect((document.querySelector("input[aria-label='Request name']") as HTMLInputElement).value).toBe("Card payment");
    expect(byText(/not saved/)).not.toBeNull();
    expect(calls.filter(([c]) => c === "write")).toEqual([]);
  });

  test("Send again: sent once it is open", async () => {
    const { calls } = await openRequest({ history: "h2", again: true });
    const writes = calls.filter(([c]) => c === "write");
    expect(writes).toHaveLength(1);
    expect((writes[0]![1] as { request: Record<string, unknown> }).request).not.toHaveProperty("id");
  });
});
