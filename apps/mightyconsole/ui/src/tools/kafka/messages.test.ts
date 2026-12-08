import { describe, expect, test } from "vitest";
import { browserKey, serverSecrets } from "@/profiles/server";
import { type ConsumeDraft, consumeRequest, defaultDraft } from "./TopicMessages";
import { topicPlace } from "./SchemasTab";
import { type ProduceTarget, produceTarget } from "./ProduceTab";
import { type ResetDraft, resetInput } from "./ResetDialog";
import { parseReferences } from "./SubjectTab";
import type { MessageRow } from "@/messaging/arrow";

const draft = (patch: Partial<ConsumeDraft> = {}): ConsumeDraft => ({ ...defaultDraft({ fields: {} }), ...patch });

describe("a topic's consume bar", () => {
  test("starts from the profile's defaults: the last 500, to the end at the start", () => {
    expect(consumeRequest(draft())).toEqual({ start: { from: "latestN", n: 500 }, end: null, follow: false, partitions: null, limit: null });
    expect(defaultDraft({ fields: { consume: { limit: 50, start: "earliest" } } })).toMatchObject({ from: "earliest", n: "50" });
  });

  test("every start, partitions and an end become the request", () => {
    expect(consumeRequest(draft({ from: "earliest", partitions: "2, 0 2", end: "follow" }))).toMatchObject({ start: { from: "earliest" }, partitions: [0, 2], follow: true });
    expect(consumeRequest(draft({ from: "offset", offset: "1,200", end: "offset", endOffset: "1300", limit: "50" }))).toMatchObject({ start: { from: "offset", offset: 1200 }, end: { offset: 1300 }, limit: 50 });
    // The offsets name the partitions read: the partitions field is left out.
    expect(consumeRequest(draft({ from: "offsets", offsets: "0:120, 2:57", partitions: "1" }))).toMatchObject({ start: { from: "offsets", offsets: [{ partition: 0, offset: 120 }, { partition: 2, offset: 57 }] }, partitions: null });
    const at = Date.parse("2026-12-08T10:00:00");
    expect(consumeRequest(draft({ from: "time", time: "2026-12-08T10:00:00" }))).toMatchObject({ start: { from: "time", timeUs: at * 1000 } });
  });

  test("what cannot be read says why", () => {
    for (const bad of [draft({ n: "0" }), draft({ from: "offset", offset: "-1" }), draft({ from: "offsets", offsets: "0=5" }), draft({ from: "time" }), draft({ partitions: "a" }), draft({ end: "time" }), draft({ limit: "0" })]) {
      expect(consumeRequest(bad), JSON.stringify(bad)).toHaveProperty("error");
    }
  });
});

describe("Kafka decoding", () => {
  test("a record's place for Decode as is its topic", () => {
    expect(topicPlace({ source: "orders" } as MessageRow)).toMatchObject({ target: { kind: "topic", name: "orders" }, where: { kind: "topic", name: "orders" } });
  });

  test("the registry's secrets go to the server under the profile's field paths", () => {
    expect(serverSecrets("kafka", { registryPassword: "pw", registryToken: "tk", clientKeyPem: "key", saslPassword: "sp" })).toEqual({ "schemaRegistry.password": "pw", "schemaRegistry.token": "tk", "tls.clientKeyPem": "key", saslPassword: "sp" });
    expect(browserKey("kafka", "schemaRegistry.password")).toBe("registryPassword");
  });
});

describe("the Produce form", () => {
  const target = (patch: Partial<ProduceTarget> = {}): ProduceTarget => ({ topic: "orders", partition: "", time: "", compression: "none", tombstone: false, ...patch });
  test("an empty partition is by the key, an empty time is now", () => {
    expect(produceTarget(target())).toEqual({ partition: null, timestampUs: null });
    expect(produceTarget(target({ partition: "2", time: "2026-12-08T10:00:00" }))).toEqual({ partition: 2, timestampUs: Date.parse("2026-12-08T10:00:00") * 1000 });
  });
  test("a missing topic or a wrong partition names its field", () => {
    expect(produceTarget(target({ topic: " " }))).toMatchObject({ field: "topic" });
    expect(produceTarget(target({ partition: "-1" }))).toMatchObject({ field: "partition" });
  });
});

describe("the Reset offsets dialog", () => {
  const d = (patch: Partial<ResetDraft> = {}): ResetDraft => ({ topic: "orders", partitions: "", to: "earliest", offset: "", time: "", shiftBy: "", ...patch });
  test("each target becomes the server's input; the partitions are sorted and unique", () => {
    expect(resetInput("g", d())).toEqual({ groupId: "g", topic: "orders", partitions: null, to: "earliest", offset: null, timeUs: null, shiftBy: null });
    expect(resetInput("g", d({ to: "shiftBy", shiftBy: "-3", partitions: "2, 0 2" }))).toMatchObject({ partitions: [0, 2], shiftBy: -3 });
    expect(resetInput("g", d({ to: "offset", offset: "10" }))).toMatchObject({ offset: 10 });
  });
  test("what cannot be sent names its field", () => {
    expect(resetInput("g", d({ topic: "" }))).toMatchObject({ field: "topic" });
    expect(resetInput("g", d({ partitions: "x" }))).toMatchObject({ field: "partitions" });
    expect(resetInput("g", d({ to: "shiftBy", shiftBy: "0" }))).toMatchObject({ field: "shiftBy" });
    expect(resetInput("g", d({ to: "time" }))).toMatchObject({ field: "time" });
  });
});

describe("the Register new version form", () => {
  test("references are a JSON list of name, subject and version, or nothing", () => {
    expect(parseReferences("")).toEqual([]);
    expect(parseReferences('[{ "name": "a.proto", "subject": "a.proto", "version": 1 }]')).toEqual([{ name: "a.proto", subject: "a.proto", version: 1 }]);
    for (const bad of ["{}", "[1]", '[{ "name": "a" }]', "not json"]) expect(parseReferences(bad), bad).toHaveProperty("error");
  });
});
