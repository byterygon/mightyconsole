// An assistant's Graph (DOC-21 §11.2.1, the TSK-91 mockup's langgraph-assistant-graph, TSK-96):
// the GraphView with xray at a depth, and the selected node's pane: its edges in and out (with
// their branch), its metadata, and its statistics over the assistant's last runs
// (`langgraph.assistants.nodeStats`, Open question 45 (n)) with the threads that passed through it.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { GraphView } from "@/components/ui/graph-view";
import { Resizable, ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { Select, SelectItem } from "@/components/ui/select";
import { LinkButton, PageBar } from "@/app/page";
import { EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import type * as api from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { Flash } from "@/lib/icons";
import type { LinkEvent, TabPlace } from "../types";
import { formatDuration } from "./state-diff";
import { preview, shortId, toGraphView, type useLoad } from "./shared";

/** The xray choices: off, a depth, or every level. */
export type XrayChoice = "off" | "1" | "2" | "all";

/** What the server's `xray` takes for a choice. */
export function xrayOf(choice: XrayChoice): api.Xray {
  return choice === "off" ? false : choice === "all" ? true : Number(choice);
}

export interface GraphPanelProps {
  name: string;
  graph: ReturnType<typeof useLoad<api.AssistantGraph>>;
  stats: ReturnType<typeof useLoad<api.NodeStats>>;
  xray: XrayChoice;
  onXray: (choice: XrayChoice) => void;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Opens a thread that passed through the node. */
  onThread: (threadId: string, event?: LinkEvent) => void;
  /** The place of a thread, for its link. */
  threadPlace?: ((threadId: string) => TabPlace) | undefined;
}

export function GraphPanel({ name, graph, stats, xray, onXray, selected, onSelect, onThread, threadPlace }: GraphPanelProps) {
  const { t } = useTranslation("langgraph");
  const depths = { "1": t(($) => $.graph.depth, { depth: 1 }), "2": t(($) => $.graph.depth, { depth: 2 }), all: t(($) => $.graph.depthAll) };
  const view = useMemo(() => (graph.data ? toGraphView(graph.data) : null), [graph.data]);
  const node = graph.data?.nodes.find((n) => n.id === selected) ?? null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar aria-label={t(($) => $.graph.options)} className="pb-stack-sm">
        <label className="flex items-center gap-inline-sm text-body-1 text-fg">
          <Checkbox checked={xray !== "off"} onCheckedChange={(on) => onXray(on ? "1" : "off")} />
          {t(($) => $.graph.xray)}
        </label>
        <Select aria-label={t(($) => $.graph.xrayDepth)} value={xray === "off" ? "1" : xray} onValueChange={(v) => onXray(v as XrayChoice)} items={depths} disabled={xray === "off"}>
          {Object.entries(depths).map(([id, label]) => (
            <SelectItem key={id} value={id}>
              {label}
            </SelectItem>
          ))}
        </Select>
        <span className="flex-1" />
        <span className="text-caption-1 text-fg-muted">{t(($) => $.graph.legend)}</span>
      </PageBar>
      <Resizable orientation="horizontal" className="min-h-0 flex-1 border-t border-border-subtle">
        <ResizablePanel defaultSize={70} minSize={40}>
          <div className="flex h-full min-h-0 flex-col px-inset-lg py-inset-md">
            {graph.error ? <ErrorState error={graph.error} onRetry={() => void graph.reload()} onRefresh={() => void graph.reload()} /> : null}
            {graph.loading && !view ? <LoadingRows label={t(($) => $.graph.loading)} /> : null}
            {view && view.nodes.length === 0 ? <EmptyPart icon={Flash} title={t(($) => $.graph.empty)} /> : null}
            {view && view.nodes.length > 0 ? <GraphView aria-label={t(($) => $.graph.of, { name })} nodes={view.nodes} edges={view.edges} groups={view.groups} selectedId={selected} onNodeSelect={(id) => onSelect(id === selected ? null : id)} className="min-h-0 flex-1" /> : null}
          </div>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel minSize={22}>
          <div className="h-full overflow-auto px-inset-lg py-inset-md">{node && graph.data ? <NodePane node={node} graph={graph.data} stats={stats} onThread={onThread} threadPlace={threadPlace} /> : <p className="text-body-1 text-fg-muted">{t(($) => $.graph.selectNode)}</p>}</div>
        </ResizablePanel>
      </Resizable>
    </div>
  );
}

/** "classify when intent in (billing, account)". */
function edgeText(e: api.GraphEdge, end: string): string {
  return e.label ? i18n.t(($) => $.graph.when, { ns: "langgraph", end, label: e.label }) : e.conditional ? i18n.t(($) => $.graph.conditional, { ns: "langgraph", end }) : end;
}

function NodePane({ node, graph, stats, onThread, threadPlace }: { node: api.GraphNode; graph: api.AssistantGraph; stats: GraphPanelProps["stats"]; onThread: GraphPanelProps["onThread"]; threadPlace: GraphPanelProps["threadPlace"] }) {
  const { t } = useTranslation("langgraph");
  const inside = graph.nodes.filter((n) => n.id.startsWith(`${node.id}:`)).map((n) => n.id.slice(node.id.length + 1));
  const from = graph.edges.filter((e) => e.target === node.id);
  const to = graph.edges.filter((e) => e.source === node.id);
  // Statistics are kept by the node's own name (a subgraph's inner nodes run in its own checkpoints).
  const stat = stats.data?.nodes.find((s) => s.node === node.id || s.node === node.name) ?? null;
  const metadata = node.metadata && typeof node.metadata === "object" && Object.keys(node.metadata).length > 0 ? node.metadata : null;
  return (
    <section aria-label={t(($) => $.graph.nodeLabel, { name: node.name })} className="flex flex-col gap-stack-md">
      <div className="flex flex-col gap-stack-xs">
        <h3 className="flex items-center gap-inline-sm text-body-1-strong text-fg">
          {node.name}
          {inside.length > 0 ? (
            <Badge appearance="tint" variant="info">
              {t(($) => $.graph.subgraph)}
            </Badge>
          ) : null}
        </h3>
        {inside.length > 0 ? (
          <p className="text-body-1 text-fg-muted">
            {t(($) => $.graph.inside, { nodes: t(($) => $.count.node, { count: inside.length }), names: inside.join(", ") })}
          </p>
        ) : null}
      </div>
      <DescriptionList>
        <DescriptionListItem>
          <DescriptionListTerm>{t(($) => $.graph.from)}</DescriptionListTerm>
          <DescriptionListDetails>{from.length > 0 ? from.map((e) => edgeText(e, e.source)).join("; ") : "—"}</DescriptionListDetails>
        </DescriptionListItem>
        <DescriptionListItem>
          <DescriptionListTerm>{t(($) => $.graph.to)}</DescriptionListTerm>
          <DescriptionListDetails>{to.length > 0 ? to.map((e) => edgeText(e, e.target)).join("; ") : "—"}</DescriptionListDetails>
        </DescriptionListItem>
        {metadata ? (
          <DescriptionListItem>
            <DescriptionListTerm>{t(($) => $.term.metadata)}</DescriptionListTerm>
            <DescriptionListDetails className="font-mono text-code">{preview(metadata, 200)}</DescriptionListDetails>
          </DescriptionListItem>
        ) : null}
      </DescriptionList>
      {node.kind === "node" ? <NodeStatsSection stat={stat} stats={stats} onThread={onThread} threadPlace={threadPlace} /> : null}
    </section>
  );
}

/** "In the last 50 runs": visits, times, errors and the threads, or why there are none. */
function NodeStatsSection({ stat, stats, onThread, threadPlace }: { stat: api.NodeStat | null; stats: GraphPanelProps["stats"]; onThread: GraphPanelProps["onThread"]; threadPlace: GraphPanelProps["threadPlace"] }) {
  const { t } = useTranslation("langgraph");
  const data = stats.data;
  const heading = data && data.runs > 0 ? t(($) => $.graph.lastN, { count: data.runs }) : t(($) => $.graph.lastRuns);
  return (
    <section aria-label={heading} className="flex flex-col gap-stack-sm">
      <h4 className="text-body-1-strong text-fg">{heading}</h4>
      {stats.error ? <ErrorState error={stats.error} onRetry={() => void stats.reload()} /> : null}
      {stats.loading && !data ? <LoadingRows label={t(($) => $.graph.readingRuns)} /> : null}
      {data && data.runs === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.graph.noRuns)}{data.reason ? ` ${data.reason}.` : ""}</p> : null}
      {data && data.runs > 0 && data.runs < 50 ? <p className="text-caption-1 text-fg-muted">{t(($) => $.graph.only, { count: data.runs, threads: t(($) => $.count.thread, { count: data.threads }) })}</p> : null}
      {data?.partial && data.runs > 0 ? <p className="text-caption-1 text-warning-fg">{t(($) => $.graph.partial, { reason: data.reason ?? "" })}</p> : null}
      {data && data.runs > 0 ? (
        stat ? (
          <>
            <DescriptionList>
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.graph.visited)}</DescriptionListTerm>
                <DescriptionListDetails>
                  {t(($) => $.count.run, { count: stat.runs, n: stat.runs })}
                  {stat.visits !== stat.runs ? ` (${t(($) => $.count.step, { count: stat.visits })})` : ""}
                </DescriptionListDetails>
              </DescriptionListItem>
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.graph.median)}</DescriptionListTerm>
                <DescriptionListDetails>{formatDuration(stat.medianMs ?? null)}</DescriptionListDetails>
              </DescriptionListItem>
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.graph.p95)}</DescriptionListTerm>
                <DescriptionListDetails>{formatDuration(stat.p95Ms ?? null)}</DescriptionListDetails>
              </DescriptionListItem>
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.graph.errors)}</DescriptionListTerm>
                <DescriptionListDetails>{stat.errors}</DescriptionListDetails>
              </DescriptionListItem>
            </DescriptionList>
            {stat.threadIds.length > 0 ? (
              <div className="flex flex-col gap-stack-xs">
                <span className="text-caption-1 text-fg-muted">{t(($) => $.graph.threadsHere)}</span>
                <ul className="flex flex-col gap-stack-xs">
                  {stat.threadIds.map((id) => (
                    <li key={id}>
                      <LinkButton className="font-mono text-code" {...(threadPlace ? { place: threadPlace(id) } : {})} onOpen={(e) => onThread(id, e)} title={id}>
                        {shortId(id)}
                      </LinkButton>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : (
          <p className="text-body-1 text-fg-muted">{t(($) => $.graph.didNotRun)}</p>
        )
      ) : null}
    </section>
  );
}
