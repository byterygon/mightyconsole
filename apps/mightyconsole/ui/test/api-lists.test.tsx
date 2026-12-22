// The API's lists and reports (DOC-30 §3.17.4, §3.17.9, OQ 39, OQ 46; mockup d-drift, o-cleanup,
// o-twin, t-overview, t-search): the drift report, clean-up of my own requests, favourites and recent
// in the tree, the overview's cards and Save as with its twin check.
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { ApiItemSummary } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { apiTool } from "@/tools/api";
import { candidates, CleanupTab } from "@/tools/api/CleanupTab";
import { DriftTab, difference } from "@/tools/api/DriftTab";
import { OverviewTab } from "@/tools/api/OverviewTab";
import { findTwin } from "@/tools/api/SaveAsDialog";
import { apiTreeData, release, toggleFavourite, touchRecent } from "@/tools/api/state";
import { i18n } from "@/i18n/i18n";
import { axeViolations, byText, cleanup, click, render, settle, useLanguage } from "./support/render";
import { DATA, leftovers } from "./support/pseudo";

afterEach(async () => {
  cleanup();
  release("c1");
  await useLanguage("en");
});

const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://payments.example/docs" }, environments: [{ id: "staging", name: "staging", baseUrl: "https://payments.staging.example/api" }] }, secrets: {}, extras: {} };
const NOW = Date.parse("2026-12-15T12:00:00Z");
// "now" is fixed, so the dates and the relative times shown read the same whatever the day the tests
// run (an English month outside a message is a leftover). Only Date is faked; timers stay real.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());
const DAY = 24 * 3_600_000;
const fit = (state: "attached" | "moved" | "notInSpec" = "attached") => ({ match: { state }, marks: [], more: false }) as unknown as ApiItemSummary["fit"];
const ITEMS: ApiItemSummary[] = [
  { id: "r1", kind: "request", name: "Card payment", endpoint: "POST /payments", method: "POST", path: "/payments", updatedAt: NOW - DAY, fit: fit() },
  { id: "r2", kind: "request", name: "Close account", endpoint: "DELETE /accounts/{}", method: "DELETE", path: "/accounts/acc_1", updatedAt: NOW - 3 * DAY, fit: fit("notInSpec") },
  { id: "r3", kind: "request", name: "Old refund", endpoint: "POST /refunds", method: "POST", path: "/refunds", updatedAt: NOW - 150 * DAY, fit: fit() },
  { id: "f1", kind: "folder", name: "Flow", updatedAt: NOW - 400 * DAY, fit: fit() },
];
const DRIFT = {
  version: 7,
  rows: [
    { endpoint: "GET /users/{}", status: 200, path: "$.role", kind: "enum", found: "", count: 3, first: NOW - 5 * DAY, last: NOW - 3_600_000 },
    { endpoint: "GET /users/{}", status: 200, path: "$.email", kind: "type", found: "null", count: 12, first: NOW - 6 * DAY, last: NOW - 480_000 },
    { endpoint: "POST /refunds", status: 502, path: "", kind: "status", found: "", count: 2, first: NOW - 4 * DAY, last: NOW - DAY },
  ],
};

function fakeClient(over: { items?: ApiItemSummary[]; favourites?: string[]; recent?: string[]; twin?: boolean } = {}) {
  const calls: Record<string, unknown[]> = { deleted: [], cleared: [], prefs: [], saved: [] };
  let prefs: Record<string, unknown> = { activeEnvironment: "staging", environmentChosen: true, variables: {}, favourites: over.favourites ?? [], recent: over.recent ?? [], historyBodies: false, seenVersion: 7 };
  const client = {
    api: {
      spec: {
        versions: async () => ({ current: 7, versions: [{ version: 7, fetchedAt: NOW, fetchedBy: "x", title: "T", infoVersion: "1", endpoints: 2 }] }),
        index: async () => ({ version: 7, title: "Payments API", infoVersion: "2.4.0", openapi: "3.0.3", servers: [], tags: [], endpoints: [{ key: "POST /payments", method: "POST", path: "/payments", tags: ["payments"], deprecated: false, summary: "Create" }], page: 0, pages: 1, total: 1 }),
      },
      prefs: {
        get: async () => prefs,
        set: async (i: Record<string, unknown>) => (calls["prefs"]!.push(i), (prefs = { ...prefs, ...i }), prefs),
      },
      requests: {
        list: async () => ({ items: over.items ?? ITEMS }),
        delete: async (i: unknown) => (calls["deleted"]!.push(i), {}),
        get: async ({ id }: { id: string }) => ({ request: { id, kind: "request", name: "Twin", endpoint: "POST /payments", method: "POST", path: "/payments", params: [], headers: [], body: null, auth: { kind: "inherit" }, variables: {}, after: [], etag: "e", createdAt: 1, updatedAt: 1 }, inherited: {}, fit: fit() }),
        save: async (i: unknown) => (calls["saved"]!.push(i), { id: "n1", name: "x", findings: [] }),
      },
      samples: {
        list: async () => ({
          samples: [{ id: "s1", name: "Card 3-D Secure", description: "", author: "a", authorName: "Alice", publishedAt: 1, endpoint: "POST /payments", method: "POST", path: "/payments", fit: fit() }],
        }),
      },
      drift: { list: async () => DRIFT, clear: async (i: unknown) => (calls["cleared"]!.push(i), { cleared: 3 }) },
    },
  };
  return { client, calls };
}
async function loaded(over?: Parameters<typeof fakeClient>[0]) {
  const fake = fakeClient(over);
  apiTreeData.load({ profile: p, connId: "c1", client: fake.client as never });
  await settle(10);
  return fake;
}
const props = (client: unknown, kind: string) => ({ profile: p, connId: "c1", client, active: true, tab: { kind, params: {} }, note: (e: unknown) => ({ title: String(e) }), openTab: (o: unknown) => opened.push(o), navigate: () => undefined }) as unknown as Parameters<typeof DriftTab>[0];
const opened: unknown[] = [];
const button = (name: string | RegExp) => [...document.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent?.trim() ?? ""))) ?? null;
const find = (nodes: readonly unknown[], id: string): { id: string; label?: string; children?: never[]; actions?: { label: string; run: () => Promise<void> }[]; meta?: unknown } | undefined => {
  for (const n of nodes as { id: string; children?: never[] }[]) {
    if (n.id === id) return n;
    const inner = n.children ? find(n.children, id) : undefined;
    if (inner) return inner;
  }
  return undefined;
};

describe("the drift report", () => {
  test("the most frequent difference on top, each row with its count; never a value", async () => {
    const { client } = await loaded();
    render(<DriftTab {...(props(client, "api.drift"))} />);
    await settle(8);
    expect(document.querySelector("[data-testid=drift-top]")?.textContent).toContain("12 responses differed at $.email: null where the spec has another type");
    const rows = [...document.querySelectorAll("tbody tr")].map((r) => r.textContent);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("$.email");
    expect(rows[2]).toContain("status not declared");
    expect(byText(/Counts only, never a value or who sent it/)).not.toBeNull();
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("Clear asks first and is for an editor", async () => {
    const { client, calls } = await loaded();
    render(<DriftTab {...(props(client, "api.drift"))} />);
    await settle(8);
    await click(button("Clear"));
    await settle();
    expect(calls["cleared"]).toEqual([]);
    await click([...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent === "Clear") ?? null);
    await settle(6);
    expect(calls["cleared"]).toEqual([{ connId: "c1" }]);
  });

  test("the words of each kind", () => {
    const t = i18n.getFixedT("en", "api");
    expect(difference(t, { kind: "mediaType", found: "text/html" })).toBe("media type text/html not declared");
    expect(difference(t, { kind: "extraProperty", found: "" })).toBe("property not allowed");
  });

  test("Vietnamese and pseudo-language", async () => {
    const { client } = await loaded();
    await useLanguage("vi");
    render(<DriftTab {...(props(client, "api.drift"))} />);
    await settle(8);
    expect(byText("Báo cáo lệch spec · payments")).not.toBeNull();
    cleanup();
    await useLanguage("pseudo");
    const { container } = render(<DriftTab {...(props(client, "api.drift"))} />);
    await settle(8);
    expect(leftovers(container, [...DATA, "GET", "POST", "users", "refunds", "role", "email", "null", "Dec", "ago", "$.role", "$.email", "hr", "min", "yesterday"])).toEqual([]);
  });
});

describe("clean up", () => {
  test("not in the spec, or not changed for 90 days; folders and fresh requests are left alone", () => {
    expect(candidates(ITEMS, NOW).map((c) => [c.item.id, c.why])).toEqual([["r2", "notInSpec"], ["r3", "stale"]]);
  });

  test("choose, confirm, and only those are deleted", async () => {
    const { client, calls } = await loaded();
    render(<CleanupTab {...(props(client, "api.cleanup"))} />);
    await settle(8);
    expect((button(/^Delete/) as HTMLButtonElement).disabled).toBe(true);
    await click(document.querySelector("[aria-label='Choose Old refund']"));
    await click(button("Delete 1"));
    await settle();
    await click([...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent === "Delete 1") ?? null);
    await settle(8);
    expect(calls["deleted"]).toEqual([{ connId: "c1", id: "r3" }]);
    expect(document.body.textContent).toContain("Only your own requests");
    expect(await axeViolations(document.body)).toEqual([]);
  });
});

describe("favourites and recent", () => {
  test("pinned and recent places are rows of their own at the top, a request or an endpoint", async () => {
    await loaded({ favourites: ["r1", "POST /payments"], recent: ["r3"] });
    const tree = apiTool.sidebarTree({ profile: p, connId: "c1" });
    expect(tree.slice(0, 5).map((n) => n.label)).toEqual(["staging", "Spec v7", "Favourites", "Recent", "payments"]);
    expect(find(tree, "01API/favourites")!.children!.map((n: { label?: string }) => n.label)).toEqual(["Card payment", "/payments"]);
    expect(find(tree, "01API/recent")!.children!.map((n: { label?: string }) => n.label)).toEqual(["Old refund"]);
    // The same request is still under its endpoint.
    expect(find(tree, "01API/rq/r1")).toBeDefined();
  });

  test("a sample is a row under its endpoint's Samples, so the search finds it", async () => {
    await loaded();
    const tree = apiTool.sidebarTree({ profile: p, connId: "c1" });
    expect(find(tree, "01API/smp/POST /payments/s1")?.label).toBe("Card 3-D Secure");
  });

  test("Add to favourites, and opening a place puts it first among the recent ones", async () => {
    const { client, calls } = await loaded({ favourites: ["x"], recent: ["a", "b"] });
    await toggleFavourite(client as never, "c1", "r1");
    await touchRecent(client as never, "c1", "b");
    await touchRecent(client as never, "c1", "b");
    expect(calls["prefs"]).toEqual([{ connId: "c1", favourites: ["r1", "x"] }, { connId: "c1", recent: ["b", "a"] }]);
    const tree = apiTool.sidebarTree({ profile: p, connId: "c1" });
    expect(find(tree, "01API/rq/r1")!.actions!.map((a) => a.label)).toContain("Remove from favourites");
  });
});

describe("the overview's cards", () => {
  test("Drift report, Samples, History and Clean up with what is in each", async () => {
    const { client } = await loaded();
    opened.length = 0;
    render(<OverviewTab {...(props(client, "api.overview"))} />);
    await settle(10);
    expect(document.querySelector("[data-testid=card-drift]")?.textContent).toContain("3 differences on 2 endpoints");
    expect(document.querySelector("[data-testid=card-samples]")?.textContent).toContain("1 on 1 endpoints");
    expect(document.querySelector("[data-testid=card-cleanup]")?.textContent).toContain("2 of your requests");
    await click(document.querySelector("[data-testid=card-drift]"));
    expect(opened).toEqual([{ kind: "api.drift", params: {}, title: "Drift report" }]);
  });
});

describe("Save as", () => {
  test("an identical request of mine on the same endpoint is found", async () => {
    const { client } = fakeClient();
    const draft = { kind: "request", name: "x", endpoint: "POST /payments", method: "POST", path: "/payments", params: [], headers: [], body: null, auth: { kind: "inherit" }, variables: {}, after: [] } as never;
    expect((await findTwin(client as never, "c1", draft, ITEMS))?.id).toBe("r1");
    expect(await findTwin(client as never, "c1", { ...(draft as object), headers: [{ name: "X", value: "1" }] } as never, ITEMS)).toBeNull();
  });
});
