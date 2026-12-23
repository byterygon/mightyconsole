// `nats.consumer { stream, consumer }` (§6.3 "Consumer", mockup frame nats-consumer): pending, ack
// pending, redelivered and waiting pulls large; where the consumer is in the stream, as one bar of its
// messages (acknowledged, delivered and not acknowledged, not yet delivered: DOC-21 Open question
// 45 (o)) or, with a filter, as the server's counts; the configuration and the last delivered and ack floor sequences
// (stream and consumer) below. Refreshes every 2 s by default (the shared auto refresh control) while the tab is shown.
// A second view, Dead letters (DOC-28 §3.7, TSK-192), lists the messages it gave up on.
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DescriptionList } from "@/components/ui/description-list";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { describeError } from "@/app/messages";
import { CopyButton, NoticeContext, Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import type { NatsConsumerInfo, NatsRetention, NatsStreamConfig, NatsStreamState } from "@/gen/api";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { linkTo, useTabView } from "@/app/tab-view";
import { DeadLettersView } from "./monitor/DeadLetters";
import { ArrowCounterclockwise, Delete, Edit, MoreHorizontal, Pause, Play } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { ConsumerSheet } from "./ConsumerSheet";
import { ConfirmDialog, DeleteConsumerDialog, PauseDialog, useAction } from "./JetStreamDialogs";
import { PriorityGroups } from "./PriorityGroups";
import { ConsumerResetDialog, type ResetChoice } from "./ConsumerResetDialog";
import { levelReason, useServerLevel } from "./api-level";
import { consumerKind } from "./StreamTab";
import { formatCount, formatDuration, formatUs } from "./format";
import { Trans, useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { Ago, Fact, Gone, isMissing, useReloadWhenShown } from "./parts";
import { ConsumerOverview } from "./ConsumerOverview";
import { HealthRulesSheet } from "./monitor/HealthRulesSheet";
import { useConsumerRow } from "./monitor/useConsumerRow";
export { positionOf, type Position } from "./consumer-position";
import { reloadStreams } from "./tree-data";
import { Gated, deniedItem, useGateFor } from "@/app/access-ui";

/** How often the screen reads the consumer again (§6.3). */
export const CONSUMER_REFRESH_MS = 2000;

const text = (v: unknown) => (typeof v === "string" ? v : "");

export function consumerTitle(params: Record<string, unknown>): string {
  return text(params["consumer"]) || i18n.t(($) => $.term.consumerTitle, { ns: "nats" });
}

/** The Consumer tab's views; Info's place is `overview` (routes.ts). */
export const CONSUMER_VIEWS = ["info", "deadLetters"] as const;

export function ConsumerTab({ tab, profile, connId, client, active, useTabActions, note, openTab, go: goProp, navigate, updateProfile }: TabProps) {
  const { t } = useTranslation("nats");
  const deleteGate = useGateFor("nats.js.consumers.delete", t(($) => $.refusal.deleteConsumer), profile);
  const pauseGate = useGateFor("nats.js.consumers.pause", t(($) => $.refusal.pauseConsumer), profile);
  const editGate = useGateFor("nats.js.consumers.update", t(($) => $.refusal.editConsumer), profile);
  const unpinGate = useGateFor("nats.js.consumers.unpin", t(($) => $.refusal.unpinConsumer), profile);
  const stepDownGate = useGateFor("nats.js.consumers.stepDown", t(($) => $.refusal.stepDownLeader), profile);
  const resetGate = useGateFor("nats.js.consumers.reset", t(($) => $.refusal.resetConsumer), profile);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const stream = text(tab.params["stream"]);
  const name = text(tab.params["consumer"]);
  const notify = useContext(NoticeContext);
  const [info, setInfo] = useState<NatsConsumerInfo | null>(null);
  const [state, setState] = useState<NatsStreamState | null>(null);
  const [streamConfig, setStreamConfig] = useState<NatsStreamConfig | null>(null);
  const [view, setView] = useTabView({ tab, navigate }, CONSUMER_VIEWS, "info");
  const [deadCount, setDeadCount] = useState<number | null>(null);
  const [reloads, setReloads] = useState(0);
  const [error, setError] = useState<DescribedError | null>(null);
  // Without its stream a consumer is gone too.
  const gone = isMissing(error, "consumer", "stream");
  const [deleting, setDeleting] = useState(false);
  const action = useAction(note);
  const pauseAction = useAction(note);
  const [pausing, setPausing] = useState(false);
  // The group and its pinned client as they were when Unpin was pressed.
  const [unpinning, setUnpinning] = useState<{ group: string; client: string } | null>(null);
  const unpinAction = useAction(note);
  const [steppingDown, setSteppingDown] = useState(false);
  const [resetting, setResetting] = useState(false);
  const resetAction = useAction(note);
  const level = useServerLevel(client, connId ?? "", connId !== null);
  // Reset is NATS 2.14's (OQ 156): off with the version, never hidden; the server refuses it too.
  const resetWhy = levelReason("2.14", level, profile.name);
  const stepDownAction = useAction(note);
  const [editing, setEditing] = useState(false);
  const generation = useRef(0);
  const [rulesOpen, setRulesOpen] = useState(false);
  const { row } = useConsumerRow(client, connId, stream, name, active && !gone, note);
  // A filtered consumer's share of the stream needs the messages its filter takes: read once a minute and on Refresh (Open question 136).
  const filterKey = (info?.config.filterSubjects ?? []).join("\u0000");
  const wantsCount = filterKey !== "" && info?.config.deliver === "all" && streamConfig?.retention === "limits";
  const [filtered, setFiltered] = useState<number | null>(null);
  useEffect(() => {
    if (!wantsCount || connId === null) {
      setFiltered(null);
      return undefined;
    }
    let stale = false;
    const read = () =>
      client.nats.js.streams
        .info({ connId, stream, subjectsFilter: filterKey.split("\u0000") })
        .then((r) => !stale && setFiltered(r.filteredMessages ?? null))
        .catch(() => !stale && setFiltered(null));
    void read();
    const timer = setInterval(() => void read(), 60_000);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [client, connId, stream, wantsCount, filterKey, reloads]);

  // The consumer no longer exists: its figures and dialogs go, and an answer still on its way is dropped.
  const markGone = useCallback((described: DescribedError) => {
    generation.current += 1;
    setDeleting(false);
    setPausing(false);
    setUnpinning(null);
    setSteppingDown(false);
    setResetting(false);
    setEditing(false);
    setInfo(null);
    setError(described);
  }, []);
  // `quiet`: the auto refresh (the figures stay on failure, which is thrown).
  const load = useCallback(async (quiet = false) => {
    if (connId === null || stream === "" || name === "") return;
    const mine = quiet ? generation.current : ++generation.current;
    try {
      const [c, s] = await Promise.all([client.nats.js.consumers.info({ connId, stream, consumer: name }), client.nats.js.streams.info({ connId, stream })]);
      if (mine !== generation.current) return;
      setInfo(c);
      setState(s.state);
      setStreamConfig(s.config);
      setError(null);
    } catch (e) {
      if (mine !== generation.current) return;
      // Deleted elsewhere, found by a refresh or by the auto refresh.
      const missing = isMissing(describeError(e), "consumer", "stream");
      if (quiet && !missing) throw e;
      const described = note(e);
      if (missing) markGone(described);
      else setError(described);
    }
  }, [client, connId, stream, name, note, markGone]);
  useEffect(() => {
    void load();
  }, [load]);
  useReloadWhenShown(gone, active, load);
  // Polled every 2 s before the shared control: that stays the default (TSK-107, TSK-224).
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: CONSUMER_REFRESH_MS, active, enabled: !gone && info !== null, data: info, run: () => load(true), note });
  useTabActions({
    refresh: () => {
      void load();
      setReloads((n) => n + 1);
    },
    pause: auto.togglePause,
  });

  const resume = () =>
    void pauseAction.run(
      async () => setInfo(await client.nats.js.consumers.resume({ connId: connId ?? "", stream, consumer: name })),
      () => notify({ title: t(($) => $.consumer.resumedToast, { name }), type: "success" }),
    );
  const pauseUntil = (untilUs: number) =>
    void pauseAction.run(
      async () => setInfo(await client.nats.js.consumers.pause({ connId: connId ?? "", stream, consumer: name, untilUs })),
      () => {
        setPausing(false);
        notify({ title: t(($) => $.consumer.pausedToast, { name, time: formatUs(untilUs) }), type: "success" });
      },
    );

  const unpin = () => {
    if (unpinning === null) return;
    const { group } = unpinning;
    void unpinAction.run(
      async () => setInfo(await client.nats.js.consumers.unpin({ connId: connId ?? "", stream, consumer: name, group })),
      () => {
        setUnpinning(null);
        notify({ title: t(($) => $.priority.unpinnedToast, { group, name }), type: "success" });
      },
    );
  };

  const stepDown = () =>
    void stepDownAction.run(
      async () => {
        const moved = await client.nats.js.consumers.stepDown({ connId: connId ?? "", stream, consumer: name });
        setInfo(moved);
        notify({ title: t(($) => $.clusterOps.consumerStepped, { name, leader: moved.cluster?.leader ?? "" }), type: "success" });
      },
      () => setSteppingDown(false),
    );

  const reset = (to: ResetChoice, sequence?: number) =>
    void resetAction.run(
      async () => {
        const out = await client.nats.js.consumers.reset({ connId: connId ?? "", stream, consumer: name, to, ...(sequence === undefined ? {} : { sequence }) });
        setInfo(out.consumer);
        // The stream's counts move with the consumer's position.
        setReloads((n) => n + 1);
        notify({ title: t(($) => $.reset.done, { name, sequence: formatCount(out.resetSeq) }), type: "success" });
      },
      () => setResetting(false),
    );

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const c = info?.config;
  const subtitle = c
    ? [
        t(($) => $.consumer.of, { stream }),
        c.filterSubjects.length > 0 ? t(($) => $.consumer.filter, { subjects: c.filterSubjects.join(", ") }) : t(($) => $.consumer.everySubject),
        c.ackPolicy === "none" ? t(($) => $.consumer.noAcks) : t(($) => $.consumer.ack, { policy: c.ackPolicy }),
        c.ackPolicy === "none" ? null : t(($) => $.consumer.ackWait, { wait: formatDuration(c.ackWaitMs) }),
        c.maxDeliver !== undefined ? t(($) => $.consumer.maxDeliver, { max: String(c.maxDeliver) }) : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : t(($) => $.consumer.of, { stream });
  return (
    <Page>
      <PageHeader
        wrapActions
        title={name}
        adornment={
          <>
            <CopyButton value={name} what={t(($) => $.copy.consumerName)} />
            {info ? (
              <Badge className="shrink-0" appearance="tint" variant="neutral">
                {consumerKind(info)}
              </Badge>
            ) : null}
            {info?.paused ? (
              <Badge className="shrink-0" appearance="tint" variant="warning">
                {info.pauseRemainingMs !== undefined ? t(($) => $.consumer.pausedLeft, { left: formatDuration(info.pauseRemainingMs) }) : t(($) => $.consumer.pausedOnServer)}
              </Badge>
            ) : null}
          </>
        }
        subtitle={subtitle}
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Gated refusal={pauseGate}>
              {info?.paused ? (
                <>
                  <Button appearance="primary" onClick={resume} disabled={gone || pauseAction.busy}>
                    <Icon icon={Play} /> {t(($) => $.action.resume)}
                  </Button>
                  <Button appearance="secondary" onClick={() => setPausing(true)} disabled={gone}>
                    {t(($) => $.action.changeEnd)}
                  </Button>
                </>
              ) : (
                <Button appearance="secondary" onClick={() => setPausing(true)} disabled={!info || gone}>
                  <Icon icon={Pause} /> {t(($) => $.action.pause)}
                </Button>
              )}
            </Gated>
            <Gated refusal={editGate}>
              <Button appearance="secondary" onClick={() => setEditing(true)} disabled={!info || gone}>
                <Icon icon={Edit} /> {t(($) => $.action.edit)}
              </Button>
            </Gated>
            <DropdownMenu>
              <DropdownMenuTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.action.more, { name })} disabled={!info || gone} />}>
                <Icon icon={MoreHorizontal} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setResetting(true)} disabled={resetWhy !== null} title={resetWhy ?? undefined} {...deniedItem(resetGate)}>
                  <Icon icon={ArrowCounterclockwise} /> {t(($) => $.reset.action)}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setDeleting(true)} {...deniedItem(deleteGate)}>
                  <Icon icon={Delete} /> {t(($) => $.consumer.deleteAction)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      <Tabs value={view} onValueChange={(v) => setView(v as (typeof CONSUMER_VIEWS)[number])} className="mt-stack-md flex min-h-0 flex-1 flex-col">
        <TabsList aria-label={t(($) => $.consumer.views)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-item]:first-child]:-ms-inline-md [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md">
          <TabsTrigger value="info">{t(($) => $.term.info)}</TabsTrigger>
          <TabsTrigger value="deadLetters" {...(deadCount !== null ? { count: deadCount, showZero: true } : {})}>
            {t(($) => $.deadLetters.title)}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="info" className="flex min-h-0 flex-1 flex-col">
          <PageRegion className="gap-stack-lg overflow-auto px-inset-lg py-inset-md">
            {gone ? <Gone name={name} onBack={() => go(isMissing(error, "stream") ? { kind: "nats.streams", params: {}, title: t(($) => $.term.streamsTitle) } : { kind: "nats.stream", params: { stream, view: "consumers" }, title: stream })} /> : error ? <ErrorState error={error} onRetry={() => void load()} onRefresh={() => void load()} /> : null}
            {!info && !error ? <LoadingRows label={t(($) => $.consumer.loading)} /> : null}
            {info && state && streamConfig && c ? (
              <>
                <ConsumerOverview info={info} state={state} retention={streamConfig.retention} filtered={filtered} row={row} onRules={() => setRulesOpen(true)} />
                {c.priorityPolicy ? <PriorityGroups info={info} gate={unpinGate} disabled={gone} onUnpin={setUnpinning} /> : null}
                <div className="flex flex-wrap gap-inline-xl">
                  <DescriptionList aria-label={t(($) => $.field.configuration)} className="min-w-panel-xs flex-1">
                    <Fact term={t(($) => $.field.deliver)}>{c.deliver === "byStartSequence" ? t(($) => $.consumer.fromSequence, { sequence: String(c.startSequence ?? 0) }) : c.deliver === "byStartTime" ? t(($) => $.consumer.fromTime, { time: formatUs(c.startTimeUs) }) : c.deliver}</Fact>
                    <Fact term={t(($) => $.term.ack)}>{c.ackPolicy === "none" ? "none" : t(($) => $.consumer.policyWait, { policy: c.ackPolicy, wait: formatDuration(c.ackWaitMs) })}</Fact>
                    <Fact term={t(($) => $.term.maxDeliver)}>{c.maxDeliver !== undefined ? formatCount(c.maxDeliver) : t(($) => $.value.noLimit)}</Fact>
                    <Fact term={t(($) => $.term.maxAckPending)}>{c.maxAckPending === undefined ? t(($) => $.value.serverDefault) : c.maxAckPending === -1 ? t(($) => $.value.noLimit) : formatCount(c.maxAckPending)}</Fact>
                    <Fact term={t(($) => $.term.replay)}>{c.replay}</Fact>
                    {c.deliverSubject ? <Fact term={t(($) => $.field.deliverSubject)}>{[c.deliverSubject, c.deliverGroup ? t(($) => $.consumer.group, { group: c.deliverGroup }) : null, info.pushBound ? t(($) => $.consumer.listens) : t(($) => $.consumer.noListener)].filter(Boolean).join(" · ")}</Fact> : null}
                    {c.pauseUntilUs !== undefined && info.paused ? <Fact term={t(($) => $.consumer.pausedUntil)}>{formatUs(c.pauseUntilUs)}</Fact> : null}
                    {c.inactiveThresholdMs !== undefined ? <Fact term={t(($) => $.field.inactiveThreshold)}>{formatDuration(c.inactiveThresholdMs)}</Fact> : null}
                  </DescriptionList>
                  <DescriptionList aria-label={t(($) => $.consumer.sequences)} className="min-w-panel-xs flex-1">
                    <Fact term={t(($) => $.cx.consumerSequence)}>{t(($) => $.cx.deliveredAndFloor, { delivered: String(info.delivered.consumer), floor: String(info.ackFloor.consumer) })}</Fact>
                    <Fact term={t(($) => $.cx.streamSequences, { stream })}>{t(($) => $.cx.sequencesOf, { first: String(state.firstSequence), last: String(state.lastSequence) })}</Fact>
                    <Fact term={t(($) => $.field.created)}><Ago us={info.createdUs} /></Fact>
                    <Fact term={t(($) => $.field.replicas)}>{c.replicas !== undefined ? String(c.replicas) : t(($) => $.consumer.asStream)}</Fact>
                    {info.cluster?.leader ? (
                      <Fact term={t(($) => $.term.leaderTerm)}>
                        <span className="inline-flex items-center gap-inline-sm">
                          {info.cluster.leader}
                          <Gated refusal={stepDownGate}>
                            <Button appearance="secondary" size="small" onClick={() => setSteppingDown(true)} disabled={gone || info.cluster.replicas.length === 0} title={info.cluster.replicas.length === 0 ? t(($) => $.clusterOps.stepDownOne) : undefined}>
                              {t(($) => $.clusterOps.stepDown)}
                            </Button>
                          </Gated>
                        </span>
                      </Fact>
                    ) : null}
                  </DescriptionList>
                </div>
              </>
            ) : null}
          </PageRegion>
        </TabsContent>
        <TabsContent value="deadLetters" className="flex min-h-0 flex-1 flex-col">
          <DeadLettersView client={client} note={note} connId={connId} profile={profile} stream={stream} consumer={name} streamConfig={streamConfig} reload={reloads} onCount={setDeadCount} />
        </TabsContent>
      </Tabs>
      {info ? (
        <ConsumerSheet
          open={editing}
          onOpenChange={setEditing}
          stream={stream}
          profileName={profile.name}
          connId={connId}
          client={client}
          consumer={info}
          onEdited={(saved) => {
            setInfo(saved);
            notify({ title: t(($) => $.consumer.edited, { name }), type: "success" });
          }}
        />
      ) : null}
      <HealthRulesSheet open={rulesOpen} onOpenChange={setRulesOpen} stream={stream} consumers={[name]} existing={new Set([stream])} profile={profile} updateProfile={updateProfile} note={note} />
      <PauseDialog
        open={pausing}
        onOpenChange={(o) => {
          setPausing(o);
          pauseAction.clear();
        }}
        stream={stream}
        name={name}
        push={c?.deliverSubject !== undefined}
        busy={pauseAction.busy}
        error={pauseAction.error}
        onPause={pauseUntil}
      />
      <ConfirmDialog
        open={unpinning !== null}
        onOpenChange={(o) => {
          if (!o) setUnpinning(null);
          unpinAction.clear();
        }}
        title={t(($) => $.priority.unpinTitle, { group: unpinning?.group ?? "", name })}
        description={t(($) => $.priority.unpinBody, { id: unpinning?.client ?? "" })}
        confirm={t(($) => $.priority.unpinConfirm)}
        danger={false}
        disabled={false}
        busy={unpinAction.busy}
        error={unpinAction.error}
        onConfirm={unpin}
      />
      <ConfirmDialog
        open={steppingDown}
        onOpenChange={(o) => {
          setSteppingDown(o);
          stepDownAction.clear();
        }}
        title={t(($) => $.clusterOps.consumerStepTitle, { name, leader: info?.cluster?.leader ?? "" })}
        description={t(($) => $.clusterOps.consumerStepBody)}
        confirm={t(($) => $.clusterOps.stepConfirm)}
        danger={false}
        disabled={false}
        busy={stepDownAction.busy}
        error={stepDownAction.error}
        onConfirm={stepDown}
      />
      {info && state && streamConfig ? (
        <ConsumerResetDialog
          open={resetting}
          onOpenChange={(o) => {
            setResetting(o);
            resetAction.clear();
          }}
          info={info}
          state={state}
          retention={streamConfig.retention}
          stream={stream}
          profileName={profile.name}
          busy={resetAction.busy}
          error={resetAction.error}
          onReset={reset}
        />
      ) : null}
      <DeleteConsumerDialog
        open={deleting}
        onOpenChange={(o) => {
          setDeleting(o);
          action.clear();
        }}
        stream={stream}
        name={name}
        profileName={profile.name}
        busy={action.busy}
        error={action.error}
        onDelete={() =>
          void action.run(
            async () => {
              await client.nats.js.consumers.delete({ connId, stream, consumer: name });
              notify({ title: t(($) => $.consumer.deleted, { name, stream }), type: "success" });
            },
            () => {
              markGone({ title: t(($) => $.gone.title, { name }), kind: "NotFound", resource: "consumer" });
              void reloadStreams(connId, client);
            },
          )
        }
      />
    </Page>
  );
}
