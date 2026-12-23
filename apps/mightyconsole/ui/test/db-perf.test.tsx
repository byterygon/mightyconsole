// The performance view (TSK-76, DOC-19 §6): rates from two samples, who blocks whom, and the tab:
// when it samples and when it does not, what is hidden, the lists and their states.
import { RpcError } from "@byterygon/ambidex";
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type MightyClient, ServicesContext } from "@/app/client";
import { describeError } from "@/app/messages";
import type { DbPerfSample, DbPerfSession, DbPerfStatements, DbPerfTable } from "@/gen/api";
import { dbTool } from "@/tools/db";
import { addSample, blockingTree, HISTORY_MS, mostlyScanned, NO_HISTORY, perfPlace, readPerf } from "@/tools/db/perf";
import { PerfTab } from "@/tools/db/PerfTab";
import { connected, released } from "@/tools/db/state";
import type { TabPlace, TabProps } from "@/tools/types";
import { createFakeServices } from "./support/fake-services";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, cleanup, click, render, settle, type, useLanguage, waitFor } from "./support/render";

const START = Date.UTC(2026, 11, 23, 10, 0, 0);
const sample = (seconds: number, over: Partial<DbPerfSample> = {}): DbPerfSample => ({
  atMs: START + seconds * 1000,
  startedMs: START - 86_400_000,
  resetMs: START - 3_600_000,
  database: "payments",
  sizeBytes: 1024 ** 3,
  active: 2,
  idle: 5,
  idleInTransaction: 1,
  hidden: 0,
  connections: 8,
  maxConnections: 100,
  commits: 1000 + seconds * 10,
  rollbacks: 0,
  blocksHit: 900 + seconds * 9,
  blocksRead: 100 + seconds,
  rowsReturned: seconds * 100,
  rowsFetched: seconds * 20,
  deadlocks: 2,
  tempFiles: 3,
  tempBytes: 4096,
  ...over,
});

describe("the rates", () => {
  const run = (samples: DbPerfSample[], everyMs = 5000) => samples.reduce((h, s) => addSample(h, s, everyMs), NO_HISTORY).points;

  test("are the difference of two samples over the time between them; the first has none", () => {
    const [a, b] = run([sample(0), sample(5)]);
    expect([a!.transactions, a!.hit, a!.active]).toEqual([null, null, 2]);
    expect([b!.transactions, b!.returned, b!.fetched, b!.hit]).toEqual([10, 100, 20, 0.9]);
  });

  test("no rate over a reset or a counter that went back; the next one is there again", () => {
    for (const over of [{ resetMs: START + 4000 }, { commits: 3 }] as Partial<DbPerfSample>[]) {
      const points = run([sample(0), sample(5, over), sample(10, { ...over, ...(over.commits !== undefined ? { commits: 53 } : {}) })]);
      expect(points.map((p) => p.transactions), JSON.stringify(over)).toEqual([null, null, 10]);
      expect(points.map((p) => p.active)).toEqual([2, 2, 2]);
    }
  });

  test("samples far apart leave a gap, not an average over minutes", () => {
    const points = run([sample(0), sample(5), sample(120), sample(125)]);
    expect(points.map((p) => p.transactions)).toEqual([null, 10, null, null, 10]);
    expect(points[2]!.active).toBeNull();
    // A restart is one, however short: what was open before it is not what is open now.
    const restarted = run([sample(0), sample(5), sample(10, { startedMs: START + 7000 })]);
    expect(restarted.map((p) => p.active)).toEqual([2, 2, null, 2]);
    expect(restarted.at(-1)!.transactions).toBeNull();
    // A late answer is not a gap.
    expect(run([sample(0), sample(14)]).map((p) => p.transactions)).toEqual([null, 10]);
  });

  test("no block read is no ratio; the same read twice is one point; 15 minutes are kept", () => {
    expect(run([sample(0), sample(5, { blocksHit: 900, blocksRead: 100 })])[1]!.hit).toBeNull();
    expect(run([sample(0), sample(5), sample(5)])).toHaveLength(2);
    const long = run(Array.from({ length: 400 }, (_, i) => sample(i * 5)));
    expect(long).toHaveLength(HISTORY_MS / 5000);
    expect(long.at(-1)!.t - long[0]!.t).toBeLessThan(HISTORY_MS);
  });
});

const session = (pid: number, over: Partial<DbPerfSession> = {}): DbPerfSession => ({ pid, hidden: false, user: "app_rw", application: "orders-api", database: "payments", kind: "client backend", state: "active", queryAgeMs: 4000, blockedBy: [], query: `SELECT ${pid}`, ...over });

describe("the blocking tree", () => {
  const tree = (sessions: DbPerfSession[]) => blockingTree(sessions).map((n) => [n.pid, n.depth, n.blocks]);

  test("a queue reads as a chain, each session once", () => {
    expect(tree([session(1), session(2, { blockedBy: [1] }), session(3, { blockedBy: [1, 2] }), session(9)])).toEqual([[1, 0, 2], [2, 1, 1], [3, 2, 0]]);
  });

  test("a prepared transaction and a session past the list's end are there by pid; a deadlock ends", () => {
    expect(tree([session(2, { blockedBy: [0] }), session(3, { blockedBy: [77] })])).toEqual([[0, 0, 1], [2, 1, 0], [77, 0, 1], [3, 1, 0]]);
    expect(tree([session(1, { blockedBy: [2] }), session(2, { blockedBy: [1] })]).map((n) => n[0]).sort()).toEqual([1, 2]);
  });

  test("an old idle transaction that blocks nobody is listed last", () => {
    const idle = { state: "idle in transaction" };
    expect(tree([session(5, { ...idle, transactionAgeMs: 360_000 }), session(6, { ...idle, transactionAgeMs: 1000 }), session(1), session(2, { blockedBy: [1] })])).toEqual([[1, 0, 1], [2, 1, 0], [5, 0, 0]]);
  });
});

const table = (name: string, over: Partial<DbPerfTable> = {}): DbPerfTable => ({ schema: "public", name, sizeBytes: 1024 ** 3, sequentialScans: 10, indexScans: 990, liveRows: 1000, deadRows: 20, bloatHidden: false, ...over });

test("a small table, one hardly read and one read by its index get no note", () => {
  const scans = { sequentialScans: 980, indexScans: 20 };
  expect(mostlyScanned(table("a", scans))).toBe(true);
  expect(mostlyScanned(table("a"))).toBe(false);
  expect(mostlyScanned(table("a", { ...scans, sizeBytes: 8192 }))).toBe(false);
  expect(mostlyScanned(table("a", { sequentialScans: 9, indexScans: 0 }))).toBe(false);
});

// ---- The tab ----

const remote = (message: string) => new RpcError("Unavailable", message, { details: { kind: "Remote", system: "db", message, retryable: true } });

const STATEMENTS: DbPerfStatements = {
  status: "ready",
  database: "payments",
  resetMs: START,
  statements: [
    { hidden: false, query: "SELECT *\n  FROM orders", user: "app_rw", calls: 12, totalMs: 65_000, meanMs: 54.2, rows: 300, blocksHit: 99, blocksRead: 1 },
    { hidden: true, user: "etl", calls: 1, totalMs: 10, meanMs: 10, rows: 1, blocksHit: 0, blocksRead: 0 },
  ],
  total: 240,
};

function fakePerf() {
  /** The subscriptions, the open ones among them, and ways to push into the last. */
  const subs: { everyMs: number | null | undefined; open: boolean; push(s: DbPerfSample): void; fail(e: unknown): void }[] = [];
  return {
    subs,
    sample: vi.fn((input: { everyMs?: number | null }) => {
      const queue: (DbPerfSample | { error: unknown })[] = [];
      let wake = () => {};
      const add = (x: DbPerfSample | { error: unknown }) => {
        queue.push(x);
        wake();
      };
      const sub = { everyMs: input.everyMs, open: true, push: add, fail: (error: unknown) => add({ error }) };
      subs.push(sub);
      return {
        unsubscribe() {
          sub.open = false;
          wake();
        },
        async *[Symbol.asyncIterator]() {
          while (sub.open) {
            const next = queue.shift();
            if (next && "error" in next) throw next.error;
            if (next) yield next;
            else await new Promise<void>((r) => (wake = r));
          }
        },
      };
    }),
    activity: vi.fn(async () => ({ sessions: [session(48211), session(48302, { blockedBy: [48211], waitType: "Lock", waitEvent: "tuple", waitMs: 134_000 }), { pid: 700, hidden: true, user: "postgres", application: "psql", database: "payments", blockedBy: [] }], total: 3, active: 2 })),
    locks: vi.fn(async () => ({
      locks: [
        { pid: 48302, type: "tuple", object: "public.orders", mode: "ExclusiveLock", granted: false, blockedBy: [48211] },
        { type: "relation", otherDatabase: "billing", mode: "AccessShareLock", granted: true, blockedBy: [] },
      ],
      total: 2,
    })),
    statements: vi.fn(async (_: { sort: string }) => STATEMENTS),
    tables: vi.fn(async () => ({ tables: [table("audit_events", { sequentialScans: 980, indexScans: 20, bloat: 0.21 }), table("held", { sizeBytes: undefined as never, bloatHidden: true })], total: 2 })),
    indexes: vi.fn(async () => ({
      indexes: [
        { schema: "public", table: "orders", name: "orders_note", sizeBytes: 8192, scans: 0, unique: false, valid: true },
        { schema: "public", table: "orders", name: "orders_pkey", sizeBytes: 8192, scans: 0, unique: true, valid: true },
        { schema: "public", table: "orders", name: "orders_broken", sizeBytes: 8192, scans: 0, unique: false, valid: false },
      ],
      total: 3,
    })),
    replication: vi.fn(async () => ({ inRecovery: false, replicas: [{ pid: 9, hidden: false, application: "replica_a", client: "10.0.2.11", state: "streaming", unsentBytes: -8, replayLagMs: 12, mode: "async" }] })),
    progress: vi.fn(async () => ({ tasks: [{ pid: 52990, hidden: false, command: "VACUUM", database: "payments", object: "public.audit_events", phase: "scanning heap", done: 0.62 }, { pid: 53004, hidden: true }] })),
  };
}

async function setup(params: Record<string, unknown> = {}) {
  const fake = createFakeServices();
  const perf = fakePerf();
  (fake.services.client as unknown as Record<string, unknown>)["db"] = { perf };
  connected("01P", { connId: "c1", readOnly: false, unencrypted: false, serverVersion: "16.4" });
  const places: TabPlace[] = [];
  const props: TabProps = {
    tab: { id: "t1", tool: "db", profileId: "01P", title: "Performance", pinned: false, kind: "db.perf", params },
    profile: { id: "01P", tool: "db", name: "orders-prod", fields: { user: "app_ro", database: "payments" } } as unknown as TabProps["profile"],
    connId: "c1",
    client: fake.services.client as MightyClient,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: vi.fn(),
    navigate: (place) => void places.push(place),
  };
  let change: (over: Partial<TabProps>) => void = () => undefined;
  function Harness() {
    const [over, setOver] = useState<Partial<TabProps>>({});
    change = setOver;
    return (
      <ServicesContext.Provider value={fake.services}>
        <PerfTab {...props} {...over} />
      </ServicesContext.Provider>
    );
  }
  const { container } = render(<Harness />);
  await settle();
  return { perf, container, places, change: (over: Partial<TabProps>) => act(() => change(over)) };
}

const button = (name: string) => [...document.querySelectorAll<HTMLElement>("button, [role=tab], [role=menuitemradio], [role=option]")].find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name) ?? null;
const tab = (name: string) => [...document.querySelectorAll<HTMLElement>("[role=tab]")].find((b) => b.textContent?.startsWith(name)) ?? null;
const rows = () => [...document.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent)).filter((r) => r.length > 1);
const text = () => document.body.textContent ?? "";
const pick = async (interval: string) => {
  await click(button("Auto refresh"));
  await waitFor(() => button(interval) !== null, interval);
  await click(button(interval));
};

describe("the tab", () => {
  beforeEach(() => {
    localStorage.clear();
    // jsdom has no layout: every row is in view.
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(1000);
  });
  afterEach(async () => {
    cleanup();
    released("c1");
    vi.restoreAllMocks();
    localStorage.clear();
    await useLanguage("en");
  });

  test("takes one sample while auto refresh is Off, then samples at the chosen interval", async () => {
    const { perf, container } = await setup();
    expect(perf.subs.map((s) => s.everyMs)).toEqual([undefined]);
    act(() => perf.subs[0]!.push(sample(0)));
    await waitFor(() => document.querySelector("[data-testid=perf-cards]") !== null, "the cards");
    expect(perf.subs[0]!.open).toBe(false);
    const cards = document.querySelector("[data-testid=perf-cards]")!.textContent!;
    expect(cards).toContain("8 / 100");
    expect(cards).toContain("2 active · 1 idle in transaction");
    expect(cards).toContain("90%");
    expect(text()).toContain("Auto refresh is off. Pick an interval");
    expect(text()).toContain("orders-prod · PostgreSQL 16.4 · database payments · up 1 day");
    expect(await axeViolations(container)).toEqual([]);

    await pick("Every 5 secs");
    expect(perf.subs.map((s) => [s.everyMs, s.open])).toEqual([[undefined, false], [5000, true]]);
    act(() => {
      perf.subs[1]!.push(sample(5));
      perf.subs[1]!.push(sample(10));
    });
    await waitFor(() => document.querySelectorAll('[data-slot="chart-plot"]').length === 4, "the charts");
    expect(text()).toContain("Sampled every 5 secs while the tab is visible");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("a size that could not be read is said to be unknown, and the rest is there", async () => {
    const { perf } = await setup();
    const { sizeBytes: _, ...rest } = sample(0);
    act(() => perf.subs[0]!.push(rest));
    await waitFor(() => text().includes("8 / 100"), "the cards");
    expect(text()).toContain("—payments · the size could not be read");
  });

  test("a hidden tab, a hidden page and Pause stop the samples; a tab not shown yet asks for nothing", async () => {
    localStorage.setItem("mightyconsole.refresh.db.perf", "5000");
    const { perf, change } = await setup();
    const open = () => perf.subs.filter((s) => s.open).length;
    expect(open()).toBe(1);
    act(() => perf.subs[0]!.push(sample(0)));
    await settle();
    change({ active: false });
    expect(open()).toBe(0);
    change({});
    expect(open()).toBe(1);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(open()).toBe(0);
    visibility.mockRestore();
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(open()).toBe(1);
    await click(button("Pause auto refresh"));
    expect(open()).toBe(0);
    const before = perf.subs.length;
    change({ active: false });
    change({});
    expect(perf.subs).toHaveLength(before);
  });

  test("after a reconnect the charts go on with what was there; another database's start again", async () => {
    localStorage.setItem("mightyconsole.refresh.db.perf", "5000");
    const { perf, change } = await setup();
    act(() => {
      perf.subs[0]!.push(sample(0));
      perf.subs[0]!.push(sample(5));
    });
    const charts = () => document.querySelectorAll('[data-slot="chart-plot"]').length;
    await waitFor(() => charts() === 4, "the charts");
    change({ connId: null });
    expect(charts()).toBe(0);
    change({ connId: "c2" });
    await waitFor(() => charts() === 4, "the charts of before");
    expect(perf.sample).toHaveBeenLastCalledWith({ connId: "c2", everyMs: 5000 });
    change({ connId: "c2", profile: { id: "01P", tool: "db", name: "orders-prod", fields: { user: "app_ro", database: "billing" } } as unknown as TabProps["profile"] });
    expect(charts()).toBe(0);
  });

  test("statements PostgreSQL gives no text of are not called hidden", async () => {
    const { perf, container } = await setup();
    perf.statements.mockResolvedValue({ ...STATEMENTS, statements: [{ ...STATEMENTS.statements[1]!, hidden: false }] });
    await click(tab("Top statements"));
    await waitFor(() => rows().length === 1, "the statement");
    expect(rows()[0]![0]).toBe("text not readable");
    await click(button("text not readable"));
    expect(text()).toContain("in an encoding this one cannot read");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("a failed sample keeps the cards, says so, and is tried again after the interval", async () => {
    localStorage.setItem("mightyconsole.refresh.db.perf", "5000");
    const { perf } = await setup();
    act(() => perf.subs[0]!.push(sample(0)));
    await waitFor(() => text().includes("8 / 100"), "the cards");
    vi.useFakeTimers();
    try {
      await act(async () => {
        perf.subs[0]!.fail(remote("the server is starting up"));
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(text()).toContain("Unable to update");
      expect(text()).toContain("8 / 100");
      expect(perf.subs).toHaveLength(1);
      await act(async () => void (await vi.advanceTimersByTimeAsync(1500)));
      expect(perf.subs).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("the first sample's error is in place of the cards, with a way to try again", async () => {
    const { perf } = await setup();
    act(() => perf.subs[0]!.fail(remote("the statistics are not there")));
    await waitFor(() => text().includes("the statistics are not there"), "the error");
    await click(button("Retry") ?? button("Try again"));
    expect(perf.subs).toHaveLength(2);
  });

  test("sessions: a hidden one says so with the reason; the PID opens the whole query; nothing acts on it", async () => {
    const { perf, container, places } = await setup();
    await click(tab("Activity"));
    await waitFor(() => rows().length === 3, "the sessions");
    expect(rows()[1]).toEqual(["48302", "app_rw · orders-api", "active", "Lock · tuple", "4 secs", "SELECT 48302"]);
    expect(rows()[2]).toEqual(["700", "postgres · psql", "hidden", "hidden", "hidden", "<insufficient privilege>"]);
    expect(text()).toContain("The connection's user, app_ro, is not one.");
    expect(text()).toContain("3 sessions · 2 active");
    expect([...document.querySelectorAll("button")].filter((b) => /cancel|terminate/i.test(b.textContent ?? ""))).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
    await type(document.querySelector<HTMLInputElement>("input[type=search]")!, "psql");
    expect(rows()).toHaveLength(1);
    await type(document.querySelector<HTMLInputElement>("input[type=search]")!, "nobody");
    expect(text()).toContain("Nothing matches “nobody”.");
    await click(button("Clear search"));
    await click(button("Session 48302"));
    await waitFor(() => document.querySelector("[role=dialog]") !== null, "the details");
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("SELECT 48302");
    // The tab keeps which list is shown, never a statement.
    expect(JSON.stringify(places)).not.toContain("SELECT");
    expect(JSON.stringify({ ...localStorage })).not.toContain("SELECT");
    expect(perf.activity).toHaveBeenCalledTimes(1);
  });

  test("blocking is a tree, locks say who they wait for", async () => {
    const { container } = await setup({ view: "activity", activity: "blocking" });
    await waitFor(() => rows().length === 2, "the tree");
    expect(rows().map((r) => r[3])).toEqual(["blocks 1", "waits 2 mins"]);
    expect(await axeViolations(container)).toEqual([]);
    await click(button("Locks"));
    await waitFor(() => rows()[0]?.[1] === "tuple", "the locks");
    expect(rows()).toEqual([
      ["48302", "tuple", "public.orders", "ExclusiveLock", "Waiting", "48211"],
      ["prepared transaction", "relation", "in database billing", "AccessShareLock", "Yes", "—"],
    ]);
  });

  test("top statements: the order is asked of the server, and a late answer to the old order is dropped", async () => {
    const { perf, container } = await setup({ view: "statements" });
    await waitFor(() => rows().length === 2, "the statements");
    expect(rows()[0]).toEqual(["SELECT * FROM orders", "12", "1 min", "54.2 ms", "300", "99%"]);
    expect(rows()[1]![0]).toBe("<insufficient privilege>");
    expect(text()).toContain("The first 2 of 240");
    expect(await axeViolations(container)).toEqual([]);
    let late!: (s: DbPerfStatements) => void;
    perf.statements.mockImplementationOnce(() => new Promise((r) => (late = r)));
    await click(button("Refresh"));
    await click(document.querySelector("[data-slot=select]"));
    await waitFor(() => button("Calls") !== null, "the orders");
    perf.statements.mockImplementationOnce(async () => ({ ...STATEMENTS, statements: [STATEMENTS.statements[1]!] }));
    await click([...document.querySelectorAll<HTMLElement>("[role=option]")].find((o) => o.textContent === "Calls")!);
    await waitFor(() => rows().length === 1, "the new order");
    expect(perf.statements).toHaveBeenLastCalledWith({ connId: "c1", sort: "calls" });
    await act(async () => late(STATEMENTS));
    expect(rows()).toHaveLength(1);
  });

  test("without pg_stat_statements it explains the steps and creates nothing", async () => {
    const { perf, container, change } = await setup();
    perf.statements.mockResolvedValue({ status: "notInstalled", database: "payments", statements: [], total: 0 });
    await click(tab("Top statements"));
    await waitFor(() => text().includes("pg_stat_statements is not installed on payments"), "the state");
    expect(text()).toContain("Mightyconsole does not install extensions.");
    expect(button("Copy the steps")).not.toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    perf.statements.mockResolvedValue({ status: "notLoaded", database: "payments", statements: [], total: 0 });
    await click(button("Refresh"));
    await waitFor(() => text().includes("PostgreSQL did not load pg_stat_statements"), "the other state");
    change({ connId: null });
    expect(text()).toContain("Connect to orders-prod");
  });

  test("tables, indexes, replicas and progress", async () => {
    const { container } = await setup({ view: "tables" });
    await waitFor(() => rows().length === 2, "the tables");
    expect(rows()[0]!.slice(0, 4)).toEqual(["public.audit_events", "1.0 GiB", "2% index", "20"]);
    expect(rows()[1]![1]).toBe("locked");
    expect(rows()[1]!.at(-1)).toBe("hidden");
    expect(text()).toContain("public.audit_events is read by sequential scans 98% of the time.");
    expect(await axeViolations(container)).toEqual([]);
    await click(button("Indexes"));
    await waitFor(() => rows().length === 3, "the indexes");
    // A key is needed without a scan too.
    expect(rows().map((r) => r.at(-1))).toEqual(["Not used", "—", "Not valid"]);
    await click(tab("Replication and progress"));
    await waitFor(() => rows().length === 3, "the rest");
    expect(rows()[0]).toEqual(["replica_a", "10.0.2.11", "streaming", "0 B", "12 ms", "async"]);
    expect(rows()[1]!.at(-1)).toContain("62%");
    expect(rows()[2]![1]).toBe("<insufficient privilege>");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("a list that fails says why; the old rows stay after a later failure", async () => {
    const { perf } = await setup();
    perf.locks.mockRejectedValueOnce(remote("too many locks"));
    await click(tab("Activity"));
    await click(button("Locks"));
    await waitFor(() => text().includes("too many locks"), "the error");
    await click(button("Refresh"));
    await waitFor(() => rows().length === 2, "the locks");
    expect(text()).not.toContain("too many locks");
    perf.locks.mockRejectedValueOnce(remote("too many locks"));
    await click(button("Refresh"));
    await waitFor(() => text().includes("too many locks"), "the error again");
    expect(rows()).toHaveLength(2);
  });

  // `x` is the text Base UI hides in a Meter.
  test("every view speaks Vietnamese, and has no word outside the messages", async () => {
    const SHOWN = [
      ...DATA,
      ..."orders-prod PostgreSQL payments PID SELECT FROM orders app_rw app_ro orders-api postgres psql Lock tuple relation public.orders ExclusiveLock AccessShareLock active insufficient privilege public.audit_events public.held public.orders_note public.orders_pkey public.orders_broken replica_a streaming async VACUUM scanning heap B GiB KiB ms sec secs min mins hr day etl x".split(" "),
    ];
    for (const lng of ["pseudo", "vi"] as const) {
      for (const params of [{}, { view: "activity" }, { view: "activity", activity: "blocking" }, { view: "activity", activity: "locks" }, { view: "statements" }, { view: "tables" }, { view: "tables", relations: "indexes" }, { view: "replication" }]) {
        await useLanguage(lng);
        const { perf, container } = await setup(params);
        act(() => perf.subs[0]!.push(sample(0)));
        await settle();
        if (lng === "pseudo") expect(leftovers(container, SHOWN), JSON.stringify(params)).toEqual([]);
        else expect(container.textContent).toContain("Hiệu năng");
        cleanup();
      }
    }
  });
});

test("the place reads back, unknown words fall to the first view, and the tree has its row", () => {
  expect(readPerf({ view: "tables", relations: "indexes", order: "x" })).toEqual({ view: "tables", activity: "sessions", relations: "indexes", order: "totalTime" });
  const p = { id: "01P" } as TabProps["profile"];
  expect(dbTool.nodeOfTab(perfPlace(), p)).toEqual(["01P/performance"]);
});
