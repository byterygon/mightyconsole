// Auto refresh with a chosen interval (TSK-223): the shared hook and control, then the Workflows list
// as the proof that a refresh keeps the page, shows no skeleton and keeps the rows when it fails.
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AutoRefreshControl, storedInterval, useAutoRefresh } from "@/app/auto-refresh";
import { describeError } from "@/app/messages";
import type { MightyClient } from "@/app/client";
import type { WorkflowRow, WorkflowsListInput } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { WorkflowsTab } from "@/tools/temporal/WorkflowsTab";
import { profile as schema } from "@/tools/temporal/profile";
import type { TabView } from "@/tools/types";
import { fake as monaco } from "../../../../packages/ui/test/fakes/monaco.ts";
import { tabbed } from "./support/tabbed";
import { act, byRole, byText, cleanup, click, render, settle, waitFor } from "./support/render";

void monaco;
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

function Probe({ run, data = null, active = true, kind = "k" }: { run(): Promise<void>; data?: unknown; active?: boolean; kind?: string }) {
  const auto = useAutoRefresh({ kind, defaultMs: 0, active, data, run, note: describeError });
  return <AutoRefreshControl auto={auto} />;
}

const choose = async (label: string) => {
  await click(byRole("button", "Auto refresh"));
  await waitFor(() => byRole("menuitemradio", label) !== null, `the ${label} option`);
  await click(byRole("menuitemradio", label));
};

describe("the compact control", () => {
  test("shows the interval alone; a failure keeps its words for a screen reader", () => {
    const auto = { ms: 0, setMs() {}, defaultMs: 0, paused: false, togglePause() {}, updatedAt: null, failure: null };
    const { container } = render(<AutoRefreshControl auto={auto} compact />);
    expect(container.textContent?.trim()).toBe("Off");
    cleanup();
    render(<AutoRefreshControl auto={{ ...auto, ms: 10_000, failure: { title: "x", description: "no answer" } }} compact />);
    expect(byRole("button", "Auto refresh")?.textContent?.trim()).toBe("10 secs");
    const status = document.querySelector("[role=status]")!;
    expect(status.querySelector(".sr-only")?.textContent).toBe("Unable to update, showing —");
    expect(status.getAttribute("title")).toBe("Unable to update, showing —. no answer");
  });
});

describe("useAutoRefresh", () => {
  test("is off until an interval is chosen, then runs every interval, and Pause stops it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const run = vi.fn(async () => {});
    render(<Probe run={run} />);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).not.toHaveBeenCalled();
    await choose("Every 5 secs");
    await vi.advanceTimersByTimeAsync(5_100);
    expect(run).toHaveBeenCalledTimes(1);
    await click(byRole("button", "Pause auto refresh"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).toHaveBeenCalledTimes(1);
    await click(byRole("button", "Resume auto refresh"));
    await vi.advanceTimersByTimeAsync(5_100);
    expect(run).toHaveBeenCalledTimes(2);
    await choose("Refresh off");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  test("never runs twice at once: a tick waits for the answer of the one before", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem("mightyconsole:@human%3Aaccount%3A01ADMIN:refresh.k", "5000");
    let answer: () => void = () => {};
    const run = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    render(<Probe run={run} />);
    await vi.advanceTimersByTimeAsync(5_100);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(run).toHaveBeenCalledTimes(1);
    await act(async () => answer());
    await vi.advanceTimersByTimeAsync(5_100);
    expect(run).toHaveBeenCalledTimes(2);
  });

  test("a hidden tab does not run, and the choice is remembered per kind of screen", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem("mightyconsole:@human%3Aaccount%3A01ADMIN:refresh.a", "10000");
    const run = vi.fn(async () => {});
    render(<Probe run={run} kind="a" active={false} />);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(run).not.toHaveBeenCalled();
    expect(storedInterval("a", 0)).toBe(10_000);
    expect(storedInterval("b", 0)).toBe(0);
    expect(storedInterval("b", 2_000)).toBe(2_000);
    localStorage.setItem("mightyconsole:@human%3Aaccount%3A01ADMIN:refresh.b", "oops");
    expect(storedInterval("b", 2_000)).toBe(2_000);
  });

  test("a failed refresh says so and the last update time stays; the next good one clears it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem("mightyconsole:@human%3Aaccount%3A01ADMIN:refresh.k", "5000");
    let fail = true;
    const run = vi.fn(async () => {
      if (fail) throw new Error("boom");
    });
    let answer: (rows: string[]) => void = () => {};
    function Screen() {
      const [rows, setRows] = useState<string[]>([]);
      answer = setRows;
      return <Probe run={run} data={rows} />;
    }
    render(<Screen />);
    // The first answer stamps the time (the rows replaced).
    await act(async () => answer(["rows"]));
    expect(byText(/^Updated /)).not.toBeNull();
    await vi.advanceTimersByTimeAsync(5_100);
    await settle();
    expect(byText(/^Unable to update, showing /)).not.toBeNull();
    fail = false;
    await vi.advanceTimersByTimeAsync(5_100);
    await settle();
    expect(byText(/^Unable to update/)).toBeNull();
  });
});

// The Workflows list at page 2: page n holds row n and the token of page n is "tn".
describe("Workflows auto refresh", () => {
  const row = (n: number): WorkflowRow => ({ workflowId: `order-${n}`, runId: `run-${n}`, workflowType: "Order", status: "Running", startTime: "2026-11-18T01:02:03Z", taskQueue: "q", historyLength: 3 }) as WorkflowRow;

  function open(list: (input: WorkflowsListInput) => Promise<{ executions: WorkflowRow[]; nextPageToken?: string }>) {
    const calls = vi.fn(list);
    const client = { temporal: { workflows: { list: calls, count: async () => ({ count: 3 }) }, namespaces: { list: async () => [], searchAttributes: async () => ({ attributes: [] }) } } } as unknown as MightyClient;
    const profile: ProfileRecord = { id: "01T", tool: "temporal", version: 1, name: "lab", createdAt: "x", updatedAt: "x", ...schema.defaults() };
    const tab: TabView = { id: "t1", tool: "temporal", profileId: "01T", kind: "temporal.workflows", params: { namespace: "default", query: "" }, title: "Workflows", pinned: false };
    const shell = tabbed(WorkflowsTab, { tab, profile, connId: "conn-1", client, active: true, useTabActions: () => {}, onLive: () => {}, note: describeError, openTab: vi.fn() });
    render(shell.element);
    return calls;
  }

  test("stays on page 2 without a skeleton, and keeps the rows when the server fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem("mightyconsole:@human%3Aaccount%3A01ADMIN:refresh.temporal.workflows", "5000");
    let fail = false;
    const list = open(async (input) => {
      if (fail) throw new Error("server down");
      const n = input.nextPageToken ? Number(input.nextPageToken.slice(1)) : 1;
      return { executions: [row(n)], nextPageToken: `t${n + 1}` };
    });
    await waitFor(() => byText("order-1") !== null, "page 1");
    await click(byRole("button", "Next page"));
    await waitFor(() => byText("order-2") !== null, "page 2");

    list.mockClear();
    await vi.advanceTimersByTimeAsync(5_100);
    expect(list.mock.calls.map(([i]) => i.nextPageToken)).toEqual(["t2"]);
    expect(byText("order-2")).not.toBeNull();
    expect(byText(/Loading/)).toBeNull();

    fail = true;
    await vi.advanceTimersByTimeAsync(5_100);
    await settle();
    expect(byText("order-2")).not.toBeNull();
    expect(byText("Page 2")).not.toBeNull();
    expect(byText(/^Unable to update, showing /)).not.toBeNull();
    // The error panel of a failed manual load is not shown for a background failure.
    expect(byRole("alert")).toBeNull();
  });

  test("is off by default: nothing asks again until a refresh is chosen", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const list = open(async () => ({ executions: [row(1)] }));
    await waitFor(() => byText("order-1") !== null, "page 1");
    list.mockClear();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(list).not.toHaveBeenCalled();
  });
});
