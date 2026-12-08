// "Decode as…", the codec menu's schemas and the value Query of a tool's message views, shared by
// NATS and Kafka: `placeOf` says where a mapping for a message goes (a subject, a KV bucket, a
// topic), `keep` saves it above the mapping that applies now and gives the connection the new
// codecs, and Manage opens the tool's Schemas tab.
import { useContext, useMemo } from "react";
import type { MightyClient } from "@/app/client";
import { NoticeContext } from "@/app/page";
import type { CodecChoice } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import type { MessageRow } from "@/messaging/arrow";
import { type ValueQuery, useValueQuery } from "@/messaging/query";
import type { ProfileRecord } from "@/profiles/record";
import type { TabProps } from "@/tools/types";
import { type DecodeAs, type DecodePlace, toBase64 } from "./DecodeAs";
import { type SchemaChoice, insertAbove, mappingFromChoice, newId } from "./model";
import { saveDecoding, useDecoding } from "./use-decoding";

/** What a message view gets for decoding. */
export interface ViewDecoding {
  decodeAs: DecodeAs | undefined;
  choices: readonly SchemaChoice[];
  onManage(): void;
  /** jq on a message's value, on the server (TSK-113). */
  query: ValueQuery;
}

/** "Decode as…" and the codec menu's schemas on a connection. */
export function useToolDecoding(
  client: MightyClient,
  connId: string | null,
  profile: ProfileRecord,
  updateProfile: TabProps["updateProfile"],
  placeOf: (message: MessageRow) => DecodePlace | null,
): { decodeAs: DecodeAs | undefined; decoding: ReturnType<typeof useDecoding> } {
  const notify = useContext(NoticeContext);
  const decoding = useDecoding(client, connId, profile);
  const { schemas, mappings, choices, reload } = decoding;
  const decodeAs = useMemo<DecodeAs | undefined>(() => {
    if (connId === null) return undefined;
    return {
      choices,
      placeOf,
      preview: (bytes: Uint8Array, choice: CodecChoice) => client.messaging.decode({ connId, bytes: toBase64(bytes), part: "value", target: null, choice }),
      keep: async (_message: MessageRow, place: DecodePlace, choice: CodecChoice) => {
        const mapping = mappingFromChoice(newId("m", mappings.map((m) => m.id)), place.target, "value", choice);
        const issues = await saveDecoding(updateProfile, client, connId, schemas, insertAbove(mappings, mapping, place.where));
        reload();
        notify({
          title: i18n.t(($) => $.decodeAs.mappingSaved, { ns: "schemas", place: place.label }),
          description: issues.length > 0 ? i18n.t(($) => $.decodeAs.doNotCompile, { ns: "schemas", n: issues.length }) : i18n.t(($) => $.decodeAs.fromNowOn, { ns: "schemas" }),
          type: "success",
        });
      },
    };
  }, [client, connId, choices, placeOf, mappings, schemas, updateProfile, reload, notify]);
  return { decodeAs, decoding };
}

/** A message view's decoding, with Manage opening the tool's Schemas tab (`schemasTab`). */
export function useViewDecoding(
  { client, connId, profile, updateProfile, openTab }: Pick<TabProps, "client" | "connId" | "profile" | "openTab"> & { updateProfile: TabProps["updateProfile"] | undefined },
  placeOf: (message: MessageRow) => DecodePlace | null,
  schemasTab: () => Parameters<TabProps["openTab"]>[0],
): ViewDecoding {
  const { decodeAs, decoding } = useToolDecoding(client, connId, profile, updateProfile, placeOf);
  const query = useValueQuery({ client, profile, updateProfile });
  return { decodeAs, choices: decoding.choices, onManage: () => openTab(schemasTab()), query };
}
