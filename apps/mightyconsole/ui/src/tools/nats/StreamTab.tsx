// `nats.stream { stream }` (§6.3 "Stream", §6.4; mockup frames nats-stream-messages, -purge,
// -stream-form; TSK-345): the stream's header with Refresh, Edit and a ⋯ menu (Copy config as JSON,
// Purge…, Delete stream…), and its views. Info: StreamInfo. Counters and Schedules, on a stream that
// has them. Messages: StreamMessages. Consumers: a table, and New consumer. Configuration: every
// setting, read only (StreamConfig). Sealed and mirror streams disable Edit and Purge and say why.
import { describeError } from "@/app/messages";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { linkTo, useTabView, viewOf } from "@/app/tab-view";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyButton, NoticeContext, Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import type { NatsConsumerInfo, NatsStreamInfo } from "@/gen/api";
import type { Refusal } from "@/app/access-ui";
import { ArrowClockwise, Copy, Delete, Edit, MoreHorizontal } from "@/lib/icons";
import type { DescribedError, LinkEvent, TabPlace, TabProps } from "../types";
import { ConsumerSheet } from "./ConsumerSheet";
import { RemovePeerDialog, StepDownDialog } from "./ClusterPart";
import { ConsumersView, consumerPlace } from "./ConsumersList";
import { CountersView } from "./CountersView";
import { DeleteMessageDialog, DeleteStreamDialog, PurgeDialog, useAction } from "./JetStreamDialogs";
import { SchedulesView } from "./SchedulesView";
import { ConfigView } from "./StreamConfig";
import { InfoView } from "./StreamInfo";
import { StreamMessages } from "./StreamMessages";
import { subjectPlace, useViewDecoding } from "./SchemasTab";
import { StreamSheet } from "./StreamSheet";
import { nearLimitOf } from "./monitor/rules";
import { publishTitle } from "./PublishTab";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { Gone, isMissing, useReloadWhenShown } from "./parts";
import { deleteMessageReason, readOnlyReason, retentionName } from "./stream-form";
import { reloadStreams } from "./tree-data";
import { deniedItem, useGateFor } from "@/app/access-ui";

/** The stream's views, the last word of its URL (DOC-21 §3.7). */
export const STREAM_VIEWS = ["info", "counters", "schedules", "messages", "consumers", "config"] as const;
type Section = (typeof STREAM_VIEWS)[number];

const text = (v: unknown) => (typeof v === "string" ? v : "");

export function streamTitle(params: Record<string, unknown>): string {
  return text(params["stream"]) || i18n.t(($) => $.term.streamTitle, { ns: "nats" });
}

/** "pull · durable", "push · ephemeral". */
export function consumerKind(c: NatsConsumerInfo): string {
  return `${c.config.deliverSubject ? "push" : "pull"} · ${c.config.durable ? "durable" : "ephemeral"}`;
}

type Dialog = "edit" | "purge" | "delete" | "message" | "consumer" | "editConsumer" | "stepDown" | "removePeer" | null;

export function StreamTab({ tab, profile, connId, client, useTabActions, onLive, note, openTab, navigate, go: goProp, updateProfile, active }: TabProps) {
  const { t } = useTranslation("nats");
  const purgeGate = useGateFor("nats.js.streams.purge", t(($) => $.refusal.purgeStream), profile);
  const deleteGate = useGateFor("nats.js.streams.delete", t(($) => $.refusal.deleteStream), profile);
  const editConsumerGate = useGateFor("nats.js.consumers.update", t(($) => $.refusal.editConsumer), profile);
  const addCounterGate = useGateFor("nats.js.counters.add", t(($) => $.refusal.addCounter), profile);
  const deleteMessageGate = useGateFor("nats.js.streams.deleteMessage", t(($) => $.refusal.deleteMessage), profile);
  const stepDownGate = useGateFor("nats.js.streams.stepDown", t(($) => $.refusal.stepDownLeader), profile);
  const removePeerGate = useGateFor("nats.js.streams.removePeer", t(($) => $.refusal.removePeer), profile);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const name = text(tab.params["stream"]);
  const place = useCallback((m: Parameters<typeof subjectPlace>[0]) => subjectPlace(m, name), [name]);
  const decoding = useViewDecoding({ client, connId, profile, updateProfile, openTab }, place);
  const notify = useContext(NoticeContext);
  const [info, setInfo] = useState<NatsStreamInfo | null>(null);
  const [consumers, setConsumers] = useState<NatsConsumerInfo[] | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  // Tabs saved before the routes kept the view as `section`.
  const [section, setSection] = useTabView({ tab, navigate }, STREAM_VIEWS, viewOf({ view: tab.params["section"] }, STREAM_VIEWS, "info"));
  const [subject, setSubject] = useState<{ value: string; key: number; sequence?: number }>({ value: "", key: 0 });
  const [scheduler, setScheduler] = useState<{ subject: string; key: number } | undefined>(undefined);
  // A view a stream does not have (a place naming it on another stream) shows Info.
  const shown: Section =
    info !== null && ((section === "counters" && !info.config.allowCounter) || (section === "schedules" && !info.config.allowSchedules)) ? "info" : section;
  const [dialog, setDialog] = useState<Dialog>(null);
  const [editedConsumer, setEditedConsumer] = useState<NatsConsumerInfo | undefined>(undefined);
  const [messageToDelete, setMessageToDelete] = useState(0);
  // The peer to remove, and how many servers the cluster has when the server said.
  const [peer, setPeer] = useState("");
  const [servers, setServers] = useState<number | null>(null);
  const action = useAction(note);
  const generation = useRef(0);
  const live = useRef<{ primary?: () => void; stop?: () => void; pause?: () => void }>({});

  // The stream no longer exists: its figures and dialogs go, and an answer still on its way is dropped.
  const gone = isMissing(error, "stream");
  const markGone = useCallback((described: DescribedError) => {
    generation.current += 1;
    setLoading(false);
    setDialog(null);
    setInfo(null);
    setError(described);
  }, []);
  // `quiet`: the auto refresh (no skeleton, the figures stay on failure, which is thrown).
  const load = useCallback(async (quiet = false) => {
    if (connId === null || name === "") return;
    const mine = quiet ? generation.current : ++generation.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const [i, c] = await Promise.all([client.nats.js.streams.info({ connId, stream: name, subjectCounts: true }), client.nats.js.consumers.list({ connId, stream: name })]);
      if (mine !== generation.current) return;
      setInfo(i);
      setConsumers(c);
    } catch (e) {
      if (mine !== generation.current) return;
      // Deleted elsewhere, found by a refresh or by the auto refresh.
      const missing = isMissing(describeError(e), "stream");
      if (quiet && !missing) throw e;
      const described = note(e);
      if (missing) markGone(described);
      else setError(described);
    } finally {
      if (!quiet && mine === generation.current) setLoading(false);
    }
  }, [client, connId, name, note, markGone]);
  useEffect(() => {
    void load();
  }, [load]);
  useReloadWhenShown(gone, active, load);
  const [refreshes, setRefreshes] = useState(0);
  useTabActions({
    refresh: () => {
      void load();
      setRefreshes((n) => n + 1);
    },
    primary: () => live.current.primary?.(),
    stop: () => live.current.stop?.(),
    pause: () => live.current.pause?.(),
  });
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: 0, active, enabled: connId !== null && !loading && info !== null, data: info, run: () => load(true), note });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const c = info?.config;
  const reasons = c ? readOnlyReason(c) : { edit: null, purge: null };
  const subtitle = info
    ? [
        profile.name,
        t(($) => $.stream.subjects, { subjects: c!.subjects.join(", ") || t(($) => $.value.none) }),
        info.cluster?.name ? t(($) => $.stream.onCluster, { replicas: t(($) => $.count.replicas, { count: c!.replicas }), cluster: info.cluster.name }) : t(($) => $.count.replicas, { count: c!.replicas }),
      ].join(" · ")
    : profile.name;
  const copyConfig = async () => {
    if (!c) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(c, null, 2));
      notify({ title: t(($) => $.stream.copiedConfig, { name }), type: "success" });
    } catch {
      notify({ title: t(($) => $.stream.clipboardRefused), type: "warning" });
    }
  };
  const copyPeer = async (peerName: string) => {
    try {
      await navigator.clipboard.writeText(peerName);
      notify({ title: t(($) => $.clusterOps.copiedPeer, { name: peerName }), type: "success" });
    } catch {
      notify({ title: t(($) => $.stream.clipboardRefused), type: "warning" });
    }
  };
  const removePeerOf = (peerName: string) => {
    setPeer(peerName);
    setServers(null);
    setDialog("removePeer");
    // The cluster's size says whether a server can take the peer's place; without it the dialog does not warn.
    client.nats.server
      .info({ connId: connId ?? "" })
      .then((out) => setServers(out.server.connectUrls.length > 0 ? out.server.connectUrls.length : null))
      .catch(() => undefined);
  };
  // Opens Publish to stream; a subject with a wildcard is a pattern, not one to publish to.
  const concrete = c?.subjects.find((s) => !/(^|\.)[*>](\.|$)/.test(s));
  const publish = () => {
    const params = { mode: "stream", ...(concrete ? { subject: concrete } : {}) };
    openTab({ kind: "nats.publish", params, title: publishTitle(params) });
  };
  const showSubject = (s: string) => {
    setSubject((x) => ({ value: s, key: x.key + 1 }));
    setSection("messages");
  };
  return (
    <Page>
      <PageHeader
        title={name}
        adornment={
          <>
            <CopyButton value={name} what={t(($) => $.copy.streamName)} />
            {c ? (
              <Badge className="shrink-0" appearance="tint" variant="neutral">
                {c.storage} · {retentionName(c.retention)}
              </Badge>
            ) : null}
            {c?.sealed ? (
              <Badge className="shrink-0" appearance="tint" variant="warning">
                {t(($) => $.value.sealed)}
              </Badge>
            ) : null}
            {c?.mirror ? (
              <Badge appearance="tint" variant="info">
                {t(($) => $.value.mirrorOf, { name: c.mirror.name })}
              </Badge>
            ) : null}
          </>
        }
        subtitle={subtitle}
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button
              appearance="subtle"
              onClick={() => {
                void load();
                setRefreshes((n) => n + 1);
              }}
              loading={loading}
            >
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
            <Button appearance="secondary" onClick={() => setDialog("edit")} disabled={!info || reasons.edit !== null} title={reasons.edit ?? undefined}>
              <Icon icon={Edit} /> {t(($) => $.stream.edit)}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.action.more, { name })} disabled={!info} />}>
                <Icon icon={MoreHorizontal} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => void copyConfig()}>
                  <Icon icon={Copy} /> {t(($) => $.stream.copyConfig)}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setDialog("purge")} disabled={reasons.purge !== null || info?.state.messages === 0} title={reasons.purge ?? (info?.state.messages === 0 ? t(($) => $.stream.nothingToPurge) : undefined)} {...deniedItem(purgeGate)}>
                  <Icon icon={Delete} /> {t(($) => $.stream.purge)}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setDialog("delete")} {...deniedItem(deleteGate)}>
                  <Icon icon={Delete} /> {t(($) => $.stream.deleteAction)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      {reasons.edit ? <p className="px-inset-lg pt-stack-xs text-body-1 text-fg-muted">{reasons.edit}</p> : null}
      {gone ? (
        <PageRegion>
          <Gone name={name} onBack={() => go({ kind: "nats.streams", params: {}, title: t(($) => $.term.streamsTitle) })} />
        </PageRegion>
      ) : error ? (
        <PageRegion className="px-inset-lg py-inset-md">
          <ErrorState error={error} onRetry={() => void load()} onRefresh={() => void load()} />
        </PageRegion>
      ) : null}
      {!info && loading && !error ? <LoadingRows label={t(($) => $.stream.loading)} /> : null}
      {info ? (
        <Tabs value={shown} onValueChange={(v) => setSection(v as Section)} className="mt-stack-md flex min-h-0 flex-1 flex-col">
          <TabsList aria-label={t(($) => $.stream.views)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md [&_[data-slot=tabs-item]:first-child]:-ms-inline-md">
            <TabsTrigger value="info">{t(($) => $.term.info)}</TabsTrigger>
            {c?.allowCounter ? <TabsTrigger value="counters">{t(($) => $.counters.tab)}</TabsTrigger> : null}
            {info.config.allowSchedules ? <TabsTrigger value="schedules">{t(($) => $.schedules.title)}</TabsTrigger> : null}
            <TabsTrigger value="messages">{t(($) => $.term.messagesTitle)}</TabsTrigger>
            <TabsTrigger value="consumers" count={consumers?.length ?? info.state.consumers} countLabel={[t(($) => $.term.consumerNoun, { count: 1 }), t(($) => $.term.consumerNoun, { count: 2 })]} showZero>
              {t(($) => $.term.consumersTitle)}
            </TabsTrigger>
            <TabsTrigger value="config">{t(($) => $.field.configuration)}</TabsTrigger>
          </TabsList>
          <TabsContent value="info" className="flex min-h-0 flex-1 flex-col">
            <InfoView
              info={info}
              near={nearLimitOf(profile.extras, { name, discard: info.config.discard })}
              onSubject={showSubject}
              onView={setSection}
              onPublish={info.config.sealed || info.config.mirror || info.config.subjects.length === 0 ? undefined : publish}
              cluster={{
                stepGate: stepDownGate,
                removeGate: removePeerGate,
                onStepDown: () => setDialog("stepDown"),
                onRemove: removePeerOf,
                onCopy: (peerName) => void copyPeer(peerName),
              }}
            />
          </TabsContent>
          {c?.allowCounter ? (
            <TabsContent value="counters" className="flex min-h-0 flex-1 flex-col">
              <CountersView
                client={client}
                connId={connId}
                stream={name}
                profileName={profile.name}
                version={`${info.state.lastSequence}:${refreshes}`}
                active={active && shown === "counters"}
                addGate={addCounterGate}
                zeroGate={purgeGate}
                zeroBlocked={reasons.purge}
                note={note}
                onMessages={showSubject}
                onChanged={() => void load(true).catch(() => undefined)}
              />
            </TabsContent>
          ) : null}
          {info.config.allowSchedules ? (
            <TabsContent value="schedules" className="flex min-h-0 flex-1 flex-col">
              <SchedulesView stream={name} show={scheduler} ttlAllowed={info.config.allowMessageTtl} consumers={consumers} active={active && shown === "schedules"} profile={profile} connId={connId} client={client} note={note} onShowMessage={(s) => {
                  setSubject((x) => ({ value: s.subject, key: x.key + 1, sequence: s.sequence }));
                  setSection("messages");
                }} />
            </TabsContent>
          ) : null}
          <TabsContent value="messages" keepMounted className="flex min-h-0 flex-1 flex-col">
            <StreamMessages
              key={subject.key}
              stream={name}
              retention={info.config.retention}
              lastSequence={info.state.lastSequence}
              connId={connId}
              client={client}
              note={note}
              onLive={onLive}
              active={active && shown === "messages"}
              subject={subject.value}
              {...(subject.sequence !== undefined ? { sequence: subject.sequence } : typeof tab.params["seq"] === "number" ? { sequence: tab.params["seq"] } : {})}
              decoding={decoding}
              remove={{
                reason: (c ? deleteMessageReason(c) : null) ?? (deleteMessageGate ? t(($) => $.refusal.deleteMessage) : null),
                run: (sequence) => {
                  setMessageToDelete(sequence);
                  setDialog("message");
                },
              }}
              registerActions={(a) => {
                live.current = a;
              }}
              onScheduler={(s) => {
                setScheduler((x) => ({ subject: s, key: (x?.key ?? 0) + 1 }));
                setSection("schedules");
              }}
            />
          </TabsContent>
          <TabsContent value="consumers" className="flex min-h-0 flex-1 flex-col">
            <ConsumersView
              tab={tab}
              navigate={navigate}
              client={client}
              connId={connId}
              active={active && shown === "consumers"}
              messages={info.state.messages}
              retention={info.config.retention}
              tick={refreshes}
              onError={note}
              consumers={consumers}
              disabled={c?.sealed === true}
              onNew={() => setDialog("consumer")}
              onEdit={(c) => {
                setEditedConsumer(c);
                setDialog("editConsumer");
              }}
              editGate={editConsumerGate}
              stream={name}
              onOpen={(consumer, event) => go(consumerPlace(name, consumer), event)}
            />
          </TabsContent>
          <TabsContent value="config" className="flex min-h-0 flex-1 flex-col">
            <ConfigView info={info} />
          </TabsContent>
        </Tabs>
      ) : null}
      {info ? (
        <>
          <StreamSheet
            open={dialog === "edit"}
            onOpenChange={(o) => setDialog(o ? "edit" : null)}
            stream={info.config}
            profileName={profile.name}
            connId={connId}
            client={client}
            onSaved={(saved) => {
              notify({ title: t(($) => $.stream.updated, { name }), type: "success" });
              setInfo((i) => (i ? { ...saved, subjectCounts: i.subjectCounts } : saved));
              void load();
            }}
          />
          <PurgeDialog
            open={dialog === "purge"}
            onOpenChange={(o) => {
              setDialog(o ? "purge" : null);
              action.clear();
            }}
            info={info}
            profileName={profile.name}
            busy={action.busy}
            error={action.error}
            onPurge={(input) =>
              void action.run(
                async () => {
                  const out = await client.nats.js.streams.purge({ connId, stream: name, ...input });
                  notify({ title: t(($) => $.stream.purged, { messages: t(($) => $.count.messages, { count: out.purged }), name }), type: "success" });
                },
                () => {
                  setDialog(null);
                  void load();
                  void reloadStreams(connId, client);
                },
              )
            }
          />
          <StepDownDialog
            open={dialog === "stepDown"}
            onOpenChange={(o) => {
              setDialog(o ? "stepDown" : null);
              action.clear();
            }}
            info={info}
            busy={action.busy}
            error={action.error}
            onStepDown={(preferred) =>
              void action.run(
                async () => {
                  const moved = await client.nats.js.streams.stepDown({ connId, stream: name, ...(preferred ? { preferred } : {}) });
                  setInfo((i) => (i ? { ...moved, subjectCounts: i.subjectCounts } : moved));
                  notify({ title: t(($) => $.clusterOps.stepped, { name, leader: moved.cluster?.leader ?? "" }), type: "success" });
                },
                () => setDialog(null),
              )
            }
          />
          <RemovePeerDialog
            open={dialog === "removePeer"}
            onOpenChange={(o) => {
              setDialog(o ? "removePeer" : null);
              action.clear();
            }}
            info={info}
            peer={peer}
            servers={servers}
            profileName={profile.name}
            busy={action.busy}
            error={action.error}
            onRemove={() =>
              void action.run(
                async () => {
                  try {
                    const out = await client.nats.js.streams.removePeer({ connId, stream: name, peer });
                    setInfo((i) => (i ? { ...out, subjectCounts: i.subjectCounts } : out));
                    notify({ title: t(($) => $.clusterOps.removed, { peer, name }), type: "success" });
                  } catch (e) {
                    // The server can answer an error and still have removed the peer (10075): read the stream again.
                    void load();
                    throw e;
                  }
                },
                () => setDialog(null),
              )
            }
          />
          <DeleteMessageDialog
            open={dialog === "message"}
            onOpenChange={(o) => {
              setDialog(o ? "message" : null);
              action.clear();
            }}
            stream={name}
            sequence={messageToDelete}
            profileName={profile.name}
            busy={action.busy}
            error={action.error}
            onDelete={() =>
              void action.run(
                async () => {
                  await client.nats.js.streams.deleteMessage({ connId, stream: name, sequence: messageToDelete });
                  notify({ title: t(($) => $.stream.messageDeleted, { sequence: String(messageToDelete), name }), type: "success" });
                },
                () => {
                  setDialog(null);
                  void load();
                },
              )
            }
          />
          <DeleteStreamDialog
            open={dialog === "delete"}
            onOpenChange={(o) => {
              setDialog(o ? "delete" : null);
              action.clear();
            }}
            name={name}
            consumers={info.state.consumers}
            messages={info.state.messages}
            profileName={profile.name}
            busy={action.busy}
            error={action.error}
            onDelete={() =>
              void action.run(
                async () => {
                  await client.nats.js.streams.delete({ connId, stream: name });
                  notify({ title: t(($) => $.stream.deleted, { name }), type: "success" });
                },
                () => {
                  markGone({ title: t(($) => $.gone.title, { name }), kind: "NotFound", resource: "stream" });
                  void reloadStreams(connId, client);
                },
              )
            }
          />
          <ConsumerSheet
            open={dialog === "editConsumer"}
            onOpenChange={(o) => setDialog(o ? "editConsumer" : null)}
            stream={name}
            profileName={profile.name}
            connId={connId}
            client={client}
            consumer={consumers?.find((c) => c.name === editedConsumer?.name) ?? editedConsumer}
            onEdited={(saved) => {
              notify({ title: t(($) => $.consumer.edited, { name: saved.name }), type: "success" });
              void load();
            }}
          />
          <ConsumerSheet
            open={dialog === "consumer"}
            onOpenChange={(o) => setDialog(o ? "consumer" : null)}
            stream={name}
            profileName={profile.name}
            connId={connId}
            client={client}
            onCreated={(created) => {
              notify({ title: t(($) => $.stream.createdConsumer, { name: created.name }), type: "success", action: { label: t(($) => $.stream.openConsumer), onClick: () => openTab({ kind: "nats.consumer", params: { stream: name, consumer: created.name }, title: created.name }) } });
              void load();
              void reloadStreams(connId, client);
            }}
          />
        </>
      ) : null}
    </Page>
  );
}
