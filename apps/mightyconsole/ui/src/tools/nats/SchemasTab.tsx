// `nats.schemas {}`: the messaging core's Schemas tab on a NATS connection (TSK-85 batch 4):
// mappings by subject pattern, stream or KV bucket (values only), tested through
// `nats.schemas.test` on the last messages JetStream keeps, and a Schema Registry whose wire
// format is looked for on the subjects the profile lists (`create: "registry"` opens its sheet). Also the "Decode as…" of the NATS
// message tabs, which keeps a choice as a mapping for the message's subject or bucket.
import { useCreateRequest } from "@/app/tab-view";
import { type ViewDecoding, useViewDecoding as useSharedViewDecoding } from "@/messaging/schemas/view-decoding";
import { useCallback } from "react";
import type { LocalSchema, MappingTarget, SchemaMapping } from "@/gen/api";
import type { MessageRow } from "@/messaging/arrow";
import { SchemasLibrary } from "@/messaging/schemas/SchemasLibrary";
import type { DecodePlace } from "@/messaging/schemas/DecodeAs";
import type { TabProps } from "../types";
import { i18n } from "@/i18n/i18n";

/** What a NATS mapping can apply to. */
export const NATS_TARGETS: readonly MappingTarget["kind"][] = ["subject", "stream", "kvBucket"];


export function SchemasTab({ tab, profile, connId, client, useTabActions, updateProfile, navigate }: TabProps) {
  const test = useCallback(
    (mapping: SchemaMapping, schemas: LocalSchema[]) => {
      if (connId === null) return Promise.reject(new Error(i18n.t(($) => $.tree.connectFirst, { ns: "nats" })));
      return client.nats.schemas.test({ connId, mapping, schemas, limit: null });
    },
    [client, connId],
  );
  const create = tab.params["create"];
  const start = create === "mapping" || create === "schema" || create === "registry" ? create : null;
  // The library opens the sheet from `start`; this takes the request out of the place after it.
  useCreateRequest({ tab, navigate }, () => {});
  return <SchemasLibrary place={{ tab, navigate }} profile={profile} connId={connId} client={client} updateProfile={updateProfile} useTabActions={useTabActions} targets={NATS_TARGETS} parts={false} test={test} wireFormatSubjects start={start} />;
}

/** A core NATS message's place, or a JetStream one's (`stream`): its subject. */
export function subjectPlace(message: MessageRow, stream: string | null = null): DecodePlace | null {
  const subject = message.subject;
  return subject ? { target: { kind: "subject", pattern: subject }, where: { kind: "subject", subject, stream }, label: i18n.t(($) => $.schemas.subjectPlace, { ns: "nats", subject }) } : null;
}

/** A KV entry's place: its bucket (mappings apply to whole buckets). */
export function bucketPlace(bucket: string): DecodePlace {
  return { target: { kind: "kvBucket", bucket }, where: { kind: "kvBucket", bucket }, label: i18n.t(($) => $.schemas.bucketPlace, { ns: "nats", bucket }) };
}

/** What a message view needs for decoding: "Decode as…", the codec menu's schemas, the way to the Schemas tab. */
export type { ViewDecoding } from "@/messaging/schemas/view-decoding";

/** A NATS message view's decoding: Manage opens the profile's Schemas tab. */
export function useViewDecoding(props: Parameters<typeof useSharedViewDecoding>[0], placeOf: (message: MessageRow) => DecodePlace | null): ViewDecoding {
  return useSharedViewDecoding(props, placeOf, () => ({ kind: "nats.schemas", params: {}, title: i18n.t(($) => $.term.schemas, { ns: "nats" }) }));
}
