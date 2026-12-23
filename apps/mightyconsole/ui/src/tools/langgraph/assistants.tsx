// Assistants (grouped by graph) and an assistant's Graph, Schemas, Config and Versions (spec §11.2,
// §11.2.1; the Graph's node pane and Versions are TSK-96).
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import type { LinkEvent } from "../types";
import { linkTo } from "@/app/tab-view";
import { useEffect, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import { JsonView } from "@/app/json-view";
import { RelativeTime } from "@/components/ui/relative-time";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyButton, LinkButton, PageBar, PageHeader, gutterTable } from "@/app/page";
import { PlaceRowButton, placeButton, usePlaceLinks } from "@/app/place-link";
import { SearchInput } from "@/components/ui/search-input";
import { Select, SelectItem } from "@/components/ui/select";
import { EmptyPart, ErrorState, LoadingRows, NoMatch } from "@/app/states";
import { useTabView } from "@/app/tab-view";
import { cn } from "@/lib/cn";
import type * as api from "@/gen/api";
import { Add, ArrowClockwise, Braces, History } from "@/lib/icons";
import type { TabProps } from "../types";
import { GraphPanel, type XrayChoice, xrayOf } from "./assistant-graph";
import { SchemasPanel } from "./assistant-schemas";
import { VersionsPanel } from "./assistant-versions";
import { shortId, useLoad } from "./shared";

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Every assistant, grouped by graph id, with a graph and a text filter; a row opens the assistant. */
export function AssistantsTab({ tab, navigate, profile, connId, client, active, useTabActions, note, openTab, go: goProp }: TabProps) {
  const { t } = useTranslation("langgraph");
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const { data, error, loading, reload, refresh } = useLoad(connId ? () => client.langgraph.assistants.search({ connId, graphId: null, metadata: null, limit: 1000, offset: null }) : null, [connId], note);
  useTabActions({ refresh: () => void reload() });
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: 0, active, enabled: connId !== null && !loading && data !== null, data, run: refresh, note });
  const [graphFilter, setGraphFilter] = useState<string>(ANY_GRAPH);
  const [query, setQuery] = useState("");
  const sort = useTableSort<api.Assistant>({ tab, navigate }, "assistants", {
    name: (a) => a.name,
    assistantId: (a) => a.assistantId,
    version: (a) => a.version,
    updated: (a) => Date.parse(a.updatedAt ?? ""),
    description: (a) => a.description,
  });
  const graphs = useMemo(() => [...new Set((data ?? []).map((a) => a.graphId))].sort((a, b) => a.localeCompare(b)), [data]);
  const groups = useMemo(() => {
    const words = query.trim().toLowerCase();
    const byGraph = new Map<string, api.Assistant[]>();
    for (const a of data ?? []) {
      if (graphFilter !== ANY_GRAPH && a.graphId !== graphFilter) continue;
      if (words && !`${a.name} ${a.description ?? ""} ${a.assistantId}`.toLowerCase().includes(words)) continue;
      byGraph.set(a.graphId, [...(byGraph.get(a.graphId) ?? []), a]);
    }
    return [...byGraph.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [data, graphFilter, query]);
  const assistantPlace = (a: api.Assistant) => ({ kind: "langgraph.assistant", params: { assistantId: a.assistantId, name: a.name }, title: t(($) => $.nav.assistantOn, { name: a.name, profile: profile.name }) });
  const open = (a: api.Assistant, event?: LinkEvent) => go(assistantPlace(a), event);
  const graphItems = { [ANY_GRAPH]: t(($) => $.assistants.anyGraph), ...Object.fromEntries(graphs.map((g) => [g, t(($) => $.assistants.graphIs, { graph: g })])) };
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-label={tab.title}>
      <PageHeader
        title={t(($) => $.nav.assistants)}
        subtitle={[profile.name, data ? t(($) => $.assistants.summary, { assistants: t(($) => $.count.assistant, { count: data.length }), graphs: t(($) => $.count.graph, { count: graphs.length }) }) : null].filter(Boolean).join(" · ")}
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="subtle" loading={loading} onClick={() => void reload()}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
            </Button>
          </>
        }
      />
      <PageBar aria-label={t(($) => $.assistants.filters)}>
        <Select aria-label={t(($) => $.assistants.graph)} value={graphFilter} onValueChange={(v) => setGraphFilter((v as string) ?? ANY_GRAPH)} items={graphItems}>
          {Object.entries(graphItems).map(([id, label]) => (
            <SelectItem key={id} value={id}>
              {label}
            </SelectItem>
          ))}
        </Select>
        <SearchInput aria-label={t(($) => $.assistants.filterByName)} placeholder={t(($) => $.assistants.filterByName)} value={query} onValueChange={setQuery} className="min-w-0 flex-1" />
      </PageBar>
      <div className="mt-stack-md flex min-h-0 flex-1 flex-col overflow-auto border-t border-border-subtle">
        {error ? <ErrorState error={error} onRetry={() => void reload()} onRefresh={() => void reload()} /> : null}
        {loading && data === null ? <LoadingRows label={t(($) => $.assistants.loading)} /> : null}
        {data !== null && data.length === 0 ? <EmptyPart icon={Braces} title={t(($) => $.assistants.none)} className="px-inset-lg" /> : null}
        {data !== null && data.length > 0 && groups.length === 0 ? (
          <NoMatch
            title={query.trim() ? t(($) => $.assistants.noMatchFor, { filter: query.trim() }) : t(($) => $.assistants.noMatch)}
            onClear={() => {
              setQuery("");
              setGraphFilter(ANY_GRAPH);
            }}
            className="px-inset-lg"
          />
        ) : null}
        {groups.length > 0 ? (
          <Table aria-label={t(($) => $.nav.assistants)} className={gutterTable} {...columnWidths("langgraph.assistants")}>
            <TableHeader>
              <TableRow>
                <TableHead {...sort.head("name")}>{t(($) => $.column.name)}</TableHead>
                <TableHead {...sort.head("assistantId")}>{t(($) => $.column.assistantId)}</TableHead>
                <TableHead align="end" {...sort.head("version")}>{t(($) => $.column.version)}</TableHead>
                <TableHead {...sort.head("updated")}>{t(($) => $.column.updated)}</TableHead>
                <TableHead {...sort.head("description")}>{t(($) => $.column.description)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.flatMap(([graph, list]) => [
                <TableRow key={`graph:${graph}`} data-group="">
                  <TableCell colSpan={5} className="text-caption-1 text-fg-muted">
                    <Trans t={t} i18nKey={($) => $.assistants.groupGraph} values={{ graph }} components={{ b: <span className="text-caption-1-strong text-fg" /> }} />
                  </TableCell>
                </TableRow>,
                ...sort.rows(list).map((a) => (
                  <TableRow key={a.assistantId} onDoubleClick={(e) => open(a, e)}>
                    <TableCell>
                      <span className="flex items-center gap-inline-xs">
                        <LinkButton place={assistantPlace(a)} onOpen={(e) => open(a, e)}>{a.name}</LinkButton>
                        <PlaceRowButton place={assistantPlace(a)} />
                        <CopyButton value={a.assistantId} what={t(($) => $.copy.assistantId)} />
                      </span>
                    </TableCell>
                    <TableCell className="font-mono text-code" title={a.assistantId}>
                      {shortId(a.assistantId)}
                    </TableCell>
                    <TableCell className="text-end">{a.version !== undefined ? `v${a.version}` : ""}</TableCell>
                    <TableCell>{a.updatedAt ? <RelativeTime date={a.updatedAt} /> : null}</TableCell>
                    <TableCell className="max-w-panel-sm truncate" title={a.description ?? undefined}>
                      {a.description ?? ""}
                    </TableCell>
                  </TableRow>
                )),
              ])}
            </TableBody>
          </Table>
        ) : null}
        {/* The search asks for at most 1,000. */}
        {(data?.length ?? 0) >= 1000 && sort.active ? <p className="px-inset-lg py-inset-xs text-body-1 text-warning-fg">{t(($) => $.table.sortedLoadedOnly, { ns: "common" })}</p> : null}
      </div>
    </div>
  );
}

const ANY_GRAPH = "any";

/** The assistant's sections, the view words of its URL (DOC-21 §3.7). */
export const ASSISTANT_VIEWS = ["graph", "schemas", "config", "versions"] as const;

/** One assistant (DOC-21 §11.2.1): its graph with the node pane, schemas, config and versions. */
export function AssistantTab({ tab, profile, connId, client, useTabActions, note, openTab, navigate, go: goProp }: TabProps) {
  const { t } = useTranslation("langgraph");
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const toast = useToast();
  const [section, setSection] = useTabView({ tab, navigate }, ASSISTANT_VIEWS, "graph");
  const assistantId = text(tab.params["assistantId"]);
  const [xray, setXray] = useState<XrayChoice>("1");
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const assistant = useLoad(connId ? () => client.langgraph.assistants.get({ connId, assistantId }) : null, [connId, assistantId], note);
  const graph = useLoad(connId ? () => client.langgraph.assistants.graph({ connId, assistantId, xray: xrayOf(xray) }) : null, [connId, assistantId, xray], note);
  const schemas = useLoad(connId ? () => client.langgraph.assistants.schemas({ connId, assistantId }) : null, [connId, assistantId], note);
  const versions = useLoad(connId ? () => client.langgraph.assistants.versions({ connId, assistantId, limit: 20, offset: null }) : null, [connId, assistantId], note);
  // Read from the runs' checkpoints on the server: only once the Graph is shown.
  const [statsWanted, setStatsWanted] = useState(section === "graph");
  useEffect(() => {
    if (section === "graph") setStatsWanted(true);
  }, [section]);
  const stats = useLoad(connId && statsWanted ? () => client.langgraph.assistants.nodeStats({ connId, assistantId, runs: 50 }) : null, [connId, assistantId, statsWanted], note);
  const reload = () => {
    void assistant.reload();
    void graph.reload();
    void schemas.reload();
    void versions.reload();
    if (statsWanted) void stats.reload();
  };
  useTabActions({ refresh: reload });
  const a = assistant.data;
  const links = usePlaceLinks();
  const threadsPlace = { kind: "langgraph.threads", params: {}, title: t(($) => $.nav.threads) };
  const threadPlace = (threadId: string, input?: string) => ({ kind: "langgraph.thread", params: { threadId, ...(input ? { input } : {}) }, title: t(($) => $.nav.threadOn, { id: shortId(threadId), profile: profile.name }) });
  const openThread = (threadId: string, event?: LinkEvent, input?: string) => go(threadPlace(threadId, input), event);
  /** A new thread that names this assistant, so its Run form starts with it. */
  const newThread = async (input?: string) => {
    if (!connId || !a) return;
    setCreating(true);
    try {
      const thread = await client.langgraph.threads.create({ connId, metadata: { assistant_id: a.assistantId, graph_id: a.graphId } });
      // "Start a thread with it": the example input goes into the new thread's Run form.
      openThread(thread.threadId, undefined, input);
    } catch (e) {
      toast.add({ title: t(($) => $.assistant.notCreated), description: note(e).title, type: "error" });
    } finally {
      setCreating(false);
    }
  };
  const schemaCount = schemas.data ? [schemas.data.inputSchema, schemas.data.outputSchema, schemas.data.stateSchema, schemas.data.configSchema, schemas.data.contextSchema].filter((x) => x !== undefined && x !== null).length : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title={a?.name ?? (typeof tab.params["name"] === "string" ? tab.params["name"] : t(($) => $.assistant.title))}
        adornment={
          a ? (
            <>
              <CopyButton value={a.assistantId} what={t(($) => $.copy.assistantId)} />
              {a.version !== undefined ? (
                <Badge appearance="tint" variant="neutral">
                  v{a.version}
                </Badge>
              ) : null}
            </>
          ) : null
        }
        subtitle={
          a ? (
            <>
              <Trans t={t} i18nKey={($) => $.assistant.subtitle} values={{ graph: a.graphId, id: shortId(a.assistantId) }} components={{ b: <span className="text-body-1-strong text-fg" />, code: <span className="font-mono" /> }} />
              {a.updatedAt ? (
                <>
                  {" "}
                  <Trans t={t} i18nKey={($) => $.assistant.updated} components={{ when: <RelativeTime date={a.updatedAt} /> }} />
                </>
              ) : null}{" "}
              · {profile.name}
            </>
          ) : (
            profile.name
          )
        }
        actions={
          <>
            <Button appearance="subtle" onClick={reload}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
            </Button>
            <Button appearance="secondary" {...placeButton(links, threadsPlace, (e) => go(threadsPlace, e))}>
              <Icon icon={History} /> {t(($) => $.nav.threads)}
            </Button>
            <Button appearance="primary" loading={creating} disabled={!a} onClick={() => void newThread()}>
              <Icon icon={Add} /> {t(($) => $.action.newThread)}
            </Button>
          </>
        }
      />
      {assistant.error ? <ErrorState error={assistant.error} onRetry={reload} onRefresh={reload} /> : null}
      <Tabs value={section} onValueChange={(v) => setSection(v as typeof section)} className="mt-stack-md flex min-h-0 flex-1 flex-col">
        <TabsList aria-label={t(($) => $.assistant.views)} className="px-inset-lg">
          <TabsTrigger value="graph">{t(($) => $.view.graph)}</TabsTrigger>
          <TabsTrigger value="schemas" count={schemaCount} countLabel={[t(($) => $.noun.schema, { count: 1 }), t(($) => $.noun.schema, { count: 2 })]}>
            {t(($) => $.view.schemas)}
          </TabsTrigger>
          <TabsTrigger value="config">{t(($) => $.view.config)}</TabsTrigger>
          <TabsTrigger value="versions" count={versions.data?.items.length} countMore={versions.data?.next !== undefined && versions.data.next !== null} countLabel={[t(($) => $.noun.version, { count: 1 }), t(($) => $.noun.version, { count: 2 })]}>
            {t(($) => $.view.versions)}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="graph" className="flex min-h-0 flex-1 flex-col p-0">
          <GraphPanel name={a?.name ?? assistantId} graph={graph} stats={stats} xray={xray} onXray={setXray} selected={selected} onSelect={setSelected} onThread={openThread} threadPlace={threadPlace} />
        </TabsContent>
        <TabsContent value="schemas" className="flex min-h-0 flex-1 flex-col p-0">
          <SchemasPanel schemas={schemas} starting={creating} onStart={(input) => void newThread(input)} />
        </TabsContent>
        <TabsContent value="config" className="flex min-h-0 flex-1 flex-col gap-stack-md overflow-auto p-inset-sm">
          {a ? (
            <>
              <DescriptionList>
                <DescriptionListItem>
                  <DescriptionListTerm>{t(($) => $.column.name)}</DescriptionListTerm>
                  <DescriptionListDetails>{a.name}</DescriptionListDetails>
                </DescriptionListItem>
                <DescriptionListItem>
                  <DescriptionListTerm>{t(($) => $.assistant.idTerm)}</DescriptionListTerm>
                  <DescriptionListDetails className="font-mono text-code">{a.assistantId}</DescriptionListDetails>
                </DescriptionListItem>
                <DescriptionListItem>
                  <DescriptionListTerm>{t(($) => $.view.graph)}</DescriptionListTerm>
                  <DescriptionListDetails>{a.graphId}</DescriptionListDetails>
                </DescriptionListItem>
                <DescriptionListItem>
                  <DescriptionListTerm>{t(($) => $.column.version)}</DescriptionListTerm>
                  <DescriptionListDetails>{a.version ?? "—"}</DescriptionListDetails>
                </DescriptionListItem>
                {a.description ? (
                  <DescriptionListItem>
                    <DescriptionListTerm>{t(($) => $.column.description)}</DescriptionListTerm>
                    <DescriptionListDetails>{a.description}</DescriptionListDetails>
                  </DescriptionListItem>
                ) : null}
              </DescriptionList>
              <h3 className="flex items-center gap-inline-sm text-subtitle-2 text-fg">
                {t(($) => $.term.config)}
              </h3>
              <JsonView modeKey="langgraph.assistant.config" value={a.config} aria-label={t(($) => $.term.config)} className="h-panel-xs" />
              <h3 className="flex items-center gap-inline-sm text-subtitle-2 text-fg">
                {t(($) => $.term.context)}
              </h3>
              <JsonView modeKey="langgraph.assistant.context" value={a.context} aria-label={t(($) => $.term.context)} className="h-panel-xs" />
              <h3 className="flex items-center gap-inline-sm text-subtitle-2 text-fg">
                {t(($) => $.term.metadata)}
              </h3>
              <JsonView modeKey="langgraph.assistant.metadata" value={a.metadata} aria-label={t(($) => $.term.metadata)} className="h-panel-xs" />
            </>
          ) : assistant.loading ? (
            <LoadingRows label={t(($) => $.assistant.loading)} />
          ) : null}
        </TabsContent>
        <TabsContent value="versions" className="flex min-h-0 flex-1 flex-col p-0">
          <VersionsPanel assistantId={assistantId} connId={connId} client={client} note={note} first={versions} current={a?.version} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
