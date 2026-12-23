// The NATS Monitor (DOC-28 §3.2 to §3.4, TSK-192): the watch's lines applied as whole groups
// (deltas, nulls, sparkline points, removals, events), the grid's order and filters, and the tab
// against a fake watch: rows, a status tooltip's words, the KPI filter, expanding a stream and
// hiding the tab sent to the server with `nats.monitor.control`, in English, Vietnamese and the
// pseudo-language.
import type { StreamCall } from "@byterygon/ambidex";
import { RpcError } from "@byterygon/ambidex";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import type { MonitorControlInput, MonitorWatchInput } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { natsTool } from "@/tools/nats";
import { fmt } from "@/tools/nats/format";
import { MonitorTab, findingText } from "@/tools/nats/monitor/MonitorTab";
import { EMPTY_STATE, type Header, type Line, type MonitorState, Groups, applyGroup, consumerKey, gridRows, withPoint } from "@/tools/nats/monitor/model";
import { profile as schema } from "@/tools/nats/profile";
import { resetTreeData } from "@/tools/nats/tree-data";
import type { TabProps } from "@/tools/types";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";
import { act, axeViolations, byRole, byText, cleanup, click, render, settle, useLanguage, type, waitFor } from "./support/render";

afterEach(async () => {
  cleanup();
  resetTreeData();
  localStorage.clear();
  await useLanguage("en");
});

const T0 = 1_794_000_000_000;
const header = (patch: Partial<Header> = {}): Header => ({
  version: 1,
  tMs: T0,
  // A tick that read the streams, unless the test says otherwise.
  goodMs: patch.tMs ?? T0,
  source: "jetStream",
  intervalMs: 10_000,
  skipped: 0,
  leftOut: { streams: 0, consumers: 0 },
  warnings: 2,
  criticals: 2,
  eventsDenied: false,
  account: { memory: 120 * 1024 ** 2, storage: 8 * 1024 ** 3, streams: 4, consumers: 2, limits: { maxStorage: 10 * 1024 ** 3, maxMemory: 1024 ** 3 }, api: { total: 10, errors: 0 } } as never,
  ...patch,
});

const stream = (name: string, patch: Record<string, unknown> = {}) => ({
  t: "stream" as const,
  name,
  level: "ok",
  consumersLevel: "ok",
  findings: [],
  rulesFrom: "builtIn",
  messages: 100,
  bytes: 2048,
  lastSeq: 100,
  inflow: 1.5,
  discardNew: false,
  lastMs: T0 - 2000,
  replicas: 1,
  sources: [],
  consumerCount: 0,
  backing: false,
  createdMs: T0 - 1e6,
  sampledMs: T0,
  series: [[T0 - 60_000, 1], [T0, 1.5]],
  ...patch,
});

const consumer = (s: string, name: string, patch: Record<string, unknown> = {}) => ({
  t: "consumer" as const,
  stream: s,
  name,
  level: "ok",
  findings: [],
  pending: 10,
  ackPending: 0,
  maxAckPending: 1000,
  redelivered: 0,
  waiting: 0,
  ackRate: 2,
  drain: { kind: "ms", ms: 5000 },
  lastActiveMs: T0 - 1000,
  paused: false,
  deadLetters: 0,
  createdMs: T0 - 1e6,
  sampledMs: T0,
  series: [[T0, 10]],
  ...patch,
});

const ACK_FULL = { rule: "ackPending", level: "critical", measure: "ackPending", value: 10, threshold: 80, limit: 10 };

/** A full update: the lab-like account of the mockup, in short. */
const FULL: Line[] = [
  { t: "begin", full: true, header: header() },
  stream("ORDERS", { level: "warning", consumersLevel: "critical", consumerCount: 2, findings: [{ rule: "nearLimit", level: "warning", measure: "bytes", value: 850 * 1024 ** 2, threshold: 80, limit: 1024 ** 3 }], limit: { measure: "bytes", used: 850 * 1024 ** 2, limit: 1024 ** 3, percent: 83 } }) as never,
  stream("INVENTORY", { level: "critical", findings: [{ rule: "nearLimit", level: "critical", measure: "messages", value: 4_802_113, threshold: 95, limit: 5_000_000 }], limit: { measure: "messages", used: 4_802_113, limit: 5_000_000, percent: 96 }, discardNew: true }) as never,
  stream("PAYMENTS") as never,
  stream("KV_config", { backing: true }) as never,
  consumer("ORDERS", "billing", { level: "critical", findings: [ACK_FULL], ackPending: 10, maxAckPending: 10, drain: { kind: "never" } }) as never,
  consumer("ORDERS", "shipping", { level: "ok" }) as never,
  { t: "event", seq: 1, tMs: T0 - 5000, kind: "CONSUMER.MAX_DELIVERIES", stream: "ORDERS", consumer: "billing", streamSeq: 7, deliveries: 5 },
  { t: "end", version: 1 },
];

const state = (lines: Line[] = FULL): MonitorState => applyGroup(EMPTY_STATE, lines);

describe("the watch's lines", () => {
  test("a group spanning chunks is applied only at its end", () => {
    const g = new Groups();
    expect(g.push(FULL.slice(0, 3))).toEqual([]);
    const done = g.push([...FULL.slice(3), { t: "begin", full: false, header: header({ version: 2 }) }]);
    expect(done).toHaveLength(1);
    expect(done[0]!.at(-1)).toEqual({ t: "end", version: 1 });
    // The open group stays for the next chunk.
    expect(g.push([{ t: "end", version: 2 }])).toHaveLength(1);
  });

  test("a full update replaces everything; a delta merges, removes with null, and adds sparkline points", () => {
    const s1 = state();
    expect([...s1.streams.keys()]).toEqual(["ORDERS", "INVENTORY", "PAYMENTS", "KV_config"]);
    expect(s1.streams.get("ORDERS")!.series).toHaveLength(2);
    const payments = s1.streams.get("PAYMENTS");
    const s2 = applyGroup(s1, [
      { t: "begin", full: false, header: header({ version: 2, tMs: T0 + 10_000 }) },
      // Inflow absent: unchanged; a new sample time is a new point with the merged value.
      { t: "stream", name: "ORDERS", messages: 200, sampledMs: T0 + 10_000 },
      { t: "stream", name: "INVENTORY", limit: null },
      { t: "consumer", stream: "ORDERS", name: "billing", pending: 25, sampledMs: T0 + 10_000 },
      { t: "consumerRemoved", stream: "ORDERS", name: "shipping" },
      { t: "event", seq: 1, tMs: T0, kind: "dup" } as never,
      { t: "event", seq: 2, tMs: T0 + 9000, kind: "STREAM.LEADER_ELECTED", stream: "ORDERS" },
      { t: "end", version: 2 },
    ]);
    const orders = s2.streams.get("ORDERS")!;
    expect(orders.messages).toBe(200);
    expect(orders.inflow).toBe(1.5);
    expect(orders.series.at(-1)).toEqual([T0 + 10_000, 1.5]);
    expect(s2.streams.get("INVENTORY")!.limit).toBeUndefined();
    expect(s2.consumers.get(consumerKey("ORDERS", "billing"))!.series.at(-1)).toEqual([T0 + 10_000, 25]);
    expect(s2.consumers.has(consumerKey("ORDERS", "shipping"))).toBe(false);
    expect(s2.events.map((e) => e.seq)).toEqual([1, 2]);
    // A row the delta did not name keeps its identity (its memoized line does not render again).
    expect(s2.streams.get("PAYMENTS")).toBe(payments);
    expect(s2.header!.version).toBe(2);
  });

  test("a removed stream takes its consumers with it", () => {
    const s = applyGroup(state(), [{ t: "begin", full: false, header: header({ version: 2 }) }, { t: "streamRemoved", name: "ORDERS" }, { t: "end", version: 2 }]);
    expect(s.streams.has("ORDERS")).toBe(false);
    expect(s.consumers.size).toBe(0);
  });

  test("sparkline points stay a minute apart, the newest sample always last, at most an hour", () => {
    let series = withPoint([], [0, 1]);
    series = withPoint(series, [10_000, 2]);
    series = withPoint(series, [20_000, 3]);
    expect(series).toEqual([
      [0, 1],
      [20_000, 3],
    ]);
    series = withPoint(series, [60_000, 4]);
    expect(series).toEqual([
      [0, 1],
      [20_000, 3],
      [60_000, 4],
    ]);
    for (let t = 120_000; t <= 3 * 3_600_000; t += 60_000) series = withPoint(series, [t, 5]);
    expect(series.length).toBeLessThanOrEqual(60);
    expect(series[0]![0]).toBeGreaterThanOrEqual(3 * 3_600_000 - 3_600_000);
  });
});

describe("the grid's order and filters", () => {
  const base = { text: "", problemsOnly: false, level: null, backing: false, pinned: new Set<string>() };
  const names = (f: Partial<typeof base> = {}) => gridRows(state(), { ...base, ...f }).map((g) => g.row.name);

  test("pinned first, then the worst of the stream and its consumers, then by name; backing streams only with the switch", () => {
    expect(names()).toEqual(["INVENTORY", "ORDERS", "PAYMENTS"]);
    expect(names({ pinned: new Set(["PAYMENTS"]) })).toEqual(["PAYMENTS", "INVENTORY", "ORDERS"]);
    expect(names({ backing: true })).toContain("KV_config");
  });

  test("Problems only, a KPI level and the text filter", () => {
    expect(names({ problemsOnly: true })).toEqual(["INVENTORY", "ORDERS"]);
    const critical = gridRows(state(), { ...base, level: "critical" });
    expect(critical.map((g) => g.row.name)).toEqual(["INVENTORY", "ORDERS"]);
    // ORDERS stays for billing; shipping (OK) is counted as hidden.
    expect(critical[1]!.consumers.map((c) => c.name)).toEqual(["billing"]);
    expect(critical[1]!.hidden).toBe(1);
    expect(names({ text: "ship" })).toEqual(["ORDERS"]);
  });
});

test("a finding in words: the numbers that set it", () => {
  expect(findingText(ACK_FULL as never)).toBe("10 of 10 ack pending (max ack pending 10): delivery has stopped");
  expect(findingText({ rule: "nearLimit", level: "critical", measure: "messages", value: 4_802_113, threshold: 95, limit: 5_000_000 })).toBe("messages 4,802,113 of 5,000,000: 96 % (threshold 95 %)");
});

// ---- The tab against a fake watch -----------------------------------------------------------

/** A `jsonl` stream call: `first` as one chunk, then what the test pushes until it is cancelled. */
function watchCall(first: readonly object[]) {
  const encoder = new TextEncoder();
  const encode = (lines: readonly object[]) => encoder.encode(lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  const queue: Uint8Array[] = [encode(first)];
  let wake: (() => void) | null = null;
  let cancelled = false;
  let reject!: (e: unknown) => void;
  const result = new Promise((_, rej) => (reject = rej));
  result.catch(() => {});
  return {
    push(lines: object[]) {
      queue.push(encode(lines));
      wake?.();
    },
    call: {
      result,
      cancel() {
        cancelled = true;
        reject(new RpcError("Cancelled", "cancelled", { local: true }));
        wake?.();
      },
      async *chunks() {
        for (;;) {
          if (cancelled) return;
          const next = queue.shift();
          if (next) {
            yield next;
            continue;
          }
          await new Promise<void>((r) => (wake = r));
          wake = null;
        }
      },
    } as unknown as StreamCall<unknown, Uint8Array>,
  };
}

function fakeClient(first: readonly object[] = FULL) {
  const watches: { input: MonitorWatchInput; push(lines: object[]): void }[] = [];
  const controls: MonitorControlInput[] = [];
  const client = {
    nats: {
      monitor: {
        watch: vi.fn((input: MonitorWatchInput) => {
          const w = watchCall(first);
          watches.push({ input, push: w.push });
          return w.call;
        }),
        control: vi.fn(async (input: MonitorControlInput) => {
          controls.push(input);
          return {};
        }),
      },
    },
  };
  return { client: client as unknown as MightyClient, watches, controls };
}

const record = (): ProfileRecord => ({ id: "01N", tool: "nats", version: 2, name: "edge-nats", createdAt: "x", updatedAt: "x", ...schema.defaults() });

function props(client: MightyClient, patch: Partial<TabProps> = {}): TabProps {
  return {
    tab: { id: "t1", tool: "nats", profileId: "01N", kind: "nats.monitor", params: {}, title: "Monitor", pinned: false },
    profile: record(),
    connId: "conn-1",
    client,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: vi.fn(),
    ...patch,
  };
}

const row = (name: string) => [...document.querySelectorAll("tbody tr")].find((tr) => tr.textContent?.includes(name)) ?? null;

describe("the Monitor tab", () => {
  test("is a tab kind with a route, a tree node and a palette action", () => {
    expect(natsTool.tabKinds["nats.monitor"]).toBeDefined();
    expect(natsTool.tabKinds["nats.monitor"]!.href!({})).toEqual({ path: "monitor" });
    const tree = natsTool.sidebarTree!({ profile: record(), connId: "conn-1" } as never);
    expect(tree[0]!.open).toMatchObject({ kind: "nats.monitor" });
    expect(natsTool.nodeOfTab!({ kind: "nats.monitor", params: {} } as never, record())).toEqual(["01N/monitor"]);
    expect(natsTool.actions!.some((a) => a.id === "monitor")).toBe(true);
  });

  test("shows the rows by status, the tooltip's numbers, and filters by a KPI tile", async () => {
    const { client, watches } = fakeClient();
    render(<MonitorTab {...props(client)} />);
    await waitFor(() => row("INVENTORY") !== null, "rows");
    expect(watches[0]!.input).toMatchObject({ connId: "conn-1", intervalMs: 10_000, paused: false, expanded: [], pinned: [] });
    const order = [...document.querySelectorAll("tbody tr")].map((tr) => tr.querySelector("td:nth-child(2)")?.textContent ?? "");
    expect(order[0]).toContain("INVENTORY");
    expect(order[1]).toContain("ORDERS");
    // KV_config is behind the switch; the footer says so.
    expect(row("KV_config")).toBeNull();
    expect(byText(/1 KV and Object Store stream hidden/)).not.toBeNull();
    expect(row("INVENTORY")!.textContent).toContain("discard new");
    await click(byRole("button", /Critical/));
    expect(byRole("button", /Critical/)!.getAttribute("aria-pressed")).toBe("true");
    expect(row("PAYMENTS")).toBeNull();
    await click(byRole("checkbox", "Problems only"));
    expect(byText(/^\d+ of 6 rows have a problem$/)).not.toBeNull();
    expect(byText(/KV and Object Store stream hidden/)).toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  test("an age-only row is OK and its bar neutral, however near max age (TSK-360)", async () => {
    const aged = stream("AGED", { limit: { measure: "age", used: 99, limit: 100, percent: 99 } });
    const { client } = fakeClient([{ t: "begin", full: true, header: header() }, aged, { t: "end", version: 1 }]);
    render(<MonitorTab {...props(client)} />);
    await waitFor(() => row("AGED") !== null, "rows");
    expect(row("AGED")!.getAttribute("data-level")).toBe("ok");
    expect(row("AGED")!.textContent).toContain("99 %age");
    expect(row("AGED")!.querySelector('[role="meter"]')!.getAttribute("data-intent")).toBe("accent");
  });

  test("sorting stays in its tree level: streams under the pinned ones, consumers inside their stream (TSK-218)", async () => {
    localStorage.setItem("mightyconsole:@human%3Aaccount%3A01ADMIN:natsMonitor.pinned.01N", JSON.stringify(["PAYMENTS"]));
    const { client } = fakeClient();
    render(<MonitorTab {...props(client)} />);
    await waitFor(() => row("ORDERS") !== null, "rows");
    await click(byRole("button", "Show the consumers of ORDERS"));
    const names = () => [...document.querySelectorAll("tbody td:nth-child(2) button[title]:not([aria-label])")].map((b) => b.getAttribute("title"));
    expect(names()).toEqual(["PAYMENTS", "INVENTORY", "ORDERS", "billing", "shipping"]);
    await click(byRole("button", "Stream"));
    await click(byRole("button", "Stream"));
    expect(names()).toEqual(["PAYMENTS", "ORDERS", "billing", "shipping", "INVENTORY"]);
    await click(byRole("button", "Consumer"));
    await click(byRole("button", "Consumer"));
    expect(names()).toEqual(["PAYMENTS", "ORDERS", "shipping", "billing", "INVENTORY"]);
    expect(await axeViolations()).toEqual([]);
  });

  test("a narrow grid leaves whole columns out, so a resized width stays with its column (TSK-218)", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private run: () => void) {}
        observe() {
          this.run();
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
    try {
      const { client } = fakeClient();
      render(<MonitorTab {...props(client)} />);
      await waitFor(() => row("ORDERS") !== null, "rows");
      await click(byRole("button", "Show the consumers of ORDERS"));
      await click(byRole("button", /Critical/));
      // Every row is six columns wide: heads, streams, the consumers' head and rows, "hidden by the filter".
      const spans = new Set([...document.querySelectorAll<HTMLTableRowElement>("table tr")].map((tr) => [...tr.cells].reduce((n, c) => n + c.colSpan, 0)));
      expect(spans).toEqual(new Set([6]));
      expect(row("billing")).not.toBeNull();
      expect(byText("+1 hidden by the filter")).not.toBeNull();
    } finally {
      width.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test("with streams left out beyond the limits, a sorted grid says only the loaded part is sorted (TSK-218)", async () => {
    const { client, watches } = fakeClient();
    render(<MonitorTab {...props(client)} />);
    await waitFor(() => row("ORDERS") !== null, "rows");
    const note = () => byText("Only the loaded part is sorted.");
    await click(byRole("button", "Stream"));
    expect(note()).toBeNull();
    watches[0]!.push([{ t: "begin", full: false, header: header({ version: 2, leftOut: { streams: 3, consumers: 0 } }) }, { t: "end", version: 2 }]);
    await waitFor(() => note() !== null, "the note");
  });

  test("filters that match nothing are cleared from the empty grid", async () => {
    const { client } = fakeClient();
    render(<MonitorTab {...props(client)} />);
    await waitFor(() => row("ORDERS") !== null, "rows");
    await click(byRole("checkbox", "Problems only"));
    await type(document.querySelector("input[aria-label='Filter streams and consumers']") as HTMLInputElement, "nope");
    await waitFor(() => byText("No streams or consumers match nope") !== null, "no match");
    await click(byRole("button", "Clear filters"));
    await waitFor(() => row("ORDERS") !== null && row("PAYMENTS") !== null, "every row again");
  });

  test("the footer says what was left out beyond the limits", async () => {
    const { client, watches } = fakeClient();
    render(<MonitorTab {...props(client)} />);
    await waitFor(() => row("ORDERS") !== null, "rows");
    watches[0]!.push(FULL.map((l) => (l.t === "begin" ? { ...l, header: header({ leftOut: { streams: 3, consumers: 12 } }) } : l)));
    await waitFor(() => byText(/left out beyond the limits: 3 streams, 12 consumers/) !== null, "the footer");
    watches[0]!.push(FULL.map((l) => (l.t === "begin" ? { ...l, header: header({ version: 3, leftOut: { streams: 1, consumers: 1 } }) } : l)));
    await waitFor(() => byText(/left out beyond the limits: 1 stream, 1 consumer$/) !== null, "the singular");
  });

  test("expanding a stream, the interval and a hidden tab reach the server with control, after the first update", async () => {
    const { client, controls } = fakeClient();
    const view = render(<MonitorTab {...props(client)} />);
    await waitFor(() => row("ORDERS") !== null, "rows");
    expect(controls).toEqual([]);
    await click(byRole("button", "Show the consumers of ORDERS"));
    await waitFor(() => controls.length === 1, "control");
    expect(controls[0]).toMatchObject({ connId: "conn-1", expanded: ["ORDERS"], paused: false });
    expect(controls[0]!.streamId).toBe((client.nats.monitor.watch as ReturnType<typeof vi.fn>).mock.calls[0]![0].streamId);
    const billing = row("billing")!;
    expect(billing.textContent).toContain("10 / 10");
    expect(billing.textContent).toContain("never at this rate");
    view.unmount();
  });

  test("a hidden tab pauses its watch on the server and keeps it open; Pause does the same", async () => {
    const { client, controls } = fakeClient();
    function Harness() {
      const [active, setActive] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setActive((a) => !a)}>
            switch tab
          </button>
          <MonitorTab {...props(client, { active })} />
        </>
      );
    }
    render(<Harness />);
    await waitFor(() => row("ORDERS") !== null, "rows");
    await click(byRole("button", "switch tab"));
    await waitFor(() => controls.at(-1)?.paused === true, "hidden");
    await click(byRole("button", "switch tab"));
    await waitFor(() => controls.at(-1)?.paused === false, "shown");
    await click(byRole("button", "Pause"));
    await waitFor(() => controls.at(-1)?.paused === true, "paused");
    expect(byRole("button", "Resume")).not.toBeNull();
    expect(client.nats.monitor.watch).toHaveBeenCalledTimes(1);
  });

  test("the Events view and a stream's Health rules", async () => {
    const { client } = fakeClient();
    render(<MonitorTab {...props(client, { updateProfile: vi.fn(async () => {}) })} />);
    await waitFor(() => row("ORDERS") !== null, "rows");
    await click(byRole("button", "Health rules of ORDERS"));
    await waitFor(() => byText("Health rules · ORDERS") !== null, "the sheet");
    expect(byText("billing, shipping")).not.toBeNull();
    await click(byRole("button", "Cancel"));
    await click(byRole("tab", /Events/));
    await waitFor(() => byText("Max deliveries") !== null, "the events");
    expect(byText("seq 7 · 5 deliveries")).not.toBeNull();
  });

  const SLOW = "the server did not answer within the interval";
  const time = (ms: number) => fmt().time(new Date(ms));

  test("while ticks fail the Monitor is not live: the last good numbers stay, with their time and the error; a good tick brings Live back", async () => {
    const { client, watches } = fakeClient();
    const onLive = vi.fn();
    const actions: { refresh?: (() => void) | undefined } = {};
    render(<MonitorTab {...props(client, { onLive, useTabActions: (a) => void Object.assign(actions, a) })} />);
    await waitFor(() => row("INVENTORY") !== null, "rows");
    expect(byText("Live · every 10 s")).not.toBeNull();
    expect(onLive).toHaveBeenLastCalledWith({ status: "live" });
    const failed = (version: number) => [{ t: "begin", full: false, header: header({ version, tMs: T0 + version * 10_000, goodMs: T0, error: SLOW }) }, { t: "end", version }];
    watches[0]!.push(failed(2));
    await waitFor(() => byText("Not current") !== null, "the badge");
    expect(byText(/^Live/)).toBeNull();
    expect(onLive).toHaveBeenLastCalledWith(null);
    // The numbers, the error and the time of the last good tick, not of the failed one.
    expect(row("INVENTORY")).not.toBeNull();
    expect(byRole("group", "Totals")!.textContent).toContain("Messages400");
    expect(byText(`These numbers are from ${time(T0)}, not current. The last tick failed: ${SLOW}`)).not.toBeNull();
    expect(byText(`edge-nats · updated ${time(T0)}`)).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
    // Refresh keeps them too: a new watch would start from nothing.
    await act(async () => actions.refresh!());
    expect(watches).toHaveLength(1);
    expect(row("INVENTORY")).not.toBeNull();
    // Numbers of another day say which.
    watches[0]!.push([{ t: "begin", full: false, header: header({ version: 3, tMs: T0 + 3 * 86_400_000, goodMs: T0, error: SLOW }) }, { t: "end", version: 3 }]);
    await waitFor(() => byText(`edge-nats · updated ${fmt().dateTime(new Date(T0))}`) !== null, "the date");
    watches[0]!.push([{ t: "begin", full: false, header: header({ version: 4, tMs: T0 + 4 * 86_400_000 }) }, { t: "end", version: 4 }]);
    await waitFor(() => byText("Live · every 10 s") !== null, "Live again");
    expect(byText("Not current")).toBeNull();
    expect(byText(/not current/)).toBeNull();
    expect(onLive).toHaveBeenLastCalledWith({ status: "live" });
  });

  test("while ticks fail from the start there is an error with Retry, never zeros; the first good tick shows the rows", async () => {
    const never = header({ tMs: T0, error: SLOW, warnings: 0, criticals: 0 });
    delete never.goodMs;
    delete never.account;
    const { client, watches } = fakeClient([{ t: "begin", full: true, header: never }, { t: "end", version: 1 }]);
    render(<MonitorTab {...props(client)} />);
    await waitFor(() => byRole("button", /Retry/) !== null, "the error");
    expect(byText("Unable to read the server")).not.toBeNull();
    expect(byText(new RegExp(SLOW))).not.toBeNull();
    expect(byText(/^Live/)).toBeNull();
    expect(byRole("group", "Totals")).toBeNull();
    expect(byRole("tab", /Streams/)).toBeNull();
    expect(byText(/updated/)).toBeNull();
    watches[0]!.push(FULL.map((l) => (l.t === "begin" ? { ...l, header: header({ version: 2, tMs: T0 + 10_000 }) } : l)));
    await waitFor(() => row("INVENTORY") !== null, "rows");
    expect(byRole("button", /Retry/)).toBeNull();
    expect(byText("Live · every 10 s")).not.toBeNull();
  });

  test("before the first snapshot: skeleton tiles and rows, no numbers, no Retry (st-loading)", async () => {
    const { client } = fakeClient([]);
    render(<MonitorTab {...props(client)} />);
    await waitFor(() => byRole("group", "Totals") !== null, "the skeleton tiles");
    expect(byRole("group", "Totals")!.getAttribute("aria-busy")).toBe("true");
    expect(byRole("group", "Totals")!.textContent).toBe("");
    expect(document.querySelectorAll('table[aria-busy="true"] tbody tr')).toHaveLength(6);
    expect(byText("Asking edge-nats for its streams and consumers. Rates and sparklines start after the second tick.")).not.toBeNull();
    expect(byText("edge-nats · Collecting the first snapshot")).not.toBeNull();
    expect(byText(/^Live/)).toBeNull();
    expect(byRole("button", /Retry/)).toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  test("no streams: an empty state with New stream, which opens the Streams tab's sheet (st-empty)", async () => {
    const { client } = fakeClient([{ t: "begin", full: true, header: header({ warnings: 0, criticals: 0 }) }, { t: "end", version: 1 }]);
    const openTab = vi.fn();
    render(<MonitorTab {...props(client, { openTab })} />);
    await waitFor(() => byText("No streams on edge-nats") !== null, "the empty state");
    expect(byText("Streams and their consumers appear here as soon as one exists.")).not.toBeNull();
    expect(byRole("textbox", "Filter streams and consumers")).toBeNull();
    await click(byRole("button", "New stream"));
    expect(openTab).toHaveBeenCalledWith({ kind: "nats.streams", params: { create: true }, title: "Streams" });
    expect(await axeViolations()).toEqual([]);
  });

  test("a tick that only missed the account is current, and says what is missing", async () => {
    const { client } = fakeClient(FULL.map((l) => (l.t === "begin" ? { ...l, header: header({ error: "no permission" }) } : l)));
    render(<MonitorTab {...props(client)} />);
    await waitFor(() => row("INVENTORY") !== null, "rows");
    expect(byText("Live · every 10 s")).not.toBeNull();
    expect(byText("Unable to read the account's storage and memory: no permission")).not.toBeNull();
  });

  test("a failing watch shows the error with Retry", async () => {
    const client = {
      nats: {
        monitor: {
          watch: vi.fn(() => {
            const result = Promise.reject(new RpcError("Unavailable", "connection closed"));
            result.catch(() => {});
            return {
              result,
              cancel() {},
              async *chunks() {
                throw new RpcError("Unavailable", "connection closed");
              },
            };
          }),
          control: vi.fn(),
        },
      },
    } as unknown as MightyClient;
    render(<MonitorTab {...props(client)} />);
    await waitFor(() => byRole("button", /Retry/) !== null, "retry");
    await click(byRole("button", /Retry/));
    await settle();
    expect(client.nats.monitor.watch).toHaveBeenCalledTimes(2);
  });
});

describe("the Monitor in other languages", () => {
  test("Vietnamese", async () => {
    await useLanguage("vi");
    const { client, watches } = fakeClient();
    render(<MonitorTab {...props(client)} />);
    await waitFor(() => row("INVENTORY") !== null, "rows");
    expect(byText("Giám sát")).not.toBeNull();
    expect(row("INVENTORY")!.textContent).toContain("Nghiêm trọng");
    expect(byText("Chỉ hiện vấn đề")).not.toBeNull();
    watches[0]!.push([{ t: "begin", full: false, header: header({ version: 2, tMs: T0 + 10_000, goodMs: T0, error: "timed out" }) }, { t: "end", version: 2 }]);
    await waitFor(() => byText("Số liệu cũ") !== null, "the badge");
    expect(byText(/^Trực tiếp/)).toBeNull();
  });

  test("pseudo-language: no hard-coded words", async () => {
    await useLanguage("pseudo");
    const { client } = fakeClient();
    render(<MonitorTab {...props(client)} />);
    await waitFor(() => row("INVENTORY") !== null, "rows");
    await click(byRole("button", /ORDERS/));
    expect(leftovers(document.body, [...DATA, ...NOT_YET, "ORDERS", "INVENTORY", "PAYMENTS", "billing", "shipping", "edge-nats", "KiB", "MiB", "GiB", "JetStream", "API", "msg", "s", "x" /* Base UI's hidden measuring span (a Progress) */])).toEqual([]);
  });
});
