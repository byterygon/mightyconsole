// `k8s.top { context, namespace? }` (DOC-21 Open question 88, mockups t-top and t-none): `kubectl
// top` in a tab. CPU and memory of the nodes and pods now, from `k8s.metrics.top`, polled every 15 s
// while the tab is shown (the Metrics API has no watch), Pause stops it. Meters compare a node with
// its allocatable and a pod with its limits: amber from 75%, red from 90%. No history, no chart.
// One namespace narrows the pods and leaves the nodes out (Open question 105). A Metrics API that
// is missing or down gets its own state.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isRpcError } from "@byterygon/ambidex";
import { Meter } from "@base-ui/react/meter";
import { columnWidths } from "@/app/table-prefs";
import { AccessPage, useGateFor } from "@/app/access-ui";
import { CopyButton, LinkButton, Page, PageBar, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, EmptyLine, ErrorState, LoadingRows } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { useActiveClock, useActiveInterval } from "@/app/while-active";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState, EmptyStateActions, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import { Select, SelectItem } from "@/components/ui/select";
import { Stat, StatDescription, StatLabel, StatValue } from "@/components/ui/stat";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { K8sPodTop, K8sTopOutput, ToolError } from "@/gen/api";
import { ArrowClockwise, Open, Pause, Play, PlugDisconnected } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { TabProps } from "../types";
import { useContextConn } from "./contexts";
import { TREE_GROUPS } from "./model";

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** How often Top asks again: metrics-server's window. */
export const TOP_EVERY_MS = 15_000;

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

/** Memory as kubectl reads it: `471Mi`, `3.10 GiB` from 1 GiB. */
export function formatMemory(bytes: number): string {
  return bytes >= GiB ? `${(bytes / GiB).toFixed(2)} GiB` : `${Math.round(bytes / MiB)}Mi`;
}

/** `used` of `of` in whole percent, or null without both. */
export function percentOf(used: number | null | undefined, of: number | null | undefined): number | null {
  return used == null || of == null || of === 0 ? null : Math.round((used / of) * 100);
}

/** The meter's tone: amber from 75%, red from 90%. */
export function toneOf(pct: number): "ok" | "warn" | "bad" {
  return pct >= 90 ? "bad" : pct >= 75 ? "warn" : "ok";
}

const FILL = { ok: "bg-accent-compound", warn: "bg-warning", bad: "bg-danger" } as const;
const PCT = { ok: "text-fg-muted", warn: "text-warning-fg", bad: "text-danger-fg" } as const;

/** Usage against a limit: a track and the percent, the tone by how near the limit it is. */
export function UsageMeter({ pct, label }: { pct: number; label: string }) {
  const tone = toneOf(pct);
  return (
    <Meter.Root value={Math.min(pct, 100)} aria-label={label} className="flex w-field items-center gap-inline-sm">
      <Meter.Track className="h-track flex-1 overflow-hidden rounded-full bg-inset">
        <Meter.Indicator className={cn("h-full rounded-full", FILL[tone])} />
      </Meter.Track>
      <span className={cn("w-inline-xl shrink-0 text-end text-caption-1 tabular-nums", PCT[tone])}>{pct}%</span>
    </Meter.Root>
  );
}

/** Whether `e` is the Metrics API's own failure (missing or down). */
function metricsFailure(e: unknown): { missing: boolean; message: string } | null {
  if (!isRpcError(e)) return null;
  const details = (e.details ?? undefined) as Partial<ToolError> | undefined;
  return details?.resource === "metrics" ? { missing: details.kind === "NotFound", message: details.message ?? e.message } : null;
}

const POD = TREE_GROUPS.flatMap((g) => g.kinds).find((k) => k.group === "" && k.resource === "pods")!;
const NODE = TREE_GROUPS.flatMap((g) => g.kinds).find((k) => k.group === "" && k.resource === "nodes")!;
const DEPLOYMENT = TREE_GROUPS.flatMap((g) => g.kinds).find((k) => k.group === "apps" && k.resource === "deployments")!;

export function TopTab({ tab, profile, connId: profileConn, client, note, active, navigate, openTab, go: goProp }: TabProps) {
  const { t } = useTranslation("k8s");
  const context = text(tab.params["context"]);
  const namespace = text(tab.params["namespace"]);
  const conn = useContextConn(client, profile.id, profileConn, context);
  const connId = conn.connId;
  const [top, setTop] = useState<K8sTopOutput | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [at, setAt] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [find, setFind] = useState("");
  const [containers, setContainers] = useState(false);
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const refusal = useGateFor("k8s.metrics.top", t(($) => $.top.what), profile, { namespace: namespace || undefined, context });
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const now = useActiveClock(active, !paused);

  const load = useCallback(async () => {
    if (connId === null) return;
    setBusy(true);
    try {
      setTop(await client.k8s.metrics.top({ connId, namespace: namespace || null }));
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setAt(Date.now());
      setBusy(false);
    }
  }, [client, connId, namespace]);

  useEffect(() => {
    setTop(null);
    void load();
  }, [load]);
  useActiveInterval(() => void load(), TOP_EVERY_MS, active, !paused && connId !== null);

  useEffect(() => {
    if (connId === null) return;
    client.k8s.resources.list({ connId, gvr: { group: "", version: "v1", resource: "namespaces" }, namespace: null, labelSelector: null, fieldSelector: null, limit: null, continue: null }).then(
      (out) => setNamespaces(out.rows.map((r) => r.name)),
      () => setNamespaces([]),
    );
  }, [client, connId]);

  if (profileConn === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  if (conn.error) return <div className="p-inset-lg"><ErrorState error={note(conn.error)} /></div>;
  if (refusal) return <AccessPage refusal={refusal} title={t(($) => $.top.mayNot)} />;

  const setNamespace = (next: string) => navigate?.({ kind: tab.kind, params: { ...tab.params, namespace: next }, title: tab.title }, { replace: true });
  const place = (kind: typeof POD, name: string, ns?: string) => ({ kind: "k8s.object", params: { context, ...kind, ...(ns ? { namespace: ns } : {}), name }, title: name });
  const failure = metricsFailure(error);
  const subtitle = [
    "metrics.k8s.io/v1beta1",
    t(($) => $.top.every),
    namespace || t(($) => $.list.allNamespaces),
    context,
  ].join(" · ");
  const actions = (
    <>
      {failure ? null : (
        <Button appearance="subtle" onClick={() => setPaused((p) => !p)}>
          <Icon icon={paused ? Play : Pause} /> {paused ? t(($) => $.action.resume, { ns: "common" }) : t(($) => $.action.pause, { ns: "common" })}
        </Button>
      )}
      <Button appearance="subtle" onClick={() => void load()} loading={busy}>
        <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
      </Button>
    </>
  );
  const header = (
    <PageHeader
      title={t(($) => $.top.title)}
      adornment={failure ? undefined : <Badge appearance="tint" variant={paused ? "warning" : "success"}>{paused ? t(($) => $.top.paused) : t(($) => $.top.live)}</Badge>}
      subtitle={subtitle}
      actions={actions}
    />
  );

  if (failure) {
    return (
      <Page>
        {header}
        <PageRegion>
          <EmptyState>
            <EmptyStateIcon>
              <Icon icon={PlugDisconnected} />
            </EmptyStateIcon>
            <EmptyStateTitle>{failure.missing ? t(($) => $.top.missingTitle) : t(($) => $.top.downTitle)}</EmptyStateTitle>
            <EmptyStateDescription>{failure.missing ? t(($) => $.top.missingLine) : t(($) => $.top.downLine, { message: failure.message })}</EmptyStateDescription>
            <EmptyStateActions>
              <Button appearance="primary" onClick={() => void load()} loading={busy}>
                <Icon icon={ArrowClockwise} /> {t(($) => $.action.retry, { ns: "common" })}
              </Button>
              {failure.missing ? null : (
                <Button appearance="secondary" onClick={(e) => go(place(DEPLOYMENT, "metrics-server", "kube-system"), e)}>
                  <Icon icon={Open} /> {t(($) => $.top.openMetricsServer)}
                </Button>
              )}
              <CopyButton value={failure.message} what={t(($) => $.top.details)} />
            </EmptyStateActions>
          </EmptyState>
        </PageRegion>
      </Page>
    );
  }

  const needle = find.trim().toLowerCase();
  const pods = (top?.pods ?? []).filter((p) => !needle || p.name.toLowerCase().includes(needle)).sort((a, b) => (b.cpuMillis ?? -1) - (a.cpuMillis ?? -1));
  const nodes = top?.nodes ?? null;
  const sum = (values: (number | null)[]) => values.reduce<number>((s, v) => s + (v ?? 0), 0);
  const near = (top?.pods ?? []).filter((p) => Math.max(percentOf(p.memoryBytes, p.memoryLimitBytes) ?? 0, percentOf(p.cpuMillis, p.cpuLimitMillis) ?? 0) >= 90);
  const nextIn = at === null || paused ? null : Math.max(0, Math.ceil((at + TOP_EVERY_MS - now) / 1000));
  const nsOptions = ["", ...[...new Set([namespace, ...namespaces])].filter(Boolean).sort()];
  const usage = (used: number | null, of: number | null, label: string) => {
    const pct = percentOf(used, of);
    return pct === null ? <span className="text-fg-muted">{t(($) => $.top.noLimit)}</span> : <UsageMeter pct={pct} label={label} />;
  };
  const podRow = (p: K8sPodTop) => (
    <TableRow key={`${p.namespace}/${p.name}`}>
      <TableCell>
        <LinkButton className="font-mono" place={place(POD, p.name, p.namespace)} onOpen={(e) => go(place(POD, p.name, p.namespace), e)}>
          {p.name}
        </LinkButton>
      </TableCell>
      <TableCell className="text-fg-muted">{p.namespace}</TableCell>
      {p.cpuMillis === null ? (
        <TableCell colSpan={4} className="text-fg-muted">
          {p.reason ? t(($) => $.top.noSampleReason, { reason: p.reason }) : t(($) => $.top.noSample)}
        </TableCell>
      ) : (
        <>
          <TableCell className="font-mono">{p.cpuMillis}m</TableCell>
          <TableCell>{usage(p.cpuMillis, p.cpuLimitMillis, t(($) => $.top.cpuOfLimit))}</TableCell>
          <TableCell className="font-mono">{p.memoryBytes === null ? "—" : formatMemory(p.memoryBytes)}</TableCell>
          <TableCell>{usage(p.memoryBytes, p.memoryLimitBytes, t(($) => $.top.memoryOfLimit))}</TableCell>
        </>
      )}
    </TableRow>
  );

  return (
    <Page>
      {header}
      <PageBar aria-label={t(($) => $.top.options)}>
        <SearchInput aria-label={t(($) => $.list.find)} value={find} onValueChange={setFind} placeholder={t(($) => $.list.find)} className="max-w-panel-sm" />
        <Select<string>
          aria-label={t(($) => $.list.namespace)}
          className="w-auto min-w-panel-xs max-w-panel-sm"
          items={nsOptions.map((n) => ({ value: n, label: n || t(($) => $.list.allNamespaces) }))}
          value={namespace}
          onValueChange={(v) => setNamespace(v ?? "")}
        >
          {nsOptions.map((n) => (
            <SelectItem key={n || "*"} value={n}>
              {n || t(($) => $.list.allNamespaces)}
            </SelectItem>
          ))}
        </Select>
        <label className="flex items-center gap-inline-sm text-body-1 text-fg">
          <Checkbox checked={containers} onCheckedChange={(c) => setContainers(c === true)} /> {t(($) => $.top.containers)}
        </label>
        <span className="flex-1" />
        {at !== null && top ? (
          <span className="text-body-1 text-fg-muted">
            {nextIn === null ? t(($) => $.top.sampledAt, { time: new Date(at).toLocaleTimeString() }) : t(($) => $.top.sampledNext, { time: new Date(at).toLocaleTimeString(), seconds: nextIn })}
          </span>
        ) : null}
      </PageBar>
      <PageRegion className="overflow-auto">
        {error ? (
          <div className="px-inset-lg py-stack-sm">
            <ErrorState error={note(error)} />
          </div>
        ) : null}
        {top === null ? (
          <LoadingRows label={t(($) => $.top.loading)} />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-inline-md px-inset-lg py-stack-md md:grid-cols-4">
              {nodes ? (
                <>
                  <Stat size="sm">
                    <StatLabel>CPU</StatLabel>
                    <StatValue>{(sum(nodes.map((n) => n.cpuMillis)) / 1000).toFixed(2)}</StatValue>
                    <StatDescription>{t(($) => $.top.ofCores, { n: sum(nodes.map((n) => n.cpuAllocatableMillis)) / 1000 })}</StatDescription>
                  </Stat>
                  <Stat size="sm">
                    <StatLabel>{t(($) => $.top.memory)}</StatLabel>
                    <StatValue>{formatMemory(sum(nodes.map((n) => n.memoryBytes)))}</StatValue>
                    <StatDescription>{t(($) => $.top.of, { n: formatMemory(sum(nodes.map((n) => n.memoryAllocatableBytes))) })}</StatDescription>
                  </Stat>
                  <Stat size="sm">
                    <StatLabel>{t(($) => $.top.pods)}</StatLabel>
                    <StatValue>{sum(nodes.map((n) => n.pods))}</StatValue>
                    <StatDescription>{t(($) => $.top.of, { n: sum(nodes.map((n) => n.podCapacity)) })}</StatDescription>
                  </Stat>
                </>
              ) : (
                <Stat size="sm">
                  <StatLabel>{t(($) => $.top.pods)}</StatLabel>
                  <StatValue>{top.pods.length}</StatValue>
                  <StatDescription>{t(($) => $.top.noNodes)}</StatDescription>
                </Stat>
              )}
              <Stat size="sm">
                <StatLabel>{t(($) => $.top.near)}</StatLabel>
                <StatValue>{near.length}</StatValue>
                <StatDescription>{near[0] ? t(($) => $.top.nearFirst, { pod: near[0].name, count: near.length }) : t(($) => $.top.nearNone)}</StatDescription>
              </Stat>
            </div>
            {nodes ? (
              <section aria-label={t(($) => $.top.nodes)} className="pb-stack-md">
                <h2 className="px-inset-lg pb-stack-xs text-body-1-strong">{t(($) => $.top.nodes)}</h2>
                <Table aria-label={t(($) => $.top.nodes)} className={gutterTable} {...columnWidths("k8s.top.nodes")}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t(($) => $.top.name)}</TableHead>
                      <TableHead>{t(($) => $.top.status)}</TableHead>
                      <TableHead>CPU</TableHead>
                      <TableHead>{t(($) => $.top.cpuOfAllocatable)}</TableHead>
                      <TableHead>{t(($) => $.top.memory)}</TableHead>
                      <TableHead>{t(($) => $.top.memoryOfAllocatable)}</TableHead>
                      <TableHead>{t(($) => $.top.pods)}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {nodes.map((n) => (
                      <TableRow key={n.name}>
                        <TableCell>
                          <LinkButton className="font-mono" place={place(NODE, n.name)} onOpen={(e) => go(place(NODE, n.name), e)}>
                            {n.name}
                          </LinkButton>
                        </TableCell>
                        <TableCell>
                          <Badge appearance="tint" variant={n.ready ? "success" : "danger"}>
                            {n.ready ? "Ready" : "NotReady"}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono">{n.cpuMillis === null ? "—" : `${n.cpuMillis}m`}</TableCell>
                        <TableCell>{usage(n.cpuMillis, n.cpuAllocatableMillis, t(($) => $.top.cpuOfAllocatable))}</TableCell>
                        <TableCell className="font-mono">{n.memoryBytes === null ? "—" : formatMemory(n.memoryBytes)}</TableCell>
                        <TableCell>{usage(n.memoryBytes, n.memoryAllocatableBytes, t(($) => $.top.memoryOfAllocatable))}</TableCell>
                        <TableCell className="tabular-nums">{n.podCapacity === null ? n.pods : `${n.pods} / ${n.podCapacity}`}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </section>
            ) : null}
            <section aria-label={t(($) => $.top.pods)} className="pb-stack-md">
              <div className="flex items-baseline gap-inline-md px-inset-lg pb-stack-xs">
                <h2 className="text-body-1-strong">{t(($) => $.top.pods)}</h2>
                <span className="flex-1" />
                <span className="text-body-1 text-fg-muted">{t(($) => $.top.finishedLeftOut)}</span>
              </div>
              <Table aria-label={t(($) => $.top.pods)} className={gutterTable} {...columnWidths("k8s.top.pods")}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t(($) => $.top.name)}</TableHead>
                    <TableHead>{t(($) => $.list.namespace)}</TableHead>
                    <TableHead>CPU</TableHead>
                    <TableHead>{t(($) => $.top.cpuOfLimit)}</TableHead>
                    <TableHead>{t(($) => $.top.memory)}</TableHead>
                    <TableHead>{t(($) => $.top.memoryOfLimit)}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pods.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6}>
                        <EmptyLine>{needle ? t(($) => $.list.noneFound, { find }) : t(($) => $.top.noPods)}</EmptyLine>
                      </TableCell>
                    </TableRow>
                  ) : (
                    pods.flatMap((p) => [
                      podRow(p),
                      ...(containers && p.containers.length > 1
                        ? p.containers.map((c) => (
                            <TableRow key={`${p.namespace}/${p.name}/${c.name}`} className="text-fg-muted">
                              <TableCell className="ps-inset-xl font-mono">{c.name}</TableCell>
                              <TableCell />
                              <TableCell className="font-mono">{c.cpuMillis === null ? "—" : `${c.cpuMillis}m`}</TableCell>
                              <TableCell>{usage(c.cpuMillis, c.cpuLimitMillis, t(($) => $.top.cpuOfLimit))}</TableCell>
                              <TableCell className="font-mono">{c.memoryBytes === null ? "—" : formatMemory(c.memoryBytes)}</TableCell>
                              <TableCell>{usage(c.memoryBytes, c.memoryLimitBytes, t(($) => $.top.memoryOfLimit))}</TableCell>
                            </TableRow>
                          ))
                        : []),
                    ])
                  )}
                </TableBody>
              </Table>
            </section>
          </>
        )}
      </PageRegion>
    </Page>
  );
}
