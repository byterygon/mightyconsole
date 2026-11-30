// The words of each system's message view (Mightyconsole spec §5.1, §5.9; DOC-26 §3.4): the UI
// never says "topic" for NATS or "subject" for Kafka. Every sentence is a whole message per system,
// never a noun put into a shared sentence, so a translation can inflect and order its own words.
import type { TFunction } from "i18next";
import type { MessageSystem } from "./columns";

export interface SystemWords {
  /** The toolbar's accessible name: "records actions". */
  actions: string;
  /** "Copy record". */
  copy: string;
  /** The rate's unit: "records/s". */
  rate: string;
  /** "No records yet. Press Start (Ctrl+Enter)." */
  idle: string;
  /** "4 records shown". */
  shown(count: number): string;
  /** The list's accessible name: "records". */
  list: string;
  /** "records and detail". */
  listAndDetail: string;
  /** "Select a record to see it." */
  select: string;
  /** The key: "Key" (Kafka, KV), "Subject" (NATS). */
  key: string;
  /** "No key.", "No subject." */
  noKey: string;
  /** The position: "Offset", "Sequence", "Revision". */
  position: string;
  /** Where it lives: "Topic", "Subject", "Stream", "Bucket". */
  source: string;
}

export function systemWords(t: TFunction<"messaging">, system: MessageSystem): SystemWords {
  switch (system) {
    case "kafka":
      return {
        actions: t(($) => $.system.kafka.actions),
        copy: t(($) => $.system.kafka.copy),
        rate: t(($) => $.system.kafka.rate),
        idle: t(($) => $.system.kafka.idle),
        shown: (count) => t(($) => $.system.kafka.shown, { count }),
        list: t(($) => $.system.kafka.list),
        listAndDetail: t(($) => $.system.kafka.listAndDetail),
        select: t(($) => $.system.kafka.select),
        key: t(($) => $.system.kafka.key),
        noKey: t(($) => $.system.kafka.noKey),
        position: t(($) => $.system.kafka.position),
        source: t(($) => $.system.kafka.source),
      };
    case "nats":
      return {
        actions: t(($) => $.system.nats.actions),
        copy: t(($) => $.system.nats.copy),
        rate: t(($) => $.system.nats.rate),
        idle: t(($) => $.system.nats.idle),
        shown: (count) => t(($) => $.system.nats.shown, { count }),
        list: t(($) => $.system.nats.list),
        listAndDetail: t(($) => $.system.nats.listAndDetail),
        select: t(($) => $.system.nats.select),
        key: t(($) => $.system.nats.key),
        noKey: t(($) => $.system.nats.noKey),
        position: t(($) => $.system.nats.position),
        source: t(($) => $.system.nats.source),
      };
    case "jetstream":
      return {
        actions: t(($) => $.system.jetstream.actions),
        copy: t(($) => $.system.jetstream.copy),
        rate: t(($) => $.system.jetstream.rate),
        idle: t(($) => $.system.jetstream.idle),
        shown: (count) => t(($) => $.system.jetstream.shown, { count }),
        list: t(($) => $.system.jetstream.list),
        listAndDetail: t(($) => $.system.jetstream.listAndDetail),
        select: t(($) => $.system.jetstream.select),
        key: t(($) => $.system.jetstream.key),
        noKey: t(($) => $.system.jetstream.noKey),
        position: t(($) => $.system.jetstream.position),
        source: t(($) => $.system.jetstream.source),
      };
    case "kv":
      return {
        actions: t(($) => $.system.kv.actions),
        copy: t(($) => $.system.kv.copy),
        rate: t(($) => $.system.kv.rate),
        idle: t(($) => $.system.kv.idle),
        shown: (count) => t(($) => $.system.kv.shown, { count }),
        list: t(($) => $.system.kv.list),
        listAndDetail: t(($) => $.system.kv.listAndDetail),
        select: t(($) => $.system.kv.select),
        key: t(($) => $.system.kv.key),
        noKey: t(($) => $.system.kv.noKey),
        position: t(($) => $.system.kv.position),
        source: t(($) => $.system.kv.source),
      };
  }
}
