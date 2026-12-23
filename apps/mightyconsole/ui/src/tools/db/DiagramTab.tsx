// The ER diagram of a schema, or of a table and its neighbours (DOC-19 §3.1; mockup
// databases-v02, d-er and the frames after it): `db.relations` read on opening and by the auto
// refresh (Off by default), laid out in a Worker (er-worker.ts), drawn on DiagramCanvas. The
// selected table's details are in a pane on the right; List is the text alternative.
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { gutterTable, LinkButton, Page, PageBar, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxItem } from "@/components/ui/combobox";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { DiagramCanvas, type DiagramCanvasEdge } from "@/components/ui/diagram-canvas";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, EmptyStateActions, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Field, FieldItem, FieldLabel, FieldLegend } from "@/components/ui/field";
import { edgePath } from "@/components/ui/graph-view";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { MultiSelect } from "@/components/ui/multi-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableCell, TableHead, TableHeader, TableRow, TableVirtualBody } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { DbRelations } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { ArrowClockwise, ArrowDownload, ArrowLeft, ArrowRight, ChevronDown, Diagram, Dismiss, Key, Link, List, MoreHorizontal, Play } from "@/lib/icons";
import type { PanZoomBox } from "@/lib/pan-zoom";
import type { DescribedError, LinkEvent, TabProps } from "../types";
import { pngOf } from "./chart-image";
import { diagramPlace, type DiagramParams, MAX_TABLES, readParams } from "./diagram-place";
import { download } from "./download";
import { buildEr, cardOf, type ErCard, type ErModel, type ErPart, type ErTable, partOf, rowY, tableId, tableLabel } from "./er";
import { type ErNode, erSvg } from "./er-image";
import type { LayoutInput, LayoutResult } from "./er-layout";
import { dbTreeData, treeOf } from "./state";
import { openTable } from "./tree";

/** PostgreSQL's insufficient_privilege: asking again cannot help. */
const REFUSED = "42501";

/** A diagram to lay out; `place` says of what: another place is another diagram. */
interface Drawing {
  place: string;
  part: ErPart;
  cards: Map<string, ErCard>;
  input: LayoutInput;
}
type Laid = { drawing: Drawing; result: LayoutResult } | { drawing: Drawing; error: string };

/**
 * The Worker's layout of `drawing`; until it answers, the last one of the same place (the canvas
 * keeps its focus and zoom), else `null`. A new drawing ends the Worker of the old one.
 */
function useLayout(drawing: Drawing | null): Laid | null {
  const [laid, setLaid] = useState<Laid | null>(null);
  useEffect(() => {
    if (!drawing) return undefined;
    let live = true;
    const done = (next: Laid) => live && setLaid(next);
    const worker = new Worker(new URL("./er-worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ result?: LayoutResult; error?: string }>) => done(e.data.result ? { drawing, result: e.data.result } : { drawing, error: e.data.error ?? "" });
    worker.onerror = (e) => done({ drawing, error: e.message });
    worker.postMessage(drawing.input);
    return () => {
      live = false;
      worker.terminate();
    };
  }, [drawing]);
  return laid && laid.drawing.place === drawing?.place ? laid : null;
}

/** The diagram of `part`, laid out in the Worker: its nodes and edges, or why there are none. `marked`: the changed columns of each table that differs. */
export function useErDrawing(part: ErPart | null, { place, schema, columns, direction, marked }: { place: string; schema: string; columns: "all" | "keys"; direction: "LR" | "TB"; marked?: ReadonlyMap<string, ReadonlySet<string>> }) {
  const { t } = useTranslation("db");
  const drawing = useMemo<Drawing | null>(() => {
    if (!part || part.tables.length === 0) return null;
    const cards = new Map(part.tables.map((x) => [x.id, cardOf(x, schema, columns, marked?.get(x.id))]));
    const input: LayoutInput = {
      direction,
      nodes: [...cards].map(([id, c]) => ({ id, width: c.width, height: c.height })),
      edges: part.relations.map((r) => ({ id: r.id, source: r.source, target: r.target, sourceY: rowY(cards.get(r.source)!, r.columns[0]), targetY: rowY(cards.get(r.target)!, r.toColumns[0]) })),
    };
    return { place, part, cards, input };
  }, [place, part, schema, columns, direction, marked]);
  const laid = useLayout(drawing);

  const drawn = useMemo(() => {
    if (!laid || !("result" in laid)) return null;
    const { cards, part: laidPart, input } = laid.drawing;
    const nodes = laid.result.nodes.map(({ id, x, y }): ErNode => {
      const card = cards.get(id)!;
      return { id, x, y, width: card.width, height: card.height, card, dashed: card.table.outside, label: card.table.outside ? t(($) => $.diagram.outside, { name: card.title }) : t(($) => $.diagram.node, { name: card.title, count: card.table.columns.length }) };
    });
    const points = new Map(laid.result.edges.map((e) => [e.id, e.points]));
    const edges = laidPart.relations.map((r): DiagramCanvasEdge => {
      const [from, to] = [cards.get(r.source)!, cards.get(r.target)!];
      return {
        id: r.id,
        source: r.source,
        target: r.target,
        path: edgePath(points.get(r.id) ?? []),
        sourceEnd: r.one ? "one" : "many",
        targetEnd: "one",
        label: t(($) => $.diagram.relation, { from: `${from.title}.${r.columns.join(", ")}`, to: `${to.title}.${r.toColumns.join(", ")}` }),
      };
    });
    return { nodes, edges, direction: input.direction };
  }, [laid, t]);
  return { laid, drawn };
}

/** A table on the canvas: its name, then a row per column with its key, type and NULL. */
export function ErCardView({ node, mark, columnMark }: { node: ErNode; mark?: ReactNode; columnMark?(column: string): ReactNode }) {
  const { t } = useTranslation("db");
  const { card } = node;
  return (
    <span className="flex flex-col">
      <span className="flex items-center gap-inline-sm border-b border-border-subtle bg-inset px-inset-sm" style={{ height: 30 }}>
        <Icon icon={List} size="xs" tone="muted" />
        <span className="min-w-0 truncate text-body-1-strong" title={card.title}>
          {card.title}
        </span>
        {mark}
      </span>
      {card.rows.map((c) => (
        <span key={c.name} className="flex items-center gap-inline-xs px-inset-sm" style={{ height: 22 }} data-column={c.name} title={c.references.length > 0 ? t(($) => $.diagram.referencesColumn, { column: c.references.join(", ") }) : undefined}>
          {columnMark?.(c.name)}
          <span className="flex w-icon-xs shrink-0 justify-center" data-key={c.pk ? "pk" : c.references.length > 0 ? "fk" : undefined}>
            {c.pk ? <Icon icon={Key} size="xs" tone="warning" /> : c.references.length > 0 ? <Icon icon={Link} size="xs" tone="muted" /> : null}
          </span>
          <span className="min-w-0 truncate" title={c.name}>
            {c.name}
          </span>
          <span className="ms-auto min-w-0 truncate ps-inline-sm font-mono text-fg-subtle" title={c.type}>
            {c.type}
          </span>
          {c.nullable ? <span className="shrink-0 text-fg-subtle italic">{t(($) => $.cell.null)}</span> : null}
        </span>
      ))}
      {card.more > 0 ? (
        <span className="flex items-center ps-inset-xl text-fg-subtle" style={{ height: 22 }}>
          {t(($) => $.diagram.moreColumns, { count: card.more })}
        </span>
      ) : null}
    </span>
  );
}
const renderCard = (node: ErNode) => <ErCardView node={node} />;

interface Side {
  key: string;
  columns: string;
  other: ErTable;
  otherColumns: string;
}

/** The keys of `id`, by which side it is on. */
function sidesOf(model: ErModel, id: string): { references: Side[]; referencedBy: Side[] } {
  const byId = new Map(model.tables.map((x) => [x.id, x]));
  const side = (key: string, columns: string[], other: string, otherColumns: string[]): Side => ({ key, columns: columns.join(", "), other: byId.get(other)!, otherColumns: otherColumns.join(", ") });
  return {
    references: model.relations.filter((r) => r.source === id).map((r) => side(r.id, r.columns, r.target, r.toColumns)),
    referencedBy: model.relations.filter((r) => r.target === id).map((r) => side(r.id, r.toColumns, r.source, r.columns)),
  };
}

function TablePane({ model, table, onClose, onQuery, onNeighbours }: { model: ErModel; table: ErTable; onClose(): void; onQuery(event: LinkEvent): void; onNeighbours(): void }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const { references, referencedBy } = sidesOf(model, table.id);
  const name = `${table.schema}.${table.name}`;
  const list = (title: string, icon: typeof ArrowRight, sides: Side[], words: (s: Side) => string) => (
    <section aria-label={title} className="flex flex-col gap-stack-xs">
      <h4 className="text-body-1-strong text-fg">{title}</h4>
      {sides.length === 0 ? <span className="text-fg-muted">—</span> : null}
      <ul className="flex flex-col gap-stack-xs">
        {sides.map((s) => (
          <li key={s.key} className="flex min-w-0 items-center gap-inline-sm">
            <Icon icon={icon} size="xs" tone="muted" />
            <span className="truncate" title={words(s)}>
              {words(s)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
  return (
    <aside aria-label={name} data-testid="db-diagram-pane" className="flex w-panel-sm max-w-1/2 shrink-0 flex-col gap-stack-lg overflow-auto border-s border-border-subtle px-inset-lg py-inset-md text-body-1 text-fg">
      <div className="flex items-center gap-inline-sm">
        <Icon icon={List} />
        <h3 className="min-w-0 flex-1 truncate text-body-1-strong" title={name}>
          {name}
        </h3>
        <IconButton size="small" aria-label={t(($) => $.diagram.closePane)} onClick={onClose}>
          <Icon icon={Dismiss} />
        </IconButton>
      </div>
      {table.outside ? null : (
        <DescriptionList>
          <DescriptionListItem>
            <DescriptionListTerm>{t(($) => $.diagram.columns)}</DescriptionListTerm>
            <DescriptionListDetails>{f.count(table.columns.length)}</DescriptionListDetails>
          </DescriptionListItem>
          <DescriptionListItem>
            <DescriptionListTerm>{t(($) => $.diagram.primaryKey)}</DescriptionListTerm>
            <DescriptionListDetails className="font-mono">{table.primaryKey.join(", ") || "—"}</DescriptionListDetails>
          </DescriptionListItem>
        </DescriptionList>
      )}
      {list(t(($) => $.diagram.references), ArrowRight, references, (s) => `${s.columns} → ${tableLabel(s.other, model.schema)}`)}
      {list(t(($) => $.diagram.referencedBy), ArrowLeft, referencedBy, (s) => `${tableLabel(s.other, model.schema)}.${s.otherColumns}`)}
      <div className="flex flex-wrap gap-inline-sm">
        <Button size="small" appearance="secondary" onClick={onQuery}>
          <Icon icon={Play} /> {t(($) => $.diagram.query)}
        </Button>
        <Button size="small" appearance="secondary" onClick={onNeighbours}>
          {t(($) => $.diagram.neighbours)}
        </Button>
      </div>
    </aside>
  );
}

/** The text alternative (guidelines §4.7): every table with its keys both ways. */
function TableList({ model, tables, selected, onOpen }: { model: ErModel; tables: readonly ErTable[]; selected: string | null; onOpen(table: ErTable, event: LinkEvent): void }) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const rows = useMemo(() => {
    const out = new Map(model.tables.map((x) => [x.id, { references: [] as string[], referencedBy: [] as string[] }]));
    const label = new Map(model.tables.map((x) => [x.id, tableLabel(x, model.schema)]));
    for (const r of model.relations) {
      out.get(r.source)!.references.push(`${r.columns.join(", ")} → ${label.get(r.target)}`);
      out.get(r.target)!.referencedBy.push(`${label.get(r.source)}.${r.columns.join(", ")}`);
    }
    return out;
  }, [model]);
  const words = (list: string[]) => (
    <TableCell title={list.join("\n")} className="truncate">
      {list.join("; ") || "—"}
    </TableCell>
  );
  return (
    <Table aria-label={t(($) => $.diagram.listLabel)} size="small" className={`min-h-0 flex-1 ${gutterTable}`}>
      <TableHeader>
        <TableRow>
          <TableHead>{t(($) => $.diagram.table)}</TableHead>
          <TableHead align="end">{t(($) => $.diagram.columns)}</TableHead>
          <TableHead>{t(($) => $.diagram.references)}</TableHead>
          <TableHead>{t(($) => $.diagram.referencedBy)}</TableHead>
        </TableRow>
      </TableHeader>
      <TableVirtualBody
        count={tables.length}
        renderRow={(i) => {
          const table = tables[i]!;
          const name = tableLabel(table, model.schema);
          return (
            <TableRow key={table.id} selected={table.id === selected}>
              <TableCell className="truncate" title={name}>
                <LinkButton onOpen={(e) => onOpen(table, e)}>{name}</LinkButton>
              </TableCell>
              <TableCell align="end">{table.outside ? "—" : f.count(table.columns.length)}</TableCell>
              {words(rows.get(table.id)!.references)}
              {words(rows.get(table.id)!.referencedBy)}
            </TableRow>
          );
        }}
      />
    </Table>
  );
}

/** Picks the tables of the diagram, or the one it starts from. */
function PickDialog({ kind, names, emptyMessage, chosen, onClose, onPick }: { kind: "tables" | "start"; names: readonly string[]; emptyMessage: string; chosen: readonly string[]; onClose(): void; onPick(names: string[]): void }) {
  const { t } = useTranslation("db");
  const [picked, setPicked] = useState<string[]>([...chosen]);
  const tooMany = picked.length > MAX_TABLES;
  const label = kind === "tables" ? t(($) => $.diagram.pickLabel, { max: MAX_TABLES }) : t(($) => $.diagram.table);
  const item = (name: string) => (
    <ComboboxItem key={name} value={name}>
      {name}
    </ComboboxItem>
  );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{kind === "tables" ? t(($) => $.diagram.pickTitle) : t(($) => $.diagram.startTitle)}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Field invalid={tooMany}>
            <FieldLabel>{label}</FieldLabel>
            {kind === "tables" ? (
              <MultiSelect<string> items={names} limit={200} value={picked} onValueChange={setPicked} emptyMessage={emptyMessage}>
                {item}
              </MultiSelect>
            ) : (
              <Combobox<string> items={names} limit={200} value={picked[0] ?? null} onValueChange={(v) => setPicked(v ? [v] : [])} emptyMessage={emptyMessage}>
                {item}
              </Combobox>
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button appearance="secondary" />}>{t(($) => $.export.cancel)}</DialogClose>
          <Button appearance="primary" disabled={picked.length === 0 || tooMany} onClick={() => onPick(picked)}>
            {t(($) => $.diagram.show)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ExportDiagram({ onClose, onExport }: { onClose(): void; onExport(format: "svg" | "png", part: "whole" | "view"): Promise<void> }) {
  const { t } = useTranslation("db");
  const [format, setFormat] = useState<"svg" | "png">("svg");
  const [part, setPart] = useState<"whole" | "view">("whole");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(($) => $.diagram.exportTitle)}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Field render={<RadioGroup value={format} onValueChange={(v) => setFormat(v as "svg" | "png")} />}>
            <FieldLegend>{t(($) => $.export.format)}</FieldLegend>
            {(["svg", "png"] as const).map((v) => (
              <FieldItem key={v}>
                <FieldLabel>
                  <RadioGroupItem value={v} /> {v.toUpperCase()}
                </FieldLabel>
              </FieldItem>
            ))}
          </Field>
          <Field render={<RadioGroup value={part} onValueChange={(v) => setPart(v as "whole" | "view")} />}>
            <FieldLegend>{t(($) => $.diagram.exportWhat)}</FieldLegend>
            <FieldItem>
              <FieldLabel>
                <RadioGroupItem value="whole" /> {t(($) => $.diagram.exportWhole)}
              </FieldLabel>
            </FieldItem>
            <FieldItem>
              <FieldLabel>
                <RadioGroupItem value="view" /> {t(($) => $.diagram.exportView)}
              </FieldLabel>
            </FieldItem>
          </Field>
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button appearance="secondary" />}>{t(($) => $.export.cancel)}</DialogClose>
          <Button
            appearance="primary"
            loading={busy}
            onClick={() => {
              setBusy(true);
              void onExport(format, part).finally(onClose);
            }}
          >
            <Icon icon={ArrowDownload} /> {t(($) => $.export.button)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The skeleton cards, after 300 ms (guidelines §4.10). */
export function Loading() {
  const { t } = useTranslation("db");
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setShown(true), 300);
    return () => clearTimeout(id);
  }, []);
  return (
    <div aria-busy="true" role="status" aria-label={t(($) => $.diagram.loading)} className="flex flex-1 flex-wrap content-start gap-inset-xl bg-canvas p-inset-xl" data-testid="db-diagram-loading">
      {shown ? [0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-field w-panel-xs" />) : null}
    </div>
  );
}

export function DiagramTab({ tab, profile, connId, client, active, note, openTab, navigate, go: goProp }: TabProps) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const toast = useToast();
  // The tab's place, and what was chosen here since (a screen without the shell keeps only that).
  const placeKey = JSON.stringify(tab.params);
  const [chosen, setChosen] = useState({ placeKey, params: readParams(tab.params) });
  const params = chosen.placeKey === placeKey ? chosen.params : readParams(tab.params);
  const { schema, table, depth = 1, tables: picks, direction = "LR", columns = "all", view = "diagram" } = params;
  const set = (patch: Partial<DiagramParams>, drop: readonly (keyof DiagramParams)[] = []) => {
    const next = Object.fromEntries(Object.entries({ ...params, ...patch }).filter(([k]) => !drop.includes(k as keyof DiagramParams))) as unknown as DiagramParams;
    setChosen({ placeKey, params: next });
    navigate?.({ ...diagramPlace(next) }, { replace: true });
  };
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });

  // What was read, and of what: an answer for another schema is never drawn.
  const picksKey = JSON.stringify(picks ?? null);
  const source = connId === null ? null : JSON.stringify([connId, schema, picksKey]);
  const [data, setData] = useState<{ source: string; relations: DbRelations } | null>(null);
  const [failure, setFailure] = useState<{ source: string; error: DescribedError } | null>(null);
  const [busy, setBusy] = useState(false);
  const wanted = useRef(source);
  wanted.current = source;
  const read = async () => {
    if (connId === null || source === null) return;
    const relations = await client.db.relations({ connId, schema, tables: picks ?? null });
    if (wanted.current !== source) return;
    setData({ source, relations });
    setFailure(null);
  };
  const load = async () => {
    setBusy(true);
    try {
      await read();
    } catch (e) {
      if (source !== null && wanted.current === source) setFailure({ source, error: note(e) });
    } finally {
      if (wanted.current === source) setBusy(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read again only for another schema or other tables
  }, [source]);
  const relations = data?.source === source ? data.relations : null;
  const error = failure?.source === source ? failure.error : null;
  const auto = useAutoRefresh({ kind: "db.diagram", defaultMs: 0, active, enabled: relations !== null, data: relations, run: read, note });

  // The same answer again (a refresh) changes nothing that is drawn.
  const answer = useMemo(() => (relations ? JSON.stringify(relations) : null), [relations]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `answer` stands for `relations`
  const model = useMemo(() => (relations ? buildEr(relations) : null), [answer]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `picksKey` stands for `picks`
  const part = useMemo<ErPart | null>(() => (model ? partOf(model, { table, depth, tables: picks }) : null), [model, table, depth, picksKey]);
  const own = part?.tables.filter((x) => !x.outside) ?? [];
  const tooMany = own.length > MAX_TABLES;
  const place = JSON.stringify([source, table, depth]);
  const { laid, drawn } = useErDrawing(tooMany ? null : part, { place, schema, columns, direction });

  const [selectedId, setSelected] = useState<string | null>(null);
  const selected = part?.tables.find((x) => x.id === selectedId) ?? null;
  const [dialog, setDialog] = useState<"tables" | "start" | "export" | null>(null);
  // A subset's other tables are in the tree, which nothing has read yet while the sidebar is hidden.
  useSyncExternalStore(dbTreeData.subscribe, dbTreeData.version);
  useEffect(() => {
    if (dialog && picks && connId !== null) dbTreeData.load({ profile, connId, client });
  }, [dialog, picks, profile, connId, client]);
  const inView = useRef<PanZoomBox | null>(null);
  const canvas = useRef<HTMLDivElement>(null);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const query = (x: ErTable, event?: LinkEvent) => go(openTable(x.schema, x.name), event);
  const save = async (format: "svg" | "png", which: "whole" | "view") => {
    if (!canvas.current || !drawn) return;
    try {
      const svg = erSvg(canvas.current, drawn.nodes, drawn.edges, { title: t(($) => $.diagram.title, { name: table ?? schema }), more: (n) => t(($) => $.diagram.moreColumns, { count: n }), null: t(($) => $.cell.null) }, which === "view" && inView.current ? inView.current : undefined);
      const file = `${(table ?? schema).replace(/[^\p{L}\p{N}_-]+/gu, "_")}-diagram.${format}`;
      if (format === "svg") download([svg.text], file, "image/svg+xml");
      else download([await pngOf(svg)], file, "image/png");
    } catch {
      toast.add({ type: "error", title: t(($) => $.chart.exportFailed) });
    }
  };

  // The names to pick from: the schema as read, or the tree's when the whole schema was not.
  const tree = treeOf(connId);
  const listed = tree.tables.get(schema)?.items;
  const whole = model !== null && !picks;
  const names = (model && !picks ? model.tables.filter((x) => !x.outside).map((x) => x.name) : listed ? listed.filter((x) => x.kind === "table" || x.kind === "partitioned table").map((x) => x.name) : [...(picks ?? [])]).sort();

  const views = (
    <ToggleGroup aria-label={t(($) => $.diagram.view)} size="small" value={[view]} onValueChange={(v) => v[0] && set({ view: v[0] as "diagram" | "list" })}>
      <ToggleGroupItem value="diagram">{t(($) => $.diagram.diagram)}</ToggleGroupItem>
      <ToggleGroupItem value="list">{t(($) => $.diagram.list)}</ToggleGroupItem>
    </ToggleGroup>
  );
  const choice = <V extends string>(label: string, value: V, items: Record<V, string>, change: (v: V) => void) => (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="small" appearance="subtle" />}>
        {items[value]} <Icon icon={ChevronDown} size="xs" />
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={label}>
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => change(v as V)}>
          {(Object.entries(items) as [V, string][]).map(([v, text]) => (
            <DropdownMenuRadioItem key={v} value={v}>
              {text}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const tools = (
    <>
      {choice(t(($) => $.diagram.layout), direction, { LR: t(($) => $.diagram.leftToRight), TB: t(($) => $.diagram.topToBottom) }, (v) => set({ direction: v }))}
      {choice(t(($) => $.diagram.columns), columns, { all: t(($) => $.diagram.allColumns), keys: t(($) => $.diagram.keysOnly) }, (v) => set({ columns: v }))}
      {views}
      <Button size="small" appearance="subtle" onClick={() => setDialog("export")}>
        <Icon icon={ArrowDownload} /> {t(($) => $.diagram.export)}
      </Button>
    </>
  );

  const state = (heading: string, text?: string, actions?: ReactNode) => (
    <EmptyState className="flex-1" data-testid="db-diagram-state">
      <EmptyStateIcon>
        <Icon icon={Diagram} />
      </EmptyStateIcon>
      <EmptyStateTitle>{heading}</EmptyStateTitle>
      {text ? <EmptyStateDescription>{text}</EmptyStateDescription> : null}
      {actions ? <EmptyStateActions>{actions}</EmptyStateActions> : null}
    </EmptyState>
  );

  let body: ReactNode;
  if (!part || !model) body = error ? null : <Loading />;
  else if (part.tables.length === 0) body = state(t(($) => $.diagram.empty, { schema }));
  else if (view === "list") body = <TableList model={model} tables={part.tables} selected={selectedId} onOpen={query} />;
  else if (tooMany)
    body = state(
      t(($) => $.diagram.tooMany, { count: own.length, n: f.count(own.length) }),
      t(($) => $.diagram.tooManyHint, { max: MAX_TABLES }),
      <>
        <Button appearance="primary" onClick={() => setDialog("tables")}>
          {t(($) => $.diagram.pick)}
        </Button>
        <Button appearance="secondary" onClick={() => setDialog("start")}>
          {t(($) => $.diagram.start)}
        </Button>
      </>,
    );
  else if (laid && "error" in laid)
    body = (
      <Alert intent="danger" className="m-inset-md">
        <AlertTitle>{t(($) => $.diagram.failed)}</AlertTitle>
        <AlertDescription className="font-mono">{laid.error}</AlertDescription>
      </Alert>
    );
  else if (!drawn) body = <Loading />;
  else
    body = (
      <div className="flex min-h-0 flex-1">
        <DiagramCanvas
          // Another place is another diagram; in the same one, the focus and a moved view stay.
          key={place}
          fitKey={drawn.direction}
          ref={canvas}
          aria-label={t(($) => $.diagram.title, { name: table ?? schema })}
          nodes={drawn.nodes}
          edges={drawn.edges}
          renderNode={renderCard}
          selectedId={selected?.id ?? null}
          onNodeSelect={setSelected}
          onNodeOpen={(id) => {
            const x = part.tables.find((y) => y.id === id);
            if (x) query(x);
          }}
          minimap={drawn.nodes.length > 1}
          tools={tools}
          onViewChange={(box) => (inView.current = box)}
          className="h-full min-w-0 flex-1"
        />
        {selected ? <TablePane model={model} table={selected} onClose={() => setSelected(null)} onQuery={(e) => query(selected, e)} onNeighbours={() => openTab(diagramPlace({ schema: selected.schema, table: selected.name, depth: 1 }))} /> : null}
      </div>
    );

  const count = part ? [t(($) => $.diagram.tables, { count: own.length, n: f.count(own.length) }), t(($) => $.diagram.relations, { count: part.relations.length, n: f.count(part.relations.length) })] : [t(($) => $.diagram.loading)];
  const subtitle = [profile.name, ...(table !== undefined ? [t(($) => $.diagram.around, { table, schema, count: depth })] : []), ...(error && !part ? [] : count), ...(part && part.left > 0 ? [t(($) => $.diagram.left, { count: part.left, n: f.count(part.left) })] : [])].join(" · ");
  const bare = part !== null && part.tables.length > 0 && (view === "list" || tooMany || (laid !== null && "error" in laid));
  return (
    <Page>
      <PageHeader
        title={t(($) => $.diagram.title, { name: table ?? schema })}
        subtitle={subtitle}
        wrapActions
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="subtle" loading={busy && relations !== null} onClick={() => void load()}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger render={<IconButton aria-label={t(($) => $.diagram.more)} />}>
                <Icon icon={MoreHorizontal} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {table !== undefined ? (
                  <>
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>{t(($) => $.diagram.depth)}</DropdownMenuLabel>
                      <DropdownMenuRadioGroup value={depth} onValueChange={(v) => set({ depth: v === 2 ? 2 : 1 })}>
                        {([1, 2] as const).map((d) => (
                          <DropdownMenuRadioItem key={d} value={d}>
                            {t(($) => $.diagram.keysAway, { count: d })}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                  </>
                ) : null}
                <DropdownMenuItem onClick={() => setDialog("tables")}>{t(($) => $.diagram.pick)}</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setDialog("start")}>{t(($) => $.diagram.start)}</DropdownMenuItem>
                {table !== undefined || picks ? <DropdownMenuItem onClick={() => set({}, ["table", "depth", "tables"])}>{t(($) => $.diagram.whole)}</DropdownMenuItem> : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      {bare ? <PageBar aria-label={t(($) => $.diagram.view)}>{views}</PageBar> : null}
      <PageRegion>
        {error ? <ErrorState error={error} {...(error.remoteCode === REFUSED ? {} : { onRetry: () => void load() })} onRefresh={() => void load()} /> : null}
        {body}
      </PageRegion>
      {dialog === "export" ? <ExportDiagram onClose={() => setDialog(null)} onExport={save} /> : null}
      {dialog === "tables" || dialog === "start" ? (
        <PickDialog
          kind={dialog}
          names={names}
          emptyMessage={whole || listed ? t(($) => $.diagram.noSuchTable) : (tree.error ?? t(($) => $.diagram.loading))}
          chosen={dialog === "tables" ? (picks ?? []) : table !== undefined ? [table] : []}
          onClose={() => setDialog(null)}
          onPick={(chosenNames) => {
            setDialog(null);
            setSelected(null);
            if (dialog === "tables") set({ tables: chosenNames, view: "diagram" }, ["table", "depth"]);
            else {
              setSelected(tableId(schema, chosenNames[0]!));
              set({ table: chosenNames[0]!, depth: 1, view: "diagram" }, ["tables"]);
            }
          }}
        />
      ) : null}
    </Page>
  );
}
