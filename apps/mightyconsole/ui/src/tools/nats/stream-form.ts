// The stream form's model (§6.3 "Stream form", mockup frame nats-stream-form): a draft of text
// fields as typed, the configuration it makes, and the fields the server cannot change once the
// stream exists. Sizes take binary units ("1 GiB", "512 MiB", "1048576"); durations the servers'
// text ("24h", "2m", "90s"); empty is "no limit" (or the server's default).
import { ackPendingOf, ackPendingText, wrongAckPending } from "./ack-pending";
import { formatDurationText, parseDuration } from "@/app/duration";
import type { NatsCompression, NatsDiscard, NatsRetention, NatsStorage, NatsStreamConfig, NatsStreamInfo } from "@/gen/api";
import { validatePattern } from "./profile";
import { i18n } from "@/i18n/i18n";

export interface StreamDraft {
  name: string;
  description: string;
  subjects: string[];
  storage: NatsStorage;
  retention: NatsRetention;
  discard: NatsDiscard;
  discardNewPerSubject: boolean;
  maxMessages: string;
  maxBytes: string;
  maxAge: string;
  maxMessageSize: string;
  maxMessagesPerSubject: string;
  maxConsumers: string;
  replicas: string;
  duplicateWindow: string;
  allowDirect: boolean;
  allowRollup: boolean;
  denyDelete: boolean;
  denyPurge: boolean;
  /** Message TTL (NATS 2.11): the server refuses to turn it off once on. */
  allowMessageTtl: boolean;
  /** How long a delete marker stays when a TTL removes a subject's last message; empty: none. */
  subjectDeleteMarkerTtl: string;
  /** The NATS 2.12 and 2.14 switches (DOC-21 §6.8): counters only at create, schedules one way. */
  allowCounter: boolean;
  allowSchedules: boolean;
  allowAtomic: boolean;
  allowBatched: boolean;
  compression: NatsCompression;
  /** Labels a person sets; the server's own `_nats.*` ones are never in it. */
  metadata: { key: string; value: string }[];
  transformSource: string;
  transformDestination: string;
  republishSource: string;
  republishDestination: string;
  republishHeadersOnly: boolean;
  placementCluster: string;
  placementTags: string[];
  consumerInactiveThreshold: string;
  consumerMaxAckPending: string;
  firstSequence: string;
}

/** The duplicate window NATS gives a stream made without one. */
export const DEFAULT_WINDOW_MS = 120_000;

export type StreamField = keyof StreamDraft;

/** Fixed once the stream exists (nats-server refuses to change them). */
export const FIXED_AFTER_CREATE: readonly StreamField[] = ["name", "storage", "retention", "firstSequence", "allowCounter"];

/** Metadata keys the server writes itself: shown, never sent. */
export const SERVER_LABEL = /^_nats\./;

export const EMPTY_STREAM: StreamDraft = {
  name: "",
  description: "",
  subjects: [],
  storage: "file",
  retention: "limits",
  discard: "old",
  discardNewPerSubject: false,
  maxMessages: "",
  maxBytes: "",
  maxAge: "",
  maxMessageSize: "",
  maxMessagesPerSubject: "",
  maxConsumers: "",
  replicas: "1",
  duplicateWindow: "",
  allowDirect: true,
  allowRollup: false,
  denyDelete: false,
  denyPurge: false,
  allowMessageTtl: false,
  subjectDeleteMarkerTtl: "",
  allowCounter: false,
  allowSchedules: false,
  allowAtomic: false,
  allowBatched: false,
  compression: "none",
  metadata: [],
  transformSource: "",
  transformDestination: "",
  republishSource: "",
  republishDestination: "",
  republishHeadersOnly: false,
  placementCluster: "",
  placementTags: [],
  consumerInactiveThreshold: "",
  consumerMaxAckPending: "",
  firstSequence: "",
};

const UNITS: Record<string, number> = { b: 1, k: 1024, kb: 1024, kib: 1024, m: 1024 ** 2, mb: 1024 ** 2, mib: 1024 ** 2, g: 1024 ** 3, gb: 1024 ** 3, gib: 1024 ** 3, t: 1024 ** 4, tb: 1024 ** 4, tib: 1024 ** 4 };

/** Bytes from "1 GiB", "512MiB", "1.5 g" or "1048576"; null when empty, NaN when not a size. */
export function parseSize(text: string): number | null {
  const t = text.trim().replace(/[,_]/g, "");
  if (t === "") return null;
  const m = /^(\d+(?:\.\d+)?)\s*([a-zA-Z]*)$/.exec(t);
  if (!m) return Number.NaN;
  const unit = UNITS[(m[2] || "b").toLowerCase()];
  if (unit === undefined) return Number.NaN;
  return Math.round(Number(m[1]) * unit);
}

/** A whole number from "5,000,000" or "5 000 000"; null when empty, NaN when not one. */
export function parseCount(text: string): number | null {
  const t = text.trim().replace(/[,_\s]/g, "");
  if (t === "") return null;
  return /^\d+$/.test(t) ? Number(t) : Number.NaN;
}

const count = (n: number | undefined) => (n === undefined ? "" : String(n));
/** A size the form can read back exactly: the largest binary unit that divides it, else bytes. */
export function exactSize(n: number): string {
  for (const [unit, f] of [["TiB", 1024 ** 4], ["GiB", 1024 ** 3], ["MiB", 1024 ** 2], ["KiB", 1024]] as const) {
    if (n >= f && n % f === 0) return `${n / f} ${unit}`;
  }
  return String(n);
}
export const sizeText = (n: number | undefined) => (n === undefined ? "" : exactSize(n));
export const durationText = (ms: number | undefined) => (ms === undefined ? "" : formatDurationText(ms));

/** The form's text for a stream's configuration. */
export function draftOf(c: NatsStreamConfig): StreamDraft {
  return {
    name: c.name,
    description: c.description ?? "",
    subjects: [...c.subjects],
    storage: c.storage,
    retention: c.retention,
    discard: c.discard,
    discardNewPerSubject: c.discardNewPerSubject,
    maxMessages: count(c.maxMessages),
    maxBytes: sizeText(c.maxBytes),
    maxAge: durationText(c.maxAgeMs),
    maxMessageSize: sizeText(c.maxMessageSize),
    maxMessagesPerSubject: count(c.maxMessagesPerSubject),
    maxConsumers: count(c.maxConsumers),
    replicas: String(c.replicas),
    duplicateWindow: durationText(c.duplicateWindowMs),
    allowDirect: c.allowDirect,
    allowRollup: c.allowRollup,
    denyDelete: c.denyDelete,
    denyPurge: c.denyPurge,
    allowMessageTtl: c.allowMessageTtl,
    subjectDeleteMarkerTtl: durationText(c.subjectDeleteMarkerTtlMs),
    allowCounter: c.allowCounter,
    allowSchedules: c.allowSchedules,
    allowAtomic: c.allowAtomic,
    allowBatched: c.allowBatched,
    compression: c.compression,
    metadata: Object.entries(c.metadata ?? {})
      .filter(([key]) => !SERVER_LABEL.test(key))
      .map(([key, value]) => ({ key, value: value ?? "" })),
    transformSource: c.subjectTransform?.source ?? "",
    transformDestination: c.subjectTransform?.destination ?? "",
    republishSource: c.republish?.source ?? "",
    republishDestination: c.republish?.destination ?? "",
    republishHeadersOnly: c.republish?.headersOnly ?? false,
    placementCluster: c.placement?.cluster ?? "",
    placementTags: [...(c.placement?.tags ?? [])],
    consumerInactiveThreshold: durationText(c.consumerInactiveThresholdMs),
    consumerMaxAckPending: ackPendingText(c.consumerMaxAckPending),
    firstSequence: count(c.firstSequence),
  };
}

const NAME = /^[^\s.*>/\\]+$/;

/** What the form says is wrong, by field; empty when it can be sent. */
export function streamErrors(d: StreamDraft): Partial<Record<StreamField, string>> {
  const out: Partial<Record<StreamField, string>> = {};
  if (d.name.trim() === "") out.name = i18n.t(($) => $.invalid.streamNameRequired, { ns: "nats" });
  else if (!NAME.test(d.name.trim())) out.name = i18n.t(($) => $.invalid.nameCharacters, { ns: "nats" });
  if (d.subjects.length === 0) out.subjects = i18n.t(($) => $.invalid.oneSubject, { ns: "nats" });
  else {
    const bad = d.subjects.map((s) => [s, validatePattern(s)] as const).find(([, p]) => p);
    if (bad) out.subjects = `${bad[0]}: ${bad[1]}`;
  }
  for (const f of ["maxMessages", "maxMessagesPerSubject", "maxConsumers", "firstSequence"] as const) {
    const n = parseCount(d[f]);
    if (n !== null && (Number.isNaN(n) || n <= 0)) out[f] = i18n.t(($) => $.invalid.countOrNoLimit, { ns: "nats" });
  }
  if (wrongAckPending(d.consumerMaxAckPending)) out.consumerMaxAckPending = i18n.t(($) => $.invalid.countOrDefault, { ns: "nats" });
  for (const f of ["maxBytes", "maxMessageSize"] as const) {
    const n = parseSize(d[f]);
    if (n !== null && (Number.isNaN(n) || n <= 0)) out[f] = i18n.t(($) => $.invalid.sizeOrNoLimit, { ns: "nats" });
  }
  for (const f of ["maxAge", "duplicateWindow", "consumerInactiveThreshold"] as const) {
    const ms = parseDuration(d[f]);
    if (ms === "invalid" || ms === 0) out[f] = i18n.t(($) => $.invalid.durationOrEmpty, { ns: "nats" });
  }
  if (d.allowMessageTtl) {
    const marker = parseDuration(d.subjectDeleteMarkerTtl);
    if (marker === "invalid" || marker === 0 || (marker !== null && marker < 1000)) out.subjectDeleteMarkerTtl = i18n.t(($) => $.invalid.markerTtl, { ns: "nats" });
  }
  const keys = d.metadata.map((r) => r.key.trim()).filter((k, i) => k !== "" || d.metadata[i]!.value !== "");
  const twice = keys.find((k, i) => keys.indexOf(k) !== i);
  if (keys.some((k) => k === "" || SERVER_LABEL.test(k))) out.metadata = i18n.t(($) => $.invalid.labelName, { ns: "nats" });
  else if (twice !== undefined) out.metadata = i18n.t(($) => $.invalid.labelTwice, { ns: "nats", name: twice });
  if (d.transformSource.trim() !== "" && d.transformDestination.trim() === "") out.transformDestination = i18n.t(($) => $.invalid.destination, { ns: "nats" });
  if ((d.republishSource.trim() !== "" || d.republishHeadersOnly) && d.republishDestination.trim() === "") out.republishDestination = i18n.t(($) => $.invalid.destination, { ns: "nats" });
  const replicas = parseCount(d.replicas);
  if (replicas === null || Number.isNaN(replicas) || replicas < 1 || replicas > 5) out.replicas = i18n.t(($) => $.invalid.replicas, { ns: "nats" });
  return out;
}

/** The configuration the draft makes, keeping the read-only parts of `base` (an edit). */
export function configOf(d: StreamDraft, base?: NatsStreamConfig): NatsStreamConfig {
  const n = (v: number | null) => (v === null || Number.isNaN(v) ? undefined : v);
  const ms = (t: string) => {
    const v = parseDuration(t);
    return v === null || v === "invalid" ? undefined : v;
  };
  const out: NatsStreamConfig = {
    name: d.name.trim(),
    subjects: d.subjects,
    storage: d.storage,
    retention: d.retention,
    discard: d.discard,
    discardNewPerSubject: d.discard === "new" && d.discardNewPerSubject,
    replicas: n(parseCount(d.replicas)) ?? 1,
    allowDirect: d.allowDirect,
    allowRollup: d.allowRollup,
    denyDelete: d.denyDelete,
    denyPurge: d.denyPurge,
    allowMessageTtl: d.allowMessageTtl,
    allowCounter: d.allowCounter,
    allowSchedules: d.allowSchedules,
    allowAtomic: d.allowAtomic,
    allowBatched: d.allowBatched,
    compression: d.compression,
    sealed: base?.sealed ?? false,
    sources: base?.sources ?? [],
  };
  const set = <K extends keyof NatsStreamConfig>(k: K, v: NatsStreamConfig[K] | undefined) => {
    if (v !== undefined) out[k] = v;
  };
  set("description", d.description.trim() || undefined);
  set("maxMessages", n(parseCount(d.maxMessages)));
  set("maxBytes", n(parseSize(d.maxBytes)));
  set("maxAgeMs", ms(d.maxAge));
  set("maxMessageSize", n(parseSize(d.maxMessageSize)));
  set("maxMessagesPerSubject", n(parseCount(d.maxMessagesPerSubject)));
  set("maxConsumers", n(parseCount(d.maxConsumers)));
  set("duplicateWindowMs", ms(d.duplicateWindow));
  set("subjectDeleteMarkerTtlMs", d.allowMessageTtl ? ms(d.subjectDeleteMarkerTtl) : undefined);
  const labels = d.metadata.filter((r) => r.key.trim() !== "");
  set("metadata", labels.length > 0 ? Object.fromEntries(labels.map((r) => [r.key.trim(), r.value])) : undefined);
  const transform = { source: d.transformSource.trim(), destination: d.transformDestination.trim() };
  set("subjectTransform", transform.destination ? transform : undefined);
  const republish = { source: d.republishSource.trim(), destination: d.republishDestination.trim(), headersOnly: d.republishHeadersOnly };
  set("republish", republish.destination ? republish : undefined);
  const cluster = d.placementCluster.trim();
  set("placement", cluster || d.placementTags.length > 0 ? { ...(cluster ? { cluster } : {}), tags: d.placementTags } : undefined);
  set("consumerInactiveThresholdMs", ms(d.consumerInactiveThreshold));
  set("consumerMaxAckPending", ackPendingOf(d.consumerMaxAckPending));
  set("firstSequence", n(parseCount(d.firstSequence)));
  set("mirror", base?.mirror);
  return out;
}

/** The server's field names (`maxAgeMs`) as the form's (`maxAge`). */
export function draftField(server: string | undefined): StreamField | null {
  if (!server) return null;
  const map: Record<string, StreamField> = { maxAgeMs: "maxAge", duplicateWindowMs: "duplicateWindow", subjectDeleteMarkerTtlMs: "subjectDeleteMarkerTtl", subjectTransform: "transformDestination", republish: "republishDestination", placement: "placementCluster", consumerInactiveThresholdMs: "consumerInactiveThreshold" };
  const f = map[server] ?? server;
  return f in EMPTY_STREAM ? (f as StreamField) : null;
}

/** Why a stream cannot be edited or purged here, or null (spec §6.3: sealed and mirror streams). */
export function readOnlyReason(c: NatsStreamConfig): { edit: string | null; purge: string | null } {
  if (c.sealed) return { edit: i18n.t(($) => $.readOnly.sealedEdit, { ns: "nats" }), purge: i18n.t(($) => $.readOnly.sealedPurge, { ns: "nats" }) };
  if (c.mirror) return { edit: i18n.t(($) => $.readOnly.mirrorEdit, { ns: "nats", name: c.mirror.name }), purge: i18n.t(($) => $.readOnly.mirrorPurge, { ns: "nats", name: c.mirror.name }) };
  return { edit: null, purge: c.denyPurge ? i18n.t(($) => $.readOnly.denyPurge, { ns: "nats" }) : null };
}

/** Why one message cannot be deleted from this stream, or `null` (DOC-21 OQ 143: a mirror is off by choice). */
export function deleteMessageReason(c: NatsStreamConfig): string | null {
  if (c.sealed) return i18n.t(($) => $.readOnly.sealedDelete, { ns: "nats" });
  if (c.denyDelete) return i18n.t(($) => $.readOnly.denyDelete, { ns: "nats" });
  if (c.mirror) return i18n.t(($) => $.readOnly.mirrorDelete, { ns: "nats", name: c.mirror.name });
  return null;
}

/** The NATS 2.12 and 2.14 switches that are on, by name (the Publishing line of the form and of Configuration); null when none is. */
export function publishingLine(c: Pick<NatsStreamConfig, "allowCounter" | "allowSchedules" | "allowAtomic" | "allowBatched">): string | null {
  const on = [
    c.allowCounter && i18n.t(($) => $.streamForm.allowCounter, { ns: "nats" }),
    c.allowSchedules && i18n.t(($) => $.streamForm.allowSchedules, { ns: "nats" }),
    c.allowAtomic && i18n.t(($) => $.streamForm.allowAtomic, { ns: "nats" }),
    c.allowBatched && i18n.t(($) => $.streamForm.allowBatched, { ns: "nats" }),
  ].filter(Boolean);
  return on.length > 0 ? on.join(" · ") : null;
}

/** Retention as the NATS CLI writes it. */
export const retentionName = (retention: string) => (retention === "workQueue" ? i18n.t(($) => $.term.workQueue, { ns: "nats" }) : retention);

/** What Discard does at a limit, in one sentence. */
export function discardLine(info: NatsStreamInfo): string {
  const c = info.config;
  if (c.retention === "workQueue") return i18n.t(($) => $.discardLine.workQueue, { ns: "nats" });
  if (c.retention === "interest") return i18n.t(($) => $.discardLine.interest, { ns: "nats" });
  if (c.maxBytes === undefined && c.maxMessages === undefined && c.maxAgeMs === undefined && c.maxMessagesPerSubject === undefined) return i18n.t(($) => $.discardLine.noLimits, { ns: "nats" });
  return c.discard === "old" ? i18n.t(($) => $.discardLine.old, { ns: "nats" }) : i18n.t(($) => $.discardLine.new, { ns: "nats" });
}
