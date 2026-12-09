// `kafka.schemas {}`: the messaging core's Schemas tab on a Kafka connection (DOC-21 §5, §7.1):
// local schemas, mappings by topic for the key or the value, tested through `kafka.schemas.test`
// on the topic's last records, and the profile's Schema Registry (`create: "registry"` opens its
// sheet). Also "Decode as…" in a topic's Messages, which keeps a choice as a mapping for the topic.
import { useCallback } from "react";
import { useCreateRequest } from "@/app/tab-view";
import type { LocalSchema, MappingTarget, SchemaMapping } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import type { MessageRow } from "@/messaging/arrow";
import type { DecodePlace } from "@/messaging/schemas/DecodeAs";
import { SchemasLibrary } from "@/messaging/schemas/SchemasLibrary";
import { type ViewDecoding, useViewDecoding as useSharedViewDecoding } from "@/messaging/schemas/view-decoding";
import type { TabProps } from "../types";

/** What a Kafka mapping applies to. */
export const KAFKA_TARGETS: readonly MappingTarget["kind"][] = ["topic"];

export const schemasTitle = () => i18n.t(($) => $.schemas.title, { ns: "kafka" });

export function SchemasTab({ tab, profile, connId, client, useTabActions, updateProfile, navigate }: TabProps) {
  const test = useCallback(
    (mapping: SchemaMapping, schemas: LocalSchema[]) => {
      if (connId === null) return Promise.reject(new Error(i18n.t(($) => $.routes.notConnected, { ns: "kafka" })));
      return client.kafka.schemas.test({ connId, mapping, schemas, limit: null });
    },
    [client, connId],
  );
  const create = tab.params["create"];
  const start = create === "mapping" || create === "schema" || create === "registry" ? create : null;
  useCreateRequest({ tab, navigate }, () => {});
  return <SchemasLibrary place={{ tab, navigate }} profile={profile} connId={connId} client={client} updateProfile={updateProfile} useTabActions={useTabActions} targets={KAFKA_TARGETS} parts test={test} wireFormatSubjects={false} start={start} />;
}

/** A record's place for "Decode as…": its topic. */
export function topicPlace(message: MessageRow): DecodePlace | null {
  const topic = message.source;
  return topic ? { target: { kind: "topic", name: topic }, where: { kind: "topic", name: topic }, label: i18n.t(($) => $.decodeAs.topicPlace, { ns: "schemas", topic }) } : null;
}

/** A Kafka message view's decoding: Manage opens the profile's Schemas tab. */
export function useViewDecoding(props: Parameters<typeof useSharedViewDecoding>[0]): ViewDecoding {
  return useSharedViewDecoding(props, topicPlace, () => ({ kind: "kafka.schemas", params: {}, title: schemasTitle() }));
}
