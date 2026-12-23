// `temporal.namespaces {}` (Mightyconsole spec §9.3 "Namespaces", TSK-92): every namespace of the
// cluster in a table; the selected one in a side pane with its settings (`DescribeNamespace`) and
// its search attributes, which are what the query bar suggests in it. Buttons open that
// namespace's Workflows, Workers and Schedules. Read only: registering and changing namespaces is
// cluster administration (spec §9.4).
import { linkTo } from "@/app/tab-view";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import { Resizable, ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { CopyButton, Page, PageHeader, PageRegion, gutterTable, LinkButton } from "@/app/page";
import { placeButton, usePlaceLinks } from "@/app/place-link";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { cn } from "@/lib/cn";
import type { NamespaceDetail, NamespaceSummary, SearchAttributesOutput } from "@/gen/api";
import { ArrowClockwise, CalendarClock, Flash, List, Server } from "@/lib/icons";
import type { DescribedError, LinkEvent, TabPlace, TabProps } from "../types";
import { formatBytes } from "./format";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { namedNamespaceOf } from "./profile";

/** "30 days", "36 hours", "" when unknown. */
export function formatRetention(seconds: number | undefined): string {
  if (seconds === undefined || seconds <= 0) return "";
  const days = seconds / 86_400;
  if (Number.isInteger(days)) return i18n.t(($) => $.namespaces.days, { ns: "temporal", count: days });
  return i18n.t(($) => $.namespaces.hours, { ns: "temporal", count: Math.round(seconds / 3_600) });
}

export { formatBytes };

const STATE_VARIANT: Record<string, "success" | "warning" | "danger" | "neutral"> = { Registered: "success", Deprecated: "warning", Deleted: "danger" };

export function NamespacesTab({ tab, navigate, profile, connId, client, active, useTabActions, note, openTab, go: goProp }: TabProps) {
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });

  const [rows, setRows] = useState<NamespaceSummary[]>([]);
  const { t } = useTranslation("temporal");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const named = namedNamespaceOf(profile);
  // The row picked, else the namespace the profile names, else the first: always one the cluster has.
  const selected = [picked, named].find((name) => rows.some((n) => n.name === name)) ?? rows[0]?.name;
  // The server version for the subtitle ("server 1.28.1"); nothing when the call fails.
  const [server, setServer] = useState<string | null>(null);
  useEffect(() => {
    if (connId === null) return undefined;
    let live = true;
    client.temporal.info({ connId }).then(
      (info) => live && setServer(info.serverVersion || null),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, connId]);
  const generation = useRef(0);
  const sort = useTableSort<NamespaceSummary>({ tab, navigate }, "namespaces", {
    name: (n) => n.name,
    state: (n) => n.state,
    retention: (n) => n.retentionSecs,
    description: (n) => n.description,
    global: (n) => n.isGlobal,
  });

  // `quiet`: the auto refresh (no skeleton, the rows stay on failure, which is thrown).
  const load = useCallback(async (quiet = false) => {
    if (connId === null) return;
    const mine = quiet ? generation.current : ++generation.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const list = await client.temporal.namespaces.list({ connId });
      if (mine === generation.current) setRows(list);
    } catch (e) {
      if (mine !== generation.current) return;
      if (quiet) throw e;
      setRows([]);
      setError(note(e));
    } finally {
      if (!quiet && mine === generation.current) setLoading(false);
    }
  }, [client, connId, note]);

  useEffect(() => {
    void load();
  }, [load]);
  useTabActions({ refresh: () => void load() });
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: 0, active, enabled: connId !== null && !loading, data: rows, run: () => load(true), note });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  return (
    <Page>
      <PageHeader
        title={t(($) => $.namespaces.title)}
        subtitle={[t(($) => $.namespaces.subtitle, { profile: profile.name, count: rows.length }), server ? t(($) => $.namespaces.server, { version: server }) : ""].filter(Boolean).join(" · ")}
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="subtle" onClick={() => void load()} loading={loading && rows.length > 0}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.namespaces.refresh)}
            </Button>
          </>
        }
      />
      <PageRegion>
        {error ? <ErrorState error={error} onRetry={() => void load()} /> : null}
        {loading && rows.length === 0 ? (
          <LoadingRows label={t(($) => $.namespaces.loading)} />
        ) : rows.length === 0 && !error ? (
          <EmptyPart icon={List} title={t(($) => $.namespaces.empty)} className="px-inset-lg" />
        ) : rows.length > 0 ? (
          <Resizable orientation="horizontal" className="min-h-0 flex-1" aria-label={t(($) => $.namespaces.region)}>
            <ResizablePanel defaultSize={52.7} minSize={30} className="flex min-h-0 flex-col">
              <Table aria-label={t(($) => $.namespaces.title)} className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths("temporal.namespaces")}>
                <TableHeader>
                  <TableRow>
                    <TableHead {...sort.head("name")}>{t(($) => $.namespaces.name)}</TableHead>
                    <TableHead {...sort.head("state")}>{t(($) => $.namespaces.state)}</TableHead>
                    <TableHead {...sort.head("retention")}>{t(($) => $.namespaces.retention)}</TableHead>
                    <TableHead {...sort.head("description")}>{t(($) => $.namespaces.description)}</TableHead>
                    <TableHead {...sort.head("global")}>{t(($) => $.namespaces.global)}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sort.rows(rows).map((n) => (
                    <TableRow key={n.name} selected={n.name === selected} className="group">
                      <TableCell>
                        <span className="flex items-center gap-inline-xs">
                          <LinkButton aria-pressed={n.name === selected} onClick={() => setPicked(n.name)}>
                            {n.name}
                          </LinkButton>
                          {n.name === named ? <Badge appearance="tint" variant="neutral">{t(($) => $.namespaces.profileBadge)}</Badge> : null}
                          <CopyButton value={n.name} what={t(($) => $.noun.namespace)} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge appearance="tint" variant={STATE_VARIANT[n.state] ?? "neutral"}>{n.state}</Badge>
                      </TableCell>
                      <TableCell>{formatRetention(n.retentionSecs)}</TableCell>
                      <TableCell>{n.description ? n.description : <span className="text-fg-muted">—</span>}</TableCell>
                      <TableCell>{n.isGlobal ? t(($) => $.namespaces.yes) : t(($) => $.namespaces.no)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel defaultSize={47.3} minSize={25} className="flex min-h-0 flex-col">
              <NamespacePane key={selected} namespace={selected ?? ""} connId={connId} client={client} note={note} go={go} />
            </ResizablePanel>
          </Resizable>
        ) : null}
      </PageRegion>
    </Page>
  );
}

function NamespacePane({ namespace, connId, client, note, go }: { namespace: string; connId: string; client: TabProps["client"]; note: TabProps["note"]; go: (place: TabPlace, event?: LinkEvent) => void }) {
  const [detail, setDetail] = useState<NamespaceDetail | null>(null);
  const [attributes, setAttributes] = useState<SearchAttributesOutput | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [d, a] = await Promise.all([client.temporal.namespaces.describe({ connId, namespace }), client.temporal.namespaces.searchAttributes({ connId, namespace }).catch(() => null)]);
      setDetail(d);
      setAttributes(a);
    } catch (e) {
      setError(note(e));
    }
  }, [client, connId, namespace, note]);

  useEffect(() => {
    void load();
  }, [load]);

  const links = usePlaceLinks();
  const { t } = useTranslation("temporal");
  const open = (kind: string, what: string, params: Record<string, unknown> = {}) => {
    const place = { kind, params: { namespace, ...params }, title: t(($) => $.nav.inNamespace, { what, namespace }) };
    return placeButton(links, place, (event?: LinkEvent) => go(place, event));
  };

  return (
    <aside aria-label={t(($) => $.namespaces.pane, { name: namespace })} className="flex min-h-0 flex-1 flex-col gap-stack-md overflow-auto px-inset-lg py-inset-md">
      <div className="flex flex-col gap-stack-xs">
        <h3 className="flex items-center gap-inline-md text-body-1-strong text-fg">
          {namespace}
          <CopyButton value={namespace} what={t(($) => $.noun.namespace)} />
        </h3>
        {detail ? (
          <p className="flex items-center gap-inline-xs text-body-1 text-fg-muted">
            {t(($) => $.namespaces.id)}{" "}
            <span className="font-mono text-code" title={detail.id}>
              {shortId(detail.id)}
            </span>
            <CopyButton value={detail.id} what={t(($) => $.noun.namespaceId)} />
          </p>
        ) : null}
      </div>
      {error ? <ErrorState error={error} onRetry={() => void load()} /> : null}
      {!detail && !error ? <LoadingRows label={t(($) => $.namespaces.loadingOne, { name: namespace })} /> : null}
      {detail ? (
        <DescriptionList layout="aligned" aria-label={t(($) => $.namespaces.settings)}>
          <Item term={t(($) => $.namespaces.state)}>{detail.state}</Item>
          <Item term={t(($) => $.namespaces.retention)}>{formatRetention(detail.retentionSecs) || "—"}</Item>
          <Item term={t(($) => $.namespaces.historyArchival)}>{detail.historyArchival.enabled ? detail.historyArchival.uri || t(($) => $.namespaces.enabled) : t(($) => $.namespaces.disabled)}</Item>
          <Item term={t(($) => $.namespaces.visibilityArchival)}>{detail.visibilityArchival.enabled ? detail.visibilityArchival.uri || t(($) => $.namespaces.enabled) : t(($) => $.namespaces.disabled)}</Item>
          <Item term={t(($) => $.namespaces.owner)}>{detail.ownerEmail || "—"}</Item>
          <Item term={t(($) => $.namespaces.global)}>{detail.isGlobal ? t(($) => $.namespaces.activeIn, { cluster: detail.activeCluster }) : detail.activeCluster ? t(($) => $.namespaces.notGlobalIn, { cluster: detail.activeCluster }) : t(($) => $.namespaces.no)}</Item>
          {detail.clusters.length > 1 ? <Item term={t(($) => $.namespaces.clusters)}>{detail.clusters.join(", ")}</Item> : null}
          {detail.limits.blobSizeLimitError !== undefined ? <Item term={t(($) => $.namespaces.payloadLimit)}>{formatBytes(detail.limits.blobSizeLimitError)}</Item> : null}
          {detail.capabilities.length > 0 ? <Item term={t(($) => $.namespaces.features)}>{detail.capabilities.map(capabilityLabel).join(", ")}</Item> : null}
          {detail.description ? <Item term={t(($) => $.namespaces.description)}>{detail.description}</Item> : null}
        </DescriptionList>
      ) : null}
      {attributes ? (
        <section className="flex flex-col gap-stack-md" aria-label={t(($) => $.namespaces.searchAttributes)}>
          <div className="flex flex-col gap-stack-xs">
            <h3 className="text-body-1-strong text-fg">{t(($) => $.namespaces.searchAttributes)}</h3>
            <p className="text-body-1 text-fg-muted">{attributes.fallback ? t(($) => $.namespaces.suggestsFallback, { reason: attributes.fallback }) : t(($) => $.namespaces.suggests)}</p>
          </div>
          <Table aria-label={t(($) => $.namespaces.searchAttributes)} className={cn("-mx-inset-lg w-auto", gutterTable)} {...columnWidths("temporal.searchAttributes")}>
            <TableHeader>
              <TableRow>
                <TableHead>{t(($) => $.namespaces.name)}</TableHead>
                <TableHead>{t(($) => $.namespaces.type)}</TableHead>
                <TableHead>{t(($) => $.namespaces.kind)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {attributes.attributes.map((a) => (
                <TableRow key={a.name}>
                  <TableCell>
                    <span className="font-mono text-code">{a.name}</span>
                  </TableCell>
                  <TableCell>{a.valueType}</TableCell>
                  <TableCell>{a.custom ? t(($) => $.namespaces.custom) : <span className="text-fg-muted">{t(($) => $.namespaces.builtIn)}</span>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
      {detail ? (
        <div className="flex flex-wrap gap-inline-md">
          <Button appearance="secondary" {...open("temporal.workflows", t(($) => $.namespaces.workflows), { query: "" })}>
            <Icon icon={Flash} /> {t(($) => $.namespaces.workflows)}
          </Button>
          <Button appearance="secondary" {...open("temporal.workers", t(($) => $.namespaces.workers))}>
            <Icon icon={Server} /> {t(($) => $.namespaces.workers)}
          </Button>
          <Button appearance="secondary" {...open("temporal.schedules", t(($) => $.namespaces.schedules))}>
            <Icon icon={CalendarClock} /> {t(($) => $.namespaces.schedules)}
          </Button>
        </div>
      ) : null}
    </aside>
  );
}

/** "6a1f0c3e-…-9b72": a long ID shortened as the mockup shows it; the whole one is its title and its copy. */
function shortId(id: string): string {
  return id.length > 16 ? `${id.slice(0, 8)}-…-${id.slice(-4)}` : id;
}

function Item({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <DescriptionListItem>
      <DescriptionListTerm>{term}</DescriptionListTerm>
      <DescriptionListDetails>{children}</DescriptionListDetails>
    </DescriptionListItem>
  );
}

/** "standaloneActivities" → "standalone activities". */
export const capabilityLabel = (name: string): string => name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
