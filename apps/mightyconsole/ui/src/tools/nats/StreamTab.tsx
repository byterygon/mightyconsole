// `nats.stream { stream }` (§6.3 "Stream", §6.4; mockup frames nats-stream-info, -messages, -purge,
// -stream-form): the stream's header with Refresh, Edit and a ⋯ menu (Copy config as JSON, Purge…,
// Delete stream…), and three views. Info: counts and the first and last sequence with their times,
// the limits as bars (amber near a limit, with what Discard does), the configuration in two
// columns, the cluster's peers, the mirror and sources, and the busiest subjects as bars that
// open Messages filtered by them. Messages: StreamMessages. Consumers: a table, and New consumer.
// Sealed and mirror streams disable Edit and Purge and say why.
import { describeError } from "@/app/messages";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { columnWidths } from "@/app/table-prefs";
import { linkTo, useTabView, viewOf } from "@/app/tab-view";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DescriptionList } from "@/components/ui/description-list";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyButton, LinkButton, NoticeContext, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, EmptyLine, ErrorState, LoadingRows } from "@/app/states";
import type { NatsConsumerInfo, NatsStreamInfo } from "@/gen/api";
import type { Refusal } from "@/app/access-ui";
import { Add, ArrowClockwise, Copy, Delete, Edit, MoreHorizontal } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { DescribedError, LinkEvent, TabPlace, TabProps } from "../types";
import { ConsumerSheet } from "./ConsumerSheet";
import { ClusterPart, RemovePeerDialog, StepDownDialog, type ClusterPartProps } from "./ClusterPart";
import { ConsumersView, consumerPlace } from "./ConsumersList";
import { CountersView } from "./CountersView";
import { DeleteMessageDialog, DeleteStreamDialog, PurgeDialog, useAction } from "./JetStreamDialogs";
import { SchedulesView } from "./SchedulesView";
import { StreamMessages } from "./StreamMessages";
import { subjectPlace, useViewDecoding } from "./SchemasTab";
import { StreamSheet } from "./StreamSheet";
import { formatCount, formatDuration, formatShortCount, formatSize, formatUs } from "./format";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { Fact, Gone, Usage, isMissing, useReloadWhenShown } from "./parts";
import { SERVER_LABEL, deleteMessageReason, publishingLine, readOnlyReason } from "./stream-form";
import { reloadStreams } from "./tree-data";
import { deniedItem, useGateFor } from "@/app/access-ui";

/** The stream's views, the last word of its URL (DOC-21 §3.7). */
export const STREAM_VIEWS = ["info", "counters", "schedules", "messages", "consumers"] as const;
type Section = (typeof STREAM_VIEWS)[number];

const text = (v: unknown) => (typeof v === "string" ? v : "");

export function streamTitle(params: Record<string, unknown>): string {
  return text(params["stream"]) || i18n.t(($) => $.term.streamTitle, { ns: "nats" });
}

/** Retention as the NATS CLI writes it. */
const retentionName = (retention: string) => (retention === "workQueue" ? i18n.t(($) => $.term.workQueue, { ns: "nats" }) : retention);

/** "pull · durable", "push · ephemeral". */
export function consumerKind(c: NatsConsumerInfo): string {
  return `${c.config.deliverSubject ? "push" : "pull"} · ${c.config.durable ? "durable" : "ephemeral"}`;
}

/** What Discard does at a limit, in one sentence. */
export function discardLine(info: NatsStreamInfo): string {
  const c = info.config;
  if (c.retention === "workQueue") return i18n.t(($) => $.discardLine.workQueue, { ns: "nats" });
  if (c.retention === "interest") return i18n.t(($) => $.discardLine.interest, { ns: "nats" });
  if (c.maxBytes === undefined && c.maxMessages === undefined && c.maxAgeMs === undefined && c.maxMessagesPerSubject === undefined) return i18n.t(($) => $.discardLine.noLimits, { ns: "nats" });
  return c.discard === "old" ? i18n.t(($) => $.discardLine.old, { ns: "nats" }) : i18n.t(($) => $.discardLine.new, { ns: "nats" });
}

function InfoView({ info, onSubject, cluster }: { info: NatsStreamInfo; onSubject(subject: string): void; cluster: Omit<ClusterPartProps, "info"> }) {
  const { t } = useTranslation("nats");
  const c = info.config;
  const s = info.state;
  // The server writes `_nats.*` on every stream: only a person's labels are settings.
  const labels = Object.entries(c.metadata ?? {}).filter(([key]) => !SERVER_LABEL.test(key));
  const age = s.firstUs !== undefined ? Date.now() - s.firstUs / 1000 : 0;
  const maxCount = info.subjectCounts[0]?.messages ?? 0;
  const yes = (b: boolean) => (b ? t(($) => $.value.yes) : t(($) => $.value.no));
  return (
    <div className="flex min-h-0 flex-1 overflow-auto">
      <div className="flex min-w-0 flex-1 flex-col gap-stack-lg px-inset-lg py-inset-md">
        <DescriptionList layout="stacked" className="flex-row flex-wrap gap-x-inline-xl gap-y-stack-sm">
          <Fact term={t(($) => $.term.messagesTitle)}>{formatCount(s.messages)}</Fact>
          <Fact term={t(($) => $.term.bytesTitle)}>{formatSize(s.bytes)}</Fact>
          <Fact term={t(($) => $.field.first)}>{s.messages > 0 ? t(($) => $.stream.seqAt, { sequence: String(s.firstSequence), time: formatUs(s.firstUs) }) : t(($) => $.value.none)}</Fact>
          <Fact term={t(($) => $.field.last)}>{s.lastSequence > 0 ? t(($) => $.stream.seqAt, { sequence: String(s.lastSequence), time: formatUs(s.lastUs) }) : t(($) => $.value.none)}</Fact>
          <Fact term={t(($) => $.term.subjectsTitle)}>{formatCount(s.subjects)}</Fact>
          <Fact term={t(($) => $.term.consumersTitle)}>{formatCount(s.consumers)}</Fact>
          {s.deleted > 0 ? <Fact term={t(($) => $.stream.deletedInside)}>{formatCount(s.deleted)}</Fact> : null}
        </DescriptionList>
        <section aria-label={t(($) => $.field.limits)} className="flex max-w-panel-lg flex-col gap-stack-sm">
          <h3 className="text-body-1-strong text-fg">{t(($) => $.field.limits)}</h3>
          <Usage label={t(($) => $.term.bytesTitle)} used={s.bytes} limit={c.maxBytes} format={formatSize} />
          <Usage label={t(($) => $.term.messagesTitle)} used={s.messages} limit={c.maxMessages} format={formatShortCount} />
          <Usage label={t(($) => $.stream.age)} used={age} limit={c.maxAgeMs} format={formatDuration} />
          <p className="text-body-1 text-fg-muted">{discardLine(info)}</p>
        </section>
        <div className="flex flex-wrap gap-inline-xl">
          <DescriptionList aria-label={t(($) => $.stream.storageAndLimits)} className="min-w-panel-xs flex-1">
            <Fact term={t(($) => $.field.storage)}>{c.compression === "s2" ? `${c.storage}, ${t(($) => $.value.s2Compression)}` : c.storage}</Fact>
            <Fact term={t(($) => $.term.retention)}>{retentionName(c.retention)}</Fact>
            <Fact term={t(($) => $.term.discardTitle)}>{c.discardNewPerSubject ? t(($) => $.stream.discardPerSubject, { discard: c.discard }) : c.discard}</Fact>
            <Fact term={t(($) => $.stream.maxMessage)}>{c.maxMessageSize !== undefined ? formatSize(c.maxMessageSize) : t(($) => $.value.noLimit)}</Fact>
            <Fact term={t(($) => $.streamForm.perSubject)}>{c.maxMessagesPerSubject !== undefined ? formatCount(c.maxMessagesPerSubject) : t(($) => $.value.noLimit)}</Fact>
            <Fact term={t(($) => $.streamForm.maxConsumers)}>{c.maxConsumers !== undefined ? formatCount(c.maxConsumers) : t(($) => $.value.noLimit)}</Fact>
          </DescriptionList>
          <DescriptionList aria-label={t(($) => $.stream.replicationAndOptions)} className="min-w-panel-xs flex-1">
            <Fact term={t(($) => $.field.replicas)}>{info.cluster?.leader ? t(($) => $.stream.replicasLeader, { n: String(c.replicas), leader: info.cluster.leader }) : String(c.replicas)}</Fact>
            <Fact term={t(($) => $.stream.duplicates)}>{c.duplicateWindowMs !== undefined ? t(($) => $.stream.window, { duration: formatDuration(c.duplicateWindowMs) }) : t(($) => $.value.serverDefault)}</Fact>
            <Fact term={t(($) => $.term.directGet)}>{c.allowDirect ? t(($) => $.value.allowed) : t(($) => $.value.off)}</Fact>
            <Fact term={t(($) => $.term.rollup)}>{c.allowRollup ? t(($) => $.value.allowed) : t(($) => $.value.off)}</Fact>
            <Fact term={t(($) => $.term.denyDelete)}>{yes(c.denyDelete)}</Fact>
            <Fact term={t(($) => $.term.denyPurge)}>{yes(c.denyPurge)}</Fact>
            <Fact term={t(($) => $.field.created)}>{formatUs(info.createdUs)}</Fact>
          </DescriptionList>
          <section aria-label={t(($) => $.stream.settings)} className="flex min-w-panel-xs flex-1 flex-col gap-stack-sm">
            <h3 className="text-body-1-strong text-fg">{t(($) => $.stream.settings)}</h3>
            <DescriptionList>
              {labels.length > 0 ? (
                <Fact term={t(($) => $.streamForm.metadata)}>
                  <span className="font-mono">
                    {labels
                      .map(([k, v]) => `${k}=${v}`)
                      .join(" · ")}
                  </span>
                </Fact>
              ) : null}
              {c.subjectTransform ? (
                <Fact term={t(($) => $.streamForm.subjectTransform)}>
                  <span className="font-mono">
                    {c.subjectTransform.source || ">"} → {c.subjectTransform.destination}
                  </span>
                </Fact>
              ) : null}
              {c.republish ? (
                <Fact term={t(($) => $.streamForm.republish)}>
                  <span className="font-mono">
                    {c.republish.source || ">"} → {c.republish.destination}
                  </span>
                  {c.republish.headersOnly ? ` · ${t(($) => $.stream.headersOnly)}` : ""}
                </Fact>
              ) : null}
              {c.placement ? (
                <Fact term={t(($) => $.streamForm.placement)}>
                  {[c.placement.cluster ? t(($) => $.value.cluster, { name: c.placement!.cluster }) : "", c.placement.tags.join(", ")].filter(Boolean).join(" · ")}
                </Fact>
              ) : null}
              {c.consumerInactiveThresholdMs !== undefined ? <Fact term={t(($) => $.streamForm.inactiveThreshold)}>{formatDuration(c.consumerInactiveThresholdMs)}</Fact> : null}
              {c.consumerMaxAckPending !== undefined ? <Fact term={t(($) => $.streamForm.maxAckPending)}>{formatCount(c.consumerMaxAckPending)}</Fact> : null}
              {(c.firstSequence ?? 0) > 1 ? <Fact term={t(($) => $.streamForm.firstSequence)}>{formatCount(c.firstSequence!)}</Fact> : null}
              <Fact term={t(($) => $.streamForm.messageTtl)}>
                {c.allowMessageTtl ? (c.subjectDeleteMarkerTtlMs !== undefined ? t(($) => $.streamForm.line.ttlMarker, { marker: formatDuration(c.subjectDeleteMarkerTtlMs!) }) : t(($) => $.streamForm.line.ttlOn)) : t(($) => $.streamForm.line.ttlOff)}
              </Fact>
              <Fact term={t(($) => $.streamForm.publishing)}>{publishingLine(c)}</Fact>
            </DescriptionList>
          </section>
        </div>
      </div>
      <aside aria-label={t(($) => $.stream.clusterAndSubjects)} className="flex w-panel-sm shrink-0 flex-col gap-stack-lg border-s border-border-subtle px-inset-lg py-inset-md">
        <section className="flex flex-col gap-stack-sm">
          <h3 className="text-body-1-strong text-fg">{t(($) => $.term.clusterTitle)}</h3>
          <ClusterPart info={info} {...cluster} />
          {info.cluster?.name ? <p className="text-caption-1 text-fg-muted">{t(($) => $.value.cluster, { name: info.cluster.name })}</p> : null}
        </section>
        {info.mirror || info.sources.length > 0 ? (
          <section className="flex flex-col gap-stack-sm">
            <h3 className="text-body-1-strong text-fg">{info.mirror ? t(($) => $.stream.mirrorOfTitle) : t(($) => $.term.sourcesTitle)}</h3>
            <DescriptionList>
              {[...(info.mirror ? [info.mirror] : []), ...info.sources].map((m) => (
                <Fact key={m.name} term={m.name}>
                  {t(($) => $.value.lag, { n: formatCount(m.lag) })}
                  {m.filterSubject ? ` · ${m.filterSubject}` : ""}
                </Fact>
              ))}
            </DescriptionList>
          </section>
        ) : null}
        <section className="flex flex-col gap-stack-sm">
          <h3 className="text-body-1-strong text-fg">{t(($) => $.term.subjectsTitle)}</h3>
          <p className="text-caption-1 text-fg-muted">{t(($) => $.stream.busiest)}</p>
          {info.subjectCounts.length === 0 ? (
            <p className="text-body-1 text-fg-muted">{t(($) => $.stream.noMessages)}</p>
          ) : (
            <ul className="flex flex-col gap-stack-sm">
              {info.subjectCounts.map((sc) => (
                <li key={sc.subject} className="flex flex-col gap-stack-xs">
                  <div className="flex items-baseline justify-between gap-inline-md text-body-1">
                    <LinkButton className="font-mono" onClick={() => onSubject(sc.subject)} title={t(($) => $.stream.messagesOn, { subject: sc.subject })}>
                      {sc.subject}
                    </LinkButton>
                    <span className="tabular-nums text-fg-muted">{formatShortCount(sc.messages)}</span>
                  </div>
                  <Progress aria-label={sc.subject} value={maxCount > 0 ? (sc.messages / maxCount) * 100 : 0} />
                </li>
              ))}
            </ul>
          )}
        </section>
      </aside>
    </div>
  );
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
        t(($) => $.count.messages, { count: info.state.messages }),
        formatSize(info.state.bytes),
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
              <Badge appearance="tint" variant="neutral">
                {c.storage} · {retentionName(c.retention)}
              </Badge>
            ) : null}
            {c?.sealed ? (
              <Badge appearance="tint" variant="warning">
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
          </TabsList>
          <TabsContent value="info" className="flex min-h-0 flex-1 flex-col">
            <InfoView
              info={info}
              onSubject={showSubject}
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
