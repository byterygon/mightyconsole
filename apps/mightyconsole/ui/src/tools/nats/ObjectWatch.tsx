// Object Store Watch (TSK-261, DOC-21 §6.3): every put, delete and metadata change of the store as
// it happens, in the messaging core's MessageViewer; each version is a message whose value is the
// object's metadata. The current objects first when asked.
import { useCallback, useMemo, useState } from "react";
import { Field, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { liveTimeout, useServices, type MightyClient } from "@/app/client";
import { useStore } from "@/app/store";
import * as api from "@/gen/api";
import { CodecMenu } from "@/messaging/schemas/CodecMenu";
import { FilterBar } from "@/messaging/FilterBar";
import { MessageViewer, RunButton } from "@/messaging/MessageViewer";
import { useLiveTail } from "@/messaging/useLiveTail";
import type { DescribedError, LiveState } from "../types";
import type { ViewDecoding } from "./SchemasTab";
import { useTranslation } from "react-i18next";

export function ObjectWatchView({ bucket, connId, client, note, onLive, registerActions, decoding, active }: { active: boolean; bucket: string; connId: string; client: MightyClient; note(e: unknown): DescribedError; onLive(live: LiveState | null): void; registerActions(a: { primary: () => void; stop: () => void; pause: () => void }): void; decoding: ViewDecoding }) {
  const { t } = useTranslation("nats");
  const services = useServices();
  const { state } = useStore();
  const jqTimeoutMs = state.settings.jqFilterTimeoutMs;
  const [current, setCurrent] = useState(false);
  const [decode, setDecode] = useState<api.DecodeOptions>({ value: { codec: "auto" } });
  const [filter, setFilter] = useState<api.Filter>({});
  const open = useMemo(
    () => (streamId: string) => client.nats.obj.watch({ connId, streamId, bucket, includeCurrent: current, decode, filter, jqTimeoutMs }, liveTimeout(api.procedures.nats.obj.watch)),
    [client, connId, bucket, current, decode, filter, jqTimeoutMs],
  );
  const tail = useLiveTail(services, open, note, onLive, active);
  registerActions({ primary: () => tail.start(tail.status === "ended"), stop: tail.stop, pause: tail.pause });
  const check = useCallback((f: api.Filter) => client.messaging.filter.check({ filter: f }), [client]);
  const running = tail.status === "live" || tail.status === "paused";
  const controls = (
    <>
      <div data-slot="message-source" className="flex flex-wrap items-end gap-x-inline-lg gap-y-stack-sm border-b border-border-subtle px-inset-sm py-inset-sm" aria-label={t(($) => $.term.watchTitle)}>
        <Field className="h-control-sm w-auto justify-center">
          <FieldLabel>
            <Switch checked={current} onCheckedChange={setCurrent} disabled={running} /> {t(($) => $.object.currentFirst)}
          </FieldLabel>
        </Field>
        <CodecMenu label={t(($) => $.field.valueCodec)} value={decode.value ?? { codec: "auto" }} onChange={(value) => setDecode((d) => ({ ...d, value }))} schemas={decoding.choices} onManage={decoding.onManage} />
        <span className="flex-1" />
        <RunButton tail={tail} label={t(($) => $.term.watchTitle)} fresh />
      </div>
      <FilterBar system="kv" applied={filter} onApply={setFilter} check={check} />
    </>
  );
  return <MessageViewer paneKey="nats.obj" system="kv" tail={tail} maxMessages={state.settings.liveBuffer} controls={controls} onLoadFull={null} {...(decoding.decodeAs ? { decodeAs: decoding.decodeAs } : {})} query={decoding.query} />;
}
