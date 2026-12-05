// `nats.subscribe { subjects, queueGroup? }` (Mightyconsole spec §6.3 "Subscribe", mockup frame
// nats-subscribe): subjects and patterns as tags with the profile's bookmarks, an optional queue
// group, then the messaging core's MessageViewer in live tail with the value codec and the filter
// bar. Core NATS is push only: while paused the server buffers, then drops the oldest and counts
// them, and a subscription cannot replay, so Restart starts from now.
import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Page, PageBar, PageHeader, PageRegion } from "@/app/page";
import { liveTimeout, useServices } from "@/app/client";
import { DisconnectedState, LiveBadge } from "@/app/states";
import { useStore } from "@/app/store";
import * as api from "@/gen/api";
import { Star } from "@/lib/icons";
import { CodecMenu } from "@/messaging/schemas/CodecMenu";
import { FilterBar } from "@/messaging/FilterBar";
import { MessageViewer, RunButton } from "@/messaging/MessageViewer";
import { useLiveTail } from "@/messaging/useLiveTail";
import type { TabProps } from "../types";
import { bookmarksOf } from "./profile";
import { subjectPlace, useViewDecoding } from "./SchemasTab";
import { SubjectsInput } from "./SubjectsInput";
import { formatCount } from "./format";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";

/** The tab's title: "Subscribe orders.>", "Subscribe orders.> +1". */
export function subscribeTitle(params: Record<string, unknown>): string {
  const subjects = subjectsOf(params);
  if (subjects.length === 0) return i18n.t(($) => $.subscribe.title, { ns: "nats" });
  const shown = `${subjects[0]}${subjects.length > 1 ? ` +${subjects.length - 1}` : ""}`;
  return i18n.t(($) => $.subscribe.tabTitle, { ns: "nats", subjects: shown });
}

export function subjectsOf(params: Record<string, unknown>): string[] {
  const raw = params["subjects"];
  return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string" && s !== "") : [];
}

const queueGroupOf = (params: Record<string, unknown>) => (typeof params["queueGroup"] === "string" ? params["queueGroup"] : "");
const placeKey = (subjects: readonly string[], queueGroup: string) => JSON.stringify([subjects, queueGroup]);

/**
 * A step to other subjects or another queue group is another subscription: the screen starts afresh,
 * idle, and a running one stops (DOC-21 §3.2.1). The screen writes its own picks into the place, so
 * the same tree node applies again; those writes do not start it afresh.
 */
export function SubscribeTab(props: TabProps) {
  const { tab, navigate } = props;
  const place = placeKey(subjectsOf(tab.params), queueGroupOf(tab.params));
  const [shown, setShown] = useState({ place, step: 0 });
  if (shown.place !== place) setShown({ place, step: shown.step + 1 });
  const keep = (subjects: string[], queueGroup: string) => {
    const next = placeKey(subjects, queueGroup);
    if (!navigate || next === place) return;
    setShown((s) => ({ ...s, place: next }));
    const { queueGroup: _, ...rest } = tab.params;
    const params = { ...rest, subjects, ...(queueGroup ? { queueGroup } : {}) };
    navigate({ kind: tab.kind, params, title: subscribeTitle(params) }, { replace: true });
  };
  return <Subscription key={shown.step} {...props} keep={keep} />;
}

function Subscription({ tab, profile, connId, client, useTabActions, onLive, note, updateProfile, openTab, active, keep }: TabProps & { keep(subjects: string[], queueGroup: string): void }) {
  const { t } = useTranslation("nats");
  const services = useServices();
  const { state } = useStore();
  const jqTimeoutMs = state.settings.jqFilterTimeoutMs;
  const [subjects, setSubjects] = useState<string[]>(() => subjectsOf(tab.params));
  const [queueGroup, setQueueGroup] = useState(() => queueGroupOf(tab.params));
  const [decode, setDecode] = useState<api.DecodeOptions>({ key: { codec: "auto" }, value: { codec: "auto" } });
  const [filter, setFilter] = useState<api.Filter>({});
  const bookmarks = bookmarksOf(profile.extras);
  const open = useMemo(
    () =>
      connId === null || subjects.length === 0
        ? null
        : (streamId: string) =>
            client.nats.core.subscribe(
              { connId, streamId, subjects, queueGroup: queueGroup.trim() || null, decode, filter, jqTimeoutMs, maxScan: null, limit: null },
              liveTimeout(api.procedures.nats.core.subscribe),
            ),
    [client, connId, subjects, queueGroup, decode, filter, jqTimeoutMs],
  );
  const tail = useLiveTail(services, open, note, onLive, active);
  // Core NATS cannot replay: Restart is a new subscription from now.
  useTabActions({ primary: () => tail.start(false), stop: tail.stop, pause: tail.pause });
  const check = useCallback((f: api.Filter) => client.messaging.filter.check({ filter: f }), [client]);
  const loadSchema = useCallback(
    async (ref: { schema: api.SchemaRef; messageType: string | null }) => {
      const out = await client.messaging.schemas.inspect({ connId, schema: ref.schema, messageType: ref.messageType });
      return out.text || JSON.stringify(out.jsonSchema, null, 2);
    },
    [client, connId],
  );
  const place = useCallback((m: Parameters<typeof subjectPlace>[0]) => subjectPlace(m), []);
  const view = useViewDecoding({ client, connId, profile, updateProfile, openTab }, place);
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const running = tail.status === "live" || tail.status === "paused";
  const unsaved = subjects.filter((s) => !bookmarks.includes(s));
  const p = tail.progress;
  const live = tail.status === "idle" ? null : tail.status === "ended" ? { status: "ended" as const } : { status: tail.status, ...(p ? { ratePerSec: p.ratePerSec, dropped: p.dropped } : {}) };
  const subtitle = [
    profile.name,
    subjects.length > 0 ? subjects.join(", ") : t(($) => $.subscribe.noSubjects),
    queueGroup.trim() ? t(($) => $.subscribe.queueGroup, { group: queueGroup.trim() }) : t(($) => $.subscribe.noQueueGroup),
    p ? t(($) => $.subscribe.received, { n: formatCount(p.scanned) }) : null,
    p && p.dropped > 0 ? t(($) => $.subscribe.dropped, { n: formatCount(p.dropped) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const controls = (
    <>
      <div data-slot="message-source" className="flex flex-wrap items-end gap-x-inline-lg gap-y-stack-sm border-b border-border-subtle px-inset-sm py-inset-sm">
        <CodecMenu label={t(($) => $.field.valueCodec)} value={decode.value ?? { codec: "auto" }} onChange={(value) => setDecode((d) => ({ ...d, value }))} schemas={view.choices} onManage={view.onManage} />
        <span className="flex-1" />
        <RunButton tail={tail} disabled={subjects.length === 0} />
      </div>
      <FilterBar system="nats" applied={filter} onApply={setFilter} check={check} />
    </>
  );
  return (
    <Page>
      <PageHeader
        title={t(($) => $.subscribe.title)}
        adornment={live ? <LiveBadge live={live} /> : null}
        subtitle={subtitle}
        actions={
          updateProfile ? (
            <Button
              appearance="subtle"
              disabled={unsaved.length === 0}
              onClick={() => void updateProfile((r) => ({ ...r, extras: { ...r.extras, subjects: [...bookmarksOf(r.extras), ...unsaved.filter((s) => !bookmarksOf(r.extras).includes(s))] } }))}
            >
              <Icon icon={Star} /> {t(($) => $.subscribe.bookmark, { count: unsaved.length === 1 ? 1 : 2 })}
            </Button>
          ) : null
        }
      />
      <PageBar aria-label={t(($) => $.subscribe.subscription)}>
        <SubjectsInput label={t(($) => $.term.subjectsTitle)} value={subjects} onChange={(next) => {
          setSubjects(next);
          keep(next, queueGroup);
        }} suggestions={bookmarks} disabled={running} />
        <Field className="w-auto">
          <FieldLabel>{t(($) => $.term.queueGroup)}</FieldLabel>
          <Input size="small" value={queueGroup} onValueChange={setQueueGroup} onBlur={() => keep(subjects, queueGroup)} placeholder={t(($) => $.value.optional)} disabled={running} autoComplete="off" spellCheck={false} />
        </Field>
      </PageBar>
      <PageRegion>
        <MessageViewer paneKey="nats.subscribe" system="nats" tail={tail} maxMessages={state.settings.liveBuffer} controls={controls} onLoadFull={null} loadSchema={loadSchema} {...(view.decodeAs ? { decodeAs: view.decodeAs } : {})} query={view.query} />
        <p className="border-t border-border-subtle px-inset-lg py-stack-sm text-caption-1 text-fg-muted">
          {subjects.length === 0 ? t(($) => $.subscribe.hintEmpty) : t(($) => $.subscribe.hintNoReplay)}
        </p>
      </PageRegion>
    </Page>
  );
}
