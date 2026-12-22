// The NATS tool in Vietnamese and in the pseudo-language (DOC-26 §3.12, TSK-180). The tests have no
// English fallback, so a missing message throws in the Vietnamese render. The pseudo-language
// render has every message in ⟦ ⟧: letters left outside that are not fixture data or NATS's own
// values are a hard-coded string.
import { inThreadArrowDecoder } from "@byterygon/ambidex/arrow-decoder";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { ServicesContext, type MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { ProgressBus } from "@/app/progress";
import { loadPersisted, StoreProvider } from "@/app/store";
import type { MessageRecord, NatsConsumerInfo, NatsServerInfoOutput, NatsStreamInfo } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { MemoryStorage } from "@/profiles/storage";
import { natsTool } from "@/tools/nats";
import { ConnectionForm } from "@/tools/nats/ConnectionForm";
import { ConsumerSheet } from "@/tools/nats/ConsumerSheet";
import { ConsumerTab } from "@/tools/nats/ConsumerTab";
import { formatDuration, formatSize } from "@/tools/nats/format";
import { KvBucketsTab } from "@/tools/nats/KvBuckets";
import { KvTab } from "@/tools/nats/KvTab";
import { ObjectBucketsTab } from "@/tools/nats/ObjectBuckets";
import { ObjectTab } from "@/tools/nats/ObjectTab";
import { PublishTab } from "@/tools/nats/PublishTab";
import { ServerTab } from "@/tools/nats/ServerTab";
import { ServicesTab } from "@/tools/nats/ServicesTab";
import { StreamSheet } from "@/tools/nats/StreamSheet";
import { StreamTab } from "@/tools/nats/StreamTab";
import { StreamsTab } from "@/tools/nats/StreamsTab";
import { SubscribeTab } from "@/tools/nats/SubscribeTab";
import { profile as schema } from "@/tools/nats/profile";
import type { TabProps } from "@/tools/types";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";
import { axeViolations, cleanup, render, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);
// "Now" stays two weeks after the fixtures, so the relative times read the same ("2 wk. ago")
// whatever the day the tests run. Only Date is faked; timers stay real.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now / 1000 + 14 * 86_400_000);
});
afterAll(() => vi.useRealTimers());

const record = (): ProfileRecord => ({ id: "01N", tool: "nats", version: 1, name: "lab", createdAt: "x", updatedAt: "x", ...schema.defaults() });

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
    updateProfile: vi.fn(async () => {}),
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

/** A fixed instant (microseconds, November 2026): a month's name on screen does not change with the day the test runs. */
const now = 1_794_000_000_000_000;
const STREAM: NatsStreamInfo = {
  config: { name: "ORDERS", subjects: ["orders.>"], storage: "file", retention: "limits", discard: "old", discardNewPerSubject: false, maxBytes: 1024 ** 3, replicas: 3, duplicateWindowMs: 120_000, allowDirect: true, allowRollup: false, denyDelete: false, denyPurge: false, allowMessageTtl: false, allowCounter: false, allowSchedules: false, allowAtomic: false, allowBatched: false, compression: "s2", sealed: false, sources: [] },
  createdUs: now,
  state: { messages: 1_284_507, bytes: 1024, firstSequence: 1_002_113, firstUs: now, lastSequence: 2_286_619, lastUs: now, consumers: 1, subjects: 1, deleted: 2 },
  cluster: { name: "eu", leader: "nats-2", replicas: [{ name: "nats-1", current: true, offline: false, lag: 3, activeMs: 10 }] },
  sources: [],
  subjectCounts: [{ subject: "orders.created", messages: 512 }],
};
const CONSUMER: NatsConsumerInfo = {
  stream: "ORDERS",
  name: "billing",
  createdUs: now - 3 * 86_400_000_000,
  config: { name: "billing", durable: true, filterSubjects: ["orders.paid"], deliver: "all", ackPolicy: "explicit", ackWaitMs: 30_000, maxDeliver: 5, replay: "instant", headersOnly: false },
  delivered: { consumer: 12, stream: 2_281_807 },
  ackFloor: { consumer: 11, stream: 2_281_770 },
  numPending: 4812,
  numAckPending: 37,
  numRedelivered: 5,
  numWaiting: 2,
  pushBound: false,
  paused: true,
};
const SERVER: NatsServerInfoOutput = {
  server: { serverId: "NCQ4XKZ", serverName: "nats-2", version: "2.12.1", go: "go1.24", host: "0.0.0.0", port: 4222, maxPayload: 1_048_576, proto: 1, clientId: 1182, clientIp: "127.0.0.1", connectUrls: ["nats-1:4222"], headers: true, authRequired: true, tlsRequired: false, jetstream: true, lameDuckMode: false, cluster: "eu" },
  rttMs: 0.6,
  connection: { name: "mightyconsole", servers: ["nats://127.0.0.1:4222"], tls: true, auth: "nkey", state: "connected", inMessages: 10, outMessages: 4, inBytes: 2048, outBytes: 512, connects: 1 },
  jetstream: { memory: 120 * 1024 * 1024, storage: 1900 * 1024 * 1024, streams: 3, consumers: 7, limits: { maxStorage: 10 * 1024 * 1024 * 1024, maxStreams: 50 }, apiTotal: 18204, apiErrors: 2, apiLevel: 4 },
};
const entry = (rev: number): MessageRecord => ({ source: "config", subject: "feature.checkout", sequence: String(rev), timestampUs: now, timestampKind: "stored", operation: "put", payloadRaw: btoa("hello"), payloadSize: 5, payloadTruncated: false, payloadText: "hello", payloadCodec: "utf8" });
const BUCKET = { bucket: "config", values: 7, bytes: 546, history: 5, storage: "file" as const, replicas: 1, compression: false, createdUs: now };
const STORE = { bucket: "files", bytes: 546, storage: "file" as const, replicas: 1, compression: false, sealed: false, createdUs: now };
const OBJECT = { bucket: "files", name: "readme.txt", size: 32, chunks: 1, modifiedUs: now, headers: [], metadata: {}, nuid: "N1" };
const SERVICE = { name: "echo", id: "x1", version: "1.0.0", metadata: {}, endpoints: [{ name: "echo", subject: "lab.echo", metadata: {} }] };

const CLIENT = {
  nats: {
    monitor: { watch: () => ({ chunks: async function* () {}, result: new Promise<never>(() => undefined), cancel: () => undefined }), control: async () => ({}) },
    server: { info: async () => SERVER },
    js: {
      streams: { list: async () => [{ name: "ORDERS", subjects: ["orders.>"], messages: 1051, bytes: 1_700_000, consumers: 1, createdUs: now, storage: "file", retention: "limits", sealed: false }], info: async () => STREAM },
      consumers: { list: async () => [CONSUMER], info: async () => CONSUMER },
    },
    kv: {
      buckets: { list: async () => [BUCKET], info: async () => BUCKET },
      keys: async () => ({ keys: [{ key: "feature.checkout", revision: 42, operation: "put", createdUs: now, size: 5, preview: "hello" }], truncated: false }),
      history: async () => [entry(41), entry(42)],
    },
    obj: { buckets: { list: async () => [STORE], info: async () => STORE }, list: async () => ({ objects: [OBJECT], truncated: false }) },
    services: { discover: async () => [SERVICE], stats: async () => [], ping: async () => [] },
  },
  messaging: { filter: { check: async () => ({ ok: true, errors: [] }) } },
};

const noop = () => {};
/** Each screen and what shows once its data is in. */
const SCREENS: [string, () => ReactNode, string][] = [
  ["Server", () => <ServerTab {...props(CLIENT, "nats.server")} />, "dl"],
  ["Streams", () => <StreamsTab {...props(CLIENT, "nats.streams")} />, "table"],
  ["a stream", () => <StreamTab {...props(CLIENT, "nats.stream", { stream: "ORDERS" })} />, "[role=tablist]"],
  ["a stream's Configuration", () => <StreamTab {...props(CLIENT, "nats.stream", { stream: "ORDERS", view: "config" })} />, "dl"],
  ["a consumer", () => <ConsumerTab {...props(CLIENT, "nats.consumer", { stream: "ORDERS", consumer: "billing" })} />, "dl"],
  ["the KV buckets", () => <KvBucketsTab {...props(CLIENT, "nats.kvs")} />, "table"],
  ["a KV bucket", () => <KvTab {...props(CLIENT, "nats.kv", { bucket: "config" })} />, "aside [role=tablist]"],
  ["the object stores", () => <ObjectBucketsTab {...props(CLIENT, "nats.objects")} />, "table"],
  ["an object store", () => <ObjectTab {...props(CLIENT, "nats.object", { bucket: "files" })} />, "aside dl"],
  ["an object store's Watch", () => <ObjectTab {...props(CLIENT, "nats.object", { bucket: "files", view: "watch" })} />, '[data-slot="message-viewer"]'],
  ["Services", () => <ServicesTab {...props(CLIENT, "nats.services")} />, "table"],
  ["Subscribe", () => <SubscribeTab {...props(CLIENT, "nats.subscribe", { subjects: ["orders.>"] })} />, '[data-slot="message-viewer"]'],
  ["Publish", () => <PublishTab {...props(CLIENT, "nats.publish", { mode: "request" })} />, '[data-slot="composer"]'],
  ["the connection form", () => <ConnectionForm fields={{ ...schema.defaults().fields, auth: "userPassword", tls: { enabled: true } }} secrets={{}} storedSecrets={new Set()} errors={{}} onFields={noop} onSecrets={noop} />, "input"],
  ["the new stream sheet", () => <StreamSheet open onOpenChange={noop} profileName="lab" connId="conn-1" client={CLIENT as unknown as MightyClient} onSaved={noop} />, "#stream-form"],
  ["the edit consumer sheet", () => <ConsumerSheet open onOpenChange={noop} stream="ORDERS" profileName="lab" connId="conn-1" client={CLIENT as unknown as MightyClient} consumer={{ ...CONSUMER, config: { ...CONSUMER.config, ackWaitMs: 1000, backoffMs: [1000, 10_000], metadata: { team: "payments", "_nats.ver": "2.12.15" } } }} />, "#consumer-form"],
  ["the new consumer sheet", () => <ConsumerSheet open onOpenChange={noop} stream="ORDERS" profileName="lab" connId="conn-1" client={CLIENT as unknown as MightyClient} onCreated={noop} />, "#consumer-form"],
];

/** The fixtures' own names and values, NATS's words as its server sends them, and examples in empty fields. */
const NATS_DATA = [
  // The fixtures' names and values.
  "lab", "lab.echo", "ORDERS", "billing", "team", "payments", "_nats.ver", "2.12.15", "orders.paid", "config", "files", "readme.txt", "feature.checkout", "orders.created", "orders.eu.created", "x1", "N1", "NCQ4XKZ", "nats-1", "nats-2", "eu", "go1.24", "mightyconsole", "nats", "connected", "nkey",
  // NATS's words as the server sends them (the glossary keeps them), and its protocol names.
  "NATS", "TLS", "TTL", "KV", "NUID", "ID", "PING", "S2", "file", "limits", "old", "all", "pull", "durable", "instant", "put",
  // Units, durations as NATS writes them, the English month of a pseudo (en) date.
  "B", "KiB", "MiB", "GiB", "m", "s", "Nov", "ago", "wk",
  // Examples of machine values in empty fields.
  "INBOX", "JS.API", "BEGIN", "CERTIFICATE-----",
  // Base UI's hidden measuring span.
  "x",
  // packages/ui's own words (TSK-175): the sheet's Close, the tab list's "More tabs", a code block's copy.
  "Close", "More", "tabs", "Copy", "code",
  // The codec menu of messaging/schemas (TSK-179).
  "Auto", "mappings",
];

describe("NATS in Vietnamese", () => {
  test.each(SCREENS)("%s renders with every message, and passes axe", async (_name, screen, ready) => {
    await useLanguage("vi");
    await mount(screen());
    await waitFor(() => document.querySelector(ready) !== null, ready);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("the tree, the tab titles and the formats follow the language", async () => {
    await useLanguage("vi");
    expect(natsTool.tabKinds["nats.server"]!.renderTitle!({}, "lab")).toBe("Máy chủ");
    expect(natsTool.tabKinds["nats.subscribe"]!.renderTitle!({ subjects: ["orders.>"] }, "lab")).toBe("Đăng ký orders.>");
    expect(natsTool.sidebarTree({ profile: record(), connId: "conn-1" })[0]!.label).toBe("Giám sát");
    expect(natsTool.sidebarTree({ profile: record(), connId: "conn-1" })[1]!.label).toBe("Máy chủ");
    expect(natsTool.actions[0]!.label).toBe("Đăng ký subject");
    expect(formatSize(1536)).toBe("1,5 KiB");
    expect(formatDuration(90_000)).toBe("1 phút 30 giây");
  });

  test("English is unchanged", async () => {
    await useLanguage("en");
    expect(formatSize(1536)).toBe("1.5 KiB");
    expect(formatDuration(90_000)).toBe("1 min 30 s");
  });
});

describe("NATS in the pseudo-language", () => {
  test.each(SCREENS)("%s has no text outside a message", async (_name, screen, ready) => {
    await useLanguage("pseudo");
    await mount(screen());
    await waitFor(() => document.querySelector(ready) !== null, ready);
    expect(leftovers(document.body, [...DATA, ...NOT_YET, ...NATS_DATA])).toEqual([]);
  });
});
