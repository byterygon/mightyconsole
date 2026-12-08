import { describe, expect, test } from "vitest";
import type { ProfileRecord } from "@/profiles/record";
import { kafkaTool } from ".";
import { profile, validateHostPort, validateTopicName } from "./profile";
import { EMPTY_TOPIC, topicErrors } from "./TopicSheet";
import { underReplicated } from "./TopicTab";
import { connected, released } from "./tree-data";

const record = (fields: Record<string, unknown>, secrets: Record<string, unknown> = {}, storedSecrets: string[] = []): ProfileRecord =>
  ({ id: "p1", tool: "kafka", name: "lab", fields: { ...profile.defaults().fields, ...fields }, secrets, extras: {}, storedSecrets }) as unknown as ProfileRecord;

describe("the Kafka profile", () => {
  test("the defaults are valid: one local PLAINTEXT broker", () => {
    expect(profile.validate(record({}))).toEqual({});
  });

  test("bootstrap servers and the address map are host:port", () => {
    expect(validateHostPort("kafka-0.lab:9092")).toBeNull();
    expect(validateHostPort("[::1]:9093")).toBeNull();
    for (const bad of ["kafka", "kafka:0", "kafka:70000", "http://kafka:9092"]) expect(validateHostPort(bad), bad).not.toBeNull();
    expect(Object.keys(profile.validate(record({ bootstrapServers: ["ok:9092", "nope"] })))).toEqual(["bootstrapServers"]);
    expect(Object.keys(profile.validate(record({ addressMap: { "kafka:9092": "localhost" } })))).toEqual(["addressMap"]);
  });

  test("SASL needs a user name and a password, typed now or stored", () => {
    const sasl = { security: "SASL_SSL", sasl: { mechanism: "SCRAM-SHA-512", username: "" } };
    expect(Object.keys(profile.validate(record(sasl))).sort()).toEqual(["sasl.username", "saslPassword"]);
    const named = { ...sasl, sasl: { mechanism: "SCRAM-SHA-512", username: "app" } };
    expect(profile.validate(record(named, { saslPassword: "pw" }))).toEqual({});
    expect(profile.validate(record(named, {}, ["saslPassword"]))).toEqual({});
  });

  test("with TLS, a client certificate and its key come together; PLAINTEXT ignores both", () => {
    const tls = { security: "SSL", tls: { clientCertPem: "-----BEGIN CERTIFICATE-----" } };
    expect(Object.keys(profile.validate(record(tls)))).toEqual(["tls"]);
    expect(profile.validate(record(tls, { clientKeyPem: "k" }))).toEqual({});
    expect(profile.validate(record({ ...tls, security: "PLAINTEXT" }))).toEqual({});
  });
});

describe("Create topic", () => {
  test("Kafka's topic names", () => {
    for (const ok of ["orders", "orders.created", "a_b-c"]) expect(validateTopicName(ok), ok).toBeNull();
    for (const bad of ["", ".", "..", "has space", "é", "x".repeat(250)]) expect(validateTopicName(bad), bad).not.toBeNull();
  });

  test("partitions and replication factor are whole numbers from 1; every config has a name", () => {
    expect(topicErrors({ ...EMPTY_TOPIC, name: "t" })).toEqual({});
    const bad = topicErrors({ name: "t", partitions: "0", replicationFactor: "1.5", configs: [{ key: " ", value: "x" }] });
    expect(Object.keys(bad).sort()).toEqual(["configs", "partitions", "replicationFactor"]);
  });
});

test("a partition is under-replicated when its ISR is smaller than its replicas", () => {
  expect(underReplicated({ replicas: [1, 2, 3], isr: [1, 2, 3] })).toBe(false);
  expect(underReplicated({ replicas: [1, 2, 3], isr: [1] })).toBe(true);
});

test("the tree follows a topic tab under Topics, or under Internal for an internal topic", () => {
  const p = record({});
  expect(kafkaTool.nodeOfTab({ kind: "kafka.cluster", params: {} }, p)).toEqual(["p1/brokers"]);
  expect(kafkaTool.nodeOfTab({ kind: "kafka.topic", params: { topic: "orders" } }, p)).toEqual(["p1/topics", "p1/topics/orders"]);
  connected("p1", { connId: "c1", clusterId: "x", controllerId: 1, brokers: [], schemaIssues: [] });
  // tree-data fills the topics on load; an internal one moves under Internal.
  kafkaTool.sidebarData!.load({ profile: p, connId: "c1", client: { kafka: { topics: { list: async () => [{ name: "__consumer_offsets", partitions: 50, replicationFactor: 1, internal: true }] } } } as never });
  return new Promise<void>((done) =>
    setTimeout(() => {
      expect(kafkaTool.nodeOfTab({ kind: "kafka.topic", params: { topic: "__consumer_offsets" } }, p)).toEqual(["p1/topics", "p1/internal", "p1/topics/__consumer_offsets"]);
      released("c1");
      done();
    }),
  );
});
