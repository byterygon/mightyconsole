// `nats.server {}` (Mightyconsole spec §6.3 "Server", mockup frame nats-server): ServerInfo (id
// with a copy button, version, cluster, max payload, connect URLs, TLS, round trip), this
// client's connection, and the JetStream account's usage against its limits as meters, coloured by the
// profile's Near a limit thresholds (the Monitor's rule). With
// JetStream off, the screen says so; the JetStream groups of the tree say it too.
import { useCallback, useEffect, useRef, useState } from "react";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DescriptionList } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import { CopyButton, Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import type { NatsServerInfoOutput } from "@/gen/api";
import { ArrowClockwise, TableSimple } from "@/lib/icons";
import { monitorTitle } from "./monitor/MonitorTab";
import type { DescribedError, TabProps } from "../types";
import { fixed, formatCount, formatSize } from "./format";
import { useTranslation } from "react-i18next";
import { nearLimitOf } from "./monitor/rules";
import { Fact, Usage } from "./parts";

export { formatSize };

export function ServerTab({ profile, connId, client, active, useTabActions, note, openTab }: TabProps) {
  const { t } = useTranslation("nats");
  const [info, setInfo] = useState<NatsServerInfoOutput | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const generation = useRef(0);

  // `quiet`: the auto refresh (no skeleton, the figures stay on failure, which is thrown).
  const load = useCallback(async (quiet = false) => {
    if (connId === null) return;
    const mine = quiet ? generation.current : ++generation.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const out = await client.nats.server.info({ connId });
      if (mine === generation.current) setInfo(out);
    } catch (e) {
      if (mine !== generation.current) return;
      if (quiet) throw e;
      setError(note(e));
    } finally {
      if (!quiet && mine === generation.current) setLoading(false);
    }
  }, [client, connId, note]);
  useEffect(() => {
    void load();
  }, [load]);
  useTabActions({ refresh: () => void load() });
  const auto = useAutoRefresh({ kind: "nats.server", defaultMs: 0, active, enabled: connId !== null && !loading && info !== null, data: info, run: () => load(true), note });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const s = info?.server;
  const js = info?.jetstream ?? null;
  const near = nearLimitOf(profile.extras);
  const subtitle = s
    ? [profile.name, `NATS ${s.version}`, s.cluster ? t(($) => $.value.cluster, { name: s.cluster }) : null, info.connection.tls ? "TLS" : t(($) => $.server.noTls), t(($) => $.server.rtt, { ms: fixed(info.rttMs, 1) })].filter(Boolean).join(" · ")
    : profile.name;
  return (
    <Page>
      <PageHeader
        title={s ? s.serverName || s.serverId : t(($) => $.server.title)}
        adornment={
          s ? (
            <>
              <CopyButton value={s.serverId} what={t(($) => $.copy.serverId)} />
              <Badge appearance="tint" variant={js ? "success" : "neutral"}>
                {js ? t(($) => $.server.jetstreamOn) : t(($) => $.server.jetstreamOff)}
              </Badge>
            </>
          ) : null
        }
        subtitle={subtitle}
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="subtle" onClick={() => openTab({ kind: "nats.monitor", params: {}, title: monitorTitle() })}>
              <Icon icon={TableSimple} /> {monitorTitle()}
            </Button>
            <Button appearance="subtle" onClick={() => void load()} loading={loading}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
          </>
        }
      />
      <PageRegion className="gap-stack-lg overflow-auto px-inset-lg py-inset-md">
        {error ? <ErrorState error={error} onRetry={() => void load()} /> : null}
        {!s && loading ? <LoadingRows label={t(($) => $.server.loading)} /> : null}
        {s && info ? (
          <div className="flex flex-wrap gap-inline-xl">
            <section aria-label={t(($) => $.server.title)} className="flex min-w-panel-sm flex-1 flex-col gap-stack-sm">
              <h3 className="text-body-1-strong text-fg">{t(($) => $.server.title)}</h3>
              <DescriptionList>
                <Fact term={t(($) => $.server.id)}>
                  <span className="break-all font-mono">{s.serverId}</span>
                </Fact>
                <Fact term={t(($) => $.field.version)}>
                  {s.version}
                  {s.go ? ` · ${s.go}` : ""}
                </Fact>
                <Fact term={t(($) => $.term.clusterTitle)}>{s.cluster ?? t(($) => $.value.none)}</Fact>
                {s.domain ? <Fact term={t(($) => $.term.domain)}>{s.domain}</Fact> : null}
                <Fact term={t(($) => $.server.maxPayload)}>{formatSize(s.maxPayload)}</Fact>
                <Fact term={t(($) => $.field.headers)}>{s.headers ? t(($) => $.server.supported) : t(($) => $.server.notSupported)}</Fact>
                <Fact term={t(($) => $.server.connectUrls)}>
                  <span className="font-mono">{s.connectUrls.length > 0 ? s.connectUrls.join(", ") : t(($) => $.value.none)}</span>
                </Fact>
                <Fact term="TLS">{info.connection.tls ? t(($) => $.value.on) : s.tlsRequired ? t(($) => $.server.tlsRequired) : t(($) => $.value.off)}</Fact>
                <Fact term={t(($) => $.server.roundTrip)}>{t(($) => $.time.ms, { n: fixed(info.rttMs, 1) })}</Fact>
                {s.lameDuckMode ? <Fact term={t(($) => $.term.lameDuck)}>{t(($) => $.server.closingSoon)}</Fact> : null}
              </DescriptionList>
            </section>
            <section aria-label={t(($) => $.server.thisConnection)} className="flex min-w-panel-sm flex-1 flex-col gap-stack-sm">
              <h3 className="text-body-1-strong text-fg">{t(($) => $.server.thisConnection)}</h3>
              <DescriptionList>
                <Fact term={t(($) => $.field.name)}>
                  <span className="font-mono">{info.connection.name}</span> · id {s.clientId}
                </Fact>
                <Fact term={t(($) => $.connection.servers)}>
                  <span className="font-mono">{info.connection.servers.join(", ")}</span>
                </Fact>
                <Fact term={t(($) => $.connection.authentication)}>{info.connection.auth}</Fact>
                <Fact term={t(($) => $.consumer.state)}>{info.connection.state}</Fact>
                <Fact term={t(($) => $.term.messagesTitle)}>
                  {t(($) => $.server.inOut, { in: formatCount(info.connection.inMessages), out: formatCount(info.connection.outMessages) })}
                </Fact>
                <Fact term={t(($) => $.term.bytesTitle)}>
                  {t(($) => $.server.inOut, { in: formatSize(info.connection.inBytes), out: formatSize(info.connection.outBytes) })}
                </Fact>
                <Fact term={t(($) => $.server.connects)}>{formatCount(info.connection.connects)}</Fact>
              </DescriptionList>
            </section>
            <section aria-label={t(($) => $.server.account)} className="flex min-w-panel-sm basis-full flex-col gap-stack-sm">
              <h3 className="text-body-1-strong text-fg">{t(($) => $.server.account)}</h3>
              {js ? (
                <>
                  <Usage label={t(($) => $.field.storage)} used={js.storage} limit={js.limits.maxStorage} format={formatSize} near={near} />
                  <Usage label={t(($) => $.field.memory)} used={js.memory} limit={js.limits.maxMemory} format={formatSize} near={near} />
                  <Usage label={t(($) => $.term.streamsTitle)} used={js.streams} limit={js.limits.maxStreams} format={formatCount} near={near} />
                  <Usage label={t(($) => $.term.consumersTitle)} used={js.consumers} limit={js.limits.maxConsumers} format={formatCount} near={near} />
                  <p className="text-caption-1 text-fg-muted">
                    {t(($) => $.server.api, { calls: formatCount(js.apiTotal), errors: formatCount(js.apiErrors), domain: js.domain ?? t(($) => $.value.none) })}
                  </p>
                </>
              ) : (
                <p className="text-body-1 text-fg-muted">{info.jetstreamError ? <span lang="en">{info.jetstreamError}</span> : t(($) => $.server.noJetstream)}</p>
              )}
            </section>
          </div>
        ) : null}
      </PageRegion>
    </Page>
  );
}
