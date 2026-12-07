// `k8s.map { context, namespace?, select? }` (DOC-21 OQ 84, mockup frame m-map): the namespace as
// a map, left to right, Ingresses → Services → workloads with their pods → Nodes, built in the
// browser from the lists the tab watches (`view: "map"`, OQ 106), so it stays live. Selecting a
// box lights its path (a beam; particles ride it unless motion is reduced) and opens a side pane
// with the trace, Open and Open YAML. Config and storage and NetworkPolicies are layers of the Show
// menu; a selected policy draws who it lets in or out (green) and the workloads it blocks (red ✕),
// judged from the policies as written. Pan by dragging, the wheel or the minimap (shown when the map
// is larger than the view), zoom with Ctrl or Cmd and the wheel or the dock's buttons; arrow keys
// follow the edges, Enter opens.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type WheelEvent } from "react";
import { useTranslation } from "react-i18next";
import { Page, PageBar, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { useActiveClock } from "@/app/while-active";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { SearchInput } from "@/components/ui/search-input";
import { Select, SelectItem } from "@/components/ui/select";
import { type IconDefinition, ArrowClockwise, ArrowCounterclockwise, BoxMultiple, CalendarClock, ChevronDown, Code, ColumnTriple, Dismiss, Document, Eye, Globe, HardDrive, Info, Key, Link, Open, Server, Shield, Stack, Subtract, Add } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { DescribedError, LinkEvent, TabProps } from "../types";
import { chosenNamespace, useContextConn } from "./contexts";
import { type MapBox, type MapKind, type MapLists, type MapModel, type MapOptions, type Obj, type Tone, COLUMNS, LAYER_KINDS, MAP_KINDS, MAX_OBJECTS, ROW_H, RUNS_ALL_UP_TO, buildMap, litBy, policyView, shortAge, traceOf } from "./map";
import type { ListState } from "./model";
import { namespaceOf } from "./profile";
import { watchList } from "./watch";

const text = (v: unknown) => (typeof v === "string" ? v : "");
const KINDS = Object.keys(MAP_KINDS) as MapKind[];
const LAYER_OF = new Map(Object.entries(LAYER_KINDS).flatMap(([layer, kinds]) => kinds.map((k) => [k, layer as keyof typeof LAYER_KINDS])));
const SHOW = ["nodes", "config", "policies", "replicaSets", "completed"] as const;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2;
const clampZoom = (k: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));

const DOT: Record<Tone, string> = { ok: "bg-success", warn: "bg-warning", bad: "bg-danger", done: "bg-fg-muted" };
const ICON = { ingress: Globe, service: Link, workload: BoxMultiple, node: Server } as const;
const KIND_ICON: Record<string, IconDefinition> = { ConfigMap: Document, Secret: Key, PersistentVolumeClaim: HardDrive, NetworkPolicy: Shield, CronJob: CalendarClock };
const iconOf = (b: MapBox) => (b.section === "outside" ? (/^[\d.:a-f]+\/\d+$/i.test(b.name) ? Globe : Stack) : (KIND_ICON[b.kind.kind] ?? ICON[b.column]));

export function MapTab({ tab, profile, connId: profileConn, client, active, note, navigate, openTab, go: goProp, onLive }: TabProps) {
  const { t } = useTranslation("k8s");
  const context = text(tab.params["context"]);
  const conn = useContextConn(client, profile.id, profileConn, context);
  const connId = conn.connId;
  const chosen = text(tab.params["namespace"]) || (profileConn !== null ? chosenNamespace(profileConn, context) : undefined);
  const namespace = chosen || namespaceOf(profile.fields, context, conn.namespace ?? "default");
  const [lists, setLists] = useState<Partial<Record<MapKind, ListState>>>({});
  const [errors, setErrors] = useState<Partial<Record<MapKind, DescribedError>>>({});
  const [liveCount, setLiveCount] = useState(0);
  const [show, setShow] = useState<MapOptions>({ nodes: true, config: true, policies: true, replicaSets: false, completed: false });
  const { nodes } = show;
  const [find, setFind] = useState("");
  const [selected, setSelected] = useState<string | null>(text(tab.params["select"]) || null);
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [run, setRun] = useState(0);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const now = useActiveClock(active, true);

  useEffect(() => {
    if (connId === null) return;
    client.k8s.resources.list({ connId, gvr: { group: "", version: "v1", resource: "namespaces" }, namespace: null, labelSelector: null, fieldSelector: null, limit: null, continue: null }).then(
      (out) => setNamespaces(out.rows.map((r) => r.name)),
      () => setNamespaces([]),
    );
  }, [client, connId]);

  useEffect(() => {
    setLists({});
    setErrors({});
  }, [connId, namespace]);

  // Every kind the map draws, listed and watched; a layer's kinds only while it is shown.
  useEffect(() => {
    if (connId === null || !active) return undefined;
    const layers = { nodes, config: show.config, policies: show.policies };
    const stops = KINDS.filter((k) => !LAYER_OF.has(k) || layers[LAYER_OF.get(k)!]).map((k) =>
      watchList({
        client,
        connId,
        gvr: { group: MAP_KINDS[k].group, version: MAP_KINDS[k].version, resource: MAP_KINDS[k].resource },
        namespace: k === "nodes" ? null : namespace,
        view: "map",
        note,
        onState: (update) => setLists((l) => ({ ...l, [k]: update(l[k] ?? null) })),
        onLive: (live) => setLiveCount((n) => n + (live ? 1 : -1)),
        onError: (e) => setErrors((all) => ({ ...all, [k]: e ?? undefined })),
      }),
    );
    return () => {
      for (const stop of stops) stop();
      setLiveCount(0);
      setErrors({});
    };
  }, [client, connId, active, namespace, nodes, show.config, show.policies, note, run]);

  // Opened from the tree or the palette without a namespace: the tab takes the one it resolved.
  useEffect(() => {
    if (connId !== null && !text(tab.params["namespace"])) navigate?.({ kind: tab.kind, params: { ...tab.params, namespace }, title: t(($) => $.map.tabTitle, { namespace, context }) }, { replace: true });
  }, [connId, namespace, context, tab, navigate, t]);

  const live = liveCount > 0;
  useEffect(() => onLive(live ? { status: "live" } : null), [live, onLive]);

  const objects = useMemo<MapLists>(() => Object.fromEntries(Object.entries(lists).map(([k, l]) => [k, l.rows.map((r) => (r.object ?? {}) as Obj)])), [lists]);
  const model = useMemo(() => buildMap(objects, show), [objects, show]);
  const policy = useMemo(() => (selected?.startsWith("pol/") ? policyView(model, objects, selected.slice(4)) : null), [model, objects, selected]);
  const lit = useMemo(() => {
    const base = litBy(model, selected);
    if (!policy) return base;
    // A policy also lights who it lets through, and its arcs.
    const boxes = new Set(base.boxes);
    for (const e of policy.edges) if (e.kind === "allow") (boxes.add(e.from), boxes.add(e.to));
    return { boxes, edges: new Set([...base.edges, ...policy.edges.map((e) => e.id)]) };
  }, [model, selected, policy]);
  const blocked = useMemo(() => new Set(policy?.edges.filter((e) => e.kind === "block").flatMap((e) => [e.from, e.to]).filter((id) => !policy.targets.includes(id))), [policy]);
  const height = Math.max(model.height, ...(policy?.outside ?? []).map((b) => b.y + b.h + 16));
  const view = usePanZoom(model.width, height);
  const loaded = KINDS.filter((k) => !LAYER_OF.has(k)).every((k) => lists[k] !== undefined || errors[k] !== undefined);
  // A role that may not list nodes, Secrets or policies still sees the namespace: that layer is left out.
  const problem = Object.entries(errors).find(([k, e]) => e && !(LAYER_OF.has(k as MapKind) && e.kind === "Forbidden"))?.[1];

  if (profileConn === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  if (conn.error) return <div className="p-inset-lg"><ErrorState error={note(conn.error)} /></div>;

  const setNamespace = (next: string) => navigate?.({ kind: tab.kind, params: { context, namespace: next }, title: t(($) => $.map.tabTitle, { namespace: next, context }) }, { replace: true });
  const place = (b: MapBox, name = b.name, kind = b.kind, extra: Record<string, string> = {}) => ({ kind: "k8s.object", params: { context, ...kind, ...(kind.namespaced ? { namespace } : {}), name, ...extra }, title: name });
  const boxOf = (id: string) => model.boxes.find((b) => b.id === id || (b.rows ?? []).some((r) => r.id === id));
  const open = (id: string, e?: LinkEvent, yaml = false) => {
    const b = boxOf(id);
    if (!b) return;
    const row = b.rows?.find((r) => r.id === id);
    const target = row?.type === "pod" ? place(b, row.name, MAP_KINDS.pods, yaml ? { view: "yaml" } : {}) : place(b, b.name, b.kind, yaml ? { view: "yaml" } : {});
    go(target, e);
  };
  const needle = find.trim().toLowerCase();
  const found = (name: string) => needle !== "" && name.toLowerCase().includes(needle);
  const nsOptions = [...new Set([namespace, ...namespaces])].filter(Boolean).sort();

  // Arrow keys follow the edges: right to where it leads, left to who sends to it; up and down in the column.
  const onKey = (id: string) => (event: KeyboardEvent) => {
    if (event.key === "Enter") return open(id);
    if (event.key === "Escape") return setSelected(null);
    const b = boxOf(id);
    const next =
      event.key === "ArrowRight"
        ? model.edges.find((e) => e.from === id || (b?.id === id && b.rows?.some((r) => r.id === e.from)))?.to
        : event.key === "ArrowLeft"
          ? model.edges.find((e) => e.to === id)?.from
          : event.key === "ArrowDown" || event.key === "ArrowUp"
            ? sibling(model.boxes, id, event.key === "ArrowDown" ? 1 : -1)
            : undefined;
    if (!next) return;
    event.preventDefault();
    const at = model.podAt.get(next)?.row ?? next;
    document.querySelector<HTMLElement>(`[data-map-id="${CSS.escape(at)}"]`)?.focus();
    setSelected(at);
  };

  const subtitle = `${t(($) => $.map.subtitle, { namespace })} · ${context}`;
  const header = (
    <PageHeader
      title={t(($) => $.map.title, { namespace })}
      adornment={live ? <Badge appearance="tint" variant="success">{t(($) => $.map.live)}</Badge> : undefined}
      subtitle={subtitle}
      actions={
        <Button appearance="subtle" onClick={() => setRun((n) => n + 1)}>
          <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
        </Button>
      }
    />
  );

  const bar = (
    <PageBar aria-label={t(($) => $.map.options)}>
      <SearchInput aria-label={t(($) => $.map.find)} value={find} onValueChange={setFind} placeholder={t(($) => $.map.find)} className="max-w-panel-sm" />
      <Select<string> aria-label={t(($) => $.list.namespace)} className="w-auto min-w-panel-xs max-w-panel-sm" items={nsOptions.map((n) => ({ value: n, label: n }))} value={namespace} onValueChange={(v) => v && setNamespace(v)}>
        {nsOptions.map((n) => (
          <SelectItem key={n} value={n}>
            {n}
          </SelectItem>
        ))}
      </Select>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button appearance="secondary" />}>
          <Icon icon={Eye} /> {t(($) => $.map.show, { shown: SHOW.filter((k) => show[k]).length, total: SHOW.length })} <Icon icon={ChevronDown} />
        </DropdownMenuTrigger>
        <DropdownMenuContent aria-label={t(($) => $.map.options)}>
          {SHOW.map((k) => (
            <DropdownMenuCheckboxItem key={k} checked={show[k]} onCheckedChange={(c) => setShow((s) => ({ ...s, [k]: c === true }))}>
              {{ nodes: t(($) => $.map.nodes), config: t(($) => $.map.config), policies: t(($) => $.map.policies), replicaSets: t(($) => $.map.replicaSets), completed: t(($) => $.map.completed) }[k]}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="flex-1" />
      <span className="text-body-1 text-fg-muted">
        {t(($) => $.map.objects, { count: model.objects })}
        {model.completedHidden > 0 ? ` · ${t(($) => $.map.completedHidden, { count: model.completedHidden })}` : ""}
      </span>
    </PageBar>
  );

  const footer = <p className="border-t border-border-subtle px-inset-lg py-stack-xs text-caption-1 text-fg-muted">{t(($) => $.map.footer)}</p>;

  if (!loaded || model.objects > MAX_OBJECTS || model.boxes.length === 0) {
    return (
      <Page>
        {header}
        {bar}
        <PageRegion>
          {problem ? <ErrorState error={problem} /> : null}
          {!loaded ? (
            <LoadingRows label={t(($) => $.map.loading)} />
          ) : (
            <EmptyState>
              <EmptyStateIcon>
                <Icon icon={ColumnTriple} />
              </EmptyStateIcon>
              <EmptyStateTitle>{model.boxes.length === 0 ? t(($) => $.map.emptyTitle, { namespace }) : t(($) => $.map.tooManyTitle)}</EmptyStateTitle>
              <EmptyStateDescription>{model.boxes.length === 0 ? t(($) => $.map.emptyLine) : t(($) => $.map.tooManyLine, { count: model.objects, namespace, max: MAX_OBJECTS })}</EmptyStateDescription>
            </EmptyState>
          )}
        </PageRegion>
        {footer}
      </Page>
    );
  }

  const runsFor = model.pods > RUNS_ALL_UP_TO ? (from: string) => lit.boxes.has(from) : () => true;
  const dim = selected !== null;
  const trace = selected ? traceOf(model, lit.boxes) : [];
  const picked = selected ? boxOf(selected) : undefined;
  const policyBox = (b: MapBox) => b.kind.kind === "NetworkPolicy" && b.section === "policies";
  const pickedRow = picked?.rows?.find((r) => r.id === selected);

  return (
    <Page>
      {header}
      {bar}
      {problem ? (
        <div className="px-inset-lg py-stack-sm">
          <ErrorState error={problem} />
        </div>
      ) : null}
      <PageRegion className="flex flex-row">
        <div
          ref={view.ref}
          role="group"
          aria-label={t(($) => $.map.title, { namespace })}
          className={cn("relative min-w-0 flex-1 cursor-grab touch-none overflow-hidden bg-canvas select-none", view.panning && "cursor-grabbing")}
          onWheel={view.onWheel}
          onPointerDown={view.onPointerDown}
          onPointerMove={view.onPointerMove}
          onPointerUp={view.endPan}
          onPointerCancel={view.endPan}
        >
          <div className="absolute top-0 left-0 origin-top-left" style={{ width: model.width, height, transform: `translate(${view.at.x}px, ${view.at.y}px) scale(${view.at.k})` }}>
            {(["ingress", "service", "workload", "node"] as const)
              .filter((c) => c !== "node" || nodes)
              .map((c) => (
                <span key={c} className="absolute top-stack-md text-caption-1-strong text-fg-muted" style={{ left: COLUMNS[c].x }}>
                  {{ ingress: t(($) => $.map.column.ingress), service: t(($) => $.map.column.service), workload: t(($) => $.map.column.workload), node: t(($) => $.map.column.node) }[c]}
                </span>
              ))}
            {[...model.labels, ...(policy?.outsideAt ? [{ key: "outside" as const, ...policy.outsideAt }] : [])].map((l) => (
              <span key={l.key} className="absolute text-caption-1-strong text-fg-muted" style={{ left: l.x, top: l.y }}>
                {{ config: t(($) => $.map.config), policies: t(($) => $.map.policies), outside: t(($) => $.map.outside, { namespace }) }[l.key]}
              </span>
            ))}
            <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={model.width} height={height} aria-hidden="true" focusable="false">
              <defs>
                <marker id="map-allow" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
                  <path d="M0 0 L8 4 L0 8 z" className="fill-success-fg" />
                </marker>
                <marker id="map-block" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
                  <path d="M0 0 L8 4 L0 8 z" className="fill-danger-fg" />
                </marker>
              </defs>
              {model.edges
                .filter((e) => (e.kind !== "runs" || runsFor(e.from)) && (e.kind !== "selects" || lit.edges.has(e.id)))
                .map((e) => (
                  <path
                    key={e.id}
                    d={e.d}
                    data-kind={e.kind}
                    data-lit={lit.edges.has(e.id) || undefined}
                    strokeDasharray={e.kind === "runs" ? "4 4" : e.kind === "uses" ? "1 3" : undefined}
                    strokeWidth={lit.edges.has(e.id) ? 2 : 1}
                    className={cn("fill-none stroke-border-strong", e.warn && "stroke-warning", dim && !lit.edges.has(e.id) && "opacity-40", lit.edges.has(e.id) && "stroke-accent-compound")}
                  />
                ))}
              {(policy?.edges ?? []).map((e) => (
                <g key={e.id} data-kind={e.kind}>
                  <path d={e.d} strokeWidth={1.75} strokeDasharray={e.kind === "block" ? "5 4" : undefined} markerEnd={`url(#map-${e.kind})`} className={cn("fill-none", e.kind === "allow" ? "stroke-success-fg" : "stroke-danger-fg")} />
                  {e.kind === "block" && e.turn ? (
                    <g transform={`translate(${e.turn.x} ${e.turn.y})`} className="stroke-danger-fg">
                      <circle r={7} strokeWidth={1.5} className="fill-canvas" />
                      <path d="M-3 -3 L3 3 M3 -3 L-3 3" strokeWidth={1.75} strokeLinecap="round" />
                    </g>
                  ) : null}
                  {e.label && e.turn ? (
                    <text x={e.turn.x + 6} y={e.turn.y - 6} className="fill-success-fg text-caption-2">
                      {e.label}
                    </text>
                  ) : null}
                </g>
              ))}
              {model.boxes
                .filter((b) => b.empty)
                .map((b) => (
                  <g key={`${b.id}/void`} className="stroke-warning">
                    <path d={`M${b.x + b.w / 2} ${b.y + b.h} V${b.y + b.h + 18}`} className="fill-none" />
                    <circle cx={b.x + b.w / 2} cy={b.y + b.h + 25} r={7} className="fill-none" />
                    <path d={`M${b.x + b.w / 2 - 4.5} ${b.y + b.h + 29.5} L${b.x + b.w / 2 + 4.5} ${b.y + b.h + 20.5}`} />
                  </g>
                ))}
              <g className="motion-reduce:hidden">
                {model.edges
                  .filter((e) => e.kind !== "runs" && e.kind !== "uses" && lit.edges.has(e.id))
                  .flatMap((e) =>
                    [0, 1].map((n) => (
                      <circle key={`${e.id}/${n}`} r={2.6} className="fill-accent-compound">
                        <animateMotion dur="1.5s" begin={`-${n * 0.75}s`} repeatCount="indefinite" path={e.d} />
                      </circle>
                    )),
                  )}
              </g>
            </svg>
            {[...model.boxes, ...(policy?.outside ?? [])].map((b) => (
              <MapCard key={b.id} box={b} now={now} selected={selected} first={model.boxes[0]?.id} lit={lit.boxes} blocked={blocked.has(b.id)} dim={dim} found={found} onSelect={setSelected} onOpen={open} onKey={onKey} />
            ))}
          </div>
          {/* The minimap above the dock, at the right; the stage stays draggable between them. */}
          <div className="pointer-events-none absolute right-inset-md bottom-stack-md left-inset-md flex flex-col gap-stack-sm">
          <Minimap model={model} height={height} lit={lit.boxes} selected={selected} view={view} />
          <div className="pointer-events-auto flex flex-wrap items-center gap-x-inline-md gap-y-stack-xs self-start rounded-md border border-border-subtle bg-surface px-inset-sm py-stack-xs text-caption-1 whitespace-nowrap text-fg-muted shadow-flyout">
            {(["ok", "warn", "bad"] as const).map((tone) => (
              <span key={tone} className="flex items-center gap-inline-xs">
                <span className={cn("size-inline-sm rounded-full", DOT[tone])} aria-hidden="true" />
                {{ ok: t(($) => $.map.legend.ok), warn: t(($) => $.map.legend.warn), bad: t(($) => $.map.legend.bad) }[tone]}
              </span>
            ))}
            <span className="flex items-center gap-inline-xs">
              <span className="h-px w-inline-lg bg-accent-compound" aria-hidden="true" />
              {t(($) => $.map.legend.traffic)}
            </span>
            <span className="flex items-center gap-inline-xs">
              <span className="w-inline-lg border-t border-dashed border-border-strong" aria-hidden="true" />
              {t(($) => $.map.legend.runs)}
            </span>
            {show.config ? (
              <span className="flex items-center gap-inline-xs">
                <span className="w-inline-lg border-t-2 border-dotted border-border-strong" aria-hidden="true" />
                {t(($) => $.map.legend.uses)}
              </span>
            ) : null}
            {policy ? (
              <>
                <span className="flex items-center gap-inline-xs">
                  <span className="w-inline-lg border-t-2 border-success-fg" aria-hidden="true" />
                  {t(($) => $.map.legend.allowed)}
                </span>
                <span className="flex items-center gap-inline-xs">
                  <span className="w-inline-lg border-t-2 border-dashed border-danger-fg" aria-hidden="true" />
                  {t(($) => $.map.legend.blocked)}
                </span>
              </>
            ) : null}
            <span className="h-stack-lg w-px bg-border-subtle" aria-hidden="true" />
            <IconButton size="small" appearance="subtle" aria-label={t(($) => $.map.zoomOut)} onClick={() => view.zoomBy(1 / 1.2)}>
              <Icon icon={Subtract} />
            </IconButton>
            <span className="min-w-control-md text-center tabular-nums">{Math.round(view.at.k * 100)}%</span>
            <IconButton size="small" appearance="subtle" aria-label={t(($) => $.map.zoomIn)} onClick={() => view.zoomBy(1.2)}>
              <Icon icon={Add} />
            </IconButton>
            <IconButton size="small" appearance="subtle" aria-label={t(($) => $.map.fit)} onClick={view.fit}>
              <Icon icon={ArrowCounterclockwise} />
            </IconButton>
          </div>
          </div>
        </div>
        {picked ? (
          <aside aria-label={t(($) => $.map.selected)} className="flex w-panel-sm shrink-0 flex-col gap-stack-md overflow-auto border-l border-border-subtle bg-layer p-inset-md">
            <div className="flex items-start gap-inline-sm">
              <Tile icon={iconOf(picked)} />
              <span className="flex min-w-0 flex-1 flex-col">
                <b className="truncate font-mono text-body-1-strong">{pickedRow?.type === "pod" ? pickedRow.name : pickedRow?.type === "folded" ? t(($) => $.map.more, { count: pickedRow.pods.length }) : picked.name}</b>
                <span className="truncate text-caption-1 text-fg-muted">{pickedRow?.type === "pod" ? `Pod · ${pickedRow.phase}` : sub(picked, t)}</span>
              </span>
              <IconButton size="small" appearance="subtle" aria-label={t(($) => $.action.close, { ns: "common" })} onClick={() => setSelected(null)}>
                <Icon icon={Dismiss} />
              </IconButton>
            </div>
            {policy && policyBox(picked) ? (
              <PolicyPane policy={policy} model={model} namespace={namespace} />
            ) : (
            <section className="flex flex-col gap-stack-sm">
              <h3 className="text-body-1-strong">{t(($) => $.map.how)}</h3>
              <ol className="flex flex-col gap-stack-sm">
                {trace.map((b) => (
                  <li key={b.id} className="flex items-start gap-inline-sm">
                    <Tile icon={iconOf(b)} />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-caption-1 text-fg-muted">{b.kind.kind}</span>
                      <b className="truncate font-mono text-body-1">{b.name}</b>
                      <span className="truncate text-caption-1 text-fg-muted">{sub(b, t)}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </section>
            )}
            {pickedRow?.type === "folded" ? null : (
              <div className="flex gap-inline-md">
                <Button appearance="primary" onClick={(e) => open(selected!, e)}>
                  <Icon icon={Open} /> {t(($) => $.map.open)}
                </Button>
                <Button appearance="secondary" onClick={(e) => open(selected!, e, true)}>
                  <Icon icon={Code} /> {t(($) => $.map.openYaml)}
                </Button>
              </div>
            )}
            <p className="flex items-start gap-inline-xs text-caption-1 text-fg-muted">
              <Icon icon={Info} /> {policy && policyBox(picked) ? t(($) => $.map.policyNote) : t(($) => $.map.note)}
            </p>
          </aside>
        ) : null}
      </PageRegion>
      {footer}
    </Page>
  );
}

type T = ReturnType<typeof useTranslation<"k8s">>["t"];

/** A box's second line, as the mockup writes it. */
function sub(b: MapBox, t: T): string {
  if (b.section) return b.detail;
  switch (b.column) {
    case "ingress":
      return b.detail ? `Ingress · ${b.detail}` : "Ingress";
    case "service":
      return b.headless ? t(($) => $.map.headless, { ports: b.detail }) : b.empty ? t(($) => $.map.noEndpoints) : t(($) => $.map.endpoints, { count: b.endpoints ?? 0 });
    case "workload":
      return b.detail ? `${b.kind.kind} · ${b.detail}` : b.kind.kind;
    case "node":
      return `Node · ${b.tone === "ok" ? t(($) => $.map.ready) : t(($) => $.map.notReady)}`;
  }
}

function Tile({ icon }: { icon: IconDefinition }) {
  return (
    <span className="flex size-control-sm shrink-0 items-center justify-center rounded-md bg-accent-subtle text-accent-subtle-fg" aria-hidden="true">
      <Icon icon={icon} />
    </span>
  );
}

/** The side pane of a selected NetworkPolicy: what it applies to, who it lets through, who it blocks. */
function PolicyPane({ policy, model, namespace }: { policy: NonNullable<ReturnType<typeof policyView>>; model: MapModel; namespace: string }) {
  const { t } = useTranslation("k8s");
  const name = (id: string) => model.boxes.find((b) => b.id === id)?.name ?? id;
  const item = (key: string, icon: IconDefinition, title: string, line: string) => (
    <li key={key} className="flex items-start gap-inline-sm">
      <Tile icon={icon} />
      <span className="flex min-w-0 flex-col">
        <b className="truncate font-mono text-body-1">{title}</b>
        {line ? <span className="truncate text-caption-1 text-fg-muted">{line}</span> : null}
      </span>
    </li>
  );
  const every = t(($) => $.map.everyPort);
  return (
    <>
      <section className="flex flex-col gap-stack-sm">
        <h3 className="text-body-1-strong">{t(($) => $.map.appliesTo)}</h3>
        <ol className="flex flex-col gap-stack-sm">{policy.targets.map((id) => item(id, BoxMultiple, name(id), ""))}</ol>
      </section>
      <section className="flex flex-col gap-stack-sm">
        <h3 className="text-body-1-strong">{policy.direction === "ingress" ? t(($) => $.map.letsIn) : t(($) => $.map.letsOut)}</h3>
        <ol className="flex flex-col gap-stack-sm">
          {policy.allows.map((a) => item(`in/${a.workload}`, BoxMultiple, a.workload, a.ports || every))}
          {policy.peers.map((p) => item(`out/${p.name}`, p.kind === "ipBlock" ? Globe : Stack, p.name, [p.kind === "ipBlock" ? "ipBlock" : t(($) => $.map.outside, { namespace }), p.ports.length ? p.ports.map((x) => `${x.protocol ?? "TCP"} ${x.port ?? "*"}`).join(", ") : every, ...(p.except.length ? [t(($) => $.map.except, { ranges: p.except.join(", ") })] : [])].join(" · ")))}
        </ol>
      </section>
      {policy.blocked.length ? (
        <section className="flex flex-col gap-stack-sm">
          <h3 className="text-body-1-strong text-danger-fg">{t(($) => $.map.blocked)}</h3>
          <ol className="flex flex-col gap-stack-sm">{policy.blocked.map((b) => item(`block/${b.id}`, policy.direction === "ingress" ? BoxMultiple : Link, b.name, policy.direction === "ingress" ? t(($) => $.map.notInIngress) : `${b.ports ? `${b.ports} · ` : ""}${t(($) => $.map.notInEgress)}`))}</ol>
        </section>
      ) : null}
    </>
  );
}

/** The whole map in small, with the view as a frame; shown only when the map is larger than the view. Click or drag to pan. */
function Minimap({ model, height, lit, selected, view }: { model: MapModel; height: number; lit: ReadonlySet<string>; selected: string | null; view: ReturnType<typeof usePanZoom> }) {
  const { t } = useTranslation("k8s");
  const drag = useRef(false);
  const { w, h } = view.size();
  if (w === 0 || (model.width * view.at.k <= w && height * view.at.k <= h)) return null;
  const k = Math.min(160 / model.width, 120 / height);
  const to = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    view.centre((event.clientX - rect.left) / k, (event.clientY - rect.top) / k);
  };
  return (
    <div className="pointer-events-auto self-end rounded-lg border border-border-subtle bg-layer p-inset-xs shadow-flyout">
      <svg
        role="img"
        aria-label={t(($) => $.map.minimap)}
        width={model.width * k}
        height={height * k}
        className="block cursor-pointer"
        onPointerDown={(e) => (e.stopPropagation(), (drag.current = true), e.currentTarget.setPointerCapture?.(e.pointerId), to(e))}
        onPointerMove={(e) => drag.current && to(e)}
        onPointerUp={() => (drag.current = false)}
      >
        {model.boxes.map((b) => (
          <rect key={b.id} x={b.x * k} y={b.y * k} width={b.w * k} height={b.h * k} rx={1.5} className={b.id === selected ? "fill-accent-compound" : lit.has(b.id) ? "fill-accent-subtle stroke-accent-compound" : "fill-border-strong opacity-50"} />
        ))}
        <rect x={(-view.at.x / view.at.k) * k} y={(-view.at.y / view.at.k) * k} width={(w / view.at.k) * k} height={(h / view.at.k) * k} rx={2} strokeWidth={1.25} className="fill-none stroke-accent-compound" />
      </svg>
    </div>
  );
}

interface MapCardProps {
  box: MapBox;
  now: number;
  selected: string | null;
  /** The tab stop while nothing is selected. */
  first: string | undefined;
  lit: ReadonlySet<string>;
  /** A selected policy blocks it: kept bright, with a dashed red border. */
  blocked: boolean;
  dim: boolean;
  found(name: string): boolean;
  onSelect(id: string): void;
  onOpen(id: string): void;
  onKey(id: string): (event: KeyboardEvent) => void;
}

const card = (on: boolean, hot: boolean, dim: boolean, found: boolean, blocked = false) =>
  cn(
    "absolute rounded-md border bg-surface text-start shadow-layer outline-none focus-visible:ring-2 focus-visible:ring-accent-solid",
    blocked ? "border-dashed border-danger-fg" : hot ? "border-accent-compound" : "border-border-subtle",
    on && "bg-accent-subtle",
    dim && !hot && !blocked && "opacity-50",
    found && "ring-2 ring-warning",
  );

/** One box on the map: a card (Ingress, Service, Node) or a workload holding its pod rows. */
function MapCard({ box: b, now, selected, first, lit, blocked, dim, found, onSelect, onOpen, onKey }: MapCardProps) {
  const { t } = useTranslation("k8s");
  const props = (id: string, label: string) => ({
    "data-map-id": id,
    role: "button",
    tabIndex: selected === id || (selected === null && first === id) ? 0 : -1,
    "aria-pressed": selected === id,
    "aria-label": label,
    onClick: (e: MouseEvent) => (e.stopPropagation(), onSelect(id)),
    onDoubleClick: () => onOpen(id),
    onKeyDown: onKey(id),
  });
  if (b.column === "workload") {
    return (
      <div className={cn(card(selected === b.id, lit.has(b.id), dim, found(b.name), blocked), "bg-layer-alt")} style={{ left: b.x, top: b.y, width: b.w, height: b.h }} {...props(b.id, `${b.kind.kind} ${b.name}`)}>
        <span className="flex h-control-md items-center gap-inline-xs px-inset-sm text-caption-1">
          <Icon icon={iconOf(b)} />
          <b className="max-w-full shrink-0 truncate font-mono text-body-1-strong">{b.name}</b>
          <span className="min-w-0 truncate text-fg-muted">{b.kind.kind}</span>
          {b.hpa ? <span className="shrink-0 rounded-sm bg-accent-subtle px-inset-xs text-caption-2 text-accent-subtle-fg">{b.hpa}</span> : null}
          {b.shield ? (
            <span className="flex shrink-0 items-center gap-inline-xs rounded-sm bg-layer px-inset-xs text-caption-2 text-fg-muted" title={t(($) => $.map.shield, { count: b.shield })}>
              <Icon icon={Shield} /> {b.shield}
            </span>
          ) : null}
          <span className={cn("ms-auto rounded-sm px-inset-xs tabular-nums", b.tone === "bad" ? "text-danger-fg" : b.tone === "warn" ? "text-warning-fg" : "text-fg-muted")}>{b.detail}</span>
        </span>
        {(b.rows ?? []).length === 0 ? <span className="block px-inset-sm text-caption-1 text-fg-muted">{t(($) => $.map.noPods)}</span> : null}
        {(b.rows ?? []).map((r) =>
          r.type === "pod" ? (
            <div key={r.id} className={cn(card(selected === r.id, lit.has(r.id), dim, found(r.name)), "flex items-center gap-inline-sm px-inset-sm")} style={{ left: 8, top: r.y - b.y, width: b.w - 16, height: ROW_H }} {...props(r.id, `Pod ${r.name}, ${r.phase}`)}>
              <span className={cn("size-inline-sm shrink-0 rounded-full", DOT[r.tone])} aria-hidden="true" />
              <span className="flex min-w-0 flex-col leading-none">
                <span className="truncate font-mono text-caption-1">{r.name}</span>
                <span className={cn("truncate text-caption-2", r.tone === "bad" ? "text-danger-fg" : "text-fg-muted")}>
                  {r.tone === "bad" ? `${r.reason ?? r.phase} · ↻ ${r.restarts}` : `${r.phase} · ${r.ready} · ${shortAge(r.created, now)}`}
                </span>
              </span>
            </div>
          ) : (
            <div key={r.id} className={cn(card(selected === r.id, lit.has(r.id), dim, false), "flex items-center px-inset-sm text-caption-1 text-fg-muted")} style={{ left: 8, top: r.y - b.y, width: b.w - 16, height: ROW_H }} {...props(r.id, t(($) => $.map.more, { count: r.pods.length }))}>
              {t(($) => $.map.more, { count: r.pods.length })}
            </div>
          ),
        )}
      </div>
    );
  }
  return (
    <div className={card(selected === b.id, lit.has(b.id), dim, found(b.name), blocked)} style={{ left: b.x, top: b.y, width: b.w, height: b.h }} {...props(b.id, `${b.kind.kind} ${b.name}`)}>
      <span className="flex items-center gap-inline-sm p-inset-xs">
        <Tile icon={iconOf(b)} />
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <b className="truncate font-mono text-body-1-strong">{b.name}</b>
          <span className="truncate text-caption-1 text-fg-muted">{sub(b, t)}</span>
        </span>
        {b.column === "service" && !b.section ? <span className={cn("size-inline-sm shrink-0 rounded-full", DOT[b.tone])} aria-hidden="true" /> : null}
      </span>
      {(b.hosts ?? []).map((h) => (
        <span key={h} className="block truncate px-inset-sm font-mono text-caption-1 text-fg-muted">
          {h}
        </span>
      ))}
      {(b.rules ?? []).map((r) => (
        <span key={`${r.path}>${r.service}`} className={cn("mx-inset-xs flex items-center gap-inline-xs rounded-sm px-inset-xs font-mono text-caption-1", r.known ? "text-fg" : "text-warning-fg")} style={{ height: 24 }}>
          {r.path} <span className="text-fg-muted">→</span> {r.service}
        </span>
      ))}
    </div>
  );
}

/** Up or down to the next box in the column of `id` (a pod row moves within its workload first). */
function sibling(boxes: readonly MapBox[], id: string, step: 1 | -1): string | undefined {
  const holder = boxes.find((b) => b.rows?.some((r) => r.id === id));
  if (holder) {
    const rows = holder.rows!;
    return rows[rows.findIndex((r) => r.id === id) + step]?.id;
  }
  const box = boxes.find((b) => b.id === id);
  if (!box) return undefined;
  const column = boxes.filter((b) => b.column === box.column).sort((a, b) => a.y - b.y);
  return column[column.indexOf(box) + step]?.id;
}

/** Pan and zoom of the map's stage (as GraphView's, without its layout). */
function usePanZoom(width: number, height: number) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [at, setAt] = useState({ x: 0, y: 0, k: 1 });
  const [panning, setPanning] = useState(false);
  const pan = useRef<{ x: number; y: number; vx: number; vy: number; id: number } | null>(null);
  const size = () => ({ w: ref.current?.clientWidth ?? 0, h: ref.current?.clientHeight ?? 0 });
  const fit = useCallback(() => {
    const { w, h } = size();
    if (w === 0 || h === 0) return;
    const k = clampZoom(Math.min(1, w / width, h / height));
    setAt({ x: Math.max(0, (w - width * k) / 2), y: 0, k });
  }, [width, height]);
  const zoomBy = (factor: number, origin?: { x: number; y: number }) =>
    setAt((v) => {
      const k = clampZoom(v.k * factor);
      const { w, h } = size();
      const cx = origin?.x ?? w / 2;
      const cy = origin?.y ?? h / 2;
      return { k, x: cx - ((cx - v.x) * k) / v.k, y: cy - ((cy - v.y) * k) / v.k };
    });
  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey) {
      const rect = event.currentTarget.getBoundingClientRect();
      zoomBy(event.deltaY < 0 ? 1.1 : 1 / 1.1, { x: event.clientX - rect.left, y: event.clientY - rect.top });
    } else setAt((v) => ({ ...v, x: v.x - event.deltaX, y: v.y - event.deltaY }));
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("[role=button], button")) return;
    pan.current = { x: event.clientX, y: event.clientY, vx: at.x, vy: at.y, id: event.pointerId };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setPanning(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const p = pan.current;
    if (p && p.id === event.pointerId) setAt((v) => ({ ...v, x: p.vx + event.clientX - p.x, y: p.vy + event.clientY - p.y }));
  };
  const endPan = () => {
    pan.current = null;
    setPanning(false);
  };
  /** Puts the stage point (x, y) in the middle of the view (the minimap). */
  const centre = (x: number, y: number) =>
    setAt((v) => {
      const { w, h } = size();
      return { ...v, x: w / 2 - x * v.k, y: h / 2 - y * v.k };
    });
  return { ref, at, panning, size, fit, zoomBy, centre, onWheel, onPointerDown, onPointerMove, endPan };
}
