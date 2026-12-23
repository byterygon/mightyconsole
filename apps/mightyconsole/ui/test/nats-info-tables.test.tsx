// The NATS screens of TSK-345 (mockup nats-info-tables): a stream's Info cards, limits and
// Configuration view, the columns a list keeps, Watch as a view of a bucket and of an object store with
// a run that a change of view neither loses nor doubles, the empty states with one primary, and a key
// list of 10,000 that renders a screenful, against stub clients.
import { inThreadArrowDecoder } from "@byterygon/ambidex/arrow-decoder";
import { act, useState, type ReactNode } from "react";
import { RpcError } from "@byterygon/ambidex";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ServicesContext, type MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { ProgressBus } from "@/app/progress";
import { loadPersisted, StoreProvider } from "@/app/store";
import type { NatsConsumerInfo, NatsKvKey, NatsStreamConfig, NatsStreamInfo, NatsStreamSummary } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { MemoryStorage } from "@/profiles/storage";
import { KvBucketsTab } from "@/tools/nats/KvBuckets";
import { KvTab } from "@/tools/nats/KvTab";
import { ObjectBucketsTab } from "@/tools/nats/ObjectBuckets";
import { ObjectTab } from "@/tools/nats/ObjectTab";
import { StreamTab } from "@/tools/nats/StreamTab";
import { StreamsTab } from "@/tools/nats/StreamsTab";
import { formatLongCount, formatPercent, formatShortCount } from "@/tools/nats/format";
import { nearLimitOf } from "@/tools/nats/monitor/rules";
import { limitTone } from "@/tools/nats/parts";
import { profile as schema } from "@/tools/nats/profile";
import { resetTreeData } from "@/tools/nats/tree-data";
import type { TabPlace, TabProps } from "@/tools/types";
import { messageCall, messageTable } from "./support/messages";
import { axeViolations, byRole, byText, cleanup, click, render, type, waitFor } from "./support/render";

afterEach(() => {
  cleanup();
  resetTreeData();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const record = (extras: Record<string, unknown> = {}): ProfileRecord => ({ id: "01N", tool: "nats", version: 1, name: "edge-nats", createdAt: "x", updatedAt: "x", ...schema.defaults(), extras });

function props(client: unknown, kind: string, params: Record<string, unknown> = {}, extras: Record<string, unknown> = {}): TabProps {
  return {
    tab: { id: "t1", tool: "nats", profileId: "01N", kind, params, title: "t", pinned: false },
    profile: record(extras),
    connId: "conn-1",
    client: client as MightyClient,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: vi.fn(),
  };
}

async function mount(ui: ReactNode) {
  const storage = new MemoryStorage();
  const persisted = await loadPersisted(storage, ["nats"]);
  const services = { decoder: inThreadArrowDecoder(), progress: new ProgressBus() };
  return render(
    <ServicesContext.Provider value={services as never}>
      <StoreProvider persisted={persisted} storage={storage} saveDelayMs={0}>
        {ui}
      </StoreProvider>
    </ServicesContext.Provider>,
  );
}

/** Every element's clientWidth is `px`, and an observed element says so at once. */
function layoutWidth(px: number) {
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
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(px);
}

const buttons = (name: string) => [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === name);
const heads = () => [...document.querySelectorAll("thead th")].map((th) => th.querySelector("button")?.textContent?.trim() || th.textContent?.trim() || "");
const fact = (term: string) => [...document.querySelectorAll("dt")].find((dt) => dt.textContent === term)?.nextElementSibling ?? null;
const failure = () => Promise.reject(new RpcError("Unavailable", "nats: timeout"));

const CONFIG: NatsStreamConfig = {
  name: "ORDERS",
  subjects: ["orders.>"],
  storage: "file",
  retention: "limits",
  discard: "old",
  discardNewPerSubject: false,
  maxBytes: 1000,
  maxAgeMs: 86_400_000,
  replicas: 1,
  duplicateWindowMs: 120_000,
  allowDirect: true,
  allowRollup: false,
  denyDelete: false,
  denyPurge: true,
  allowMessageTtl: false,
  allowCounter: false,
  allowSchedules: false,
  allowAtomic: false,
  allowBatched: false,
  compression: "none",
  sealed: false,
  sources: [],
};
const stream = (state: Partial<NatsStreamInfo["state"]> = {}, config: Partial<NatsStreamConfig> = {}, over: Partial<NatsStreamInfo> = {}): NatsStreamInfo => ({
  config: { ...CONFIG, ...config },
  createdUs: 1_794_000_000_000_000,
  state: { messages: 100, bytes: 850, firstSequence: 1, firstUs: (Date.now() - 86_400_000) * 1000, lastSequence: 100, lastUs: Date.now() * 1000, consumers: 0, subjects: 1, deleted: 0, ...state },
  sources: [],
  subjectCounts: [{ subject: "orders.created", messages: 100 }],
  ...over,
});
const CONSUMER: NatsConsumerInfo = {
  stream: "ORDERS",
  name: "billing",
  createdUs: 1_794_000_000_000_000,
  config: { name: "billing", durable: true, filterSubjects: ["orders.paid"], deliver: "all", ackPolicy: "explicit", ackWaitMs: 30_000, maxDeliver: 5, replay: "instant", headersOnly: false },
  delivered: { consumer: 1, stream: 1 },
  ackFloor: { consumer: 1, stream: 1 },
  numPending: 3,
  numAckPending: 2,
  numRedelivered: 1,
  numWaiting: 1,
  pushBound: false,
  paused: false,
};

const streamClient = (info: NatsStreamInfo, consumers: NatsConsumerInfo[] = []) => ({
  nats: {
    monitor: { watch: vi.fn(() => ({ chunks: async function* () {}, result: new Promise<never>(() => undefined), cancel: vi.fn() })), control: vi.fn(async () => ({})) },
    js: { streams: { info: vi.fn(async () => info), list: vi.fn(async () => []), browse: vi.fn() }, consumers: { list: vi.fn(async () => consumers) } },
  },
  messaging: { filter: { check: vi.fn(async () => ({ ok: true, errors: [] })) }, schemas: { inspect: vi.fn() } },
});

describe("the thresholds of a usage", () => {
  test("are the Monitor's Near a limit rule: built in, the profile's, the stream's own, earlier when Discard is new, none when off", () => {
    const orders = { name: "ORDERS", discard: "old" };
    expect(nearLimitOf({})).toEqual({ warning: 80, critical: 95 });
    expect(nearLimitOf({}, { ...orders, discard: "new" })).toEqual({ warning: 80, critical: 90 });
    const extras = { monitor: { defaults: { nearLimit: { warning: 70 } }, streams: { ORDERS: { nearLimit: { critical: 85 } }, QUIET: { nearLimit: { on: false } } } } };
    expect(nearLimitOf(extras)).toEqual({ warning: 70, critical: 95 });
    expect(nearLimitOf(extras, orders)).toEqual({ warning: 70, critical: 85 });
    // As the server's rule: the lower of the two.
    expect(nearLimitOf(extras, { ...orders, discard: "new" })).toEqual({ warning: 70, critical: 85 });
    expect(nearLimitOf(extras, { name: "QUIET", discard: "old" })).toBeNull();
    expect([79.9, 80, 95].map((p) => limitTone(p, { warning: 80, critical: 95 }))).toEqual(["ok", "warning", "critical"]);
    expect(limitTone(100, null)).toBe("ok");
  });

  test("numbers in cards and bars", () => {
    expect(formatShortCount(98_412_004_507)).toBe("98.4 B");
    expect(formatLongCount(1_284_507)).toBe("1,284,507");
    expect(formatLongCount(98_412_004_507)).toBe("98.4 B");
    expect(formatPercent(84.4)).toBe("84 %");
    expect(formatPercent(0)).toBe("0 %");
  });
});

describe("a stream's Info", () => {
  const show = async (info: NatsStreamInfo, extras: Record<string, unknown> = {}, consumers: NatsConsumerInfo[] = []) => {
    const p = props(streamClient(info, consumers), "nats.stream", { stream: "ORDERS" }, extras);
    await mount(<StreamTab {...p} />);
    await waitFor(() => byRole("group", "Summary") !== null, "Info");
    return p;
  };
  const meter = (name: string) => byRole("meter", name)?.getAttribute("data-intent") ?? null;

  test("a usage is coloured by this stream's thresholds and says so in words; Age never is; no limit, no bar", async () => {
    await show(stream());
    expect(meter("Bytes")).toBe("warning");
    expect(byText("85 % · Near the limit")).not.toBeNull();
    // A day old with a Max age of a day: what the stream is set to do.
    expect(meter("Age")).toBe("accent");
    expect(byText("100 % · Older messages are removed")).not.toBeNull();
    expect(byRole("meter", "Messages")).toBeNull();
    expect(byText("100 · no limit")).not.toBeNull();
    cleanup();
    await show(stream(), { monitor: { streams: { ORDERS: { nearLimit: { warning: 90 } } } } });
    expect(meter("Bytes")).toBe("accent");
    expect(byText("85 %")).not.toBeNull();
    cleanup();
    await show(stream({ messages: 100 }, { discard: "new", maxMessages: 100 }));
    expect(meter("Messages")).toBe("danger");
    expect(byText("100 % · At the limit")).not.toBeNull();
  });

  test("the Messages and Consumers cards open their tabs; what was deleted inside is a caption", async () => {
    await show(stream({ deleted: 1_204_551, messages: 98_412_004_507 }), {}, [CONSUMER]);
    const card = byRole("group", "Summary")!.querySelectorAll("button");
    expect([...card].map((b) => b.title)).toEqual(["Open Messages", "Open Consumers"]);
    expect(card[0]!.textContent).toBe("Messages98.4 B1.2 M deleted inside");
    expect(card[0]!.querySelector("[title='98,412,004,507']")).not.toBeNull();
    expect(card[0]!.querySelector("[title='1,204,551 deleted inside']")).not.toBeNull();
    await click(card[1]!);
    await waitFor(() => byRole("tab", /Consumers/)?.getAttribute("aria-selected") === "true", "the Consumers tab");
  });

  test("an empty stream: no first or last message, no age, one line in place of the subjects and the way to publish", async () => {
    const p = await show(stream({ messages: 0, bytes: 0, firstSequence: 0, firstUs: 0, lastSequence: 0, lastUs: 0, subjects: 0 }, { subjects: ["orders.>", "orders.test"] }, { subjectCounts: [] }));
    expect(byRole("group", "Summary")!.textContent).toBe("Messages0Bytes0 BSubjects0Consumers0First message—Last message—");
    expect(byText("— / 24h")).not.toBeNull();
    expect(byText("No messages in ORDERS")).not.toBeNull();
    expect(byText("A single server")).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
    await click(byRole("button", "Publish message…"));
    // A pattern is no subject to publish to: the first whole one.
    expect(p.openTab).toHaveBeenCalledWith(expect.objectContaining({ kind: "nats.publish", params: { mode: "stream", subject: "orders.test" } }));
  });

  test("a sealed stream offers no Publish", async () => {
    await show(stream({ messages: 0 }, { sealed: true }, { subjectCounts: [] }));
    expect(byText("No messages in ORDERS")).not.toBeNull();
    expect(byRole("button", "Publish message…")).toBeNull();
  });
});

describe("a stream's Configuration", () => {
  test("every setting has its row, what is not set says —, a long value has a copy button; the server's own labels stay out", async () => {
    const subjects = ["orders.eu-west-1.production.reporting.>", "orders.eu-west-1.production.archive.>"];
    const c = streamClient(stream({}, { subjects, metadata: { owner: "payments", "_nats.ver": "2.12.15" }, republish: { source: "orders.>", destination: "audit.>", headersOnly: true } }));
    await mount(<StreamTab {...props(c, "nats.stream", { stream: "ORDERS", view: "config" })} />);
    await waitFor(() => byRole("tab", "Configuration")?.getAttribute("aria-selected") === "true", "the tab of the address");
    expect([...document.querySelectorAll("[role=tab]")].at(-1)?.textContent).toBe("Configuration");
    expect([...document.querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual([
      ...["Max messages", "Max bytes", "Max age", "Per subject", "Max message size", "Max consumers", "Consumer max ack pending", "Consumer inactive threshold"],
      ...["Storage", "Retention", "Discard", "Replicas", "Placement", "First sequence", "Created"],
      ...["Subjects", "Publishing", "Duplicates", "Message TTL", "Rollup", "Subject transform", "Republish"],
      ...["Direct get", "Deny delete", "Deny purge"],
      "owner",
    ]);
    expect(fact("Max messages")?.textContent).toBe("—");
    expect(fact("Placement")?.textContent).toBe("—");
    expect(fact("Publishing")?.textContent).toBe("—");
    expect(fact("Max age")?.textContent).toBe("24h");
    expect(fact("Deny purge")?.textContent).toBe("yes");
    expect(fact("Republish")?.textContent).toContain("orders.> → audit.> · headers only");
    expect(fact("Subjects")?.querySelector("[title]")?.getAttribute("title")).toBe(subjects.join(", "));
    expect(byRole("button", "Copy value of Subjects")).not.toBeNull();
    expect(byRole("button", "Copy value of Max age")).toBeNull();
    // Read only: nothing here changes the stream.
    expect(document.querySelector("dl input, dl [role=switch]")).toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  test("without labels Metadata says so", async () => {
    await mount(<StreamTab {...props(streamClient(stream()), "nats.stream", { stream: "ORDERS", view: "config" })} />);
    await waitFor(() => byText("No metadata") !== null, "the empty part");
  });
});

const SUMMARY: NatsStreamSummary = { name: "ORDERS", subjects: ["orders.>"], messages: 1, bytes: 1, consumers: 1, createdUs: 1, storage: "file", retention: "limits", sealed: false, allowMessageTtl: false, allowCounter: false, allowSchedules: false, allowAtomic: false, allowBatched: false };
const BUCKET = { bucket: "config", values: 2, bytes: 546, history: 5, storage: "file" as const, replicas: 1, compression: false, allowTtl: false, createdUs: 1_794_000_000_000_000 };

describe("the columns a table keeps", () => {
  test("Streams and buckets have six; a kept sort by a column that is gone and old widths leave them as they are", async () => {
    localStorage.setItem("mightyconsole:@human%3Aaccount%3A01ADMIN:columns.nats.kvBuckets", JSON.stringify([100, 101, 102, 103, 104, 105, 106]));
    const client = { nats: { js: { streams: { list: vi.fn(async () => [{ ...SUMMARY, name: "B" }, { ...SUMMARY, name: "A" }]) } }, kv: { buckets: { list: vi.fn(async () => [BUCKET]) } } } };
    render(<StreamsTab {...props(client, "nats.streams", { sort: { streams: { column: "created", direction: "descending" } } })} />);
    await waitFor(() => byRole("button", "A") !== null, "the streams");
    expect(heads()).toEqual(["Name", "Subjects", "Storage", "Messages", "Bytes", "Consumers"]);
    expect([...document.querySelectorAll("tbody td:first-child")].map((td) => td.textContent)).toEqual(["B", "A"]);
    cleanup();
    render(<KvBucketsTab {...props(client, "nats.kvs", { sort: { kvBuckets: { column: "history", direction: "ascending" } } })} />);
    await waitFor(() => byRole("button", "config") !== null, "the buckets");
    expect(heads()).toEqual(["Bucket", "Values", "Bytes", "TTL", "Storage", "Created"]);
    expect(document.querySelector("colgroup")).toBeNull();
  });

  test("a stream's Consumers leave three out when narrow", async () => {
    const all = ["Name", "Health", "Filter", "Where it is", "Not delivered yet", "Awaiting ack", "Redelivered", "Waiting pulls", "Last delivery", "Actions"];
    const show = async () => {
      await mount(<StreamTab {...props(streamClient(stream({ consumers: 1 }), [CONSUMER]), "nats.stream", { stream: "ORDERS", view: "consumers" })} />);
      await waitFor(() => byRole("button", "billing") !== null, "the consumers");
      const shown = all.filter((h) => heads().some((x) => x.startsWith(h)));
      expect(document.querySelectorAll("tbody tr:first-child td")).toHaveLength(shown.length);
      return shown;
    };
    layoutWidth(1600);
    expect(await show()).toEqual(all);
    cleanup();
    layoutWidth(900);
    expect(await show()).toEqual(["Name", "Health", "Where it is", "Not delivered yet", "Awaiting ack", "Last delivery", "Actions"]);
  });
});

const STORE = { bucket: "files", bytes: 546, storage: "file" as const, replicas: 1, compression: false, sealed: false, createdUs: 1 };
const OBJECT = { bucket: "files", name: "readme.txt", size: 32, chunks: 1, modifiedUs: 1, digest: "SHA-256=xyz", headers: [], metadata: {}, nuid: "N1" };

/** A watch that delivers two entries and stays open. */
const watching = () => {
  const calls: ReturnType<typeof messageCall>[] = [];
  const watch = vi.fn(() => {
    const built = messageCall(messageTable([{ subject: "a", value: "1" }, { subject: "b", value: "2" }]), { scanned: 2, matched: 2, dropped: 0, decodeErrors: 0, endReason: "cancelled", lastPositions: [] }, { endless: true });
    calls.push(built);
    return built.call;
  });
  return { watch, calls };
};

const kvClient = (over: Record<string, unknown> = {}, info: Record<string, unknown> = {}) => ({
  nats: { kv: { buckets: { info: vi.fn(async () => ({ ...BUCKET, ...info })) }, keys: vi.fn(async () => ({ keys: [] as NatsKvKey[], truncated: false })), history: vi.fn(async () => []), watch: vi.fn(), ...over } },
  messaging: { filter: { check: vi.fn(async () => ({ ok: true, errors: [] })) }, schemas: { inspect: vi.fn() } },
});
const objClient = (over: Record<string, unknown> = {}, info: Record<string, unknown> = {}) => ({
  nats: { obj: { buckets: { info: vi.fn(async () => ({ ...STORE, ...info })) }, list: vi.fn(async () => ({ objects: [OBJECT], truncated: false })), watch: vi.fn(), ...over } },
  messaging: { filter: { check: vi.fn(async () => ({ ok: true, errors: [] })) }, schemas: { inspect: vi.fn() } },
});

describe("Watch, the second view of a bucket and of an object store", () => {
  /** The shell's part: the tab follows what the screen navigates to. */
  function Shell({ first, of }: { first: TabProps; of(p: TabProps): ReactNode }) {
    const [tab, setTab] = useState(first.tab);
    return (
      <>
        <output data-testid="view">{String(tab.params["view"] ?? "")}</output>
        {of({ ...first, tab, navigate: (place: TabPlace) => setTab((t) => ({ ...t, params: place.params })) })}
      </>
    );
  }
  const run = () => document.querySelector<HTMLButtonElement>("[data-slot=message-viewer-run]")!;
  const view = () => document.querySelector("[data-testid=view]")?.textContent;

  test.each([
    ["a bucket", "Keys", () => { const w = watching(); return { ...w, first: props(kvClient({ watch: w.watch }), "nats.kv", { bucket: "config", view: "watch" }), of: (p: TabProps) => <KvTab {...p} /> }; }],
    ["an object store", "Objects", () => { const w = watching(); return { ...w, first: props(objClient({ watch: w.watch }), "nats.object", { bucket: "files", view: "watch" }), of: (p: TabProps) => <ObjectTab {...p} /> }; }],
  ])("%s: a run goes on in the other view, is there on the way back, and ends with the tab", async (_name, list, make) => {
    const { watch, calls, first, of } = make();
    const shown = await mount(<Shell first={first} of={of} />);
    await waitFor(() => run() !== null, "the watch");
    expect([...document.querySelectorAll("[role=tab]")].slice(0, 2).map((x) => x.textContent?.replace(/[^A-Za-z].*$/, ""))).toEqual([list, "Watch"]);
    // Nothing runs until asked.
    expect(watch).not.toHaveBeenCalled();
    await click(run());
    await waitFor(() => watch.mock.calls.length === 1 && run().disabled, "running");
    await click(byRole("tab", new RegExp(list)));
    expect(view()).toBe(list === "Keys" ? "keys" : "objects");
    expect(calls[0]!.state.cancelled).toBe(false);
    await click(byRole("tab", "Watch"));
    expect(view()).toBe("watch");
    expect(run().disabled).toBe(true);
    expect(watch).toHaveBeenCalledTimes(1);
    shown.unmount();
    await waitFor(() => calls[0]!.state.cancelled, "the run ended with the tab");
  });

  test("Upload is there while watching, except on a sealed store", async () => {
    await mount(<ObjectTab {...props(objClient(), "nats.object", { bucket: "files", view: "watch" })} />);
    await waitFor(() => run() !== null, "the watch");
    expect((byRole("button", "Upload") as HTMLButtonElement).disabled).toBe(false);
    cleanup();
    await mount(<ObjectTab {...props(objClient({}, { sealed: true }), "nats.object", { bucket: "files", view: "watch" })} />);
    await waitFor(() => run() !== null, "the watch");
    expect((byRole("button", "Upload") as HTMLButtonElement).disabled).toBe(true);
  });

  test("the tab's shortcut starts the watch in Watch and uploads in Objects", async () => {
    const w = watching();
    let actions: { primary?: (() => void) | undefined } = {};
    const p = { ...props(objClient({ watch: w.watch }), "nats.object", { bucket: "files" }), useTabActions: (a: typeof actions) => void (actions = a) };
    await mount(<ObjectTab {...p} />);
    await waitFor(() => byRole("button", "readme.txt") !== null, "the objects");
    await click(byRole("tab", "Watch"));
    actions.primary?.();
    await waitFor(() => w.watch.mock.calls.length === 1, "the watch started");
  });
});

describe("empty states: the primary once, no filter over nothing", () => {
  const list = (value: () => Promise<unknown>) => ({ nats: { server: { info: vi.fn(async () => ({})) }, js: { streams: { list: vi.fn(value) } }, kv: { buckets: { list: vi.fn(value) } }, obj: { buckets: { list: vi.fn(value) } } } });
  test.each([
    ["Streams", "nats.streams", (p: TabProps) => <StreamsTab {...p} />, "No streams on edge-nats", "New stream"],
    ["KV buckets", "nats.kvs", (p: TabProps) => <KvBucketsTab {...p} />, "No KV buckets on edge-nats", "New bucket"],
    ["object stores", "nats.objects", (p: TabProps) => <ObjectBucketsTab {...p} />, "No object stores on edge-nats", "New object store"],
  ])("%s", async (_name, kind, of, title, action) => {
    render(of(props(list(async () => []), kind)));
    await waitFor(() => byText(title) !== null, "the empty state");
    expect(buttons(action)).toHaveLength(1);
    expect(document.querySelector("[data-slot=empty-state]")?.contains(buttons(action)[0]!)).toBe(true);
    expect(document.querySelector("input")).toBeNull();
    expect(await axeViolations()).toEqual([]);
    await click(buttons(action)[0]!);
    await waitFor(() => document.querySelector("form") !== null, "the sheet");
    cleanup();
    // A first read that failed: nothing to filter, and nothing says there is none.
    render(of(props(list(failure), kind)));
    await waitFor(() => byRole("button", "Retry") !== null, "the error");
    expect(byText(title)).toBeNull();
    expect(buttons(action)).toHaveLength(0);
    expect(document.querySelector("input")).toBeNull();
  });

  test("only streams behind KV: the switch that shows them stays", async () => {
    render(<StreamsTab {...props(list(async () => [{ ...SUMMARY, name: "KV_config", subjects: ["$KV.config.>"] }]), "nats.streams")} />);
    await waitFor(() => byText("No streams on edge-nats") !== null, "the empty state");
    await click(byRole("switch"));
    expect(byRole("button", "KV_config")).not.toBeNull();
  });

  test("clearing a filter by hand keeps the field, its focus and the last answer until the next one", async () => {
    let answer: (v: NatsStreamSummary[]) => void = () => {};
    const streams = vi.fn((i: { subject: string | null }) => (i.subject ? Promise.resolve([]) : new Promise<NatsStreamSummary[]>((r) => (answer = r))));
    render(<StreamsTab {...props({ nats: { js: { streams: { list: streams } } } }, "nats.streams")} />);
    await waitFor(() => streams.mock.calls.length === 1, "the first read");
    answer([SUMMARY]);
    await waitFor(() => byRole("button", "ORDERS") !== null, "the streams");
    const input = document.querySelector("input")!;
    input.focus();
    await type(input, "nope");
    await waitFor(() => byText("No streams match nope") !== null, "no match");
    await type(input, "");
    await waitFor(() => streams.mock.calls.length === 3, "asked again");
    expect(byText("No streams on edge-nats")).toBeNull();
    expect(document.activeElement).toBe(input);
    answer([SUMMARY]);
    await waitFor(() => byRole("button", "ORDERS") !== null, "the streams again");
  });

  test("a bucket without keys: Put key moves into the empty state, and back to the header in Watch; delete markers keep Show deleted", async () => {
    await mount(<KvTab {...props(kvClient({}, { values: 0 }), "nats.kv", { bucket: "config" })} />);
    await waitFor(() => byText("No keys in config") !== null, "the empty state");
    expect(buttons("Put key")).toHaveLength(1);
    expect(document.querySelector("[data-slot=empty-state]")?.contains(buttons("Put key")[0]!)).toBe(true);
    expect(document.querySelector("input[aria-label='Filter keys']")).toBeNull();
    await click(byRole("tab", "Watch"));
    expect(buttons("Put key")).toHaveLength(1);
    cleanup();
    await mount(<KvTab {...props(kvClient({}, { values: 3 }), "nats.kv", { bucket: "config" })} />);
    await waitFor(() => byText("No keys in config") !== null, "the empty state");
    expect(document.querySelector("input[aria-label='Filter keys']")).not.toBeNull();
  });

  test("an object store without objects: Upload once; a filter without a match keeps the header's", async () => {
    await mount(<ObjectTab {...props(objClient({ list: vi.fn(async () => ({ objects: [], truncated: false })) }), "nats.object", { bucket: "files" })} />);
    await waitFor(() => byText("No objects in files") !== null, "the empty state");
    expect(buttons("Upload")).toHaveLength(1);
    expect(document.querySelector("input[aria-label='Filter objects']")).toBeNull();
    await click(byRole("tab", "Watch"));
    expect(buttons("Upload")).toHaveLength(1);
  });

  test("a stream without consumers: New consumer once, without the legend", async () => {
    await mount(<StreamTab {...props(streamClient(stream()), "nats.stream", { stream: "ORDERS", view: "consumers" })} />);
    await waitFor(() => byText("No consumers on ORDERS") !== null, "the empty state");
    expect(buttons("New consumer…")).toHaveLength(1);
    expect(byText("Awaiting ack")).toBeNull();
  });
});

describe("a bucket of 10,000 keys", () => {
  const KEYS: NatsKvKey[] = Array.from({ length: 10_000 }, (_, i) => ({ key: `user.${String(i).padStart(5, "0")}`, revision: i + 1, operation: "put", createdUs: 1_794_000_000_000_000, size: 1, preview: "x" }));
  const rows = () => [...document.querySelectorAll<HTMLTableRowElement>("table[aria-label='Keys'] tbody tr:not([data-spacer])")];

  test("renders the rows in view, says how many there are, and still selects, sorts and filters", async () => {
    const keys = vi.fn(async (i: { filter: string | null }) => ({ keys: i.filter ? KEYS.slice(0, 3) : KEYS, truncated: false }));
    await mount(<KvTab {...props(kvClient({ keys }), "nats.kv", { bucket: "config" })} />);
    await waitFor(() => rows().length > 0, "the keys");
    expect(rows().length).toBeLessThan(60);
    const table = document.querySelector("table[aria-label='Keys']")!;
    expect(table.getAttribute("aria-rowcount")).toBe("10001");
    // The first key's pane is open; another key selects.
    expect(rows()[0]!.hasAttribute("data-selected")).toBe(true);
    await click(byRole("button", "user.00002"));
    expect(rows()[2]!.hasAttribute("data-selected")).toBe(true);
    expect(document.querySelector("aside[aria-label='Key user.00002']")).not.toBeNull();
    // Sorting orders every key, not the rendered ones.
    await click(byRole("button", "Revision"));
    await click(byRole("button", "Revision"));
    expect(rows()[0]!.textContent).toContain("user.09999");
    expect(rows().length).toBeLessThan(60);
    await type(document.querySelector("input[aria-label='Filter keys']") as HTMLInputElement, "user.*");
    await waitFor(() => rows().length === 3, "the filtered keys");
  });

  test("scrolling renders the rows there", async () => {
    await mount(<KvTab {...props(kvClient({ keys: vi.fn(async () => ({ keys: KEYS, truncated: false })) }), "nats.kv", { bucket: "config" })} />);
    await waitFor(() => rows().length > 0, "the keys");
    const box = document.querySelector<HTMLElement>("[data-slot=table][aria-label='Keys']")!;
    box.scrollTop = 100_000;
    box.dispatchEvent(new Event("scroll"));
    await waitFor(() => !rows().some((r) => r.textContent?.includes("user.00000")), "other rows");
    expect(rows().length).toBeLessThan(60);
  });
});

describe("a step to another bucket in the same tab", () => {
  test.each([
    ["a bucket", "nats.kv", "Keys", (watch: unknown) => kvClient({ watch }), (p: TabProps) => <KvTab {...p} />, (client: ReturnType<typeof kvClient> | ReturnType<typeof objClient>) => "kv" in client.nats && client.nats.kv.buckets.info.mockImplementation(async () => ({ ...BUCKET, bucket: "BBB" }))],
    ["an object store", "nats.object", "Objects", (watch: unknown) => objClient({ watch }), (p: TabProps) => <ObjectTab {...p} />, (client: ReturnType<typeof kvClient> | ReturnType<typeof objClient>) => "obj" in client.nats && client.nats.obj.buckets.info.mockImplementation(async () => ({ ...STORE, bucket: "BBB" }))],
  ])("%s: the run is cancelled and nothing of the last one shows", async (_name, kind, _list, clientOf, of, answerBbb) => {
    const calls: ReturnType<typeof messageCall>[] = [];
    const watch = vi.fn(() => {
      const built = messageCall(messageTable([{ subject: "from.aaa", value: "1" }]), { scanned: 1, matched: 1, dropped: 0, decodeErrors: 0, endReason: "cancelled", lastPositions: [] }, { endless: true });
      calls.push(built);
      return built.call;
    });
    const client = clientOf(watch);
    const onLive = vi.fn();
    const first = { ...props(client, kind, { bucket: "AAA", view: "watch" }), onLive };
    let step = () => {};
    function Shell() {
      const [tab, setTab] = useState(first.tab);
      step = () => setTab((t) => ({ ...t, params: { bucket: "BBB", view: "watch" } }));
      return of({ ...first, tab });
    }
    await mount(<Shell />);
    const run = () => document.querySelector<HTMLButtonElement>("[data-slot=message-viewer-run]");
    await waitFor(() => run() !== null, "the watch");
    await click(run()!);
    await waitFor(() => document.body.textContent!.includes("from.aaa"), "an entry of AAA");
    answerBbb(client);
    act(() => step());
    await waitFor(() => calls[0]!.state.cancelled, "the run was cancelled");
    await waitFor(() => run() !== null && !run()!.disabled, "BBB's watch, not running");
    expect(document.body.textContent).not.toContain("from.aaa");
    expect(onLive).toHaveBeenLastCalledWith(null);
    expect(watch).toHaveBeenCalledTimes(1);
  });
});

describe("a failed read is not an empty one", () => {
  test("an object store: a Refresh that fails over no objects says no filter missed", async () => {
    const objects = vi.fn(async () => ({ objects: [], truncated: false }));
    await mount(<ObjectTab {...props(objClient({ list: objects }), "nats.object", { bucket: "files" })} />);
    await waitFor(() => byText("No objects in files") !== null, "the empty state");
    objects.mockImplementation(failure);
    await click(byRole("button", "Refresh"));
    await waitFor(() => byRole("button", "Retry") !== null, "the error");
    expect(document.body.textContent).not.toContain("No objects match");
    expect(byText("No objects in files")).toBeNull();
  });
});
