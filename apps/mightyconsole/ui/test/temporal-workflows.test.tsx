// The Workflows screen of the Temporal tool (Mightyconsole spec §9.3) against a stub client: rows,
// count, status chips rewriting the query, paging by token, the server's message for an invalid
// query under the bar, an error in place of the list, and no calls while disconnected.
import { RpcError } from "@byterygon/ambidex";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { describeError } from "@/app/messages";
import { recall, remember } from "@/app/step-memory";
import type { MightyClient } from "@/app/client";
import type { WorkflowRow, WorkflowsListInput } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { WorkflowsTab } from "@/tools/temporal/WorkflowsTab";
import { profile as schema } from "@/tools/temporal/profile";
import type { TabPlace, TabProps, TabView } from "@/tools/types";
import { fake, suggest } from "../../../../packages/ui/test/fakes/monaco.ts";
import { tabbed } from "./support/tabbed";
import { act, axeViolations, byRole, byText, cleanup, click, editorArea, key, render, settle, type, waitFor } from "./support/render";

afterEach(cleanup);
afterEach(() => fake.reset());

const row = (n: number, patch: Partial<WorkflowRow> = {}): WorkflowRow => ({
  workflowId: `order-${n}`,
  runId: `0190aaaa-bbbb-cccc-dddd-${String(n).padStart(12, "0")}`,
  workflowType: "OrderWorkflow",
  status: "Running",
  startTime: "2026-11-18T01:02:03Z",
  taskQueue: "orders",
  historyLength: 1200 + n,
  ...patch,
});

const opened = vi.fn();

function setup(options: { list?: (input: WorkflowsListInput) => Promise<{ executions: WorkflowRow[]; nextPageToken?: string }>; connId?: string | null; query?: string; updateProfile?: TabProps["updateProfile"]; savedQueries?: { name: string; query: string }[] } = {}) {
  const list = vi.fn(options.list ?? (async () => ({ executions: [row(1), row(2, { status: "Failed", closeTime: "2026-11-18T01:05:03Z", durationMs: 180_000 })] })));
  const count = vi.fn(async () => ({ count: 1234 }));
  const namespaces = vi.fn(async () => [
    { name: "default", state: "Registered", description: "", ownerEmail: "", isGlobal: false, isDefault: true },
    { name: "lab", state: "Registered", description: "", ownerEmail: "", isGlobal: false, isDefault: false },
  ]);
  const searchAttributes = vi.fn(async () => ({
    attributes: [
      { name: "CustomerId", valueType: "Keyword", custom: true },
      { name: "ExecutionStatus", valueType: "Keyword", custom: false },
      { name: "StartTime", valueType: "Datetime", custom: false },
      { name: "WorkflowType", valueType: "Keyword", custom: false },
    ],
  }));
  const client = { temporal: { workflows: { list, count }, namespaces: { list: namespaces, searchAttributes } } } as unknown as MightyClient;
  const profile: ProfileRecord = { id: "01T", tool: "temporal", version: 1, name: "lab", createdAt: "x", updatedAt: "x", ...schema.defaults() };
  if (options.savedQueries) profile.extras = { ...profile.extras, savedQueries: options.savedQueries };
  const tab: TabView = { id: "t1", tool: "temporal", profileId: "01T", kind: "temporal.workflows", params: { namespace: "default", query: options.query ?? "" }, title: "Workflows · default", pinned: false };
  const props: TabProps = {
    tab,
    profile,
    connId: options.connId === undefined ? "conn-1" : options.connId,
    client,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: opened,
    ...(options.updateProfile ? { updateProfile: options.updateProfile } : {}),
  };
  // As the shell does: the tab takes a step (a tree node clicked) and its screen stays mounted.
  const shell = { place: tab as TabPlace, step: (_place: TabPlace) => {} };
  function Shell() {
    const [current, setCurrent] = useState(tab);
    shell.place = current;
    shell.step = (place) => setCurrent((t) => ({ ...t, ...place }));
    return <WorkflowsTab {...props} tab={current} navigate={shell.step} />;
  }
  const view = render(<Shell />);
  const open = async (params: Record<string, unknown>) => {
    await act(async () => shell.step({ kind: tab.kind, params, title: "x" }));
    await settle();
  };
  return { list, count, namespaces, searchAttributes, shell, open, ...view };
}

const queryInput = () => editorArea("Visibility query")!;

describe("Workflows (spec §9.3)", () => {
  test("Save query keeps the query shown in the profile's saved queries", async () => {
    let record = { id: "01T", extras: { savedQueries: [] as { name: string; query: string }[] } } as unknown as ProfileRecord;
    const updateProfile = vi.fn(async (change: (r: ProfileRecord) => ProfileRecord) => {
      record = change(record);
    });
    setup({ query: 'ExecutionStatus = "Failed"', updateProfile });
    await waitFor(() => byText("order-1") !== null, "the rows");
    await click(byRole("button", "Save query"));
    await waitFor(() => document.querySelector('input[placeholder="Failed today"]') !== null, "the name field");
    await type(document.querySelector<HTMLInputElement>('input[placeholder="Failed today"]')!, "Failed today");
    await click(byRole("button", "Save"));
    await waitFor(() => updateProfile.mock.calls.length === 1, "the save");
    expect((record.extras as { savedQueries: unknown }).savedQueries).toEqual([{ name: "Failed today", query: 'ExecutionStatus = "Failed"' }]);
  });

  test("Columns hides a column and Ctrl+C on a row copies its workflow ID", async () => {
    localStorage.removeItem("mightyconsole:@human%3Aaccount%3A01ADMIN:columns.temporal.workflows");
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { container } = setup();
    await waitFor(() => byText("order-1") !== null, "the rows");
    const heads = () => Array.from(container.querySelectorAll("thead th")).map((h) => h.textContent);
    expect(heads()).toContain("Run ID");
    await click(byRole("button", "Columns"));
    await waitFor(() => byRole("button", "Move Run ID up") !== null, "the chooser");
    const box = Array.from(document.querySelectorAll('[role="checkbox"]')).find((b) => b.closest("li")?.textContent?.includes("Run ID"));
    await click(box as HTMLElement);
    await waitFor(() => !heads().includes("Run ID"), "the column hidden");
    expect(JSON.parse(localStorage.getItem("mightyconsole:@human%3Aaccount%3A01ADMIN:columns.temporal.workflows")!).hidden).toEqual(["runId"]);
    const first = container.querySelector<HTMLElement>("tbody tr")!;
    await key("c", { ctrlKey: true }, first);
    await waitFor(() => writeText.mock.calls.length === 1, "the copy");
    expect(writeText).toHaveBeenCalledWith("order-1");
    localStorage.removeItem("mightyconsole:@human%3Aaccount%3A01ADMIN:columns.temporal.workflows");
  });

  test("lists the workflows with status, times, duration and the count", async () => {
    const { list, count, container } = setup();
    await waitFor(() => byText("order-1") !== null, "the rows");
    expect(list).toHaveBeenCalledWith({ connId: "conn-1", namespace: "default", query: "", pageSize: 50, nextPageToken: null });
    expect(count).toHaveBeenCalledWith({ connId: "conn-1", namespace: "default", query: "" });
    expect(byText(/1,234 workflows/)).not.toBeNull();
    expect(byRole("button", "Copy workflow ID")).not.toBeNull();
    const cells = Array.from(container.querySelectorAll("tbody tr")).map((r) => r.textContent ?? "");
    expect(cells).toHaveLength(2);
    expect(cells[0]).toContain("Running");
    expect(cells[1]).toContain("Failed");
    expect(cells[1]).toContain("3m");
    expect(cells[0]).toContain("1,201");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("the Status menu rewrites the query and loads it (Open question 45 (f))", async () => {
    const { list } = setup();
    await waitFor(() => byText("order-1") !== null, "the rows");
    list.mockClear();
    await click(byRole("combobox", "Status"));
    await waitFor(() => byRole("option", "Failed") !== null, "the Status menu");
    await click(byRole("option", "Failed"));
    await waitFor(() => list.mock.calls.length > 0, "the filtered load");
    expect(queryInput().value).toBe('ExecutionStatus = "Failed"');
    expect(list.mock.calls[0]![0]).toMatchObject({ query: 'ExecutionStatus = "Failed"', nextPageToken: null });
  });

  test("Run sends the typed query", async () => {
    const { list } = setup();
    await waitFor(() => byText("order-1") !== null, "the rows");
    list.mockClear();
    await type(queryInput(), 'WorkflowType = "Order"');
    await click(byRole("button", "Run"));
    await waitFor(() => list.mock.calls.length > 0, "the query");
    expect(list.mock.calls[0]![0]).toMatchObject({ query: 'WorkflowType = "Order"' });
  });

  test("a saved query opened in the tab that already shows the list is applied (TSK-204)", async () => {
    const { list, open } = setup();
    await waitFor(() => byText("order-1") !== null, "the rows");
    for (const query of ['ExecutionStatus = "Failed"', "ExecutionDuration > 1"]) {
      await open({ namespace: "default", query });
      expect(list.mock.lastCall![0]).toMatchObject({ namespace: "default", query });
      expect(queryInput().value).toBe(query);
    }
    await open({ namespace: "lab", query: "" });
    expect(list.mock.lastCall![0]).toMatchObject({ namespace: "lab", query: "" });
    expect(queryInput().value).toBe("");
  });

  test("a saved query names the tab in any namespace (TSK-338)", async () => {
    const { open, shell } = setup({ savedQueries: [{ name: "Failed today", query: 'ExecutionStatus = "Failed"' }] });
    await waitFor(() => byText("order-1") !== null, "the rows");
    await open({ namespace: "lab", query: "" });
    await click(byRole("combobox", "Status"));
    await waitFor(() => byRole("option", "Failed") !== null, "the Status menu");
    await click(byRole("option", "Failed"));
    await settle();
    expect(shell.place).toMatchObject({ params: { namespace: "lab", query: 'ExecutionStatus = "Failed"' }, title: "Failed today · lab" });
  });

  test("a query being typed stays when the tab changes but not its list", async () => {
    const { open } = setup();
    await waitFor(() => byText("order-1") !== null, "the rows");
    await type(queryInput(), "Workfl");
    await open({ namespace: "default", query: "" });
    expect(queryInput().value).toBe("Workfl");
  });

  test("what Run sends is the tab's place, so the same saved query applies again after an edit", async () => {
    const saved = 'ExecutionStatus = "Failed"';
    const { list, open, shell } = setup({ query: saved });
    await waitFor(() => byText("order-1") !== null, "the rows");
    await type(queryInput(), 'WorkflowType = "Order"');
    await click(byRole("button", "Run"));
    await settle();
    expect(shell.place.params).toEqual({ namespace: "default", query: 'WorkflowType = "Order"' });
    await open({ namespace: "default", query: saved });
    expect(list.mock.lastCall![0]).toMatchObject({ query: saved });
    expect(queryInput().value).toBe(saved);
  });

  test("Next asks for the next page by its token; Previous reuses the first token (Open question 45 (i))", async () => {
    const pages = new Map<string | null, { executions: WorkflowRow[]; nextPageToken?: string }>([
      [null, { executions: [row(1), row(2)], nextPageToken: "tok-2" }],
      ["tok-2", { executions: [row(3)] }],
    ]);
    const { list } = setup({ list: async (input) => pages.get(input.nextPageToken ?? null)! });
    await waitFor(() => byText("order-2") !== null, "the first page");
    expect(byText("order-3")).toBeNull();
    expect(byText("1–2 of 1,234")).not.toBeNull();
    await click(byRole("button", "Next page"));
    await waitFor(() => byText("order-3") !== null, "the second page");
    expect(list.mock.calls.at(-1)![0]).toMatchObject({ nextPageToken: "tok-2" });
    expect(document.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(byText("51–51 of 1,234")).not.toBeNull();
    expect(byRole("button", "Next page")?.hasAttribute("disabled")).toBe(true);
    await click(byRole("button", "Previous page"));
    await waitFor(() => byText("order-1") !== null, "the first page again");
    expect(list.mock.calls.at(-1)![0]).toMatchObject({ nextPageToken: null });
  });

  test("an invalid query shows the server's message under the bar, not instead of the screen", async () => {
    const invalid = new RpcError("InvalidArgument", "unable to parse query: unexpected token", { details: { kind: "Invalid", system: "temporal", message: "unable to parse query: unexpected token", retryable: false } });
    setup({ list: async () => Promise.reject(invalid), query: "oops ((" });
    await waitFor(() => byText(/unable to parse query/) !== null, "the message");
    expect(byText("Incorrect")).not.toBeNull();
    expect(queryInput().value).toBe("oops ((");
    expect(byRole("button", "Run")).not.toBeNull();
  });

  describe("the query editor (TSK-93)", () => {
    test("Monaco in the temporal-visibility language, one line; Enter runs the query", async () => {
      const { list } = setup();
      await waitFor(() => byText("order-1") !== null, "the rows");
      await waitFor(() => fake.editors.some((e) => e.textarea.getAttribute("aria-label") === "Visibility query"), "Monaco");
      const editor = fake.editors.find((e) => e.textarea.getAttribute("aria-label") === "Visibility query")!;
      expect(editor.model.language).toBe("temporal-visibility");
      expect(document.querySelector('[data-slot="code-editor"]')!.hasAttribute("data-single-line")).toBe(true);
      list.mockClear();
      await type(queryInput(), 'CustomerId = "c-1"');
      await key("Enter", {}, queryInput());
      await waitFor(() => list.mock.calls.length > 0, "the query");
      expect(list.mock.calls[0]![0]).toMatchObject({ query: 'CustomerId = "c-1"' });
    });

    test("suggests the namespace's attributes, their operators, and values seen in the rows", async () => {
      const { searchAttributes } = setup();
      await waitFor(() => byText("order-1") !== null, "the rows");
      await waitFor(() => searchAttributes.mock.calls.length > 0, "the attributes");
      expect(searchAttributes).toHaveBeenCalledWith({ connId: "conn-1", namespace: "default" });
      const editor = fake.editors.find((e) => e.textarea.getAttribute("aria-label") === "Visibility query")!;
      await settle(2);
      const labels = async (text: string) => {
        await type(queryInput(), text);
        editor.cursorAt(text.length);
        return (await suggest(editor)).map((i) => (typeof i.label === "string" ? i.label : (i.label as { label: string }).label));
      };
      expect(await labels("")).toEqual(expect.arrayContaining(["CustomerId", "WorkflowType", "StartTime", "NOT"]));
      expect(await labels("WorkflowType ")).toEqual(["=", "!=", "IN", "STARTS_WITH", "IS NULL", "IS NOT NULL"]);
      expect(await labels("WorkflowType = ")).toEqual(['"OrderWorkflow"']);
      expect(await labels('WorkflowType = "OrderWorkflow" ')).toEqual(["AND", "OR", "ORDER BY"]);
    });

    test("the server's error is marked on the part it quotes", async () => {
      const invalid = new RpcError("InvalidArgument", "invalid search attribute: Bogus", { details: { kind: "Invalid", system: "temporal", message: "invalid search attribute: Bogus", retryable: false } });
      setup({ list: async () => Promise.reject(invalid), query: 'Bogus = "x"' });
      await waitFor(() => byText(/invalid search attribute/) !== null, "the message");
      await waitFor(() => (fake.markers as unknown[]).length > 0, "the marker");
      expect(fake.markers).toEqual([{ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 6, message: "invalid search attribute: Bogus", severity: 8 }]);
      // Only the query takes the danger edges, not the namespace and status Selects (TSK-94).
      const form = document.querySelector('form[aria-label="Workflow query"]')!;
      expect([...form.querySelectorAll("[data-invalid]")].map((e) => e.getAttribute("data-slot"))).toEqual(["code-editor"]);
      await type(queryInput(), 'Bogus = "y"');
      await waitFor(() => (fake.markers as unknown[]).length === 0, "no marker once the text changed");
      expect(form.querySelectorAll("[data-invalid]")).toHaveLength(0);
      // The message stays under the row until the next run.
      expect(byText(/invalid search attribute/)).not.toBeNull();
    });
  });

  test("another failure replaces the list with the error and Retry", async () => {
    const down = new RpcError("Unavailable", "the Temporal frontend at h:1 is unavailable", { retryable: true, details: { kind: "Connect", system: "temporal", message: "x", retryable: true } });
    let calls = 0;
    setup({ list: async () => (++calls === 1 ? Promise.reject(down) : { executions: [row(1)] }) });
    await waitFor(() => byRole("button", "Retry") !== null, "the error state");
    await click(byRole("button", "Retry"));
    await waitFor(() => byText("order-1") !== null, "the reload");
  });

  test("an empty result names the query, and Clear filters runs without it", async () => {
    const { list } = setup({ list: async (input) => ({ executions: input.query ? [] : [row(1)] }), query: 'WorkflowType = "x"' });
    await waitFor(() => byText('No workflows match “WorkflowType = "x"”') !== null, "the empty state");
    await click(byRole("button", "Clear filters"));
    await waitFor(() => byText("order-1") !== null, "every workflow");
    expect(list.mock.lastCall?.[0]?.query ?? "").toBe("");
    expect(byRole("button", "Clear filters")).toBeNull();
  });

  test("disconnected: nothing is fetched", async () => {
    const { list, namespaces } = setup({ connId: null });
    await settle(3);
    expect(byText("Connect to lab")).not.toBeNull();
    expect(list).not.toHaveBeenCalled();
    expect(namespaces).not.toHaveBeenCalled();
  });
});

// TSK-220: opening a row takes the list off the screen; Back must find the page it was on.
describe("Workflows keeps its place (TSK-220)", () => {
  // Page n holds row n; there are `pages` pages, and the token of page n is "tn".
  const paged = (pages: number) => async (input: WorkflowsListInput) => {
    const n = input.nextPageToken ? Number(input.nextPageToken.slice(1)) : 1;
    return { executions: n > pages ? [] : [row(n)], ...(n < pages || input.query === "full" ? { nextPageToken: `t${n + 1}` } : {}) };
  };
  const table = () => document.querySelector<HTMLElement>('[data-slot="table"]')!;
  const scrollTo = async (top: number) => {
    await act(async () => {
      table().scrollTop = top;
      table().dispatchEvent(new Event("scroll"));
    });
  };
  const detail = { kind: "temporal.workflow", params: { workflowId: "order-3" }, title: "order-3" };

  function open(list: (input: WorkflowsListInput) => Promise<{ executions: WorkflowRow[]; nextPageToken?: string }>, query = "") {
    const calls = vi.fn(list);
    const count = vi.fn(async () => ({ count: 3 }));
    const client = { temporal: { workflows: { list: calls, count }, namespaces: { list: async () => [], searchAttributes: async () => ({ attributes: [] }) } } } as unknown as MightyClient;
    const profile: ProfileRecord = { id: "01T", tool: "temporal", version: 1, name: "lab", createdAt: "x", updatedAt: "x", ...schema.defaults() };
    const tab: TabView = { id: "t1", tool: "temporal", profileId: "01T", kind: "temporal.workflows", params: { namespace: "default", query }, title: "Workflows", pinned: false };
    const shell = tabbed(WorkflowsTab, { tab, profile, connId: "conn-1", client, active: true, useTabActions: () => {}, onLive: () => {}, note: describeError, openTab: opened });
    render(shell.element);
    const shown = (n: number) => waitFor(() => byText(`order-${n}`) !== null, `page ${n}`);
    const next = async (to: number) => {
      await click(byRole("button", "Next page"));
      await shown(to);
    };
    return { list: calls, count, shown, next, ...shell };
  }

  test("Back from a workflow shows the same page, rows per page and scroll, loaded again", async () => {
    const t = open(paged(3));
    await t.shown(1);
    await click(byRole("combobox", "Rows per page"));
    await click(byRole("option", "100"));
    await settle();
    await t.next(2);
    await t.next(3);
    await scrollTo(40);
    await click(byRole("button", "order-3"));
    expect(byText("temporal.workflow")).not.toBeNull();
    t.list.mockClear();
    t.count.mockClear();
    await t.back();
    await t.shown(3);
    await settle();
    expect(t.list.mock.calls.map(([i]) => [i.nextPageToken, i.pageSize])).toEqual([["t3", 100]]);
    expect(t.count).toHaveBeenCalledTimes(1);
    expect(byText("Page 3")).not.toBeNull();
    expect(table().scrollTop).toBe(40);
    // The pages before it are still reachable.
    await click(byRole("button", "Previous page"));
    await t.shown(2);
  });

  test("a duplicated tab keeps its own page", async () => {
    // As the shell's duplicate: another tab id over the same history, so the same params object.
    const params = {};
    const original = { id: "a", params, profileId: "01T" };
    remember(original, { page: 3 });
    remember({ ...original, id: "b" }, { page: 1 });
    expect(recall(original)).toEqual({ page: 3 });
  });

  test("another page starts at the top", async () => {
    const t = open(paged(2));
    await t.shown(1);
    await scrollTo(40);
    await t.next(2);
    await settle();
    expect(table().scrollTop).toBe(0);
  });

  test("Refresh reads the page being shown again and stays on it, scroll too (TSK-247)", async () => {
    const t = open(paged(3));
    await t.shown(1);
    await t.next(2);
    await t.next(3);
    await scrollTo(40);
    t.list.mockClear();
    t.count.mockClear();
    await click(byRole("button", "Refresh"));
    await settle();
    expect(t.list.mock.calls.map(([i]) => i.nextPageToken)).toEqual(["t3"]);
    expect(t.count).toHaveBeenCalledTimes(1);
    expect(byText("Page 3")).not.toBeNull();
    expect(table().scrollTop).toBe(40);
  });

  test("Refresh after another query that failed asks for its first page, not with the old token (TSK-247)", async () => {
    const t = open(async (input) => {
      if (input.query === "B") throw new RpcError("Internal", "boom");
      return paged(2)(input);
    }, "A");
    await t.shown(1);
    await t.next(2);
    await t.step({ kind: "temporal.workflows", params: { namespace: "default", query: "B" }, title: "B" });
    await settle();
    t.list.mockClear();
    await click(byRole("button", "Refresh"));
    await settle();
    expect(t.list.mock.calls.map(([i]) => i.nextPageToken)).toEqual([null]);
  });

  test("another query starts at page 1; Back to the earlier query, still mounted, shows its page", async () => {
    const t = open(paged(2), "A");
    await t.shown(1);
    await t.next(2);
    await t.step({ kind: "temporal.workflows", params: { namespace: "default", query: "B" }, title: "B" });
    await t.shown(1);
    await settle();
    expect(t.list.mock.lastCall![0]).toMatchObject({ query: "B", nextPageToken: null });
    await t.back();
    await t.shown(2);
    expect(t.list.mock.lastCall![0]).toMatchObject({ query: "A", nextPageToken: "t2" });
  });

  test("the same node clicked again does not forget the page", async () => {
    const t = open(paged(3));
    await t.shown(1);
    await t.next(2);
    await t.next(3);
    await t.step({ kind: "temporal.workflows", params: { namespace: "default", query: "" }, title: "Workflows" });
    await t.step(detail);
    await t.back();
    await t.shown(3);
  });

  test("a remembered token the server no longer takes gives page 1, not an error", async () => {
    let expired = false;
    const t = open(async (input) => {
      if (expired && input.nextPageToken) throw new RpcError("Internal", "stale token");
      return paged(2)(input);
    });
    await t.shown(1);
    await t.next(2);
    await t.step(detail);
    expired = true;
    await t.back();
    await t.shown(1);
    expect(byText("Page 1")).not.toBeNull();
    expect(byText("stale token")).toBeNull();
  });

  test("Next onto an empty page stays on the last page with rows", async () => {
    // A server that gives a token with a full last page: the page after it is empty.
    const t = open(paged(1), "full");
    await t.shown(1);
    await click(byRole("button", "Next page"));
    await settle();
    expect(byText("order-1")).not.toBeNull();
    expect(byText("Page 1")).not.toBeNull();
    expect(byRole("button", "Next page")!.getAttribute("aria-disabled") ?? String(byRole("button", "Next page")!.hasAttribute("disabled"))).toBe("true");
  });
});
