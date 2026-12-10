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
import { Icon } from "@/components/ui/icon";
import { CopyButton, NoticeContext, Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import type { NatsConsumerInfo, NatsRetention, NatsStreamConfig, NatsStreamState } from "@/gen/api";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useTabView } from "@/app/tab-view";
import { DeadLettersView } from "./monitor/DeadLetters";
import { Delete } from "@/lib/icons";
import { Pause, Play } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { DeleteConsumerDialog, PauseDialog, useAction } from "./JetStreamDialogs";
import { consumerKind } from "./StreamTab";
import { formatAgo, formatCount, formatDuration, formatUs } from "./format";
import { Trans, useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { Fact } from "./parts";
import { reloadStreams } from "./tree-data";
import { Gated, useGateFor } from "@/app/access-ui";

/** How often the screen reads the consumer again (§6.3). */
export const CONSUMER_REFRESH_MS = 2000;

const text = (v: unknown) => (typeof v === "string" ? v : "");

export function consumerTitle(params: Record<string, unknown>): string {
  return text(params["consumer"]) || i18n.t(($) => $.term.consumerTitle, { ns: "nats" });
}

/** Shares of the messages the stream holds, in percent. */
export interface Position {
  acked: number;
  delivered: number;
  rest: number;
}

/**
 * Where a consumer is in its stream, counted in messages: sequences have gaps after a delete or a
 * purge, so only the server's counts say what is left. null for a filtered consumer: nothing says
 * how many of the stream's messages its filter takes (DOC-21 Open question 45 (o)); and for any
 * consumer that does not start at the first message of a limits stream, where "not pending" is not
 * "acknowledged" (Open question 112 (c)).
 */
export function positionOf(state: Pick<NatsStreamState, "messages">, c: Pick<NatsConsumerInfo, "config" | "numPending" | "numAckPending">, retention: NatsRetention): Position | null {
  if (c.config.filterSubjects.length > 0 || c.config.deliver !== "all" || retention !== "limits") return null;
  const total = state.messages;
  if (total === 0) return { acked: 100, delivered: 0, rest: 0 };
  // The consumer and the stream are two reads, so the counts can pass the total for a moment.
  const rest = Math.min(total, c.numPending);
  const delivered = Math.min(total - rest, c.numAckPending);
  const pct = (n: number) => (n / total) * 100;
  return { acked: pct(total - rest - delivered), delivered: pct(delivered), rest: pct(rest) };
}

function PositionBar({ state, info, retention }: { state: NatsStreamState; info: NatsConsumerInfo; retention: NatsRetention }) {
  const { t } = useTranslation("nats");
  const p = positionOf(state, info, retention);
  const label = t(($) => $.consumer.positionLabel, { acked: String(info.ackFloor.stream), delivered: String(info.delivered.stream), first: String(state.firstSequence), last: String(state.lastSequence) });
  return (
    <section aria-label={t(($) => $.consumer.position)} className="flex max-w-panel-xl flex-col gap-stack-sm">
      <h3 className="text-body-1-strong text-fg">{t(($) => $.consumer.position)}</h3>
      {p ? (
        <div role="img" aria-label={label} className="flex h-inline-sm w-full overflow-hidden rounded-full bg-inset">
          <span data-part="acked" className="h-full bg-accent-compound" style={{ width: `${p.acked}%` }} />
          <span data-part="delivered" className="h-full bg-warning" style={{ width: `${p.delivered}%` }} />
        </div>
      ) : (
        <p className="text-body-1 text-fg tabular-nums">{t(($) => $.consumer.counts, { pending: formatCount(info.numPending), ackPending: formatCount(info.numAckPending) })}</p>
      )}
      <div className="flex flex-wrap justify-between gap-inline-md text-caption-1 text-fg-muted tabular-nums">
        <span>{t(($) => $.consumer.first, { sequence: String(state.firstSequence) })}</span>
        <span>
          {t(($) => $.consumer.floorAndDelivered, { floor: String(info.ackFloor.stream), delivered: String(info.delivered.stream) })}
        </span>
        <span>{t(($) => $.consumer.last, { sequence: String(state.lastSequence) })}</span>
      </div>
      {p ? (
        <div className="flex flex-wrap gap-inline-lg text-caption-1 text-fg-muted">
          <span className="flex items-center gap-inline-xs">
            <span aria-hidden="true" className="size-icon-xs rounded-full bg-accent-compound" /> {t(($) => $.consumer.legendAcked)}
          </span>
          <span className="flex items-center gap-inline-xs">
            <span aria-hidden="true" className="size-icon-xs rounded-full bg-warning" /> {t(($) => $.consumer.legendDelivered)}
          </span>
          <span className="flex items-center gap-inline-xs">
            <span aria-hidden="true" className="size-icon-xs rounded-full bg-inset" /> {t(($) => $.consumer.legendRest)}
          </span>
        </div>
      ) : (
        <p className="text-caption-1 text-fg-muted">
          {info.config.filterSubjects.length > 0 ? t(($) => $.consumer.filterNote) : retention !== "limits" ? t(($) => $.consumer.queueNote) : t(($) => $.consumer.startNote)}
        </p>
      )}
    </section>
  );
}

function Big({ term, value }: { term: string; value: number }) {
  return (
    <div className="flex flex-col gap-stack-xs">
      <span className="text-caption-1 text-fg-muted">{term}</span>
      <span className="text-subtitle-1 tabular-nums text-fg">{formatCount(value)}</span>
    </div>
  );
}

/** The Consumer tab's views; Info's place is `overview` (routes.ts). */
export const CONSUMER_VIEWS = ["info", "deadLetters"] as const;

export function ConsumerTab({ tab, profile, connId, client, active, useTabActions, note, openTab, navigate }: TabProps) {
  const { t } = useTranslation("nats");
  const deleteGate = useGateFor("nats.js.consumers.delete", t(($) => $.refusal.deleteConsumer), profile);
  const pauseGate = useGateFor("nats.js.consumers.pause", t(($) => $.refusal.pauseConsumer), profile);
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
  const [gone, setGone] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const action = useAction(note);
  const pauseAction = useAction(note);
  const [pausing, setPausing] = useState(false);
  const generation = useRef(0);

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
      if (quiet) throw e;
      setError(note(e));
    }
  }, [client, connId, stream, name, note]);
  useEffect(() => {
    void load();
  }, [load]);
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
        title={name}
        adornment={
          <>
            <CopyButton value={name} what={t(($) => $.copy.consumerName)} />
            {info ? (
              <Badge appearance="tint" variant="neutral">
                {consumerKind(info)}
              </Badge>
            ) : null}
            {info?.paused ? (
              <Badge appearance="tint" variant="warning">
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
            <Gated refusal={deleteGate}>
              <Button appearance="secondary" onClick={() => setDeleting(true)} disabled={!info || gone}>
                <Icon icon={Delete} /> {t(($) => $.action.delete)}
              </Button>
            </Gated>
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
        <TabsContent value="info" className="flex min-h-0 flex-1 flex-col border-t border-border-subtle">
          <PageRegion className="gap-stack-lg overflow-auto px-inset-lg py-inset-md">
            {error ? <ErrorState error={error} onRetry={() => void load()} onRefresh={() => openTab({ kind: "nats.stream", params: { stream, view: "consumers" }, title: stream })} /> : null}
            {!info && !error ? <LoadingRows label={t(($) => $.consumer.loading)} /> : null}
            {info && state && streamConfig && c ? (
              <>
                <div className="flex flex-wrap gap-inline-xl" aria-label={t(($) => $.consumer.state)}>
                  <Big term={t(($) => $.field.pending)} value={info.numPending} />
                  <Big term={t(($) => $.term.ackPending)} value={info.numAckPending} />
                  <Big term={t(($) => $.field.redelivered)} value={info.numRedelivered} />
                  <Big term={t(($) => $.consumer.waitingPulls)} value={info.numWaiting} />
                </div>
                <PositionBar state={state} info={info} retention={streamConfig.retention} />
                <div className="flex flex-wrap gap-inline-xl">
                  <DescriptionList aria-label={t(($) => $.field.configuration)} className="min-w-panel-xs flex-1">
                    <Fact term={t(($) => $.field.deliver)}>{c.deliver === "byStartSequence" ? t(($) => $.consumer.fromSequence, { sequence: String(c.startSequence ?? 0) }) : c.deliver === "byStartTime" ? t(($) => $.consumer.fromTime, { time: formatUs(c.startTimeUs) }) : c.deliver}</Fact>
                    <Fact term={t(($) => $.term.ack)}>{c.ackPolicy === "none" ? "none" : t(($) => $.consumer.policyWait, { policy: c.ackPolicy, wait: formatDuration(c.ackWaitMs) })}</Fact>
                    <Fact term={t(($) => $.term.maxDeliver)}>{c.maxDeliver !== undefined ? formatCount(c.maxDeliver) : t(($) => $.value.noLimit)}</Fact>
                    <Fact term={t(($) => $.term.maxAckPending)}>{c.maxAckPending !== undefined ? formatCount(c.maxAckPending) : t(($) => $.value.serverDefault)}</Fact>
                    <Fact term={t(($) => $.term.replay)}>{c.replay}</Fact>
                    {c.deliverSubject ? <Fact term={t(($) => $.field.deliverSubject)}>{[c.deliverSubject, c.deliverGroup ? t(($) => $.consumer.group, { group: c.deliverGroup }) : null, info.pushBound ? t(($) => $.consumer.listens) : t(($) => $.consumer.noListener)].filter(Boolean).join(" · ")}</Fact> : null}
                    {c.pauseUntilUs !== undefined && info.paused ? <Fact term={t(($) => $.consumer.pausedUntil)}>{formatUs(c.pauseUntilUs)}</Fact> : null}
                    {c.inactiveThresholdMs !== undefined ? <Fact term={t(($) => $.field.inactiveThreshold)}>{formatDuration(c.inactiveThresholdMs)}</Fact> : null}
                  </DescriptionList>
                  <DescriptionList aria-label={t(($) => $.consumer.sequences)} className="min-w-panel-xs flex-1">
                    <Fact term={t(($) => $.field.lastDelivered)}>{[t(($) => $.consumer.pair, { stream: String(info.delivered.stream), consumer: String(info.delivered.consumer) }), info.delivered.lastActiveUs ? formatAgo(info.delivered.lastActiveUs) : null].filter(Boolean).join(" · ")}</Fact>
                    <Fact term={t(($) => $.term.ackFloor)}>{[t(($) => $.consumer.pair, { stream: String(info.ackFloor.stream), consumer: String(info.ackFloor.consumer) }), info.ackFloor.lastActiveUs ? formatAgo(info.ackFloor.lastActiveUs) : null].filter(Boolean).join(" · ")}</Fact>
                    <Fact term={t(($) => $.field.created)}>{formatAgo(info.createdUs)}</Fact>
                    <Fact term={t(($) => $.field.replicas)}>{c.replicas !== undefined ? String(c.replicas) : t(($) => $.consumer.asStream)}</Fact>
                    {info.cluster?.leader ? <Fact term={t(($) => $.term.leaderTerm)}>{info.cluster.leader}</Fact> : null}
                  </DescriptionList>
                </div>
              </>
            ) : null}
          </PageRegion>
        </TabsContent>
        <TabsContent value="deadLetters" className="flex min-h-0 flex-1 flex-col border-t border-border-subtle">
          <DeadLettersView client={client} note={note} connId={connId} profile={profile} stream={stream} consumer={name} streamConfig={streamConfig} reload={reloads} onCount={setDeadCount} />
        </TabsContent>
      </Tabs>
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
              setDeleting(false);
              setGone(true);
              setError({ title: t(($) => $.toast.wasDeleted, { name }), kind: "NotFound" });
              void reloadStreams(connId, client);
            },
          )
        }
      />
    </Page>
  );
}
