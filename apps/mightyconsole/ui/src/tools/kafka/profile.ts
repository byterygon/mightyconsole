// The Kafka profile (DOC-21 §7.1): bootstrap servers, the security protocol, SASL and TLS, the
// address map for brokers that advertise addresses the server cannot dial (OQ 108 a), the client
// id and the request timeout. The server reads the same fields (`profiles/connect.rs` `kafka`);
// the SASL password and the TLS client key are secrets. The Schema Registry fields come with the
// consume batch. Pure, so the form and the tests share it.
import { badNumber, hasSecret } from "@/profiles/record";
import type { FieldErrors, ProfileSchema } from "../types";
import { i18n } from "@/i18n/i18n";

export const DEFAULT_BOOTSTRAP = "127.0.0.1:9092";
export const DEFAULT_CLIENT_ID = "mightyconsole";
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const MAX_REQUEST_TIMEOUT_MS = 300_000;

export type KafkaSecurity = "PLAINTEXT" | "SSL" | "SASL_PLAINTEXT" | "SASL_SSL";
export const SECURITIES: readonly KafkaSecurity[] = ["PLAINTEXT", "SSL", "SASL_PLAINTEXT", "SASL_SSL"];
export type SaslMechanism = "PLAIN" | "SCRAM-SHA-256" | "SCRAM-SHA-512";
export const MECHANISMS: readonly SaslMechanism[] = ["PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"];

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

export function securityOf(fields: Record<string, unknown>): KafkaSecurity {
  const s = fields["security"];
  return SECURITIES.includes(s as KafkaSecurity) ? (s as KafkaSecurity) : "PLAINTEXT";
}
export const usesSasl = (s: KafkaSecurity) => s === "SASL_PLAINTEXT" || s === "SASL_SSL";
export const usesTls = (s: KafkaSecurity) => s === "SSL" || s === "SASL_SSL";

export function saslOf(fields: Record<string, unknown>): { mechanism: SaslMechanism; username: string } {
  const sasl = record(fields["sasl"]);
  const mechanism = MECHANISMS.includes(sasl["mechanism"] as SaslMechanism) ? (sasl["mechanism"] as SaslMechanism) : "SCRAM-SHA-512";
  return { mechanism, username: text(sasl["username"]) };
}

export function tlsOf(fields: Record<string, unknown>): { caPem: string; clientCertPem: string; serverName: string } {
  const tls = record(fields["tls"]);
  return { caPem: text(tls["caPem"]), clientCertPem: text(tls["clientCertPem"]), serverName: text(tls["serverName"]) };
}

/** The bootstrap servers, trimmed, empty lines dropped; the default when none. */
export function serversOf(fields: Record<string, unknown>): string[] {
  const raw = fields["bootstrapServers"];
  const list = (Array.isArray(raw) ? raw : []).map((s) => text(s).trim()).filter((s) => s !== "");
  return list.length > 0 ? list : [DEFAULT_BOOTSTRAP];
}

/** The address map as rows: advertised `host:port` → the `host:port` the server dials. */
export function addressMapOf(fields: Record<string, unknown>): { key: string; value: string }[] {
  return Object.entries(record(fields["addressMap"])).map(([key, value]) => ({ key, value: text(value) }));
}

/** `host:port`, the host a name, IPv4 or a bracketed IPv6 address. */
export function validateHostPort(value: string): string | null {
  const match = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?):(\d{1,5})$/.exec(value.trim());
  if (!match || Number(match[3]) < 1 || Number(match[3]) > 65535) return i18n.t(($) => $.invalid.hostPort, { ns: "kafka", value: value.trim() });
  return null;
}

export const profile: ProfileSchema = {
  version: 1,
  defaults: () => ({
    fields: { bootstrapServers: [DEFAULT_BOOTSTRAP], clientId: DEFAULT_CLIENT_ID, security: "PLAINTEXT", addressMap: {}, requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS },
    secrets: {},
    extras: { schemas: [], mappings: [], templates: [], filters: [] },
  }),
  validate(rec): FieldErrors {
    const errors: FieldErrors = {};
    const servers = serversOf(rec.fields).map(validateHostPort).filter((p): p is string => p !== null);
    if (servers.length > 0) errors["bootstrapServers"] = servers[0]!;
    const security = securityOf(rec.fields);
    if (usesSasl(security)) {
      if (saslOf(rec.fields).username.trim() === "") errors["sasl.username"] = i18n.t(($) => $.invalid.userRequired, { ns: "kafka" });
      if (!hasSecret(rec, "saslPassword")) errors["saslPassword"] = i18n.t(($) => $.invalid.passwordRequired, { ns: "kafka" });
    }
    if (usesTls(security) && (tlsOf(rec.fields).clientCertPem.trim() !== "") !== hasSecret(rec, "clientKeyPem")) {
      errors["tls"] = tlsOf(rec.fields).clientCertPem.trim() === "" ? i18n.t(($) => $.invalid.keyNeedsCert, { ns: "kafka" }) : i18n.t(($) => $.invalid.certNeedsKey, { ns: "kafka" });
    }
    const map = addressMapOf(rec.fields)
      .flatMap((row) => [validateHostPort(row.key), validateHostPort(row.value)])
      .find((p) => p !== null);
    if (map) errors["addressMap"] = map;
    const timeout = rec.fields["requestTimeoutMs"];
    if (timeout !== undefined && (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > MAX_REQUEST_TIMEOUT_MS)) errors["requestTimeoutMs"] = i18n.t(($) => $.invalid.milliseconds, { ns: "kafka", max: String(MAX_REQUEST_TIMEOUT_MS) });
    return errors;
  },
  typing: (fields): FieldErrors => (badNumber(fields["requestTimeoutMs"], MAX_REQUEST_TIMEOUT_MS) ? { requestTimeoutMs: i18n.t(($) => $.invalid.milliseconds, { ns: "kafka", max: String(MAX_REQUEST_TIMEOUT_MS) }) } : {}),
  migrations: {},
};

/** A topic name Kafka takes: letters, digits, `.`, `_` and `-`, at most 249, not `.` or `..`. */
export function validateTopicName(name: string): string | null {
  const n = name.trim();
  if (n === "") return i18n.t(($) => $.invalid.topicRequired, { ns: "kafka" });
  if (n === "." || n === ".." || n.length > 249 || !/^[A-Za-z0-9._-]+$/.test(n)) return i18n.t(($) => $.invalid.topicName, { ns: "kafka" });
  return null;
}
