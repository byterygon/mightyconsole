// The NATS forms as form sheets (guidelines §4.2, TSK-344): basics first with every section closed
// on its defaults, a section open with its value in the header, the primary always enabled, a wrong
// field inside a closed section opened and focused by it, the server's error the same way, and the
// request each form sends for the same input.
import { act, useState, type ReactNode } from "react";
import { RpcError } from "@byterygon/ambidex";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { MightyClient } from "@/app/client";
import type { NatsConsumerConfig, NatsConsumerInfo, NatsKvBucketInfo, NatsObjBucketInfo, NatsStreamConfig } from "@/gen/api";
import { ConsumerSheet } from "@/tools/nats/ConsumerSheet";
import { BucketSheet } from "@/tools/nats/KvBuckets";
import { ObjectStoreSheet } from "@/tools/nats/ObjectBuckets";
import { StreamSheet } from "@/tools/nats/StreamSheet";
import { axeViolations, byRole, byText, cleanup, click, key, render, settle, type } from "./support/render";

afterEach(cleanup);

const noop = () => {};
const trigger = (title: string) => [...document.querySelectorAll<HTMLElement>("[data-slot=form-section] > button")].find((b) => b.textContent === title || b.textContent?.startsWith(`${title} · `)) ?? null;
const expanded = (title: string) => trigger(title)?.getAttribute("aria-expanded");
const sections = () => [...document.querySelectorAll("[data-slot=form-section] > button")].map((b) => b.textContent);
const field = (label: string | RegExp) => {
  const el = byRole("textbox", label) as HTMLInputElement | null;
  if (!el) throw new Error(`no field ${String(label)}`);
  return el;
};
const box = (label: string) => [...document.querySelectorAll<HTMLElement>("[role=checkbox]")].find((c) => c.closest("label")?.textContent?.trim().startsWith(label)) ?? null;
const press = (name: string) => click(byRole("button", name));
const tag = async (label: string, value: string) => {
  await type(field(label), value);
  await key("Enter", {}, field(label));
};
const invalid = () => document.querySelector("[data-slot=field][data-invalid]");
const refused = (name: string, message: string) => new RpcError("InvalidArgument", message, { details: { kind: "Invalid", system: "nats", message, field: name, retryable: false } });
const SERVER = { info: vi.fn(async () => ({ server: { version: "2.14.0" }, jetstream: { apiLevel: 4 } })) };

/** A sheet whose live object changes while it is open: `live(next)` is a refresh. */
async function showLive<T>(first: T, sheet: (live: T, close: (open: boolean) => void) => ReactNode) {
  let refresh: (next: T) => void = noop;
  const closed = vi.fn();
  function Host() {
    const [live, setLive] = useState(first);
    refresh = setLive;
    return sheet(live, closed);
  }
  await show(<Host />);
  return { closed, live: (next: T) => act(async () => refresh(next)) };
}

async function show(ui: ReactNode) {
  render(ui);
  await settle(3);
}

/** Closes a section, presses the primary, and expects it open again with `focused` in focus. */
async function reopens(title: string, primary: string, focused: () => Element | null) {
  if (expanded(title) === "true") await click(trigger(title));
  expect(expanded(title), title).toBe("false");
  await press(primary);
  expect(expanded(title), title).toBe("true");
  expect(focused(), title).not.toBeNull();
  expect(document.activeElement, title).toBe(focused());
}

const STREAM: NatsStreamConfig = { name: "ORDERS", subjects: ["orders.>"], storage: "file", retention: "limits", discard: "old", discardNewPerSubject: false, replicas: 1, duplicateWindowMs: 120_000, allowDirect: true, allowRollup: false, denyDelete: false, denyPurge: false, allowMessageTtl: false, allowCounter: false, allowSchedules: false, allowAtomic: false, allowBatched: false, compression: "none", sealed: false, sources: [] };

describe("the stream sheet", () => {
  const mount = async (stream?: NatsStreamConfig) => {
    const create = vi.fn(async (_: { connId: string; config: NatsStreamConfig }) => ({}));
    const update = vi.fn(async (_: { connId: string; config: NatsStreamConfig }) => ({}));
    const client = { nats: { server: SERVER, js: { streams: { create, update } } } } as unknown as MightyClient;
    const ui = (s?: NatsStreamConfig) => <StreamSheet open onOpenChange={noop} profileName="edge" connId="c1" client={client} onSaved={noop} {...(s ? { stream: s } : {})} />;
    await show(ui(stream));
    return { create, update };
  };
  const basics = async () => {
    await type(field(/^Name\*?$/), "AUDIT");
    await tag("Subjects: add", "audit.>");
  };

  test("basics first, every section closed on the defaults and named after what it holds", async () => {
    await mount();
    expect(sections()).toEqual(["Limits", "Publishing", "Message TTL", "Replicas and placement", "Reading and deleting", "Compression and first sequence", "Transform and republish", "Consumer limits", "Metadata"]);
    for (const title of sections()) expect(expanded(title!), title!).toBe("false");
    expect(document.querySelector("#stream-form .grid")).toBeNull();
    expect(document.querySelector("[role=switch]")).toBeNull();
    expect(invalid()).toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  test("an edit opens the sections that hold a value, the value in the header; the server's own defaults open none", async () => {
    await mount({ ...STREAM, firstSequence: 1 });
    for (const title of sections()) expect(expanded(title!), title!).toBe("false");
    cleanup();
    await mount({ ...STREAM, maxMessages: 1000, discard: "new", replicas: 3, compression: "s2", denyPurge: true, allowAtomic: true });
    expect(sections()).toEqual(["Limits · messages 1000 · discard new", "Publishing · Atomic batch publish", "Message TTL", "Replicas and placement · 3 replicas", "Reading and deleting · deny purge on", "Compression and first sequence · s2 compression", "Transform and republish", "Consumer limits", "Metadata"]);
    expect(expanded("Limits")).toBe("true");
    expect(expanded("Message TTL")).toBe("false");
  });

  test("Create with nothing typed marks the name and the subjects and focuses the name", async () => {
    const { create } = await mount();
    await press("Create stream");
    expect(byText("A stream name is required.")).not.toBeNull();
    expect(byText("Name at least one subject.")).not.toBeNull();
    expect(document.activeElement).toBe(field(/^Name\*?$/));
    await type(field(/^Name\*?$/), "AUDIT");
    await press("Create stream");
    expect(document.activeElement).toBe(field("Subjects: add"));
    expect(create).not.toHaveBeenCalled();
  });

  test.each([
    ["Limits", "Max messages", "many"],
    ["Publishing", "Duplicate window", "soon"],
    ["Replicas and placement", "Replicas", "9"],
    ["Compression and first sequence", "First sequence", "0"],
    ["Consumer limits", "Consumer max ack pending", "-1"],
  ])("a wrong field inside the closed section %s opens it and takes focus", async (title, label, value) => {
    const { create } = await mount();
    await basics();
    await click(trigger(title));
    await type(field(label), value);
    // Never marked while typing.
    expect(invalid()).toBeNull();
    await reopens(title, "Create stream", () => field(label));
    // Closed again and pressed again: open again.
    await reopens(title, "Create stream", () => field(label));
    expect(create).not.toHaveBeenCalled();
  });

  test("a wrong destination, delete marker and label are found too", async () => {
    await mount();
    await basics();
    await click(trigger("Transform and republish"));
    await type(field("Transform subjects"), "a.>");
    await reopens("Transform and republish", "Create stream", () => field("Transform to"));
    await type(field("Transform subjects"), "");
    await click(trigger("Message TTL"));
    await click(box("TTL on each message"));
    await type(field("Subject delete marker TTL"), "1ms");
    await reopens("Message TTL", "Create stream", () => field("Subject delete marker TTL"));
    await type(field("Subject delete marker TTL"), "");
    await click(trigger("Metadata"));
    await press("Add a label");
    await type(field("Label value 1"), "x");
    await reopens("Metadata", "Create stream", () => field("Label name 1"));
  });

  test("the server's error opens the section of the field it names and focuses it", async () => {
    const { create } = await mount();
    create.mockRejectedValueOnce(refused("duplicateWindowMs", "duplicates window can not be larger then max age"));
    await basics();
    await press("Create stream");
    await settle();
    expect(expanded("Publishing")).toBe("true");
    expect(document.activeElement).toBe(field("Duplicate window"));
    expect(field("Duplicate window").closest("[data-invalid]")).not.toBeNull();
  });

  test("Create works from the JSON view; a wrong field brings the form back", async () => {
    const { create } = await mount();
    await press("Show as JSON");
    expect((byRole("button", "Create stream") as HTMLButtonElement).disabled).toBe(false);
    await press("Create stream");
    expect(document.activeElement).toBe(field(/^Name\*?$/));
    await basics();
    await press("Show as JSON");
    await press("Create stream");
    expect(create).toHaveBeenCalledTimes(1);
  });

  const edit = async (first: NatsStreamConfig) => {
    const update = vi.fn(async (_: { connId: string; config: NatsStreamConfig }) => ({}));
    // What Save reads first: the stream as the tab last showed it, unless a test says otherwise.
    const onServer = { config: first };
    const info = vi.fn(async (_: unknown) => onServer);
    const client = { nats: { server: SERVER, js: { streams: { update, info } } } } as unknown as MightyClient;
    return { update, onServer, ...(await showLive(first, (s, close) => <StreamSheet open onOpenChange={close} profileName="edge" connId="c1" client={client} onSaved={noop} stream={s} />)) };
  };

  test("a refresh that changes nothing keeps what was typed and says nothing", async () => {
    const { live } = await edit(STREAM);
    await type(field("Description"), "typed");
    await live({ ...STREAM, metadata: { "_nats.level": "4" } });
    expect(field("Description").value).toBe("typed");
    expect(byText("The stream changed meanwhile")).toBeNull();
  });

  test("changed by someone else while open: a warning, the locks of what was opened, Reload takes the new values", async () => {
    const { live, update, closed, onServer } = await edit(STREAM);
    await type(field("Description"), "typed");
    const now = { ...STREAM, maxMessages: 500, allowMessageTtl: true };
    onServer.config = now;
    await live(now);
    expect(byText("The stream changed meanwhile")).not.toBeNull();
    expect(field("Description").value).toBe("typed");
    await click(trigger("Message TTL"));
    expect(box("TTL on each message")?.hasAttribute("data-disabled")).toBe(false);
    expect(await axeViolations()).toEqual([]);
    await press("Reload");
    expect(byText("The stream changed meanwhile")).toBeNull();
    expect(field("Description").value).toBe("");
    expect(field("Max messages").value).toBe("500");
    expect(box("TTL on each message")?.getAttribute("aria-checked")).toBe("true");
    expect(box("TTL on each message")?.hasAttribute("data-disabled")).toBe(true);
    await type(field("Description"), "again");
    await press("Save");
    expect(update.mock.calls[0]![0]).toEqual({ connId: "c1", config: { ...now, description: "again" } });
    expect(closed).toHaveBeenCalledWith(false);
  });

  test("changed on the server with no refresh here: Save warns first and sends nothing, a second Save overwrites", async () => {
    const { update, onServer } = await edit(STREAM);
    await type(field("Description"), "typed");
    onServer.config = { ...STREAM, maxMessages: 500 };
    await press("Save");
    expect(update).not.toHaveBeenCalled();
    expect(byText("The stream changed meanwhile")!.closest("[role=alert]")).not.toBeNull();
    expect(field("Description").value).toBe("typed");
    await press("Save");
    expect(update.mock.calls[0]![0]).toEqual({ connId: "c1", config: { ...STREAM, description: "typed" } });
  });

  test("sources added meanwhile are kept by Save; nothing typed sends nothing", async () => {
    const sources = [{ name: "EU" }] as unknown as NatsStreamConfig["sources"];
    const { live, update, closed, onServer } = await edit(STREAM);
    onServer.config = { ...STREAM, sources };
    await live({ ...STREAM, sources });
    await press("Save");
    expect(update).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledWith(false);
    await type(field("Description"), "typed");
    await press("Save");
    expect(update.mock.calls[0]![0].config).toEqual({ ...STREAM, sources, description: "typed" });
  });

  test("a subject or a server tag typed wrong and never added stops Create, the JSON view included", async () => {
    const { create } = await mount();
    await basics();
    await type(field("Subjects: add"), "orders..eu");
    expect(invalid()).toBeNull();
    await press("Show as JSON");
    await press("Create stream");
    expect(document.activeElement).toBe(field("Subjects: add"));
    expect(field("Subjects: add").value).toBe("orders..eu");
    expect(byText(/^orders\.\.eu: /)).not.toBeNull();
    await type(field("Subjects: add"), "");
    await click(trigger("Replicas and placement"));
    await type(field("Server tags: add"), "a..b");
    await reopens("Replicas and placement", "Create stream", () => field("Server tags: add"));
    expect(create).not.toHaveBeenCalled();
    await type(field("Server tags: add"), "");
    await press("Create stream");
    expect(create).toHaveBeenCalledTimes(1);
  });

  test("Headers only alone is said in the section's header", async () => {
    await mount();
    await click(trigger("Transform and republish"));
    await click(box("Headers only"));
    expect(sections()).toContain("Transform and republish · headers only");
  });

  test("the request: a stream on its defaults, and one with every field typed", async () => {
    const { create } = await mount();
    await basics();
    await press("Create stream");
    const defaults = { name: "AUDIT", subjects: ["audit.>"], storage: "file", retention: "limits", discard: "old", discardNewPerSubject: false, replicas: 1, allowDirect: true, allowRollup: false, denyDelete: false, denyPurge: false, allowMessageTtl: false, allowCounter: false, allowSchedules: false, allowAtomic: false, allowBatched: false, compression: "none", sealed: false, sources: [] };
    expect(create.mock.calls[0]![0]).toEqual({ connId: "c1", config: defaults });
    for (const [label, value] of [
      ["Description", " the audit "],
      ["Max bytes", "1 GiB"],
      ["Max messages", "5,000"],
      ["Max age", "24h"],
      ["Max message size", "1 MiB"],
      ["Per subject", "10"],
      ["Max consumers", "4"],
      ["Duplicate window", "5m"],
      ["Replicas", "3"],
      ["Cluster", "eu"],
      ["First sequence", "100"],
      ["Transform subjects", "a.>"],
      ["Transform to", "b.>"],
      ["Republish subjects", "c.>"],
      ["Republish to", "d.>"],
      ["Consumer inactive threshold", "1h"],
      ["Consumer max ack pending", "50"],
    ] as const)
      await type(field(label), value);
    await tag("Server tags: add", "ssd");
    for (const label of ["Message schedules", "Atomic batch publish", "Batch publish", "Rollup", "Direct get", "Deny delete", "Deny purge", "Headers only", "TTL on each message"]) await click(box(label));
    await type(field("Subject delete marker TTL"), "10m");
    await press("Memory");
    await press("Interest");
    await press("S2");
    await press("Add a label");
    await type(field("Label name 1"), "team");
    await type(field("Label value 1"), "pay");
    await press("Create stream");
    expect(create.mock.calls[1]![0]).toEqual({
      connId: "c1",
      config: {
        ...defaults,
        description: "the audit", storage: "memory", retention: "interest", compression: "s2", replicas: 3,
        maxBytes: 1024 ** 3, maxMessages: 5000, maxAgeMs: 86_400_000, maxMessageSize: 1024 ** 2, maxMessagesPerSubject: 10, maxConsumers: 4, duplicateWindowMs: 300_000,
        allowDirect: false, allowRollup: true, denyDelete: true, denyPurge: true, allowSchedules: true, allowAtomic: true, allowBatched: true,
        allowMessageTtl: true, subjectDeleteMarkerTtlMs: 600_000,
        placement: { cluster: "eu", tags: ["ssd"] }, firstSequence: 100,
        subjectTransform: { source: "a.>", destination: "b.>" }, republish: { source: "c.>", destination: "d.>", headersOnly: true },
        consumerInactiveThresholdMs: 3_600_000, consumerMaxAckPending: 50, metadata: { team: "pay" },
      },
    });
  });

  test("the request of an edit is the stream's own configuration with the change; nothing changed sends nothing", async () => {
    const { update, closed } = await edit({ ...STREAM, maxMessages: 1000 });
    await type(field("Max messages"), "1,000");
    await press("Save");
    expect(update).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledWith(false);
    await type(field("Max messages"), "2000");
    await press("Save");
    expect(update.mock.calls[0]![0]).toEqual({ connId: "c1", config: { ...STREAM, maxMessages: 2000 } });
  });

  test("an edit keeps a consumer limit of no limit for max ack pending", async () => {
    const { update } = await edit({ ...STREAM, consumerMaxAckPending: -1 });
    await type(field("Max messages"), "2000");
    await press("Save");
    expect(update.mock.calls[0]![0]).toEqual({ connId: "c1", config: { ...STREAM, consumerMaxAckPending: -1, maxMessages: 2000 } });
  });
});

const CONSUMER = {
  name: "billing",
  stream: "ORDERS",
  config: { name: "billing", durable: true, filterSubjects: [], deliver: "all", ackPolicy: "explicit", ackWaitMs: 30_000, maxAckPending: 1000, maxWaiting: 512, replay: "instant", headersOnly: false },
  delivered: { consumer: 0, stream: 0 },
  ackFloor: { consumer: 0, stream: 0 },
} as unknown as NatsConsumerInfo;

describe("the consumer sheet", () => {
  const mount = async (consumer?: NatsConsumerInfo) => {
    const create = vi.fn(async (_: unknown) => ({}));
    const update = vi.fn(async (_: unknown) => ({}));
    const client = { nats: { js: { consumers: { create, update } } } } as unknown as MightyClient;
    await show(<ConsumerSheet open onOpenChange={noop} stream="ORDERS" profileName="edge" connId="c1" client={client} consumer={consumer} />);
    return { create, update };
  };

  test("basics first, every section closed on the defaults, NATS's own values included", async () => {
    await mount();
    expect(sections()).toEqual(["Acknowledgements", "Delivery", "Priority groups", "Metadata"]);
    for (const title of sections()) expect(expanded(title!), title!).toBe("false");
    expect(document.querySelector("#consumer-form .grid")).toBeNull();
    expect(document.querySelector("[role=switch]")).toBeNull();
    expect(await axeViolations()).toEqual([]);
    cleanup();
    await mount(CONSUMER);
    expect(sections()).toEqual(["Acknowledgements", "Delivery", "Priority groups", "Metadata"]);
  });

  test("an edit opens the sections that hold a value, the value in the header", async () => {
    await mount({ ...CONSUMER, config: { ...CONSUMER.config, maxDeliver: 5, backoffMs: [1000, 10_000], ackWaitMs: 1000, deliverSubject: "push.here", replay: "original", metadata: { team: "pay" } } });
    expect(sections()).toEqual(["Acknowledgements · max deliver 5 · backoff 1s, 10s", "Delivery · push to push.here · replay original", "Metadata · 1 label"]);
    for (const title of ["Acknowledgements", "Delivery", "Metadata"]) expect(expanded(title), title).toBe("true");
  });

  test("Create with nothing typed marks the name and focuses it", async () => {
    const { create } = await mount();
    await press("Create consumer");
    expect(byText("A consumer name is required.")).not.toBeNull();
    expect(document.activeElement).toBe(field(/^Name\*?$/));
    expect(create).not.toHaveBeenCalled();
  });

  test("a wrong field inside a closed section opens it and takes focus", async () => {
    const { create } = await mount();
    await type(field(/^Name\*?$/), "x");
    await click(trigger("Acknowledgements"));
    await type(field("Max deliver"), "0");
    expect(invalid()).toBeNull();
    await reopens("Acknowledgements", "Create consumer", () => field("Max deliver"));
    await type(field("Max deliver"), "");
    // The second wait is the wrong one: it takes focus, not the first.
    await press("Add a wait");
    await press("Add a wait");
    await type(field("Wait 2"), "0s");
    await reopens("Acknowledgements", "Create consumer", () => field("Wait 2"));
    await type(field("Wait 2"), "20s");
    await click(trigger("Delivery"));
    await click(byRole("button", /^Push/));
    await reopens("Delivery", "Create consumer", () => field("Deliver subject"));
    await click(byRole("button", /^Pull/));
    await click(trigger("Priority groups"));
    await click(document.querySelectorAll("[role=radio]")[1]!);
    await reopens("Priority groups", "Create consumer", () => field("Groups: add"));
    await tag("Groups: add", "jobs");
    await click(trigger("Metadata"));
    await press("Add a label");
    await reopens("Metadata", "Create consumer", () => field("Label name"));
    expect(create).not.toHaveBeenCalled();
  });

  test("a value of a field that is no longer on screen never stops Create", async () => {
    const { create } = await mount();
    await type(field(/^Name\*?$/), "x");
    await type(field("Ack wait"), "soon");
    await press("Add a wait");
    await type(field("Max waiting pulls"), "many");
    await click(byRole("button", /^Push/));
    await type(field("Deliver subject"), "push.here");
    await press("Create consumer");
    expect(create).toHaveBeenCalledTimes(1);
  });

  test("the server's error opens the section of the field it names and focuses it", async () => {
    const { create } = await mount();
    create.mockRejectedValueOnce(refused("maxAckPending", "consumer max ack pending exceeds system limit of 50"));
    await type(field(/^Name\*?$/), "x");
    await press("Create consumer");
    await settle();
    expect(expanded("Acknowledgements")).toBe("true");
    expect(document.activeElement).toBe(field("Max ack pending"));
    expect(byText("Above the stream's consumer limit of 50.")).not.toBeNull();
  });

  test("the request: a consumer on its defaults, and one with every field typed", async () => {
    const { create } = await mount();
    await type(field(/^Name\*?$/), "x");
    await press("Create consumer");
    const defaults = { name: "x", durable: true, filterSubjects: [], deliver: "all", ackPolicy: "explicit", ackWaitMs: 30_000, replay: "instant", headersOnly: false };
    expect(create.mock.calls[0]![0]).toEqual({ connId: "c1", stream: "ORDERS", config: defaults });
    await click(box("Durable"));
    await type(field("Inactive threshold"), "10m");
    await type(field("Description"), "reads");
    await tag("Filter subjects: add", "orders.eu.>");
    await type(field("Ack wait"), "1m");
    await type(field("Max deliver"), "5");
    await type(field("Max ack pending"), "20");
    await type(field("Max waiting pulls"), "7");
    await press("Original pace");
    await click(box("Headers only"));
    await click(document.querySelectorAll("[role=radio]")[2]!);
    await tag("Groups: add", "jobs");
    await type(field("Pin timeout"), "3m");
    await press("Add a label");
    await type(field("Label name"), "team");
    await type(field("Label value"), "pay");
    await press("Create consumer");
    const typed = { ...defaults, durable: false, inactiveThresholdMs: 600_000, description: "reads", filterSubjects: ["orders.eu.>"], ackWaitMs: 60_000, maxDeliver: 5, maxAckPending: 20, replay: "original", headersOnly: true, metadata: { team: "pay" } };
    expect(create.mock.calls[1]![0]).toEqual({ connId: "c1", stream: "ORDERS", config: { ...typed, maxWaiting: 7, priorityPolicy: "pinnedClient", priorityGroups: ["jobs"], priorityTimeoutMs: 180_000 } });
    await click(byRole("button", /^Push/));
    await type(field("Deliver subject"), "push.here");
    await type(field("Queue group"), "workers");
    await press("Add a wait");
    await press("Create consumer");
    expect(create.mock.calls[2]![0]).toEqual({ connId: "c1", stream: "ORDERS", config: { ...typed, ackWaitMs: 10_000, backoffMs: [10_000], deliverSubject: "push.here", deliverGroup: "workers" } });
  });

  const edit = async (first: NatsConsumerInfo) => {
    const update = vi.fn(async (_: unknown) => ({}));
    const onServer = { current: first };
    const info = vi.fn(async (_: unknown) => onServer.current);
    const client = { nats: { js: { consumers: { update, info } } } } as unknown as MightyClient;
    return { update, onServer, ...(await showLive(first, (c, close) => <ConsumerSheet open onOpenChange={close} stream="ORDERS" profileName="edge" connId="c1" client={client} consumer={c} />)) };
  };

  test("an unlimited max ack pending stays so through an edit; the default and a number can be chosen", async () => {
    const unlimited = { ...CONSUMER, config: { ...CONSUMER.config, maxAckPending: -1 } };
    const sent = async (change: () => Promise<void>) => {
      const { update } = await edit(unlimited);
      expect(box("No limit")!.getAttribute("aria-checked")).toBe("true");
      expect(field("Max ack pending").disabled).toBe(true);
      await change();
      await press("Save");
      return (update.mock.calls[0]![0] as { config: NatsConsumerConfig }).config;
    };
    expect((await sent(() => type(field("Description"), "typed"))).maxAckPending).toBe(-1);
    await cleanup();
    expect(await sent(() => click(box("No limit")!))).not.toHaveProperty("maxAckPending");
    await cleanup();
    expect((await sent(async () => (await click(box("No limit")!), await type(field("Max ack pending"), "20")))).maxAckPending).toBe(20);
  });

  test("Save with nothing changed on an unlimited consumer closes without a request", async () => {
    const { update, closed } = await edit({ ...CONSUMER, config: { ...CONSUMER.config, maxAckPending: -1 } });
    expect(byText("0 changes")).not.toBeNull();
    await press("Save");
    expect(update).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledWith(false);
  });

  test("changed on the server with no refresh here: Save warns first and sends nothing, a second Save overwrites", async () => {
    const { update, onServer } = await edit(CONSUMER);
    await type(field("Description"), "typed");
    onServer.current = { ...CONSUMER, config: { ...CONSUMER.config, maxDeliver: 5 } };
    await press("Save");
    expect(update).not.toHaveBeenCalled();
    expect(byText("The consumer changed meanwhile")!.closest("[role=alert]")).not.toBeNull();
    await press("Save");
    expect((update.mock.calls[0]![0] as { config: NatsConsumerConfig }).config).toMatchObject({ description: "typed" });
  });

  test("changed by someone else while open: a warning, and Reload takes the new values", async () => {
    const { live, update, onServer } = await edit(CONSUMER);
    onServer.current = { ...CONSUMER, config: { ...CONSUMER.config, maxDeliver: 5 } };
    await type(field("Description"), "typed");
    await live({ ...CONSUMER, delivered: { ...CONSUMER.delivered, stream: 9 } });
    expect(byText("The consumer changed meanwhile")).toBeNull();
    await live({ ...CONSUMER, config: { ...CONSUMER.config, maxDeliver: 5 } });
    expect(byText("The consumer changed meanwhile")).not.toBeNull();
    expect(byText("1 change")).not.toBeNull();
    await press("Reload");
    expect(byText("The consumer changed meanwhile")).toBeNull();
    expect(byText("0 changes")).not.toBeNull();
    expect(field("Description").value).toBe("");
    expect(field("Max deliver").value).toBe("5");
    await type(field("Description"), "again");
    await press("Save");
    expect(update.mock.calls[0]![0]).toEqual({ connId: "c1", stream: "ORDERS", config: { ...CONSUMER.config, maxDeliver: 5, description: "again" } });
  });

  test("a filter subject or a group typed wrong and never added stops Create", async () => {
    const { create } = await mount();
    await type(field(/^Name\*?$/), "x");
    await type(field("Filter subjects: add"), "orders..eu");
    await press("Create consumer");
    expect(document.activeElement).toBe(field("Filter subjects: add"));
    expect(byText(/^orders\.\.eu: /)).not.toBeNull();
    await type(field("Filter subjects: add"), "");
    await click(trigger("Priority groups"));
    await click(document.querySelectorAll("[role=radio]")[1]!);
    await tag("Groups: add", "jobs");
    await type(field("Groups: add"), "no.dots");
    await reopens("Priority groups", "Create consumer", () => field("Groups: add"));
    expect(create).not.toHaveBeenCalled();
    // Off the screen, it stops nothing.
    await click(document.querySelectorAll("[role=radio]")[0]!);
    await press("Create consumer");
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe("the KV bucket sheet", () => {
  const BUCKET: NatsKvBucketInfo = { bucket: "config", values: 1, bytes: 10, history: 5, storage: "file", replicas: 1, compression: false, allowTtl: false, createdUs: 1 };
  const mount = async (edit: NatsKvBucketInfo | null = null) => {
    const create = vi.fn(async (_: unknown) => BUCKET);
    const update = vi.fn(async (_: unknown) => BUCKET);
    // What the server has now: a save reads it first.
    const info = vi.fn(async (_: unknown) => edit ?? BUCKET);
    const client = { nats: { kv: { buckets: { create, update, info } } } } as unknown as MightyClient;
    await show(<BucketSheet open onOpenChange={noop} profileName="edge" connId="c1" client={client} onCreated={noop} edit={edit} />);
    return { create, update, info };
  };

  test("basics first, sections closed on the defaults and open with a value", async () => {
    await mount();
    expect(sections()).toEqual(["Size limits", "Storage and replicas", "Key TTL"]);
    for (const title of sections()) expect(expanded(title!), title!).toBe("false");
    expect(document.querySelector("#bucket-form .grid, [role=switch]")).toBeNull();
    expect(await axeViolations()).toEqual([]);
    cleanup();
    await mount({ ...BUCKET, maxValueSize: 1024, storage: "memory", replicas: 3, compression: true, allowTtl: true, limitMarkersMs: 600_000 });
    expect(sections()).toEqual(["Size limits · value 1 KiB", "Storage and replicas · Memory · 3 replicas · s2 compression", "Key TTL · delete marker 10m"]);
    for (const title of ["Size limits", "Storage and replicas", "Key TTL"]) expect(expanded(title), title).toBe("true");
    // Once on, a TTL on each key stays on.
    expect(box("TTL on each key")?.hasAttribute("data-disabled")).toBe(true);
  });

  test("a wrong field inside a closed section opens it and takes focus; the server's error too", async () => {
    const { create } = await mount();
    await press("Create bucket");
    expect(document.activeElement).toBe(field(/^Bucket\*?$/));
    await type(field(/^Bucket\*?$/), "b");
    await click(trigger("Size limits"));
    await type(field("Max value size"), "big");
    await reopens("Size limits", "Create bucket", () => field("Max value size"));
    await type(field("Max value size"), "");
    await click(trigger("Key TTL"));
    await click(box("TTL on each key"));
    await type(field("Delete marker kept for"), "1ms");
    await reopens("Key TTL", "Create bucket", () => field("Delete marker kept for"));
    await type(field("Delete marker kept for"), "");
    expect(create).not.toHaveBeenCalled();
    create.mockRejectedValueOnce(refused("replicas", "replicas > 1 not supported in non-clustered mode"));
    await press("Create bucket");
    await settle();
    expect(expanded("Storage and replicas")).toBe("true");
    expect(document.activeElement).toBe(field("Replicas"));
  });

  test("the request: a bucket on its defaults, one with every field typed, an edit", async () => {
    const { create } = await mount();
    await type(field(/^Bucket\*?$/), "b");
    await press("Create bucket");
    const defaults = { bucket: "b", description: null, history: 1, ttlMs: null, maxValueSize: null, maxBytes: null, storage: "file", replicas: 1, compression: false, limitMarkersMs: null };
    expect(create.mock.calls[0]![0]).toEqual({ connId: "c1", config: defaults });
    for (const [label, value] of [["Description", "flags"], ["History", "5"], ["TTL", "24h"], ["Max value size", "1 KiB"], ["Max bytes", "1 MiB"], ["Replicas", "3"]] as const) await type(field(label), value);
    await press("Memory");
    await click(box("S2 compression"));
    await click(box("TTL on each key"));
    await press("Create bucket");
    expect(create.mock.calls[1]![0]).toEqual({ connId: "c1", config: { bucket: "b", description: "flags", history: 5, ttlMs: 86_400_000, maxValueSize: 1024, maxBytes: 1024 ** 2, storage: "memory", replicas: 3, compression: true, limitMarkersMs: 600_000 } });
    cleanup();
    const { update } = await mount(BUCKET);
    // Nothing changed: nothing is sent.
    await press("Save");
    expect(update).not.toHaveBeenCalled();
    await type(field("History"), "6");
    await press("Save");
    expect(update.mock.calls[0]![0]).toEqual({ connId: "c1", config: { ...defaults, bucket: "config", history: 6 } });
  });

  test("changed by someone else while open: Save warns and sends nothing, a second Save overwrites", async () => {
    const { update, info } = await mount(BUCKET);
    await type(field("Description"), "typed");
    // Values that move are no change.
    info.mockResolvedValue({ ...BUCKET, bytes: 999, history: 9 });
    await press("Save");
    await settle();
    expect(update).not.toHaveBeenCalled();
    expect(byText("The bucket changed meanwhile")).not.toBeNull();
    expect(field("Description").value).toBe("typed");
    expect(await axeViolations()).toEqual([]);
    await press("Save");
    await settle();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]![0]).toMatchObject({ config: { description: "typed", history: 5 } });
  });

  test("Reload takes the live values; counts that moved are no change", async () => {
    const { update, info } = await mount(BUCKET);
    await type(field("Description"), "typed");
    info.mockResolvedValue({ ...BUCKET, history: 9 });
    await press("Save");
    await settle();
    await press("Reload");
    expect(byText("The bucket changed meanwhile")).toBeNull();
    expect(field("Description").value).toBe("");
    expect(field("History").value).toBe("9");
    await type(field("Description"), "again");
    info.mockResolvedValue({ ...BUCKET, bytes: 999, history: 9 });
    await press("Save");
    await settle();
    expect(update).toHaveBeenCalledTimes(1);
  });

  test("the tab's own refresh warns too, before Save", async () => {
    const { live } = await showLive(BUCKET, (b, close) => <BucketSheet open onOpenChange={close} profileName="edge" connId="c1" client={{} as MightyClient} onCreated={noop} edit={b} />);
    await live({ ...BUCKET, bytes: 999 });
    expect(byText("The bucket changed meanwhile")).toBeNull();
    await live({ ...BUCKET, history: 9 });
    expect(byText("The bucket changed meanwhile")).not.toBeNull();
  });
});

describe("the object store sheet", () => {
  const STORE: NatsObjBucketInfo = { bucket: "files", bytes: 10, storage: "file", replicas: 1, compression: false, sealed: false, createdUs: 1 };
  const mount = async (edit: NatsObjBucketInfo | null = null) => {
    const create = vi.fn(async (_: unknown) => STORE);
    const update = vi.fn(async (_: unknown) => STORE);
    // What the server has now: a save reads it first.
    const info = vi.fn(async (_: unknown) => edit ?? STORE);
    const client = { nats: { obj: { buckets: { create, update, info } } } } as unknown as MightyClient;
    await show(<ObjectStoreSheet open onOpenChange={noop} profileName="edge" connId="c1" client={client} onCreated={noop} edit={edit} />);
    return { create, update, info };
  };

  test("basics first, the section closed on the defaults and open with a value", async () => {
    await mount();
    expect(sections()).toEqual(["Storage and replicas"]);
    expect(expanded("Storage and replicas")).toBe("false");
    expect(document.querySelector("#object-store-form .grid, [role=switch]")).toBeNull();
    expect(await axeViolations()).toEqual([]);
    cleanup();
    await mount({ ...STORE, replicas: 3 });
    expect(expanded("Storage and replicas · 3 replicas")).toBe("true");
  });

  test("a wrong field inside the closed section opens it and takes focus; the request is the same", async () => {
    const { create } = await mount();
    await press("Create object store");
    expect(document.activeElement).toBe(field(/^Name\*?$/));
    await type(field(/^Name\*?$/), "files");
    await click(trigger("Storage and replicas"));
    await type(field("Replicas"), "9");
    await reopens("Storage and replicas", "Create object store", () => field("Replicas"));
    expect(create).not.toHaveBeenCalled();
    for (const [label, value] of [["Description", "docs"], ["TTL", "30d"], ["Max bytes", "1 GiB"], ["Replicas", "3"]] as const) await type(field(label), value);
    await press("Memory");
    await click(box("S2 compression"));
    await press("Create object store");
    expect(create.mock.calls[0]![0]).toEqual({ connId: "c1", config: { bucket: "files", description: "docs", ttlMs: 30 * 86_400_000, maxBytes: 1024 ** 3, storage: "memory", replicas: 3, compression: true } });
  });

  test("an edit sends its change; nothing changed sends nothing", async () => {
    const { update } = await mount(STORE);
    await press("Save");
    expect(update).not.toHaveBeenCalled();
    await type(field("Description"), "docs");
    await press("Save");
    expect(update.mock.calls[0]![0]).toEqual({ connId: "c1", config: { bucket: "files", description: "docs", ttlMs: null, maxBytes: null, storage: "file", replicas: 1, compression: false } });
  });

  test("changed by someone else while open: Save warns and sends nothing, a second Save overwrites", async () => {
    const { update, info } = await mount(STORE);
    await type(field("Description"), "typed");
    // Values that move are no change.
    info.mockResolvedValue({ ...STORE, bytes: 999, maxBytes: 1024 });
    await press("Save");
    await settle();
    expect(update).not.toHaveBeenCalled();
    expect(byText("The object store changed meanwhile")).not.toBeNull();
    expect(field("Description").value).toBe("typed");
    expect(await axeViolations()).toEqual([]);
    await press("Save");
    await settle();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]![0]).toMatchObject({ config: { description: "typed", maxBytes: null } });
  });

  test("Reload takes the live values; counts that moved are no change", async () => {
    const { update, info } = await mount(STORE);
    await type(field("Description"), "typed");
    info.mockResolvedValue({ ...STORE, maxBytes: 1024 });
    await press("Save");
    await settle();
    await press("Reload");
    expect(byText("The object store changed meanwhile")).toBeNull();
    expect(field("Description").value).toBe("");
    expect(field("Max bytes").value).toBe("1 KiB");
    await type(field("Description"), "again");
    info.mockResolvedValue({ ...STORE, bytes: 999, maxBytes: 1024 });
    await press("Save");
    await settle();
    expect(update).toHaveBeenCalledTimes(1);
  });

  test("the tab's own refresh warns too, before Save", async () => {
    const { live } = await showLive(STORE, (b, close) => <ObjectStoreSheet open onOpenChange={close} profileName="edge" connId="c1" client={{} as MightyClient} onCreated={noop} edit={b} />);
    await live({ ...STORE, bytes: 999 });
    expect(byText("The object store changed meanwhile")).toBeNull();
    await live({ ...STORE, maxBytes: 1024 });
    expect(byText("The object store changed meanwhile")).not.toBeNull();
  });
});
