// `kafka.cluster {}` (DOC-21 §7.3 "Cluster"): the cluster id, the controller and the brokers (id,
// host, port, rack, the controller badge; a broker in the metadata that cannot be reached shows
// why), then the chosen broker's configs (`kafka.brokers.configs`, sensitive values never sent)
// and its API versions.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { KafkaClusterInfo, KafkaConfigEntry } from "@/gen/api";
import { ArrowClockwise, ErrorCircle } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { DescribedError, TabProps } from "../types";
import { ConfigsTable } from "./ConfigsTable";

export function ClusterTab({ profile, connId, client, useTabActions, note }: TabProps) {
  const { t } = useTranslation("kafka");
  const [info, setInfo] = useState<KafkaClusterInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [configs, setConfigs] = useState<{ broker: number; entries: KafkaConfigEntry[] } | { broker: number; error: DescribedError } | null>(null);
  const generation = useRef(0);

  const load = useCallback(async () => {
    if (connId === null) return;
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const out = await client.kafka.cluster.describe({ connId });
      if (mine !== generation.current) return;
      setInfo(out);
      setChosen((c) => (c !== null && out.brokers.some((b) => b.id === c) ? c : (out.brokers.find((b) => !b.error)?.id ?? null)));
    } catch (e) {
      if (mine === generation.current) setError(note(e));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [client, connId, note]);
  useEffect(() => {
    void load();
  }, [load]);
  useTabActions({ refresh: () => void load() });

  useEffect(() => {
    if (connId === null || chosen === null) return undefined;
    let live = true;
    setConfigs(null);
    client.kafka.brokers.configs({ connId, brokerId: chosen }).then(
      (entries) => live && setConfigs({ broker: chosen, entries }),
      (e: unknown) => live && setConfigs({ broker: chosen, error: note(e) }),
    );
    return () => {
      live = false;
    };
  }, [client, connId, chosen, note, info]);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const broker = info?.brokers.find((b) => b.id === chosen);
  return (
    <Page>
      <PageHeader
        title={t(($) => $.cluster.title)}
        adornment={info ? <CopyButton value={info.clusterId} what={t(($) => $.cluster.clusterId)} /> : null}
        subtitle={info ? [profile.name, info.clusterId, t(($) => $.cluster.controllerIs, { id: info.controllerId })].join(" · ") : profile.name}
        actions={
          <Button appearance="subtle" onClick={() => void load()} loading={loading}>
            <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
          </Button>
        }
      />
      <PageRegion className="mt-stack-md gap-stack-lg overflow-auto pb-inset-md">
        {error ? (
          <div className="px-inset-lg">
            <ErrorState error={error} onRetry={() => void load()} />
          </div>
        ) : null}
        {!info && loading ? <LoadingRows label={t(($) => $.cluster.loading)} /> : null}
        {info ? (
          <Table aria-label={t(($) => $.cluster.brokers)} className={cn("shrink-0", gutterTable)}>
            <TableHeader>
              <TableRow>
                <TableHead>{t(($) => $.cluster.broker)}</TableHead>
                <TableHead>{t(($) => $.cluster.host)}</TableHead>
                <TableHead align="end">{t(($) => $.cluster.port)}</TableHead>
                <TableHead>{t(($) => $.cluster.rack)}</TableHead>
                <TableHead>{t(($) => $.cluster.state)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {info.brokers.map((b) => (
                <TableRow key={b.id} selected={b.id === chosen}>
                  <TableCell>
                    <span className="flex items-center gap-inline-sm">
                      <Button appearance="transparent" size="small" aria-pressed={b.id === chosen} onClick={() => setChosen(b.id)} className="font-mono tabular-nums">
                        {b.id}
                      </Button>
                      {b.id === info.controllerId ? (
                        <Badge appearance="tint" variant="info">
                          {t(($) => $.cluster.controller)}
                        </Badge>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell className="font-mono">{b.host}</TableCell>
                  <TableCell align="end" className="tabular-nums">
                    {b.port}
                  </TableCell>
                  <TableCell>{b.rack ?? t(($) => $.value.none)}</TableCell>
                  <TableCell>
                    {b.error ? (
                      <span className="flex items-center gap-inline-xs text-danger-fg">
                        <Icon icon={ErrorCircle} /> <span lang="en">{b.error}</span>
                      </span>
                    ) : (
                      t(($) => $.cluster.reachable)
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
        {broker ? (
          <section aria-label={t(($) => $.cluster.brokerConfigs, { id: broker.id })} className="flex shrink-0 flex-col gap-stack-sm">
            <h3 className="px-inset-lg text-subtitle-2 text-fg">{t(($) => $.cluster.brokerConfigs, { id: broker.id })}</h3>
            {configs === null || configs.broker !== broker.id ? <LoadingRows label={t(($) => $.cluster.loadingConfigs)} /> : "error" in configs ? <div className="px-inset-lg"><ErrorState error={configs.error} /></div> : <ConfigsTable entries={configs.entries} label={t(($) => $.cluster.brokerConfigs, { id: broker.id })} />}
            {broker.apiVersions.length > 0 ? (
              <details className="px-inset-lg">
                <summary className="cursor-pointer text-body-1 text-fg-muted">{t(($) => $.cluster.apiVersions, { count: broker.apiVersions.length })}</summary>
                <Table aria-label={t(($) => $.cluster.apiVersions, { count: broker.apiVersions.length })} className="mt-stack-sm">
                  <TableHeader>
                    <TableRow>
                      <TableHead align="end">{t(($) => $.cluster.apiKey)}</TableHead>
                      <TableHead>{t(($) => $.cluster.api)}</TableHead>
                      <TableHead align="end">{t(($) => $.cluster.versions)}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {broker.apiVersions.map((v) => (
                      <TableRow key={v.key}>
                        <TableCell align="end" className="tabular-nums">
                          {v.key}
                        </TableCell>
                        <TableCell className="font-mono">{v.name}</TableCell>
                        <TableCell align="end" className="tabular-nums">
                          {v.min}–{v.max}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </details>
            ) : null}
          </section>
        ) : null}
      </PageRegion>
    </Page>
  );
}
