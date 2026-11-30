// The column set of each system's message view (Mightyconsole spec §5.1, §5.9); its words are in
// ./words.ts.

/** Which system's view: the grid shows its columns, the panes use its words. */
export type MessageSystem = "kafka" | "nats" | "jetstream" | "kv";

/** The grid's columns per system (names of the §5.1 schema); `payloadCodec` says what decoded each row. */
export const COLUMNS: Record<MessageSystem, readonly string[]> = {
  kafka: ["partition", "offset", "timestamp", "keyText", "payloadCodec", "payloadText"],
  nats: ["timestamp", "subject", "replyTo", "payloadSize", "payloadCodec", "payloadText"],
  jetstream: ["sequence", "subject", "timestamp", "payloadSize", "payloadCodec", "payloadText"],
  kv: ["subject", "sequence", "operation", "payloadCodec", "payloadText"],
};

/** The file name an export starts with ("records-2026-11-18T…jsonl"): a machine name, always English. */
export const EXPORT_STEMS: Record<MessageSystem, string> = { kafka: "records", nats: "messages", jetstream: "messages", kv: "entries" };
