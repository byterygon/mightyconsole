// JetStream in the NATS tool (Mightyconsole spec §6.3 to §6.5, TSK-85 batch 2): the stream form's
// model, the streams list and New stream, a stream's Info, Messages (browse on the messaging core,
// Load full payload through getMessage) and Consumers, the purge and delete confirmations, the
// consumer screen with its position bar, the consumer form, and the tree's Streams group, against
// stub clients.
import { inThreadArrowDecoder } from "@byterygon/ambidex/arrow-decoder";
import { RpcError } from "@byterygon/ambidex";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ServicesContext, type MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { ProgressBus } from "@/app/progress";
import { loadPersisted, StoreProvider } from "@/app/store";
import type { NatsConsumerInfo, NatsDeliverFrom, NatsRetention, NatsStreamConfig, NatsStreamInfo, NatsStreamSummary, TailSummary } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { MemoryStorage } from "@/profiles/storage";
import { COLUMNS } from "@/messaging/columns";
import { natsTool } from "@/tools/nats";
import { CONSUMER_REFRESH_MS, ConsumerTab, positionOf } from "@/tools/nats/ConsumerTab";
import { healthOf } from "@/tools/nats/ConsumerOverview";
import type { ConsumerRow } from "@/tools/nats/monitor/model";
import { EMPTY_CONSUMER, consumerConfigOf, consumerDraftOf, consumerErrors } from "@/tools/nats/ConsumerSheet";
import { DeleteMessageDialog, pauseUntilUs, purgeCount } from "@/tools/nats/JetStreamDialogs";
import { browseStart, consumerlessNote, DEFAULT_BROWSE } from "@/tools/nats/StreamMessages";
import { StreamTab, consumerKind } from "@/tools/nats/StreamTab";
import { Ago } from "@/tools/nats/parts";
import { StreamsTab } from "@/tools/nats/StreamsTab";
import { profile as schema } from "@/tools/nats/profile";
import { EMPTY_STREAM, FIXED_AFTER_CREATE, configOf, deleteMessageReason, discardLine, draftOf, exactSize, parseCount, parseSize, readOnlyReason, streamErrors } from "@/tools/nats/stream-form";
import { isBackingStream, natsTreeData, resetTreeData } from "@/tools/nats/tree-data";
import type { TabProps } from "@/tools/types";
import { messageCall, messageTable } from "./support/messages";
import { act, axeViolations, byRole, byText, cleanup, click, dialogWith, render, type, waitFor } from "./support/render";

afterEach(() => {
  cleanup();
  resetTreeData();
});

function record(): ProfileRecord {
  const d = schema.defaults();
  return { id: "01N", tool: "nats", version: 1, name: "edge-nats", createdAt: "x", updatedAt: "x", ...d };
}

/** What the Consumer tab asks to know whether Reset (NATS 2.14) is on. */
const SERVER_214 = { info: vi.fn(async () => ({ server: { version: "2.14.10" }, jetstream: { apiLevel: 4 } })) };

function props(client: unknown, kind: string, params: Record<string, unknown> = {}): TabProps {
  return {
    tab: { id: "t1", tool: "nats", profileId: "01N", kind, params, title: "t", pinned: false },
    profile: record(),
    connId: "conn-1",
    client: client as MightyClient,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: vi.fn(),
  };
}

/** Opens the header's ⋯ menu of `name` and returns the item once it shows. */
async function menuItem(name: string, item: string | RegExp): Promise<HTMLElement> {
  await waitFor(() => (byRole("button", `More for ${name}`) as HTMLButtonElement | null)?.disabled === false, "the ⋯ button");
  await click(byRole("button", `More for ${name}`));
  await waitFor(() => byRole("menuitem", item) !== null, "the menu");
  return byRole("menuitem", item) as HTMLElement;
}

/** The server's NotFound: `resource` says what is missing (server/src/core/error.rs). */
const notFound = (resource: string) => new RpcError("NotFound", `${resource} not found`, { details: { kind: "NotFound", system: "nats", message: `${resource} not found`, resource, retryable: false } });

/** A tab the test hides and shows again, as the shell does with a mounted tab. */
function hideable(Tab: (p: TabProps) => React.ReactNode, p: TabProps) {
  let set: (active: boolean) => void = () => undefined;
  function Shell() {
    const [active, setActive] = useState(true);
    set = setActive;
    return <Tab {...p} active={active} />;
  }
  return { ui: <Shell />, show: (active: boolean) => act(async () => set(active)) };
}

async function mountWithStore(ui: React.ReactNode) {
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

const summary = (patch: Partial<TailSummary> = {}): TailSummary => ({ scanned: 0, matched: 0, dropped: 0, decodeErrors: 0, endReason: "end", lastPositions: [], ...patch });

const ORDERS: NatsStreamConfig = {
  name: "ORDERS",
  subjects: ["orders.>"],
  storage: "file",
  retention: "limits",
  discard: "old",
  discardNewPerSubject: false,
  maxBytes: 1024 ** 3,
  maxMessages: 5_000_000,
  maxAgeMs: 86_400_000,
  maxMessageSize: 1024 * 1024,
  replicas: 3,
  duplicateWindowMs: 120_000,
  allowDirect: true,
  allowRollup: false,
  denyDelete: false,
  denyPurge: false,
  allowMessageTtl: false,
  allowCounter: false,
  allowSchedules: false,
  allowAtomic: false,
  allowBatched: false,
  compression: "s2",
  sealed: false,
  sources: [],
};

const info = (patch: Partial<NatsStreamInfo> = {}, config: Partial<NatsStreamConfig> = {}): NatsStreamInfo => ({
  config: { ...ORDERS, ...config },
  createdUs: 1_794_000_000_000_000,
  state: { messages: 1_284_507, bytes: 812 * 1024 * 1024, firstSequence: 1_002_113, firstUs: Date.now() * 1000 - 8 * 3_600_000_000, lastSequence: 2_286_619, lastUs: Date.now() * 1000, consumers: 2, subjects: 14, deleted: 0 },
  cluster: { name: "eu", leader: "nats-2", replicas: [{ name: "nats-1", current: true, offline: false, lag: 0, activeMs: 10 }, { name: "nats-3", current: true, offline: false, lag: 12, activeMs: 12 }] },
  sources: [],
  subjectCounts: [
    { subject: "orders.created", messages: 512_000 },
    { subject: "orders.paid", messages: 498_000 },
  ],
  ...patch,
});

const consumer = (patch: Partial<NatsConsumerInfo> = {}): NatsConsumerInfo => ({
  stream: "ORDERS",
  name: "billing",
  createdUs: Date.now() * 1000 - 3 * 86_400_000_000,
  config: { name: "billing", durable: true, filterSubjects: ["orders.paid"], deliver: "all", ackPolicy: "explicit", ackWaitMs: 30_000, maxDeliver: 5, replay: "instant", headersOnly: false },
  delivered: { consumer: 1_279_700, stream: 2_281_807 },
  ackFloor: { consumer: 1_279_663, stream: 2_281_770 },
  numPending: 4812,
  numAckPending: 37,
  numRedelivered: 5,
  numWaiting: 2,
  pushBound: false,
  paused: false,
  ...patch,
});

describe("the stream form's model (spec §6.3)", () => {
  test("a configuration goes to the form and back unchanged; sizes stay exact", () => {
    const d = draftOf(ORDERS);
    expect(d).toMatchObject({ maxBytes: "1 GiB", maxMessages: "5000000", maxAge: "1d", maxMessageSize: "1 MiB", replicas: "3", duplicateWindow: "2m" });
    expect(configOf(d, ORDERS)).toEqual(ORDERS);
    expect(exactSize(1_000_000)).toBe("1000000");
    expect(parseSize("1.5 GiB")).toBe(1.5 * 1024 ** 3);
    expect(parseSize("512mb")).toBe(512 * 1024 ** 2);
    expect(parseSize("lots")).toBeNaN();
    expect(parseCount("5,000,000")).toBe(5_000_000);
    expect(FIXED_AFTER_CREATE).toEqual(["name", "storage", "retention", "firstSequence", "allowCounter"]);
  });

  test("names, subjects, limits and replicas are checked before sending", () => {
    expect(streamErrors(EMPTY_STREAM)).toMatchObject({ name: expect.stringMatching(/required/), subjects: expect.stringMatching(/at least one/) });
    const bad = { ...EMPTY_STREAM, name: "orders.eu", subjects: ["a.>.b"], maxBytes: "a lot", maxAge: "soon", replicas: "7" };
    expect(Object.keys(streamErrors(bad)).sort()).toEqual(["maxAge", "maxBytes", "name", "replicas", "subjects"]);
    expect(streamErrors({ ...EMPTY_STREAM, name: "ORDERS", subjects: ["orders.>"] })).toEqual({});
  });

  test("message TTL: the marker goes with it, at least 1 s, and a TTL of the stream comes back as typed", () => {
    const on = { ...ORDERS, allowMessageTtl: true, subjectDeleteMarkerTtlMs: 600_000 };
    const d = draftOf(on);
    expect(d).toMatchObject({ allowMessageTtl: true, subjectDeleteMarkerTtl: "10m" });
    expect(configOf(d, on)).toEqual(on);
    expect(configOf({ ...d, allowMessageTtl: false }, on)).not.toHaveProperty("subjectDeleteMarkerTtlMs");
    const base = { ...EMPTY_STREAM, name: "S", subjects: ["s.>"], allowMessageTtl: true };
    expect(streamErrors({ ...base, subjectDeleteMarkerTtl: "500ms" })).toHaveProperty("subjectDeleteMarkerTtl");
    expect(streamErrors({ ...base, subjectDeleteMarkerTtl: "10m" })).toEqual({});
    expect(streamErrors({ ...base, allowMessageTtl: false, subjectDeleteMarkerTtl: "500ms" })).toEqual({});
  });

  test("the hidden settings round-trip, need a destination, and the server's labels are never sent", () => {
    const set: NatsStreamConfig = {
      ...ORDERS,
      metadata: { team: "orders" },
      subjectTransform: { source: "orders.v1.>", destination: "orders.>" },
      republish: { source: "orders.>", destination: "mirror.orders.>", headersOnly: true },
      placement: { cluster: "edge", tags: ["ssd"] },
      consumerInactiveThresholdMs: 3_600_000,
      consumerMaxAckPending: 1000,
      firstSequence: 100,
    };
    expect(configOf(draftOf(set), set)).toEqual(set);
    expect(configOf(draftOf({ ...set, metadata: { team: "orders", "_nats.ver": "2.12.15" } }), set).metadata).toEqual({ team: "orders" });
    expect(configOf(draftOf(ORDERS), ORDERS)).not.toHaveProperty("placement");
    const base = { ...EMPTY_STREAM, name: "S", subjects: ["s.>"] };
    expect(Object.keys(streamErrors({ ...base, transformSource: "a.>", republishHeadersOnly: true, metadata: [{ key: "_nats.x", value: "1" }], consumerMaxAckPending: "-1" })).sort()).toEqual(["consumerMaxAckPending", "metadata", "republishDestination", "transformDestination"]);
  });

  test("sealed and mirror streams cannot be edited or purged, and say why", () => {
    expect(readOnlyReason(ORDERS)).toEqual({ edit: null, purge: null });
    expect(readOnlyReason({ ...ORDERS, sealed: true }).edit).toMatch(/sealed/);
    expect(readOnlyReason({ ...ORDERS, mirror: { name: "ORIGIN" } }).purge).toMatch(/mirror of ORIGIN/);
    expect(readOnlyReason({ ...ORDERS, denyPurge: true }).purge).toMatch(/denies purge/);
  });

  test("one message cannot be deleted from a sealed, deny-delete or mirror stream, and says why (OQ 143)", () => {
    expect(deleteMessageReason(ORDERS)).toBeNull();
    expect(deleteMessageReason({ ...ORDERS, sealed: true })).toMatch(/sealed/);
    expect(deleteMessageReason({ ...ORDERS, denyDelete: true })).toMatch(/denies deleting/);
    expect(deleteMessageReason({ ...ORDERS, mirror: { name: "ORIGIN" } })).toMatch(/mirror of ORIGIN/);
  });

  test("the delete-message confirmation names the sequence and stream, asks for no typed name, and deletes", async () => {
    const onDelete = vi.fn();
    render(<DeleteMessageDialog open onOpenChange={() => {}} stream="ORDERS" sequence={2326619} profileName="edge-nats" busy={false} error={null} onDelete={onDelete} />);
    await waitFor(() => dialogWith("Delete message 2,326,619 from ORDERS on edge-nats?") !== null, "the dialog");
    expect(document.querySelector("input")).toBeNull();
    await click(byRole("button", "Delete message"));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});

describe("Streams (spec §6.5 nats.js.streams.list, create)", () => {
  const list: NatsStreamSummary[] = [
    { name: "KV_config", subjects: ["$KV.config.>"], messages: 7, bytes: 546, consumers: 0, createdUs: Date.now() * 1000, storage: "file", retention: "limits", sealed: false, allowMessageTtl: false, allowCounter: false, allowSchedules: false, allowAtomic: false, allowBatched: false },
    { name: "ORDERS", subjects: ["orders.>"], messages: 1051, bytes: 1_700_000, consumers: 1, createdUs: Date.now() * 1000, storage: "file", retention: "limits", sealed: false, allowMessageTtl: false, allowCounter: false, allowSchedules: false, allowAtomic: false, allowBatched: false },
  ];

  test("a subject no stream takes offers Clear filters, not New stream", async () => {
    const streamsList = vi.fn(async (i: { subject: string | null }) => (i.subject ? [] : list));
    render(<StreamsTab {...props({ nats: { js: { streams: { list: streamsList } } } }, "nats.streams")} />);
    await waitFor(() => byRole("button", "ORDERS") !== null, "the list");
    await type(document.querySelector("input[aria-label='Streams that take a subject']") as HTMLInputElement, "nothing.here");
    await waitFor(() => byText("No streams match nothing.here") !== null, "no match");
    // The header's own New stream is the only one left.
    expect([...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "New stream")).toHaveLength(1);
    await click(byRole("button", "Clear filters"));
    await waitFor(() => byRole("button", "ORDERS") !== null, "the list again");
  });

  test("a stream deleted elsewhere shows the way back too", async () => {
    const gone = vi.fn(async () => {
      throw notFound("stream");
    });
    const c = { nats: { monitor, js: { streams: { info: gone, list: vi.fn(async () => []) }, consumers: { list: gone } } } };
    await mountWithStore(<StreamTab {...props(c, "nats.stream", { stream: "ORDERS" })} />);
    await waitFor(() => byText("ORDERS no longer exists") !== null, "the gone state");
    expect(byRole("button", "Back to the list")).not.toBeNull();
  });

  test("a closed connection is NotFound too: the ordinary error, never that the stream is gone", async () => {
    const closed = vi.fn(async () => {
      throw notFound("connection");
    });
    const c = { nats: { monitor, js: { streams: { info: closed, list: vi.fn(async () => []) }, consumers: { list: closed } } } };
    await mountWithStore(<StreamTab {...props(c, "nats.stream", { stream: "ORDERS" })} />);
    await waitFor(() => byText("connection not found") !== null, "the error");
    expect(byText("ORDERS no longer exists")).toBeNull();
  });

  test("the streams behind KV buckets and object stores are listed apart", async () => {
    expect(isBackingStream(list[0]!)).toBe(true);
    expect(isBackingStream({ name: "OBJ_files", subjects: ["$O.files.C.>", "$O.files.M.>"] })).toBe(true);
    expect(isBackingStream({ name: "KV_mine", subjects: ["kv.mine.>"] })).toBe(false);
    render(<StreamsTab {...props({ nats: { js: { streams: { list: vi.fn(async () => list) } } } }, "nats.streams")} />);
    await waitFor(() => byRole("button", "ORDERS") !== null, "the list");
    expect(byRole("button", "KV_config")).toBeNull();
    await click(byRole("switch") ?? document.querySelector("[role=switch]"));
    await waitFor(() => byRole("button", "KV_config") !== null, "the KV stream");
  });

  test("auto refresh (TSK-224): off at first, then asks again without a skeleton and keeps the rows when it fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem("mightyconsole:@human%3Aaccount%3A01ADMIN:refresh.nats.streams", "5000");
    let fail = false;
    const streamsList = vi.fn(async () => {
      if (fail) throw new Error("server down");
      return list;
    });
    render(<StreamsTab {...props({ nats: { js: { streams: { list: streamsList } } } }, "nats.streams")} />);
    await waitFor(() => byRole("button", "ORDERS") !== null, "the list");
    streamsList.mockClear();
    await vi.advanceTimersByTimeAsync(5_100);
    expect(streamsList).toHaveBeenCalledTimes(1);
    expect(byText(/Loading/)).toBeNull();
    fail = true;
    await vi.advanceTimersByTimeAsync(5_100);
    expect(byRole("button", "ORDERS")).not.toBeNull();
    await waitFor(() => byText(/^Unable to update, showing /) !== null, "the failure note");
    expect(byRole("alert")).toBeNull();
    vi.useRealTimers();
    localStorage.clear();
  });

  test("the list opens a stream; New stream creates one; Conflict marks the name and keeps the form", async () => {
    const streamsList = vi.fn(async () => list);
    let created: NatsStreamConfig | null = null;
    const create = vi.fn(async ({ config }: { config: NatsStreamConfig }) => {
      if (config.name === "ORDERS") throw new RpcError("FailedPrecondition", "stream name already in use", { details: { kind: "Conflict", system: "nats", message: "stream name already in use", field: "name", retryable: false } });
      created = config;
      return info({}, config);
    });
    // A NATS 2.12 server (API level 3): batch publish needs 2.14 (DOC-21 OQ 156).
    const serverInfo = vi.fn(async () => ({ server: { version: "2.12.15" }, jetstream: { apiLevel: 3 } }));
    const p = props({ nats: { server: { info: serverInfo }, js: { streams: { list: streamsList, create }, consumers: { list: vi.fn(async () => []) } } } }, "nats.streams");
    const { container } = render(<StreamsTab {...p} />);
    await waitFor(() => byRole("button", "ORDERS") !== null, "the list");
    expect(byText("1,051")).not.toBeNull();
    await click(byRole("button", "ORDERS"));
    expect(p.openTab).toHaveBeenCalledWith({ kind: "nats.stream", params: { stream: "ORDERS" }, title: "ORDERS" });
    expect(await axeViolations(container)).toEqual([]);

    await click(byRole("button", "New stream"));
    await waitFor(() => document.querySelector("form[aria-label='New stream']") !== null, "the sheet");
    await waitFor(() => byText("Needs NATS 2.14. edge-nats runs 2.12.15.") !== null, "the level");
    const sw = (name: string) => byRole("checkbox", new RegExp(`^${name.replace(/[()]/g, "\\$&")}`)) as HTMLElement;
    expect(sw("Batch publish (fast ingest)").hasAttribute("data-disabled")).toBe(true);
    expect(sw("Atomic batch publish").hasAttribute("data-disabled")).toBe(false);
    // A counter stream sets limits and discard old and rules out message TTL and schedules.
    await click(sw("Counter stream"));
    expect(sw("Message schedules").hasAttribute("data-disabled")).toBe(true);
    expect(byText("Set by Counter stream. NATS allows only limits.")).not.toBeNull();
    await click(sw("Counter stream"));
    expect(sw("Message schedules").hasAttribute("data-disabled")).toBe(false);
    await click(byRole("button", "Create stream"));
    await waitFor(() => byText("A stream name is required.") !== null, "the form's check");
    expect(create).not.toHaveBeenCalled();
    await type(byRole("textbox", /^Name\*?$/) as HTMLInputElement, "ORDERS");
    const add = byRole("textbox", "Subjects: add") as HTMLInputElement;
    await type(add, "orders.>");
    add.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await type(byRole("textbox", "Max messages") as HTMLInputElement, "1,000");
    await click(byRole("button", "Create stream"));
    await waitFor(() => byText("stream name already in use") !== null, "the server's error");
    expect((byRole("textbox", /^Name\*?$/) as HTMLInputElement).value).toBe("ORDERS");
    expect(byRole("textbox", /^Name\*?$/)!.closest("[data-invalid]")).not.toBeNull();
    await type(byRole("textbox", /^Name\*?$/) as HTMLInputElement, "AUDIT");
    await click(byRole("button", "Create stream"));
    await waitFor(() => created !== null, "the create");
    expect(created).toMatchObject({ name: "AUDIT", subjects: ["orders.>"], maxMessages: 1000, storage: "file", retention: "limits", replicas: 1 });
  });
});

// The Consumer tab's own watch of the Monitor: no samples in these tests, so its health line reads the one read.
const monitor = { watch: vi.fn(() => ({ chunks: async function* () {}, result: new Promise<never>(() => undefined), cancel: vi.fn() })), control: vi.fn(async () => ({})) };

describe("Stream (spec §6.3)", () => {
  const client = (over: Record<string, unknown> = {}) => {
    const streams = { info: vi.fn(async () => info()), purge: vi.fn(async () => ({ purged: 512_000 })), delete: vi.fn(async () => ({})), update: vi.fn(async ({ config }: { config: NatsStreamConfig }) => info({}, config)), list: vi.fn(async () => []), browse: vi.fn(), getMessage: vi.fn(), ...over };
    return { nats: { monitor, js: { streams, consumers: { list: vi.fn(async () => [consumer()]), create: vi.fn() } } }, messaging: { filter: { check: vi.fn(async () => ({ ok: true, errors: [] })) }, schemas: { inspect: vi.fn() } } };
  };

  test("Info: summary cards, limits as meters, the cluster and the busiest subjects", async () => {
    const c = client();
    const p = props(c, "nats.stream", { stream: "ORDERS" });
    const { container } = await mountWithStore(<StreamTab {...p} />);
    await waitFor(() => byText("1,284,507") !== null, "the facts");
    expect(c.nats.js.streams.info).toHaveBeenCalledWith({ connId: "conn-1", stream: "ORDERS", subjectCounts: true });
    expect(byText("seq 1002113")).not.toBeNull();
    // First and last are relative, with the absolute time in their tooltip (§4.3).
    expect(byRole("group", "Summary")?.textContent).toContain("8 hr ago");
    expect(byRole("meter", "Bytes")?.getAttribute("aria-valuetext")).toBe("812 MiB / 1 GiB");
    // The header line does not say the cards' numbers again.
    expect(byText(/edge-nats · subjects/)?.textContent).toBe("edge-nats · subjects orders.> · 3 replicas on cluster eu");
    expect(byText("812 MiB / 1 GiB")).not.toBeNull();
    expect(byText("Discard old: at a limit the oldest messages go first.")).not.toBeNull();
    // The settings are in the Configuration tab.
    expect(byText("file, s2 compression")).toBeNull();
    expect(byText("current · lag 12")).not.toBeNull();
    expect(byText(/file · limits/)).not.toBeNull();
    // A subject opens Messages filtered by it.
    await click(byRole("button", "orders.paid"));
    await waitFor(() => (byRole("textbox", "Subject filter") as HTMLInputElement | null)?.value === "orders.paid", "the filtered Messages");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("Messages: browse from a sequence with a subject filter; Load full payload uses getMessage", async () => {
    const built = messageCall(
      messageTable([
        { subject: "orders.paid", sequence: 10n, value: '{"id":10}' },
        { subject: "orders.paid", sequence: 11n, value: "x".repeat(32), size: 1_600_000, truncated: true, codec: "utf8" },
      ]),
      summary({ scanned: 2, matched: 2 }),
    );
    const browse = vi.fn(() => built.call);
    const getMessage = vi.fn(async () => ({ source: "ORDERS", subject: "orders.paid", sequence: "11", timestampUs: 0, timestampKind: "stored", headers: [], payloadRaw: btoa("the whole payload"), payloadSize: 17, payloadTruncated: false, payloadText: "the whole payload", payloadCodec: "utf8" }));
    const p = props(client({ browse, getMessage }), "nats.stream", { stream: "ORDERS", section: "messages" });
    const { container } = await mountWithStore(<StreamTab {...p} />);
    await waitFor(() => byRole("group", "Browse from") !== null, "the browse bar");
    await click(byRole("button", "Sequence"));
    await type(byRole("textbox", "Sequence") as HTMLInputElement, "10");
    await type(byRole("textbox", "Subject filter") as HTMLInputElement, "orders.paid");
    await click(byRole("button", "Browse"));
    await waitFor(() => byText("orders.paid") !== null, "the rows");
    const [input, options] = browse.mock.calls[0]! as unknown as [Record<string, unknown>, Record<string, unknown>];
    expect(input).toMatchObject({ connId: "conn-1", stream: "ORDERS", start: { from: "sequence", sequence: 10 }, subject: "orders.paid", follow: false });
    expect(options).toEqual({ timeoutMs: 300_000 });
    expect(COLUMNS.jetstream).toEqual(["sequence", "subject", "timestamp", "payloadSize", "payloadCodec", "payloadText"]);
    const cutRow = () => [...container.querySelectorAll<HTMLElement>(".bdg-body > [role=row]:not([hidden])")].find((r) => [...r.querySelectorAll("[role=gridcell]")].some((c) => c.textContent === "11"));
    await waitFor(() => cutRow() !== undefined, "the cut row");
    await click(cutRow()!.querySelector("[role=gridcell]"));
    const detail = () => container.querySelector<HTMLElement>("[data-slot=message-detail]");
    await waitFor(() => detail() !== null && byRole("button", /Load full payload/, detail()!) !== null, "the detail with Load full payload");
    await click(byRole("button", /Load full payload/, detail()!));
    await waitFor(() => getMessage.mock.calls.length === 1, "the full payload");
    expect(getMessage).toHaveBeenCalledWith(expect.objectContaining({ connId: "conn-1", stream: "ORDERS", sequence: 11 }));
    expect(byText(/Stops at seq 2286619 unless Follow is on/)).not.toBeNull();
  });

  test("the browse's start: first, last n, a sequence or a time", () => {
    expect(browseStart(DEFAULT_BROWSE)).toEqual({ start: { from: "last", n: 1000 } });
    expect(browseStart({ ...DEFAULT_BROWSE, from: "first" })).toEqual({ start: { from: "first" } });
    expect(browseStart({ ...DEFAULT_BROWSE, from: "sequence", sequence: "0" })).toHaveProperty("error");
    const t = browseStart({ ...DEFAULT_BROWSE, from: "time", time: "2026-11-19T10:00:00" });
    expect("start" in t && t.start.from === "time" && (t.start.timeUs ?? 0) > 0).toBe(true);
  });

  test("a work-queue or interest stream says it is read without a consumer (TSK-195)", () => {
    expect(consumerlessNote("limits")).toBeNull();
    expect(consumerlessNote("workQueue")).toMatch(/without a consumer.*once a worker acknowledges it.*can miss/);
    expect(consumerlessNote("interest")).toMatch(/once every consumer acknowledges it/);
  });

  test("Purge: all needs the typed name; a subject says how many go; the server's count is shown", async () => {
    const c = client();
    const p = props(c, "nats.stream", { stream: "ORDERS" });
    await mountWithStore(<StreamTab {...p} />);
    expect(byRole("button", "Purge…")).toBeNull();
    await click(await menuItem("ORDERS", "Purge…"));
    await waitFor(() => byRole("alertdialog") !== null, "the dialog");
    expect(byText("Purge messages from ORDERS on edge-nats?")).not.toBeNull();
    const purgeAll = () => byRole("button", "Purge 1,284,507 messages") as HTMLButtonElement;
    expect(purgeAll().disabled).toBe(true);
    await type(byRole("textbox", "Type ORDERS to purge all") as HTMLInputElement, "ORDERS");
    expect(purgeAll().disabled).toBe(false);
    await click(byRole("radio", "Only a subject"));
    await waitFor(() => byRole("button", "Purge 512,000 messages") !== null, "the subject's count");
    await click(byRole("button", "Purge 512,000 messages"));
    await waitFor(() => c.nats.js.streams.purge.mock.calls.length === 1, "the purge");
    expect(c.nats.js.streams.purge).toHaveBeenCalledWith({ connId: "conn-1", stream: "ORDERS", subject: "orders.created" });
    expect(purgeCount(info(), "keep", "", 1000)).toBe(1_283_507);
    expect(purgeCount(info(), "sequence", "", null)).toBeNull();
  });

  test("Delete stream asks for the name; a mirror cannot be edited or purged", async () => {
    const c = client();
    const p = props(c, "nats.stream", { stream: "ORDERS" });
    await mountWithStore(<StreamTab {...p} />);
    await waitFor(() => byText("1,284,507") !== null, "the stream");
    await click(await menuItem("ORDERS", /Delete stream/));
    await waitFor(() => byRole("alertdialog") !== null, "the dialog");
    expect(byText(/2 consumers are deleted from every replica/)).not.toBeNull();
    const del = () => byRole("button", "Delete stream") as HTMLButtonElement;
    expect(del().disabled).toBe(true);
    await type(byRole("textbox", "Type ORDERS to confirm") as HTMLInputElement, "ORDERS");
    await click(del());
    await waitFor(() => c.nats.js.streams.delete.mock.calls.length === 1, "the delete");
    // The Gone state (§4.10): what happened and the way back, none of the stream's own views.
    await waitFor(() => byText("ORDERS no longer exists") !== null, "the gone state");
    expect(byRole("tab")).toBeNull();
    expect((byRole("button", "More for ORDERS") as HTMLButtonElement).disabled).toBe(true);
    await click(byRole("button", "Back to the list"));
    expect(p.openTab).toHaveBeenCalledWith({ kind: "nats.streams", params: {}, title: "Streams" });
    cleanup();
    const mirror = client({ info: vi.fn(async () => info({ mirror: { name: "ORIGIN", lag: 3 } }, { mirror: { name: "ORIGIN" } })) });
    await mountWithStore(<StreamTab {...props(mirror, "nats.stream", { stream: "ORDERS" })} />);
    await waitFor(() => byText(/mirror of ORIGIN/) !== null, "the mirror");
    expect((byRole("button", "Edit") as HTMLButtonElement).disabled).toBe(true);
    const purge = await menuItem("ORDERS", "Purge…");
    expect(purge.getAttribute("aria-disabled")).toBe("true");
    expect(purge.title).not.toBe("");
    // The pointer reaches the item, so its title shows; a click still does nothing.
    expect(purge.className).toContain("data-disabled:pointer-events-auto");
    await click(purge);
    expect(byRole("alertdialog")).toBeNull();
    expect(byText(/whose settings follow the origin/)).not.toBeNull();
  });

  test("Consumers: the Health column is the Monitor's worst rule for the consumer (Open question 138)", async () => {
    const lines = [
      { t: "begin", full: true, header: { tMs: 1, intervalMs: 10_000, source: "jetstream", version: 1 } },
      { t: "consumer", stream: "ORDERS", name: "billing", level: "critical", findings: [{ rule: "ackPending", level: "critical", measure: "ackPending", value: 10, limit: 10 }], pending: 4812, ackPending: 10, maxAckPending: 10, redelivered: 0, waiting: 0, drain: { kind: "never" }, paused: false, deadLetters: 0, createdMs: 0, sampledMs: 1, series: [] },
      { t: "end" },
    ];
    const bytes = new TextEncoder().encode(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const watching = { watch: vi.fn(() => ({ chunks: async function* () { yield bytes; }, result: new Promise<never>(() => undefined), cancel: vi.fn() })), control: vi.fn(async () => ({})) };
    const c = client();
    c.nats.monitor = watching as unknown as typeof monitor;
    await mountWithStore(<StreamTab {...props(c, "nats.stream", { stream: "ORDERS", section: "consumers" })} />);
    await waitFor(() => byText("Delivery has stopped") !== null, "the worst rule, in words");
    expect(watching.watch).toHaveBeenCalledWith(expect.objectContaining({ expanded: ["ORDERS"] }), expect.anything());
  });

  test("Consumers: the table opens a consumer", async () => {
    const p = props(client(), "nats.stream", { stream: "ORDERS", section: "consumers" });
    await mountWithStore(<StreamTab {...p} />);
    await waitFor(() => byRole("button", "billing") !== null, "the table");
    // The Kind column is gone (Open question 138): health, then the numbers under the Consumer's names.
    expect(byText("pull · durable")).toBeNull();
    expect(byText("No problem in this read")).not.toBeNull();
    expect(byText("Pending")).not.toBeNull();
    expect(byText("4,812")).not.toBeNull();
    await click(byRole("button", "billing"));
    expect(p.openTab).toHaveBeenCalledWith({ kind: "nats.consumer", params: { stream: "ORDERS", consumer: "billing" }, title: "billing" });
    expect(consumerKind(consumer({ config: { ...consumer().config, durable: false, deliverSubject: "d.x" } }))).toBe("push · ephemeral");
    expect(discardLine(info({}, { retention: "workQueue" }))).toMatch(/Work queue/);
  });
});

describe("Consumer (spec §6.3)", () => {
  test("pending, ack pending, redelivered and waiting; the position bar; Pause auto refresh", async () => {
    const consumersInfo = vi.fn(async () => consumer());
    const c = { nats: { monitor, server: SERVER_214, js: { consumers: { info: consumersInfo, delete: vi.fn(async () => ({})) }, streams: { info: vi.fn(async () => info()) } } } };
    const p = props(c, "nats.consumer", { stream: "ORDERS", consumer: "billing" });
    const { container } = render(<ConsumerTab {...p} />);
    await waitFor(() => byText("4,812") !== null, "the state");
    expect(byText("37")).not.toBeNull();
    expect(byText(/Consumer of ORDERS · filter orders.paid · ack explicit · ack wait 30 s · max deliver 5/)).not.toBeNull();
    // A filtered consumer without the filter's message count: the work left, exact, and why there is no share.
    expect(byText(/Work left: 4,849 messages/)).not.toBeNull();
    expect(byRole("img", /Work left: 37 awaiting ack, 4,812 not delivered yet/)).not.toBeNull();
    // No samples from the Monitor: the health line reads this one read.
    expect(byText("No problem in this read")).not.toBeNull();
    expect(byText("Every 2 secs")).not.toBeNull();
    await click(byRole("button", "Pause auto refresh"));
    expect(byRole("button", "Resume auto refresh")).not.toBeNull();
    expect(CONSUMER_REFRESH_MS).toBe(2000);
    expect(await axeViolations(container)).toEqual([]);
    await click(await menuItem("billing", "Delete consumer…"));
    await waitFor(() => byText("Delete consumer billing of ORDERS on edge-nats?") !== null, "the confirmation");
    await click(byRole("button", "Delete consumer"));
    await waitFor(() => byText("billing no longer exists") !== null, "the gone state");
    expect(byText("4,812")).toBeNull();
    await click(byRole("button", "Back to the list"));
    expect(p.openTab).toHaveBeenCalledWith({ kind: "nats.stream", params: { stream: "ORDERS", view: "consumers" }, title: "ORDERS" });
  });

  const consumerClient = (consumersInfo: () => Promise<NatsConsumerInfo>) => ({ nats: { monitor, server: SERVER_214, js: { consumers: { info: consumersInfo, delete: vi.fn(async () => ({})) }, streams: { info: vi.fn(async () => info()) } } } });

  test("the poll finds the consumer deleted elsewhere; shown again after it is created again, the tab reads it", async () => {
    let exists = true;
    const consumersInfo = vi.fn(async () => {
      if (!exists) throw notFound("consumer");
      return consumer();
    });
    const shell = hideable(ConsumerTab, props(consumerClient(consumersInfo), "nats.consumer", { stream: "ORDERS", consumer: "billing" }));
    render(shell.ui);
    await waitFor(() => byText("4,812") !== null, "the state");
    exists = false;
    await waitFor(() => byText("billing no longer exists") !== null, "the gone state", 5000);
    expect(byText("4,812")).toBeNull();
    expect((byRole("button", "More for billing") as HTMLButtonElement).disabled).toBe(true);
    expect(byText(/Unable to update/)).toBeNull();
    await shell.show(false);
    exists = true;
    await shell.show(true);
    await waitFor(() => byText("4,812") !== null, "the consumer again");
    expect(byText("billing no longer exists")).toBeNull();
  }, 10_000);

  test("the poll meeting a closed connection keeps the figures", async () => {
    let open = true;
    const consumersInfo = vi.fn(async () => {
      if (!open) throw notFound("connection");
      return consumer();
    });
    render(<ConsumerTab {...props(consumerClient(consumersInfo), "nats.consumer", { stream: "ORDERS", consumer: "billing" })} />);
    await waitFor(() => byText("4,812") !== null, "the state");
    open = false;
    await waitFor(() => byText(/Unable to update/) !== null, "the failed refresh", 5000);
    expect(byText("4,812")).not.toBeNull();
    expect(byText("billing no longer exists")).toBeNull();
  }, 10_000);

  test("a poll answered after the delete does not bring the figures back", async () => {
    let answer: ((c: NatsConsumerInfo) => void) | undefined;
    const consumersInfo = vi.fn(async () => consumer());
    render(<ConsumerTab {...props(consumerClient(consumersInfo), "nats.consumer", { stream: "ORDERS", consumer: "billing" })} />);
    await waitFor(() => byText("4,812") !== null, "the state");
    consumersInfo.mockImplementation(() => new Promise<NatsConsumerInfo>((resolve) => (answer = resolve)));
    await waitFor(() => answer !== undefined, "the poll in flight", 5000);
    await click(await menuItem("billing", "Delete consumer…"));
    await waitFor(() => byRole("button", "Delete consumer") !== null, "the confirmation");
    await click(byRole("button", "Delete consumer"));
    await waitFor(() => byText("billing no longer exists") !== null, "the gone state");
    await act(async () => answer!(consumer()));
    expect(byText("billing no longer exists")).not.toBeNull();
    expect(byText("4,812")).toBeNull();
  }, 10_000);

  test("the health line's Health rules link opens the stream's rules sheet", async () => {
    const c = { nats: { monitor, server: SERVER_214, js: { consumers: { info: vi.fn(async () => consumer()) }, streams: { info: vi.fn(async () => info()) } } } };
    render(<ConsumerTab {...props(c, "nats.consumer", { stream: "ORDERS", consumer: "billing" })} />);
    await waitFor(() => byRole("button", "Health rules…") !== null, "the link");
    await click(byRole("button", "Health rules…"));
    await waitFor(() => byRole("dialog") !== null, "the rules sheet");
  });

  test("pausing: a preset or a time after now, never one already gone", () => {
    const now = new Date(2026, 11, 9, 10, 0).getTime();
    expect(pauseUntilUs("h1", now, "", "")).toBe((now + 3_600_000) * 1000);
    expect(pauseUntilUs("m15", now, "", "")).toBe((now + 900_000) * 1000);
    expect(pauseUntilUs("custom", now, "2026-12-09", "18:00")).toBe(new Date(2026, 11, 9, 18, 0).getTime() * 1000);
    expect(pauseUntilUs("custom", now, "2026-12-09", "09:30")).toBeNull();
    expect(pauseUntilUs("custom", now, "2026-12-09", "10:00")).toBeNull();
    expect(pauseUntilUs("custom", now, "2026-12-09", "")).toBeNull();
  });

  test("Pause asks for an end and sends it; a paused consumer shows the time left and Resume", async () => {
    let current = consumer();
    const pause = vi.fn(async (i: { untilUs: number }) => (current = consumer({ paused: true, pauseRemainingMs: 3_600_000, config: { ...consumer().config, pauseUntilUs: i.untilUs } })));
    const resume = vi.fn(async () => (current = consumer()));
    const c = { nats: { monitor, server: SERVER_214, js: { consumers: { info: vi.fn(async () => current), pause, resume }, streams: { info: vi.fn(async () => info()) } } } };
    render(<ConsumerTab {...props(c, "nats.consumer", { stream: "ORDERS", consumer: "billing" })} />);
    await waitFor(() => (byRole("button", "Pause…") as HTMLButtonElement | null)?.disabled === false, "the button");
    const before = Date.now() * 1000;
    await click(byRole("button", "Pause…"));
    await waitFor(() => dialogWith("Pause billing") !== null, "the dialog");
    expect(byText(/they need to fetch again/)).not.toBeNull();
    await click(byRole("button", /^Pause until/));
    await waitFor(() => pause.mock.calls.length === 1, "the call");
    const sent = pause.mock.calls[0]![0] as { connId: string; stream: string; consumer: string; untilUs: number };
    expect(sent).toMatchObject({ connId: "conn-1", stream: "ORDERS", consumer: "billing" });
    expect(sent.untilUs - before).toBeGreaterThan(3_599_000_000);
    await waitFor(() => byText("paused, 1h left") !== null, "the time left");
    await click(byRole("button", "Resume"));
    await waitFor(() => resume.mock.calls.length === 1, "the resume");
    expect(resume).toHaveBeenCalledWith({ connId: "conn-1", stream: "ORDERS", consumer: "billing" });
    await waitFor(() => byRole("button", "Pause…") !== null, "Pause again");
  });

  test("an unfiltered consumer's position is a bar", async () => {
    const all = consumer({ config: { ...consumer().config, filterSubjects: [] } });
    const c = { nats: { monitor, server: SERVER_214, js: { consumers: { info: vi.fn(async () => all) }, streams: { info: vi.fn(async () => info()) } } } };
    render(<ConsumerTab {...props(c, "nats.consumer", { stream: "ORDERS", consumer: "billing" })} />);
    await waitFor(() => byRole("img", / acknowledged, .* awaiting ack, .* not delivered yet, of /) !== null, "the bar");
    // The acknowledged part takes nearly all of it: its flex share is the part of the whole.
    const acked = (byRole("img", / acknowledged, /)!.firstElementChild as HTMLElement).style.flexGrow;
    expect(Number.parseFloat(acked)).toBeGreaterThan(0.99);
  });

  test("a filtered consumer's share is drawn against the messages its filter takes (Open question 136)", async () => {
    const filtered = consumer({ config: { ...consumer().config, deliver: "all", filterSubjects: ["orders.eu.>"] }, numPending: 20, numAckPending: 5 });
    const streamsInfo = vi.fn(async () => ({ ...info(), filteredMessages: 100 }));
    const c = { nats: { monitor, server: SERVER_214, js: { consumers: { info: vi.fn(async () => filtered) }, streams: { info: streamsInfo } } } };
    render(<ConsumerTab {...props(c, "nats.consumer", { stream: "ORDERS", consumer: "billing" })} />);
    await waitFor(() => byRole("img", /75 acknowledged, 5 awaiting ack, 20 not delivered yet, of 100/) !== null, "the share");
    expect(streamsInfo).toHaveBeenCalledWith(expect.objectContaining({ subjectsFilter: ["orders.eu.>"] }));
  });

  test("the health line: the Monitor's worst finding, else what one read shows (Open question 137)", () => {
    const quiet = consumer({ numPending: 0, numAckPending: 0, config: { ...consumer().config, maxAckPending: 10 } });
    expect(healthOf(quiet, null)).toMatchObject({ tone: "ok", head: "oneRead" });
    expect(healthOf({ ...quiet, numAckPending: 10 }, null)).toMatchObject({ tone: "critical", head: "stopped" });
    expect(healthOf({ ...quiet, paused: true }, null)).toMatchObject({ tone: "neutral", head: "paused" });
    const row = { findings: [{ rule: "backlogGrows", level: "warning", measure: "pending", value: 9, threshold: 6, limit: 4 }, { rule: "ackPending", level: "critical", measure: "ackPending", value: 10, limit: 10 }], paused: false, drain: { kind: "empty" } } as unknown as ConsumerRow;
    // The worst first, the others named after it.
    expect(healthOf(quiet, row)).toMatchObject({ tone: "critical", head: "stopped", also: ["Backlog grows"] });
    expect(healthOf(quiet, { ...row, findings: [] })).toMatchObject({ tone: "ok", head: "keepingUp" });
  });

  test("the position: acknowledged, delivered and not acknowledged, the rest, counted in messages", () => {
    const at = (messages: number, numPending: number, numAckPending: number, filterSubjects: string[] = [], deliver: NatsDeliverFrom = "all", retention: NatsRetention = "limits") =>
      positionOf({ messages }, { config: { ...consumer().config, filterSubjects, deliver }, numPending, numAckPending }, retention);
    expect(at(100, 40, 10)).toEqual({ acked: 50, delivered: 10, rest: 40 });
    // A filtered consumer has no total of the messages it takes, so there is no bar to draw.
    expect(at(100, 0, 0, ["orders.paid"])).toBeNull();
    expect(at(100, 4, 0, ["orders.paid", "orders.created"])).toBeNull();
    // With the messages the filter takes (Open question 136) the share is drawn against them, not the stream.
    expect(positionOf({ messages: 100 }, { config: { ...consumer().config, filterSubjects: ["orders.paid"], deliver: "all" }, numPending: 20, numAckPending: 5 }, "limits", 50)).toEqual({ acked: 50, delivered: 10, rest: 40 });
    // Not pending is acknowledged only from the first message of a stream that keeps them (Open question 112 (c)).
    for (const deliver of ["new", "last", "lastPerSubject", "byStartSequence", "byStartTime"] as const) expect(at(10, 0, 0, [], deliver)).toBeNull();
    expect(at(7, 6, 1, [], "all", "workQueue")).toBeNull();
    expect(at(7, 6, 1, [], "all", "interest")).toBeNull();
    // Nothing pending is nothing left.
    expect(at(100, 0, 0)).toEqual({ acked: 100, delivered: 0, rest: 0 });
    expect(at(0, 0, 0)).toEqual({ acked: 100, delivered: 0, rest: 0 });
    // Deleted or purged sequences are not messages: 30 held, 6 of them left, whatever the sequences say.
    expect(at(30, 6, 0)).toEqual({ acked: 80, delivered: 0, rest: 20 });
    // The consumer and the stream are read by two calls, so the counts can disagree for a moment.
    expect(at(10, 12, 3)).toEqual({ acked: 0, delivered: 0, rest: 100 });
    expect(at(10, 8, 5)).toEqual({ acked: 0, delivered: 20, rest: 80 });
  });

  test("the consumer form: checks and the configuration it makes", () => {
    expect(consumerErrors(EMPTY_CONSUMER)).toHaveProperty("name");
    expect(consumerErrors({ ...EMPTY_CONSUMER, name: "x", kind: "push" })).toHaveProperty("deliverSubject");
    expect(consumerErrors({ ...EMPTY_CONSUMER, name: "x", deliver: "byStartSequence" })).toHaveProperty("startSequence");
    const c = consumerConfigOf({ ...EMPTY_CONSUMER, name: "billing", filterSubjects: ["orders.eu.>"], maxDeliver: "5", durable: false, inactiveThreshold: "10m" });
    expect(c).toEqual({ name: "billing", durable: false, filterSubjects: ["orders.eu.>"], deliver: "all", ackPolicy: "explicit", ackWaitMs: 30_000, maxDeliver: 5, replay: "instant", headersOnly: false, inactiveThresholdMs: 600_000 });
  });
});

describe("editing a consumer (TSK-253, DOC-21 Open question 141)", () => {
  const withBackoff = consumer({
    config: { ...consumer().config, backoffMs: [1_000, 10_000], ackWaitMs: 1_000, metadata: { team: "payments", "_nats.ver": "2.12.15" } },
  });

  test("a consumer goes to the form and back unchanged; the server's own labels stay out", () => {
    const d = consumerDraftOf(withBackoff.config);
    expect(d).toMatchObject({ backoff: ["1s", "10s"], metadata: [{ key: "team", value: "payments" }], maxDeliver: "5", kind: "pull" });
    const { metadata, ...rest } = withBackoff.config;
    expect(consumerConfigOf(d)).toEqual({ ...rest, metadata: { team: "payments" } });
  });

  test("backoff needs a Max deliver above its steps and a duration above 0; labels need a name", () => {
    const d = consumerDraftOf(withBackoff.config);
    expect(consumerErrors(d)).toEqual({});
    expect(consumerErrors({ ...d, maxDeliver: "2" })).toHaveProperty("maxDeliver");
    expect(consumerErrors({ ...d, maxDeliver: "" })).toEqual({});
    expect(consumerErrors({ ...d, backoff: ["1s", "0s"] })).toHaveProperty("backoff");
    expect(consumerErrors({ ...d, backoff: ["soon"] })).toHaveProperty("backoff");
    expect(consumerErrors({ ...d, metadata: [{ key: "", value: "x" }] })).toHaveProperty("metadata");
    expect(consumerErrors({ ...d, metadata: [{ key: "_nats.ver", value: "x" }] })).toHaveProperty("metadata");
    expect(consumerErrors({ ...d, metadata: [{ key: "a", value: "1" }, { key: "a", value: "2" }] })).toHaveProperty("metadata");
  });

  test("Edit opens the sheet filled, locks what NATS cannot change, and sends the update", async () => {
    let current = withBackoff;
    const update = vi.fn(async (i: { config: NatsConsumerInfo["config"] }) => (current = consumer({ config: { ...i.config, metadata: { ...i.config.metadata, "_nats.ver": "2.12.15" } } })));
    const c = { nats: { monitor, server: SERVER_214, js: { consumers: { info: vi.fn(async () => current), update }, streams: { info: vi.fn(async () => info()) } } } };
    render(<ConsumerTab {...props(c, "nats.consumer", { stream: "ORDERS", consumer: "billing" })} />);
    await waitFor(() => (byRole("button", "Edit…") as HTMLButtonElement | null)?.disabled === false, "the button");
    await click(byRole("button", "Edit…"));
    await waitFor(() => byRole("dialog", /Edit consumer billing/) !== null, "the sheet");
    const sheet = byRole("dialog", /Edit consumer billing/)!;
    expect(sheet.textContent).toContain("Keeps its place, delivered up to 2281807 and acknowledged up to 2281770");
    // The name, the delivery start and the ack policy are read only with a lock; Max deliver is not.
    expect((byRole("textbox", /^Name\*?$/, sheet) as HTMLInputElement).readOnly).toBe(true);
    expect(sheet.querySelectorAll('[aria-label="Fixed on an existing consumer"]').length).toBeGreaterThan(4);
    expect((byRole("textbox", "Max deliver", sheet) as HTMLInputElement).readOnly).toBe(false);
    expect((byRole("button", "Save", sheet) as HTMLButtonElement).disabled).toBe(false);
    expect(sheet.textContent).toContain("0 changes");
    // Max deliver 2 is not above the two waits: the field says so and nothing is sent.
    await type(byRole("textbox", "Max deliver", sheet) as HTMLInputElement, "2");
    await click(byRole("button", "Save", sheet));
    await waitFor(() => sheet.textContent!.includes("more than the 2 waits"), "the check");
    expect(update).not.toHaveBeenCalled();
    await type(byRole("textbox", "Max deliver", sheet) as HTMLInputElement, "8");
    await click(byRole("button", /^Add a wait/, sheet));
    // Max deliver and the backoff changed.
    expect(sheet.textContent).toContain("2 changes");
    await click(byRole("button", "Save", sheet));
    await waitFor(() => update.mock.calls.length === 1, "the update");
    const sent = (update.mock.calls[0]![0] as { connId: string; stream: string; config: NatsConsumerInfo["config"] });
    expect(sent).toMatchObject({ connId: "conn-1", stream: "ORDERS" });
    expect(sent.config).toMatchObject({ name: "billing", durable: true, deliver: "all", ackPolicy: "explicit", replay: "instant", maxDeliver: 8, backoffMs: [1_000, 10_000, 10_000], metadata: { team: "payments" } });
    expect(sent.config.metadata).not.toHaveProperty("_nats.ver");
    await waitFor(() => byRole("dialog", /Edit consumer billing/) === null, "the sheet closes");
  });

  test("a field the server refuses is marked and the sheet stays open", async () => {
    const update = vi.fn(async () => {
      throw new RpcError("InvalidArgument", "max deliver is required to be > length of backoff values", { details: { kind: "Invalid", system: "nats", message: "max deliver is required to be > length of backoff values", field: "maxDeliver", retryable: false } });
    });
    const c = { nats: { monitor, server: SERVER_214, js: { consumers: { info: vi.fn(async () => withBackoff), update }, streams: { info: vi.fn(async () => info()) } } } };
    render(<ConsumerTab {...props(c, "nats.consumer", { stream: "ORDERS", consumer: "billing" })} />);
    await waitFor(() => (byRole("button", "Edit…") as HTMLButtonElement | null)?.disabled === false, "the button");
    await click(byRole("button", "Edit…"));
    await waitFor(() => byRole("dialog", /Edit consumer billing/) !== null, "the sheet");
    const sheet = byRole("dialog", /Edit consumer billing/)!;
    await type(byRole("textbox", "Description", sheet) as HTMLInputElement, "billing reads this");
    await click(byRole("button", "Save", sheet));
    await waitFor(() => update.mock.calls.length === 1, "the update");
    await waitFor(() => sheet.textContent!.includes("max deliver is required to be > length of backoff values"), "the server's words");
    expect(byRole("dialog", /Edit consumer billing/)).not.toBeNull();
  });
});

describe("priority groups (TSK-258, DOC-21 Open questions 149 and 155)", () => {
  const pinned = consumer({
    config: { ...consumer().config, priorityPolicy: "pinnedClient", priorityGroups: ["jobs", "batch"], priorityTimeoutMs: 120_000 },
    priorityGroups: [{ group: "jobs", pinnedClientId: "wUF7y346", pinnedSinceUs: 1_794_000_000_000_000 }],
  });

  test("the form: pull only, a group per policy, and the groups go to the form and back", () => {
    const d = consumerDraftOf(pinned.config);
    expect(d).toMatchObject({ priorityPolicy: "pinnedClient", priorityGroups: ["jobs", "batch"], priorityTimeout: "2m" });
    expect(consumerConfigOf(d)).toEqual(pinned.config);
    expect(consumerErrors({ ...d, priorityGroups: [] })).toHaveProperty("priorityGroups");
    expect(consumerErrors({ ...d, priorityTimeout: "soon" })).toHaveProperty("priorityTimeout");
    const overflow = consumerConfigOf({ ...d, priorityPolicy: "overflow" });
    expect(overflow.priorityPolicy).toBe("overflow");
    expect(overflow).not.toHaveProperty("priorityTimeoutMs");
    for (const off of [{ ...d, priorityPolicy: "none" as const }, { ...d, kind: "push" as const, deliverSubject: "d.x" }]) {
      const sent = consumerConfigOf(off);
      expect(sent).not.toHaveProperty("priorityPolicy");
      expect(sent).not.toHaveProperty("priorityGroups");
    }
  });

  test("the tab shows who holds the pin, and Unpin asks first, then sends the group", async () => {
    let current = pinned;
    const unpin = vi.fn(async () => (current = consumer({ ...pinned, priorityGroups: [{ group: "jobs" }] })));
    const c = { nats: { monitor, server: SERVER_214, js: { consumers: { info: vi.fn(async () => current), unpin }, streams: { info: vi.fn(async () => info()) } } } };
    render(<ConsumerTab {...props(c, "nats.consumer", { stream: "ORDERS", consumer: "billing" })} />);
    await waitFor(() => byText("pinned to client wUF7y346") !== null, "the pin");
    expect(byText("no pin of its own, as NATS keeps one per consumer")).not.toBeNull();
    await click(byRole("button", "Unpin…"));
    await waitFor(() => dialogWith("loses the pin") !== null, "the dialog");
    expect(unpin).not.toHaveBeenCalled();
    await click(byRole("button", "Unpin"));
    await waitFor(() => unpin.mock.calls.length === 1, "the call");
    expect(unpin).toHaveBeenCalledWith({ connId: "conn-1", stream: "ORDERS", consumer: "billing", group: "jobs" });
    await waitFor(() => byText("nobody pinned until the next pull of the group") !== null, "nobody pinned");
    expect(byRole("button", "Unpin…")).toBeNull();
  });
});

describe("cluster actions (TSK-259, DOC-21 Open question 145)", () => {
  const stream = (over: Record<string, unknown> = {}) => {
    const streams = { info: vi.fn(async () => info()), stepDown: vi.fn(async () => info({ cluster: { name: "eu", leader: "nats-3", replicas: [{ name: "nats-1", current: true, offline: false, activeMs: 1 }, { name: "nats-2", current: true, offline: false, activeMs: 1 }] } })), removePeer: vi.fn(async () => info()), list: vi.fn(async () => []), ...over };
    return { nats: { monitor, server: { info: vi.fn(async () => ({ server: { connectUrls: ["a:4222", "b:4222", "c:4222"] } })) }, js: { streams, consumers: { list: vi.fn(async () => [consumer()]) } } }, messaging: { filter: { check: vi.fn(async () => ({ ok: true, errors: [] })) }, schemas: { inspect: vi.fn() } } };
  };
  const one = (): NatsStreamInfo => info({ cluster: { name: "eu", leader: "nats-2", replicas: [] } }, { replicas: 1 });

  test("Step down names the leader, offers the current replicas, and sends the one preferred", async () => {
    const c = stream();
    await mountWithStore(<StreamTab {...props(c, "nats.stream", { stream: "ORDERS" })} />);
    await waitFor(() => byRole("button", "Step down leader…") !== null, "the button");
    await click(byRole("button", "Step down leader…"));
    await waitFor(() => dialogWith("Move the leader of ORDERS away from nats-2?") !== null, "the dialog");
    expect(c.nats.js.streams.stepDown).not.toHaveBeenCalled();
    await click(byRole("combobox", "Prefer"));
    await click(byRole("option", "nats-3"));
    await click(byRole("button", "Step down"));
    await waitFor(() => c.nats.js.streams.stepDown.mock.calls.length === 1, "the call");
    expect(c.nats.js.streams.stepDown).toHaveBeenCalledWith({ connId: "conn-1", stream: "ORDERS", preferred: "nats-3" });
    await waitFor(() => byText("nats-3") !== null && dialogWith("Move the leader") === null, "the new leader");
  });

  test("Remove peer asks for the stream's name, warns when no server can take the place, and reads the stream again after an error", async () => {
    const removePeer = vi.fn(async () => {
      throw Object.assign(new Error("peer remap failed"), { code: "Unavailable" });
    });
    const c = stream({ removePeer });
    await mountWithStore(<StreamTab {...props(c, "nats.stream", { stream: "ORDERS" })} />);
    await waitFor(() => byRole("button", "Actions for nats-3") !== null, "the peer menu");
    await click(byRole("button", "Actions for nats-3"));
    await click(byRole("menuitem", "Remove from the stream…"));
    await waitFor(() => byRole("alertdialog") !== null, "the dialog");
    expect(byText("No server can take its place")).not.toBeNull();
    const remove = () => byRole("button", "Remove nats-3") as HTMLButtonElement;
    expect(remove().disabled).toBe(true);
    await type(byRole("textbox", "Type ORDERS to confirm") as HTMLInputElement, "ORDERS");
    const reads = c.nats.js.streams.info.mock.calls.length;
    await click(remove());
    await waitFor(() => removePeer.mock.calls.length === 1, "the call");
    expect(removePeer).toHaveBeenCalledWith({ connId: "conn-1", stream: "ORDERS", peer: "nats-3" });
    await waitFor(() => c.nats.js.streams.info.mock.calls.length > reads, "the stream read again");
    expect(byRole("alertdialog")).not.toBeNull();
  });

  test("on one replica both are off with the reason; on one server there is no cluster part", async () => {
    const c = stream({ info: vi.fn(async () => one()) });
    await mountWithStore(<StreamTab {...props(c, "nats.stream", { stream: "ORDERS" })} />);
    await waitFor(() => byRole("button", "Step down leader…") !== null, "the button");
    const step = byRole("button", "Step down leader…") as HTMLButtonElement;
    expect(step.disabled).toBe(true);
    expect(step.title).toBe("One replica, so no other server can lead it.");
    await click(byRole("button", "Actions for nats-2"));
    const item = byRole("menuitem", "Remove from the stream…");
    expect(item?.getAttribute("aria-disabled")).toBe("true");
    expect(item?.title).toMatch(/loses every message/);
    cleanup();
    const alone = stream({ info: vi.fn(async () => Object.fromEntries(Object.entries(info()).filter(([key]) => key !== "cluster"))) });
    await mountWithStore(<StreamTab {...props(alone, "nats.stream", { stream: "ORDERS" })} />);
    await waitFor(() => byText("1,284,507") !== null, "the stream");
    expect(byRole("button", "Step down leader…")).toBeNull();
  });

  test("a consumer: Step down asks first, then moves its leader", async () => {
    const led = (leader: string) => consumer({ cluster: { name: "eu", leader, replicas: [{ name: "nats-1", current: true, offline: false, activeMs: 1 }, { name: "nats-3", current: true, offline: false, activeMs: 1 }] } });
    let current = led("nats-2");
    const stepDown = vi.fn(async () => (current = led("nats-3")));
    const c = { nats: { monitor, server: SERVER_214, js: { consumers: { info: vi.fn(async () => current), stepDown }, streams: { info: vi.fn(async () => info()) } } } };
    await mountWithStore(<ConsumerTab {...props(c, "nats.consumer", { stream: "ORDERS", consumer: "billing" })} />);
    await waitFor(() => byRole("button", "Step down leader…") !== null, "the button");
    await click(byRole("button", "Step down leader…"));
    await waitFor(() => dialogWith("Move the leader of billing away from nats-2?") !== null, "the dialog");
    expect(stepDown).not.toHaveBeenCalled();
    await click(byRole("button", "Step down"));
    await waitFor(() => stepDown.mock.calls.length === 1, "the call");
    expect(stepDown).toHaveBeenCalledWith({ connId: "conn-1", stream: "ORDERS", consumer: "billing" });
  });
});

describe("resetting a consumer's position (TSK-279, DOC-21 §6.8.7 and Open question 160)", () => {
  const mount = (current: NatsConsumerInfo, reset: ReturnType<typeof vi.fn>, apiLevel = 4) => {
    const server = { info: vi.fn(async () => ({ server: { version: apiLevel >= 4 ? "2.14.10" : "2.12.15" }, jetstream: { apiLevel } })) };
    const c = { nats: { monitor, server, js: { consumers: { info: vi.fn(async () => current), reset }, streams: { info: vi.fn(async () => info()) } } } };
    return render(<ConsumerTab {...props(c, "nats.consumer", { stream: "ORDERS", consumer: "billing" })} />);
  };
  // The version arrives after the consumer: the item is off until then.
  const openReset = async () => {
    const item = await menuItem("billing", "Reset position…");
    await waitFor(() => item.getAttribute("aria-disabled") !== "true", "the version");
    await click(item);
  };
  const out = (reset: Partial<NatsConsumerInfo> = {}) => ({ consumer: consumer(reset), resetSeq: 2_281_771 });

  test("the default goes back to the ack floor, with the messages it delivers again", async () => {
    const reset = vi.fn(async () => out({ numAckPending: 0 }));
    mount(consumer(), reset);
    await openReset();
    await waitFor(() => dialogWith("Reset the position of billing of ORDERS on edge-nats?") !== null, "the dialog");
    expect(byText("37 messages are delivered again")).not.toBeNull();
    expect(byText(/Back to the ack floor. The next message delivered is 2,281,771/)).not.toBeNull();
    expect(reset).not.toHaveBeenCalled();
    await click(byRole("button", "Reset position"));
    await waitFor(() => reset.mock.calls.length === 1, "the call");
    expect(reset).toHaveBeenCalledWith({ connId: "conn-1", stream: "ORDERS", consumer: "billing", to: "ackFloor" });
  });

  test("Skip to the end says how many messages billing never delivers", async () => {
    const reset = vi.fn(async () => out());
    mount(consumer(), reset);
    await openReset();
    await waitFor(() => dialogWith("Reset the position of billing") !== null, "the dialog");
    await click(document.querySelectorAll("[role=radio]")[2] ?? null);
    await waitFor(() => byText("4,849 messages are skipped, and billing never delivers them") !== null, "the count");
    await click(byRole("button", "Reset position"));
    await waitFor(() => reset.mock.calls.length === 1, "the call");
    expect(reset).toHaveBeenCalledWith({ connId: "conn-1", stream: "ORDERS", consumer: "billing", to: "end" });
  });

  test("From a sequence sends it; below the start sequence is refused here, and the server's reason shows", async () => {
    const reset = vi.fn(async () => {
      throw new RpcError("InvalidArgument", "invalid reset: not allowed");
    });
    mount(consumer({ config: { ...consumer().config, deliver: "byStartSequence", startSequence: 2_000_000 } }), reset);
    await openReset();
    await waitFor(() => dialogWith("Reset the position of billing") !== null, "the dialog");
    await click(document.querySelectorAll("[role=radio]")[1] ?? null);
    const input = byRole("textbox", "Sequence") as HTMLInputElement;
    await type(input, "1000");
    await waitFor(() => byText("A sequence of 2,000,000 or later.") !== null, "the refusal");
    expect((byRole("button", "Reset position") as HTMLButtonElement).disabled).toBe(true);
    await type(input, "2100000");
    await waitFor(() => (byRole("button", "Reset position") as HTMLButtonElement).disabled === false, "the button");
    await click(byRole("button", "Reset position"));
    await waitFor(() => reset.mock.calls.length === 1, "the call");
    expect(reset).toHaveBeenCalledWith({ connId: "conn-1", stream: "ORDERS", consumer: "billing", to: "sequence", sequence: 2_100_000 });
    await waitFor(() => byText(/invalid reset: not allowed/) !== null, "the server's reason");
  });

  test("a consumer that delivers new takes no sequence: the options are off with the reason", async () => {
    mount(consumer({ config: { ...consumer().config, deliver: "new" } }), vi.fn());
    await openReset();
    await waitFor(() => dialogWith("Reset the position of billing") !== null, "the dialog");
    const radios = [...document.querySelectorAll("[role=radio]")];
    expect(radios.map((r) => r.getAttribute("aria-disabled") === "true" || r.hasAttribute("data-disabled"))).toEqual([false, true, true]);
    expect(document.body.textContent?.split("Off for a consumer that delivers new, as NATS takes no sequence for it.").length).toBe(3);
  });

  test("on NATS 2.12 Reset is off with the version and nothing is sent", async () => {
    const reset = vi.fn();
    mount(consumer(), reset, 3);
    const item = await menuItem("billing", "Reset position…");
    await waitFor(() => item.title === "Needs NATS 2.14. edge-nats runs 2.12.15.", "the reason");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    await click(item);
    expect(dialogWith("Reset the position")).toBeNull();
    expect(reset).not.toHaveBeenCalled();
  });
});

describe("the tree (spec §6.2)", () => {
  test("Streams lists each stream with its consumers once loaded", async () => {
    const client = {
      nats: {
        js: {
          streams: { list: vi.fn(async () => [{ name: "ORDERS", subjects: ["orders.>"], messages: 1, bytes: 1, consumers: 1, createdUs: 0, storage: "file", retention: "limits", sealed: false }]) },
          consumers: { list: vi.fn(async () => [consumer()]) },
        },
      },
    };
    natsTreeData.load({ profile: record(), connId: "c-tree", client: client as never });
    await waitFor(() => (natsTool.sidebarTree({ profile: record(), connId: "c-tree" })[3]!.children ?? []).some((n) => (n.children ?? []).length > 0), "the consumers");
    const streams = natsTool.sidebarTree({ profile: record(), connId: "c-tree" })[3]!;
    expect(streams.open).toEqual({ kind: "nats.streams", params: {}, title: "Streams" });
    expect(streams.children!.map((n) => n.label)).toEqual(["ORDERS"]);
    expect(streams.children![0]!.children![0]!.open).toEqual({ kind: "nats.consumer", params: { stream: "ORDERS", consumer: "billing" }, title: "billing" });
    expect(Object.keys(natsTool.tabKinds)).toEqual(["nats.monitor", "nats.server", "nats.subscribe", "nats.publish", "nats.streams", "nats.stream", "nats.consumer", "nats.kvs", "nats.kv", "nats.objects", "nats.object", "nats.services", "nats.schemas"]);
  });

  test("JetStream off: the group says why", async () => {
    const client = { nats: { js: { streams: { list: vi.fn(async () => Promise.reject(new RpcError("Unavailable", "JetStream did not answer: it is not enabled on this server or for this account"))) } } } };
    natsTreeData.load({ profile: record(), connId: "c-off", client: client as never });
    await waitFor(() => (natsTool.sidebarTree({ profile: record(), connId: "c-off" })[3]!.children ?? []).length === 1, "the reason");
    expect(natsTool.sidebarTree({ profile: record(), connId: "c-off" })[3]!.children![0]!.label).toMatch(/not enabled/);
  });
});

describe("Ago (guidelines §4.3)", () => {
  test("a past time is now, not ahead, when the server's clock is; an expiry may be ahead", () => {
    const ahead = (Date.now() + 90_000) * 1000;
    const text = (ui: React.ReactNode) => {
      const { container, unmount } = render(ui);
      const out = container.querySelector("time")?.firstChild?.textContent;
      unmount();
      return out;
    };
    expect(text(<Ago us={ahead} />)).toBe("now");
    expect(text(<Ago many us={ahead} />)).toBe("now");
    expect(text(<Ago future us={ahead} />)).toMatch(/^in /);
  });
});
